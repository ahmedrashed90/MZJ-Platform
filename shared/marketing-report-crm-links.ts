import { reportKey, reportPlatform, type ReportCampaign, type RawReportCustomer } from './marketing-unified-report.js';

/** A reporting alias is an exact CRM tuple. Null carName identifies an old, unconfirmed pair. */
export type LegacyCrmOption = {sourceKey:string;sourceName:string;campaignName:string;carName:string;customers:number;totalCustomers:number;platform:string;provider:string;occupied:boolean};
export type LegacyCrmLink = {campaignKey:string;sourceKey:string;campaignName:string;carName:string|null};
export type LegacyCrmLinksPayload = {ok:true;ready:boolean;options:LegacyCrmOption[];links:LegacyCrmLink[]};
export type LegacyCrmRow = {leadId:string;sourceKey:string;sourceName?:string;campaignName:string;carName:string;occurredAt:string;status:string|null};
export const WEBSITE_REPORT_TARGET='crm:website';
export const WEBSITE_REPORT_NAME='حمله تسجيل ليدز مباشر من الموقع 11-2026';
export const isWebsiteGoogleReportName=(name:string)=>[WEBSITE_REPORT_NAME,'حمله تسجيل ليدز مباشر من الموقع 2026-11'].includes(name.trim());
export const WEBSITE_REPORT_KEY=reportKey('website','crm','website');
export const legacyAliasKey=(sourceKey:string,campaignName:string,carName:string|null)=>JSON.stringify([sourceKey,campaignName,carName]);
export function legacySourcePlatform(sourceKey:string,sourceName='',campaignName=''):string {
  const source=sourceKey.slice(sourceKey.indexOf(':')+1).trim();
  if (/^website(?:_lead)?$/i.test(source)||/^(?:website|الموقع الإلكتروني|الموقع الالكتروني|الموقع)$/i.test(sourceName||source)) return 'website';
  if (/whatsapp|واتساب|واتس\s*اب/i.test(source+' '+sourceName)) return 'whatsapp';
  const platform=reportPlatform(source,sourceName);
  // Old Meta Lead exports place the placement, not the ad campaign, in campaign_name.
  if(platform==='meta'){
    const name=campaignName.trim();
    if(/^(?:facebook|فيس\s*بوك)$/i.test(name))return 'facebook';
    if(/^(?:instagram|[اإ]نست[غج]رام)$/i.test(name))return 'instagram';
  }
  return platform==='unknown'?'crm:'+sourceKey:platform;
}
export function legacySourceProvider(platform:string):string {
  return ['facebook','instagram','meta'].includes(platform)?'meta':platform==='youtube'?'google':platform;
}
/** Anchor is a storage member only, not evidence of an ad or placement. */
export function legacyAnchor<T extends Pick<ReportCampaign,'key'|'provider'>>(campaigns:T[],platform:string,primaryKey?:string){
  return campaigns.find(c=>c.key===primaryKey&&c.provider===legacySourceProvider(platform))||campaigns.find(c=>c.provider===legacySourceProvider(platform))||campaigns.find(c=>c.key===primaryKey)||campaigns[0];
}
export function validateLegacyCrmLinks(links:LegacyCrmLink[],campaigns:Pick<ReportCampaign,'key'|'provider'>[],options:LegacyCrmOption[],existing:LegacyCrmLink[],primaryKey?:string):LegacyCrmLink[] {
  if(!Array.isArray(links)||links.length>500)throw new Error('عدد روابط CRM غير صالح.');
  const seen=new Set<string>();
  return links.map(link=>{
    if(!link.sourceKey||link.sourceKey.length>300||typeof link.campaignName!=='string'||link.campaignName.length>2000||(link.carName!==null&&(typeof link.carName!=='string'||link.carName.length>2000)))throw new Error('اختيار المصدر أو اسم الحملة أو اسم السيارة غير صالح.');
    const alias=legacyAliasKey(link.sourceKey,link.campaignName,link.carName);
    if(seen.has(alias))throw new Error('لا يمكن تكرار نفس المصدر واسم الحملة واسم السيارة.');seen.add(alias);
    const option=options.find(o=>legacyAliasKey(o.sourceKey,o.campaignName,o.carName)===alias);
    const saved=existing.find(e=>legacyAliasKey(e.sourceKey,e.campaignName,e.carName)===alias);
    if(option?.occupied)throw new Error('هذا الاختيار مرتبط بتقرير آخر.');
    if(!option&&!saved)throw new Error('الاختيار غير موجود في بيانات CRM.');
    // Old ambiguous pairs are retained for review, never used to count customers.
    if(link.carName===null&&!saved)throw new Error('حدد اسم السيارة لتأكيد الربط.');
    const platform=option?.platform||legacySourcePlatform(link.sourceKey,'',link.campaignName);
    const anchor=campaigns.find(c=>c.key===saved?.campaignKey)||legacyAnchor(campaigns,platform,primaryKey);
    if(!anchor)throw new Error('الحملة غير موجودة.');
    if(anchor.key===WEBSITE_REPORT_KEY&&platform!=='website')throw new Error('تقرير الموقع مخصص لمصدر Website فقط.');
    return {...link,campaignKey:anchor.key};
  });
}
export function legacyReportCustomers(rows:LegacyCrmRow[],links:LegacyCrmLink[],campaigns:ReportCampaign[],primaryKey?:string):RawReportCustomer[]{
  const mapping=new Map(links.filter(l=>l.carName!==null).map(l=>[legacyAliasKey(l.sourceKey,l.campaignName,l.carName),l]));
  return rows.flatMap(r=>{
    const link=mapping.get(legacyAliasKey(r.sourceKey,r.campaignName,r.carName));if(!link)return [];
    const platform=legacySourcePlatform(r.sourceKey,r.sourceName,r.campaignName);
    const c=legacyAnchor(campaigns,platform,link.campaignKey||primaryKey);if(!c)return [];
    // Explicitly linked Website form of the named Google Ads campaign belongs to Google in reports only.
    const reportPlacement=platform==='website'&&c.provider==='google'&&isWebsiteGoogleReportName(c.name)?'google':platform;
    return [{leadId:r.leadId,requestId:'',occurredAt:r.occurredAt,eventKey:`legacy:${r.leadId}`,key:c.key,platform:reportPlacement,groupId:'',adId:'',status:r.status,legacy:true}];
  });
}
