import { adSyncTimeout } from './_ad-sync-deadline.js';
import crypto from "node:crypto";
import type { VercelRequest } from "@vercel/node";
import type { SessionUser } from "./_auth.js";
import { getSql, runSqlScript, withDatabaseAdvisoryLock } from "./_db.js";
import { decryptPlatformToken, encryptPlatformToken } from "./_platform-connections.js";

// Direct TikTok / Snapchat / Meta / YouTube publishing ("النشر المباشر").
// This module is deliberately independent from marketing.platform_connections:
// it uses its own tables, OAuth states and environment variables, so the existing
// TikTok and Meta connections, BulkPublish, Zernio, Storrito and Windsor flows stay untouched.

export type DirectProvider = "tiktok" | "snapchat" | "meta" | "youtube";
// Storage key for connections/OAuth/events. "tiktok_ads" is the separate TikTok for Business
// (Marketing API) connection used only for read-only campaigns under the TikTok tab.
// "google_ads" is the separate Google Ads API connection used only for read-only campaigns under the YouTube tab.
export type DirectStoreKey = DirectProvider | "tiktok_ads" | "google_ads" | "x_ads";
export type Sql = ReturnType<typeof getSql>;

export type DirectConnectionRow = {
  provider: DirectStoreKey;
  connected: boolean;
  account_id: string | null;
  account_name: string | null;
  username: string | null;
  avatar_url: string | null;
  profile: unknown;
  scopes: unknown;
  access_token_encrypted: string | null;
  refresh_token_encrypted: string | null;
  token_expires_at: string | Date | null;
  refresh_token_expires_at: string | Date | null;
  last_error: string | null;
  connected_at: string | Date | null;
  updated_at: string | Date | null;
  connected_by: string | null;
};

export type DirectPostRow = {
  id: string;
  provider: DirectProvider;
  kind: string;
  status: string;
  title: string | null;
  settings: unknown;
  media_key: string;
  media_name: string | null;
  media_type: string | null;
  media_size: string | number | null;
  duration_sec: string | number | null;
  upload_state_encrypted: string | null;
  external_id: string | null;
  external_post_id: string | null;
  external_url: string | null;
  provider_status: string | null;
  error: string | null;
  created_by: string | null;
  created_at: string | Date;
  updated_at: string | Date;
  published_at: string | Date | null;
};

const DIRECT_SOCIAL_SCHEMA_VERSION = 5;

const DIRECT_SOCIAL_SCHEMA_SQL = String.raw`begin;
set local lock_timeout = '5s';
create extension if not exists pgcrypto;
create schema if not exists marketing;

create table if not exists marketing.direct_social_schema_state (
  id integer primary key check(id=1),
  version integer not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists marketing.direct_social_connections (
  provider text primary key check(provider in ('tiktok','snapchat','meta','tiktok_ads','youtube','google_ads','x_ads')),
  connected boolean not null default false,
  account_id text,
  account_name text,
  username text,
  avatar_url text,
  profile jsonb not null default '{}'::jsonb,
  scopes jsonb not null default '[]'::jsonb,
  access_token_encrypted text,
  refresh_token_encrypted text,
  token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  last_error text,
  connected_at timestamptz,
  updated_at timestamptz not null default now(),
  connected_by uuid references core.users(id) on delete set null
);

create table if not exists marketing.direct_social_oauth_states (
  state_hash text primary key,
  provider text not null check(provider in ('tiktok','snapchat','meta','tiktok_ads','youtube','google_ads','x_ads')),
  user_id uuid not null references core.users(id) on delete cascade,
  return_origin text not null,
  code_verifier_encrypted text,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists direct_social_oauth_states_expiry_idx on marketing.direct_social_oauth_states(expires_at);

create table if not exists marketing.direct_social_posts (
  id uuid primary key default gen_random_uuid(),
  provider text not null check(provider in ('tiktok','snapchat','meta','youtube')),
  kind text not null default 'video',
  status text not null default 'draft' check(status in ('draft','uploading','processing','published','submitted','failed','cancelled')),
  title text,
  settings jsonb not null default '{}'::jsonb,
  media_key text not null,
  media_name text,
  media_type text,
  media_size bigint,
  duration_sec numeric(10,2),
  upload_state_encrypted text,
  external_id text,
  external_post_id text,
  external_url text,
  provider_status text,
  error text,
  created_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  published_at timestamptz
);
create index if not exists direct_social_posts_provider_created_idx on marketing.direct_social_posts(provider,created_at desc);

create table if not exists marketing.direct_social_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null check(provider in ('tiktok','snapchat','meta','tiktok_ads','youtube','google_ads','x_ads')),
  action text not null,
  status text not null,
  details jsonb not null default '{}'::jsonb,
  user_id uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists direct_social_events_created_idx on marketing.direct_social_events(created_at desc);

-- v4/v5: allow the TikTok for Business (ads), YouTube, Google Ads (ads) and X Ads (ads) connections on older databases.
alter table marketing.direct_social_connections drop constraint if exists direct_social_connections_provider_check;
alter table marketing.direct_social_connections add constraint direct_social_connections_provider_check check(provider in ('tiktok','snapchat','meta','tiktok_ads','youtube','google_ads','x_ads'));
alter table marketing.direct_social_oauth_states drop constraint if exists direct_social_oauth_states_provider_check;
alter table marketing.direct_social_oauth_states add constraint direct_social_oauth_states_provider_check check(provider in ('tiktok','snapchat','meta','tiktok_ads','youtube','google_ads','x_ads'));
alter table marketing.direct_social_events drop constraint if exists direct_social_events_provider_check;
alter table marketing.direct_social_events add constraint direct_social_events_provider_check check(provider in ('tiktok','snapchat','meta','tiktok_ads','youtube','google_ads','x_ads'));
alter table marketing.direct_social_posts drop constraint if exists direct_social_posts_provider_check;
alter table marketing.direct_social_posts add constraint direct_social_posts_provider_check check(provider in ('tiktok','snapchat','meta','youtube'));

insert into marketing.direct_social_schema_state(id,version) values(1,5)
on conflict(id) do update set version=greatest(marketing.direct_social_schema_state.version,5),updated_at=now();
commit;`;

