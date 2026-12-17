import crypto from "node:crypto";
import type { VercelRequest } from "@vercel/node";
import { adMetric, adMoneySar } from "../shared/campaign-ad-details.js";
import { windsorDirectPeriod } from "./_direct-windsor-snapchat.js";
import { syncTrackingCatalog } from "./_forward-ad-tracking.js";
import type { SessionUser } from "./_auth.js";
import {
  addSeconds, array, clean, clearConnection, consumeOAuthState, createOAuthState, decryptSecret,
  ensureDirectProviderConfigured, loadConnection, markConnectionError, object, parseScopes, recordDirectEvent,
  saveConnection, tokenNearExpiry, updateConnectionTokens, type Sql,
} from "./_direct-social.js";

// Read-only X (Twitter) Ads for "النشر المباشر", through X's official Ads MCP server.
// Own OAuth 2.0 (authorization code + PKCE) connection stored as "x_ads" in marketing.direct_social_connections.
// App credentials come from Vercel env vars only: X_ADS_CLIENT_ID / X_ADS_CLIENT_SECRET (optional X_ADS_REDIRECT_URI).
// Scopes are read-only (ads.read + offline.access): nothing is created, edited, paused or paid from here, and only
// read tools are ever called (see READ_TOOLS).

const AUTHORIZE_URL = "https://x.com/i/oauth2/authorize";
const TOKEN_URL = "https://api.x.com/2/oauth2/token";
const MCP_URL = "https://ads-api.x.com/mcp";
const SCOPES = ["ads.read", "offline.access"];
const PROTOCOL_VERSION = "2025-03-26";
const MAX_PROBE_CHARS = 12000;

/** The only MCP tools this module may call. Writers (create_*, update_*, activate_*, delete_*) are never listed. */
export const X_ADS_READ_TOOLS = [
  "list_ads_accounts", "list_campaigns", "get_campaign", "list_line_items", "list_promoted_posts", "get_account_stats",
] as const;
type ReadTool = (typeof X_ADS_READ_TOOLS)[number];

function codeChallenge(verifier: string) { return crypto.createHash("sha256").update(verifier).digest("base64url"); }

function clientId() { return clean(process.env.X_ADS_CLIENT_ID); }
function basicAuth() {
  return `Basic ${Buffer.from(`${clientId()}:${clean(process.env.X_ADS_CLIENT_SECRET)}`).toString("base64")}`;
}

function tokenMessage(payload: any, status: number) {
  const body = object(payload);
  const text = clean(body.error_description || body.detail || body.title || body.error || body.message);
  if (body.error === "invalid_grant") return "انتهت صلاحية ربط X Ads أو تم إلغاؤه. أعد ربط الحساب.";
  return text || `X ${status}`;
}

async function tokenRequest(body: Record<string, string>) {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: basicAuth() },
    body: new URLSearchParams({ client_id: clientId(), ...body }),
    signal: AbortSignal.timeout(30000),
  });
  const text = await response.text();
  let payload: any = {};
  try { payload = text ? JSON.parse(text) : {}; } catch { payload = { raw: text.slice(0, 200) }; }
  if (!response.ok || !payload.access_token) throw new Error(tokenMessage(payload, response.status));
  return payload;
}

export async function startXAdsOAuth(sql: Sql, user: SessionUser, request: VercelRequest) {
  const config = ensureDirectProviderConfigured("x_ads", request);
  const verifier = crypto.randomBytes(48).toString("base64url");
  const state = await createOAuthState(sql, user, "x_ads", request, verifier);
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId());
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("scope", SCOPES.join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", codeChallenge(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  await recordDirectEvent(sql, user, "x_ads", "oauth_started", "success", { redirectUri: config.redirectUri });
  return { ok: true, authorizationUrl: url.toString() };
}

