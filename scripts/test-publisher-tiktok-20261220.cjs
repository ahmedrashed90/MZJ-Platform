// MZJ Publisher (public TikTok posting): behaviour tests. The database is a scripted double and every network
// call (TikTok, storage) is a stub; nothing here touches a real database, TikTok or R2.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { createLoader, scriptedSql } = require("./marketing-workflow-test-support.cjs");
const root = path.resolve(__dirname, "..");

process.env.MZJ_PLATFORM_TOKEN_ENCRYPTION_KEY = "k".repeat(48);
process.env.TIKTOK_DIRECT_CLIENT_KEY = "CLIENT-KEY-123";
process.env.TIKTOK_DIRECT_CLIENT_SECRET = "CLIENT-SECRET-SHOULD-NEVER-LEAK";
process.env.MZJ_PUBLIC_BASE_URL = "https://publisher.example.com";
process.env.R2_ACCOUNT_ID = "acct"; process.env.R2_ACCESS_KEY_ID = "akid"; process.env.R2_SECRET_ACCESS_KEY = "secret"; process.env.R2_BUCKET = "bucket";
process.env.CRON_SECRET = "cron-secret-value";
delete process.env.PUBLISHER_TIKTOK_REDIRECT_URI; delete process.env.PUBLISHER_TIKTOK_SCOPES; delete process.env.PUBLISHER_MAX_VIDEO_MB;

let activeSql = null;
const dbStub = { getSql: () => activeSql, runSqlScript: async () => undefined, withDatabaseAdvisoryLock: async (_key, work) => work() };
const authStub = { safeSecretEquals: (a, b) => a === b };
const nodeCrypto = require("node:crypto");
const load = createLoader(root, { "./_db.js": dbStub, "../_db.js": dbStub, "../_auth.js": authStub, "node:crypto": { ...nodeCrypto, default: nodeCrypto } });
const mod = load("server/_publisher.ts");
const social = load("server/_direct-social.ts");

const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const POST = "33333333-3333-4333-8333-333333333333";
const SESSION_TOKEN = "session-token-plain";
const tryDecrypt = (value) => { try { return social.decryptSecret(value); } catch { return null; } };
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const cookieHeader = `mzj_publisher=${SESSION_TOKEN}`;

function req({ method = "POST", body = {}, headers = {}, query = {} } = {}) {
  return { method, body, query, headers: { host: "publisher.example.com", origin: "https://publisher.example.com", ...headers } };
}
function res() {
  const out = { statusCode: 200, headers: {}, body: undefined, ended: false };
  out.setHeader = (name, value) => { out.headers[name.toLowerCase()] = value; return out; };
  out.status = (code) => { out.statusCode = code; return out; };
  out.json = (payload) => { out.body = payload; out.ended = true; return out; };
  out.send = (payload) => { out.body = payload; out.ended = true; return out; };
  out.end = () => { out.ended = true; return out; };
  return out;
}
const accountRow = { id: ACCOUNT, display_name: "Sara", avatar_url: "https://cdn/a.jpg", scopes: ["user.info.basic", "video.publish"] };
const sessionStep = () => ({ match: "from publisher.sessions s join publisher.accounts a", check: (values) => assert.equal(values[0], hash(SESSION_TOKEN)), rows: [accountRow] });

