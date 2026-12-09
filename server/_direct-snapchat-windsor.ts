/** Snapchat campaigns in Direct Publish through the EXISTING Windsor.ai connection (read-only).
 *
 * This is the interim path while Snapchat's own Public Profile API allowlist is pending. It reuses the
 * Windsor adapter already used by «تقارير الحملات» (WINDSOR_SNAPCHAT_API_KEY) and never touches the direct
 * Snapchat OAuth connection. Windsor only supplies reporting rows, so there is no publishing here, and
 * fields Windsor does not return (status, objective, impressions) stay null instead of being invented.
 */
import { validateCampaignReportRange } from "../shared/campaign-report.js";
import { snapchatStandaloneCampaignAds, windsorSnapchatAdsData, type WindsorPayload } from "./_marketing-windsor-snapchat.js";

type Json = Record<string, any>;
const clean = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const number = (value: unknown): number | null => {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export type SnapchatWindsorQuery = { adAccountId?: string; datePreset?: string; since?: string; until?: string };

function riyadhToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
function shift(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** Inclusive reporting range in Asia/Riyadh. Windsor reporting allows at most one year. */
export function resolveSnapchatWindsorPeriod(query: SnapchatWindsorQuery, now = new Date()) {
  const since = clean(query.since);
  const until = clean(query.until);
  if (since || until) {
    validateCampaignReportRange(since, until);
    return { preset: "custom", since, until };
  }
  const today = riyadhToday(now);
  const preset = clean(query.datePreset) || "last_30d";
  const days = /^last_(7|14|30|90)d$/.exec(preset);
  if (days) return { preset, since: shift(today, -(Number(days[1]) - 1)), until: today };
  if (preset === "last_365d") return { preset, since: shift(today, -365), until: today };
  if (preset === "this_month") return { preset, since: `${today.slice(0, 7)}-01`, until: today };
  if (preset === "this_year") return { preset, since: `${today.slice(0, 4)}-01-01`, until: today };
  if (preset === "last_month") {
    const last = shift(`${today.slice(0, 7)}-01`, -1);
    return { preset, since: `${last.slice(0, 7)}-01`, until: last };
  }
  throw new Error("فترة غير مدعومة في Windsor.ai");
}

/** Pure mapper: Windsor payload -> the Snapchat campaigns panel model. */
export function mapSnapchatWindsorOverview(payload: WindsorPayload, period: { preset: string; since: string; until: string }, adAccountId = "") {
  const accounts = payload.reports.map((report) => ({ id: report.account.id, name: report.account.name || report.account.id, currency: report.account.currency }));
  const selected = payload.reports.find((report) => report.account.id === clean(adAccountId)) || payload.reports[0];
  const campaigns = (selected?.campaigns || []).map((campaign) => {
    const metrics = object(campaign.metrics);
    return {
      id: campaign.id, name: campaign.name, accountId: selected!.account.id, accountName: selected!.account.name,
      status: "", objective: "", startTime: "", endTime: "", dailyBudget: null,
      spend: number(metrics.spend), clicks: number(metrics.clicks), leads: number(metrics.leads), interactions: number(metrics.interactions),
      impressions: null, swipes: null, videoViews: null, statsError: "",
    };
  }).sort((a, b) => (b.spend ?? -1) - (a.spend ?? -1) || a.name.localeCompare(b.name));
  return {
    ok: true as const, source: "windsor" as const, status: payload.status, note: payload.note,
    accounts, selectedAccountId: selected?.account.id || "", currency: selected?.account.currency || "",
    campaigns, period, warnings: [...new Set(payload.reports.flatMap((report) => report.warnings || []))],
    incomplete: Boolean(selected?.incomplete),
  };
}

export async function snapchatWindsorAdsOverview(query: SnapchatWindsorQuery) {
  const period = resolveSnapchatWindsorPeriod(query);
  const payload = await windsorSnapchatAdsData(period.since, period.until);
  return mapSnapchatWindsorOverview(payload, period, clean(query.adAccountId));
}

/** Pure mapper: Windsor ad rows -> the shared campaign drill-down model. */
export function mapSnapchatWindsorDetails(
  source: Awaited<ReturnType<typeof snapchatStandaloneCampaignAds>>,
  input: { accountId: string; campaignId: string; period: { preset: string; since: string; until: string } },
) {
  const ads = source.ads.map((ad) => ({
    adId: ad.adId, name: ad.name, groupId: ad.groupId, groupName: ad.groupName, status: ad.status || "",
    creativeId: ad.creativeId, kind: ad.kind, thumbnailUrl: ad.thumbnailUrl, mediaUrls: ad.mediaUrls, videoUrl: ad.videoUrl,
    spend: ad.spend, impressions: ad.impressions, clicks: ad.clicks, leads: ad.leads, results: null as number | null, resultLabel: "",
    videoViews: ad.videoViews, interactions: ad.interactions, costPerResult: null as number | null,
  }));
  return {
    ok: true as const, platform: "snapchat" as const, source: "windsor" as const,
    campaignId: input.campaignId, accountId: input.accountId,
    // Windsor ad spend is already normalised to SAR by the shared adapter (null when the currency is unsupported).
    currency: "SAR", period: input.period, groups: source.adGroups, ads, warnings: source.warnings, incomplete: source.incomplete,
  };
}

export async function snapchatWindsorCampaignDetails(query: { accountId: string; campaignId: string } & SnapchatWindsorQuery) {
  const accountId = clean(query.accountId);
  const campaignId = clean(query.campaignId);
  if (!accountId || !campaignId) throw new Error("معرف حساب Snapchat أو الحملة غير صالح");
  const period = resolveSnapchatWindsorPeriod(query);
  const source = await snapchatStandaloneCampaignAds(accountId, campaignId, period.since, period.until);
  return mapSnapchatWindsorDetails(source, { accountId, campaignId, period });
}