let schemaReady: Promise<void> | null = null;

async function directSchemaVersion() {
  const sql = getSql();
  const [relation] = await sql<{ relation: string | null }[]>`select to_regclass('marketing.direct_social_schema_state')::text as relation`;
  if (!relation?.relation) return 0;
  const [state] = await sql<{ version: number }[]>`select version from marketing.direct_social_schema_state where id=1`;
  return Number(state?.version || 0);
}

export async function ensureDirectSocialSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      if ((await directSchemaVersion()) >= DIRECT_SOCIAL_SCHEMA_VERSION) return;
      await withDatabaseAdvisoryLock("mzj:marketing:direct-social-schema", async () => {
        if ((await directSchemaVersion()) < DIRECT_SOCIAL_SCHEMA_VERSION) await runSqlScript(DIRECT_SOCIAL_SCHEMA_SQL);
      });
    })().catch((error) => { schemaReady = null; throw error; });
  }
  await schemaReady;
}

export function clean(value: unknown) { return String(value ?? "").trim(); }
export function object(value: unknown): Record<string, any> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {}; }
export function array(value: unknown): any[] { return Array.isArray(value) ? value : []; }
export function dbJson(value: unknown) { return JSON.parse(JSON.stringify(value ?? null)); }
export function addSeconds(seconds: unknown) {
  const value = Number(seconds);
  return Number.isFinite(value) && value > 0 ? new Date(Date.now() + value * 1000).toISOString() : null;
}
export function dateIso(value: unknown) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}
export function parseScopes(value: unknown) {
  return [...new Set(clean(value).split(/[\s,]+/).map(clean).filter(Boolean))];
}
export function tokenNearExpiry(value: unknown, marginSeconds = 300) {
  if (!value) return false;
  const time = new Date(String(value instanceof Date ? value.toISOString() : value)).getTime();
  return Number.isFinite(time) && time - Date.now() < marginSeconds * 1000;
}
export function encryptSecret(value: unknown) { return encryptPlatformToken(value); }
export function decryptSecret(value: unknown) { return decryptPlatformToken(value); }
export function encryptJson(value: unknown) { return encryptPlatformToken(JSON.stringify(value ?? {})); }
export function decryptJson(value: unknown): Record<string, any> {
  const text = decryptPlatformToken(value);
  if (!text) return {};
  try { return object(JSON.parse(text)); } catch { return {}; }
}

