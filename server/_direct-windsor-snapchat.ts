/** Read-only Snapchat Ads for the direct-publish UI, using the existing Windsor
 * credential. Each request is <= 9 fields. Never join metrics by names, sum
 * duplicate ad rows, or combine paid counts with CRM counts. */
import { createHash } from 'node:crypto';
import { windsorRows } from './_marketing-windsor-snapchat.js';
import { validateCampaignReportRange } from '../shared/campaign-report.js';
import { adMetric, adMediaUrl } from '../shared/campaign-ad-details.js';
import type { AccountCatalog, CatalogItem } from './_ad-catalog-normalize.js';

type Row = Record<string, unknown>;
type Query = {accountId?: string; datePreset?: string; since?: string; until?: string; fresh?: boolean};
const str = (v:unknown) => typeof v === 'string' ? v.trim() : '';
const id = (v:unknown) => { const s=str(v); return /^[a-zA-Z0-9_-]{1,180}$/.test(s) && !/^\d+e\d+$/i.test(s) ? s : ''; };
const object = (v:unknown):Row => v && typeof v==='object' && !Array.isArray(v) ? v as Row : {};
const key = (...v:string[])=>JSON.stringify(v);
const accountKey=(r:Row)=>id(r.account_id)?key(id(r.account_id)):'';
const campaignKey=(r:Row)=>id(r.account_id)&&id(r.campaign_id)?key(id(r.account_id),id(r.campaign_id)):'';
const groupKey=(r:Row)=>campaignKey(r)&&id(r.ad_squad_id)?key(id(r.account_id),id(r.campaign_id),id(r.ad_squad_id)):'';
const adKey=(r:Row)=>groupKey(r)&&id(r.ad_id)?key(id(r.account_id),id(r.campaign_id),id(r.ad_squad_id),id(r.ad_id)):'';
const cleanCurrency=(v:unknown)=>/^[A-Z]{3}$/.test(str(v).toUpperCase())?str(v).toUpperCase():'';
export const WINDSOR_DIRECT_FIELDS = {
  hierarchy:['account_id','campaign','campaign_id','ad_squad_name','ad_squad_id','ad_name','ad_id','native_leads','spend'],
  identities:['account_id','campaign_id','campaign','ad_squad_id','ad_squad_name','ad_id','ad_name'],
  adIdentities:['account_id','campaign_id','ad_squad_id','ad_id','creative_id'],
  campaign:['account_id','campaign_id','campaign','account_name','currency','spend','native_leads','impressions','clicks'],
  metadata:['account_id','campaign_id','campaign_status','objective','campaign_start_date','campaign_end_date','video_views'],
  adStats:['account_id','campaign_id','ad_squad_id','ad_id','clicks','impressions','video_views'],
  groups:['account_id','campaign_id','ad_squad_id','ad_squad_name','ad_squad_status','ad_squad_start_date','ad_squad_end_date'],
  media:['account_id','campaign_id','ad_squad_id','ad_id','creative_id','creative_media_url','thumbnail_url'],
} as const;
export function windsorDirectEnabled(){return Boolean(str(process.env.WINDSOR_SNAPCHAT_API_KEY)) && str(process.env.WINDSOR_SNAPCHAT_DIRECT_ENABLED).toLowerCase()!=='false';}
export function windsorDirectPeriod(query:Query, now=new Date()){
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const day=(offset:number)=>{const d=new Date(today+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+offset);return d.toISOString().slice(0,10);};
  const preset=query.datePreset||'last_30d';
  let from=day(-29),to=today;
  if(query.since||query.until){from=query.since||'';to=query.until||'';}
  else if(preset==='today')from=today;
  else if(preset==='yesterday')from=to=day(-1);
  else if(preset==='this_month')from=today.slice(0,7)+'-01';
  else if(preset==='this_year')from=today.slice(0,4)+'-01-01';
  else if(preset==='last_month'){const d=new Date(today+'T00:00:00Z');d.setUTCDate(0);to=d.toISOString().slice(0,10);from=to.slice(0,7)+'-01';}
  else if(preset==='maximum')from=day(-364);
  else {const m=/^last_(7|14|30|90)d$/.exec(preset);if(m)from=day(1-Number(m[1]));}
  validateCampaignReportRange(from,to);
  return {since:from,until:to,preset,kind:'range',lifetime:false};
}
type Period=ReturnType<typeof windsorDirectPeriod>;
const cache=new Map<string,{expires:number;rows:Row[]}>();
async function read(fields:readonly string[], period:Period, fresh=false):Promise<Row[]>{
  if(fields.length>9)throw new Error('Windsor field limit exceeded');
  const secret=str(process.env.WINDSOR_SNAPCHAT_API_KEY);
  if(!secret)throw new Error('Windsor.ai غير مضبوط لحملات Snapchat');
  const hash=createHash('sha256').update(JSON.stringify([secret,period.since,period.until,fields])).digest('hex');
  const cached=cache.get(hash);if(!fresh&&cached&&cached.expires>Date.now())return cached.rows;
  let raw:unknown;
  try {raw=await windsorRows(secret,period.since,period.until,[...fields],'snapchat',fresh);}
  catch(error){if(!fresh)throw error;raw=await windsorRows(secret,period.since,period.until,[...fields],'snapchat',false);}
  const rows=(raw as unknown[]).map(object).filter(r=>{const source=str(r.source||r.datasource).toLowerCase();return !source||source.includes('snap');});
  cache.set(hash,{expires:Date.now()+300_000,rows});if(cache.size>24)cache.delete(cache.keys().next().value!);
  return rows;
}
// A query without a date/breakdown asks Windsor for period totals. If more than
// one distinct value is returned for an identity, that field is unknown. It is
// never summed as if the rows represented disjoint days.
export function indexWindsorRows(rows:Row[],identity:(r:Row)=>string, fields:readonly string[]){
  const buckets=new Map<string,Map<string,Set<string>>>();
  for(const r of rows){const k=identity(r);if(!k)continue;let b=buckets.get(k);if(!b){b=new Map();buckets.set(k,b);}
    for(const f of fields){const v=r[f];if(v==null||v==='')continue;let values=b.get(f);if(!values){values=new Set();b.set(f,values);}values.add(typeof v==='number'?String(v):str(v));}}
  const result=new Map<string,Row>();
  for(const [k,b] of buckets){const row:Row={};for(const [field,values] of b)if(values.size===1)row[field]=[...values][0];result.set(k,row);}
  return result;
}
// Reject conflicting ad-parent identities instead of guessing or overwriting a catalog relationship.
export function verifiedWindsorHierarchy(rows:Row[]){
  const parents=new Map<string,Set<string>>(),groupParents=new Map<string,Set<string>>();
  for(const r of rows){if(groupKey(r)){const g=key(id(r.account_id),id(r.ad_squad_id));let p=groupParents.get(g);if(!p){p=new Set();groupParents.set(g,p);}p.add(groupKey(r));}
    if(adKey(r)){const a=key(id(r.account_id),id(r.ad_id));let p=parents.get(a);if(!p){p=new Set();parents.set(a,p);}p.add(adKey(r));}}
  const clean=rows.filter(r=>campaignKey(r)&&(!id(r.ad_id)||adKey(r))&&(!groupKey(r)||groupParents.get(key(id(r.account_id),id(r.ad_squad_id)))?.size===1)&&(!adKey(r)||parents.get(key(id(r.account_id),id(r.ad_id)))?.size===1));
  return {rows:clean,omitted:rows.length-clean.length};
}
const positive=(...values:Array<number|null>)=>values.some(v=>v!==null&&v>0);
function onlyCurrency(r:Row,account:Row){return cleanCurrency(r.currency)||cleanCurrency(account.currency)||cleanCurrency(process.env.WINDSOR_SNAPCHAT_CURRENCY);}
function nativeMoney(value:unknown,currency:string){return currency?adMetric(value):null;}
function ratio(n:number|null,d:number|null,m=1){return n!==null&&d!==null&&d>0?n*m/d:null;}
const warningLimit='قد تكون بعض الحملات أو الإعلانات غير موجودة في الفترة المختارة؛ Windsor يعرض البيانات المتاحة للفترة فقط.';
async function optional(fields:readonly string[],period:Period,fresh:boolean,warnings:string[],label:string){try{return await read(fields,period,fresh);}catch{warnings.push(`لم تتوفر ${label} من Windsor.ai؛ تعرض القيم الناقصة —.`);return [] as Row[];}}

