/**
 * Read-only Meta Ads Manager reporting. This integration intentionally never
 * inserts into the organic post/CRM/scheduled publishing tables and never
 * creates, modifies or pauses a campaign on Meta.
 *
 * Requires a Meta user/system-user token with ads_read (or ads_management) and
 * ad account access. The existing Facebook Page token is NOT an Ads token.
 */
import crypto from 'node:crypto';
import { getSql } from './_db.js';
import { decryptPlatformToken } from './_platform-connections.js';

type Sql = ReturnType<typeof getSql>;
type GraphRow = Record<string, any>;
type MetaAdsPreset = 'today' | 'yesterday' | 'last_7d' | 'last_30d' | 'this_month';
const PRESETS = new Set<MetaAdsPreset>(['today', 'yesterday', 'last_7d', 'last_30d', 'this_month']);
const clean = (value: unknown): string => String(value ?? '').trim();
const rows = (input: unknown): GraphRow[] => Array.isArray(input) ? input as GraphRow[] : [];
const numberOrNull = (input: unknown): number | null => input === null || input === undefined || input === '' || !Number.isFinite(Number(input)) ? null : Math.max(0, Number(input));
const graphVersion = () => clean(process.env.META_GRAPH_VERSION) || 'v25.0';
const maxAccountsPerRequest = 4;
const graphTimeout = 11_000;
const MAX_MANAGER_LENGTH = 120;
const CAMPAIGN_ID_RE = /^[0-9]{1,30}$/;

export function metaAdsPreset(input: unknown): MetaAdsPreset {
  const value = clean(input) as MetaAdsPreset;
  return PRESETS.has(value) ? value : 'last_30d';
}

/** Date boundaries are inclusive, and sent to Insights as Graph's time_range. */
export function metaAdsTimeRange(fromInput: unknown, toInput: unknown): { since: string; until: string } | null {
  const since = clean(fromInput);
  const until = clean(toInput);
  if (!since && !until) return null;
  const validDate = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };
  if (!validDate(since) || !validDate(until)) throw new Error('يجب تحديد تاريخ صحيح في حقلي «من» و«إلى» لقراءة الفترة المخصصة.');
  if (since > until) throw new Error('تاريخ «من» يجب أن يكون قبل تاريخ «إلى» أو مساويًا له.');
  return { since, until };
}

function adsError(error: unknown) {
  const original = clean((error as Error)?.message || error);
  // Neither the Graph URL nor an access token may be sent to the browser/log.
  const safe = original.replace(/(?:access_token|token)=[^&\s]+/gi, '[REDACTED]');
  return safe.slice(0, 420) || 'تعذر قراءة بيانات الإعلانات من Meta';
}

async function graphGet(path: string, token: string, parameters: Record<string, string> = {}): Promise<GraphRow> {
  const url = new URL(`https://graph.facebook.com/${graphVersion()}/${path.replace(/^\/+/, '')}`);
  for (const [key, value] of Object.entries(parameters)) if (value) url.searchParams.set(key, value);
  const secret = clean(process.env.META_APP_SECRET);
  if (secret) url.searchParams.set('appsecret_proof', crypto.createHmac('sha256', secret).update(token).digest('hex'));
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(graphTimeout) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.error) {
    const graphError = data?.error || {};
    const code = Number(graphError.code || response.status);
    if ([10, 200, 190, 104].includes(code)) throw new Error('Meta رفضت قراءة الإعلانات. تأكد من ads_read، صلاحية الحساب الإعلاني وصلاحية التوكن ثم أعد ربط Meta.');
    throw new Error(`${clean(graphError.error_user_msg || graphError.message) || 'تعذر الاتصال بـ Meta'} (${code})`);
  }
  return data;
}

// Use cursors, not paging.next URLs: no endpoint can make the server fetch an
// arbitrary URL or serialize a provider URL containing a credential.
async function graphCollection(path: string, token: string, params: Record<string, string>, maxPages = 3): Promise<{ data: GraphRow[]; more: boolean }> {
  const collected: GraphRow[] = [];
  let after = '';
  let more = false;
  for (let page = 0; page < maxPages; page++) {
    const result = await graphGet(path, token, { ...params, ...(after ? { after } : {}) });
    collected.push(...rows(result.data));
    const cursor = clean(result?.paging?.cursors?.after);
    more = Boolean(result?.paging?.next && cursor && cursor !== after);
    if (!more) break;
    after = cursor;
  }
  return { data: collected, more };
}

