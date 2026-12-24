/** Read-only X (Twitter) Ads and LinkedIn Ads for the direct-publish UI, through
 * the Windsor.ai API. No publishing, no writes, no OAuth: Windsor holds the ad
 * account authorization. Every request is <= 9 fields. Rows are never summed
 * across duplicate identities; a value that is not unique is reported as unknown. */
import { createHash } from 'node:crypto';
import { validateCampaignReportRange } from '../shared/campaign-report.js';
import { adMetric } from '../shared/campaign-ad-details.js';
import { windsorDirectPeriod } from './_direct-windsor-snapchat.js';
import { adMoneySar } from '../shared/campaign-ad-details.js';
import { syncTrackingCatalog } from './_forward-ad-tracking.js';
import type { getSql } from './_db.js';

type Row = Record<string, unknown>;
export type WindsorAdsPlatform = 'x' | 'linkedin';
type Query = { platform?: unknown; accountId?: string; campaignId?: string; datePreset?: string; since?: string; until?: string; fresh?: boolean };

const str = (v: unknown) => typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';
const safeId = (v: unknown) => { const s = str(v); return /^[a-zA-Z0-9_.:-]{1,180}$/.test(s) && !/^\d+e\d+$/i.test(s) ? s : ''; };
const object = (v: unknown): Row => v && typeof v === 'object' && !Array.isArray(v) ? v as Row : {};
const cleanCurrency = (v: unknown) => /^[A-Z]{3}$/.test(str(v).toUpperCase()) ? str(v).toUpperCase() : '';

type PlatformConfig = {
  label: string; connector: string; keyEnv: string; currencyEnv: string;
  /** Windsor field IDs, from the connector field reference. */
  totals: readonly string[]; metrics: readonly string[]; ads: readonly string[];
  statusField: string; objectiveField: string; leadsField: string | null; engagementsField: string | null; videoField: string | null;
  adId: string; adName: string; groupName: string | null; resultLabel: string;
};
export const WINDSOR_ADS_CONFIG: Record<WindsorAdsPlatform, PlatformConfig> = {
  x: {
    label: 'X', connector: 'twitter', keyEnv: 'WINDSOR_TWITTER_API_KEY', currencyEnv: 'WINDSOR_TWITTER_CURRENCY',
    totals: ['account_id', 'account_name', 'campaign_id', 'campaign', 'campaign_status', 'objective', 'currency', 'spend', 'impressions'],
    metrics: ['account_id', 'campaign_id', 'clicks', 'url_clicks', 'engagements', 'video_total_views'],
    ads: ['account_id', 'campaign_id', 'adgroup', 'promoted_tweet_id', 'ad_name', 'spend', 'impressions', 'clicks', 'engagements'],
    statusField: 'campaign_status', objectiveField: 'objective', leadsField: null, engagementsField: 'engagements', videoField: 'video_total_views',
    adId: 'promoted_tweet_id', adName: 'ad_name', groupName: 'adgroup', resultLabel: 'نقرات الرابط',
  },
  linkedin: {
    label: 'LinkedIn', connector: 'linkedin', keyEnv: 'WINDSOR_LINKEDIN_API_KEY', currencyEnv: 'WINDSOR_LINKEDIN_CURRENCY',
    totals: ['account_id', 'account_name', 'campaign_id', 'campaign', 'campaign_status', 'campaign_objective_type', 'currency', 'spend', 'impressions'],
    metrics: ['account_id', 'campaign_id', 'clicks', 'oneclickleads', 'video_views'],
    ads: ['account_id', 'campaign_id', 'campaign_group_name', 'creative_id', 'creative_name', 'spend', 'impressions', 'clicks', 'oneclickleads'],
    statusField: 'campaign_status', objectiveField: 'campaign_objective_type', leadsField: 'oneclickleads', engagementsField: null, videoField: 'video_views',
    adId: 'creative_id', adName: 'creative_name', groupName: 'campaign_group_name', resultLabel: 'عملاء محتملون',
  },
};

export function windsorAdsPlatform(value: unknown): WindsorAdsPlatform {
  const v = str(value).toLowerCase();
  if (v === 'x' || v === 'twitter') return 'x';
  if (v === 'linkedin') return 'linkedin';
  throw new Error('منصة إعلانات غير مدعومة');
}
export function windsorAdsConfigured(platform: WindsorAdsPlatform) { return Boolean(str(process.env[WINDSOR_ADS_CONFIG[platform].keyEnv])); }

