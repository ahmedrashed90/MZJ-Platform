import type { VercelRequest } from "@vercel/node";
import type { SessionUser } from "./_auth.js";
import {
  array, clean, clearConnection, consumeOAuthState, createOAuthState, decryptSecret, directProviderConfig,
  ensureDirectProviderConfigured, fetchJson, loadConnection, markConnectionError, object, recordDirectEvent, saveConnection, type Sql,
} from "./_direct-social.js";

// Read-only TikTok campaigns for "النشر المباشر" through a NEW TikTok for Business
// (Marketing API) developer app: TIKTOK_ADS_DIRECT_APP_ID / TIKTOK_ADS_DIRECT_SECRET.
// Independent from the existing TikTok Ads MCP integration in «تقارير الحملات»
// (server/_marketing-tiktok-ads.ts), which is neither read nor changed here.
// Only GET endpoints are called against advertisers: nothing is created, edited or paid.

const API = "https://business-api.tiktok.com/open_api/v1.3";
const PORTAL_AUTH = "https://business-api.tiktok.com/portal/auth";
const PAGE_SIZE = 1000;
const MAX_PAGES = 20;
const MAX_RANGE_DAYS = 365;

export const TIKTOK_ADS_PRESETS = ["today", "yesterday", "last_7d", "last_14d", "last_30d", "last_90d", "this_month", "last_month", "this_year", "maximum"];

function appId() { return clean(process.env.TIKTOK_ADS_DIRECT_APP_ID); }
function appSecret() { return clean(process.env.TIKTOK_ADS_DIRECT_SECRET); }

function tiktokAdsError(payload: any, status: number) {
  const code = Number(payload?.code ?? -1);
  const message = clean(payload?.message || payload?.raw);
  if ([40102, 40104, 40105].includes(code)) return "انتهت صلاحية ربط TikTok for Business أو أُلغيت. أعد الربط.";
  if (code === 40001 || code === 40002) return `صلاحية TikTok for Business غير ممنوحة: ${message}`;
  if (code === 40100 || code === 51021) return "طلبات كثيرة على TikTok في وقت قصير. انتظر قليلاً ثم حاول.";
  return message ? `TikTok: ${message}` : `TikTok ${status}`;
}

