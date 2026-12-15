import crypto from "node:crypto";
import { adMetric } from "../shared/campaign-ad-details.js";
import { catalogHierarchy, rotateCatalogWork, catalogId, type AccountCatalog } from "./_ad-catalog-normalize.js";
import type { VercelRequest } from "@vercel/node";
import type { SessionUser } from "./_auth.js";
import { googleAdsCustomerId, googleAdsDiscover, googleAdsSearch } from "./_google-ads-api.js";
import {
  addSeconds, clean, clearConnection, consumeOAuthState, createOAuthState, decryptSecret, directProviderConfig,
  ensureDirectProviderConfigured, fetchJson, loadConnection, markConnectionError, object, parseScopes, recordDirectEvent,
  saveConnection, tokenNearExpiry, updateConnectionTokens, type Sql,
} from "./_direct-social.js";

// Read-only Google Ads campaigns for "النشر المباشر" (shown under the YouTube tab).
// Own OAuth connection (stored in marketing.direct_social_connections as "google_ads") using the OAuth client of the
// Google Cloud project that holds the Google Ads API access level (no developer token: Google retired it on 2026-09-09):
//   GOOGLE_ADS_DIRECT_CLIENT_ID / GOOGLE_ADS_DIRECT_CLIENT_SECRET (fall back to GOOGLE_ADS_CLIENT_ID / GOOGLE_ADS_CLIENT_SECRET,
//   the values the existing «ربط المنصات» Google Ads card already uses), optional GOOGLE_ADS_DIRECT_REDIRECT_URI.
// The REST helpers of server/_google-ads-api.ts are only imported (never modified); the existing platform connection,
// its tokens and its campaign-creation code are not used here. Only `googleAds:search` and `listAccessibleCustomers`
// are called: nothing is created, edited, paused or paid.

const SCOPE_ADWORDS = "https://www.googleapis.com/auth/adwords";
const MAX_RANGE_DAYS = 365;
const CAMPAIGN_PAGES = 10;

export const GOOGLE_ADS_PRESETS = ["today", "yesterday", "last_7d", "last_14d", "last_30d", "last_90d", "this_month", "last_month", "this_year", "maximum"];

export function googleAdsClientId() { return clean(process.env.GOOGLE_ADS_DIRECT_CLIENT_ID) || clean(process.env.GOOGLE_ADS_CLIENT_ID); }
export function googleAdsClientSecret() { return clean(process.env.GOOGLE_ADS_DIRECT_CLIENT_SECRET) || clean(process.env.GOOGLE_ADS_CLIENT_SECRET); }
function codeChallenge(verifier: string) { return crypto.createHash("sha256").update(verifier).digest("base64url"); }

const OAUTH_ERRORS: Record<string, string> = {
  invalid_grant: "انتهت صلاحية ربط Google Ads أو تم إلغاؤه من حساب Google. أعد ربط الحساب.",
  access_denied: "تم إلغاء الربط من Google.",
};

function oauthMessage(payload: any, status: number) {
  const body = object(payload);
  if (typeof body.error === "string") return OAUTH_ERRORS[body.error] || clean(body.error_description) || body.error;
  return clean(object(body.error).message) || `Google ${status}`;
}

// The shared REST helper words its errors for the «ربط المنصات» card; say where to reconnect in this page instead.
function directMessage(error: unknown) {
  const message = clean((error as any)?.message) || "تعذر القراءة من Google Ads";
  return /انتهى تفويض|انتهت صلاحية Google Ads OAuth/.test(message) ? "انتهت صلاحية ربط Google Ads في النشر المباشر. أعد الربط." : message;
}

async function tokenRequest(body: Record<string, string>) {
  const result = await fetchJson("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: googleAdsClientId(), client_secret: googleAdsClientSecret(), ...body }),
  });
  if (!result.ok || result.payload.error || !result.payload.access_token) throw new Error(oauthMessage(result.payload, result.status));
  return result.payload;
}