export function buildWindsorSnapshot(raw:Row[], totals:Row[], metadata:Row[], warnings:string[]){
  const hierarchy=verifiedWindsorHierarchy(raw);if(hierarchy.omitted)warnings.push('تم استبعاد سجلات بمعرفات ناقصة أو علاقات متعارضة؛ لن تُستخدم للمطابقة.');
  const identities=indexWindsorRows([...hierarchy.rows,...totals],campaignKey,['campaign']);
  const accounts=indexWindsorRows(totals,accountKey,['account_name','currency']);
  const campaignTotals=indexWindsorRows(totals,campaignKey,WINDSOR_DIRECT_FIELDS.campaign);
  const meta=indexWindsorRows(metadata,campaignKey,WINDSOR_DIRECT_FIELDS.metadata);
  const campaigns=[...identities].map(([k,identity])=>{
    const [accountId,campaignId]=JSON.parse(k) as string[];
    const a=accounts.get(key(accountId))||{},t=campaignTotals.get(k)||{},m=meta.get(k)||{};
    const campaignRows=hierarchy.rows.filter(r=>campaignKey(r)===k);
    const ads=[...indexWindsorRows(campaignRows,adKey,WINDSOR_DIRECT_FIELDS.hierarchy).values()];
    const complete=hierarchy.omitted===0&&ads.length>0&&campaignRows.every(r=>Boolean(adKey(r)));
    const fromAds=(field:string)=>complete&&ads.every(r=>adMetric(r[field])!==null)?ads.reduce((sum,r)=>sum+adMetric(r[field])!,0):null;
    const fallbackSpend=adMetric(t.spend)===null?fromAds('spend'):null,fallbackLeads=adMetric(t.native_leads)===null?fromAds('native_leads'):null;
    if(fallbackSpend!==null||fallbackLeads!==null){const note='عند غياب إجمالي الحملة تم عرض مجموع الإعلانات المتاحة في الفترة؛ قد لا يمثل إجمالي الحملة خارج البيانات المتاحة.';if(!warnings.includes(note))warnings.push(note);}
    const currency=onlyCurrency(t,a),spend=nativeMoney(adMetric(t.spend)??fallbackSpend,currency),leads=adMetric(t.native_leads)??fallbackLeads,impressions=adMetric(t.impressions),clicks=adMetric(t.clicks),videoViews=adMetric(m.video_views);
    return {id:campaignId,name:str(t.campaign)||str(identity.campaign)||campaignId,accountId,accountName:str(t.account_name)||str(a.account_name)||accountId,currency,
      status:str(m.campaign_status)||'UNKNOWN',objective:str(m.objective),dailyBudget:null,lifetimeBudget:null,startTime:str(m.campaign_start_date),stopTime:str(m.campaign_end_date),updatedTime:'',
      impressions,reach:null,frequency:null,clicks,linkClicks:null,spend,ctr:ratio(clicks,impressions,100),cpm:ratio(spend,impressions,1000),cpc:ratio(spend,clicks),
      leads,messages:null,videoViews,engagement:null,purchases:null,results:leads,resultLabel:'عملاء محتملون (Native Leads)',costPerResult:ratio(spend,leads),hasDelivery:positive(spend,impressions,clicks,leads,videoViews)};
  });
  if(campaigns.some(c=>!c.currency))warnings.push('عملة بعض الحسابات غير معروفة؛ الصرف وتكلفة الليد غير متاحين حتى تأكيد العملة.');
  return {campaigns,hierarchy:hierarchy.rows, warnings,incomplete:hierarchy.omitted>0};
}
async function snapshot(period:Period,fresh:boolean){
  const warnings:string[]=[warningLimit];
  if(fresh)warnings.push('طلب التحديث لا يضمن تجاوز ذاكرة Windsor المؤقتة؛ وقت البيانات يعتمد على الاشتراك.');
  const [raw,totals,metadata]=await Promise.all([
    read(WINDSOR_DIRECT_FIELDS.hierarchy,period,fresh),
    optional(WINDSOR_DIRECT_FIELDS.campaign,period,fresh,warnings,'إحصائيات الحملات'),
    optional(WINDSOR_DIRECT_FIELDS.metadata,period,fresh,warnings,'حالات وأهداف الحملات'),
  ]);
  return buildWindsorSnapshot(raw,totals,metadata,warnings);
}
export function buildWindsorDetails(hierarchy:Row[], stats:Row[], groupMetadata:Row[], media:Row[], campaign:ReturnType<typeof buildWindsorSnapshot>['campaigns'][number], warnings:string[]){
  const subset=(r:Row)=>id(r.account_id)===campaign.accountId&&id(r.campaign_id)===campaign.id;
  const verified=verifiedWindsorHierarchy([...hierarchy,...stats,...groupMetadata,...media]);
  const identityRows=verified.rows.filter(subset),rows=hierarchy.filter(subset),gRows=groupMetadata.filter(subset);
  if(verified.omitted)warnings.push('تم استبعاد علاقات إعلانية متعارضة من تفاصيل الحملة.');
  const groupsIndex=indexWindsorRows(identityRows,groupKey,['ad_squad_name']);
  const groupInfo=indexWindsorRows(gRows,groupKey,WINDSOR_DIRECT_FIELDS.groups);
  const adIndex=indexWindsorRows(identityRows,adKey,['ad_name']);
  const hierarchyMetrics=indexWindsorRows(rows,adKey,WINDSOR_DIRECT_FIELDS.hierarchy);
  const adStats=indexWindsorRows(stats.filter(subset),adKey,WINDSOR_DIRECT_FIELDS.adStats);
  const adMedia=indexWindsorRows(media.filter(subset),adKey,WINDSOR_DIRECT_FIELDS.media);
  const ads=[...adIndex].map(([k,r])=>{
    const [,,groupId,adId]=JSON.parse(k) as string[];
    const g=groupsIndex.get(key(campaign.accountId,campaign.id,groupId))||{},s=adStats.get(k)||{},m=adMedia.get(k)||{};
    const metrics=hierarchyMetrics.get(k)||{};
    const spend=nativeMoney(metrics.spend,campaign.currency),leads=adMetric(metrics.native_leads),clicks=adMetric(s.clicks),impressions=adMetric(s.impressions),videoViews=adMetric(s.video_views);
    const url=adMediaUrl(m.creative_media_url),thumb=adMediaUrl(m.thumbnail_url),video=/\.(mp4|mov|m3u8)(?:\?|$)/i.test(url),image=/\.(jpe?g|png|webp|gif)(?:\?|$)/i.test(url);
    return {adId,name:str(r.ad_name)||adId,groupId,groupName:str(g.ad_squad_name)||groupId,status:'',creativeId:id(m.creative_id),kind:video?'video':image?'image':'unknown',thumbnailUrl:thumb||(image?url:''),mediaUrls:video?(thumb?[thumb]:[]):image?[url]:thumb?[thumb]:[],videoUrl:video?url:'',spend,impressions,clicks,reach:null,leads,results:leads,resultLabel:'عملاء محتملون (Native Leads)',videoViews,interactions:null,ctr:ratio(clicks,impressions,100),costPerResult:ratio(spend,leads)};
  });
  const groups=[...groupsIndex].map(([k,r])=>{const [,,groupId]=JSON.parse(k) as string[],g=groupInfo.get(k)||{};return {groupId,groupName:str(r.ad_squad_name)||groupId,status:str(g.ad_squad_status),startTime:str(g.ad_squad_start_date),endTime:str(g.ad_squad_end_date),adCount:ads.filter(a=>a.groupId===groupId).length};});
  if(!ads.length)warnings.push('لم يرجع Windsor إعلانات ذات معرفات مؤكدة لهذه الحملة في الفترة.');
  return {groups,ads};
}
// Broad discovery uses identities only, independent of the reporting range.
// It never requests delivery metrics or builds an overview.
export async function windsorDirectCatalog90(fresh=false):Promise<AccountCatalog>{
  const period=windsorDirectPeriod({datePreset:'last_90d'});
  const verified=verifiedWindsorHierarchy(await read(WINDSOR_DIRECT_FIELDS.identities,period,fresh));
  const items=new Map<string,CatalogItem>();
  for(const [k,r] of indexWindsorRows(verified.rows,campaignKey,['campaign'])){
    const [accountId,campaignId]=JSON.parse(k) as string[];
    items.set(k,{campaign:{accountId,id:campaignId,name:str(r.campaign),objective:''},groups:[],ads:[]});
  }
  for(const [k,r] of indexWindsorRows(verified.rows,groupKey,['ad_squad_name'])){
    const [accountId,campaignId,groupId]=JSON.parse(k) as string[];
    items.get(key(accountId,campaignId))?.groups.push({campaignId,groupId,groupName:str(r.ad_squad_name)});
  }
  for(const [k,r] of indexWindsorRows(verified.rows,adKey,['ad_name'])){
    const [accountId,campaignId,groupId,adId]=JSON.parse(k) as string[];
    const item=items.get(key(accountId,campaignId)),group=item?.groups.find(g=>g.groupId===groupId);
    if(group)item!.ads.push({...group,adId,name:str(r.ad_name)});
  }
  return {items:[...items.values()],incomplete:verified.omitted>0};
}
/** Independent identity-only query for the selected campaign. Never require a
 * leads/spend metric or a creative URL to discover an actual ad ID. The three
 * exact parent dimensions must be present on every accepted ad row. */
