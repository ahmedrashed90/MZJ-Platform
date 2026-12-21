import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { getSql, runSqlScript, withDatabaseAdvisoryLock } from "./_db.js";
import { createDeleteUrl, createDownloadUrl, createUploadUrl, headMediaObject, mediaStorageConfigured } from "./_media-storage.js";
import {
  addSeconds, array, clean, decryptJson, decryptSecret, encryptJson, encryptSecret, fetchJson, object, parseScopes, requestOrigin, tokenNearExpiry,
} from "./_direct-social.js";

// MZJ Publisher: the public, multi-user "post a video to your own TikTok account" product.
//
// It is deliberately separate from the internal «النشر المباشر» module (server/_direct-tiktok.ts):
// its own schema (publisher.*), its own visitor sessions, its own OAuth redirect (/api/publisher/callback)
// and per-account tokens. It shares only the TikTok app credentials and the token-encryption key, so the
// internal single-account flows, BulkPublish, Zernio and the other integrations are untouched.

type Sql = ReturnType<typeof getSql>;

const API = "https://open.tiktokapis.com";
const MB = 1024 * 1024;
const SINGLE_CHUNK_MAX = 64 * MB;
const CHUNK_SIZE = 32 * MB;
export const PUBLISHER_ALLOWED_VIDEO_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm"]);
export const PUBLISHER_PRIVACY_LEVELS = new Set(["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"]);
const SESSION_COOKIE = "mzj_publisher";
const STATE_COOKIE = "mzj_publisher_oauth";
const SESSION_DAYS = 14;
const MAX_OPEN_DRAFTS = 3;
const MAX_DRAFTS_PER_DAY = 30;
const MAX_STATES_PER_MINUTE = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PublisherError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const TIKTOK_ERRORS: Record<string, string> = {
  unaudited_client_can_only_post_to_private_accounts: "This app is still waiting for TikTok's approval. Until then, videos can only be posted to private accounts with the visibility «Only me».",
  privacy_level_option_mismatch: "The selected visibility is not available for this account. Refresh the account and choose from the list.",
  spam_risk_too_many_posts: "The daily posting limit for this account was reached. Please try again later.",
  spam_risk_user_banned_from_posting: "This account is temporarily blocked from posting on TikTok.",
  reached_active_user_cap: "The app reached its daily user limit. Please try again later.",
  access_token_invalid: "Your TikTok connection expired. Please log in with TikTok again.",
  scope_not_authorized: "The posting permission was not granted. Please log in again and allow all requested permissions.",
  rate_limit_exceeded: "Too many requests to TikTok. Please wait a minute and try again.",
};

function tiktokMessage(code: unknown, fallback: unknown) {
  const key = clean(code);
  return TIKTOK_ERRORS[key] || clean(fallback) || key || "TikTok could not complete the request";
}

/* ------------------------------------------------------------------ configuration */

export function publisherScopes() {
  return parseScopes(process.env.PUBLISHER_TIKTOK_SCOPES || "user.info.basic,video.publish");
}

export function publisherMaxVideoBytes() {
  const configured = Number(process.env.PUBLISHER_MAX_VIDEO_MB);
  const mb = Number.isFinite(configured) && configured > 0 ? Math.min(configured, 4096) : 1024;
  return Math.round(mb * MB);
}

export function publisherRedirectUri(request: VercelRequest) {
  const explicit = clean(process.env.PUBLISHER_TIKTOK_REDIRECT_URI);
  if (explicit) {
    const url = new URL(explicit);
    if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") throw new Error("Redirect URI must use HTTPS");
    return url.toString();
  }
  return `${requestOrigin(request)}/api/publisher/callback`;
}

export function publisherConfig(request: VercelRequest) {
  const missing: string[] = [];
  if (!clean(process.env.TIKTOK_DIRECT_CLIENT_KEY)) missing.push("TIKTOK_DIRECT_CLIENT_KEY");
  if (!clean(process.env.TIKTOK_DIRECT_CLIENT_SECRET)) missing.push("TIKTOK_DIRECT_CLIENT_SECRET");
  if (clean(process.env.MZJ_PLATFORM_TOKEN_ENCRYPTION_KEY || process.env.MZJ_TOKEN_ENCRYPTION_KEY).length < 32) missing.push("MZJ_PLATFORM_TOKEN_ENCRYPTION_KEY");
  let redirectUri = "";
  try { redirectUri = publisherRedirectUri(request); } catch { missing.push("PUBLISHER_TIKTOK_REDIRECT_URI / MZJ_PUBLIC_BASE_URL"); }
  return { configured: missing.length === 0, missing, redirectUri };
}

/* ------------------------------------------------------------------ schema */