export async function completeXAdsCallback(sql: Sql, user: SessionUser, request: VercelRequest) {
  const query = request.query || {};
  const { returnOrigin, codeVerifier } = await consumeOAuthState(sql, user, "x_ads", clean(query.state));
  try {
    if (clean(query.error)) throw new Error(clean(query.error_description) || "تم إلغاء الربط من X");
    const code = clean(query.code);
    if (!code) throw new Error("لم يتم استلام كود التفويض من X");
    const config = ensureDirectProviderConfigured("x_ads", request);
    const token = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: config.redirectUri, code_verifier: codeVerifier });
    const scopes = parseScopes(token.scope || SCOPES.join(" "));
    if (!scopes.includes("ads.read")) throw new Error("لم يتم منح صلاحية قراءة إعلانات X. أعد الربط ووافق على الصلاحية.");
    const refreshToken = clean(token.refresh_token);
    if (!refreshToken) throw new Error("X لم يرجع refresh token. أعد الربط ووافق على كل الصلاحيات.");
    await saveConnection(sql, user, "x_ads", {
      accountId: "x-ads", accountName: "X Ads", profile: {}, scopes,
      accessToken: clean(token.access_token), refreshToken, tokenExpiresAt: addSeconds(token.expires_in), refreshTokenExpiresAt: null,
    });
    await recordDirectEvent(sql, user, "x_ads", "connected", "success", { scopes });
    return { returnOrigin, status: "connected" as const, accountName: "X Ads", message: "تم ربط X Ads للقراءة فقط." };
  } catch (error: any) {
    await recordDirectEvent(sql, user, "x_ads", "connect_failed", "error", { message: clean(error?.message) });
    return { returnOrigin, status: "error" as const, message: clean(error?.message) || "تعذر ربط X Ads" };
  }
}

async function xAdsAccess(sql: Sql) {
  const row = await loadConnection(sql, "x_ads");
  if (!row?.connected || !row.access_token_encrypted) throw new Error("X Ads غير مربوط في النشر المباشر");
  let accessToken = decryptSecret(row.access_token_encrypted);
  if (tokenNearExpiry(row.token_expires_at)) {
    const refreshToken = decryptSecret(row.refresh_token_encrypted);
    if (!refreshToken) { await markConnectionError(sql, "x_ads", "انتهت صلاحية الربط", true); throw new Error("انتهت صلاحية ربط X Ads. أعد ربط الحساب."); }
    try {
      const refreshed = await tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });
      accessToken = clean(refreshed.access_token);
      // X rotates refresh tokens: always keep the newest one.
      await updateConnectionTokens(sql, "x_ads", row.access_token_encrypted, {
        accessToken, refreshToken: clean(refreshed.refresh_token) || refreshToken, tokenExpiresAt: addSeconds(refreshed.expires_in),
      });
    } catch (error: any) {
      const message = clean(error?.message);
      await markConnectionError(sql, "x_ads", message, /انتهت صلاحية|إلغاء/.test(message));
      throw new Error(`تعذر تجديد ربط X Ads: ${message}`);
    }
  }
  return { accessToken, row };
}

export async function disconnectXAds(sql: Sql, user: SessionUser) {
  const row = await loadConnection(sql, "x_ads");
  const encrypted = row?.access_token_encrypted;
  if (encrypted && clientId()) {
    try {
      await fetch("https://api.x.com/2/oauth2/revoke", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", authorization: basicAuth() },
        body: new URLSearchParams({ token: decryptSecret(encrypted), token_type_hint: "access_token", client_id: clientId() }),
        signal: AbortSignal.timeout(15000),
      });
    } catch { /* local disconnect must still succeed */ }
  }
  await clearConnection(sql, "x_ads");
  await recordDirectEvent(sql, user, "x_ads", "disconnected", "success");
  return { ok: true };
}

/* ------------------------------------------------------------------ MCP client (read-only) */