const LEAD_ACTIONS = ['lead', 'onsite_conversion.lead_grouped', 'onsite_conversion.lead', 'leadgen.other', 'offsite_conversion.fb_pixel_lead'];
function actionMetric(actions: unknown, type: string) {
  const entry = rows(actions).find(row => clean(row.action_type) === type);
  return entry ? numberOrNull(entry.value) : null;
}
export function metaLeadCount(actions: unknown): number | null {
  // `lead` is already an aggregated Meta action and must NOT be summed with
  // `onsite_conversion.lead_grouped`, which would double-count instant forms.
  for (const action of LEAD_ACTIONS) {
    const value = actionMetric(actions, action);
    if (value !== null) return value;
  }
  return null;
}
function metaInteractions(actions: unknown) {
  return actionMetric(actions, 'post_engagement') ?? actionMetric(actions, 'page_engagement');
}
function insightView(raw?: GraphRow) {
  if (!raw) return { spend: 0, reach: null, impressions: null, clicks: null, ctr: null, leads: null, costPerLead: null, interactions: null };
  const spend = numberOrNull(raw.spend) ?? 0;
  const leads = metaLeadCount(raw.actions);
  return {
    spend,
    reach: numberOrNull(raw.reach),
    impressions: numberOrNull(raw.impressions),
    clicks: numberOrNull(raw.clicks),
    ctr: numberOrNull(raw.ctr),
    leads,
    costPerLead: leads && leads > 0 ? spend / leads : null,
    interactions: metaInteractions(raw.actions),
  };
}
function minorUnits(currency: string): number {
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits; }
  catch { return 2; }
}
function budgetAmount(input: unknown, currency: string): number | null {
  const value = numberOrNull(input);
  return value === null ? null : value / 10 ** minorUnits(currency);
}
function safeAccountId(input: unknown) {
  const text = clean(input);
  return /^(?:act_)?[0-9]{4,30}$/.test(text) ? `act_${text.replace(/^act_/, '')}` : '';
}

async function adsCredential(sql: Sql) {
  // A dedicated ads_read system-user token avoids being tied to a short-lived
  // personal login. A stored FB *user* token is also supported, not Page token.
  const supplied = clean(process.env.META_ADS_ACCESS_TOKEN);
  if (supplied) return { token: supplied, source: 'env' as const, granted: true };
  const [connection] = await sql<GraphRow[]>`select scopes,user_access_token_encrypted,token_expires_at
    from marketing.platform_connections where platform='facebook' and connected=true limit 1`;
  if (!connection?.user_access_token_encrypted) return { token: '', source: 'connection' as const, granted: false };
  const grantedScopes = rows(connection.scopes).map(clean);
  const granted = grantedScopes.includes('ads_read') || grantedScopes.includes('ads_management');
  if (connection.token_expires_at && new Date(connection.token_expires_at).getTime() < Date.now()) {
    return { token: '', source: 'connection' as const, granted: false, expired: true };
  }
  return { token: granted ? decryptPlatformToken(connection.user_access_token_encrypted) : '', source: 'connection' as const, granted };
}

type MetaAdAccount = { id: string; name: string; currency: string; status: number | null };
async function availableAccounts(token: string): Promise<{ accounts: MetaAdAccount[]; truncated: boolean }> {
  const configured = [...new Set(clean(process.env.META_AD_ACCOUNT_IDS).split(/[\s,;]+/).map(safeAccountId).filter(Boolean))];
  if (configured.length) {
    const ids = configured.slice(0, maxAccountsPerRequest);
    const results = await Promise.allSettled(ids.map(id => graphGet(id, token, { fields: 'id,name,currency,account_status' })));
    const accounts = results.flatMap((result, index) => result.status === 'fulfilled' ? [{
      id: ids[index], name: clean(result.value.name) || ids[index], currency: clean(result.value.currency) || 'SAR', status: numberOrNull(result.value.account_status),
    }] : []);
    if (!accounts.length) throw new Error('لم يتمكن Meta Ads من قراءة الحسابات المحددة في META_AD_ACCOUNT_IDS. تحقق من الصلاحيات أو التوكن.');
    return { accounts, truncated: configured.length > ids.length };
  }
  const response = await graphCollection('me/adaccounts', token, { fields: 'id,name,currency,account_status', limit: '50' }, 2);
  const accounts = response.data.slice(0, maxAccountsPerRequest).map((raw) => ({
    id: safeAccountId(raw.id), name: clean(raw.name) || clean(raw.id), currency: clean(raw.currency) || 'SAR', status: numberOrNull(raw.account_status),
  })).filter(item => Boolean(item.id));
  return { accounts, truncated: response.more || response.data.length > accounts.length };
}