const SCHEMA_VERSION = 1;
const SCHEMA_SQL = String.raw`begin;
set local lock_timeout = '5s';
create extension if not exists pgcrypto;
create schema if not exists publisher;

create table if not exists publisher.schema_state (
  id integer primary key check(id=1),
  version integer not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists publisher.accounts (
  id uuid primary key default gen_random_uuid(),
  open_id text not null unique,
  union_id text,
  display_name text,
  avatar_url text,
  scopes jsonb not null default '[]'::jsonb,
  access_token_encrypted text,
  refresh_token_encrypted text,
  token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  created_at timestamptz not null default now(),
  last_login_at timestamptz not null default now()
);

create table if not exists publisher.sessions (
  token_hash text primary key,
  account_id uuid not null references publisher.accounts(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists publisher_sessions_account_idx on publisher.sessions(account_id);
create index if not exists publisher_sessions_expiry_idx on publisher.sessions(expires_at);

create table if not exists publisher.oauth_states (
  state_hash text primary key,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists publisher_oauth_states_created_idx on publisher.oauth_states(created_at);

create table if not exists publisher.posts (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references publisher.accounts(id) on delete cascade,
  status text not null default 'draft' check(status in ('draft','uploading','processing','published','failed')),
  title text,
  settings jsonb not null default '{}'::jsonb,
  media_key text,
  media_name text,
  media_type text,
  media_size bigint,
  duration_sec numeric(10,2),
  upload_state_encrypted text,
  publish_id text,
  provider_status text,
  error text,
  progress_percent numeric(5,2) not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz,
  media_deleted_at timestamptz
);
create index if not exists publisher_posts_account_created_idx on publisher.posts(account_id, created_at desc);

insert into publisher.schema_state(id,version) values(1,1)
on conflict(id) do update set version=greatest(publisher.schema_state.version,1),updated_at=now();
commit;`;

let schemaReady: Promise<void> | null = null;

async function schemaVersion() {
  const sql = getSql();
  const [relation] = await sql<{ relation: string | null }[]>`select to_regclass('publisher.schema_state')::text as relation`;
  if (!relation?.relation) return 0;
  const [state] = await sql<{ version: number }[]>`select version from publisher.schema_state where id=1`;
  return Number(state?.version || 0);
}

export async function ensurePublisherSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      if ((await schemaVersion()) >= SCHEMA_VERSION) return;
      await withDatabaseAdvisoryLock("mzj:publisher:schema", async () => {
        if ((await schemaVersion()) < SCHEMA_VERSION) await runSqlScript(SCHEMA_SQL);
      });
    })().catch((error) => { schemaReady = null; throw error; });
  }
  await schemaReady;
}

/* ------------------------------------------------------------------ small helpers */

function hashToken(value: string) { return createHash("sha256").update(value).digest("hex"); }

export function safeFileName(value: unknown) {
  const name = clean(value).normalize("NFKC").replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/-+/g, "-").replace(/^[-.]+|[-.]+$/g, "");
  return (name || "video").slice(-120);
}

export function parseCookies(header: unknown) {
  const cookies: Record<string, string> = {};
  for (const part of String(header || "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    try { cookies[key] = decodeURIComponent(part.slice(index + 1).trim()); } catch { /* ignore malformed cookie */ }
  }
  return cookies;
}

function cookie(name: string, value: string, maxAgeSeconds: number) {
  const secure = process.env.VERCEL ? "; Secure" : "";
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}${secure}`;
}

function bodyObject(request: VercelRequest): Record<string, any> {
  if (request.body && typeof request.body === "object") return request.body as Record<string, any>;
  if (typeof request.body === "string") { try { return JSON.parse(request.body || "{}"); } catch { return {}; } }
  return {};
}

/** Browser POSTs must come from this site. Requests without an Origin header (non-browser clients) carry no cookie anyway. */
export function assertSameOrigin(request: VercelRequest) {
  const origin = clean(request.headers.origin);
  if (origin) {
    let expected = "";
    try { expected = requestOrigin(request); } catch { expected = ""; }
    if (!expected || origin !== expected) throw new PublisherError("bad_origin", "This request was blocked because it did not come from this site.", 403);
    return;
  }
  const site = clean(request.headers["sec-fetch-site"]);
  if (site && site !== "same-origin" && site !== "none") throw new PublisherError("bad_origin", "This request was blocked because it did not come from this site.", 403);
}

/* ------------------------------------------------------------------ TikTok protocol */

async function tokenRequest(body: Record<string, string>) {
  const result = await fetchJson(`${API}/v2/oauth/token/`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "cache-control": "no-cache" },
    body: new URLSearchParams({ client_key: clean(process.env.TIKTOK_DIRECT_CLIENT_KEY), client_secret: clean(process.env.TIKTOK_DIRECT_CLIENT_SECRET), ...body }),
  });
  const payload = result.payload;
  if (!result.ok || payload.error || !payload.access_token) throw new PublisherError("tiktok_token", tiktokMessage(payload.error, payload.error_description || `TikTok token ${result.status}`));
  return payload;
}

async function tiktokPost(accessToken: string, path: string, body: unknown, timeoutMs = 20000) {
  const result = await fetchJson(`${API}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "content-type": "application/json; charset=UTF-8" },
    body: JSON.stringify(body ?? {}),
    timeoutMs,
  });
  const error = object(result.payload.error);
  if (!result.ok || (clean(error.code) && clean(error.code) !== "ok")) {
    const failure = new PublisherError(clean(error.code) || "tiktok_error", tiktokMessage(error.code, error.message || `TikTok ${result.status}`));
    throw failure;
  }
  return object(result.payload.data);
}

async function fetchTikTokUser(accessToken: string) {
  const url = new URL(`${API}/v2/user/info/`);
  url.searchParams.set("fields", "open_id,union_id,avatar_url,display_name");
  const result = await fetchJson(url.toString(), { headers: { Authorization: `Bearer ${accessToken}` } });
  const error = object(result.payload.error);
  if (!result.ok || (clean(error.code) && clean(error.code) !== "ok")) throw new PublisherError("tiktok_user", tiktokMessage(error.code, error.message));
  const profile = object(object(result.payload.data).user);
  if (!clean(profile.open_id)) throw new PublisherError("tiktok_user", "Could not read your TikTok profile.");
  return profile;
}