function mcpError(status: number, payload: any) {
  if (status === 401) return "رفض X التوكن (401). أعد ربط X Ads.";
  if (status === 403) return "X رفض الوصول (403): تأكد أن التطبيق مربوط بخطة Ads Starter وأن حسابك له صلاحية على الحساب الإعلاني.";
  const message = clean(object(payload?.error).message || payload?.message || payload?.detail || payload?.raw);
  return message || `X Ads MCP ${status}`;
}

/** Streamable-HTTP responses may be plain JSON or SSE frames. Return the JSON-RPC message that answers `id`. */
export function parseMcpBody(text: string, contentType: string, id?: number) {
  const messages: any[] = [];
  if (/text\/event-stream/i.test(contentType) || /^\s*(event|data):/m.test(text)) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
      if (!data) continue;
      try { messages.push(JSON.parse(data)); } catch { /* ignore non-JSON keep-alives */ }
    }
  } else {
    try { const parsed = text ? JSON.parse(text) : null; if (parsed) messages.push(...(Array.isArray(parsed) ? parsed : [parsed])); } catch { /* handled below */ }
  }
  return id === undefined ? messages[0] : messages.find((message) => message?.id === id) || messages[0];
}

type McpSession = { call: (method: string, params?: unknown) => Promise<any> };

async function openMcpSession(accessToken: string): Promise<McpSession> {
  let nextId = 1;
  let sessionId = "";
  async function post(body: Record<string, unknown>, expectReply: boolean) {
    const headers: Record<string, string> = {
      "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${accessToken}`,
      "mcp-protocol-version": PROTOCOL_VERSION,
    };
    if (sessionId) headers["mcp-session-id"] = sessionId;
    const response = await fetch(MCP_URL, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(45000) });
    const text = await response.text();
    const header = response.headers.get("mcp-session-id");
    if (header) sessionId = header;
    if (!response.ok) {
      let payload: any = {};
      try { payload = JSON.parse(text); } catch { payload = { raw: text.slice(0, 200) }; }
      throw new Error(mcpError(response.status, payload));
    }
    if (!expectReply) return null;
    const message = parseMcpBody(text, response.headers.get("content-type") || "", body.id as number);
    if (!message) throw new Error("رد X Ads MCP غير مفهوم");
    if (message.error) throw new Error(clean(message.error.message) || "X Ads MCP error");
    return message.result;
  }
  await post({ jsonrpc: "2.0", id: nextId++, method: "initialize", params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "mzj-platform", version: "1.0" } } }, true);
  await post({ jsonrpc: "2.0", method: "notifications/initialized" }, false).catch(() => undefined);
  return { call: (method, params) => post({ jsonrpc: "2.0", id: nextId++, method, params: params ?? {} }, true) };
}

function toolText(result: any) {
  const content = array(result?.content).map((item) => clean(item?.text)).filter(Boolean).join("\n");
  if (result?.isError) throw new Error(content.slice(0, 300) || "أداة X Ads رجعت خطأ");
  try { return JSON.parse(content); } catch { return content; }
}

async function callReadTool(session: McpSession, name: ReadTool, args: Record<string, unknown>) {
  if (!X_ADS_READ_TOOLS.includes(name)) throw new Error("أداة غير مسموحة (قراءة فقط)");
  return toolText(await session.call("tools/call", { name, arguments: args }));
}

/** Find the first account id in a list_ads_accounts payload without assuming its exact shape. */
export function firstAccountId(payload: unknown): string {
  const stack: unknown[] = [payload];
  while (stack.length) {
    const node = stack.shift();
    if (Array.isArray(node)) { stack.push(...node); continue; }
    if (node && typeof node === "object") {
      const record = node as Record<string, unknown>;
      const id = clean(record.account_id ?? record.id_str ?? record.id);
      if (id && /^[A-Za-z0-9]{3,32}$/.test(id) && (record.name !== undefined || record.account_id !== undefined || record.timezone !== undefined)) return id;
      stack.push(...Object.values(record));
    }
  }
  return "";
}