const cache = new Map<string, { expires: number; rows: Row[] }>();
async function read(platform: WindsorAdsPlatform, fields: readonly string[], since: string, until: string, fresh: boolean): Promise<Row[]> {
  if (fields.length > 9) throw new Error('Windsor field limit exceeded');
  const config = WINDSOR_ADS_CONFIG[platform];
  const secret = str(process.env[config.keyEnv]);
  if (!secret) throw new Error(`اضبط ${config.keyEnv} داخل متغيرات Vercel لربط ${config.label} Ads عبر Windsor.ai`);
  const hash = createHash('sha256').update(JSON.stringify([platform, secret, since, until, fields])).digest('hex');
  const cached = cache.get(hash);
  if (!fresh && cached && cached.expires > Date.now()) return cached.rows;
  const url = new URL(`https://connectors.windsor.ai/${config.connector}`);
  url.searchParams.set('date_from', since);
  url.searchParams.set('date_to', until);
  url.searchParams.set('fields', fields.join(','));
  url.searchParams.set('api_key', secret);
  url.searchParams.set('_max_rows', '50000');
  let response: Response;
  try { response = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(22_000) }); }
  catch { throw new Error('تعذر الوصول لخدمة Windsor.ai أو انتهت المهلة'); }
  // The API key is part of the URL: never echo the URL, query or response body.
  if (!response.ok) throw new Error(`Windsor.ai HTTP ${response.status} - تحقق من صلاحية مفتاح ${config.label} واشتراك Windsor وربط الحساب`);
  let data: Row;
  try { data = object(await response.json()); } catch { throw new Error('Windsor.ai أعاد استجابة غير صالحة'); }
  if (!Array.isArray(data.data)) throw new Error('Windsor.ai لم يرجع قائمة بيانات');
  if (data.data.length > 35_000) throw new Error('عدد السجلات كبير؛ اختر فترة أقصر');
  const rows = (data.data as unknown[]).map(object);
  cache.set(hash, { expires: Date.now() + 300_000, rows });
  if (cache.size > 24) cache.delete(cache.keys().next().value!);
  return rows;
}

const campaignKey = (r: Row) => safeId(r.account_id) && safeId(r.campaign_id) ? JSON.stringify([safeId(r.account_id), safeId(r.campaign_id)]) : '';
/** Index rows by identity. A field with more than one distinct value for one identity is unknown, never summed. */
export function indexUnique(rows: Row[], identity: (r: Row) => string, fields: readonly string[]) {
  const buckets = new Map<string, Map<string, Set<string>>>();
  for (const r of rows) {
    const k = identity(r); if (!k) continue;
    let b = buckets.get(k); if (!b) { b = new Map(); buckets.set(k, b); }
    for (const f of fields) {
      const v = r[f]; if (v == null || v === '') continue;
      let values = b.get(f); if (!values) { values = new Set(); b.set(f, values); }
      values.add(typeof v === 'number' ? String(v) : str(v));
    }
  }
  const out = new Map<string, Row>();
  for (const [k, b] of buckets) { const row: Row = {}; for (const [f, values] of b) if (values.size === 1) row[f] = [...values][0]; out.set(k, row); }
  return out;
}
const ratio = (n: number | null, d: number | null, m = 1) => n !== null && d !== null && d > 0 ? n * m / d : null;
const warningLimit = 'Windsor يعرض بيانات الفترة المختارة فقط؛ قد لا تظهر حملات بلا نشاط فيها. الحالة والأهداف تعتمد على ما يرجعه Windsor.';

export function buildWindsorAdsOverview(platform: WindsorAdsPlatform, totals: Row[], metrics: Row[], warnings: string[]) {
  const config = WINDSOR_ADS_CONFIG[platform];
  const identity = indexUnique(totals, campaignKey, config.totals);
  const extra = indexUnique(metrics, campaignKey, config.metrics);
  const fallbackCurrency = cleanCurrency(process.env[config.currencyEnv]);
  const campaigns = [...identity].map(([k, t]) => {
    const m = extra.get(k) || {};
    const [accountId, campaignId] = JSON.parse(k) as string[];
    const currency = cleanCurrency(t.currency) || fallbackCurrency;
    const spendRaw = adMetric(t.spend);
    const impressions = adMetric(t.impressions), clicks = adMetric(m.clicks);
    const leads = config.leadsField ? adMetric(m[config.leadsField]) : null;
    const spend = currency ? spendRaw : null;
    return {
      id: campaignId, name: str(t.campaign) || campaignId, accountId, accountName: str(t.account_name) || accountId, currency,
      status: str(t[config.statusField]) || 'UNKNOWN', objective: str(t[config.objectiveField]),
      spend, impressions, clicks, leads,
      linkClicks: platform === 'x' ? adMetric(m.url_clicks) : null,
      engagements: config.engagementsField ? adMetric(m[config.engagementsField]) : null,
      videoViews: config.videoField ? adMetric(m[config.videoField]) : null,
      ctr: ratio(clicks, impressions, 100), cpm: ratio(spend, impressions, 1000), cpc: ratio(spend, clicks), costPerLead: ratio(spend, leads),
    };
  }).sort((a, b) => (b.spend ?? -1) - (a.spend ?? -1));
  if (campaigns.some(c => !c.currency)) warnings.push(`عملة ${config.label} غير معروفة لبعض الحملات؛ الصرف غير متاح. يمكن ضبط ${config.currencyEnv} على السيرفر.`);
  const accounts = [...new Map(campaigns.map(c => [c.accountId, { id: c.accountId, name: c.accountName, currency: c.currency }])).values()];
  return { campaigns, accounts };
}