async function ttGet(path: string, token: string, params: Record<string, unknown>) {
  const url = new URL(`${API}${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    url.searchParams.set(key, typeof value === "string" ? value : JSON.stringify(value));
  }
  const result = await fetchJson(url.toString(), { headers: { "Access-Token": token }, timeoutMs: 25000 });
  if (!result.ok || Number(result.payload?.code ?? -1) !== 0) throw new Error(tiktokAdsError(result.payload, result.status));
  return object(result.payload?.data);
}

// Follows page_info so lists are never cut at the first page.
async function ttGetAll(path: string, token: string, params: Record<string, unknown>) {
  const rows: any[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const data = await ttGet(path, token, { ...params, page: String(page), page_size: String(PAGE_SIZE) });
    rows.push(...array(data.list));
    const totalPages = Number(object(data.page_info).total_page || 1);
    if (page >= totalPages) break;
  }
  return rows;
}

export async function startTikTokAdsOAuth(sql: Sql, user: SessionUser, request: VercelRequest) {
  const config = ensureDirectProviderConfigured("tiktok_ads", request);
  const state = await createOAuthState(sql, user, "tiktok_ads", request);
  const url = new URL(PORTAL_AUTH);
  url.searchParams.set("app_id", appId());
  url.searchParams.set("state", state);
  url.searchParams.set("redirect_uri", config.redirectUri);
  return { ok: true, authorizationUrl: url.toString() };
}

async function listAuthorizedAdvertisers(token: string) {
  const data = await ttGet("/oauth2/advertiser/get/", token, { app_id: appId(), secret: appSecret() });
  return array(data.list).map((item) => ({ id: clean(item.advertiser_id), name: clean(item.advertiser_name) || clean(item.advertiser_id) })).filter((item) => item.id);
}

export async function completeTikTokAdsCallback(sql: Sql, user: SessionUser, request: VercelRequest) {
  const query = request.query || {};
  const { returnOrigin } = await consumeOAuthState(sql, user, "tiktok_ads", clean(query.state));
  try {
    const authCode = clean(query.auth_code || query.code);
    if (!authCode) throw new Error("لم يتم استلام كود التفويض من TikTok for Business");
    ensureDirectProviderConfigured("tiktok_ads", request);
    const result = await fetchJson(`${API}/oauth2/access_token/`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ app_id: appId(), secret: appSecret(), auth_code: authCode }), timeoutMs: 25000,
    });
    if (!result.ok || Number(result.payload?.code ?? -1) !== 0) throw new Error(tiktokAdsError(result.payload, result.status));
    const data = object(result.payload?.data);
    const accessToken = clean(data.access_token);
    if (!accessToken) throw new Error("لم يرجع TikTok رمز الوصول");
    const advertisers = await listAuthorizedAdvertisers(accessToken).catch(() => array(data.advertiser_ids).map((id) => ({ id: clean(id), name: clean(id) })));
    if (!advertisers.length) throw new Error("لم يتم منح أي حساب إعلاني. أعد الربط واختر الحسابات الإعلانية.");
    const scopes = array(data.scope).map((item) => clean(item)).filter(Boolean);
    // Marketing API access tokens are long-lived; they end when the user revokes access.
    await saveConnection(sql, user, "tiktok_ads", {
      accountId: advertisers[0].id, accountName: advertisers.length > 1 ? `${advertisers.length} حسابات إعلانية` : advertisers[0].name,
      profile: { advertisers }, scopes, accessToken, refreshToken: "", tokenExpiresAt: null, refreshTokenExpiresAt: null,
    });
    await recordDirectEvent(sql, user, "tiktok_ads", "connected", "success", { advertisers: advertisers.length });
    return { returnOrigin, status: "connected" as const, message: `تم ربط ${advertisers.length} حساب إعلاني على TikTok للقراءة فقط.`, accountName: advertisers[0].name };
  } catch (error: any) {
    await recordDirectEvent(sql, user, "tiktok_ads", "connect_failed", "error", { message: clean(error?.message) });
    return { returnOrigin, status: "error" as const, message: clean(error?.message) || "تعذر ربط TikTok for Business" };
  }
}

export async function disconnectTikTokAds(sql: Sql, user: SessionUser) {
  await clearConnection(sql, "tiktok_ads");
  await recordDirectEvent(sql, user, "tiktok_ads", "disconnected", "success");
  return { ok: true };
}

/* ------------------------------------------------------------------ periods */

function dayInZone(date: Date, timeZone: string) {
  try { return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date); }
  catch { return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit", day: "2-digit" }).format(date); }
}
function shiftDay(day: string, delta: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}
function daysBetween(since: string, until: string) {
  return Math.round((new Date(`${until}T00:00:00Z`).getTime() - new Date(`${since}T00:00:00Z`).getTime()) / 86400000) + 1;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export type TikTokAdsQuery = { adAccountId?: string; datePreset?: string; since?: string; until?: string };

// Resolves the requested period in the advertiser's own time zone, like TikTok Ads Manager.
function resolvePeriod(query: TikTokAdsQuery, timeZone: string) {
  const since = clean(query.since);
  const until = clean(query.until);
  if (since || until) {
    if (!ISO_DAY.test(since) || !ISO_DAY.test(until)) throw new Error("حدد تاريخ البداية والنهاية بصيغة صحيحة");
    if (since > until) throw new Error("تاريخ البداية بعد تاريخ النهاية");
    if (daysBetween(since, until) > MAX_RANGE_DAYS) throw new Error("أقصى فترة مخصصة في TikTok هي 365 يومًا. استخدم «كل المدة» للإجمالي.");
    return { kind: "range" as const, since, until, lifetime: false };
  }
  const preset = TIKTOK_ADS_PRESETS.includes(clean(query.datePreset)) ? clean(query.datePreset) : "last_30d";
  if (preset === "maximum") return { kind: "preset" as const, preset, since: "", until: "", lifetime: true };
  const today = dayInZone(new Date(), timeZone);
  const yesterday = shiftDay(today, -1);
  const lastN = (days: number) => ({ since: shiftDay(yesterday, -(days - 1)), until: yesterday });
  const range = preset === "today" ? { since: today, until: today }
    : preset === "yesterday" ? { since: yesterday, until: yesterday }
      : preset === "last_7d" ? lastN(7)
        : preset === "last_14d" ? lastN(14)
          : preset === "last_90d" ? lastN(90)
            : preset === "this_month" ? { since: `${today.slice(0, 8)}01`, until: today }
              : preset === "last_month" ? (() => { const end = shiftDay(`${today.slice(0, 8)}01`, -1); return { since: `${end.slice(0, 8)}01`, until: end }; })()
                : preset === "this_year" ? { since: `${today.slice(0, 4)}-01-01`, until: today }
                  : lastN(30);
  return { kind: "preset" as const, preset, ...range, lifetime: false };
}

/* ------------------------------------------------------------------ campaigns */

const REPORT_METRICS = ["spend", "impressions", "reach", "frequency", "clicks", "ctr", "cpm", "cpc", "conversion", "cost_per_conversion", "result", "cost_per_result", "video_play_actions"];
const ADVERTISER_STATUS: Record<string, string> = {
  STATUS_ENABLE: "نشط", STATUS_DISABLE: "معطّل", STATUS_PENDING_CONFIRM: "قيد المراجعة", STATUS_PENDING_VERIFIED: "قيد التحقق",
  STATUS_CONFIRM_FAIL: "مرفوض", STATUS_CONFIRM_FAIL_END: "مرفوض", STATUS_LIMIT: "مقيد", STATUS_WAIT_FOR_BPM_AUDIT: "قيد المراجعة",
  STATUS_WAIT_FOR_PUBLIC_AUTH: "بانتظار التفويض", STATUS_SELF_SERVICE_UNAUDITED: "غير مراجع", STATUS_CONTRACT_PENDING: "بانتظار العقد",
};

// Normalised to the same status words the Meta table uses, so both share filters.
function campaignStatus(item: Record<string, any>) {
  const secondary = clean(item.secondary_status).toUpperCase();
  const operation = clean(item.operation_status).toUpperCase();
  if (secondary.includes("DELETE")) return "DELETED";
  if (secondary === "CAMPAIGN_STATUS_ENABLE" || (operation === "ENABLE" && !secondary)) return "ACTIVE";
  if (secondary === "CAMPAIGN_STATUS_DISABLE" || operation === "DISABLE") return "PAUSED";
  if (secondary.includes("BUDGET_EXCEED")) return "BUDGET_EXCEEDED";
  if (secondary.includes("AUDIT") || secondary.includes("REVIEW")) return "PENDING_REVIEW";
  if (secondary.includes("NOT_START")) return "NOT_STARTED";
  if (secondary.includes("DONE") || secondary.includes("END")) return "COMPLETED";
  return secondary.replace(/^CAMPAIGN_STATUS_/, "") || operation || "UNKNOWN";
}

function resultLabel(objective: string) {
  const goal = objective.toUpperCase();
  if (goal === "LEAD_GENERATION") return "عملاء محتملون";
  if (goal === "TRAFFIC") return "نقرات";
  if (goal === "REACH" || goal === "RF_REACH") return "الوصول";
  if (goal === "VIDEO_VIEWS") return "مشاهدات الفيديو";
  if (goal === "ENGAGEMENT") return "تفاعلات/متابعات";
  if (goal === "APP_PROMOTION" || goal === "APP_INSTALL") return "تثبيتات";
  if (["WEB_CONVERSIONS", "CONVERSIONS", "PRODUCT_SALES", "SHOP_PURCHASES", "CATALOG_SALES"].includes(goal)) return "تحويلات";
  return "نتائج";
}

type TikTokAdvertiser = { id: string; accountId: string; name: string; currency: string; status: string; statusLabel: string; active: boolean; timezone: string };

async function loadAdvertisers(token: string, granted: Array<{ id: string; name: string }>) {
  const ids = granted.map((item) => item.id);
  const details = new Map<string, Record<string, any>>();
  for (let index = 0; index < ids.length; index += 100) {
    const data = await ttGet("/advertiser/info/", token, { advertiser_ids: ids.slice(index, index + 100), fields: ["advertiser_id", "name", "currency", "status", "timezone", "display_timezone"] }).catch(() => ({}));
    for (const item of array(object(data).list)) details.set(clean(item.advertiser_id), object(item));
  }
  return granted.map((item): TikTokAdvertiser => {
    const info = details.get(item.id) || {};
    const status = clean(info.status);
    return {
      id: item.id, accountId: item.id, name: clean(info.name) || item.name, currency: clean(info.currency),
      status, statusLabel: ADVERTISER_STATUS[status] || status || "—", active: !status || status === "STATUS_ENABLE",
      timezone: clean(info.display_timezone || info.timezone) || "Asia/Riyadh",
    };
  });
}

async function loadAdvertiserCampaigns(token: string, account: TikTokAdvertiser, query: TikTokAdsQuery) {
  const period = resolvePeriod(query, account.timezone);
  const reportParams: Record<string, unknown> = {
    advertiser_id: account.id, report_type: "BASIC", data_level: "AUCTION_CAMPAIGN", dimensions: ["campaign_id"], metrics: REPORT_METRICS,
    ...(period.lifetime ? { query_lifetime: "true" } : { start_date: period.since, end_date: period.until }),
  };
  const [campaignRows, reportRows] = await Promise.all([
    ttGetAll("/campaign/get/", token, { advertiser_id: account.id }),
    ttGetAll("/report/integrated/get/", token, reportParams),
  ]);
  const metricsByCampaign = new Map(reportRows.map((row) => [clean(object(row.dimensions).campaign_id), object(row.metrics)]));
  const campaigns = campaignRows.map((item) => {
    const id = clean(item.campaign_id);
    const metrics = metricsByCampaign.get(id);
    const value = (key: string) => Number(metrics?.[key] || 0);
    const objective = clean(item.objective_type || item.objective);
    const spend = value("spend");
    const results = value("result") || value("conversion");
    const budgetMode = clean(item.budget_mode).toUpperCase();
    const budget = Number(item.budget || 0);
    return {
      id, name: clean(item.campaign_name), status: campaignStatus(item), objective,
      accountId: account.id, accountName: account.name, currency: account.currency,
      dailyBudget: budgetMode === "BUDGET_MODE_DAY" && budget > 0 ? budget : null,
      lifetimeBudget: budgetMode === "BUDGET_MODE_TOTAL" && budget > 0 ? budget : null,
      startTime: clean(item.schedule_start_time || item.create_time), stopTime: clean(item.schedule_end_time),
      updatedTime: clean(item.modify_time || item.create_time),
      impressions: value("impressions"), reach: value("reach"), frequency: value("frequency"),
      clicks: value("clicks"), linkClicks: value("clicks"), spend, ctr: value("ctr"), cpm: value("cpm"), cpc: value("cpc"),
      leads: objective.toUpperCase() === "LEAD_GENERATION" ? results : 0, messages: 0, videoViews: value("video_play_actions"), engagement: 0,
      purchases: 0, conversions: value("conversion"),
      resultLabel: resultLabel(objective), results,
      costPerResult: results > 0 ? spend / results : null,
      hasDelivery: Boolean(metrics) && (value("impressions") > 0 || spend > 0),
    };
  });
  return { campaigns, period };
}

async function mapLimited<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>) {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index]);
    }
  }));
  return results;
}

export async function tiktokAdsOverview(sql: Sql, request: VercelRequest, query: TikTokAdsQuery = {}) {
  const config = directProviderConfig("tiktok_ads", request);
  const row = await loadConnection(sql, "tiktok_ads");
  const connection = {
    configured: config.configured, missing: config.missing, redirectUri: config.redirectUri,
    connected: Boolean(row?.connected && row.access_token_encrypted), accountName: clean(row?.account_name), lastError: clean(row?.last_error),
  };
  if (!connection.connected || !row?.access_token_encrypted) return { ok: true, connection, accounts: [] as any[], campaigns: [] as any[], accountErrors: [] as any[] };
  const token = decryptSecret(row.access_token_encrypted);
  let granted: Array<{ id: string; name: string }>;
  try {
    granted = await listAuthorizedAdvertisers(token);
  } catch (error: any) {
    const message = clean(error?.message);
    if (/انتهت صلاحية/.test(message)) await markConnectionError(sql, "tiktok_ads", message, true);
    throw error;
  }
  if (!granted.length) granted = array(object(row.profile).advertisers).map((item) => ({ id: clean(item.id), name: clean(item.name) })).filter((item) => item.id);
  const accounts = await loadAdvertisers(token, granted);
  const requested = clean(query.adAccountId) || "all";
  const scope = requested === "all" ? accounts : accounts.filter((account) => account.id === requested);
  const accountErrors: Array<{ accountId: string; accountName: string; error: string }> = [];
  let period: unknown = null;
  const loaded = await mapLimited(scope, 3, async (account) => {
    try {
      const result = await loadAdvertiserCampaigns(token, account, query);
      period = period || result.period;
      return { account, campaigns: result.campaigns };
    } catch (error: any) {
      accountErrors.push({ accountId: account.id, accountName: account.name, error: clean(error?.message) || "تعذر القراءة" });
      return null;
    }
  });
  const campaigns = loaded.flatMap((entry) => entry?.campaigns || []);
  const statusRank = (status: string) => (status === "ACTIVE" ? 0 : status === "PAUSED" ? 2 : status === "DELETED" ? 3 : 1);
  campaigns.sort((a, b) => statusRank(a.status) - statusRank(b.status) || b.spend - a.spend || b.updatedTime.localeCompare(a.updatedTime));
  const counts = new Map<string, number>();
  for (const entry of loaded) if (entry) counts.set(entry.account.id, entry.campaigns.length);
  const accountsWithCounts = accounts
    .map((account) => ({ ...account, campaignCount: counts.has(account.id) ? counts.get(account.id) : null }))
    .sort((a, b) => Number(b.active) - Number(a.active) || Number(b.campaignCount || 0) - Number(a.campaignCount || 0) || a.name.localeCompare(b.name));
  return { ok: true, connection, accounts: accountsWithCounts, selectedAccountId: requested === "all" ? "all" : scope[0]?.id || requested, campaigns, accountErrors, period };
}