export async function startGoogleAdsOAuth(sql: Sql, user: SessionUser, request: VercelRequest) {
  const config = ensureDirectProviderConfigured("google_ads", request);
  const verifier = crypto.randomBytes(48).toString("base64url");
  const state = await createOAuthState(sql, user, "google_ads", request, verifier);
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", googleAdsClientId());
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", SCOPE_ADWORDS);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "false");
  url.searchParams.set("code_challenge", codeChallenge(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  await recordDirectEvent(sql, user, "google_ads", "oauth_started", "success", { redirectUri: config.redirectUri });
  return { ok: true, authorizationUrl: url.toString() };
}

export async function completeGoogleAdsCallback(sql: Sql, user: SessionUser, request: VercelRequest) {
  const query = request.query || {};
  const { returnOrigin, codeVerifier } = await consumeOAuthState(sql, user, "google_ads", clean(query.state));
  try {
    if (clean(query.error)) throw new Error(OAUTH_ERRORS[clean(query.error)] || clean(query.error_description) || "تم إلغاء الربط من Google");
    const code = clean(query.code);
    if (!code) throw new Error("لم يتم استلام كود التفويض من Google");
    const config = ensureDirectProviderConfigured("google_ads", request);
    const token = await tokenRequest({ code, grant_type: "authorization_code", redirect_uri: config.redirectUri, code_verifier: codeVerifier });
    const scopes = parseScopes(token.scope);
    if (!scopes.includes(SCOPE_ADWORDS)) throw new Error("لم يتم منح صلاحية Google Ads. أعد الربط ووافق على الصلاحية في شاشة الموافقة.");
    const refreshToken = clean(token.refresh_token);
    if (!refreshToken) throw new Error("Google لم يرجع refresh token. احذف وصول التطبيق من حساب Google ثم أعد الربط.");
    const accessToken = clean(token.access_token);
    // Learn which accounts are reachable. A failure here (for example no Google Ads access level yet)
    // must not lose the authorization itself, so the connection is saved and the reason is shown.
    let accountCount = 0;
    let warning = "";
    try { accountCount = (await googleAdsDiscover(accessToken)).accounts.filter((account) => !account.manager).length; } catch (error) { warning = directMessage(error); }
    await saveConnection(sql, user, "google_ads", {
      accountId: "google-ads", accountName: accountCount ? `${accountCount} حساب إعلاني` : "Google Ads",
      profile: { accountCount }, scopes, accessToken, refreshToken, tokenExpiresAt: addSeconds(token.expires_in), refreshTokenExpiresAt: null,
    });
    if (warning) await markConnectionError(sql, "google_ads", warning);
    await recordDirectEvent(sql, user, "google_ads", "connected", warning ? "warning" : "success", { accountCount, warning });
    return {
      returnOrigin, status: "connected" as const, accountName: "Google Ads",
      message: warning ? `تم ربط Google Ads للقراءة فقط، لكن تعذرت قراءة الحسابات: ${warning}` : `تم ربط Google Ads للقراءة فقط (${accountCount} حساب إعلاني).`,
    };
  } catch (error: any) {
    await recordDirectEvent(sql, user, "google_ads", "connect_failed", "error", { message: clean(error?.message) });
    return { returnOrigin, status: "error" as const, message: clean(error?.message) || "تعذر ربط Google Ads" };
  }
}

async function googleAdsAccess(sql: Sql) {
  const row = await loadConnection(sql, "google_ads");
  if (!row?.connected || !row.access_token_encrypted) throw new Error("Google Ads غير مربوط في النشر المباشر");
  let accessToken = decryptSecret(row.access_token_encrypted);
  if (tokenNearExpiry(row.token_expires_at)) {
    const refreshToken = decryptSecret(row.refresh_token_encrypted);
    if (!refreshToken) { await markConnectionError(sql, "google_ads", "انتهت صلاحية الربط", true); throw new Error("انتهت صلاحية ربط Google Ads. أعد ربط الحساب."); }
    try {
      const refreshed = await tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });
      accessToken = clean(refreshed.access_token);
      await updateConnectionTokens(sql, "google_ads", row.access_token_encrypted, {
        accessToken, refreshToken, scopes: refreshed.scope ? parseScopes(refreshed.scope) : undefined, tokenExpiresAt: addSeconds(refreshed.expires_in),
      });
    } catch (error: any) {
      const message = clean(error?.message);
      await markConnectionError(sql, "google_ads", message, /انتهت صلاحية|إلغاء/.test(message));
      throw new Error(`تعذر تجديد ربط Google Ads: ${message}`);
    }
  }
  return { accessToken, row };
}

export async function disconnectGoogleAds(sql: Sql, user: SessionUser) {
  const row = await loadConnection(sql, "google_ads");
  const encrypted = row?.refresh_token_encrypted || row?.access_token_encrypted;
  if (encrypted) {
    try {
      await fetchJson("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: decryptSecret(encrypted) }),
      });
    } catch { /* local disconnect must still succeed */ }
  }
  await clearConnection(sql, "google_ads");
  await recordDirectEvent(sql, user, "google_ads", "disconnected", "success");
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

export type GoogleAdsQuery = { adAccountId?: string; datePreset?: string; since?: string; until?: string };

