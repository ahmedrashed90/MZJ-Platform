/** Marketing > Reports. Canonical customer data is shared with CRM. */
import type {VercelRequest,VercelResponse} from '@vercel/node';
import {getSql} from '../_db.js';
import {requireUser} from '../_auth.js';
import {hasPermission} from '../_access-control.js';
import {reportOptions,reportStructure,reportBase,saudiDay} from '../_marketing-report-data.js';
import {saveReportMerge,deleteReportMerge} from '../_marketing-report-merges.js';
import {reportDateWindows,combineReportMetricWindows,emptyMetrics,fundingReportPeriod,REPORT_CAMPAIGN_START,type ReportCampaign,type ReportMetricResult} from '../../shared/marketing-unified-report.js';
import {metaUnifiedReportMetrics} from '../_direct-meta.js';
import {tiktokUnifiedReportMetrics} from '../_direct-tiktok-ads.js';
import {googleUnifiedReportMetrics} from '../_direct-google-ads.js';
import {windsorDirectEnabled,windsorUnifiedReportMetrics} from '../_direct-windsor-snapchat.js';
import {reportCrmLinkOptions,saveReportCrmLinks} from '../_marketing-report-crm-links.js';
import {withAdSyncDeadline} from '../_ad-sync-deadline.js';
import {windsorAdsUnifiedReportMetrics} from '../_direct-windsor-ads.js';
import {xAdsConnected,xUnifiedReportMetrics} from '../_direct-x-ads.js';
type Sql=ReturnType<typeof getSql>;
const str=(v:unknown)=>typeof v==='string'?v.trim():'';
async function campaignMetrics(sql:Sql,c:ReportCampaign,from:string,to:string):Promise<ReportMetricResult>{
  if(from>to)return {key:c.key,total:emptyMetrics(),rows:[],warnings:['فترة التمويل لم تبدأ ضمن نطاق التقرير.'],incomplete:true};
  try{
    return await withAdSyncDeadline(85_000,async()=>{
      const parts:ReportMetricResult[]=[];
      for(const range of reportDateWindows(from,to)){
        let data:Omit<ReportMetricResult,'key'>;
        if(c.provider==='meta')data=await metaUnifiedReportMetrics(sql,c.accountId,c.campaignId,range.from,range.to);
        else if(c.provider==='tiktok')data=await tiktokUnifiedReportMetrics(sql,c.accountId,c.campaignId,range.from,range.to,c.identities);
        else if(c.provider==='google')data=await googleUnifiedReportMetrics(sql,c.accountId,c.campaignId,range.from,range.to);
        else if(c.provider==='snapchat'&&windsorDirectEnabled())data=await windsorUnifiedReportMetrics(c.accountId,c.campaignId,range.from,range.to);
        else if(c.provider==='x'&&await xAdsConnected(sql)){try{data=await xUnifiedReportMetrics(sql,c.accountId,c.campaignId,range.from,range.to);}catch(directError){data=await windsorAdsUnifiedReportMetrics('x',c.accountId,c.campaignId,range.from,range.to);data.warnings=[...(data.warnings||[]),'تعذرت القراءة المباشرة من X؛ حُسبت الحملة من Windsor.ai (مصدر واحد، بدون جمع).'];}}
        else if(c.provider==='x'||c.provider==='linkedin')data=await windsorAdsUnifiedReportMetrics(c.provider,c.accountId,c.campaignId,range.from,range.to);
        else throw new Error('لا تتوفر إحصائيات من اتصال سناب الحالي');
        parts.push({key:c.key,...data,warnings:data.warnings.map(w=>`${c.name}: ${w}`)});
      }
      return combineReportMetricWindows(parts);
    });
  }catch{return {key:c.key,total:emptyMetrics(),rows:[],incomplete:true,warnings:[`تعذر جلب إحصائيات «${c.name}» من النشر المباشر للفترة؛ لم تُحسب كصفر.`]};}
}
export default async function handler(req:VercelRequest,res:VercelResponse){
  if(!['GET','POST'].includes(req.method||''))return res.status(405).json({ok:false,error:'الطريقة غير مدعومة'});
  const user=await requireUser(req,res);if(!user)return;
  if(!hasPermission(user,'marketing.campaign_reports.view')&&!hasPermission(user,'platform.superadmin'))return res.status(403).json({ok:false,error:'لا توجد صلاحية للتقارير'});
  res.setHeader('Cache-Control','private, no-store');
  const sql=getSql();
  try{
    if(req.method==='POST'){
      if(!hasPermission(user,'marketing.campaign.edit')&&!hasPermission(user,'platform.superadmin'))return res.status(403).json({ok:false,error:'لا توجد صلاحية لتعديل دمج الحملات'});
      const body=typeof req.body==='string'?JSON.parse(req.body):req.body||{};
      try{
        if(body.action==='save_merge')return res.status(200).json(await saveReportMerge(sql,{id:str(body.id),planId:str(body.planId),memberKeys:Array.isArray(body.memberKeys)?body.memberKeys.map(str):[]},user.id));
        if(body.action==='delete_merge')return res.status(200).json(await deleteReportMerge(sql,str(body.id)));
        if(body.action==='save_crm_links'){
          const target=str(body.target);if(!target||!Array.isArray(body.links))throw new Error('اختر حملة وروابط CRM صالحة.');
          const selection=(await reportOptions(sql)).selections.find(s=>s.id===target);
          if(!selection?.mergeId)throw new Error('ادمج الحملات الإعلانية مع الحملة المعتمدة أولًا.');
          const links=body.links.map((r:Record<string,unknown>)=>({campaignKey:str(r?.campaignKey),sourceKey:str(r?.sourceKey),campaignName:typeof r?.campaignName==='string'?r.campaignName:'',carName:typeof r?.carName==='string'?r.carName:null}));
          const period=fundingReportPeriod(selection,REPORT_CAMPAIGN_START,saudiDay());
          if(!period)throw new Error('لا توجد فترة تمويل بدأت ضمن نطاق التقرير.');
          return res.status(200).json(await saveReportCrmLinks(sql,'merge:'+selection.mergeId,links,user.id,period,selection.planId));
        }
        return res.status(400).json({ok:false,error:'عملية الدمج غير صالحة'});
      }catch(e){const message=e instanceof Error?e.message:'';return res.status(400).json({ok:false,error:/[\u0600-\u06ff]/.test(message)?message:'تعذر حفظ الدمج؛ تحقق من عدم تكرار الحملة أو نفّذ تهيئة الجداول.'});}
    }
    const mode=str(req.query.mode)||'options',target=str(req.query.target);
    if(mode==='options')return res.status(200).json(await reportOptions(sql));
    if(mode==='report')return res.status(200).json(await reportBase(sql,target));
    if(mode==='crm_links'){
      if(!hasPermission(user,'marketing.campaign.edit')&&!hasPermission(user,'platform.superadmin'))return res.status(403).json({ok:false,error:'لا توجد صلاحية لربط الحملات'});
      const selection=(await reportOptions(sql)).selections.find(s=>s.id===target);
          if(!selection?.mergeId)throw new Error('ادمج الحملات الإعلانية مع الحملة المعتمدة أولًا.');
      const period=fundingReportPeriod(selection,REPORT_CAMPAIGN_START,saudiDay());
      if(!period)throw new Error('لا توجد فترة تمويل بدأت ضمن نطاق التقرير.');
      return res.status(200).json(await reportCrmLinkOptions(sql,'merge:'+selection.mergeId,period));
    }
    if(mode==='metrics'){
      const s=await reportStructure(sql,target),c=s.campaigns.find(c=>c.key===str(req.query.key));
      if(!c)return res.status(400).json({ok:false,error:'الحملة ليست ضمن التقرير المحدد'});
      return res.status(200).json({ok:true,...await campaignMetrics(sql,c,s.from,s.to)});
    }
    return res.status(400).json({ok:false,error:'نوع التقرير غير صالح'});
  }catch(e){console.error('Unified marketing report read failed',e instanceof Error?e.message:'unknown');const message=e instanceof Error?e.message:'';return res.status(400).json({ok:false,error:/[\u0600-\u06ff]/.test(message)?message:'تعذر عرض التقرير. تحقق من بيانات الحملة واكتمال المزامنة الإعلانية.'});}
}