export function creatorFromData(data: Record<string, any>) {
  return {
    avatarUrl: clean(data.creator_avatar_url),
    username: clean(data.creator_username),
    nickname: clean(data.creator_nickname),
    privacyLevelOptions: array(data.privacy_level_options).map(clean).filter((value) => PUBLISHER_PRIVACY_LEVELS.has(value)),
    commentDisabled: Boolean(data.comment_disabled),
    duetDisabled: Boolean(data.duet_disabled),
    stitchDisabled: Boolean(data.stitch_disabled),
    maxVideoPostDurationSec: Number(data.max_video_post_duration_sec || 0) || null,
  };
}

/* ------------------------------------------------------------------ login / session */

export async function createLoginState(sql: Sql) {
  const [recent] = await sql<{ count: number }[]>`select count(*)::int as count from publisher.oauth_states where created_at>now()-interval '1 minute'`;
  if (Number(recent?.count || 0) >= MAX_STATES_PER_MINUTE) throw new PublisherError("busy", "Too many login attempts right now. Please try again in a minute.", 429);
  await sql`delete from publisher.oauth_states where expires_at<now() or consumed_at is not null`;
  const state = randomBytes(32).toString("base64url");
  await sql`insert into publisher.oauth_states(state_hash,expires_at) values(${hashToken(state)},now()+interval '10 minutes')`;
  return state;
}

export async function consumeLoginState(sql: Sql, state: string) {
  if (!state) return false;
  const rows = await sql<{ state_hash: string }[]>`
    update publisher.oauth_states set consumed_at=now()
    where state_hash=${hashToken(state)} and consumed_at is null and expires_at>now()
    returning state_hash
  `;
  return rows.length === 1;
}

export async function startLogin(sql: Sql, request: VercelRequest, response: VercelResponse) {
  const config = publisherConfig(request);
  if (!config.configured) {
    console.error("MZJ Publisher is not configured", { missing: config.missing });
    throw new PublisherError("not_configured", "MZJ Publisher is not available right now.", 503);
  }
  const state = await createLoginState(sql);
  const url = new URL("https://www.tiktok.com/v2/auth/authorize/");
  url.searchParams.set("client_key", clean(process.env.TIKTOK_DIRECT_CLIENT_KEY));
  url.searchParams.set("scope", publisherScopes().join(","));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("disable_auto_auth", "1");
  // The state is also bound to this browser, so a link crafted by someone else cannot log a victim into the attacker's account.
  response.setHeader("Set-Cookie", cookie(STATE_COOKIE, state, 600));
  return { ok: true, authorizationUrl: url.toString() };
}

export type PublisherAccount = { id: string; displayName: string; avatarUrl: string; scopes: string[] };

async function upsertAccount(sql: Sql, profile: Record<string, any>, token: Record<string, any>, scopes: string[]) {
  const [row] = await sql<{ id: string }[]>`
    insert into publisher.accounts(open_id,union_id,display_name,avatar_url,scopes,access_token_encrypted,refresh_token_encrypted,token_expires_at,refresh_token_expires_at,last_login_at)
    values(${clean(profile.open_id)},${clean(profile.union_id) || null},${clean(profile.display_name) || null},${clean(profile.avatar_url) || null},${JSON.stringify(scopes)}::jsonb,
      ${encryptSecret(clean(token.access_token))},${clean(token.refresh_token) ? encryptSecret(clean(token.refresh_token)) : null},${addSeconds(token.expires_in)},${addSeconds(token.refresh_expires_in)},now())
    on conflict(open_id) do update set union_id=excluded.union_id,display_name=excluded.display_name,avatar_url=excluded.avatar_url,scopes=excluded.scopes,
      access_token_encrypted=excluded.access_token_encrypted,refresh_token_encrypted=excluded.refresh_token_encrypted,
      token_expires_at=excluded.token_expires_at,refresh_token_expires_at=excluded.refresh_token_expires_at,last_login_at=now()
    returning id::text as id
  `;
  return row.id;
}

async function createSession(sql: Sql, accountId: string) {
  await sql`delete from publisher.sessions where expires_at<now()`;
  const token = randomBytes(32).toString("hex");
  await sql`insert into publisher.sessions(token_hash,account_id,expires_at) values(${hashToken(token)},${accountId}::uuid,now()+${SESSION_DAYS}*interval '1 day')`;
  return token;
}