async function accountReport(account: MetaAdAccount, token: string, preset: MetaAdsPreset, dateRange: { since: string; until: string } | null) {
  const path = account.id;
  const campaignInsightFields = 'campaign_id,campaign_name,reach,impressions,clicks,ctr,spend,actions';
  const adInsightFields = 'campaign_id,ad_id,ad_name,reach,impressions,clicks,ctr,spend,actions';
  const periodParams = dateRange ? { time_range: JSON.stringify(dateRange) } : { date_preset: preset };
  // Independent errors are retained per account: one revoked account should
  // not remove the campaigns/ads from another account.
  const [campaignList, adsList, campaignInsights, adInsights] = await Promise.all([
    graphCollection(`${path}/campaigns`, token, { fields: 'id,name,objective,status,effective_status,daily_budget,lifetime_budget,start_time,stop_time,created_time', limit: '100' }, 3),
    graphCollection(`${path}/ads`, token, { fields: 'id,name,campaign_id,status,effective_status,adset{id,name},creative{id,thumbnail_url,effective_object_story_id}', limit: '100' }, 3),
    graphCollection(`${path}/insights`, token, { level: 'campaign', fields: campaignInsightFields, ...periodParams, limit: '100' }, 3),
    graphCollection(`${path}/insights`, token, { level: 'ad', fields: adInsightFields, ...periodParams, limit: '100' }, 4),
  ]);
  const campaignById = new Map(campaignInsights.data.map(row => [clean(row.campaign_id), row]));
  const adById = new Map(adInsights.data.map(row => [clean(row.ad_id), row]));
  const ads = adsList.data.map(ad => ({
    id: clean(ad.id), campaignId: clean(ad.campaign_id), name: clean(ad.name) || 'إعلان بدون اسم',
    status: clean(ad.effective_status || ad.status), adsetName: clean(ad.adset?.name),
    thumbnailUrl: clean(ad.creative?.thumbnail_url), storyId: clean(ad.creative?.effective_object_story_id),
    metrics: insightView(adById.get(clean(ad.id))),
  })).filter(ad => Boolean(ad.id));
  const campaigns = campaignList.data.map(campaign => ({
    id: clean(campaign.id), accountId: account.id, name: clean(campaign.name) || 'حملة بدون اسم', managerName: '',
    status: clean(campaign.effective_status || campaign.status), objective: clean(campaign.objective),
    createdAt: clean(campaign.created_time), startTime: clean(campaign.start_time || campaign.created_time), stopTime: clean(campaign.stop_time),
    dailyBudget: budgetAmount(campaign.daily_budget, account.currency), lifetimeBudget: budgetAmount(campaign.lifetime_budget, account.currency),
    metrics: insightView(campaignById.get(clean(campaign.id))),
    ads: ads.filter(ad => ad.campaignId === clean(campaign.id)),
  })).filter(campaign => Boolean(campaign.id));
  return {
    account, campaigns,
    incomplete: campaignList.more || adsList.more || campaignInsights.more || adInsights.more,
    adsUnlinked: ads.filter(ad => !campaigns.some(campaign => campaign.id === ad.campaignId)).length,
  };
}

