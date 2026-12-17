/** Same reporting identity and status rules as Marketing, with a scoped registration period. */
import {aggregateReportCustomers,selectReportCustomers,sumStats,emptyStat,reportPlatformLabels,REPORT_CAMPAIGN_START,reportStartDay,type RawReportCustomer,type ReportStat} from './marketing-unified-report.js';
export type RepresentativeCampaignOption={id:string;name:string;detail:string;from?:string;to?:string;linked?:boolean};
export type RepresentativeAgent={id:string;name:string};
export type RepresentativeOptions={ok:true;users:RepresentativeAgent[];campaigns:RepresentativeCampaignOption[];from:string;to:string};
export type RepresentativeReport={ok:true;agent:RepresentativeAgent;from:string;to:string;campaigns:RepresentativeCampaignOption[];total:ReportStat;platforms:Array<ReportStat&{platform:string;label:string}>;quality:number|null;salesTarget:number;overallCustomers:RepresentativeStat;branchCustomers:RepresentativeStat;marketingCustomers:RepresentativeStat;campaignCustomers:RepresentativeStat;kpiRate:number|null;details:RepresentativeCampaignDetail[]};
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

export type RepresentativeStat = ReportStat & { buyers: number; notContacted: number; noAnswer: number };
export type RepresentativeColumn = 'bought' | 'notQualified' | 'qualified' | 'notContacted' | 'noAnswer';

/** Every source belongs to exactly one box, so the three boxes add up to the total. */
export const REPRESENTATIVE_BRANCH_SOURCES = ['branch','friend','next_erp'] as const;
export const REPRESENTATIVE_CAMPAIGN_SOURCES = ['tiktok_lead','snapchat_lead','meta_lead','instagram_lead','facebook_lead','website'] as const;
const branchSourceCodes = new Set<string>(REPRESENTATIVE_BRANCH_SOURCES);
const campaignSourceCodes = new Set<string>(REPRESENTATIVE_CAMPAIGN_SOURCES);

/**
 * The representative's period, from the same customers and sale transactions as
 * the CRM representatives table, independent of the selected campaigns.
 * "تم البيع" counts vehicles; `buyers` counts the customers who bought them.
 */
export function summarizeRepresentativeSources(
  customers: ReadonlyArray<{ sourceCode: string | null; column: RepresentativeColumn }>,
  sales: ReadonlyArray<{ sourceCode: string | null; quantity: number }>,
) {
  const stat = (): RepresentativeStat => ({ ...emptyStat(), buyers: 0, notContacted: 0, noAnswer: 0 });
  const overallCustomers = stat(), branchCustomers = stat(), marketingCustomers = stat(), campaignCustomers = stat();
  const box = (sourceCode: string | null) => {
    const code = String(sourceCode || '').trim().toLowerCase();
    return branchSourceCodes.has(code) ? branchCustomers : campaignSourceCodes.has(code) ? campaignCustomers : marketingCustomers;
  };
  for (const customer of customers) {
    for (const target of [overallCustomers, box(customer.sourceCode)]) {
      target.customers++;
      if (customer.column === 'bought') target.buyers++;
      else if (customer.column === 'notQualified') target.unqualified++;
      else target[customer.column]++;
    }
  }
  for (const sale of sales) {
    const quantity = Math.max(1, Number(sale.quantity || 1));
    overallCustomers.sold += quantity;
    box(sale.sourceCode).sold += quantity;
  }
  return { overallCustomers, branchCustomers, marketingCustomers, campaignCustomers };
}

/** Monthly sales target per representative (cars). The report is monthly: every calendar month touched by the period counts in full. */
export const REPRESENTATIVE_MONTHLY_TARGET=20;
export function representativeSalesTarget(from:string,to:string){
  const [fy,fm]=from.split('-').map(Number),[ty,tm]=to.split('-').map(Number);
  const months=(ty-fy)*12+(tm-fm)+1;
  return months>0?months*REPRESENTATIVE_MONTHLY_TARGET:REPRESENTATIVE_MONTHLY_TARGET;
}
/** Quality = customers sold / monthly target (20 cars per month). Not capped: above 100% is «ممتاز». */
export function representativeQuality(sold:number,target:number){return target>0?100*sold/target:null;}
export type RepresentativeGrade={label:string;tone:'unfit'|'weak'|'acceptable'|'good'|'very-good'|'excellent'};
export function representativeGrade(quality:number|null):RepresentativeGrade|null{
  if(quality===null)return null;
  if(quality<50)return {label:'غير مناسب',tone:'unfit'};
  if(quality<60)return {label:'ضعيف',tone:'weak'};
  if(quality<80)return {label:'مقبول',tone:'acceptable'};
  if(quality<90)return {label:'جيد',tone:'good'};
  if(quality<100)return {label:'جيد جدًا',tone:'very-good'};
  return {label:'ممتاز',tone:'excellent'};
}