(async () => {
  // ---------------------------------------------------------------- 0. schema bootstrap (cached afterwards)
  activeSql = scriptedSql([{ match: "to_regclass('publisher.schema_state')", rows: [{ relation: "publisher.schema_state" }] }, { match: "select version from publisher.schema_state", rows: [{ version: 1 }] }]);
  await mod.ensurePublisherSchema();
  activeSql.assertDone();

  // ---------------------------------------------------------------- 1. configuration and scopes
  assert.deepEqual(mod.publisherScopes(), ["user.info.basic", "video.publish"], "the public product asks only for what it uses");
  let config = mod.publisherConfig(req());
  assert.equal(config.configured, true);
  assert.equal(config.redirectUri, "https://publisher.example.com/api/publisher/callback");
  process.env.PUBLISHER_TIKTOK_REDIRECT_URI = "https://custom.example.com/api/publisher/callback";
  assert.equal(mod.publisherConfig(req()).redirectUri, "https://custom.example.com/api/publisher/callback");
  process.env.PUBLISHER_TIKTOK_REDIRECT_URI = "http://insecure.example.com/cb";
  assert.equal(mod.publisherConfig(req()).configured, false, "a non-HTTPS redirect must be refused");
  delete process.env.PUBLISHER_TIKTOK_REDIRECT_URI;
  const savedSecret = process.env.TIKTOK_DIRECT_CLIENT_SECRET; delete process.env.TIKTOK_DIRECT_CLIENT_SECRET;
  config = mod.publisherConfig(req());
  assert.equal(config.configured, false); assert.ok(config.missing.includes("TIKTOK_DIRECT_CLIENT_SECRET"));
  process.env.TIKTOK_DIRECT_CLIENT_SECRET = savedSecret;
  assert.equal(mod.publisherMaxVideoBytes(), 1024 * 1024 * 1024);

  // ---------------------------------------------------------------- 2. input rules
  const ok = { privacyLevel: "SELF_ONLY", consent: true, title: "hello" };
  let input = mod.normalizePublishInput(ok);
  assert.equal(input.disableComment, true); assert.equal(input.disableDuet, true); assert.equal(input.disableStitch, true, "interactions default to off");
  assert.throws(() => mod.normalizePublishInput({ ...ok, consent: false }), /Music Usage/);
  assert.throws(() => mod.normalizePublishInput({ ...ok, privacyLevel: "" }), /Choose who/);
  assert.throws(() => mod.normalizePublishInput({ ...ok, privacyLevel: "NOPE" }), /Choose who/);
  assert.throws(() => mod.normalizePublishInput({ ...ok, commercialDisclosure: true }), /promotes your own brand/);
  assert.throws(() => mod.normalizePublishInput({ ...ok, brandedContent: true, commercialDisclosure: true }), /private/);
  input = mod.normalizePublishInput({ ...ok, privacyLevel: "PUBLIC_TO_EVERYONE", brandedContent: true, commercialDisclosure: true, allowComment: true });
  assert.equal(input.brandContentToggle, true); assert.equal(input.disableComment, false);
  assert.equal(mod.normalizePublishInput({ ...ok, title: "x".repeat(5000) }).title.length, 2200);
  assert.equal(mod.safeFileName("../../etc/pass wd?.mp4"), "etc-pass-wd-.mp4");
  assert.ok(!/[\/\\?]/.test(mod.safeFileName("../../etc/pass wd?.mp4")) && !mod.safeFileName("../../x.mp4").startsWith("."));
  assert.equal(mod.safeFileName(""), "video");
  assert.deepEqual(mod.parseCookies("a=1; bad=%E0%A4%A; mzj_publisher=tok%20en"), { a: "1", mzj_publisher: "tok en" });
  assert.match(mod.draftAllowance({ open: 3, today: 0 }), /waiting/); assert.match(mod.draftAllowance({ open: 0, today: 30 }), /Daily/); assert.equal(mod.draftAllowance({ open: 1, today: 5 }), "");

  // ---------------------------------------------------------------- 3. same-origin guard
  assert.doesNotThrow(() => mod.assertSameOrigin(req()));
  assert.throws(() => mod.assertSameOrigin(req({ headers: { origin: "https://evil.example.net" } })), (e) => e.code === "bad_origin" && e.status === 403);
  assert.throws(() => mod.assertSameOrigin(req({ headers: { origin: "", "sec-fetch-site": "cross-site" } })), (e) => e.code === "bad_origin");
  assert.doesNotThrow(() => mod.assertSameOrigin(req({ headers: { origin: "" } })), "non-browser clients carry no cookie");

  // ---------------------------------------------------------------- 4. start login: state is stored hashed and bound to a cookie
  let stateInDb = "";
  activeSql = scriptedSql([
    { match: "from publisher.oauth_states where created_at>now()", rows: [{ count: 0 }] },
    { match: "delete from publisher.oauth_states where expires_at<now() or consumed_at is not null" },
    { match: "insert into publisher.oauth_states", check: (values) => { stateInDb = values[0]; } },
  ]);
  let out = res();
  await mod.publisherHandler(req({ body: { action: "login_start" } }), out);
  activeSql.assertDone();
  assert.equal(out.statusCode, 200);
  const authUrl = new URL(out.body.authorizationUrl);
  assert.equal(authUrl.origin + authUrl.pathname, "https://www.tiktok.com/v2/auth/authorize/");
  assert.equal(authUrl.searchParams.get("client_key"), "CLIENT-KEY-123");
  assert.equal(authUrl.searchParams.get("scope"), "user.info.basic,video.publish");
  assert.equal(authUrl.searchParams.get("redirect_uri"), "https://publisher.example.com/api/publisher/callback");
  const state = authUrl.searchParams.get("state");
  assert.ok(state && state.length >= 40); assert.equal(stateInDb, hash(state)); assert.notEqual(stateInDb, state);
  assert.match(out.headers["set-cookie"], new RegExp(`^mzj_publisher_oauth=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600`));
  assert.ok(!JSON.stringify(out.body).includes("CLIENT-SECRET"), "the client secret never reaches the browser");

  // too many logins in a minute are refused before anything is written
  activeSql = scriptedSql([{ match: "from publisher.oauth_states where created_at>now()", rows: [{ count: 500 }] }]);
  out = res(); await mod.publisherHandler(req({ body: { action: "login_start" } }), out);
  assert.equal(out.statusCode, 429); assert.equal(out.body.code, "busy"); activeSql.assertDone();

  // ---------------------------------------------------------------- 5. callback
  const tiktokCalls = [];
  let tokenReply = { access_token: "ACCESS-TOKEN-PLAIN", refresh_token: "REFRESH-TOKEN-PLAIN", expires_in: 86400, refresh_expires_in: 31536000, scope: "user.info.basic,video.publish" };
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url); tiktokCalls.push({ href, init });
    const json = (payload, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, text: async () => JSON.stringify(payload) });
    if (href.endsWith("/v2/oauth/token/")) return json(tokenReply);
    if (href.includes("/v2/user/info/")) return json({ data: { user: { open_id: "OPEN-1", union_id: "U1", display_name: "Sara", avatar_url: "https://cdn/a.jpg" } }, error: { code: "ok" } });
    throw new Error("Unexpected fetch " + href);
  };
  const callbackReq = (query, cookie) => req({ method: "GET", query, headers: { origin: "", cookie } });
  // 5a. cookie missing / different from state -> nothing consumed, nothing exchanged
  activeSql = scriptedSql([]);
  out = res(); await mod.publisherCallbackHandler(callbackReq({ state: "abc", code: "c" }, ""), out);
  assert.equal(out.statusCode, 302); assert.equal(out.headers.location, "/publisher?error=state_invalid"); assert.equal(tiktokCalls.length, 0);
  out = res(); await mod.publisherCallbackHandler(callbackReq({ state: "abc", code: "c" }, "mzj_publisher_oauth=zzz"), out);
  assert.equal(out.headers.location, "/publisher?error=state_invalid"); assert.equal(tiktokCalls.length, 0);
  // 5b. state unknown/used -> refused
  activeSql = scriptedSql([{ match: "update publisher.oauth_states set consumed_at=now()", rows: [] }]);
  out = res(); await mod.publisherCallbackHandler(callbackReq({ state: "abc", code: "c" }, "mzj_publisher_oauth=abc"), out);
  assert.equal(out.headers.location, "/publisher?error=state_invalid"); assert.equal(tiktokCalls.length, 0);
  // 5c. user cancelled on TikTok -> state is consumed, no token exchange
  activeSql = scriptedSql([{ match: "update publisher.oauth_states set consumed_at=now()", rows: [{ state_hash: "h" }] }]);
  out = res(); await mod.publisherCallbackHandler(callbackReq({ state: "abc", error: "access_denied" }, "mzj_publisher_oauth=abc"), out);
  assert.equal(out.headers.location, "/publisher?error=login_cancelled"); assert.equal(tiktokCalls.length, 0);
  // 5d. posting permission refused -> no account is created
  tokenReply = { ...tokenReply, scope: "user.info.basic" };
  activeSql = scriptedSql([{ match: "update publisher.oauth_states set consumed_at=now()", rows: [{ state_hash: "h" }] }]);
  out = res(); await mod.publisherCallbackHandler(callbackReq({ state: "abc", code: "c" }, "mzj_publisher_oauth=abc"), out);
  assert.equal(out.headers.location, "/publisher?error=scope_missing"); activeSql.assertDone();
  // 5e. success: tokens are stored encrypted, a session cookie is issued, the OAuth cookie is cleared
  tokenReply = { ...tokenReply, scope: "user.info.basic,video.publish" };
  let upsertValues = []; let sessionHash = "";
  activeSql = scriptedSql([
    { match: "update publisher.oauth_states set consumed_at=now()", rows: [{ state_hash: "h" }] },
    { match: "insert into publisher.accounts", check: (values) => { upsertValues = values; }, rows: [{ id: ACCOUNT }] },
    { match: "delete from publisher.sessions where expires_at<now()" },
    { match: "insert into publisher.sessions", check: (values) => { sessionHash = values[0]; assert.equal(values[1], ACCOUNT); } },
  ]);
  out = res(); await mod.publisherCallbackHandler(callbackReq({ state: "abc", code: "AUTHCODE" }, "mzj_publisher_oauth=abc"), out);
  activeSql.assertDone();
  assert.equal(out.statusCode, 302); assert.equal(out.headers.location, "/publisher");
  const joined = upsertValues.map(String).join("|");
  assert.ok(!joined.includes("ACCESS-TOKEN-PLAIN") && !joined.includes("REFRESH-TOKEN-PLAIN"), "tokens are never stored in plain text");
  assert.ok(upsertValues.some((v) => typeof v === "string" && tryDecrypt(v) === "ACCESS-TOKEN-PLAIN"), "the access token is stored encrypted and decrypts back");
  const cookies = out.headers["set-cookie"];
  assert.ok(Array.isArray(cookies) && cookies.length === 2);
  assert.match(cookies[0], /^mzj_publisher_oauth=; .*Max-Age=0/);
  const sessionCookie = cookies[1];
  assert.match(sessionCookie, /^mzj_publisher=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=1209600/);
  assert.equal(sessionHash, hash(decodeURIComponent(sessionCookie.split(";")[0].split("=")[1])), "only the hash of the session token is stored");
  const tokenCall = tiktokCalls.find((c) => c.href.endsWith("/v2/oauth/token/"));
  assert.match(String(tokenCall.init.body), /redirect_uri=https%3A%2F%2Fpublisher.example.com%2Fapi%2Fpublisher%2Fcallback/);

  // ---------------------------------------------------------------- 6. sessions and public status
  activeSql = scriptedSql([]);
  assert.equal(await mod.getPublisherAccount(activeSql, req({ headers: {} })), null);
  out = res();
  activeSql = scriptedSql([sessionStep(), { match: "from publisher.posts where account_id=", check: (v) => assert.equal(v[0], ACCOUNT), rows: [] }]);
  await mod.publisherHandler(req({ method: "GET", headers: { cookie: cookieHeader, origin: "" } }), out);
  activeSql.assertDone();
  assert.equal(out.body.account.displayName, "Sara"); assert.equal(out.body.configured, true);
  assert.ok(!/token|secret|CLIENT/i.test(JSON.stringify(out.body)), "status response carries no secrets");
  // logged out: no posts query at all
  activeSql = scriptedSql([{ match: "from publisher.sessions s join publisher.accounts a", rows: [] }]);
  out = res(); await mod.publisherHandler(req({ method: "GET", headers: { cookie: "mzj_publisher=expired", origin: "" } }), out);
  assert.equal(out.body.account, null); activeSql.assertDone();
  // protected actions need a session; CSRF-style cross-site posts are blocked before any query
  activeSql = scriptedSql([]);
  out = res(); await mod.publisherHandler(req({ body: { action: "creator_info" }, headers: { origin: "https://evil.example.net", cookie: cookieHeader } }), out);
  assert.equal(out.statusCode, 403); assert.equal(activeSql.calls.length, 0);
  activeSql = scriptedSql([{ match: "from publisher.sessions s join publisher.accounts a", rows: [] }]);
  out = res(); await mod.publisherHandler(req({ body: { action: "publish", postId: POST }, headers: { cookie: "mzj_publisher=bad" } }), out);
  assert.equal(out.statusCode, 401); assert.equal(out.body.code, "login_required");
  // logout removes the session row and clears the cookie
  activeSql = scriptedSql([{ match: "delete from publisher.sessions where token_hash", check: (v) => assert.equal(v[0], hash(SESSION_TOKEN)) }]);
  out = res(); await mod.publisherHandler(req({ body: { action: "logout" }, headers: { cookie: cookieHeader } }), out);
  assert.equal(out.statusCode, 200); assert.match(out.headers["set-cookie"], /Max-Age=0/); activeSql.assertDone();

  // ---------------------------------------------------------------- 7. isolation between accounts
  activeSql = scriptedSql([sessionStep(), { match: "from publisher.posts where id=", check: (values, query) => { assert.equal(values[1], ACCOUNT); assert.match(query, /account_id=\?::uuid/); }, rows: [] }]);
  out = res(); await mod.publisherHandler(req({ body: { action: "cancel_draft", postId: POST }, headers: { cookie: cookieHeader } }), out);
  assert.equal(out.statusCode, 404); activeSql.assertDone();
  activeSql = scriptedSql([sessionStep()]);
  out = res(); await mod.publisherHandler(req({ body: { action: "cancel_draft", postId: "1; drop table x" }, headers: { cookie: cookieHeader } }), out);
  assert.equal(out.statusCode, 404, "a malformed id never reaches SQL");

  // ---------------------------------------------------------------- 8. prepare media
  const draftRow = (extra = {}) => ({ id: POST, account_id: ACCOUNT, status: "draft", title: null, settings: {}, media_key: `publisher/${ACCOUNT}/${POST}/clip.mp4`, media_name: "clip.mp4", media_type: "video/mp4", media_size: 3 * 1024 * 1024, duration_sec: 12, upload_state_encrypted: null, publish_id: null, provider_status: null, error: null, progress_percent: 0, created_at: new Date(), published_at: null, media_deleted_at: null, ...extra });
  const prepareBody = { action: "prepare_media", fileName: "My clip.mp4", mimeType: "video/mp4", fileSize: 5_000_000, durationSec: 12 };
  activeSql = scriptedSql([
    sessionStep(),
    { match: "where status='draft' and created_at<now()-interval '24 hours'", rows: [] },
    { match: "count(*) filter (where status='draft')", rows: [{ open: 0, today: 2 }] },
    { match: "insert into publisher.posts", check: (values) => { assert.equal(values[1], ACCOUNT); assert.match(values[2], new RegExp(`^publisher/${ACCOUNT}/${values[0]}/My-clip.mp4$`)); } },
  ]);
  out = res(); await mod.publisherHandler(req({ body: prepareBody, headers: { cookie: cookieHeader } }), out);
  activeSql.assertDone();
  assert.equal(out.statusCode, 200); assert.ok(UUID_RE().test(out.body.postId));
  const upload = new URL(out.body.uploadUrl);
  assert.equal(upload.protocol, "https:"); assert.ok(upload.pathname.includes(`/publisher/${ACCOUNT}/`)); assert.ok(upload.searchParams.get("X-Amz-Signature"));
  for (const bad of [{ mimeType: "application/pdf" }, { fileSize: 0 }, { fileSize: 2 * 1024 * 1024 * 1024 }]) {
    activeSql = scriptedSql([sessionStep()]);
    out = res(); await mod.publisherHandler(req({ body: { ...prepareBody, ...bad }, headers: { cookie: cookieHeader } }), out);
    assert.equal(out.statusCode, 400); assert.equal(out.body.code, "bad_media");
  }
  activeSql = scriptedSql([sessionStep(), { match: "where status='draft' and created_at<now()-interval '24 hours'", rows: [] }, { match: "count(*) filter (where status='draft')", rows: [{ open: 3, today: 3 }] }]);
  out = res(); await mod.publisherHandler(req({ body: prepareBody, headers: { cookie: cookieHeader } }), out);
  assert.equal(out.statusCode, 429); assert.equal(out.body.code, "limit_reached");

  // ---------------------------------------------------------------- 9. publish: creator re-check, chunked upload, storage cleanup
  const creatorData = { creator_avatar_url: "a", creator_username: "sara", creator_nickname: "Sara", privacy_level_options: ["SELF_ONLY", "PUBLIC_TO_EVERYONE"], comment_disabled: true, duet_disabled: false, stitch_disabled: false, max_video_post_duration_sec: 600 };
  const net = [];
  let initBody = null; let chunkPuts = 0; let deleted = 0;
  const SIZE = 3 * 1024 * 1024;
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url); const method = (init.method || "GET").toUpperCase(); net.push(`${method} ${new URL(href).pathname}`);
    const json = (payload, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, text: async () => JSON.stringify(payload) });
    if (href.includes("/post/publish/creator_info/query/")) { assert.equal(init.headers.Authorization, "Bearer ACCESS-TOKEN-PLAIN"); return json({ data: creatorData, error: { code: "ok" } }); }
    if (href.includes("/post/publish/video/init/")) { initBody = JSON.parse(init.body); return json({ data: { publish_id: "PUB-1", upload_url: "https://upload.tiktok.example/u/1" }, error: { code: "ok" } }); }
    if (href.includes("r2.cloudflarestorage.com") && method === "HEAD") return { ok: true, status: 200, headers: { get: (n) => (n === "content-length" ? String(SIZE) : null) } };
    if (href.includes("r2.cloudflarestorage.com") && method === "GET") return { ok: true, status: 206, arrayBuffer: async () => new ArrayBuffer(SIZE) };
    if (href.includes("r2.cloudflarestorage.com") && method === "DELETE") { deleted += 1; return { ok: true, status: 204 }; }
    if (href.startsWith("https://upload.tiktok.example/") && method === "PUT") { chunkPuts += 1; assert.equal(init.headers["Content-Range"], `bytes 0-${SIZE - 1}/${SIZE}`); return { ok: true, status: 201, text: async () => "" }; }
    throw new Error("Unexpected fetch " + method + " " + href);
  };
  const accountTokenRow = { access_token_encrypted: social.encryptSecret("ACCESS-TOKEN-PLAIN"), refresh_token_encrypted: social.encryptSecret("REFRESH-TOKEN-PLAIN"), token_expires_at: new Date(Date.now() + 3600_000), scopes: ["user.info.basic", "video.publish"] };
  let uploadStateValue = null;
  const publishBody = { action: "publish", postId: POST, title: "Great car", privacyLevel: "PUBLIC_TO_EVERYONE", allowComment: true, allowDuet: true, consent: true };
  activeSql = scriptedSql([
    sessionStep(),
    { match: "from publisher.posts where id=", rows: [draftRow()] },
    { match: "select access_token_encrypted,refresh_token_encrypted,token_expires_at,scopes from publisher.accounts", rows: [accountTokenRow] },
    { match: "update publisher.posts set status=case", check: (values) => { uploadStateValue = values.find((v) => typeof v === "string" && v.length > 80 && !/^[\[{]/.test(v)); }, rows: [] },
    { match: "from publisher.posts where id=", rows: () => [draftRow({ status: "uploading", upload_state_encrypted: uploadStateValue })] },
    { match: "update publisher.posts set status=case", rows: [] }, // progress after the chunk
    { match: "update publisher.posts set status=case", rows: [] }, // -> processing
    { match: "update publisher.posts set media_deleted_at=now()", check: (v) => assert.equal(v[0], POST) },
    { match: "from publisher.posts where id=", rows: [draftRow({ status: "processing", provider_status: "PROCESSING_UPLOAD", media_deleted_at: new Date() })] },
  ]);
  out = res(); await mod.publisherHandler(req({ body: publishBody, headers: { cookie: cookieHeader } }), out);
  activeSql.assertDone();
  assert.equal(out.statusCode, 200, JSON.stringify(out.body)); assert.equal(out.body.done, true); assert.equal(out.body.post.status, "processing");
  assert.equal(initBody.post_info.privacy_level, "PUBLIC_TO_EVERYONE");
  assert.equal(initBody.post_info.disable_comment, true, "TikTok says comments are off for this creator, so the request is forced off");
  assert.equal(initBody.post_info.disable_duet, false); assert.equal(initBody.post_info.disable_stitch, true);
  assert.deepEqual(initBody.source_info, { source: "FILE_UPLOAD", video_size: SIZE, chunk_size: SIZE, total_chunk_count: 1 });
  assert.equal(chunkPuts, 1); assert.equal(deleted, 1, "the stored video is removed as soon as TikTok has the file");
  assert.ok(net.indexOf("DELETE /bucket/publisher/" + ACCOUNT + "/" + POST + "/clip.mp4") > net.findIndex((x) => x.startsWith("PUT /u/1")), "storage copy is deleted only after the upload to TikTok");
  assert.ok(!JSON.stringify(out.body).includes("upload.tiktok"), "the TikTok upload address never reaches the browser");

  // visibility the creator does not offer is refused before anything is sent
  net.length = 0;
  activeSql = scriptedSql([sessionStep(), { match: "from publisher.posts where id=", rows: [draftRow()] }, { match: "select access_token_encrypted", rows: [accountTokenRow] }]);
  out = res(); await mod.publisherHandler(req({ body: { ...publishBody, privacyLevel: "FOLLOWER_OF_CREATOR" }, headers: { cookie: cookieHeader } }), out);
  assert.equal(out.statusCode, 400); assert.match(out.body.error, /not available/); assert.ok(!net.some((x) => x.includes("/video/init/")));
  // a video longer than the creator's limit is refused
  creatorData.max_video_post_duration_sec = 5;
  activeSql = scriptedSql([sessionStep(), { match: "from publisher.posts where id=", rows: [draftRow()] }, { match: "select access_token_encrypted", rows: [accountTokenRow] }]);
  out = res(); await mod.publisherHandler(req({ body: publishBody, headers: { cookie: cookieHeader } }), out);
  assert.equal(out.statusCode, 400); assert.match(out.body.error, /longer than/); creatorData.max_video_post_duration_sec = 600;
  // a post that was already sent cannot be sent twice
  activeSql = scriptedSql([sessionStep(), { match: "from publisher.posts where id=", rows: [draftRow({ status: "processing" })] }]);
  out = res(); await mod.publisherHandler(req({ body: publishBody, headers: { cookie: cookieHeader } }), out);
  assert.equal(out.statusCode, 400); assert.equal(out.body.code, "bad_state");

  // ---------------------------------------------------------------- 10. status refresh
  globalThis.fetch = async (url) => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ data: { status: "PUBLISH_COMPLETE" }, error: { code: "ok" } }) });
  activeSql = scriptedSql([
    sessionStep(),
    { match: "from publisher.posts where id=", rows: [draftRow({ status: "processing", publish_id: "PUB-1", media_deleted_at: new Date() })] },
    { match: "select access_token_encrypted", rows: [accountTokenRow] },
    { match: "update publisher.posts set status=case", check: (values) => assert.ok(values.includes("published")) },
    { match: "from publisher.posts where id=", rows: [draftRow({ status: "published", media_deleted_at: new Date() })] },
  ]);
  out = res(); await mod.publisherHandler(req({ body: { action: "refresh_status", postId: POST }, headers: { cookie: cookieHeader } }), out);
  activeSql.assertDone(); assert.equal(out.body.post.status, "published");

  // an expired access token is refreshed and the new tokens are stored encrypted
  let refreshedValues = [];
  globalThis.fetch = async (url) => {
    const href = String(url);
    const json = (payload) => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(payload) });
    if (href.endsWith("/v2/oauth/token/")) return json({ access_token: "NEW-ACCESS", refresh_token: "NEW-REFRESH", expires_in: 86400, refresh_expires_in: 31536000 });
    return json({ data: { creator_nickname: "Sara", privacy_level_options: ["SELF_ONLY"] }, error: { code: "ok" } });
  };
  activeSql = scriptedSql([
    sessionStep(),
    { match: "select access_token_encrypted", rows: [{ ...accountTokenRow, token_expires_at: new Date(Date.now() - 1000) }] },
    { match: "update publisher.accounts set access_token_encrypted", check: (values) => { refreshedValues = values; } },
  ]);
  out = res(); await mod.publisherHandler(req({ body: { action: "creator_info" }, headers: { cookie: cookieHeader } }), out);
  activeSql.assertDone(); assert.equal(out.statusCode, 200); assert.equal(out.body.creator.nickname, "Sara");
  assert.ok(!refreshedValues.map(String).join("|").includes("NEW-ACCESS"));
  assert.ok(refreshedValues.some((v) => typeof v === "string" && tryDecrypt(v) === "NEW-ACCESS"));
  // ... and when TikTok refuses the refresh the visitor is asked to log in again
  globalThis.fetch = async () => ({ ok: false, status: 400, headers: { get: () => null }, text: async () => JSON.stringify({ error: "invalid_grant" }) });
  activeSql = scriptedSql([sessionStep(), { match: "select access_token_encrypted", rows: [{ ...accountTokenRow, token_expires_at: new Date(Date.now() - 1000) }] }]);
  out = res(); await mod.publisherHandler(req({ body: { action: "creator_info" }, headers: { cookie: cookieHeader } }), out);
  assert.equal(out.statusCode, 401); assert.equal(out.body.code, "reconnect_required");

  // ---------------------------------------------------------------- 11. delete my data
  net.length = 0;
  globalThis.fetch = async (url, init = {}) => { net.push(`${(init.method || "GET").toUpperCase()} ${String(url)}`); return { ok: true, status: 200, headers: { get: () => null }, text: async () => "{}" }; };
  activeSql = scriptedSql([sessionStep(), { match: "delete from publisher.accounts", rows: [] }]);
  out = res(); await mod.publisherHandler(req({ body: { action: "delete_account" }, headers: { cookie: cookieHeader } }), out);
  assert.equal(out.statusCode, 400, "deletion needs an explicit confirmation");
  activeSql = scriptedSql([
    sessionStep(),
    { match: "select access_token_encrypted from publisher.accounts where id=", rows: [{ access_token_encrypted: accountTokenRow.access_token_encrypted }] },
    { match: "media_key is not null and media_deleted_at is null", rows: [{ id: POST, media_key: `publisher/${ACCOUNT}/${POST}/clip.mp4`, media_deleted_at: null }] },
    { match: "update publisher.posts set media_deleted_at=now()" },
    { match: "delete from publisher.accounts where id=", check: (v) => assert.equal(v[0], ACCOUNT) },
  ]);
  out = res(); await mod.publisherHandler(req({ body: { action: "delete_account", confirm: true }, headers: { cookie: cookieHeader } }), out);
  activeSql.assertDone(); assert.equal(out.statusCode, 200); assert.match(out.headers["set-cookie"], /Max-Age=0/);
  assert.ok(net.some((x) => x.startsWith("POST https://open.tiktokapis.com/v2/oauth/revoke/")), "TikTok access is revoked");
  assert.ok(net.some((x) => x.startsWith("DELETE ") && x.includes("r2.cloudflarestorage.com")), "stored videos are removed");

  // ---------------------------------------------------------------- 12. hourly cleanup + its cron endpoint
  globalThis.fetch = async () => ({ ok: true, status: 204 });
  activeSql = scriptedSql([
    { match: "where status='draft' and created_at<now()-interval '24 hours'", rows: [{ id: POST, media_key: "publisher/a/b/c.mp4", media_deleted_at: null }] },
    { match: "update publisher.posts set media_deleted_at=now()" },
    { match: "delete from publisher.posts where id=" },
    { match: "where status='uploading' and updated_at<now()-interval '2 hours'", rows: [{ id: OTHER, media_key: "publisher/a/b/d.mp4", media_deleted_at: null }] },
    { match: "update publisher.posts set status=case", check: (values) => assert.ok(values.includes("failed")) },
    { match: "update publisher.posts set media_deleted_at=now()" },
    { match: "status in ('failed','published','processing') and media_key is not null", rows: [] },
    { match: "delete from publisher.sessions where expires_at<now()" },
    { match: "delete from publisher.oauth_states where expires_at<now()-interval '1 hour'" },
  ]);
  const cleanup = await mod.runPublisherCleanup(activeSql);
  activeSql.assertDone(); assert.deepEqual(cleanup, { ok: true, staleDrafts: 1, stuckUploads: 1, leftoverFiles: 0 });
  const cron = load("server/internal/publisher-cleanup.ts").default;
  out = res(); await cron(req({ method: "GET", headers: {} }), out); assert.equal(out.statusCode, 401);
  out = res(); await cron(req({ method: "GET", headers: { authorization: "Bearer wrong" } }), out); assert.equal(out.statusCode, 401);
  out = res(); await cron(req({ method: "POST", headers: { authorization: "Bearer cron-secret-value" } }), out); assert.equal(out.statusCode, 405);

  // ---------------------------------------------------------------- 13. wiring: public routes, no platform login, existing integrations untouched
  const { resolveApiPermission } = load("server/_api-permissions.ts");
  assert.equal(resolveApiPermission("publisher", req({ body: { action: "publish" } })), null);
  assert.equal(resolveApiPermission("publisher/callback", req({ method: "GET" })), null);
  assert.ok(resolveApiPermission("marketing/direct-publish", req({ body: { action: "publish" } })), "the internal direct publish still requires its platform permission");
  const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
  const api = read("api/index.ts");
  for (const route of ['["publisher", publisherHandler]', '["publisher/callback", publisherCallbackHandler]', '["internal/publisher-cleanup", internalPublisherCleanupHandler]', '["tiktok/callback", directSocialCallback("tiktok")]', '["marketing/direct-publish", directPublishHandler]']) assert.ok(api.includes(route), route);
  assert.ok(JSON.parse(read("vercel.json")).crons.some((c) => c.path === "/api/internal/publisher-cleanup"));
  const app = read("src/App.tsx");
  assert.ok(app.indexOf("if (isPublicPublisher)") > 0 && app.indexOf("if (isPublicPublisher)") < app.indexOf("if (loading) return <PlatformLoadingPage />"), "the public pages render before any platform login check");
  for (const route of ['path="/publisher"', 'path="/publisher/privacy"', 'path="/publisher/terms"']) assert.ok(app.includes(route), route);
  const source = read("server/_publisher.ts");
  assert.ok(!/from "\.\/_direct-tiktok\.js"/.test(source) && !/getSessionUser|requireUser/.test(source), "the public module is independent from the internal TikTok flow and platform sessions");
  const page = read("src/publisher/PublisherPage.tsx");
  assert.ok(page.includes("Log in with TikTok") && page.includes("Music Usage Confirmation") && page.includes("Branded Content Policy") && page.includes("Disclose video content"));
  assert.ok(read("src/publisher/PublisherLegalPages.tsx").includes("Delete my data"));

  console.log("publisher tiktok checks OK");
})().catch((error) => { console.error(error); process.exit(1); });

function UUID_RE() { return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i; }