export async function metaAdsData(sql: Sql, presetInput: unknown, accountIdInput?: unknown, dateFromInput?: unknown, dateToInput?: unknown) {
  const preset = metaAdsPreset(presetInput);
  const dateRange = metaAdsTimeRange(dateFromInput, dateToInput);
  const credentials = await adsCredential(sql);
  const empty = { ok: true, preset: dateRange ? 'custom' : preset, dateRange, accounts: [], reports: [], errors: [], syncedAt: new Date().toISOString() };
  if (!credentials.token) {
    return { ...empty, status: 'needs_permission',
      note: credentials.expired ? 'انتهت صلاحية توكن Meta. أعد ربط الحساب أو استخدم META_ADS_ACCESS_TOKEN بصلاحية ads_read.'
        : 'ربط المنشورات الحالي لا يشمل صلاحية ads_read لقراءة الحملات والإعلانات. فعّلها في Meta Login for Business وأعد ربط Meta، أو جهز META_ADS_ACCESS_TOKEN بصلاحية ads_read.' };
  }
  try {
    const found = await availableAccounts(credentials.token);
    if (!found.accounts.length) return { ...empty, status: 'needs_account', note: 'لا توجد حسابات إعلانية متاحة لهذا التوكن. امنحه حق الوصول إلى الحساب الإعلاني في Meta Business Settings.' };
    const selected = safeAccountId(accountIdInput);
    const accounts = found.accounts;
    if (selected && !accounts.some(account => account.id === selected)) return { ...empty, status: 'needs_account', accounts, note: 'الحساب الإعلاني المطلوب غير متاح لهذا الربط.' };
    const targets = selected ? accounts.filter(account => account.id === selected) : accounts;
    const results = await Promise.allSettled(targets.map(account => accountReport(account, credentials.token, preset, dateRange)));
    const reports = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
    // Names are local annotations, never written to Meta or to CRM.
    // A single bulk query avoids a database round trip per campaign.
    if (reports.length) {
      const accountIds = reports.map(report => report.account.id);
      const managers = await sql<{ account_id: string; campaign_id: string; manager_name: string }[]>`
        select account_id, campaign_id, manager_name from marketing.meta_ads_campaign_managers
        where account_id in ${sql(accountIds)}
      `;
      const byCampaign = new Map(managers.map(row => [`${row.account_id}:${row.campaign_id}`, row.manager_name]));
      for (const report of reports) for (const campaign of report.campaigns) {
        campaign.managerName = byCampaign.get(`${report.account.id}:${campaign.id}`) || '';
      }
    }
    const errors = results.flatMap((result, index) => result.status === 'rejected' ? [{ accountId: targets[index].id, message: adsError(result.reason) }] : []);
    return { ...empty, status: reports.length ? 'ready' : 'failed', accounts, reports, errors,
      truncatedAccounts: found.truncated,
      note: errors.length && !reports.length ? 'تعذرت قراءة الحملات من Meta. راجع صلاحية ads_read وأذونات الحساب الإعلاني.' : '' };
  } catch (error) {
    return { ...empty, status: 'failed', note: adsError(error) };
  }
}

/** Persist only a local campaign manager label; Ads Manager remains read-only. */
export async function saveMetaAdsCampaignManager(sql: Sql, input: {
  accountId: unknown; campaignId: unknown; managerName: unknown; updatedBy: string;
}) {
  const accountId = safeAccountId(input.accountId);
  const campaignId = clean(input.campaignId);
  const managerName = clean(input.managerName).replace(/\s+/g, ' ');
  if (!accountId || !CAMPAIGN_ID_RE.test(campaignId)) throw new Error('رقم الحساب أو الحملة الإعلانية غير صحيح.');
  if (managerName.length > MAX_MANAGER_LENGTH) throw new Error('اسم مدير الحملة يجب ألا يتجاوز 120 حرفًا.');
  const credential = await adsCredential(sql);
  if (!credential.token) throw new Error('توكن Meta Ads غير متاح للتحقق من ملكية الحملة.');
  const available = await availableAccounts(credential.token);
  if (!available.accounts.some(account => account.id === accountId)) throw new Error('الحساب الإعلاني غير متاح لصلاحيات الربط الحالي.');
  const campaign = await graphGet(campaignId, credential.token, { fields: 'id,account_id' });
  if (clean(campaign.id) !== campaignId || safeAccountId(campaign.account_id) !== accountId) {
    throw new Error('الحملة ليست تابعة للحساب الإعلاني المحدد.');
  }
  await sql`
    insert into marketing.meta_ads_campaign_managers(account_id, campaign_id, manager_name, updated_by, updated_at)
    values (${accountId}, ${campaignId}, ${managerName}, ${input.updatedBy}::uuid, now())
    on conflict(account_id, campaign_id) do update
       set manager_name=excluded.manager_name, updated_by=excluded.updated_by, updated_at=now()
  `;
  return { ok: true, accountId, campaignId, managerName };
}

export const metaAdsTestHelpers = { metaAdsPreset, metaAdsTimeRange, metaLeadCount, budgetAmount, insightView, safeAccountId };



