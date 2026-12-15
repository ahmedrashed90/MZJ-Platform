import { adSyncTimeout } from './_ad-sync-deadline.js';
/** Snapchat Ads -> Windsor.ai read-only campaign totals.
 * Windsor supplies DAILY rows. This adapter returns exactly one row per
 * account/campaign for the selected inclusive range, never one row per date.
 * It never uses paid metrics as account followers or organic post metrics.
 */
import { createHash } from 'node:crypto';
import { validateCampaignReportRange } from '../shared/campaign-report.js';

type Json = Record<string, any>;
const text = (value: unknown) => String(value ?? '').trim();
const rowObject = (value: unknown): Json => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
const metric = (value: unknown): number | null => {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
};
const FIELDS = ['date', 'campaign', 'clicks', 'spend', 'native_leads', 'account_name'] as const;
const VERIFIED_DETAILS = ['campaign_id', 'account_id', 'currency', 'source'] as const;
const OPTIONAL_FIELDS = new Set(['engagements', 'impressions', 'swipes', 'video_views']);
type Accumulator = { id: string; name: string; accountId: string; accountName: string;
  currency: string; spend: number; leads: number; clicks: number; interactions: number;
  missingSpend: boolean; missingLeads: boolean; missingClicks: boolean; missingInteractions: boolean; count: number };
export type WindsorPayload = { status: 'ready' | 'unavailable'; note: string;
  reports: Array<{account: { id: string; name: string; currency: string }; campaigns: Array<{ id: string; name: string; metrics: Json }>;
    incomplete: boolean; warnings: string[] }>;
  errors: Array<{accountId: string; message: string}> };

/** Exported pure normalizer: no network or credentials; handles duplicate-free per-day rows. */
export function aggregateWindsorSnapchat(input: unknown, from: string, to: string, defaultCurrency = '') {
  validateCampaignReportRange(from, to);
  if (!Array.isArray(input)) throw new Error('Windsor.ai لم يرجع قائمة بيانات الحملات');
  const campaigns = new Map<string, Accumulator>();
  const duplicates = new Set<string>();
  const warned = new Set<string>();
  let omitted = 0;
  for (const item of input) {
    const r = rowObject(item);
    const source = text(r.source || r.datasource).toLowerCase();
    if (source && !source.includes('snapchat')) continue; // /all can return other connected platforms.
    const date = text(r.date).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < from || date > to) continue;
    const name = text(r.campaign), accountName = text(r.account_name);
    if (!name || !accountName) { omitted++; continue; }
    const accountId = text(r.account_id) || accountName;
    const campaignId = text(r.campaign_id) || name;
    const currency = text(r.currency || defaultCurrency).toUpperCase();
    const campaignKey = JSON.stringify([accountId, campaignId, currency]);
    const values = [metric(r.spend), metric(r.native_leads), metric(r.clicks), metric(r.engagements)] as const;
    // Drop literal duplicate daily records; different rows on a day are left visible and flagged.
    const fingerprint = JSON.stringify([campaignKey, date, ...values]);
    if (duplicates.has(fingerprint)) { warned.add('تم تجاهل صفوف يومية متكررة متطابقة لتجنب مضاعفة النتائج.'); continue; }
    duplicates.add(fingerprint);
    let total = campaigns.get(campaignKey);
    if (!total) {
      total = { id: campaignId, name, accountId, accountName, currency,
        spend: 0, leads: 0, clicks: 0, interactions: 0,
        missingSpend: false, missingLeads: false, missingClicks: false, missingInteractions: false, count: 0 };
      campaigns.set(campaignKey, total);
    }
    total.count++;
    total.spend += values[0] || 0; total.missingSpend ||= values[0] === null;
    total.leads += values[1] || 0; total.missingLeads ||= values[1] === null;
    total.clicks += values[2] || 0; total.missingClicks ||= values[2] === null;
    total.interactions += values[3] || 0; total.missingInteractions ||= values[3] === null;
  }
  if (omitted) warned.add(`تم استبعاد ${omitted} سجلًا لعدم وجود اسم الحساب أو الحملة.`);
  if ([...campaigns.values()].some(x => !x.currency)) warned.add('عملة حساب Snapchat غير محددة في بيانات Windsor.ai. تحقق منها واضبط WINDSOR_SNAPCHAT_CURRENCY على السيرفر لعرض إجمالي الإنفاق حسب العملة.');
  if ([...campaigns.values()].some(x => x.id === x.name)) warned.add('Windsor.ai لم يرجع معرّف حملة مستقلًا؛ يتم التجميع باسم الحملة داخل الحساب. أضف campaign_id ضمن WINDSOR_SNAPCHAT_EXTRA_FIELDS عند دعمه لفصل الأسماء المتطابقة.');
  if (campaigns.size && [...campaigns.values()].every(x => x.missingInteractions)) warned.add('حقل engagements غير موجود في الاستجابة؛ النقرات متاحة بمقياس مستقل، ولا تُعتبر تفاعلات.');
  const reports = new Map<string, { account: { id: string; name: string; currency: string }; campaigns: Array<{ id: string; name: string; metrics: Json }>; incomplete: boolean; warnings: string[] }>();
  for (const campaign of campaigns.values()) {
    const key = JSON.stringify([campaign.accountId, campaign.currency]);
    if (!reports.has(key)) reports.set(key, { account: { id: campaign.accountId, name: campaign.accountName, currency: campaign.currency }, campaigns: [], incomplete: false, warnings: [] });
    reports.get(key)!.campaigns.push({ id: campaign.id, name: campaign.name, metrics: {
      spend: campaign.missingSpend ? null : Number(campaign.spend.toFixed(6)),
      leads: campaign.missingLeads ? null : campaign.leads,
      clicks: campaign.missingClicks ? null : campaign.clicks,
      interactions: campaign.missingInteractions ? null : campaign.interactions,
    } });
    if (campaign.missingSpend || campaign.missingLeads) reports.get(key)!.incomplete = true;
  }
  return { reports: [...reports.values()], warnings: [...warned] };
}