async function optional(platform: WindsorAdsPlatform, fields: readonly string[], since: string, until: string, fresh: boolean, warnings: string[], label: string) {
  try { return await read(platform, fields, since, until, fresh); }
  catch { warnings.push(`لم تتوفر ${label} من Windsor.ai؛ تُعرض القيم الناقصة —.`); return [] as Row[]; }
}

export async function windsorAdsOverview(query: Query) {
  const platform = windsorAdsPlatform(query.platform);
  const config = WINDSOR_ADS_CONFIG[platform];
  if (!windsorAdsConfigured(platform)) {
    return { ok: true, source: 'windsor', platform, configured: false, note: `اضبط ${config.keyEnv} داخل متغيرات Vercel ثم أعد النشر، واربط حساب ${config.label} Ads داخل Windsor.ai.`, accounts: [], selectedAccountId: '', currency: '', campaigns: [], warnings: [], incomplete: false };
  }
  const period = windsorDirectPeriod(query);
  const warnings: string[] = [warningLimit];
  const totals = await read(platform, config.totals, period.since, period.until, Boolean(query.fresh));
  const metrics = await optional(platform, config.metrics, period.since, period.until, Boolean(query.fresh), warnings, 'مقاييس الحملات');
  const built = buildWindsorAdsOverview(platform, totals, metrics, warnings);
  const wanted = str(query.accountId);
  const selectedAccountId = built.accounts.some(a => a.id === wanted) ? wanted : (built.accounts[0]?.id || '');
  const campaigns = built.campaigns.filter(c => c.accountId === selectedAccountId);
  const note = built.accounts.length ? '' : `لا توجد بيانات ${config.label} Ads في هذه الفترة. تأكد من ربط الحساب في Windsor.ai واختيار الحساب الإعلاني.`;
  return {
    ok: true, source: 'windsor', platform, configured: true, note,
    accounts: built.accounts, selectedAccountId, currency: built.accounts.find(a => a.id === selectedAccountId)?.currency || '',
    campaigns, period: { since: period.since, until: period.until, preset: period.preset }, warnings, incomplete: false,
  };
}

export function buildWindsorAdsDetails(platform: WindsorAdsPlatform, rows: Row[], accountId: string, campaignId: string, currency: string, warnings: string[]) {
  const config = WINDSOR_ADS_CONFIG[platform];
  const scoped = rows.filter(r => safeId(r.account_id) === accountId && safeId(r.campaign_id) === campaignId);
  const adKey = (r: Row) => safeId(r[config.adId]) ? JSON.stringify([safeId(r[config.adId])]) : '';
  const index = indexUnique(scoped, adKey, config.ads);
  const omitted = scoped.filter(r => !adKey(r)).length;
  if (omitted) warnings.push('تم استبعاد سجلات إعلانات بلا معرّف من Windsor.ai.');
  const ads = [...index].map(([k, r]) => {
    const [adId] = JSON.parse(k) as string[];
    const impressions = adMetric(r.impressions), clicks = adMetric(r.clicks);
    const spend = currency ? adMetric(r.spend) : null;
    const leads = config.leadsField ? adMetric(r[config.leadsField]) : null;
    return {
      adId, name: str(r[config.adName]) || adId, groupName: config.groupName ? str(r[config.groupName]) : '',
      spend, impressions, clicks, leads, engagements: config.engagementsField ? adMetric(r[config.engagementsField]) : null,
      ctr: ratio(clicks, impressions, 100), cpc: ratio(spend, clicks), costPerLead: ratio(spend, leads),
    };
  }).sort((a, b) => (b.spend ?? -1) - (a.spend ?? -1));
  if (!ads.length) warnings.push('لم يرجع Windsor إعلانات بمعرّفات مؤكدة لهذه الحملة في الفترة.');
  return { ads, incomplete: omitted > 0 };
}

