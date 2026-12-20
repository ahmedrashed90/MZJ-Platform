import { campaignQualityGrade } from './marketing-publisher-rating.js';
/** Report data contract. Verified ad IDs plus explicitly approved report-only CRM aliases. */
export type ReportMetrics = { spend: number|null; interactions: number|null };
export type ReportStat = { customers:number; unqualified:number; qualified:number; sold:number; other:number };
export type ReportMetricRow = ReportMetrics & { platform:string; groupId:string; adId:string; name:string };
export type ReportMetricResult = { key:string; total:ReportMetrics; rows:ReportMetricRow[]; warnings:string[]; incomplete:boolean };
export type ReportPlan = { id:string; name:string; planNo:string; from:string; to:string; products:number };
export type ReportProduct = { lineId:string; productId:string; name:string; platform:string; key:string; groupId:string; adId:string };
export type ReportIdentity = { groupId:string; adId:string; name:string };
export type ReportCampaign = { key:string; provider:string; accountId:string; campaignId:string; name:string; objective:string; platform:string; identities:ReportIdentity[] };
export type ReportCrmRow = ReportStat & { key:string; platform:string; groupId:string; adId:string };
export type ReportBase = { ok:true; plan:ReportPlan; from:string; to:string; trackingStart:string|null; campaigns:ReportCampaign[]; products:ReportProduct[]; crm:ReportCrmRow[]; warnings:string[] };
export type ReportSummary = ReportMetrics & ReportStat & { products:number; cpl:number|null; quality:number|null };
export type ReportDetail = ReportSummary & { key:string; name:string; campaignName:string; groupName:string; productNames:string[] };
export type ReportSection = { platform:string; summary:ReportSummary; campaigns:ReportDetail[]; groups:ReportDetail[]; ads:ReportDetail[]; unlinked:string[] };
export const emptyMetrics = ():ReportMetrics => ({spend:null,interactions:null});
export const emptyStat = ():ReportStat => ({customers:0,unqualified:0,qualified:0,sold:0,other:0});
export const reportKey=(...values:string[])=>JSON.stringify(values);
export const reportPlatformLabels:Record<string,string>={facebook:'فيسبوك',instagram:'إنستجرام',meta:'Meta — منصات أخرى أو غير محددة',tiktok:'تيك توك',snapchat:'سناب شات',google:'Google Ads',youtube:'يوتيوب',google_mixed:'Google Ads / YouTube',website:'Website — الموقع الإلكتروني',whatsapp:'واتساب',unknown:'منصة غير محددة'};
export function reportPlatform(code:unknown,name:unknown=''):string {
  for(const v of [code,name]){
    const s=String(v||'').trim().toLowerCase();
    if(/facebook|^fb$|فيس\s*بوك/.test(s))return 'facebook';
    if(/instagram|^ig$|[اإ]نست[غج]رام/.test(s))return 'instagram';
    if(/youtube|^yt$|يوتيوب/.test(s))return 'youtube';
    if(/google|جوجل|قوقل|غوغل/.test(s))return 'google';
    if(/tiktok|تيك\s*توك/.test(s))return 'tiktok';
    if(/snap|سناب/.test(s))return 'snapchat';
    if(/meta|ميتا/.test(s))return 'meta';
  }
  return 'unknown';
}
export function sumStats(rows:ReportStat[]):ReportStat {
  return rows.reduce((s,r)=>({customers:s.customers+r.customers,unqualified:s.unqualified+r.unqualified,qualified:s.qualified+r.qualified,sold:s.sold+r.sold,other:s.other+r.other}),emptyStat());
}
/** Null is unknown; never treat a missing platform as a zero amount. */
export function sumMetrics(rows:ReportMetrics[]):ReportMetrics {
  const sum=(k:keyof ReportMetrics)=>rows.length&&rows.every(r=>r[k]!==null)?rows.reduce((s,r)=>s+r[k]!,0):null;
  return {spend:sum('spend'),interactions:sum('interactions')};
}
export function reportSummary(metrics:ReportMetrics,stat:ReportStat,products:number):ReportSummary {
  return {spend:metrics.spend,interactions:metrics.interactions,...stat,products,cpl:metrics.spend!==null&&stat.customers>0?metrics.spend/stat.customers:null,quality:stat.customers>0?100*stat.sold/stat.customers:null};
}
export function qualityLevel(v:number|null){return campaignQualityGrade(v)?.label??'غير متاح';}
export type RawReportCustomer = { leadId:string; requestId:string; occurredAt:string; eventKey:string; key:string; platform:string; groupId:string; adId:string; status:string|null; legacy?:boolean };
/** One customer per selected report. Prefer verified attribution over report-only aliases, then the acquisition with a linked request;
 * among those pick the earliest event, never duplicate a sale across campaigns. */
