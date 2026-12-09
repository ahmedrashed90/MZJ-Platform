import { reportKey, reportPlatform, type ReportCampaign, type RawReportCustomer } from './marketing-unified-report.js';

/** An exact pair from CRM, not an ad name guess. */
export type LegacyCrmOption = { sourceKey:string; sourceName:string; campaignName:string; customers:number; platform:string; provider:string; occupied:boolean };
export type LegacyCrmLink = { campaignKey:string; sourceKey:string; campaignName:string };
export type LegacyCrmLinksPayload = { ok:true; ready:boolean; options:LegacyCrmOption[]; links:LegacyCrmLink[] };
export type LegacyCrmRow = { leadId:string; sourceKey:string; campaignName:string; occurredAt:string; status:string|null };
export const legacyAliasKey=(sourceKey:string,campaignName:string)=>reportKey(sourceKey,campaignName);
export function legacySourcePlatform(sourceKey:string):string {
  const source=sourceKey.slice(sourceKey.indexOf(':')+1);
  // Website is explicitly selected by the user for Google; never infer a website ad automatically.
  if (/^website$/i.test(source)||source==='الموقع الإلكتروني'||source==='الموقع الالكتروني') return 'google';
  return reportPlatform(source);
}
export function legacySourceProvider(platform:string):string {
  return ['facebook','instagram','meta'].includes(platform)?'meta':platform==='youtube'?'google':platform;
}
export function validateLegacyCrmLinks(links:LegacyCrmLink[],campaigns:Pick<ReportCampaign,'key'|'provider'>[],options:LegacyCrmOption[],existing:LegacyCrmLink[]):LegacyCrmLink[] {
  if(!Array.isArray(links)||links.length>500)throw new Error('عدد روابط CRM غير صالح.');
  const seen=new Set<string>();
  for(const link of links){
    const alias=legacyAliasKey(link.sourceKey,link.campaignName),campaign=campaigns.find(c=>c.key===link.campaignKey);
    if(!campaign||!link.sourceKey||!link.campaignName||link.sourceKey.length>300||link.campaignName.length>2000)throw new Error('اختيار الحملة أو مصدر CRM غير صالح.');
    if(seen.has(alias))throw new Error('لا يمكن تكرار اسم الحملة والمصدر في CRM.');seen.add(alias);
    if(legacySourceProvider(legacySourcePlatform(link.sourceKey))!==campaign.provider)throw new Error('مصدر CRM لا يتوافق مع المنصة الإعلانية.');
    const option=options.find(o=>o.sourceKey===link.sourceKey&&o.campaignName===link.campaignName);
    if(option?.occupied)throw new Error('اسم الحملة والمصدر مرتبطان بتقرير آخر.');
    if(!option&&!existing.some(e=>e.sourceKey===link.sourceKey&&e.campaignName===link.campaignName&&e.campaignKey===link.campaignKey))throw new Error('اسم الحملة والمصدر غير موجودين في قائمة CRM.');
  }
  return links;
}
export function legacyReportCustomers(rows:LegacyCrmRow[],links:LegacyCrmLink[],campaigns:ReportCampaign[]):RawReportCustomer[]{
  const mapping=new Map(links.map(l=>[legacyAliasKey(l.sourceKey,l.campaignName),l]));
  return rows.flatMap(r=>{
    const link=mapping.get(legacyAliasKey(r.sourceKey,r.campaignName));
    const c=link&&campaigns.find(c=>c.key===link.campaignKey);if(!c)return [];
    const source=legacySourcePlatform(r.sourceKey);if(legacySourceProvider(source)!==c.provider)return [];
    return [{leadId:r.leadId,requestId:'',occurredAt:r.occurredAt,eventKey:`legacy:${r.leadId}`,key:c.key,platform:c.provider==='meta'?source:c.platform,groupId:'',adId:'',status:r.status,legacy:true}];
  });
}