/** TikTok redirects here. Always ends in a redirect back to /publisher (never shows a raw error page). */
export async function publisherCallbackHandler(request: VercelRequest, response: VercelResponse) {
  response.setHeader("Cache-Control", "no-store");
  const back = (code: string, cookies: string[] = []) => {
    response.setHeader("Set-Cookie", [cookie(STATE_COOKIE, "", 0), ...cookies]);
    response.setHeader("Location", code ? `/publisher?error=${encodeURIComponent(code)}` : "/publisher");
    return response.status(302).end();
  };
  if (request.method !== "GET") return response.status(405).send("Method not allowed");
  try {
    const config = publisherConfig(request);
    if (!config.configured) return back("not_configured");
    await ensurePublisherSchema();
    const sql = getSql();
    const query = request.query || {};
    const state = clean(query.state);
    const bound = clean(parseCookies(request.headers.cookie)[STATE_COOKIE]);
    if (!state || !bound || state !== bound || !(await consumeLoginState(sql, state))) return back("state_invalid");
    if (clean(query.error)) return back("login_cancelled");
    const code = clean(query.code);
    if (!code) return back("login_failed");
    const token = await tokenRequest({ code, grant_type: "authorization_code", redirect_uri: config.redirectUri });
    const scopes = parseScopes(token.scope);
    for (const required of ["user.info.basic", "video.publish"]) if (!scopes.includes(required)) return back("scope_missing");
    const profile = await fetchTikTokUser(clean(token.access_token));
    const accountId = await upsertAccount(sql, profile, token, scopes);
    const session = await createSession(sql, accountId);
    return back("", [cookie(SESSION_COOKIE, session, SESSION_DAYS * 86400)]);
  } catch (error: any) {
    console.error("MZJ Publisher callback failed", { code: clean(error?.code), message: clean(error?.message) });
    return back("login_failed");
  }
}

export async function getPublisherAccount(sql: Sql, request: VercelRequest): Promise<PublisherAccount | null> {
  const token = clean(parseCookies(request.headers.cookie)[SESSION_COOKIE]);
  if (!token) return null;
  const [row] = await sql<{ id: string; display_name: string | null; avatar_url: string | null; scopes: unknown }[]>`
    select a.id::text as id,a.display_name,a.avatar_url,a.scopes
    from publisher.sessions s join publisher.accounts a on a.id=s.account_id
    where s.token_hash=${hashToken(token)} and s.expires_at>now()
  `;
  if (!row) return null;
  return { id: row.id, displayName: clean(row.display_name), avatarUrl: clean(row.avatar_url), scopes: array(row.scopes).map(clean) };
}

async function requireAccount(sql: Sql, request: VercelRequest) {
  const account = await getPublisherAccount(sql, request);
  if (!account) throw new PublisherError("login_required", "Please log in with TikTok to continue.", 401);
  return account;
}

async function logout(sql: Sql, request: VercelRequest, response: VercelResponse) {
  const token = clean(parseCookies(request.headers.cookie)[SESSION_COOKIE]);
  if (token) await sql`delete from publisher.sessions where token_hash=${hashToken(token)}`;
  response.setHeader("Set-Cookie", cookie(SESSION_COOKIE, "", 0));
  return { ok: true };
}

/* ------------------------------------------------------------------ per-account TikTok access */

async function accountAccess(sql: Sql, accountId: string) {
  const [row] = await sql<{ access_token_encrypted: string | null; refresh_token_encrypted: string | null; token_expires_at: string | Date | null; scopes: unknown }[]>`
    select access_token_encrypted,refresh_token_encrypted,token_expires_at,scopes from publisher.accounts where id=${accountId}::uuid
  `;
  if (!row?.access_token_encrypted) throw new PublisherError("reconnect_required", "Your TikTok connection expired. Please log in with TikTok again.", 401);
  let accessToken = decryptSecret(row.access_token_encrypted);
  if (tokenNearExpiry(row.token_expires_at)) {
    const refreshToken = decryptSecret(row.refresh_token_encrypted);
    if (!refreshToken) throw new PublisherError("reconnect_required", "Your TikTok connection expired. Please log in with TikTok again.", 401);
    try {
      const refreshed = await tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });
      accessToken = clean(refreshed.access_token);
      await sql`
        update publisher.accounts set access_token_encrypted=${encryptSecret(accessToken)},
          refresh_token_encrypted=${encryptSecret(clean(refreshed.refresh_token) || refreshToken)},
          token_expires_at=${addSeconds(refreshed.expires_in)},refresh_token_expires_at=${addSeconds(refreshed.refresh_expires_in)}
        where id=${accountId}::uuid
      `;
    } catch {
      throw new PublisherError("reconnect_required", "Your TikTok connection expired. Please log in with TikTok again.", 401);
    }
  }
  return { accessToken };
}

export async function creatorInfo(sql: Sql, accountId: string) {
  const { accessToken } = await accountAccess(sql, accountId);
  const data = await tiktokPost(accessToken, "/v2/post/publish/creator_info/query/", {});
  return { ok: true, creator: creatorFromData(data) };
}

/* ------------------------------------------------------------------ posts */

type PostRow = {
  id: string; account_id: string; status: string; title: string | null; settings: unknown; media_key: string | null; media_name: string | null;
  media_type: string | null; media_size: string | number | null; duration_sec: string | number | null; upload_state_encrypted: string | null;
  publish_id: string | null; provider_status: string | null; error: string | null; progress_percent: string | number | null;
  created_at: string | Date; published_at: string | Date | null; media_deleted_at: string | Date | null;
};

function iso(value: unknown) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}

export function publicPost(row: PostRow) {
  const settings = object(row.settings);
  return {
    id: row.id,
    status: row.status,
    title: clean(row.title),
    mediaName: clean(row.media_name),
    mediaSize: Number(row.media_size || 0),
    providerStatus: clean(row.provider_status),
    error: clean(row.error),
    progress: Number(row.progress_percent || 0),
    privacyLevel: clean(settings.privacyLevel),
    createdAtIso: iso(row.created_at),
    publishedAtIso: iso(row.published_at),
  };
}