export function selectReportCustomers(rows:RawReportCustomer[]):RawReportCustomer[]{
  const selected=new Map<string,RawReportCustomer>();
  const sorted=[...rows].sort((a,b)=>Number(Boolean(a.legacy))-Number(Boolean(b.legacy))||Number(Boolean(b.requestId))-Number(Boolean(a.requestId))||Date.parse(a.occurredAt)-Date.parse(b.occurredAt)||a.eventKey.localeCompare(b.eventKey));
  for(const r of sorted)if(r.leadId&&!selected.has(r.leadId))selected.set(r.leadId,r);
  return [...selected.values()];
}
export function aggregateReportCustomers(rows:RawReportCustomer[]):ReportCrmRow[]{
  const buckets=new Map<string,ReportCrmRow>();
  for(const r of selectReportCustomers(rows)){
    const k=reportKey(r.key,r.platform,r.groupId,r.adId);
    let b=buckets.get(k);if(!b){b={key:r.key,platform:r.platform,groupId:r.groupId,adId:r.adId,...emptyStat()};buckets.set(k,b);}
    b.customers++;
    if(r.status==='تم البيع')b.sold++;else if(r.status==='غير مؤهل')b.unqualified++;else b.qualified++;
  }
  return [...buckets.values()];
}
const uniqueProducts=(p:ReportProduct[])=>new Set(p.map(x=>x.productId).filter(Boolean)).size;
export function buildUnifiedReport(base:ReportBase, metrics:ReportMetricResult[]){
  const results=new Map(metrics.map(r=>[r.key,r]));
  const allCampaigns=base.campaigns.map(c=>results.get(c.key)?.total||emptyMetrics());
  const total=reportSummary(sumMetrics(allCampaigns),sumStats(base.crm),uniqueProducts(base.products));
  const known=allCampaigns.reduce<{spend:number;interactions:number}>((s,r)=>({spend:s.spend+(r.spend??0),interactions:s.interactions+(r.interactions??0)}),{spend:0,interactions:0});
  const sections:ReportSection[]=[];
  const productPlatform=(p:ReportProduct)=>{const c=base.campaigns.find(c=>c.key===p.key);return c?.provider==='google'?c.platform:p.platform;};
  const platforms=new Set<string>([...base.products.map(productPlatform),...base.crm.map(r=>r.platform)]);
  // Google campaigns linked to both platforms cannot be split using name or plan budget.
  for(const c of base.campaigns){
    if(c.provider==='meta'){
      for(const r of results.get(c.key)?.rows||[])if(r.platform)platforms.add(r.platform);
      for(const r of base.crm.filter(r=>r.key===c.key))platforms.add(r.platform);
      if(!(results.get(c.key)?.rows||[]).some(r=>r.platform)&&!base.crm.some(r=>r.key===c.key)&&!base.products.some(p=>p.key===c.key))platforms.add('meta');
    }else platforms.add(c.platform);
  }
  for(const platform of [...platforms].sort((a,b)=>Object.keys(reportPlatformLabels).indexOf(a)-Object.keys(reportPlatformLabels).indexOf(b))){
    const pp=base.products.filter(p=>productPlatform(p)===platform);
    const crm=base.crm.filter(r=>r.platform===platform);
    const campaignRows:ReportDetail[]=[],groups:ReportDetail[]=[],ads:ReportDetail[]=[],handled=new Set<string>();
    for(const c of base.campaigns){
      const result=results.get(c.key),rows=(result?.rows||[]).filter(r=>c.provider==='meta'?r.platform===platform:platform===c.platform);
      const cc=crm.filter(r=>r.key===c.key),products=pp.filter(p=>p.key===c.key);
      const noMetaBreakdown=c.provider==='meta'&&!(result?.rows||[]).some(r=>r.platform)&&!base.crm.some(r=>r.key===c.key)&&!base.products.some(p=>p.key===c.key);
      if(c.provider==='meta'?(!['facebook','instagram','meta'].includes(platform)||(!rows.length&&!cc.length&&!products.length&&!(platform==='meta'&&noMetaBreakdown))):c.platform!==platform)continue;
      const metric=(groupId:string,adId:string)=>{
        if(!groupId&&!adId&&(c.provider!=='meta'||noMetaBreakdown))return result?.total||emptyMetrics();
        return rows.find(r=>r.groupId===groupId&&r.adId===adId)||emptyMetrics();
      };
      const detail=(groupId:string,adId:string,name:string,groupName:string):ReportDetail=>{
        const matching=products.filter(p=>(!groupId||p.groupId===groupId)&&(!adId||p.adId===adId));
        return {key:reportKey(c.key,groupId,adId),name,campaignName:c.name,groupName,productNames:[...new Set(matching.map(p=>p.name))],
          ...reportSummary(metric(groupId,adId),sumStats(cc.filter(r=>(!groupId||r.groupId===groupId)&&(!adId||r.adId===adId))),uniqueProducts(matching))};
      };
      handled.add(c.key);campaignRows.push(detail('','',c.name,''));
      const identity=new Map<string,ReportIdentity>();
      const put=(r:ReportIdentity)=>{if(r.groupId||r.adId)identity.set(reportKey(r.groupId,r.adId),r);};
      for(const r of c.identities){if(c.provider!=='meta'||noMetaBreakdown||rows.some(x=>x.groupId===r.groupId&&(!r.adId||x.adId===r.adId))||cc.some(x=>x.groupId===r.groupId&&(!r.adId||x.adId===r.adId))||products.some(x=>x.groupId===r.groupId&&(!r.adId||x.adId===r.adId)))put(r);}
      for(const r of rows)if(!identity.has(reportKey(r.groupId,r.adId)))put(r);
      for(const r of cc){if(r.groupId&&!identity.has(reportKey(r.groupId,'')))put({groupId:r.groupId,adId:'',name:r.groupId});if(r.adId&&!identity.has(reportKey(r.groupId,r.adId)))put({groupId:r.groupId,adId:r.adId,name:r.adId});}
      for(const r of [...identity.values()])if(r.groupId&&!identity.has(reportKey(r.groupId,'')))put({groupId:r.groupId,adId:'',name:r.groupId});
      for(const r of identity.values()){
        if(r.adId)ads.push(detail(r.groupId,r.adId,r.name,identity.get(reportKey(r.groupId,''))?.name||r.groupId));
        else groups.push(detail(r.groupId,'',r.name,''));
      }
      // Preserve customer counts at less precise levels instead of inventing ad links.
      if(cc.some(r=>!r.groupId))groups.push({...detail('','','عملاء بدون مجموعة موثقة',''),...reportSummary(emptyMetrics(),sumStats(cc.filter(r=>!r.groupId)),0),productNames:[],key:reportKey(c.key,'unresolved_group')});
      for(const g of [...new Set(cc.filter(r=>!r.adId).map(r=>r.groupId))])ads.push({...detail(g,'','عملاء بدون إعلان موثق',identity.get(reportKey(g,''))?.name||'—'),...reportSummary(emptyMetrics(),sumStats(cc.filter(r=>r.groupId===g&&!r.adId)),0),productNames:[],key:reportKey(c.key,g,'unresolved_ad')});
    }
    // A CRM-only source (including Website) need not have an advertising member.
    // Retain its customers in both detail levels without inventing an ad or spend.
    const independent=crm.filter(r=>!handled.has(r.key));
    if(independent.length){
      const detail:ReportDetail={key:reportKey(platform,'crm_only'),name:'عملاء بدون مجموعة موثقة',campaignName:base.plan.name,groupName:'—',productNames:[],...reportSummary(emptyMetrics(),sumStats(independent),0)};
      groups.push(detail);ads.push({...detail,key:reportKey(platform,'crm_only_ad'),name:'عملاء بدون إعلان موثق'});
    }
    // Google mixed lines live only in the combined section, not in two separate spend totals.
    const unlinked=pp.filter(p=>!p.key||!p.adId).map(p=>p.name);
    if(!campaignRows.length&&!unlinked.length&&!crm.length)continue;
    sections.push({platform,summary:reportSummary(sumMetrics(campaignRows),sumStats(crm),uniqueProducts(pp.filter(p=>!base.campaigns.some(c=>c.key===p.key&&c.platform==='google_mixed')||platform==='google_mixed'))),campaigns:campaignRows,groups,ads,unlinked:[...new Set(unlinked)]});
  }
  return {total,known,sections,warnings:[...new Set([...base.warnings,...metrics.flatMap(r=>r.warnings)])],missingMetrics:base.campaigns.filter(c=>!results.has(c.key)||results.get(c.key)?.total.spend===null||results.get(c.key)?.incomplete).length};
}