export function resolveGoogleAdsPeriod(query: GoogleAdsQuery, timeZone: string, now = new Date()) {
  const since = clean(query.since);
  const until = clean(query.until);
  if (since || until) {
    if (!ISO_DAY.test(since) || !ISO_DAY.test(until)) throw new Error("حدد تاريخ البداية والنهاية بصيغة صحيحة");
    if (since > until) throw new Error("تاريخ البداية بعد تاريخ النهاية");
    if (daysBetween(since, until) > MAX_RANGE_DAYS) throw new Error("أقصى فترة مخصصة هي 365 يومًا. استخدم «كل المدة» للإجمالي.");
    return { kind: "range" as const, since, until, lifetime: false };
  }
  const preset = GOOGLE_ADS_PRESETS.includes(clean(query.datePreset)) ? clean(query.datePreset) : "last_30d";
  if (preset === "maximum") return { kind: "preset" as const, preset, since: "", until: "", lifetime: true };
  const today = dayInZone(now, timeZone);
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

/* ------------------------------------------------------------------ accounts */

type GoogleAdsAccount = {
  id: string; accountId: string; name: string; currency: string; timezone: string; status: string; statusLabel: string; active: boolean; loginId: string;
};

// Advertiser accounts the connected Google user can read. Manager (MCC) accounts are expanded by the
// shared discovery helper into their client accounts; managers hold no campaigns of their own, so they are left out.
async function loadAccounts(accessToken: string) {
  const { accounts, warnings } = await googleAdsDiscover(accessToken);
  const list = accounts.filter((account) => !account.manager).map((account): GoogleAdsAccount => ({
    id: account.id, accountId: googleAdsCustomerId(account.id) || account.id, name: account.name, currency: account.currency,
    timezone: account.timeZone || "Asia/Riyadh", status: "ENABLED", statusLabel: "نشط", active: true, loginId: account.loginCustomerId,
  }));
  return { accounts: list, warnings };
}

/* ------------------------------------------------------------------ campaigns */

// Normalised to the status words the Meta/TikTok campaign table already uses.
export function googleCampaignStatus(status: string, servingStatus: string) {
  const state = clean(status).toUpperCase();
  const serving = clean(servingStatus).toUpperCase();
  if (state === "REMOVED") return "DELETED";
  if (state === "PAUSED") return "PAUSED";
  if (state === "ENABLED") {
    if (serving === "ENDED") return "COMPLETED";
    if (serving === "PENDING") return "NOT_STARTED";
    if (serving === "SUSPENDED") return "WITH_ISSUES";
    return "ACTIVE";
  }
  return state || "UNKNOWN";
}

function money(micros: unknown) {
  const value = Number(micros || 0);
  return Number.isFinite(value) ? value / 1_000_000 : 0;
}

function numeric(value: unknown) {
  const parsed = Number(value || 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

const campaignIdentityFields = "campaign.id, campaign.name, campaign.status, campaign.serving_status, campaign.advertising_channel_type, campaign.start_date_time, campaign.end_date_time, campaign_budget.amount_micros, campaign_budget.period";
function campaignQuery(period: ReturnType<typeof resolveGoogleAdsPeriod>) {
  const dateFilter = period.lifetime ? "" : ` AND segments.date BETWEEN '${period.since}' AND '${period.until}'`;
  return "SELECT campaign.id, metrics.impressions, metrics.clicks, metrics.ctr, metrics.cost_micros, metrics.average_cpm, metrics.average_cpc, metrics.conversions "
    + `FROM campaign WHERE campaign.status != 'REMOVED'${dateFilter}`;
}

// Video views come from a separate best-effort query (as the existing Google Ads report does), so an
// account or campaign type that rejects the metric never hides the campaigns themselves.
function videoViewsQuery(period: ReturnType<typeof resolveGoogleAdsPeriod>) {
  const dateFilter = period.lifetime ? "" : ` AND segments.date BETWEEN '${period.since}' AND '${period.until}'`;
  return `SELECT campaign.id, metrics.video_trueview_views FROM campaign WHERE campaign.status != 'REMOVED'${dateFilter}`;
}

// Conversions split by action (e.g. "YouTube follow-on views" vs "Local actions - Directions"), best-effort like video views.
function conversionActionsQuery(period: ReturnType<typeof resolveGoogleAdsPeriod>) {
  const dateFilter = period.lifetime ? "" : ` AND segments.date BETWEEN '${period.since}' AND '${period.until}'`;
  return `SELECT campaign.id, segments.conversion_action_name, metrics.conversions FROM campaign WHERE campaign.status != 'REMOVED'${dateFilter}`;
}

export function normalizeGoogleCampaign(row: Record<string, any>, account: Pick<GoogleAdsAccount, "id" | "name" | "currency">) {
  const campaign = object(row.campaign);
  const budget = object(row.campaignBudget);
  const metrics = object(row.metrics);
  const spend = money(metrics.costMicros);
  const impressions = numeric(metrics.impressions);
  const conversions = numeric(metrics.conversions);
  const budgetAmount = money(budget.amountMicros);
  const endDate = clean(campaign.endDateTime).slice(0, 10);
  return {
    id: clean(campaign.id), name: clean(campaign.name), status: googleCampaignStatus(clean(campaign.status), clean(campaign.servingStatus)),
    objective: clean(campaign.advertisingChannelType),
    accountId: account.id, accountName: account.name, currency: account.currency,
    dailyBudget: clean(budget.period) !== "CUSTOM_PERIOD" && budgetAmount > 0 ? budgetAmount : null,
    lifetimeBudget: clean(budget.period) === "CUSTOM_PERIOD" && budgetAmount > 0 ? budgetAmount : null,
    startTime: clean(campaign.startDateTime).slice(0, 10), stopTime: endDate && !endDate.startsWith("2037") ? endDate : "", updatedTime: "",
    impressions, reach: 0, frequency: 0, clicks: numeric(metrics.clicks), linkClicks: numeric(metrics.clicks), spend,
    ctr: numeric(metrics.ctr) * 100, cpm: money(metrics.averageCpm), cpc: money(metrics.averageCpc),
    leads: 0, messages: 0, videoViews: numeric(metrics.videoTrueviewViews), engagement: 0, purchases: 0, conversions,
    resultLabel: "تحويلات", results: conversions, costPerResult: conversions > 0 ? spend / conversions : null,
    hasDelivery: impressions > 0 || spend > 0,
    conversionBreakdown: [] as Array<{ name: string; value: number }>,
  };
}

async function loadAccountCampaigns(accessToken: string, account: GoogleAdsAccount, query: GoogleAdsQuery) {
  const period = resolveGoogleAdsPeriod(query, account.timezone);
  const warnings: string[] = [];
  const [identities, performance] = await Promise.all([
    googleAdsSearch(accessToken,account.id,`SELECT ${campaignIdentityFields} FROM campaign WHERE campaign.status != 'REMOVED'`,account.loginId,CAMPAIGN_PAGES),
    googleAdsSearch(accessToken,account.id,campaignQuery(period),account.loginId,CAMPAIGN_PAGES).catch(()=>null),
  ]);
  const incomplete=identities.incomplete||Boolean(performance?.incomplete);
  if(!performance)warnings.push(`تعذر جلب نتائج الفترة لحساب ${account.name}؛ المعرفات متاحة والقيم الناقصة تعرض —.`);
  const metricsById=new Map((performance?.rows||[]).map(row=>[clean(object(row.campaign).id),object(row.metrics)]));
  const campaigns=identities.rows.map(row=>{
    const metrics=metricsById.get(clean(object(row.campaign).id));
    const campaign=normalizeGoogleCampaign({...row,metrics},account);
    return metrics?{...campaign,catalogOnly:false}:{...campaign,catalogOnly:true,impressions:null,reach:null,frequency:null,clicks:null,linkClicks:null,spend:null,ctr:null,cpm:null,cpc:null,leads:null,messages:null,videoViews:null,engagement:null,purchases:null,conversions:null,results:null,costPerResult:null,hasDelivery:false};
  }).filter(c=>c.id);
  try {
    const video = await googleAdsSearch(accessToken, account.id, videoViewsQuery(period), account.loginId, CAMPAIGN_PAGES);
    const views = new Map(video.rows.map((row) => [clean(object(row.campaign).id), numeric(object(row.metrics).videoTrueviewViews)]));
    for (const campaign of campaigns) if(views.has(campaign.id))campaign.videoViews=views.get(campaign.id)!;
  } catch { /* video views stay 0 when the account rejects the metric */ }
  try {
    const actions = await googleAdsSearch(accessToken, account.id, conversionActionsQuery(period), account.loginId, CAMPAIGN_PAGES);
    const byCampaign = new Map<string, Map<string, number>>();
    for (const row of actions.rows) {
      const id = clean(object(row.campaign).id);
      const name = clean(object(row.segments).conversionActionName);
      const value = numeric(object(row.metrics).conversions);
      if (!id || !name || value <= 0) continue;
      const map = byCampaign.get(id) || new Map<string, number>();
      map.set(name, (map.get(name) || 0) + value);
      byCampaign.set(id, map);
    }
    for (const campaign of campaigns) {
      campaign.conversionBreakdown = [...(byCampaign.get(campaign.id) || new Map<string, number>())]
        .map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
    }
  } catch { /* the breakdown stays empty when the account rejects the segment */ }
  return { campaigns, period, incomplete, warnings };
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

export async function googleAdsOverview(sql: Sql, request: VercelRequest, query: GoogleAdsQuery = {}) {
  const config = directProviderConfig("google_ads", request);
  const row = await loadConnection(sql, "google_ads");
  const connection = {
    configured: config.configured, missing: config.missing, redirectUri: config.redirectUri,
    connected: Boolean(row?.connected && row.access_token_encrypted), accountName: clean(row?.account_name), lastError: clean(row?.last_error),
  };
  if (!connection.connected) return { ok: true, connection, accounts: [] as any[], campaigns: [] as any[], accountErrors: [] as any[] };
  const { accessToken } = await googleAdsAccess(sql);
  let accounts: GoogleAdsAccount[];
  const warnings: string[] = [];
  try {
    const discovered = await loadAccounts(accessToken);
    accounts = discovered.accounts;
    // A deactivated / not-yet-enabled customer is a normal state of a Google account list, not an error worth showing.
    warnings.push(...discovered.warnings.filter((item) => !/not yet enabled|has been deactivated|CUSTOMER_NOT_ENABLED/i.test(item)));
  } catch (error) {
    const message = directMessage(error);
    if (/أعد الربط/.test(message)) await markConnectionError(sql, "google_ads", message, true);
    throw new Error(message);
  }
  const requested = clean(query.adAccountId) || "all";
  const scope = requested === "all" ? accounts : accounts.filter((account) => account.id === requested);
  const accountErrors: Array<{ accountId: string; accountName: string; error: string }> = [];
  let period: unknown = null;
  const loaded = await mapLimited(scope, 3, async (account) => {
    try {
      const result = await loadAccountCampaigns(accessToken, account, query);
      period = period || result.period;
      warnings.push(...result.warnings);
      if (result.incomplete) warnings.push(`حساب ${account.name} فيه حملات أكثر من حد القراءة؛ المعروض جزء منها.`);
      return { account, campaigns: result.campaigns };
    } catch (error: any) {
      accountErrors.push({ accountId: account.id, accountName: account.name, error: directMessage(error) });
      return null;
    }
  });
  const campaigns = loaded.flatMap((entry) => entry?.campaigns || []);
  const statusRank = (status: string) => (status === "ACTIVE" ? 0 : status === "PAUSED" ? 2 : status === "DELETED" ? 3 : 1);
  campaigns.sort((a, b) => statusRank(a.status) - statusRank(b.status) || Number(b.spend??0) - Number(a.spend??0) || a.name.localeCompare(b.name));
  const counts = new Map<string, number>();
  for (const entry of loaded) if (entry) counts.set(entry.account.id, entry.campaigns.length);
  const accountsWithCounts = accounts
    .map((account) => ({ ...account, campaignCount: counts.has(account.id) ? counts.get(account.id) : null }))
    .sort((a, b) => Number(b.active) - Number(a.active) || Number(b.campaignCount || 0) - Number(a.campaignCount || 0) || a.name.localeCompare(b.name));
  return { ok: true, connection, accounts: accountsWithCounts, selectedAccountId: requested === "all" ? "all" : scope[0]?.id || requested, campaigns, accountErrors, warnings, period };
}

const GOOGLE_AD_TYPE_LABELS: Record<string, string> = {
  RESPONSIVE_SEARCH_AD: "إعلان بحث متجاوب", EXPANDED_TEXT_AD: "إعلان نصي", RESPONSIVE_DISPLAY_AD: "إعلان عرض متجاوب",
  VIDEO_AD: "إعلان فيديو", VIDEO_RESPONSIVE_AD: "إعلان فيديو متجاوب", DEMAND_GEN_MULTI_ASSET_AD: "إعلان Demand Gen متعدد الأصول",
  DEMAND_GEN_VIDEO_RESPONSIVE_AD: "إعلان فيديو Demand Gen", DEMAND_GEN_CAROUSEL_AD: "كاروسيل Demand Gen", DEMAND_GEN_PRODUCT_AD: "إعلان منتج Demand Gen",
  CALL_AD: "إعلان اتصال", IMAGE_AD: "إعلان صورة",
};

function groupStatus(status: string) {
  return status === "ENABLED" ? "ACTIVE" : status === "PAUSED" ? "PAUSED" : status || "UNKNOWN";
}

// Ad groups and ads of one campaign (read-only), in the same shape the TikTok / Meta drill-down returns.
export async function googleAdsCampaignDetails(sql: Sql, query: { accountId: string; campaignId: string; datePreset?: string; since?: string; until?: string }) {
  const accountId = clean(query.accountId);
  const campaignId = clean(query.campaignId);
  if (!/^\d{5,32}$/.test(accountId) || !/^\d{5,32}$/.test(campaignId)) throw new Error("معرف الحملة أو الحساب الإعلاني غير صالح");
  const { accessToken } = await googleAdsAccess(sql);
  const { accounts } = await loadAccounts(accessToken);
  const account = accounts.find((item) => item.id === accountId);
  if (!account) throw new Error("حساب Google Ads غير متاح في هذا الاتصال");
  const parentRead=await googleAdsSearch(accessToken,account.id,`SELECT campaign.id, campaign.name, campaign.advertising_channel_type FROM campaign WHERE campaign.id = ${campaignId}`,account.loginId,1);
  const parent=object(parentRead.rows.find(row=>clean(object(row.campaign).id)===campaignId)?.campaign);
  if(clean(parent.id)!==campaignId)throw new Error("الحملة لا تتبع الحساب الإعلاني المحدد");
  const period = resolveGoogleAdsPeriod({ datePreset: query.datePreset, since: query.since, until: query.until } as GoogleAdsQuery, account.timezone);
  const dateFilter = period.lifetime ? "" : ` AND segments.date BETWEEN '${period.since}' AND '${period.until}'`;
  const warnings: string[] = [];
  let incomplete = false;
  const groups = new Map<string, { groupId: string; groupName: string; status: string; adCount: number }>();
  try {
    const read = await googleAdsSearch(accessToken, account.id,
      `SELECT ad_group.id, ad_group.name, ad_group.status FROM ad_group WHERE campaign.id = ${campaignId} AND ad_group.status != 'REMOVED'`, account.loginId, CAMPAIGN_PAGES);
    incomplete ||= read.incomplete;
    for (const row of read.rows) {
      const group = object(row.adGroup);
      const id = clean(group.id);
      if (id) groups.set(id, { groupId: id, groupName: clean(group.name) || id, status: groupStatus(clean(group.status)), adCount: 0 });
    }
  } catch { warnings.push("تعذر جلب المجموعات الإعلانية من Google؛ ستظهر المجموعات المرتبطة بالإعلانات فقط."); }
  // Ad membership must not depend on the date-filtered metrics query.
  const adQuery = (withHeadlines: boolean) => "SELECT ad_group.id, ad_group.name, ad_group_ad.status, ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.type, ad_group_ad.ad.final_urls"
    + (withHeadlines ? ", ad_group_ad.ad.responsive_search_ad.headlines " : " ")
    + `FROM ad_group_ad WHERE campaign.id = ${campaignId} AND ad_group_ad.status != 'REMOVED'`;
  const periodQuery = "SELECT ad_group.id, ad_group_ad.ad.id, metrics.impressions, metrics.clicks, metrics.ctr, metrics.cost_micros, metrics.conversions "
    + `FROM ad_group_ad WHERE campaign.id = ${campaignId} AND ad_group_ad.status != 'REMOVED'${dateFilter}`;
  const [identityRead,metricRead]=await Promise.all([
    googleAdsSearch(accessToken,account.id,adQuery(true),account.loginId,CAMPAIGN_PAGES).catch(()=>googleAdsSearch(accessToken,account.id,adQuery(false),account.loginId,CAMPAIGN_PAGES)),
    googleAdsSearch(accessToken,account.id,periodQuery,account.loginId,CAMPAIGN_PAGES).catch(()=>null),
  ]);
  incomplete||=identityRead.incomplete||Boolean(metricRead?.incomplete)||!metricRead;
  if(!metricRead)warnings.push("تعذر قراءة نتائج الإعلانات للفترة؛ المعرفات محفوظة والقيم الناقصة تعرض —.");
  const identityKey=(row:any)=>JSON.stringify([clean(object(row.adGroup).id),clean(object(object(row.adGroupAd).ad).id)]);
  const metricsById=new Map((metricRead?.rows||[]).map(row=>[identityKey(row),object(row.metrics)]));
  const adRows=[...new Map(identityRead.rows.map(row=>[identityKey(row),row])).values()].map(row=>({...row,metrics:metricsById.get(identityKey(row))}));
  const ads = adRows.map((row) => {
    const group = object(row.adGroup);
    const wrapper = object(row.adGroupAd);
    const ad = object(wrapper.ad);
    const metrics = object(row.metrics);
    const adId = clean(ad.id);
    const groupId = clean(group.id);
    if (!adId) return null;
    if (groupId && !groups.has(groupId)) groups.set(groupId, { groupId, groupName: clean(group.name) || groupId, status: "", adCount: 0 });
    const headlines = (Array.isArray(object(ad.responsiveSearchAd).headlines) ? object(ad.responsiveSearchAd).headlines : [])
      .map((item: any) => clean(object(item).text)).filter(Boolean);
    const type = clean(ad.type);
    const micros=adMetric(metrics.costMicros),spend=micros===null?null:micros/1_000_000;
    const conversions=adMetric(metrics.conversions),ctr=adMetric(metrics.ctr);
    return {
      adId, name: clean(ad.name) || headlines[0] || GOOGLE_AD_TYPE_LABELS[type] || adId, groupId, groupName: groups.get(groupId)?.groupName || groupId,
      status: groupStatus(clean(wrapper.status)), creativeId: adId, kind: /VIDEO/.test(type) ? "video" : /IMAGE|DISPLAY|CAROUSEL/.test(type) ? "image" : "unknown",
      thumbnailUrl: "", mediaUrls: [] as string[], videoUrl: "", adText: headlines.slice(0, 3).join(" | "),
      destinationUrl: clean(Array.isArray(ad.finalUrls) ? ad.finalUrls[0] : ""),
      spend, impressions:adMetric(metrics.impressions), clicks:adMetric(metrics.clicks), ctr:ctr===null?null:ctr*100,
      leads: null, results: conversions, resultLabel: "تحويلات", videoViews: null, interactions: null,
      costPerResult: conversions!==null&&conversions>0&&spend!==null?spend/conversions:null,
    };
  }).filter((item): item is NonNullable<typeof item> => Boolean(item));
  // Performance Max has no ad groups or ads: its verified identity is the asset group, which acts as
  // both the group and the creative. Nothing is guessed; the IDs come straight from Google Ads.
  if (clean(parent.advertisingChannelType) === "PERFORMANCE_MAX") {
    try {
      const assetRead = await googleAdsSearch(accessToken, account.id,
        `SELECT asset_group.id, asset_group.name, asset_group.status FROM asset_group WHERE campaign.id = ${campaignId} AND asset_group.status != 'REMOVED'`, account.loginId, CAMPAIGN_PAGES);
      incomplete ||= assetRead.incomplete;
      for (const row of assetRead.rows) {
        const asset = object(row.assetGroup), id = clean(asset.id), name = clean(asset.name) || id;
        if (!id) continue;
        groups.set(id, { groupId: id, groupName: name, status: groupStatus(clean(asset.status)), adCount: 0 });
        ads.push({
          adId: id, name, groupId: id, groupName: name, status: groupStatus(clean(asset.status)), creativeId: id, kind: "unknown" as const,
          thumbnailUrl: "", mediaUrls: [] as string[], videoUrl: "", adText: "", destinationUrl: "",
          spend: null, impressions: null, clicks: null, ctr: null, leads: null, results: null, resultLabel: "تحويلات",
          videoViews: null, interactions: null, costPerResult: null,
        });
      }
    } catch { warnings.push("تعذر جلب مجموعات الأصول من Google؛ أعد التحديث."); }
  }
  for (const ad of ads) { const group = groups.get(ad.groupId); if (group) group.adCount += 1; }
  if (!ads.length) warnings.push("هذه الحملة لا تحتوي على إعلانات ضمن مجموعات إعلانية (مثل Performance Max التي تعمل بمجموعات أصول).");
  if (incomplete) warnings.push("الحملة تحتوي على صفحات إضافية لم تُحمّل؛ المعروض جزء من الإعلانات.");
  return { ok: true, platform: "youtube" as const, campaignId, accountId, campaignName:clean(parent.name), objective:clean(parent.advertisingChannelType), currency: account.currency, period,
    groups: [...groups.values()], ads, warnings: [...new Set(warnings)], incomplete };
}

/** Google account-wide identity queries intentionally exclude date filters and metrics. */
export async function googleCatalogAccounts(sql:Sql,consume:(catalog:AccountCatalog)=>Promise<void>,canStart:()=>boolean){
  const {accessToken}=await googleAdsAccess(sql),{accounts,warnings}=await loadAccounts(accessToken);
  let errors=0,incomplete=warnings.some(w=>!/not yet enabled|has been deactivated|CUSTOMER_NOT_ENABLED/i.test(w));
  for(const account of rotateCatalogWork(accounts,a=>a.id)){
    if(!canStart()){incomplete=true;break;}
    const accountId=account.id;
    try{
      const read=(q:string)=>googleAdsSearch(accessToken,accountId,q,account.loginId,CAMPAIGN_PAGES);
      const [campaigns,groups,ads]=await Promise.all([
        read("SELECT campaign.id, campaign.name, campaign.advertising_channel_type FROM campaign WHERE campaign.status != 'REMOVED'"),
        read("SELECT campaign.id, ad_group.id, ad_group.name FROM ad_group WHERE ad_group.status != 'REMOVED'"),
        read("SELECT campaign.id, ad_group.id, ad_group.name, ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines FROM ad_group_ad WHERE ad_group_ad.status != 'REMOVED'")
          .catch(()=>read("SELECT campaign.id, ad_group.id, ad_group.name, ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.final_urls FROM ad_group_ad WHERE ad_group_ad.status != 'REMOVED'"))
      ]);
      const catalog=catalogHierarchy(campaigns.rows.map(r=>{const c=object(r.campaign);return {accountId,id:catalogId(c.id),name:clean(c.name),objective:clean(c.advertisingChannelType)};}),
        groups.rows.map(r=>({campaignId:catalogId(object(r.campaign).id),groupId:catalogId(object(r.adGroup).id),groupName:clean(object(r.adGroup).name)})),
        ads.rows.map(r=>{const a=object(object(r.adGroupAd).ad);const headlines=object(a.responsiveSearchAd).headlines;return {campaignId:catalogId(object(r.campaign).id),groupId:catalogId(object(r.adGroup).id),groupName:clean(object(r.adGroup).name),adId:catalogId(a.id),name:clean(a.name)||clean(Array.isArray(headlines)?object(headlines[0]).text:''),creativeId:catalogId(a.id),destinationUrl:clean(Array.isArray(a.finalUrls)?a.finalUrls[0]:'')};}));
      catalog.incomplete||=campaigns.incomplete||groups.incomplete||ads.incomplete;await consume(catalog);incomplete||=catalog.incomplete;
    }catch{errors++;}
  }
  return {errors,incomplete};
}

/** Report-level Google Ads statistics (including campaign totals for PMax).
 * Google interactions are not social post engagement; do not substitute clicks. */
export async function googleUnifiedReportMetrics(sql:Sql,accountId:string,campaignId:string,from:string,to:string){
  const {adMetric,adMoneySar}=await import('../shared/campaign-ad-details.js');
  if(!/^\d{5,32}$/.test(accountId)||!/^\d{5,32}$/.test(campaignId))throw new Error('معرف Google Ads غير صالح');
  const {accessToken}=await googleAdsAccess(sql),{accounts}=await loadAccounts(accessToken),account=accounts.find(a=>a.id===accountId);
  if(!account)throw new Error('الحساب غير مصرح به');
  const period=resolveGoogleAdsPeriod({since:from,until:to},account.timezone);
  const where=` WHERE campaign.id = ${campaignId} AND segments.date BETWEEN '${period.since}' AND '${period.until}'`;
  const queries=['SELECT campaign.id, metrics.cost_micros FROM campaign','SELECT campaign.id, ad_group.id, ad_group.name, metrics.cost_micros FROM ad_group','SELECT campaign.id, ad_group.id, ad_group.name, ad_group_ad.ad.id, ad_group_ad.ad.name, metrics.cost_micros FROM ad_group_ad'];
  const reads=await Promise.allSettled(queries.map(async q=>{try{return await googleAdsSearch(accessToken,accountId,q.replace('metrics.cost_micros','metrics.cost_micros, metrics.engagements')+where,account.loginId,CAMPAIGN_PAGES);}catch{return googleAdsSearch(accessToken,accountId,q+where,account.loginId,CAMPAIGN_PAGES);}}));
  const rows:import('../shared/marketing-unified-report.js').ReportMetricRow[]=[];let incomplete=false;const warnings:string[]=[];
  let total:{spend:number|null;interactions:number|null}={spend:null,interactions:null};
  for(let i=0;i<reads.length;i++){
    const read=reads[i];if(read.status!=='fulfilled'||read.value.incomplete){incomplete=true;continue;}
    const buckets=new Map<string,import('../shared/marketing-unified-report.js').ReportMetricRow[]>();
    for(const r of read.value.rows){if(clean(object(r.campaign).id)!==campaignId)continue;const g=object(r.adGroup),a=object(object(r.adGroupAd).ad),groupId=i?clean(g.id):'',adId=i===2?clean(a.id):'';if(i&&!groupId||i===2&&!adId)continue;
      const native=adMetric(object(r.metrics).costMicros);const item={platform:'',groupId,adId,name:clean(a.name||g.name),spend:adMoneySar(native===null?null:native/1_000_000,account.currency),interactions:adMetric(object(r.metrics).engagements)};
      const k=JSON.stringify([groupId,adId]),list=buckets.get(k)||[];list.push(item);buckets.set(k,list);
    }
    for(const list of buckets.values()){const item=list.length===1?list[0]:{...list[0],spend:null,interactions:null};if(list.length>1)incomplete=true;if(i===0)total=item;else rows.push(item);}
  }
  if(incomplete)warnings.push('Google Ads: بعض المستويات غير متاحة (مثل Performance Max).');
  return {total:{spend:total.spend,interactions:total.interactions},rows,warnings,incomplete};
}