function accountArgName(schema: unknown) {
  const properties = object(object(schema).properties);
  return Object.keys(properties).find((key) => /^account(_id)?$/i.test(key)) || Object.keys(properties).find((key) => /account/i.test(key)) || "account_id";
}

function clip(value: unknown) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > MAX_PROBE_CHARS ? `${text.slice(0, MAX_PROBE_CHARS)}…` : text;
}

/* ------------------------------------------------------------------ campaigns, ads and numbers (read-only) */

const DAY_MS = 86400000;
const HOUR_MS = 3600000;
const STATS_GROUPS = "ENGAGEMENT,BILLING";
const STATS_PLACEMENT = "ALL_ON_TWITTER";
const STATS_BATCH = 20; // X accepts at most 20 entity ids per stats request.
const STATS_WINDOW_DAYS = 7; // ... and at most 7 days per request.
const POOL = 3;

type Metrics = { impressions: number; clicks: number; linkClicks: number; engagements: number; spendMicro: number };
const emptyMetrics = (): Metrics => ({ impressions: 0, clicks: 0, linkClicks: 0, engagements: 0, spendMicro: 0 });

/** X returns each metric as an array (one value per time bucket) or null. Sum what is present. */
export function sumMetric(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((total: number, item) => total + sumMetric(item), 0);
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

/** Add one get_account_stats response (data[].id + id_data[].metrics) into per-entity totals. */
export function addStatsPayload(target: Map<string, Metrics>, payload: unknown) {
  for (const row of array(object(payload).data)) {
    const id = clean(row?.id);
    if (!id) continue;
    const total = target.get(id) || emptyMetrics();
    for (const part of array(row?.id_data)) {
      const m = object(part?.metrics);
      total.impressions += sumMetric(m.impressions);
      total.clicks += sumMetric(m.clicks);
      total.linkClicks += sumMetric(m.url_clicks);
      total.engagements += sumMetric(m.engagements);
      total.spendMicro += sumMetric(m.billed_charge_local_micro);
    }
    target.set(id, total);
  }
}

/** Riyadh calendar days [since, until] as <=7-day, whole-hour UTC windows. The end is exclusive and never in the future. */
export function statsWindows(since: string, until: string, now = new Date()) {
  const start = new Date(`${since}T00:00:00+03:00`).getTime();
  const end = Math.min(new Date(`${until}T00:00:00+03:00`).getTime() + DAY_MS, Math.floor(now.getTime() / HOUR_MS) * HOUR_MS);
  const windows: { start: string; end: string }[] = [];
  for (let from = start; from < end; from += STATS_WINDOW_DAYS * DAY_MS) {
    const to = Math.min(from + STATS_WINDOW_DAYS * DAY_MS, end);
    windows.push({ start: new Date(from).toISOString().replace(".000Z", "Z"), end: new Date(to).toISOString().replace(".000Z", "Z") });
  }
  return windows;
}

async function pool<T>(items: T[], work: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(POOL, items.length) }, async () => {
    while (next < items.length) { const item = items[next++]; await work(item); }
  }));
}

async function listAll(session: McpSession, name: ReadTool, args: Record<string, unknown>, pages = 10) {
  const rows: any[] = [];
  let cursor = "";
  for (let page = 0; page < pages; page++) {
    const payload = object(await callReadTool(session, name, { ...args, count: 200, ...(cursor ? { cursor } : {}) }));
    rows.push(...array(payload.data));
    cursor = clean(payload.next_cursor);
    if (!cursor) break;
  }
  return rows;
}