export type ReportMerge = { id:string; name:string; primaryKey:string; memberKeys:string[]; planId:string|null };
export type ApprovedReportPlan = { id:string; name:string; planNo:string; from:string; to:string };
export type ReportSelection = { id:string; name:string; kind:'approved'; from:string; to:string; detail:string; planId:string; mergeId?:string };
/** A plan is the only report identity. Old groups can be adopted only in full. */
export function validateReportMerge(plan:ApprovedReportPlan|undefined,memberKeys:string[],catalog:Array<{key:string}>,merges:ReportMerge[],existingId:string){
  if(!plan)throw new Error('اختر حملة معتمدة من الداش بورد.');
  if(!Array.isArray(memberKeys)||!memberKeys.length||new Set(memberKeys).size!==memberKeys.length)throw new Error('اختر حملة إعلانية واحدة على الأقل بدون تكرار.');
  if(memberKeys.some(k=>!catalog.some(c=>c.key===k)))throw new Error('إحدى الحملات غير موجودة في مرجع النشر المباشر.');
  const existing=merges.find(g=>g.planId===plan.id);
  if((existing?.id||'')!==existingId)throw new Error('تغير الدمج؛ أعد تحميل القائمة.');
  const adopted=merges.filter(g=>g.id!==existingId&&g.memberKeys.some(k=>memberKeys.includes(k)));
  if(adopted.some(g=>g.planId))throw new Error('إحدى الحملات مدمجة في حملة معتمدة أخرى.');
  if(adopted.some(g=>g.memberKeys.some(k=>!memberKeys.includes(k))))throw new Error('اختر كامل الدمج السابق لنقل ارتباطاته دون فقد أو تجزئة.');
  return {name:plan.name,planId:plan.id,memberKeys,primaryKey:existing&&memberKeys.includes(existing.primaryKey)?existing.primaryKey:memberKeys[0],adopted};
}
/** Inclusive overlap; no guessed date or fixed monthly boundaries. */
export function fundingReportPeriod(plan:{from:string;to:string},from:string,to:string){
  const a=reportStartDay(plan.from),b=reportStartDay(plan.to);
  if(!a||!b||b<a)return null;
  const start=[a,from,REPORT_CAMPAIGN_START].sort().at(-1)!,end=[b,to].sort()[0];
  return start<=end?{from:start,to:end}:null;
}
/** Reporting eligibility only: campaign start as returned by Direct Publish, never the last sync date or title. */
export const REPORT_CAMPAIGN_START='2026-11-01';
/** The merge dialog's primary-campaign list starts with the December 2026 campaign; earlier ones are not offered. */
export const REPORT_PRIMARY_PLAN_START='2026-12-01';
export function primaryReportPlans<T extends {from:string;name:string}>(plans:T[]):T[]{
  return plans.filter(p=>!p.from||p.from>=REPORT_PRIMARY_PLAN_START).sort((a,b)=>(a.from||'9999').localeCompare(b.from||'9999')||a.name.localeCompare(b.name));
}
export const REPORT_PROVIDERS=['meta','tiktok','snapchat','google','x','linkedin'] as const;
export const REPORT_PROVIDER_NAMES:Record<string,string>={meta:'ميتا (فيسبوك وإنستجرام)',tiktok:'تيك توك',snapchat:'سناب شات',google:'جوجل (Google Ads / YouTube)',x:'X',linkedin:'LinkedIn'};
export function reportStartDay(value:unknown):string {
  const s=typeof value==='string'?value:'';
  return /^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s?s:'';
}
type ReportPeriodEvidence={startDate?:string;endDate?:string;reportActivitySinceNovember?:boolean};
export function reportCampaignEligible(c:ReportPeriodEvidence){
  const start=reportStartDay(c.startDate),end=reportStartDay(c.endDate);
  return start>=REPORT_CAMPAIGN_START||Boolean(start&&end>=REPORT_CAMPAIGN_START)||c.reportActivitySinceNovember===true;
}
export function eligibleReportCampaigns<T extends ReportPeriodEvidence & {campaignName:string}>(rows:T[]):T[]{
  return rows.filter(reportCampaignEligible).sort((a,b)=>(b.startDate||'').localeCompare(a.startDate||'')||a.campaignName.localeCompare(b.campaignName));
}
export function automaticReportPeriod(rows:ReportPeriodEvidence[],today:string){
  if(!rows.length||rows.some(r=>!reportCampaignEligible(r))||!reportStartDay(today)||today<REPORT_CAMPAIGN_START)throw new Error('لا يوجد نشاط موثق للحملة من نوفمبر 2026.');
  if(rows.every(r=>reportStartDay(r.startDate)>today))throw new Error('الحملة لم تبدأ بعد.');
  return {from:REPORT_CAMPAIGN_START,to:today};
}
/** Non-overlapping inclusive windows for providers that limit a custom range to 365 days. */
export function reportDateWindows(from:string,to:string){
  const windows:Array<{from:string;to:string}>=[];
  const end=Date.parse(to),day=86400000;
  for(let start=Date.parse(from);start<=end;start+=365*day){windows.push({from:new Date(start).toISOString().slice(0,10),to:new Date(Math.min(end,start+364*day)).toISOString().slice(0,10)});}
  return windows;
}
export function combineReportMetricWindows(parts:ReportMetricResult[]):ReportMetricResult{
  if(parts.length===1)return parts[0];
  const entries=new Map<string,ReportMetricRow>();
  for(const part of parts)for(const r of part.rows)entries.set(reportKey(r.platform,r.groupId,r.adId),r);
  const rows=[...entries].map(([k,r])=>({...r,...sumMetrics(parts.map(p=>p.rows.find(x=>reportKey(x.platform,x.groupId,x.adId)===k)||emptyMetrics()))}));
  const incomplete=parts.some(p=>p.incomplete)||rows.some(r=>r.spend===null||r.interactions===null);
  return {key:parts[0]?.key||'',total:sumMetrics(parts.map(p=>p.total)),rows,incomplete,warnings:[...new Set(parts.flatMap(p=>p.warnings)),...(incomplete?['بعض تفاصيل الفترات غير متاحة؛ لم تُقدّر القيم الناقصة.']:[])]};
}

/** Explicit report-only exclusions requested by the operator. Never remove identities from the tracking catalog. */
export function hiddenReportCampaign(c:{platform:string;campaignName:string;campaignId:string}) {
  const name=c.campaignName.trim();
  return (c.platform==='meta'&&['MM_LITE_DEFAULT_AD_CAMPAIGN_GROUP','Traffic Campaign'].includes(name)) ||
    (c.platform==='snapchat'&&c.campaignId==='58095224-fa40-433d-8aa2-242763da23db');
}