export async function windsorAdsCampaignDetails(query: Query) {
  const platform = windsorAdsPlatform(query.platform);
  const config = WINDSOR_ADS_CONFIG[platform];
  const accountId = safeId(query.accountId), campaignId = safeId(query.campaignId);
  if (!accountId || !campaignId) throw new Error('حدد الحساب والحملة');
  if (!windsorAdsConfigured(platform)) throw new Error(`اضبط ${config.keyEnv} أولًا`);
  const period = windsorDirectPeriod(query);
  validateCampaignReportRange(period.since, period.until);
  const warnings: string[] = [];
  const totals = await read(platform, config.totals, period.since, period.until, Boolean(query.fresh));
  const known = indexUnique(totals, campaignKey, config.totals).get(JSON.stringify([accountId, campaignId]));
  if (!known) throw new Error('لم تظهر هذه الحملة في بيانات Windsor لهذه الفترة');
  const currency = cleanCurrency(known.currency) || cleanCurrency(process.env[config.currencyEnv]);
  const adRows = await read(platform, config.ads, period.since, period.until, Boolean(query.fresh));
  const built = buildWindsorAdsDetails(platform, adRows, accountId, campaignId, currency, warnings);
  return {
    ok: true, source: 'windsor', platform, accountId, campaignId, campaignName: str(known.campaign) || campaignId, currency,
    period: { since: period.since, until: period.until, preset: period.preset }, ...built, warnings,
  };
}

type Sql = ReturnType<typeof getSql>;
const CATALOG_MAX_AGE_MS = 2 * 60 * 60 * 1000;

/** X and LinkedIn expose no ad-group ID through Windsor, so the campaign is its own single group.
 * Only verified provider IDs are stored: campaign, promoted tweet / creative. Nothing is guessed. */
export async function syncWindsorAdsCatalog(sql: Sql, platform: WindsorAdsPlatform, fresh = false) {
  if (!windsorAdsConfigured(platform)) return { synced: 0, skipped: true };
  const config = WINDSOR_ADS_CONFIG[platform];
  // The list must equal what Direct Publish shows for the accounts, with no reporting-date floor: read the same
  // default window Direct Publish uses (last 30 days), the widest one (365 days) and the last 7 days, and keep every
  // campaign found: a campaign launched in the last few days can show only in the 7-day window.
  const windows = ['last_7d', 'last_30d', 'maximum'].map(datePreset => windsorDirectPeriod({ datePreset }));
  const campaignsByKey = new Map<string, Row>();
  const adRows: Row[] = [];
  let firstFailure: unknown = null, anyRead = false;
  for (const window of windows) {
    try {
      const totals = await read(platform, config.totals, window.since, window.until, fresh);
      anyRead = true;
      for (const [key, row] of indexUnique(totals, campaignKey, config.totals)) if (!campaignsByKey.has(key)) campaignsByKey.set(key, row);
      adRows.push(...await optional(platform, config.ads, window.since, window.until, fresh, [], 'إعلانات الحملات'));
    } catch (error) { firstFailure = firstFailure || error; }
  }
  if (!anyRead) throw firstFailure instanceof Error ? firstFailure : new Error('تعذرت قراءة حملات Windsor.ai');
  let synced = 0;
  for (const [key, t] of campaignsByKey) {
    const [accountId, campaignId] = JSON.parse(key) as string[];
    const name = str(t.campaign) || campaignId;
    // One source per campaign: never add Windsor's campaign-as-group rows next to X's real ad groups.
    if (platform === 'x') {
      const [real] = await sql<{ n: number }[]>`select count(*)::int as n from marketing.ad_tracking_catalog where provider='x' and account_id=${accountId} and campaign_id=${campaignId} and group_id<>'' and group_id<>campaign_id`;
      if (real?.n) continue;
    }
    const scoped = adRows.filter(r => safeId(r.account_id) === accountId && safeId(r.campaign_id) === campaignId);
    const adKey = (r: Row) => safeId(r[config.adId]) ? JSON.stringify([safeId(r[config.adId])]) : '';
    const ads = [...indexUnique(scoped, adKey, config.ads)].map(([k, r]) => {
      const [adId] = JSON.parse(k) as string[];
      return { adId, name: str(r[config.adName]) || adId, groupId: campaignId, groupName: name, creativeId: adId };
    });
    await syncTrackingCatalog(sql, platform, accountId, campaignId, { groups: [{ groupId: campaignId, groupName: name }], ads }, name, str(t[config.objectiveField]));
    synced++;
  }
  return { synced, skipped: false };
}