async function loadPost(sql: Sql, accountId: string, postId: unknown): Promise<PostRow> {
  const id = clean(postId);
  if (!UUID.test(id)) throw new PublisherError("not_found", "Post not found.", 404);
  const [row] = await sql<PostRow[]>`
    select id::text as id,account_id::text as account_id,status,title,settings,media_key,media_name,media_type,media_size,duration_sec,upload_state_encrypted,publish_id,provider_status,error,progress_percent,created_at,published_at,media_deleted_at
    from publisher.posts where id=${id}::uuid and account_id=${accountId}::uuid
  `;
  if (!row) throw new PublisherError("not_found", "Post not found.", 404);
  return row;
}

export type PostPatch = {
  status?: string; providerStatus?: string | null; error?: string | null; uploadState?: Record<string, unknown> | null; progress?: number;
  published?: boolean; title?: string; mediaSize?: number; settings?: Record<string, unknown>; publishId?: string | null;
};

async function updatePost(sql: Sql, postId: string, patch: PostPatch) {
  const has = (key: keyof PostPatch) => Object.prototype.hasOwnProperty.call(patch, key);
  await sql`
    update publisher.posts set
      status=case when ${has("status")}::boolean then ${patch.status ?? null}::text else status end,
      provider_status=case when ${has("providerStatus")}::boolean then ${patch.providerStatus ?? null}::text else provider_status end,
      error=case when ${has("error")}::boolean then ${patch.error ?? null}::text else error end,
      upload_state_encrypted=case when ${has("uploadState")}::boolean then ${patch.uploadState ? encryptJson(patch.uploadState) : null}::text else upload_state_encrypted end,
      progress_percent=case when ${has("progress")}::boolean then ${Math.max(0, Math.min(100, Number(patch.progress || 0)))}::numeric else progress_percent end,
      published_at=case when ${patch.published === true}::boolean then now() else published_at end,
      title=case when ${has("title")}::boolean then ${patch.title ?? null}::text else title end,
      media_size=case when ${has("mediaSize")}::boolean then ${patch.mediaSize ?? null}::bigint else media_size end,
      settings=case when ${has("settings")}::boolean then ${JSON.stringify(patch.settings ?? {})}::jsonb else settings end,
      publish_id=case when ${has("publishId")}::boolean then ${patch.publishId ?? null}::text else publish_id end,
      updated_at=now()
    where id=${postId}::uuid
  `;
}

/** Videos are only kept until TikTok has them. Removes the stored file and remembers that it is gone. */
async function purgeMedia(sql: Sql, post: Pick<PostRow, "id" | "media_key" | "media_deleted_at">) {
  if (!post.media_key || post.media_deleted_at) return;
  try {
    const result = await fetch(createDeleteUrl(post.media_key), { method: "DELETE", signal: AbortSignal.timeout(15000) });
    if (!result.ok && result.status !== 404) return; // keep the marker unset so a later call retries
  } catch { return; }
  await sql`update publisher.posts set media_deleted_at=now(),updated_at=now() where id=${post.id}::uuid`;
}

async function purgeStaleDrafts(sql: Sql, limit = 20) {
  const stale = await sql<{ id: string; media_key: string | null; media_deleted_at: string | Date | null }[]>`
    select id::text as id,media_key,media_deleted_at from publisher.posts
    where status='draft' and created_at<now()-interval '24 hours' order by created_at limit ${limit}
  `;
  for (const post of stale) {
    await purgeMedia(sql, post);
    await sql`delete from publisher.posts where id=${post.id}::uuid and status='draft'`;
  }
  return stale.length;
}

/** Hourly housekeeping (cron): nothing a visitor uploaded stays in storage longer than it has to. */
export async function runPublisherCleanup(sql: Sql) {
  const drafts = await purgeStaleDrafts(sql, 50);
  const stuck = await sql<{ id: string; media_key: string | null; media_deleted_at: string | Date | null }[]>`
    select id::text as id,media_key,media_deleted_at from publisher.posts
    where status='uploading' and updated_at<now()-interval '2 hours' order by updated_at limit 50
  `;
  for (const post of stuck) {
    await updatePost(sql, post.id, { status: "failed", error: "The upload did not finish in time. Please post again.", providerStatus: "UPLOAD_TIMEOUT", uploadState: null });
    await purgeMedia(sql, post);
  }
  const leftovers = await sql<{ id: string; media_key: string | null; media_deleted_at: string | Date | null }[]>`
    select id::text as id,media_key,media_deleted_at from publisher.posts
    where status in ('failed','published','processing') and media_key is not null and media_deleted_at is null order by updated_at limit 50
  `;
  for (const post of leftovers) await purgeMedia(sql, post);
  await sql`delete from publisher.sessions where expires_at<now()`;
  await sql`delete from publisher.oauth_states where expires_at<now()-interval '1 hour'`;
  return { ok: true, staleDrafts: drafts, stuckUploads: stuck.length, leftoverFiles: leftovers.length };
}

export function draftAllowance(counts: { open: number; today: number }) {
  if (counts.open >= MAX_OPEN_DRAFTS) return "You already have videos waiting to be posted. Post or remove them first.";
  if (counts.today >= MAX_DRAFTS_PER_DAY) return "Daily upload limit reached. Please try again tomorrow.";
  return "";
}