const resultCache = new Map<string, { time: number; payload: WindsorPayload }>();
// Windsor's server-side query cache is independent of MZJ's five-minute cache.
// Sub-hourly intervals require an eligible Windsor.ai plan. Never silently
// pretend that an MZJ refresh necessarily bypasses the upstream cache.
function providerRefreshInterval() {
  const interval = text(process.env.WINDSOR_SNAPCHAT_REFRESH_INTERVAL).toLowerCase();
  return /^(?:[1-9]\d*h|(?:15|30|45)min)$/.test(interval) ? interval : '';
}
export async function windsorRows(key: string, from: string, to: string, fields: string[], connector: 'snapchat' | 'all', fresh = false): Promise<unknown> {
  const url = new URL(`https://connectors.windsor.ai/${connector}`);
  // Riyadh is ahead of UTC: between 00:00 and 03:00 Riyadh time, «today» is still tomorrow for Windsor,
  // which rejects a start date in its future with HTTP 400. The start never moves past Windsor's own current day.
  const windsorToday = new Date().toISOString().slice(0, 10);
  if (from > windsorToday) from = windsorToday;
  if (to < from) to = from;
  url.searchParams.set('date_from', from);
  url.searchParams.set('date_to', to);
  url.searchParams.set('fields', fields.join(','));
  url.searchParams.set('api_key', key);
  url.searchParams.set('_max_rows', '50000');
  const interval = providerRefreshInterval();
  // Documented public API parameters; never append random cache-busting keys
  // that could evade provider rate limits or return unverified data.
  // Request provider-side hourly refresh only for an explicit user refresh.
  // Normal page loads keep the existing proven API request without optional
  // parameters, even when WINDSOR_SNAPCHAT_REFRESH_INTERVAL is configured.
  if (fresh) {
    url.searchParams.set('refresh_since', '3d');
    if (interval) url.searchParams.set('refresh_interval', interval);
  }
  let response: Response;
  try { response = await fetch(url, { headers: { Accept: 'application/json' }, cache: fresh ? 'no-store' : 'default', redirect: 'manual', signal: AbortSignal.timeout(adSyncTimeout(22_000)) }); }
  catch { throw new Error('تعذر الوصول لخدمة Windsor.ai أو انتهت المهلة'); }
  // Never include the upstream URL, query, headers or full error body: API key is in the URL.
  if (!response.ok) throw new Error(`Windsor.ai HTTP ${response.status} - تحقق من صلاحية مفتاح API والاشتراك`);
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > 16_000_000) throw new Error('نتيجة Windsor.ai كبيرة جدًا؛ اختر فترة أقصر');
  let data: Json;
  try { data = rowObject(await response.json()); }
  catch { throw new Error('Windsor.ai أعاد استجابة غير صالحة'); }
  if (!Array.isArray(data.data)) throw new Error('Windsor.ai لم يرجع حقل data كقائمة حملات');
  if (data.data.length > 35_000) throw new Error('عدد السجلات كبير؛ اختر فترة أقصر لتجنب النتائج الناقصة');
  return data.data;
}
export async function windsorSnapchatAdsData(from: string, to: string, fresh = false): Promise<WindsorPayload> {
  validateCampaignReportRange(from, to);
  const key = text(process.env.WINDSOR_SNAPCHAT_API_KEY);
  if (!key) return { status: 'unavailable', note: 'اضبط WINDSOR_SNAPCHAT_API_KEY داخل متغيرات Vercel لربط Snapchat Ads عبر Windsor.ai.', reports: [], errors: [] };
  const cacheKey = createHash('sha256').update(`${key}|${from}|${to}|${text(process.env.WINDSOR_SNAPCHAT_CURRENCY)}|${text(process.env.WINDSOR_SNAPCHAT_EXTRA_FIELDS)}|${providerRefreshInterval()}`).digest('hex');
  const old = resultCache.get(cacheKey);
  if (!fresh && old && old.time > Date.now()) return old.payload;
  const extra = text(process.env.WINDSOR_SNAPCHAT_EXTRA_FIELDS).split(',').map(x => x.trim()).filter(x => OPTIONAL_FIELDS.has(x));
  const detailedFields = [...new Set([...FIELDS, ...VERIFIED_DETAILS, ...extra])];
  let rows: unknown = [];
  let fallback: 'none' | 'legacy' | 'all' | 'basic' = 'none';
  let failedRefreshCode = '';
  // Optional hourly refresh parameters are not supported by every Windsor
  // account. Never let their rejection disconnect a formerly working report.
  // Retry the proven non-refresh request before trying the established /all
  // field fallbacks. No guessed cache-busting parameters or credential leaks.
  const attempts: Array<{ connector: 'snapchat' | 'all'; fields: string[];
    providerRefresh: boolean; fallback: 'none' | 'legacy' | 'all' | 'basic' }> = [
    { connector: 'snapchat', fields: detailedFields, providerRefresh: fresh, fallback: 'none' },
    ...(fresh ? [{ connector: 'snapchat' as const, fields: detailedFields, providerRefresh: false, fallback: 'legacy' as const }] : []),
    { connector: 'all', fields: detailedFields, providerRefresh: false, fallback: 'all' },
    { connector: 'all', fields: [...FIELDS], providerRefresh: false, fallback: 'basic' },
  ];
  let succeeded = false;
  let lastError: unknown = null;
  for (let attemptIndex = 0; attemptIndex < attempts.length; attemptIndex++) {
    const attempt = attempts[attemptIndex];
    try {
      rows = await windsorRows(key, from, to, attempt.fields, attempt.connector, attempt.providerRefresh);
      fallback = attempt.fallback;
      succeeded = true;
      break;
    } catch (error) {
      lastError = error;
      if (attemptIndex === 0 && fresh) {
        const message = error instanceof Error ? error.message : '';
        failedRefreshCode = /Windsor\.ai HTTP (\d{3})/.exec(message)?.[1] || '';
      }
    }
  }
  if (!succeeded) throw lastError || new Error('تعذر قراءة بيانات Windsor.ai');
  const aggregated = aggregateWindsorSnapchat(rows, from, to, text(process.env.WINDSOR_SNAPCHAT_CURRENCY));
  const warnings = [...aggregated.warnings];
  if (fallback === 'basic') warnings.push('الحقول الموسعة غير متاحة لهذا الحساب؛ تم استخدام طلب Postman المجرب. راجع العملات ومعرفات الحملات.');
  if (fallback === 'all') warnings.push('تم جلب البيانات عبر /all بدل مسار Snapchat المباشر.');
  if (Array.isArray(rows) && rows.length >= 50000) warnings.push('نتيجة Windsor وصلت للحد الأعلى من الصفوف؛ قد تكون الفترة غير مكتملة. اختر فترة أقصر.');
  const failedRefresh = fresh && fallback !== 'none';
  const fallbackNotice = failedRefresh
    ? `تعذر تطبيق تحديث Windsor.ai السريع${failedRefreshCode ? ` (HTTP ${failedRefreshCode})` : ''}؛ تم عرض آخر بيانات متاحة عبر الطلب العادي. قد تكون الأرقام مخزنة لدى Windsor ولم تتحدث بعد. راجع خطة الاشتراك أو عطّل WINDSOR_SNAPCHAT_REFRESH_INTERVAL عند استمرار المشكلة.`
    : '';
  const payload: WindsorPayload = { status: 'ready',
    note: fallbackNotice, reports: aggregated.reports.map(report => ({ ...report, warnings })), errors: [] };
  resultCache.set(cacheKey, { time: Date.now() + 5 * 60_000, payload });
  if (resultCache.size > 16) resultCache.delete(resultCache.keys().next().value!);
  if (!fresh || fallbackNotice) return payload;
  return { ...payload, note: 'تم طلب قراءة جديدة من Windsor.ai؛ لكن البيانات الحديثة قد تظل مخزنة لدى Windsor حسب فترة التحديث واشتراك الحساب. وقت التقرير لا يثبت وقت تحديث Snapchat الفعلي.' };
}