async function entityStats(session: McpSession, accountId: string, entity: "CAMPAIGN" | "PROMOTED_TWEET", ids: string[], since: string, until: string) {
  const totals = new Map<string, Metrics>();
  const jobs: { ids: string[]; window: { start: string; end: string } }[] = [];
  for (const window of statsWindows(since, until)) for (let i = 0; i < ids.length; i += STATS_BATCH) jobs.push({ ids: ids.slice(i, i + STATS_BATCH), window });
  await pool(jobs, async (job) => {
    addStatsPayload(totals, await callReadTool(session, "get_account_stats", {
      account_id: accountId, entity, entity_ids: job.ids.join(","), start_time: job.window.start, end_time: job.window.end,
      granularity: "TOTAL", metric_groups: STATS_GROUPS, placement: STATS_PLACEMENT,
    }));
  });
  return totals;
}

const ratio = (n: number | null, d: number | null, m = 1) => n !== null && d !== null && d > 0 ? n * m / d : null;
const safeId = (value: unknown) => { const id = clean(value); return /^[A-Za-z0-9_.:-]{1,64}$/.test(id) ? id : ""; };
const microToUnit = (micro: number) => Math.round(micro) / 1_000_000;

type Query = { accountId?: string; campaignId?: string; datePreset?: string; since?: string; until?: string };

export async function xAdsConnected(sql: Sql) {
  try { const row = await loadConnection(sql, "x_ads"); return Boolean(row?.connected && row.access_token_encrypted); }
  catch { return false; }
}

async function accountsOf(session: McpSession) {
  const rows = await listAll(session, "list_ads_accounts", {}, 3);
  return rows.filter((row) => !row?.deleted && safeId(row?.id)).map((row) => ({ id: clean(row.id), name: clean(row.name) || clean(row.id) }));
}

function campaignStatus(campaign: any) { return clean(campaign?.effective_status || campaign?.entity_status) || "UNKNOWN"; }

export async function xAdsOverview(sql: Sql, query: Query) {
  const { accessToken } = await xAdsAccess(sql);
  const session = await openMcpSession(accessToken);
  const period = windsorDirectPeriod(query);
  const accounts = await accountsOf(session);
  const wanted = clean(query.accountId);
  const selected = accounts.find((account) => account.id === wanted) || accounts[0];
  if (!selected) return { ok: true, source: "x_ads", platform: "x", configured: true, note: "لا توجد حسابات إعلانية في X لهذا الربط.", accounts: [], selectedAccountId: "", currency: "", campaigns: [], warnings: [], incomplete: false };
  const [campaigns, lineItems] = await Promise.all([listAll(session, "list_campaigns", { account_id: selected.id }), listAll(session, "list_line_items", { account_id: selected.id })]);
  const objectives = new Map<string, string>();
  for (const item of lineItems) { const id = clean(item?.campaign_id); if (id && !objectives.has(id) && clean(item?.objective)) objectives.set(id, clean(item.objective)); }
  const live = campaigns.filter((campaign) => !campaign?.deleted && safeId(campaign?.id) && clean(campaign?.created_at).slice(0, 10) <= period.until);
  const stats = await entityStats(session, selected.id, "CAMPAIGN", live.map((campaign) => clean(campaign.id)), period.since, period.until);
  const rows = live.map((campaign) => {
    const m = stats.get(clean(campaign.id)) || emptyMetrics();
    const currency = /^[A-Z]{3}$/.test(clean(campaign.currency).toUpperCase()) ? clean(campaign.currency).toUpperCase() : "";
    const spend = currency ? microToUnit(m.spendMicro) : null;
    return {
      id: clean(campaign.id), name: clean(campaign.name) || clean(campaign.id), accountId: selected.id, accountName: selected.name, currency,
      status: campaignStatus(campaign), objective: objectives.get(clean(campaign.id)) || "",
      spend, spendSar: adMoneySar(spend, currency), hasDelivery: m.impressions > 0 || (spend ?? 0) > 0,
      impressions: m.impressions, clicks: m.clicks, leads: null, linkClicks: m.linkClicks, engagements: m.engagements, videoViews: null,
      ctr: ratio(m.clicks, m.impressions, 100), cpm: ratio(spend, m.impressions, 1000), cpc: ratio(spend, m.clicks), costPerLead: null,
    };
  }).sort((a, b) => (b.spend ?? -1) - (a.spend ?? -1));
  return {
    ok: true, source: "x_ads", platform: "x", configured: true, note: "",
    accounts: accounts.map((account) => ({ ...account, currency: account.id === selected.id ? rows.find((row) => row.currency)?.currency || "" : "" })),
    selectedAccountId: selected.id, currency: rows.find((row) => row.currency)?.currency || "",
    campaigns: rows, period: { since: period.since, until: period.until, preset: period.preset },
    warnings: ["الأرقام من X مباشرة (مواضع X فقط، بدون شبكة الناشرين)."], incomplete: false,
  };
}