export function providerFrom(value: unknown): DirectProvider {
  const provider = clean(value).toLowerCase();
  if (provider === "tiktok" || provider === "snapchat" || provider === "meta" || provider === "youtube") return provider;
  throw new Error("المنصة المطلوبة غير مدعومة في النشر المباشر");
}
export function providerLabel(provider: DirectStoreKey) { return provider === "tiktok" ? "TikTok" : provider === "tiktok_ads" ? "TikTok for Business" : provider === "google_ads" ? "Google Ads" : provider === "x_ads" ? "X Ads" : provider === "snapchat" ? "Snapchat" : provider === "youtube" ? "YouTube" : "Meta"; }

function safePublicUrl(value: string, label: string) {
  try {
    const url = new URL(value);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !local) throw new Error("HTTPS required");
    return url;
  } catch {
    throw new Error(`${label} غير صالح أو لا يستخدم HTTPS`);
  }
}

export function requestOrigin(request: VercelRequest) {
  const configured = clean(process.env.MZJ_PUBLIC_BASE_URL);
  if (configured) return safePublicUrl(configured, "MZJ_PUBLIC_BASE_URL").origin;
  const forwardedHost = clean(request.headers["x-forwarded-host"]).split(",")[0].trim();
  const host = forwardedHost || clean(request.headers.host).split(",")[0].trim();
  if (!host) throw new Error("تعذر تحديد رابط المنصة العام");
  const protocol = (clean(request.headers["x-forwarded-proto"]) || (process.env.VERCEL ? "https" : "http")).split(",")[0].trim();
  return safePublicUrl(`${protocol}://${host}`, "رابط المنصة العام").origin;
}

function redirectEnvName(provider: DirectStoreKey) {
  return provider === "tiktok" ? "TIKTOK_DIRECT_REDIRECT_URI" : provider === "tiktok_ads" ? "TIKTOK_ADS_DIRECT_REDIRECT_URI" : provider === "google_ads" ? "GOOGLE_ADS_DIRECT_REDIRECT_URI" : provider === "x_ads" ? "X_ADS_REDIRECT_URI" : provider === "snapchat" ? "SNAPCHAT_REDIRECT_URI" : provider === "youtube" ? "YOUTUBE_DIRECT_REDIRECT_URI" : "META_DIRECT_REDIRECT_URI";
}

export function directCallbackUrl(provider: DirectStoreKey, request: VercelRequest) {
  const explicit = clean(process.env[redirectEnvName(provider)]);
  const path = provider === "tiktok_ads" ? "tiktok-ads" : provider === "google_ads" ? "google-ads" : provider;
  // X Ads uses the exact callback registered in the X developer console: /api/x-ads-callback.
  const route = provider === "x_ads" ? "x-ads-callback" : `${path}/callback`;
  return explicit ? safePublicUrl(explicit, "Redirect URI").toString() : `${requestOrigin(request)}/api/${route}`;
}

export function directProviderConfig(provider: DirectStoreKey, request: VercelRequest) {
  const required = provider === "tiktok"
    ? [["TIKTOK_DIRECT_CLIENT_KEY", process.env.TIKTOK_DIRECT_CLIENT_KEY], ["TIKTOK_DIRECT_CLIENT_SECRET", process.env.TIKTOK_DIRECT_CLIENT_SECRET]]
    : provider === "tiktok_ads"
      ? [["TIKTOK_ADS_DIRECT_APP_ID", process.env.TIKTOK_ADS_DIRECT_APP_ID], ["TIKTOK_ADS_DIRECT_SECRET", process.env.TIKTOK_ADS_DIRECT_SECRET]]
      : provider === "x_ads"
        ? [["X_ADS_CLIENT_ID", process.env.X_ADS_CLIENT_ID], ["X_ADS_CLIENT_SECRET", process.env.X_ADS_CLIENT_SECRET]]
      : provider === "google_ads"
        ? [["GOOGLE_ADS_DIRECT_CLIENT_ID (أو GOOGLE_ADS_CLIENT_ID)", process.env.GOOGLE_ADS_DIRECT_CLIENT_ID || process.env.GOOGLE_ADS_CLIENT_ID], ["GOOGLE_ADS_DIRECT_CLIENT_SECRET (أو GOOGLE_ADS_CLIENT_SECRET)", process.env.GOOGLE_ADS_DIRECT_CLIENT_SECRET || process.env.GOOGLE_ADS_CLIENT_SECRET]]
      : provider === "snapchat"
        ? [["SNAPCHAT_CLIENT_ID", process.env.SNAPCHAT_CLIENT_ID], ["SNAPCHAT_CLIENT_SECRET", process.env.SNAPCHAT_CLIENT_SECRET]]
        : provider === "youtube"
          ? [["YOUTUBE_DIRECT_CLIENT_ID", process.env.YOUTUBE_DIRECT_CLIENT_ID], ["YOUTUBE_DIRECT_CLIENT_SECRET", process.env.YOUTUBE_DIRECT_CLIENT_SECRET]]
          : [["META_DIRECT_APP_ID", process.env.META_DIRECT_APP_ID], ["META_DIRECT_APP_SECRET", process.env.META_DIRECT_APP_SECRET]];
  const missing = required.filter(([, value]) => !clean(value)).map(([name]) => String(name));
  const encryption = clean(process.env.MZJ_PLATFORM_TOKEN_ENCRYPTION_KEY || process.env.MZJ_TOKEN_ENCRYPTION_KEY);
  if (encryption.length < 32) missing.push("MZJ_PLATFORM_TOKEN_ENCRYPTION_KEY (32+ chars)");
  let redirectUri = "";
  try { redirectUri = directCallbackUrl(provider, request); }
  catch { missing.push(`${redirectEnvName(provider)} / MZJ_PUBLIC_BASE_URL`); }
  return { configured: missing.length === 0, missing, redirectUri };
}