async function readMetaCampaignAdGroups(token: string, campaignId: string) {
  const result = await graphCollection(`${campaignId}/adsets`, token, {
    fields: 'id,name,status,effective_status', limit: '100',
  }, 8);
  const seen = new Set<string>();
  const groups = result.data.map(row => ({
    groupId: clean(row.id), groupName: clean(row.name) || 'مجموعة إعلانية بدون اسم',
    status: clean(row.effective_status || row.status),
  })).filter(group => {
    if (!group.groupId || seen.has(group.groupId)) return false;
    seen.add(group.groupId); return true;
  });
  const warnings: string[] = result.more
    ? ['بعض مجموعات Meta الإعلانية لم تُحمّل بسبب حد الصفحات؛ القائمة غير مكتملة.']
    : [];
  return { groups, incomplete: result.more, warnings };
}

/** Lightweight ad-set list for campaign linking in Publishing Preparation. */
export async function metaStandaloneCampaignAdGroups(sql: Sql, accountIdInput: string, campaignIdInput: string) {
  const accountId = safeAccountId(accountIdInput);
  const campaignId = clean(campaignIdInput);
  if (!accountId || !CAMPAIGN_ID_RE.test(campaignId)) throw new Error('معرف حساب Meta أو الحملة غير صالح');
  const credential = await adsCredential(sql);
  if (!credential.token) throw new Error('Meta Ads غير متصل بصلاحية ads_read');
  const accounts = await availableAccounts(credential.token);
  if (!accounts.accounts.some(entry => entry.id === accountId)) throw new Error('حساب Meta الإعلاني غير مصرح به للتوكن الحالي');
  const parent = await graphGet(campaignId, credential.token, { fields: 'id,account_id' });
  if (clean(parent.id) !== campaignId || safeAccountId(parent.account_id) !== accountId)
    throw new Error('الحملة لا تتبع حساب Meta المحدد');
  return readMetaCampaignAdGroups(credential.token, campaignId);
}

/** On-demand, read-only ad media for Marketing's STANDALONE Campaign Reports.
 * Does not change the existing paid-ads screens or consolidated report. */
