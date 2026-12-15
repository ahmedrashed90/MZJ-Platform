import crypto from "node:crypto";
import type { VercelRequest } from "@vercel/node";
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
  return out;
}