export function ensureDirectProviderConfigured(provider: DirectStoreKey, request: VercelRequest) {
  const config = directProviderConfig(provider, request);
  if (!config.configured) throw new Error(`إعداد ${providerLabel(provider)} للنشر المباشر غير مكتمل: ${config.missing.join("، ")}`);
  return config;
}

function stateHash(value: string) { return crypto.createHash("sha256").update(value).digest("hex"); }

export async function createOAuthState(sql: Sql, user: SessionUser, provider: DirectStoreKey, request: VercelRequest, codeVerifier = "") {
  const state = crypto.randomBytes(32).toString("base64url");
  await sql`delete from marketing.direct_social_oauth_states where expires_at<now() or consumed_at is not null`;
  await sql`
    insert into marketing.direct_social_oauth_states(state_hash,provider,user_id,return_origin,code_verifier_encrypted,expires_at)
    values(${stateHash(state)},${provider},${user.id}::uuid,${requestOrigin(request)},${codeVerifier ? encryptSecret(codeVerifier) : null},now()+interval '10 minutes')
  `;
  return state;
}

export async function consumeOAuthState(sql: Sql, user: SessionUser, provider: DirectStoreKey, state: string) {
  if (!state) throw new Error("حالة OAuth غير موجودة");
  const [row] = await sql<{ return_origin: string; code_verifier_encrypted: string | null }[]>`
    update marketing.direct_social_oauth_states set consumed_at=now()
    where state_hash=${stateHash(state)} and provider=${provider} and user_id=${user.id}::uuid and consumed_at is null and expires_at>now()
    returning return_origin,code_verifier_encrypted
  `;
  if (!row) throw new Error("جلسة الربط منتهية أو مستخدمة مسبقًا. ابدأ الربط من جديد.");
  return { returnOrigin: row.return_origin, codeVerifier: row.code_verifier_encrypted ? decryptSecret(row.code_verifier_encrypted) : "" };
}

export async function recordDirectEvent(sql: Sql, user: SessionUser | null, provider: DirectStoreKey, action: string, status: string, details?: unknown) {
  await sql`
    insert into marketing.direct_social_events(provider,action,status,details,user_id)
    values(${provider},${action},${status},${sql.json(dbJson(details || {}))},${user?.id || null})
  `.catch(() => undefined);
}

export async function loadConnection(sql: Sql, provider: DirectStoreKey) {
  const [row] = await sql<DirectConnectionRow[]>`select * from marketing.direct_social_connections where provider=${provider} limit 1`;
  return row;
}