export async function metaStandaloneCampaignAds(sql: Sql, accountIdInput: string, campaignIdInput: string, from: string, to: string) {
  const { adMediaUrl, adMetric, adMoneySar } = await import('../shared/campaign-ad-details.js');
  const accountId = safeAccountId(accountIdInput);
  const campaignId = clean(campaignIdInput);
  if (!accountId || !CAMPAIGN_ID_RE.test(campaignId)) throw new Error('معرف حساب Meta أو الحملة غير صالح');
  const credential = await adsCredential(sql);
  if (!credential.token) throw new Error('Meta Ads غير متصل بصلاحية ads_read');
  const accounts = await availableAccounts(credential.token);
  const account = accounts.accounts.find(entry => entry.id === accountId);
  if (!account) throw new Error('حساب Meta الإعلاني غير مصرح به للتوكن الحالي');
  const parent = await graphGet(campaignId, credential.token, { fields: 'id,account_id' });
  if (clean(parent.id) !== campaignId || safeAccountId(parent.account_id) !== accountId)
    throw new Error('الحملة لا تتبع حساب Meta المحدد');
  const warnings: string[] = [];
  let adGroups: Array<{groupId:string;groupName:string;status:string;adCount?:number}> = [];
  let groupsIncomplete = false;
  try { const groupRead = await readMetaCampaignAdGroups(credential.token, campaignId); adGroups = groupRead.groups; groupsIncomplete = groupRead.incomplete; }
  catch { warnings.push('تعذر قراءة قائمة المجموعات الإعلانية من Meta؛ ستظهر المجموعات التي أمكن التعرف عليها من الإعلانات.'); }
  let adsList: {data:GraphRow[];more:boolean};
  try {
    adsList = await graphCollection(`${campaignId}/ads`, credential.token, {
      fields: 'id,name,status,effective_status,adset{id,name},creative{id,thumbnail_url,object_type,object_story_spec,asset_feed_spec}', limit: '100',
    }, 8);
  } catch {
    // Restricted asset fields must not hide an otherwise readable campaign.
    adsList = await graphCollection(`${campaignId}/ads`, credential.token, {
      fields: 'id,name,status,effective_status,adset{id,name},creative{id,thumbnail_url}', limit: '100',
    }, 8);
    warnings.push('بعض بيانات الصور والفيديوهات غير متاحة بصلاحية Meta الحالية؛ عرضنا المعاينات التي أعادتها المنصة.');
  }
  let insightList: {data:GraphRow[];more:boolean} = {data:[],more:false};
  try {
    insightList = await graphCollection(`${campaignId}/insights`, credential.token, {
      level:'ad', fields:'ad_id,ad_name,impressions,clicks,spend,actions,video_play_actions',
      time_range:JSON.stringify({since:from,until:to}),limit:'100',
    }, 8);
  } catch {
    // Some ad accounts reject video_play_actions. Keep basic ad metrics.
    try {
      insightList = await graphCollection(`${campaignId}/insights`, credential.token, {
        level:'ad', fields:'ad_id,ad_name,impressions,clicks,spend,actions',
        time_range:JSON.stringify({since:from,until:to}),limit:'100',
      }, 8);
    } catch { warnings.push('تعذر جلب إحصائيات الإعلانات الفردية من Meta لهذه الفترة.'); }
  }
  const byId = new Map(insightList.data.map(row => [clean(row.ad_id),row]));
  const seen = new Set<string>();
  const ads = adsList.data.filter(ad => {
    const id=clean(ad.id);
    if (!id || seen.has(id)) return false;
    seen.add(id); return true;
  }).map(ad => {
    const creative = ad.creative || {};
    const spec = creative.object_story_spec || {};
    const link = spec.link_data || {};
    const video = spec.video_data || {};
    const feed = creative.asset_feed_spec || {};
    const children = rows(link.child_attachments);
    const feedImages = rows(feed.images);
    const feedVideos = rows(feed.videos);
    const urls = [...children.map(item=>adMediaUrl(item.picture||item.image_url)),
      adMediaUrl(link.picture),adMediaUrl(spec.photo_data?.url),
      adMediaUrl(video.image_url),adMediaUrl(creative.thumbnail_url)].filter(Boolean);
    const mediaUrls = [...new Set(urls)].slice(0,15);
    const carousel = children.length>1 || feedImages.length>1 || feedVideos.length>1;
    const videoType = Boolean(video.video_id || creative.video_id || feedVideos.length || clean(creative.object_type).toUpperCase()==='VIDEO');
    const kind = carousel ? 'carousel' as const : videoType ? 'video' as const : mediaUrls.length ? 'image' as const : 'unknown' as const;
    const insight = byId.get(clean(ad.id));
    const data = insight ? insightView(insight) : null;
    const views = insight ? rows(insight.video_play_actions).map(r=>adMetric(r.value)).find(x=>x!==null) ?? null : null;
    return {
      adId:clean(ad.id),name:clean(ad.name)||'إعلان بدون اسم',groupId:clean(ad.adset?.id),
      groupName:clean(ad.adset?.name), status:clean(ad.effective_status||ad.status),
      creativeId:clean(creative.id),kind,thumbnailUrl:adMediaUrl(creative.thumbnail_url),mediaUrls,
      videoUrl:'',spend:adMoneySar(insight?.spend,account.currency),
      impressions:insight?adMetric(data?.impressions):null,clicks:insight?adMetric(data?.clicks):null,
      leads:insight?adMetric(data?.leads):null,interactions:insight?adMetric(data?.interactions):null,
      videoViews:views,
    };
  });
  if (adsList.more || insightList.more) warnings.push('المنصة لديها صفحات إضافية من الإعلانات أو النتائج؛ الأرقام الجزئية ليست إجمالي الحملة.');
  if (!ads.length) warnings.push('الحملة لا تحتوي إعلانات متاحة لقراءة هذا الحساب.');
  if (ads.some(ad=>ad.kind==='carousel' && ad.mediaUrls.length<2)) warnings.push('بعض الكاروسيل يعرض صورة معاينة فقط؛ Meta لم يرجع روابط جميع الأصول.');
  const groupCounts = new Map<string,number>();
  for (const ad of ads) if (ad.groupId) groupCounts.set(ad.groupId,(groupCounts.get(ad.groupId)||0)+1);
  const knownGroups = new Set(adGroups.map(group=>group.groupId));
  for (const ad of ads) if (ad.groupId && !knownGroups.has(ad.groupId)) {
    adGroups.push({groupId:ad.groupId,groupName:ad.groupName||'مجموعة إعلانية',status:'',adCount:groupCounts.get(ad.groupId)||0});
    knownGroups.add(ad.groupId);
  }
  adGroups = adGroups.map(group=>({...group,adCount:groupCounts.get(group.groupId)||0}));
  return {ads,adGroups,sourceCurrency:account.currency,warnings,incomplete:adsList.more||insightList.more||groupsIncomplete};
}