export function buildWindsorLinkCatalog(raw:Row[],accountId:string,campaignId:string):AccountCatalog {
  const verified=verifiedWindsorHierarchy(raw);
  const rows=verified.rows.filter(r=>id(r.account_id)===accountId&&id(r.campaign_id)===campaignId);
  if(!rows.length)return {items:[],incomplete:verified.omitted>0};
  const campaign=indexWindsorRows(rows,campaignKey,['campaign']).get(key(accountId,campaignId))||{};
  const groups=[...indexWindsorRows(rows,groupKey,['ad_squad_name'])].map(([k,r])=>({campaignId,groupId:(JSON.parse(k) as string[])[2],groupName:str(r.ad_squad_name)}));
  const byGroup=new Map(groups.map(g=>[g.groupId,g]));
  const ads=[...indexWindsorRows(rows,adKey,['ad_name','creative_id'])].flatMap(([k,r])=>{
    const [,,groupId,adId]=JSON.parse(k) as string[],group=byGroup.get(groupId);
    return group?[{...group,adId,name:str(r.ad_name),creativeId:id(r.creative_id)}]:[];
  });
  return {items:[{campaign:{accountId,id:campaignId,name:str(campaign.campaign),objective:''},groups,ads}],incomplete:verified.omitted>0};
}
export async function windsorCampaignLinkCatalog(accountId:string,campaignId:string,fresh=true):Promise<AccountCatalog> {
  const period=windsorDirectPeriod({datePreset:'last_90d'});
  // Names and creative identifiers are separate dimensions; both reads can
  // produce exact ad membership, even if the other connector query omits it.
  const results=await Promise.allSettled([
    read(WINDSOR_DIRECT_FIELDS.identities,period,fresh),
    read(WINDSOR_DIRECT_FIELDS.adIdentities,period,fresh),
  ]);
  const raw=results.flatMap(result=>result.status==='fulfilled'?result.value:[]);
  if(results.every(result=>result.status==='rejected'))throw new Error('تعذر قراءة معرفات إعلانات Windsor.ai');
  const catalog=buildWindsorLinkCatalog(raw,accountId,campaignId);
  return {...catalog,incomplete:catalog.incomplete||results.some(result=>result.status==='rejected')};
}
export async function windsorDirectOverview(query:Query){
  const period=windsorDirectPeriod(query), data=await snapshot(period,Boolean(query.fresh));
  const accounts=[...new Map(data.campaigns.map(c=>[c.accountId,{id:c.accountId,accountId:c.accountId,name:c.accountName,currency:c.currency,statusLabel:'',active:false,campaignCount:data.campaigns.filter(x=>x.accountId===c.accountId).length}])).values()];
  const selectedAccountId=query.accountId||'all';
  // Retain the selected account in a zero-delivery period rather than showing another account.
  if(selectedAccountId!=='all'&&!accounts.some(a=>a.id===selectedAccountId))accounts.push({id:selectedAccountId,accountId:selectedAccountId,name:selectedAccountId,currency:'',statusLabel:'',active:false,campaignCount:0});
  const campaigns=data.campaigns.filter(c=>selectedAccountId==='all'||c.accountId===selectedAccountId);
  // Only provider-verified hierarchy records. The caller can sync these to the existing catalog.
  const catalog=campaigns.map(c=>({campaign:c,...buildWindsorDetails(data.hierarchy,[],[],[],c,[])}));
  return {payload:{ok:true,source:'windsor',accounts,selectedAccountId,campaigns,period,warnings:data.warnings,accountErrors:[]},catalog};
}
export async function windsorDirectCampaignDetails(query:Query&{campaignId:string;knownCampaign?:{name:string}}){
  const period=windsorDirectPeriod(query),fresh=Boolean(query.fresh),warnings:string[]=[];
  const [data,stats,groups,media]=await Promise.all([
    snapshot(period,fresh),optional(WINDSOR_DIRECT_FIELDS.adStats,period,fresh,warnings,'إحصائيات الإعلانات'),
    optional(WINDSOR_DIRECT_FIELDS.groups,period,fresh,warnings,'حالات المجموعات'),optional(WINDSOR_DIRECT_FIELDS.media,period,fresh,warnings,'معاينات الكرييتيفات'),
  ]);
  const liveCampaign=data.campaigns.find(c=>c.accountId===query.accountId&&c.id===query.campaignId);
  const campaign=liveCampaign|| (query.knownCampaign&&query.accountId?buildWindsorSnapshot([{account_id:query.accountId,campaign_id:query.campaignId,campaign:query.knownCampaign.name}],[],[],[]).campaigns[0]:undefined);
  if(!campaign)throw new Error('الحملة غير متاحة للحساب المحدد في الفترة المختارة');
  if(!liveCampaign)warnings.push('الحملة موجودة في المرجع المحفوظ، ولا توجد نتائج متاحة لها في الفترة المحددة.');
  const details=buildWindsorDetails(data.hierarchy,stats,groups,media,campaign,warnings);
  return {ok:true,source:'windsor',platform:'snapchat',accountId:campaign.accountId,campaignId:campaign.id,campaignName:campaign.name,objective:campaign.objective,currency:campaign.currency,period,...details,campaignMetrics:campaign,warnings:[...data.warnings,...warnings],incomplete:data.incomplete};
}