/** Refresh X / LinkedIn identities at most every two hours; a failure keeps the saved catalog.
 * Each platform reports what happened, so a caller can show the real reason instead of an empty list. */
export type WindsorCatalogOutcome = { platform: WindsorAdsPlatform; status: 'ok' | 'fresh' | 'skipped' | 'failed'; synced: number; reason: string };
export async function ensureWindsorAdsCatalog(sql: Sql, only?: unknown, force = false): Promise<WindsorCatalogOutcome[]> {
  const wanted = (['x', 'linkedin'] as const).filter(p => !only || only === '' || only === p);
  const outcomes: WindsorCatalogOutcome[] = [];
  for (const platform of wanted) {
    try {
      if (platform === 'x') {
        // Connected X Ads gives real ad groups (line items) and ads (promoted posts): use it instead of Windsor's campaign-as-group.
        const direct = await import('./_direct-x-ads.js');
        if (await direct.xAdsConnected(sql) && await direct.ensureXAdsCatalog(sql)) { outcomes.push({ platform, status: 'ok', synced: 0, reason: '' }); continue; } // X direct is the primary source; Windsor only when it failed
      }
    } catch { /* fall through to Windsor */ }
    if (!windsorAdsConfigured(platform)) { outcomes.push({ platform, status: 'skipped', synced: 0, reason: `مفتاح ${WINDSOR_ADS_CONFIG[platform].keyEnv} غير مضبوط` }); continue; }
    try {
      const [state] = await sql<{ ready: boolean; age: number | null }[]>`select to_regclass('marketing.ad_tracking_catalog') is not null as ready,
        (select extract(epoch from now() - max(refreshed_at)) * 1000 from marketing.ad_tracking_catalog where provider=${platform}) as age`;
      if (!state?.ready) { outcomes.push({ platform, status: 'skipped', synced: 0, reason: 'جدول مرجع الإعلانات غير جاهز' }); continue; }
      if (!force && state.age !== null && Number(state.age) < CATALOG_MAX_AGE_MS) { outcomes.push({ platform, status: 'fresh', synced: 0, reason: '' }); continue; }
      const result = await syncWindsorAdsCatalog(sql, platform, force);
      outcomes.push({ platform, status: 'ok', synced: result.synced, reason: result.synced ? '' : 'لم يرجع Windsor أي حملة في الفترة' });
    } catch (error) {
      // Keep the last saved identities; the message never carries the URL or key (read() builds clean messages).
      outcomes.push({ platform, status: 'failed', synced: 0, reason: error instanceof Error ? error.message : 'تعذر تحديث المرجع' });
    }
  }
  return outcomes;
}

/** Report metrics: spend in SAR and interactions (X engagements; LinkedIn clicks), from Windsor only. */
export async function windsorAdsUnifiedReportMetrics(platform: WindsorAdsPlatform, accountId: string, campaignId: string, from: string, to: string) {
  const config = WINDSOR_ADS_CONFIG[platform];
  const warnings: string[] = [];
  const totals = await read(platform, config.totals, from, to, false);
  const known = indexUnique(totals, campaignKey, config.totals).get(JSON.stringify([accountId, campaignId]));
  if (!known) throw new Error('لا تتوفر الحملة في بيانات Windsor للفترة المحددة');
  const currency = cleanCurrency(known.currency) || cleanCurrency(process.env[config.currencyEnv]);
  const interactionField = config.engagementsField || 'clicks';
  const campaignRows = indexUnique(await read(platform, ['account_id', 'campaign_id', interactionField], from, to, false), campaignKey, [interactionField]);
  const total = { spend: adMoneySar(known.spend, currency), interactions: adMetric(campaignRows.get(JSON.stringify([accountId, campaignId]))?.[interactionField]) };
  if (total.spend === null) warnings.push('عملة الحملة غير معروفة؛ المصروف غير متاح.');
  if (total.interactions === null) warnings.push('التفاعلات غير متاحة من Windsor.ai؛ تعرض —، ولا يتم تقديرها.');
  const adRows = await optional(platform, config.ads, from, to, false, warnings, 'إعلانات الحملة');
  const built = buildWindsorAdsDetails(platform, adRows, accountId, campaignId, currency, warnings);
  const rows = built.ads.map(a => ({
    platform: '', groupId: campaignId, adId: a.adId, name: a.name,
    spend: adMoneySar(a.spend, currency), interactions: config.engagementsField ? a.engagements : a.clicks,
  }));
  return { total, rows, warnings, incomplete: warnings.length > 0 || built.incomplete };
}