/** Selected Snapchat campaign's ACTUAL ads, fetched only on expanding a campaign
 * in standalone Marketing Campaign Reports. Metrics and creative URL queries are
 * separate because Windsor creative_media_url disables aggregation. */
export async function snapchatStandaloneCampaignAds(accountId: string, campaignId: string, from: string, to: string) {
  const {adMetric,adMediaUrl,adMoneySar}=await import('../shared/campaign-ad-details.js');
  validateCampaignReportRange(from,to);
  const key=text(process.env.WINDSOR_SNAPCHAT_API_KEY);
  if(!key)throw new Error('Windsor.ai غير مرتبط: مفتاح Snapchat غير متاح');
  const warnings:string[]=[];
  const base=['date','source','campaign','campaign_id','account_id','account_name',
    'ad_id','ad_name','ad_squad_id','ad_squad_name','currency','spend','native_leads','clicks'];
  let records:Json[]=[];
  let usedFields:string[]=[];
  const fieldSets=[ [...base,'engagements','impressions','video_views'],[...base,'impressions'],base ];
  let error:unknown;
  for(const fields of fieldSets){
    try{
      records=(await windsorRows(key,from,to,fields,'snapchat')) as Json[];
      usedFields=fields;break;
    }catch(e){error=e;}
  }
  if(!usedFields.length)throw error||new Error('تعذر قراءة إعلانات Snapchat من Windsor.ai');
  if(usedFields.length!==fieldSets[0].length)warnings.push('بعض مؤشرات إعلانات Snapchat غير متاحة في اتصال Windsor الحالي.');
  type Acc={id:string;name:string;groupId:string;groupName:string;spend:number;clicks:number;leads:number;interactions:number;
    impressions:number;videoViews:number;currency:string;missing:Set<string>;dates:Set<string>};
  const adsById=new Map<string,Acc>();
  const duplicates=new Set<string>();
  let skipped=0;
  for(const raw of records){
    const r=rowObject(raw),source=text(r.source||r.datasource).toLowerCase();
    if(source && !source.includes('snap'))continue;
    const rowAccount=text(r.account_id)||text(r.account_name);
    const rowCampaign=text(r.campaign_id)||text(r.campaign);
    if(rowAccount!==accountId || rowCampaign!==campaignId)continue;
    const id=text(r.ad_id);
    if(!id){skipped++;continue;}
    const day=text(r.date).slice(0,10);
    if(day<from||day>to)continue;
    const vals=['spend','clicks','native_leads','engagements','impressions','video_views'] as const;
    const finger=JSON.stringify([id,day,...vals.map(field=>adMetric(r[field]))]);
    if(duplicates.has(finger))continue;
    duplicates.add(finger);
    let ad=adsById.get(id);
    if(!ad){
      ad={id,name:text(r.ad_name)||'إعلان بدون اسم',groupId:text(r.ad_squad_id),groupName:text(r.ad_squad_name),
        spend:0,clicks:0,leads:0,interactions:0,impressions:0,videoViews:0,
        currency:text(r.currency||process.env.WINDSOR_SNAPCHAT_CURRENCY).toUpperCase(),
        missing:new Set(),dates:new Set()};
      adsById.set(id,ad);
    }
    if(ad.dates.has(day)){
      // Multiple different metric rows for one ad/day are ambiguous. Never
      // inflate daily totals by summing them as though they were unique days.
      ad.missing.add('spend');ad.missing.add('clicks');ad.missing.add('native_leads');
      ad.missing.add('engagements');ad.missing.add('impressions');ad.missing.add('video_views');
      continue;
    }
    ad.dates.add(day);
    for(const field of vals){
      const value=adMetric(r[field]);
      if(value===null){ad.missing.add(field);continue;}
      if(field==='native_leads')ad.leads+=value;
      else if(field==='spend')ad.spend+=value;
      else if(field==='clicks')ad.clicks+=value;
      else if(field==='engagements')ad.interactions+=value;
      else if(field==='impressions')ad.impressions+=value;
      else ad.videoViews+=value;
    }
  }
  if(skipped)warnings.push(`لم تُعرض ${skipped} سجلات لا تحتوي معرّف إعلان؛ لن ننسبها إلى منتج غير موثق.`);
  if(adsById.size===0)warnings.push('Windsor لم يرجع إعلانات ذات معرّفات مؤكدة لهذه الحملة.');
  const media=new Map<string,{id:string;url:string;thumbnail:string}>();
  if(adsById.size){
    try{
      // This query deliberately has no spend/lead fields: adding media URLs
      // makes Windsor return individual records and would double-count costs.
      const urls=(await windsorRows(key,from,to,['date','source','campaign','campaign_id','account_id','account_name',
        'ad_id','creative_id','creative_media_url','thumbnail_url'],'snapchat')) as Json[];
      for(const raw of urls){
        const r=rowObject(raw);
        if((text(r.account_id)||text(r.account_name))!==accountId ||
          (text(r.campaign_id)||text(r.campaign))!==campaignId || !adsById.has(text(r.ad_id)))continue;
        if(!media.has(text(r.ad_id)))media.set(text(r.ad_id),{
          id:text(r.creative_id),url:adMediaUrl(r.creative_media_url),thumbnail:adMediaUrl(r.thumbnail_url),
        });
      }
    }catch{warnings.push('روابط معاينة Snapchat غير متاحة من Windsor حاليًا؛ بيانات الأداء محفوظة.');}
  }
  const ads=[...adsById.values()].map(ad=>{
    const asset=media.get(ad.id),url=asset?.url||'',thumbnail=asset?.thumbnail||'';
    const video=/\.(?:mp4|mov|m3u8)(?:\?|$)/i.test(url);
    const image=/\.(?:jpe?g|png|webp|gif)(?:\?|$)/i.test(url);
    const mediaUrls=[...new Set([url,thumbnail].filter(Boolean))];
    return {adId:ad.id,name:ad.name,groupId:ad.groupId,groupName:ad.groupName,status:'',
      creativeId:asset?.id||'',kind:video?'video' as const:image?'image' as const:'unknown' as const,
      thumbnailUrl:thumbnail||(image?url:''),mediaUrls:video?thumbnail?[thumbnail]:[]:image?mediaUrls:thumbnail?[thumbnail]:[],
      videoUrl:video?url:'',spend:ad.missing.has('spend')?null:adMoneySar(ad.spend,ad.currency),
      clicks:ad.missing.has('clicks')?null:ad.clicks,
      leads:ad.missing.has('native_leads')?null:ad.leads,
      interactions:ad.missing.has('engagements')?null:ad.interactions,
      impressions:ad.missing.has('impressions')?null:ad.impressions,
      videoViews:ad.missing.has('video_views')?null:ad.videoViews};
  });
  if(ads.some(ad=>ad.spend===null))warnings.push('بعض بيانات الصرف غير مكتملة أو عملة الحساب غير مدعومة؛ لم تُعرض أرقام تقديرية.');
  if(records.length>=35000)warnings.push('وصلت نتيجة Windsor إلى حد الصفوف؛ قد تكون أرقام الإعلانات جزئية.');
  const groupCounts=new Map<string,number>();
  for(const ad of ads)if(ad.groupId)groupCounts.set(ad.groupId,(groupCounts.get(ad.groupId)||0)+1);
  const adGroups=[...new Map([...adsById.values()].filter(ad=>ad.groupId).map(ad=>[ad.groupId,{groupId:ad.groupId,groupName:ad.groupName||'مجموعة إعلانية',status:'',adCount:groupCounts.get(ad.groupId)||0}])).values()];
  return {ads,adGroups,sourceCurrency:adsById.values().next().value?.currency||'',warnings,
    incomplete:records.length>=35000};
}