const tweetTextCache = new Map<string, { at: number; text: string }>();
/** Pure: the visible text of an X oEmbed `html` value (first paragraph, tags and entities removed, shortened). */
export function oembedText(html: unknown, max = 70): string {
  const match = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(String(html || ""));
  if (!match) return "";
  const text = match[1].replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max).trim()}…` : text;
}
/** Promoted posts carry only a tweet id; X's public oEmbed gives the visible text so the post can be recognised.
 * Best effort and read-only: a failure keeps the id-based name. */
async function tweetTexts(tweetIds: string[]) {
  const result = new Map<string, string>();
  const wanted = [...new Set(tweetIds.filter((id) => /^\d{5,25}$/.test(id)))].slice(0, 40);
  await pool(wanted, async (id) => {
    const cached = tweetTextCache.get(id);
    if (cached && Date.now() - cached.at < 6 * 3600_000) { if (cached.text) result.set(id, cached.text); return; }
    try {
      const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 4000);
      const response = await fetch(`https://publish.twitter.com/oembed?omit_script=1&dnt=true&url=${encodeURIComponent(`https://x.com/i/status/${id}`)}`, { signal: controller.signal }).finally(() => clearTimeout(timer));
      const text = response.ok ? oembedText(((await response.json()) as any)?.html) : "";
      tweetTextCache.set(id, { at: Date.now(), text });
      if (text) result.set(id, text);
    } catch { /* keep the id-based name */ }
  });
  return result;
}

async function campaignHierarchy(session: McpSession, accountId: string, campaignId: string) {
  const [campaign, lineItems] = await Promise.all([
    callReadTool(session, "get_campaign", { account_id: accountId, campaign_id: campaignId }).then((payload) => object(object(payload).data)),
    listAll(session, "list_line_items", { account_id: accountId, campaign_ids: campaignId }),
  ]);
  const groups = lineItems.filter((item) => !item?.deleted && safeId(item?.id)).map((item) => ({ groupId: clean(item.id), groupName: clean(item.name) || clean(item.id) }));
  const posts = groups.length
    ? (await listAll(session, "list_promoted_posts", { account_id: accountId, line_item_ids: groups.map((group) => group.groupId).join(",") })).filter((post) => !post?.deleted && safeId(post?.id))
    : [];
  const texts = await tweetTexts(posts.map((post) => clean(post.tweet_id)));
  const ads = posts.map((post) => {
    const group = groups.find((item) => item.groupId === clean(post.line_item_id));
    const tweet = clean(post.tweet_id);
    const text = texts.get(tweet);
    return { adId: clean(post.id), name: text ? `${text} · ${tweet.slice(-6)}` : tweet ? `منشور ممول ${tweet}` : `إعلان ${clean(post.id)}`, groupId: group?.groupId || clean(post.line_item_id), groupName: group?.groupName || "", creativeId: clean(post.id), status: clean(post.approval_status) };
  });
  return { campaign, groups, ads };
}

