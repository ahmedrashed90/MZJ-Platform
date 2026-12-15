/** GET-only. Shares Marketing's verified/manual attribution reader; never writes CRM. */
import type {VercelRequest,VercelResponse} from '@vercel/node';
import {getSql} from '../_db.js';
import {requireUser} from '../_auth.js';
import {hasPermission} from '../_access-control.js';
import {userScope} from '../_crm-utils.js';
import {loadCrmReportDataset} from './reports.js';
import {reportColumnOf} from '../_crm-report-customers.js';
import {readKpiEvaluationData,readSalesAgents} from './kpi.js';
import {businessDates,calculate,normalizeDetails,rowForKpiAgent} from '../../shared/crm-kpi-calculation.js';
import {trackingStart} from '../_forward-ad-tracking.js';
import {reportOptions,reportStructure,readReportCustomers,saudiDay} from '../_marketing-report-data.js';
import {fundingReportPeriod,type ReportSelection} from '../../shared/marketing-unified-report.js';
import {representativeReportPeriod,representativeSalesTarget,representativeQuality,summarizeRepresentativeCampaigns,summarizeRepresentativeSources,type RepresentativeAgent,type RepresentativeOptions,type RepresentativeReport} from '../../shared/crm-representative-campaign-report.js';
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
    const sql=getSql(),scope=userScope(user);
    // The same customers, sales and scope as the CRM representatives table.
    const data=await loadCrmReportDataset(user,{from,to,dashboardPeriod:'1'});
    // Every sales representative is listed, plus anyone else holding customers or sales in the period.
    const names=new Map<string,string>();
    for(const row of await readSalesAgents(sql,scope,scope.all&&!scope.branchRestricted))if(row.id&&row.full_name)names.set(String(row.id),String(row.full_name));
    for(const row of data.reportRows)if(row.current_assigned_to&&row.current_assigned_name&&!names.has(row.current_assigned_to))names.set(row.current_assigned_to,row.current_assigned_name);
    for(const fact of data.reportFacts)if(fact.assigned_to&&fact.assigned_name&&!names.has(fact.assigned_to))names.set(fact.assigned_to,fact.assigned_name);
    const agents=[...names].map(([id,name])=>({id,name})).sort((a,b)=>a.name.localeCompare(b.name,'ar'));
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
    // Campaign details stay tied to registration inside each campaign's funding period.
    const leadIds=data.leads.filter(r=>r.current_assigned_to===agent.id).map(r=>String(r.id));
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
    const sources=summarizeRepresentativeSources(
      data.reportRows.filter(r=>r.current_assigned_to===agent.id).map(r=>({sourceCode:r.source_code,column:reportColumnOf(r,data.notContactedStatuses)})),
      data.reportFacts.filter(f=>f.assigned_to===agent.id).map(f=>({sourceCode:f.source_code,quantity:f.quantity})),
    );
    const summary=summarizeRepresentativeCampaigns(records);
    const overall=sources.overallCustomers;
    const salesTarget=representativeSalesTarget(from,to);
    const result:RepresentativeReport={ok:true,agent,from,to,campaigns:selected.map(publicOption),...summary,...sources,
      // Campaigns without results for this representative are left out.
      details:summary.details.filter(c=>c.total.customers>0),
      // The representative's quality is customers sold / the monthly target (20 cars per month), over the whole period.
      quality:representativeQuality(overall.sold,salesTarget),salesTarget,
      kpiRate};
    return res.status(200).json(result);
  }catch(e){const message=e instanceof Error?e.message:'';console.error('Representative campaign report read failed',message);return res.status(400).json({ok:false,error:/[\u0600-\u06ff]/.test(message)?message:'تعذر قراءة تقرير المندوب. أعد المحاولة.'});}
}