async function prepareMedia(sql: Sql, account: PublisherAccount, body: Record<string, any>) {
  if (!mediaStorageConfigured()) throw new PublisherError("storage_unavailable", "Video upload is not available right now.", 503);
  const mimeType = clean(body.mimeType).toLowerCase();
  const fileSize = Number(body.fileSize);
  if (!PUBLISHER_ALLOWED_VIDEO_TYPES.has(mimeType)) throw new PublisherError("bad_media", "Unsupported video format. Use MP4, MOV or WebM.");
  if (!Number.isFinite(fileSize) || fileSize <= 0) throw new PublisherError("bad_media", "Invalid file size.");
  if (fileSize > publisherMaxVideoBytes()) throw new PublisherError("bad_media", `The video is larger than the ${Math.round(publisherMaxVideoBytes() / MB)} MB limit.`);
  await purgeStaleDrafts(sql);
  const [counts] = await sql<{ open: number; today: number }[]>`
    select count(*) filter (where status='draft')::int as open,count(*) filter (where created_at>now()-interval '24 hours')::int as today
    from publisher.posts where account_id=${account.id}::uuid
  `;
  const blocked = draftAllowance({ open: Number(counts?.open || 0), today: Number(counts?.today || 0) });
  if (blocked) throw new PublisherError("limit_reached", blocked, 429);
  const duration = Number(body.durationSec);
  const id = randomUUID();
  const key = `publisher/${account.id}/${id}/${safeFileName(body.fileName)}`;
  await sql`
    insert into publisher.posts(id,account_id,status,media_key,media_name,media_type,media_size,duration_sec)
    values(${id}::uuid,${account.id}::uuid,'draft',${key},${clean(body.fileName).slice(0, 200) || null},${mimeType},${Math.round(fileSize)},${Number.isFinite(duration) && duration > 0 ? duration : null})
  `;
  return { ok: true, postId: id, uploadUrl: createUploadUrl(key, 3600) };
}

async function cancelDraft(sql: Sql, account: PublisherAccount, postId: unknown) {
  const post = await loadPost(sql, account.id, postId);
  if (post.status !== "draft") throw new PublisherError("bad_state", "A video that was already sent cannot be removed.");
  await purgeMedia(sql, post);
  await sql`delete from publisher.posts where id=${post.id}::uuid and account_id=${account.id}::uuid and status='draft'`;
  return { ok: true };
}

export type PublisherPublishInput = {
  title: string; privacyLevel: string; disableComment: boolean; disableDuet: boolean; disableStitch: boolean;
  brandContentToggle: boolean; brandOrganicToggle: boolean; isAigc: boolean; consent: boolean;
};

export function normalizePublishInput(body: Record<string, any>): PublisherPublishInput {
  const input: PublisherPublishInput = {
    title: clean(body.title).slice(0, 2200),
    privacyLevel: clean(body.privacyLevel),
    disableComment: body.allowComment !== true,
    disableDuet: body.allowDuet !== true,
    disableStitch: body.allowStitch !== true,
    brandContentToggle: body.brandedContent === true,
    brandOrganicToggle: body.yourBrand === true,
    isAigc: body.isAigc === true,
    consent: body.consent === true,
  };
  if (!input.consent) throw new PublisherError("bad_input", "You must agree to TikTok's Music Usage Confirmation before posting.");
  if (!PUBLISHER_PRIVACY_LEVELS.has(input.privacyLevel)) throw new PublisherError("bad_input", "Choose who can view this video.");
  if (body.commercialDisclosure === true && !input.brandContentToggle && !input.brandOrganicToggle) {
    throw new PublisherError("bad_input", "Indicate whether the content promotes your own brand, a third party, or both.");
  }
  if (input.brandContentToggle && input.privacyLevel === "SELF_ONLY") throw new PublisherError("bad_input", "Branded content visibility cannot be set to private.");
  return input;
}