/** Lightweight Snapchat Ad Squad list from Windsor rows for campaign linking.
 * Windsor only exposes squads represented in the selected reporting window. */
export async function snapchatStandaloneCampaignAdGroups(accountIdInput: string, campaignIdInput: string, from: string, to: string) {
  validateCampaignReportRange(from,to);
  const accountId=text(accountIdInput),campaignId=text(campaignIdInput),key=text(process.env.WINDSOR_SNAPCHAT_API_KEY);
  if(!accountId||!campaignId)throw new Error('معرف حساب Snapchat أو الحملة غير صالح');
  if(!key)throw new Error('Windsor.ai غير مرتبط: مفتاح Snapchat غير متاح');
  const fields=['date','source','campaign','campaign_id','account_id','account_name','ad_squad_id','ad_squad_name'];
  const records=(await windsorRows(key,from,to,fields,'snapchat')) as unknown[];
  const groups=new Map<string,{groupName:string;status:string}>();
  let skipped=0;
  for(const raw of records){
    const row=rowObject(raw),source=text(row.source||row.datasource).toLowerCase();
    if(source&&!source.includes('snap'))continue;
    if((text(row.account_id)||text(row.account_name))!==accountId ||
      (text(row.campaign_id)||text(row.campaign))!==campaignId)continue;
    const date=text(row.date).slice(0,10);
    if(date && (date<from||date>to))continue;
    const id=text(row.ad_squad_id);
    if(!id){skipped++;continue;}
    if(!groups.has(id))groups.set(id,{groupName:text(row.ad_squad_name)||'مجموعة إعلانية بدون اسم',status:''});
  }
  const warnings:string[]=[];
  if(skipped)warnings.push(`تم تجاهل ${skipped} صفًا من Windsor لعدم وجود معرّف مجموعة إعلانية.`);
  if(!groups.size)warnings.push('لم يُرجع Windsor مجموعات إعلانية بمعرّفات لهذه الحملة والفترة.');
  if(records.length>=35000)warnings.push('وصلت نتيجة Windsor إلى حد الصفوف؛ قائمة المجموعات قد تكون جزئية.');
  return {groups:[...groups].map(([groupId,value])=>({groupId,...value})),warnings,incomplete:records.length>=35000};
}