export async function saveConnection(sql: Sql, user: SessionUser | null, provider: DirectStoreKey, input: {
  accountId: string; accountName: string; username?: string; avatarUrl?: string; profile?: unknown; scopes: string[];
  accessToken: string; refreshToken: string; tokenExpiresAt: string | null; refreshTokenExpiresAt: string | null;
}) {
  await sql`
    insert into marketing.direct_social_connections(provider,connected,account_id,account_name,username,avatar_url,profile,scopes,access_token_encrypted,refresh_token_encrypted,token_expires_at,refresh_token_expires_at,last_error,connected_at,updated_at,connected_by)
    values(${provider},true,${input.accountId},${input.accountName || null},${input.username || null},${input.avatarUrl || null},${sql.json(dbJson(input.profile || {}))},${sql.json(dbJson(input.scopes))},${encryptSecret(input.accessToken)},${encryptSecret(input.refreshToken)},${input.tokenExpiresAt},${input.refreshTokenExpiresAt},null,now(),now(),${user?.id || null})
    on conflict(provider) do update set connected=true,account_id=excluded.account_id,account_name=excluded.account_name,username=excluded.username,avatar_url=excluded.avatar_url,profile=excluded.profile,scopes=excluded.scopes,access_token_encrypted=excluded.access_token_encrypted,refresh_token_encrypted=excluded.refresh_token_encrypted,token_expires_at=excluded.token_expires_at,refresh_token_expires_at=excluded.refresh_token_expires_at,last_error=null,connected_at=now(),updated_at=now(),connected_by=excluded.connected_by
  `;
}

export async function updateConnectionTokens(sql: Sql, provider: DirectStoreKey, previousAccessEncrypted: string | null, input: {
  accessToken: string; refreshToken: string; scopes?: string[]; tokenExpiresAt: string | null; refreshTokenExpiresAt?: string | null;
}) {
  await sql`
    update marketing.direct_social_connections set
      access_token_encrypted=${encryptSecret(input.accessToken)},
      refresh_token_encrypted=${encryptSecret(input.refreshToken)},
      scopes=coalesce(${input.scopes ? sql.json(dbJson(input.scopes)) : null},scopes),
      token_expires_at=${input.tokenExpiresAt},
      refresh_token_expires_at=coalesce(${input.refreshTokenExpiresAt || null},refresh_token_expires_at),
      last_error=null,updated_at=now()
    where provider=${provider} and access_token_encrypted is not distinct from ${previousAccessEncrypted}
  `;
}

export async function markConnectionError(sql: Sql, provider: DirectStoreKey, message: string, disconnect = false) {
  await sql`update marketing.direct_social_connections set last_error=${message.slice(0, 500)},connected=case when ${disconnect} then false else connected end,updated_at=now() where provider=${provider}`.catch(() => undefined);
}

export async function clearConnection(sql: Sql, provider: DirectStoreKey) {
  await sql`
    update marketing.direct_social_connections set connected=false,access_token_encrypted=null,refresh_token_encrypted=null,token_expires_at=null,refresh_token_expires_at=null,last_error=null,updated_at=now()
    where provider=${provider}
  `;
}

export function publicConnection(row: DirectConnectionRow | undefined) {
  return {
    connected: Boolean(row?.connected && row?.access_token_encrypted),
    accountId: clean(row?.account_id),
    accountName: clean(row?.account_name),
    username: clean(row?.username),
    avatarUrl: clean(row?.avatar_url),
    scopes: array(row?.scopes).map(clean).filter(Boolean),
    connectedAtIso: dateIso(row?.connected_at),
    tokenExpiresAtIso: dateIso(row?.token_expires_at),
    lastError: clean(row?.last_error),
  };
}

export function publicPost(row: DirectPostRow) {
  const settings = object(row.settings);
  return {
    id: row.id,
    provider: row.provider,
    kind: row.kind,
    status: row.status,
    title: clean(row.title),
    settings,
    mediaName: clean(row.media_name),
    mediaType: clean(row.media_type),
    mediaSize: Number(row.media_size || 0),
    durationSec: row.duration_sec == null ? null : Number(row.duration_sec),
    externalId: clean(row.external_id),
    externalPostId: clean(row.external_post_id),
    externalUrl: clean(row.external_url),
    providerStatus: clean(row.provider_status),
    error: clean(row.error),
    progress: Number(object(settings.progress).percent || 0),
    createdAtIso: dateIso(row.created_at),
    updatedAtIso: dateIso(row.updated_at),
    publishedAtIso: dateIso(row.published_at),
  };
}

export async function loadPost(sql: Sql, provider: DirectProvider, postId: unknown) {
  const id = clean(postId);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("معرف المنشور غير صالح");
  const [row] = await sql<DirectPostRow[]>`select * from marketing.direct_social_posts where id=${id}::uuid and provider=${provider} limit 1`;
  if (!row) throw new Error("المنشور غير موجود");
  return row;
}