async function startPublish(sql: Sql, account: PublisherAccount, post: PostRow, input: PublisherPublishInput) {
  if (post.status !== "draft") throw new PublisherError("bad_state", "This video was already sent.");
  if (!post.media_key) throw new PublisherError("bad_state", "The video file is no longer available. Upload it again.");
  const { accessToken } = await accountAccess(sql, account.id);
  // Re-check the creator right before sending anything to TikTok.
  const creator = creatorFromData(await tiktokPost(accessToken, "/v2/post/publish/creator_info/query/", {}));
  if (!creator.privacyLevelOptions.includes(input.privacyLevel)) throw new PublisherError("bad_input", "The selected visibility is not available for this account right now.");
  if (input.disableComment === false && creator.commentDisabled) input.disableComment = true;
  if (input.disableDuet === false && creator.duetDisabled) input.disableDuet = true;
  if (input.disableStitch === false && creator.stitchDisabled) input.disableStitch = true;
  const duration = Number(post.duration_sec || 0);
  if (creator.maxVideoPostDurationSec && duration > creator.maxVideoPostDurationSec) {
    throw new PublisherError("bad_media", `The video (${Math.round(duration)} s) is longer than this account allows (${creator.maxVideoPostDurationSec} s).`);
  }
  const head = await headMediaObject(post.media_key);
  if (!head.exists || head.size <= 0) throw new PublisherError("bad_media", "The video file was not found. Upload it again.");
  const size = head.size;
  if (size > publisherMaxVideoBytes()) throw new PublisherError("bad_media", "The uploaded video is larger than the allowed limit.");
  const mimeType = clean(post.media_type).toLowerCase();
  if (!PUBLISHER_ALLOWED_VIDEO_TYPES.has(mimeType)) throw new PublisherError("bad_media", "Unsupported video format. Use MP4, MOV or WebM.");

  const chunkSize = size <= SINGLE_CHUNK_MAX ? size : CHUNK_SIZE;
  const totalChunks = size <= SINGLE_CHUNK_MAX ? 1 : Math.floor(size / CHUNK_SIZE);
  const postInfo: Record<string, unknown> = {
    title: input.title,
    privacy_level: input.privacyLevel,
    disable_duet: input.disableDuet,
    disable_comment: input.disableComment,
    disable_stitch: input.disableStitch,
    video_cover_timestamp_ms: 0,
    brand_content_toggle: input.brandContentToggle,
    brand_organic_toggle: input.brandOrganicToggle,
  };
  if (input.isAigc) postInfo.is_aigc = true;
  try {
    const data = await tiktokPost(accessToken, "/v2/post/publish/video/init/", {
      post_info: postInfo,
      source_info: { source: "FILE_UPLOAD", video_size: size, chunk_size: chunkSize, total_chunk_count: totalChunks },
    });
    const publishId = clean(data.publish_id);
    const uploadUrl = clean(data.upload_url);
    if (!publishId || !uploadUrl) throw new PublisherError("tiktok_error", "TikTok did not return an upload address.");
    await updatePost(sql, post.id, {
      status: "uploading", providerStatus: "UPLOADING", error: null, publishId, title: input.title, mediaSize: size, progress: 0,
      settings: { ...object(post.settings), privacyLevel: input.privacyLevel, allowComment: !input.disableComment, allowDuet: !input.disableDuet, allowStitch: !input.disableStitch, yourBrand: input.brandOrganicToggle, brandedContent: input.brandContentToggle, isAigc: input.isAigc, creatorNickname: creator.nickname },
      uploadState: { uploadUrl, size, chunkSize, totalChunks, nextChunk: 0, mimeType, startedAt: new Date().toISOString() },
    });
  } catch (error: any) {
    await updatePost(sql, post.id, { status: "failed", error: clean(error?.message), providerStatus: clean(error?.code) || "INIT_FAILED" });
    await purgeMedia(sql, post);
    throw error;
  }
  return continueUpload(sql, account, post.id, 45000);
}

async function continueUpload(sql: Sql, account: PublisherAccount, postId: string, budgetMs = 70000) {
  const started = Date.now();
  let post = await loadPost(sql, account.id, postId);
  if (post.status !== "uploading") return { ok: true, post: publicPost(post), done: true };
  const state = decryptJson(post.upload_state_encrypted);
  const size = Number(state.size);
  const chunkSize = Number(state.chunkSize);
  const totalChunks = Number(state.totalChunks);
  let nextChunk = Number(state.nextChunk || 0);
  const uploadUrl = clean(state.uploadUrl);
  if (!post.media_key || !uploadUrl || !size || !chunkSize || !totalChunks) {
    await updatePost(sql, post.id, { status: "failed", error: "The upload data is incomplete.", uploadState: null });
    await purgeMedia(sql, post);
    throw new PublisherError("bad_state", "The upload data is incomplete. Please post again.");
  }
  if (Date.now() - new Date(String(state.startedAt || 0)).getTime() > 55 * 60 * 1000) {
    await updatePost(sql, post.id, { status: "failed", error: "The TikTok upload address expired (one hour). Please post again.", uploadState: null });
    await purgeMedia(sql, post);
    throw new PublisherError("bad_state", "The TikTok upload address expired. Please post again.");
  }
  try {
    while (nextChunk < totalChunks && Date.now() - started < budgetMs) {
      const first = nextChunk * chunkSize;
      const last = nextChunk === totalChunks - 1 ? size - 1 : first + chunkSize - 1;
      const source = await fetch(createDownloadUrl(post.media_key, 900), { headers: { Range: `bytes=${first}-${last}` }, signal: AbortSignal.timeout(60000) });
      if (!(source.status === 206 || (source.status === 200 && first === 0 && last === size - 1))) throw new PublisherError("upload_failed", `Could not read the video from storage (${source.status}).`);
      const bytes = new Uint8Array(await source.arrayBuffer());
      if (bytes.byteLength !== last - first + 1) throw new PublisherError("upload_failed", "The video part read from storage has the wrong size.");
      const upload = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": clean(state.mimeType) || "video/mp4", "Content-Length": String(bytes.byteLength), "Content-Range": `bytes ${first}-${last}/${size}` },
        body: bytes,
        signal: AbortSignal.timeout(90000),
      });
      if (!(upload.status === 201 || upload.status === 206 || upload.status === 200)) throw new PublisherError("upload_failed", `TikTok rejected a part of the video (${upload.status}).`);
      nextChunk += 1;
      await updatePost(sql, post.id, { uploadState: { ...state, nextChunk }, progress: (nextChunk / totalChunks) * 100 });
    }
  } catch (error: any) {
    await updatePost(sql, post.id, { status: "failed", error: clean(error?.message), providerStatus: "UPLOAD_FAILED", uploadState: null });
    await purgeMedia(sql, post);
    throw error;
  }
  if (nextChunk >= totalChunks) {
    await updatePost(sql, post.id, { status: "processing", providerStatus: "PROCESSING_UPLOAD", uploadState: null, progress: 100 });
    // TikTok has the whole file now; the stored copy is no longer needed.
    await purgeMedia(sql, post);
  }
  post = await loadPost(sql, account.id, postId);
  return { ok: true, post: publicPost(post), done: post.status !== "uploading" };
}

