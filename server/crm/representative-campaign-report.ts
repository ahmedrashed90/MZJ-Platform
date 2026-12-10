/** GET-only. Shares Marketing's verified/manual attribution reader; never writes CRM. */
import type {VercelRequest,VercelResponse} from '@vercel/node';
import {getSql} from '../_db.js';
import {requireUser} from '../_auth.js';
import {hasPermission} from '../_access-control.js';
import {crmLeadScopeSql,userScope} from '../_crm-utils.js';
import {trackingStart} from '../_forward-ad-tracking.js';
import {reportOptions,reportStructure,readReportCustomers,saudiDay,type ReportCustomerStructure} from '../_marketing-report-data.js';
import {REPORT_CAMPAIGN_START,reportStartDay,type RawReportCustomer,type ReportSelection} from '../../shared/marketing-unified-report.js';
import {WEBSITE_REPORT_TARGET} from '../../shared/marketing-report-crm-links.js';
import {representativeReportPeriod,summarizeRepresentativeCustomers,type RepresentativeAgent,type RepresentativeOptions,type RepresentativeReport} from '../../shared/crm-representative-campaign-report.js';
type Sql=ReturnType<typeof getSql>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str=(v:unknown)=>typeof v==='string'?v.trim():'';
const publicOption=(s:ReportSelection)=>({id:s.id,name:s.name,detail:s.detail});
/** Options need campaign membership only, not expensive product or ad-level projection. */
function optionsStructure(s:ReportSelection,options:Awaited<ReturnType<typeof reportOptions>>,to:string):ReportCustomerStructure{
  const selected=s.id===WEBSITE_REPORT_TARGET?[]:s.kind==='merged'?(options.merges.find(m=>'merge:'+m.id===s.id)?.memberKeys||[]):[s.id.slice(3)];
  return {plan:{id:s.id,name:s.name,planNo:'',from:REPORT_CAMPAIGN_START,to,products:0},to,campaigns:options.catalog.filter(c=>selected.includes(c.key)).map(c=>({key:c.key,provider:c.platform,accountId:c.accountId,campaignId:c.campaignId,name:c.campaignName,objective:c.objective,platform:c.platform,identities:[]}))};
}
async function collect<T,R>(items:T[],run:(item:T)=>Promise<R>){const results:R[]=[];for(let i=0;i<items.length;i+=3)results.push(...await Promise.all(items.slice(i,i+3).map(run)));return results;}
export default async function handler(req:VercelRequest,res:VercelResponse){
  if(req.method!=='GET')return res.status(405).json({ok:false,error:'القراءة فقط'});
  const user=await requireUser(req,res);if(!user)return;
  if(!hasPermission(user,'crm.reports.view')&&!hasPermission(user,'platform.superadmin'))return res.status(403).json({ok:false,error:'لا توجد صلاحية للتقارير'});
  res.setHeader('Cache-Control','private, no-store');
  try{
    const today=saudiDay(),from=str(req.query.from),to=str(req.query.to);
    representativeReportPeriod(from,to,today);
    const mode=str(req.query.mode)||'options';if(!['options','report'].includes(mode))throw new Error('نوع التقرير غير صالح.');
    const sql=getSql(),scope=crmLeadScopeSql(sql,userScope(user));
    // Current assignee and registration date, as in CRM Database. The scoped IDs are the
    // only leads the shared readers are allowed to return for a CRM representative report.
    const cohort=await sql<{leadId:string;agentId:string|null;name:string|null}[]>`select l.id::text as "leadId",l.assigned_to::text as "agentId",u.full_name as name
      from crm.leads l left join core.users u on u.id=l.assigned_to
      where not l.is_deleted and ${scope}
      and (coalesce(l.registered_at,l.created_at) at time zone 'Asia/Riyadh')::date between ${from}::date and ${to}::date`;
    const agents=[...new Map(cohort.filter(r=>r.agentId&&r.name).map(r=>[r.agentId!,{id:r.agentId!,name:r.name!}])).values()].sort((a,b)=>a.name.localeCompare(b.name,'ar'));
    const [options,start]=await Promise.all([reportOptions(sql),trackingStart(sql)]);
    // Exclude future-only campaigns; eligibility and hidden/merged options are exactly Marketing's.
    const available=options.selections.filter(s=>{const c=optionsStructure(s,options,to).campaigns;return !c.length||c.some(x=>{const date=reportStartDay(options.catalog.find(row=>row.key===x.key)?.startDate);return !date||date<=today;});});
    if(mode==='options'){
      const leadIds=cohort.map(r=>r.leadId);
      const populated=await collect(available,async s=>({s,has:(await readReportCustomers(sql,s.id,optionsStructure(s,options,to),start,leadIds)).customers.length>0}));
      const result:RepresentativeOptions={ok:true,users:agents,campaigns:populated.filter(r=>r.has).map(r=>publicOption(r.s)),from,to};return res.status(200).json(result);
    }
    const agentId=str(req.query.agent),agent=agents.find(a=>a.id===agentId);
    if(!uuid.test(agentId)||!agent)throw new Error('اختر مندوبًا متاحًا خلال الفترة المحددة.');
    // JSON-encoded selection (campaign keys themselves contain commas).
    let requested:unknown;try{requested=JSON.parse(str(req.query.targets));}catch{throw new Error('اختر الحملات المطلوبة.');}
    if(!Array.isArray(requested)||!requested.length||requested.length>30||requested.some(v=>typeof v!=='string')||new Set(requested).size!==requested.length)throw new Error('اختر من حملة واحدة إلى 30 حملة دون تكرار.');
    const selected=available.filter(s=>(requested as string[]).includes(s.id));if(selected.length!==requested.length)throw new Error('إحدى الحملات غير متاحة؛ أعد تحميل قائمة الحملات.');
    const leadIds=cohort.filter(r=>r.agentId===agent.id).map(r=>r.leadId);
    const records=await collect(selected,async s=>{const structure=await reportStructure(sql,s.id,options);return (await readReportCustomers(sql,s.id,structure,start,leadIds)).customers;});
    // Dedupe across selected campaigns before platform and overall rollups.
    const result:RepresentativeReport={ok:true,agent,from,to,campaigns:selected.map(publicOption),...summarizeRepresentativeCustomers(records.flat())};
    return res.status(200).json(result);
  }catch(e){const message=e instanceof Error?e.message:'';console.error('Representative campaign report read failed',message);return res.status(400).json({ok:false,error:/[\u0600-\u06ff]/.test(message)?message:'تعذر قراءة تقرير المندوب. أعد المحاولة.'});}
}
