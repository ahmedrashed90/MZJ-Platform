/** GET-only. Shares Marketing's verified/manual attribution reader; never writes CRM. */
import type {VercelRequest,VercelResponse} from '@vercel/node';
import {getSql} from '../_db.js';
import {requireUser} from '../_auth.js';
import {hasPermission} from '../_access-control.js';
import {crmLeadScopeSql,userScope} from '../_crm-utils.js';
import {readKpiEvaluationData} from './kpi.js';
import {businessDates,calculate,normalizeDetails,rowForKpiAgent} from '../../shared/crm-kpi-calculation.js';
import {trackingStart} from '../_forward-ad-tracking.js';
import {reportOptions,reportStructure,readReportCustomers,saudiDay} from '../_marketing-report-data.js';
import {fundingReportPeriod,type ReportSelection} from '../../shared/marketing-unified-report.js';
import {representativeReportPeriod,summarizeRepresentativeCampaigns,summarizeRepresentativeSources,type RepresentativeAgent,type RepresentativeOptions,type RepresentativeReport} from '../../shared/crm-representative-campaign-report.js';
type Sql=ReturnType<typeof getSql>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str=(v:unknown)=>typeof v==='string'?v.trim():'';
const publicOption=(s:ReportSelection)=>({id:s.id,name:s.name,detail:s.detail,from:s.from,to:s.to,linked:Boolean(s.mergeId)});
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
    const cohort=await sql<{leadId:string;agentId:string|null;name:string|null;sourceCode:string|null;status:string|null}[]>`select l.id::text as "leadId",l.assigned_to::text as "agentId",u.full_name as name,l.source_code as "sourceCode",l.status_label as status
      from crm.leads l left join core.users u on u.id=l.assigned_to
      where not l.is_deleted and ${scope}
      and (coalesce(l.registered_at,l.created_at) at time zone 'Asia/Riyadh')::date between ${from}::date and ${to}::date`;
    const agents=[...new Map(cohort.filter(r=>r.agentId&&r.name).map(r=>[r.agentId!,{id:r.agentId!,name:r.name!}])).values()].sort((a,b)=>a.name.localeCompare(b.name,'ar'));
    const [options,start]=await Promise.all([reportOptions(sql),trackingStart(sql)]);
    if(!options.mergeReady)throw new Error('نفّذ تهيئة الحملات المعتمدة للتقارير أولًا.');
    const available=options.selections.filter(s=>fundingReportPeriod(s,from,to)!==null);
    if(mode==='options'){
      const result:RepresentativeOptions={ok:true,users:agents,campaigns:available.map(publicOption),from,to};return res.status(200).json(result);
    }
    const agentId=str(req.query.agent),agent=agents.find(a=>a.id===agentId);
    if(!uuid.test(agentId)||!agent)throw new Error('اختر مندوبًا متاحًا خلال الفترة المحددة.');
    // JSON-encoded selection (campaign keys themselves contain commas).
    let requested:unknown;const targetQuery=str(req.query.targets);
    try{requested=targetQuery==='all'?available.map(s=>s.id):JSON.parse(targetQuery);}catch{throw new Error('اختر الحملات المطلوبة.');}
    if(!Array.isArray(requested)||requested.some(v=>typeof v!=='string')||new Set(requested).size!==requested.length)throw new Error('اختر الحملات دون تكرار.');
    const selected=available.filter(s=>(requested as string[]).includes(s.id));if(selected.length!==requested.length)throw new Error('إحدى الحملات غير متاحة؛ أعد تحميل قائمة الحملات.');
    const agentCohort=cohort.filter(r=>r.agentId===agent.id);
    const leadIds=agentCohort.map(r=>r.leadId);
    const records=await collect(selected,async s=>{const structure=await reportStructure(sql,s.id,options);const period=fundingReportPeriod(s,from,to)!;return {campaign:{...publicOption(s),...period},customers:(await readReportCustomers(sql,s.id,{...structure,...period},start,leadIds)).customers};});
    let kpiRate:number|null=null;
    // Do not expose KPI to a user who cannot view the original KPI page.
    if(hasPermission(user,'crm.kpi.view')||hasPermission(user,'platform.superadmin')){
      try{
        const kpi=await readKpiEvaluationData(sql,user,from,to,agent.id,'');
        const kpiAgent=kpi.agents.find(a=>a.id===agent.id);
        const evaluation=kpiAgent?rowForKpiAgent(kpi.rows,kpiAgent):undefined;
        if(evaluation)kpiRate=Math.round(calculate(normalizeDetails(evaluation.details,businessDates(from,to).length)).finalRate);
      }catch{console.warn('Representative report: KPI read unavailable');}
    }
    const result:RepresentativeReport={ok:true,agent,from,to,campaigns:selected.map(publicOption),...summarizeRepresentativeCampaigns(records),...summarizeRepresentativeSources(agentCohort),kpiRate};
    return res.status(200).json(result);
  }catch(e){const message=e instanceof Error?e.message:'';console.error('Representative campaign report read failed',message);return res.status(400).json({ok:false,error:/[\u0600-\u06ff]/.test(message)?message:'تعذر قراءة تقرير المندوب. أعد المحاولة.'});}
}