export async function xAdsCampaignDetails(sql: Sql, query: Query) {
  const accountId = safeId(query.accountId), campaignId = safeId(query.campaignId);
  if (!accountId || !campaignId) throw new Error("حدد الحساب والحملة");
  const { accessToken } = await xAdsAccess(sql);
  const session = await openMcpSession(accessToken);
  const period = windsorDirectPeriod(query);
  const { campaign, groups, ads } = await campaignHierarchy(session, accountId, campaignId);
  const currency = /^[A-Z]{3}$/.test(clean(campaign.currency).toUpperCase()) ? clean(campaign.currency).toUpperCase() : "";
  const stats = await entityStats(session, accountId, "PROMOTED_TWEET", ads.map((ad) => ad.adId), period.since, period.until);
  const rows = ads.map((ad) => {
    const m = stats.get(ad.adId) || emptyMetrics();
    const spend = currency ? microToUnit(m.spendMicro) : null;
    return { adId: ad.adId, name: ad.name, groupName: ad.groupName, spend, spendSar: adMoneySar(spend, currency), impressions: m.impressions, clicks: m.clicks, leads: null, engagements: m.engagements, ctr: ratio(m.clicks, m.impressions, 100), cpc: ratio(spend, m.clicks), costPerLead: null };
  }).sort((a, b) => (b.spend ?? -1) - (a.spend ?? -1));
  const warnings: string[] = [];
  if (!rows.length) warnings.push("لا توجد إعلانات (منشورات ممولة) لهذه الحملة في X.");
  return {
    ok: true, source: "x_ads", platform: "x", accountId, campaignId, campaignName: clean(campaign.name) || campaignId, currency,
    period: { since: period.since, until: period.until, preset: period.preset }, ads: rows,
    groups: groups.map((group) => ({ groupId: group.groupId, groupName: group.groupName })), incomplete: false, warnings,
  };
}

/** Verified ids only: campaign, line item (ad group) and promoted post (ad). Nothing is guessed. */
export async function syncXAdsCatalog(sql: Sql) {
  const { accessToken } = await xAdsAccess(sql);
  const session = await openMcpSession(accessToken);
  let synced = 0;
  for (const account of await accountsOf(session)) {
    const campaigns = (await listAll(session, "list_campaigns", { account_id: account.id })).filter((campaign) => !campaign?.deleted && safeId(campaign?.id));
    for (const campaign of campaigns) {
      const { groups, ads } = await campaignHierarchy(session, account.id, clean(campaign.id));
      const lineItems = await listAll(session, "list_line_items", { account_id: account.id, campaign_ids: clean(campaign.id) });
      await syncTrackingCatalog(sql, "x", account.id, clean(campaign.id), { groups, ads }, clean(campaign.name), clean(lineItems.find((item) => clean(item?.objective))?.objective));
      synced++;
    }
  }
  return { synced };
}

const CATALOG_MAX_AGE_MS = 2 * 60 * 60 * 1000;
/** Refresh at most every two hours; a failure keeps the last saved identities. */
export async function ensureXAdsCatalog(sql: Sql): Promise<boolean> {
  try {
    const [state] = await sql<{ ready: boolean; age: number | null; unnamed: boolean }[]>`select to_regclass('marketing.ad_tracking_catalog') is not null as ready,
      (select extract(epoch from now() - max(refreshed_at)) * 1000 from marketing.ad_tracking_catalog where provider='x') as age,
      exists(select 1 from marketing.ad_tracking_catalog where provider='x' and ad_id<>'' and ad_name like 'منشور ممول%') as unnamed`;
    if (!state?.ready) return true;
    // Fresh for two hours; ads still named only by id are retried after ten minutes so their text can be filled in.
    if (state.age !== null && Number(state.age) < (state.unnamed ? 10 * 60 * 1000 : CATALOG_MAX_AGE_MS)) return true;
    await syncXAdsCatalog(sql);
    return true;
  } catch { return false; /* the caller may use the Windsor backup; the saved identities are kept */ }
}