export async function listPosts(sql: Sql, provider: DirectProvider, limit = 30) {
  const rows = await sql<DirectPostRow[]>`
    select * from marketing.direct_social_posts where provider=${provider} and status<>'draft' order by created_at desc limit ${limit}
  `;
  return rows.map(publicPost);
}

export async function updatePost(sql: Sql, id: string, patch: {
  status?: string; providerStatus?: string | null; error?: string | null; uploadState?: Record<string, any> | null;
  externalId?: string | null; externalPostId?: string | null; externalUrl?: string | null; progressPercent?: number; published?: boolean;
}) {
  const uploadEncrypted = patch.uploadState === undefined ? undefined : patch.uploadState === null ? null : encryptJson(patch.uploadState);
  await sql`
    update marketing.direct_social_posts set
      status=coalesce(${patch.status ?? null},status),
      provider_status=case when ${patch.providerStatus !== undefined} then ${patch.providerStatus ?? null} else provider_status end,
      error=case when ${patch.error !== undefined} then ${patch.error ? patch.error.slice(0, 1000) : null} else error end,
      upload_state_encrypted=case when ${uploadEncrypted !== undefined} then ${uploadEncrypted ?? null} else upload_state_encrypted end,
      external_id=coalesce(${patch.externalId ?? null},external_id),
      external_post_id=coalesce(${patch.externalPostId ?? null},external_post_id),
      external_url=coalesce(${patch.externalUrl ?? null},external_url),
      settings=case when ${patch.progressPercent !== undefined} then jsonb_set(settings,'{progress}',${sql.json({ percent: Math.round(Number(patch.progressPercent || 0)) })}::jsonb,true) else settings end,
      published_at=case when ${Boolean(patch.published)} then coalesce(published_at,now()) else published_at end,
      updated_at=now()
    where id=${id}::uuid
  `;
}

export async function fetchJson(url: string, init?: RequestInit & { timeoutMs?: number }) {
  const { timeoutMs = 20000, ...rest } = init || {};
  const response = await fetch(url, { ...rest, signal: AbortSignal.timeout(adSyncTimeout(timeoutMs)) });
  const text = await response.text();
  let payload: any = {};
  try { payload = text ? JSON.parse(text) : {}; } catch { payload = { raw: text.slice(0, 300) }; }
  return { ok: response.ok, status: response.status, payload };
}

export function popupHtml(result: { provider: DirectStoreKey; returnOrigin: string; status: "connected" | "error"; message: string; accountName?: string }) {
  const payload = JSON.stringify({ type: "mzj-direct-social-connection", provider: result.provider, status: result.status, message: result.message, accountName: result.accountName || "" }).replaceAll("<", "\\u003c");
  const targetOrigin = JSON.stringify(result.returnOrigin).replaceAll("<", "\\u003c");
  const escape = (value: string) => value.replace(/[<>&"]/g, (character) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;" }[character] || character));
  const title = result.status === "error" ? "تعذر إكمال الربط" : "تم الربط بنجاح";
  const returnUrl = escape(`${result.returnOrigin}/marketing/direct-publish`);
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{margin:0;font-family:Tajawal,Arial,sans-serif;background:#fff8f4;color:#3b2721;display:grid;place-items:center;min-height:100vh}.card{width:min(440px,calc(100% - 32px));background:#fff;border:1px solid #eadbd4;border-radius:18px;padding:28px;box-shadow:0 18px 55px rgba(74,43,34,.12);text-align:center}.dot{width:64px;height:64px;border-radius:50%;margin:0 auto 16px;display:grid;place-items:center;background:${result.status === "error" ? "#fdeaea" : "#eaf7ee"};font-size:30px}h1{font-size:22px;margin:0 0 10px}p{line-height:1.8;color:#70564e}a{display:inline-flex;margin-top:14px;padding:11px 18px;border-radius:10px;background:#6c3329;color:white;text-decoration:none;font-weight:700}</style></head><body><main class="card"><div class="dot">${result.status === "error" ? "!" : "✓"}</div><h1>${title}</h1><p>${escape(result.message)}</p><a href="${returnUrl}">العودة إلى النشر المباشر</a></main><script>try{if(window.opener&&!window.opener.closed){window.opener.postMessage(${payload},${targetOrigin});setTimeout(function(){window.close()},400);}}catch(e){}</script></body></html>`;
}
