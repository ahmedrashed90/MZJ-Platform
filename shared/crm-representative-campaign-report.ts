/** Same reporting identity and status rules as Marketing, with a scoped registration period. */
import {aggregateReportCustomers,selectReportCustomers,sumStats,emptyStat,reportPlatformLabels,REPORT_CAMPAIGN_START,reportStartDay,type RawReportCustomer,type ReportStat} from './marketing-unified-report.js';
export type RepresentativeCampaignOption={id:string;name:string;detail:string;from?:string;to?:string;linked?:boolean};
export type RepresentativeAgent={id:string;name:string};
export type RepresentativeOptions={ok:true;users:RepresentativeAgent[];campaigns:RepresentativeCampaignOption[];from:string;to:string};
export type RepresentativeReport={ok:true;agent:RepresentativeAgent;from:string;to:string;campaigns:RepresentativeCampaignOption[];total:ReportStat;platforms:Array<ReportStat&{platform:string;label:string}>;quality:number|null;overallCustomers:ReportStat;branchCustomers:ReportStat;marketingCustomers:ReportStat;campaignCustomers:ReportStat;kpiRate:number|null;details:RepresentativeCampaignDetail[]};
export type RepresentativeCampaignDetail=RepresentativeCampaignOption & ReturnType<typeof summarizeRepresentativeCustomers>;
export function representativeReportPeriod(from:string,to:string,today:string){
  if(!reportStartDay(from)||!reportStartDay(to)||from<REPORT_CAMPAIGN_START||to<from||to>today)throw new Error('اختر فترة صحيحة من 1 نوفمبر 2026 حتى اليوم.');
  return {from,to};
}
export function representativePlatformLabel(platform:string){return reportPlatformLabels[platform]||platform.replace(/^crm:(?:code|name):/,'');}
export function summarizeRepresentativeCustomers(customers:RawReportCustomer[]){
  const crm=aggregateReportCustomers(customers);
  const total=sumStats(crm);
  const order=['facebook','instagram','tiktok','snapchat','google','youtube','google_mixed','website','whatsapp','meta'];
  const platforms=[...new Set(crm.map(r=>r.platform))].map(platform=>({platform,label:representativePlatformLabel(platform),...sumStats(crm.filter(r=>r.platform===platform))})).sort((a,b)=>{const rank=(p:string)=>order.indexOf(p)<0?order.length:order.indexOf(p);return rank(a.platform)-rank(b.platform)||a.label.localeCompare(b.label,'ar');});
  return {total,platforms,quality:total.customers?100*total.sold/total.customers:null};
}

/** Assign a duplicate customer to its canonical acquisition once, then reconcile every campaign detail to the overall count. */
export function summarizeRepresentativeCampaigns(records:Array<{campaign:RepresentativeCampaignOption;customers:RawReportCustomer[]}>){
  const winners=new Set(selectReportCustomers(records.flatMap(r=>r.customers)));
  const consumed=new Set<string>();
  const details=records.map(r=>({...r.campaign,...summarizeRepresentativeCustomers(r.customers.filter(c=>{
    if(!winners.has(c)||consumed.has(c.leadId))return false;
    consumed.add(c.leadId);return true;
  }))}));
  return {...summarizeRepresentativeCustomers([...winners]),details};
}

/** Mutually exclusive CRM source subtotals for the entire representative period.
 * These are independent of selected advertising campaigns and verified attribution. */
export const REPRESENTATIVE_BRANCH_SOURCES = ['branch','friend','next_erp'] as const;
export const REPRESENTATIVE_MARKETING_SOURCES = ['whatsapp','installment_calculator','haraj','open_market','other_website','tiktok','instagram','facebook'] as const;
export const REPRESENTATIVE_CAMPAIGN_SOURCES = ['tiktok_lead','snapchat_lead','meta_lead','website'] as const;
const branchSourceCodes = new Set<string>(REPRESENTATIVE_BRANCH_SOURCES);
const marketingSourceCodes = new Set<string>(REPRESENTATIVE_MARKETING_SOURCES);
const campaignSourceCodes = new Set<string>(REPRESENTATIVE_CAMPAIGN_SOURCES);
export function summarizeRepresentativeSources(rows:ReadonlyArray<{leadId:string;sourceCode:string|null;status:string|null}>) {
  const overallCustomers=emptyStat(),branchCustomers=emptyStat(),marketingCustomers=emptyStat(),campaignCustomers=emptyStat(),seen=new Set<string>();
  const count=(stat:ReportStat,status:string|null)=>{
    stat.customers++;
    if(status==='تم البيع')stat.sold++;else if(status==='غير مؤهل')stat.unqualified++;else stat.qualified++;
  };
  for(const row of rows){
    if(!row.leadId||seen.has(row.leadId))continue;
    seen.add(row.leadId);
    const code=String(row.sourceCode||'').trim().toLowerCase();
    const stat=branchSourceCodes.has(code)?branchCustomers:marketingSourceCodes.has(code)?marketingCustomers:campaignSourceCodes.has(code)?campaignCustomers:null;
    // The period-wide total includes every distinct scoped CRM customer, even
    // with an unlisted source, and is independent of selected campaign IDs.
    count(overallCustomers,row.status);
    if(stat)count(stat,row.status);
  }
  return {overallCustomers,branchCustomers,marketingCustomers,campaignCustomers};
}