/** Report metrics: spend in SAR and interactions (engagements) for one campaign and its ads. */
export async function xUnifiedReportMetrics(sql: Sql, accountId: string, campaignId: string, from: string, to: string) {
  const { accessToken } = await xAdsAccess(sql);
  const session = await openMcpSession(accessToken);
  const { campaign, ads } = await campaignHierarchy(session, safeId(accountId), safeId(campaignId));
  const currency = clean(campaign.currency).toUpperCase();
  const [campaignStats, adStats] = await Promise.all([
    entityStats(session, accountId, "CAMPAIGN", [campaignId], from, to),
    entityStats(session, accountId, "PROMOTED_TWEET", ads.map((ad) => ad.adId), from, to),
  ]);
  const warnings: string[] = [];
  const total = campaignStats.get(campaignId) || emptyMetrics();
  const spend = adMoneySar(microToUnit(total.spendMicro), currency);
  if (spend === null) warnings.push("عملة الحملة غير معروفة؛ المصروف غير متاح.");
  const rows = ads.map((ad) => {
    const m = adStats.get(ad.adId) || emptyMetrics();
    return { platform: "", groupId: ad.groupId, adId: ad.adId, name: ad.name, spend: adMoneySar(microToUnit(m.spendMicro), currency), interactions: adMetric(m.engagements) };
  });
  return { total: { spend, interactions: adMetric(total.engagements) }, rows, warnings, incomplete: warnings.length > 0 };
}

/** Read-only diagnostic: lists the read tools X exposes and a first look at accounts, campaigns, line items and promoted posts. */
export async function xAdsProbe(sql: Sql) {
  const { accessToken } = await xAdsAccess(sql);
  const session = await openMcpSession(accessToken);
  const listed = await session.call("tools/list");
  const tools = array(listed?.tools).filter((tool) => (X_ADS_READ_TOOLS as readonly string[]).includes(clean(tool?.name)));
  const schemas: Record<string, unknown> = {};
  for (const tool of tools) schemas[clean(tool.name)] = tool.inputSchema;
  const out: Record<string, unknown> = { ok: true, tools: tools.map((tool) => clean(tool.name)), schemas, steps: {} as Record<string, unknown> };
  const steps = out.steps as Record<string, unknown>;
  let accounts: unknown = null;
  try { accounts = await callReadTool(session, "list_ads_accounts", {}); steps.list_ads_accounts = clip(accounts); }
  catch (error: any) { steps.list_ads_accounts = { error: clean(error?.message) }; return out; }
  const accountId = firstAccountId(accounts);
  steps.accountId = accountId;
  if (!accountId) return out;
  for (const name of ["list_campaigns", "list_line_items", "list_promoted_posts"] as ReadTool[]) {
    if (!tools.some((tool) => clean(tool.name) === name)) { steps[name] = { error: "الأداة غير متاحة" }; continue; }
    try { steps[name] = clip(await callReadTool(session, name, { [accountArgName(schemas[name])]: accountId })); }
    catch (error: any) { steps[name] = { error: clean(error?.message) }; }
  }
  try {
    const campaignsPayload = object(await callReadTool(session, "list_campaigns", { account_id: accountId, count: 20 }));
    const listed = array(campaignsPayload.data);
    const first = clean((listed.find((item) => campaignStatus(item) === "ACTIVE") || listed[0])?.id);
    const window = statsWindows(new Date(Date.now() - 6 * DAY_MS).toISOString().slice(0, 10), new Date().toISOString().slice(0, 10))[0];
    if (first && window) steps.get_account_stats = clip(await callReadTool(session, "get_account_stats", {
      account_id: accountId, entity: "CAMPAIGN", entity_ids: first, start_time: window.start, end_time: window.end,
      granularity: "TOTAL", metric_groups: STATS_GROUPS, placement: STATS_PLACEMENT,
    }));
  } catch (error: any) { steps.get_account_stats = { error: clean(error?.message) }; }
  return out;
}