async function refreshStatus(sql: Sql, account: PublisherAccount, postId: unknown) {
  const post = await loadPost(sql, account.id, postId);
  if (post.status !== "processing" || !post.publish_id) return { ok: true, post: publicPost(post) };
  const { accessToken } = await accountAccess(sql, account.id);
  const data = await tiktokPost(accessToken, "/v2/post/publish/status/fetch/", { publish_id: post.publish_id });
  const status = clean(data.status);
  if (status === "FAILED") {
    await updatePost(sql, post.id, { status: "failed", providerStatus: status, error: tiktokMessage(data.fail_reason, data.fail_reason) });
  } else if (status === "PUBLISH_COMPLETE") {
    await updatePost(sql, post.id, { status: "published", providerStatus: status, error: null, published: true });
  } else if (status) {
    await updatePost(sql, post.id, { providerStatus: status });
  }
  return { ok: true, post: publicPost(await loadPost(sql, account.id, post.id)) };
}

async function listPosts(sql: Sql, accountId: string) {
  const rows = await sql<PostRow[]>`
    select id::text as id,account_id::text as account_id,status,title,settings,media_key,media_name,media_type,media_size,duration_sec,upload_state_encrypted,publish_id,provider_status,error,progress_percent,created_at,published_at,media_deleted_at
    from publisher.posts where account_id=${accountId}::uuid and status<>'draft' order by created_at desc limit 20
  `;
  return rows.map(publicPost);
}

/** «Delete my data»: revokes TikTok access, removes stored videos, and erases the account, sessions and history. */
async function deleteAccount(sql: Sql, account: PublisherAccount, request: VercelRequest, response: VercelResponse, body: Record<string, any>) {
  if (body.confirm !== true) throw new PublisherError("bad_input", "Please confirm the deletion.");
  const [row] = await sql<{ access_token_encrypted: string | null }[]>`select access_token_encrypted from publisher.accounts where id=${account.id}::uuid`;
  if (row?.access_token_encrypted) {
    try {
      await fetchJson(`${API}/v2/oauth/revoke/`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_key: clean(process.env.TIKTOK_DIRECT_CLIENT_KEY), client_secret: clean(process.env.TIKTOK_DIRECT_CLIENT_SECRET), token: decryptSecret(row.access_token_encrypted) }),
      });
    } catch { /* deleting our copy must still succeed */ }
  }
  const media = await sql<{ id: string; media_key: string | null; media_deleted_at: string | Date | null }[]>`
    select id::text as id,media_key,media_deleted_at from publisher.posts where account_id=${account.id}::uuid and media_key is not null and media_deleted_at is null
  `;
  for (const post of media) await purgeMedia(sql, post);
  await sql`delete from publisher.accounts where id=${account.id}::uuid`; // sessions and posts go with it (on delete cascade)
  response.setHeader("Set-Cookie", cookie(SESSION_COOKIE, "", 0));
  return { ok: true };
}

/* ------------------------------------------------------------------ HTTP handler */

export async function publisherHandler(request: VercelRequest, response: VercelResponse) {
  response.setHeader("Cache-Control", "no-store");
  try {
    if (request.method !== "GET" && request.method !== "POST") return response.status(405).json({ ok: false, code: "bad_method", error: "Method not allowed" });
    await ensurePublisherSchema();
    const sql = getSql();
    if (request.method === "GET") {
      const account = await getPublisherAccount(sql, request);
      const config = publisherConfig(request);
      return response.status(200).json({
        ok: true,
        configured: config.configured,
        storageConfigured: mediaStorageConfigured(),
        account: account ? { displayName: account.displayName, avatarUrl: account.avatarUrl } : null,
        posts: account ? await listPosts(sql, account.id) : [],
        maxVideoMb: Math.round(publisherMaxVideoBytes() / MB),
        contactEmail: clean(process.env.PUBLISHER_CONTACT_EMAIL),
      });
    }
    assertSameOrigin(request);
    const body = bodyObject(request);
    const action = clean(body.action);
    if (action === "login_start") return response.status(200).json(await startLogin(sql, request, response));
    if (action === "logout") return response.status(200).json(await logout(sql, request, response));
    const account = await requireAccount(sql, request);
    switch (action) {
      case "creator_info": return response.status(200).json(await creatorInfo(sql, account.id));
      case "prepare_media": return response.status(200).json(await prepareMedia(sql, account, body));
      case "cancel_draft": return response.status(200).json(await cancelDraft(sql, account, body.postId));
      case "publish": return response.status(200).json(await startPublish(sql, account, await loadPost(sql, account.id, body.postId), normalizePublishInput(body)));
      case "continue_upload": return response.status(200).json(await continueUpload(sql, account, clean(body.postId)));
      case "refresh_status": return response.status(200).json(await refreshStatus(sql, account, body.postId));
      case "delete_account": return response.status(200).json(await deleteAccount(sql, account, request, response, body));
      default: return response.status(400).json({ ok: false, code: "bad_action", error: "Unsupported action" });
    }
  } catch (error: any) {
    if (error instanceof PublisherError) return response.status(error.status).json({ ok: false, code: error.code, error: error.message });
    console.error("MZJ Publisher API failed", { message: clean(error?.message) });
    if (!response.headersSent) return response.status(500).json({ ok: false, code: "server_error", error: "Something went wrong. Please try again." });
  }
}