/** Same Windsor connection and <=9 fields, no media or identity mutations. */
export async function windsorUnifiedReportMetrics(accountId:string,campaignId:string,from:string,to:string){
  const {adMoneySar}=await import('../shared/campaign-ad-details.js');
  const period=windsorDirectPeriod({since:from,until:to});const warnings:string[]=[];
  const groupFields=['account_id','campaign_id','ad_squad_id','ad_squad_name','spend'] as const;
  const [data,groupRows,engCampaign,engGroup,engAd]=await Promise.all([snapshot(period,false),optional(groupFields,period,false,warnings,'مصروف المجموعات'),
    optional(['account_id','campaign_id','swipes'],period,false,warnings,'Swipe Ups للحملة'),
    optional(['account_id','campaign_id','ad_squad_id','swipes'],period,false,warnings,'Swipe Ups للمجموعات'),
    optional(['account_id','campaign_id','ad_squad_id','ad_id','swipes'],period,false,warnings,'Swipe Ups للإعلانات')]);
  const campaign=data.campaigns.find(c=>c.accountId===accountId&&c.id===campaignId);
  if(!campaign)throw new Error('لا تتوفر الحملة في بيانات Windsor للفترة المحددة');
  const details=buildWindsorDetails(data.hierarchy,[],[],[],campaign,[]);
  const groups=indexWindsorRows(groupRows.filter(r=>id(r.account_id)===accountId&&id(r.campaign_id)===campaignId),groupKey,groupFields);
  const ec=indexWindsorRows(engCampaign,campaignKey,['swipes']),eg=indexWindsorRows(engGroup,groupKey,['swipes']),ea=indexWindsorRows(engAd,adKey,['swipes']);
  const rows:import('../shared/marketing-unified-report.js').ReportMetricRow[]=[...groups].map(([k,r])=>({platform:'',groupId:(JSON.parse(k) as string[])[2],adId:'',name:str(r.ad_squad_name),spend:adMoneySar(r.spend,campaign.currency),interactions:adMetric(eg.get(k)?.swipes)}));
  rows.push(...details.ads.map(a=>({platform:'',groupId:a.groupId,adId:a.adId,name:a.name,spend:adMoneySar(a.spend,campaign.currency),interactions:adMetric(ea.get(key(accountId,campaignId,a.groupId,a.adId))?.swipes)})));
  const total={spend:adMoneySar(campaign.spend,campaign.currency),interactions:adMetric(ec.get(key(accountId,campaignId))?.swipes)};
  const missingSwipes=total.interactions===null||rows.some(r=>r.interactions===null);
  if(missingSwipes)warnings.push('بعض قيم Swipe Ups غير متاحة من Windsor.ai؛ تعرض القيم الناقصة —، ولا يتم تقديرها.');
  return {total,rows,warnings:[...data.warnings,...warnings],incomplete:data.incomplete||warnings.length>0};
}
