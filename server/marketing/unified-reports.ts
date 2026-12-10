/** Marketing > Reports. Verified Direct Publish campaigns only; product links
 * enrich the report, never act as selectable campaigns. No CRM backfill. */
import type {VercelRequest,VercelResponse} from '@vercel/node';
import {getSql} from '../_db.js';
import {requireUser} from '../_auth.js';
import {hasPermission} from '../_access-control.js';
import {marketingStrategyCampaignCreativeLinksReady,marketingStrategyCampaignAdGroupLinksReady} from '../_marketing-workflow-schema.js';
import {trackingId,trackingProvider,trackingStart} from '../_forward-ad-tracking.js';
import {projectPublishCatalog} from '../_publish-campaign-catalog.js';
import {listReportCatalog} from '../_marketing-report-catalog.js';
import {WEBSITE_REPORT_TARGET,WEBSITE_REPORT_KEY,WEBSITE_REPORT_NAME} from '../../shared/marketing-report-crm-links.js';
import {listReportMerges,reportMergesReady,saveReportMerge,deleteReportMerge} from '../_marketing-report-merges.js';
import {aggregateReportCustomers,automaticReportPeriod,eligibleReportCampaigns,reportStartDay,reportDateWindows,combineReportMetricWindows,emptyMetrics,reportKey,reportPlatform,REPORT_CAMPAIGN_START,REPORT_PROVIDER_NAMES,type ReportBase,type ReportPlan,type ReportProduct,type ReportCampaign,type ReportMetricResult,type RawReportCustomer,type ReportSelection} from '../../shared/marketing-unified-report.js';
import {metaUnifiedReportMetrics} from '../_direct-meta.js';
import {tiktokUnifiedReportMetrics} from '../_direct-tiktok-ads.js';
import {googleUnifiedReportMetrics} from '../_direct-google-ads.js';
import {windsorDirectEnabled,windsorUnifiedReportMetrics} from '../_direct-windsor-snapchat.js';
import {reportCrmLinksReady,reportCrmLinkOptions,saveReportCrmLinks,readLegacyReportCustomers} from '../_marketing-report-crm-links.js';
import {withAdSyncDeadline} from '../_ad-sync-deadline.js';

type Sql=ReturnType<typeof getSql>;
const str=(v:unknown)=>typeof v==='string'?v.trim():'';
const saudiDay=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
type Line={lineId:string;productId:string;name:string;platformCode:string;platformName:string;provider:string;accountId:string;campaignId:string;groupId:string;adId:string};
type Catalog={provider:string;account_id:string;campaign_id:string;campaign_name:string;group_id:string;group_name:string;ad_id:string;ad_name:string;creative_id:string;objective:string;group_conflict:boolean;ad_conflict:boolean};
async function reportOptions(sql:Sql){
  const [all,merges,mergeReady,crmLinksReady]=await Promise.all([listReportCatalog(sql),listReportMerges(sql),reportMergesReady(sql),reportCrmLinksReady(sql)]);
  const catalog=eligibleReportCampaigns(all.rows),byKey=new Map(catalog.map(c=>[c.key,c]));
  const eligibleMerges=merges.filter(g=>g.memberKeys.every(k=>byKey.has(k))&&byKey.has(g.primaryKey));
  const occupied=new Set(merges.flatMap(g=>g.memberKeys));
  const selections:ReportSelection[]=[...eligibleMerges.map(g=>({id:'merge:'+g.id,name:g.name,kind:'merged' as const,detail:`${g.memberKeys.length} منصات إعلانية`})),
    ...catalog.filter(c=>!occupied.has(c.key)).map(c=>({id:'ad:'+c.key,name:c.campaignName,kind:'campaign' as const,detail:REPORT_PROVIDER_NAMES[c.platform]||c.platformName,provider:c.platform}))];
  selections.push({id:WEBSITE_REPORT_TARGET,name:WEBSITE_REPORT_NAME,kind:'campaign',detail:'CRM · Website',provider:'website'});
  return {ok:true as const,selections,catalog,merges,mergeReady,crmLinksReady,undatedCount:all.rows.filter(c=>!byKey.has(c.key)&&!reportStartDay(c.startDate)).length,hiddenMerges:merges.filter(g=>!eligibleMerges.some(m=>m.id===g.id))};
}
async function reportStructure(sql:Sql,target:string){
  const options=await reportOptions(sql),selection=options.selections.find(s=>s.id===target);
  if(!selection)throw new Error('اختر حملة إعلانية متاحة من نوفمبر 2026 أو أحدث.');
  if(target===WEBSITE_REPORT_TARGET){const from=REPORT_CAMPAIGN_START,to=saudiDay();return {plan:{id:target,name:selection.name,planNo:'',from,to,products:0},from,to,campaigns:[] as ReportCampaign[],products:[] as ReportProduct[],warnings:['تقرير الموقع من CRM فقط؛ لا توجد قيمة صرف أو تفاعل إعلاني موثق لهذا التقرير.']};}
  const selectedKeys=selection.kind==='merged'?options.merges.find(g=>'merge:'+g.id===target)!.memberKeys:[target.slice(3)];
  const chosen=options.catalog.filter(c=>selectedKeys.includes(c.key));
  if(chosen.length!==selectedKeys.length)throw new Error('إحدى الحملات غير متاحة في مرجع التقارير.');
  const {from,to}=automaticReportPeriod(chosen,saudiDay());
  const plan:ReportPlan={id:target,name:selection.name,planNo:'',from,to,products:0};
  if(!await marketingStrategyCampaignAdGroupLinksReady(sql)||!await marketingStrategyCampaignCreativeLinksReady(sql))throw new Error('ربط المجموعات والإعلانات غير مهيأ في التسويق.');
  const lines=await sql<Line[]>`select l.id::text as "lineId",l.product_id::text as "productId",coalesce(w.idea_name,'') as name,
    coalesce(pf.code,'') as "platformCode",coalesce(pf.name,'') as "platformName",coalesce(a.platform,'') as provider,
    coalesce(a.account_id,'') as "accountId",coalesce(a.campaign_id,'') as "campaignId",coalesce(a.ad_group_id,'') as "groupId",coalesce(a.ad_id,'') as "adId"
    from marketing.work_plan_items l join marketing.work_items w on w.id=l.product_id
    left join marketing.platform_post_types pt on pt.id=l.post_type_id left join marketing.platforms pf on pf.id=pt.platform_id
    left join marketing.strategy_campaign_links a on a.line_id=l.id
    join marketing.work_plans p on p.id=l.plan_id and not p.is_deleted and p.kind='campaign' and p.review_status in ('publishing','published')
    where not l.is_deleted and regexp_replace(a.campaign_id,'^c:','','i')=any(${selectedKeys.map(k=>(JSON.parse(k) as string[])[2])}::text[]) order by l.id`;
  const linked=new Map<string,{provider:string;accountId:string;campaignId:string}>();
  const normalizedAll=lines.map(l=>{
    const provider=trackingProvider(l.provider),accountId=trackingId(l.accountId,'account',provider),campaignId=trackingId(l.campaignId,'campaign',provider),groupId=trackingId(l.groupId,'group',provider),adId=trackingId(l.adId,'ad',provider),platform=reportPlatform(l.platformCode,l.platformName);
    const key=provider&&accountId&&campaignId?reportKey(provider,accountId,campaignId):'';
    const allowed=provider==='meta'?['facebook','instagram','meta'].includes(platform):provider==='google'?['google','youtube'].includes(platform):provider===platform;
    if(key&&allowed&&selectedKeys.includes(key))linked.set(key,{provider,accountId,campaignId});
    return {...l,platform,provider,accountId,campaignId,groupId,adId,key:allowed?key:''};
  });
  const normalized=normalizedAll.filter(l=>selectedKeys.includes(l.key));
  for(const key of selectedKeys){const [provider,accountId,campaignId]=JSON.parse(key) as string[];linked.set(key,{provider,accountId,campaignId});}
  const candidates=[...linked.values()];
  const catalog=candidates.length?await sql<Catalog[]>`select c.provider,c.account_id,c.campaign_id,c.campaign_name,c.group_id,c.group_name,c.ad_id,c.ad_name,c.creative_id,c.objective,
    (c.group_id<>'' and exists(select 1 from marketing.ad_tracking_catalog x where x.provider=c.provider and x.group_id=c.group_id and (x.account_id,x.campaign_id)<>(c.account_id,c.campaign_id))) as group_conflict,
    (c.ad_id<>'' and exists(select 1 from marketing.ad_tracking_catalog x where x.provider=c.provider and x.ad_id=c.ad_id and (x.account_id,x.campaign_id,x.group_id)<>(c.account_id,c.campaign_id,c.group_id))) as ad_conflict
    from marketing.ad_tracking_catalog c join jsonb_to_recordset(${sql.json(candidates)}::jsonb) as k(provider text,"accountId" text,"campaignId" text)
    on (c.provider,c.account_id,c.campaign_id)=(k.provider,k."accountId",k."campaignId") order by c.provider,c.account_id,c.campaign_id,c.group_id,c.ad_id`:[];
  const campaigns:ReportCampaign[]=[],warnings:string[]=[];
  for(const [key,c] of linked){
    const rows=catalog.filter(r=>reportKey(r.provider,r.account_id,r.campaign_id)===key);if(!rows.length){warnings.push('حملة مرتبطة غير موجودة في مرجع النشر المباشر: '+c.campaignId);campaigns.push({...c,key,name:c.campaignId,objective:'',platform:c.provider,identities:[]});continue;}
    const projection=projectPublishCatalog(rows);const placements=new Set(normalized.filter(r=>r.key===key).map(r=>r.platform));
    const platform=c.provider==='google'?(rows[0].objective==='SEARCH'?'google':rows[0].objective==='VIDEO'?'youtube':placements.has('youtube')||['DEMAND_GEN','PERFORMANCE_MAX'].includes(rows[0].objective)?'google_mixed':'google'):c.provider;
    campaigns.push({...c,key,name:projection.campaignName||c.campaignId,objective:rows[0].objective,platform,
      identities:[...projection.groups.map(g=>({groupId:g.groupId,adId:'',name:g.groupName})),...projection.ads.map(a=>({groupId:a.groupId,adId:a.adId,name:a.name}))]});
    warnings.push(...projection.warnings.map(w=>`${projection.campaignName||c.campaignId}: ${w}`));
    if(platform==='google_mixed')warnings.push('Google Ads / YouTube: لا يتوفر توزيع موثق لمصروف هذه الحملة حسب شبكة العرض؛ المصروف يظهر مرة واحدة دون توزيع تقديري.');
    if(platform==='youtube')warnings.push('حملة فيديو Google Ads: بيانات الحملة تشمل شبكات الفيديو التي توفرها Google، ولا يتم تخمين توزيعها.');
  }
  const byKey=new Map(campaigns.map(c=>[c.key,c]));
  const products:ReportProduct[]=normalized.map(l=>{
    const c=byKey.get(l.key),group=Boolean(c?.identities.some(r=>r.groupId===l.groupId&&!r.adId)),ad=group&&Boolean(c?.identities.some(r=>r.groupId===l.groupId&&r.adId===l.adId&&r.adId));
    return {lineId:l.lineId,productId:l.productId,name:l.name||l.productId,platform:l.platform,key:c?.key||'',groupId:group?l.groupId:'',adId:ad?l.adId:''};
  });
  const assignments=new Map<string,Set<string>>();for(const p of products){if(!p.adId)continue;const k=reportKey(p.key,p.platform,p.groupId,p.adId),ids=assignments.get(k)||new Set<string>();ids.add(p.productId);assignments.set(k,ids);}
  if([...assignments.values()].some(ids=>ids.size>1))warnings.push('بعض الإعلانات مرتبطة بأكثر من منتج؛ يُعرض مصروف الإعلان مرة واحدة مع أسماء المنتجات دون تقسيم تقديري.');
  if(products.some(p=>!p.key))warnings.push('بعض منشورات الحملة ليست مرتبطة بحملة موثقة؛ لا تُنسب إليها مبالغ أو عملاء بالتخمين.');
  if(products.some(p=>p.key&&!p.adId))warnings.push('بعض المنتجات مرتبطة بحملة أو مجموعة فقط؛ لا تُنسب إليها أرقام إعلان حتى يكتمل الربط.');
  plan.products=new Set(products.map(p=>p.productId)).size;
  return {plan,from,to,campaigns,products,warnings};
}
async function reportBase(sql:Sql,target:string):Promise<ReportBase>{
  const structure=await reportStructure(sql,target),start=await trackingStart(sql);
  const keys=structure.campaigns.map(c=>({provider:c.provider,accountId:c.accountId,campaignId:c.campaignId}));
  const raw=start&&keys.length?await sql<{leadId:string;requestId:string|null;occurredAt:string;eventKey:string;provider:string;accountId:string;campaignId:string;groupId:string;adId:string;sourceCode:string;status:string|null}[]>`
    select e.lead_id::text as "leadId",e.request_id::text as "requestId",e.occurred_at::text as "occurredAt",e.event_key as "eventKey",e.provider,
      e.verified_account_id as "accountId",e.verified_campaign_id as "campaignId",e.verified_group_id as "groupId",e.verified_ad_id as "adId",e.source_code as "sourceCode",l.status_label as status
    from marketing.ad_tracking_resolved e join crm.leads l on l.id=e.lead_id and not l.is_deleted
    join jsonb_to_recordset(${sql.json(keys)}::jsonb) as k(provider text,"accountId" text,"campaignId" text) on (e.provider,e.verified_account_id,e.verified_campaign_id)=(k.provider,k."accountId",k."campaignId")
    where e.match_count=1 and nullif(e.verified_account_id,'') is not null and nullif(e.verified_campaign_id,'') is not null and e.occurred_at>=${start}::timestamptz and e.occurred_at<=now()
      and (coalesce(l.registered_at,l.created_at) at time zone 'Asia/Riyadh')::date between ${REPORT_CAMPAIGN_START}::date and ${structure.to}::date
      and not exists(select 1 from marketing.ad_tracking_resolved x where x.lead_id=e.lead_id and x.match_count=1 and nullif(x.verified_account_id,'') is not null and nullif(x.verified_campaign_id,'') is not null and x.occurred_at>=${start}::timestamptz and x.occurred_at<=now()
        and ((x.request_id is not null)::int*-1,x.occurred_at,x.event_key)<((e.request_id is not null)::int*-1,e.occurred_at,e.event_key))`:[];
  const byKey=new Map(structure.campaigns.map(c=>[c.key,c]));
  const customers:RawReportCustomer[]=raw.flatMap(r=>{
    const key=reportKey(r.provider,r.accountId,r.campaignId),c=byKey.get(key);if(!c)return [];
    const source=reportPlatform(r.sourceCode),platform=r.provider==='meta'?(['facebook','instagram'].includes(source)?source:'meta'):c.platform;
    // Rows from ambiguous parent identities are only counted at the verified safe level.
    const groupId=c.identities.some(i=>i.groupId===r.groupId&&!i.adId)?r.groupId:'',adId=groupId&&c.identities.some(i=>i.groupId===groupId&&i.adId===r.adId&&i.adId)?r.adId:'';
    return [{leadId:r.leadId,requestId:r.requestId||'',occurredAt:r.occurredAt,eventKey:r.eventKey,key,platform,groupId,adId,status:r.status}];
  });
  if(!start)structure.warnings.push('التتبع الجديد غير مفعّل؛ لا يمكن إسناد العملاء إلى الإعلانات.');
  const aliasCampaigns=target===WEBSITE_REPORT_TARGET?[{key:WEBSITE_REPORT_KEY,provider:'website',accountId:'crm',campaignId:'website',name:structure.plan.name,platform:'website',objective:'',identities:[]}]:structure.campaigns;
  const legacy=await readLegacyReportCustomers(sql,target,start,aliasCampaigns);
  customers.push(...legacy.customers);
  if(!legacy.ready)structure.warnings.push('ربط حملات CRM يحتاج تهيئة نوفمبر؛ نفّذ SQL الخاص بربط التقارير.');
  else if(!legacy.links)structure.warnings.push('لم يتم اختيار أسماء حملات CRM لهذا التقرير. استخدم زر ربط الحملات بـ CRM لإضافة العملاء غير المطابقين بالمعرفات.');
  else structure.warnings.push(`تمت قراءة ${legacy.links} روابط المصدر واسم الحملة واسم السيارة من CRM؛ لا تُنسب إلى مجموعة أو إعلان دون تتبع موثق.`);
  if(legacy.pending)structure.warnings.push(`${legacy.pending} روابط قديمة تحتاج تحديد اسم السيارة؛ لم تدخل في أعداد العملاء.`);
  structure.warnings.push('حالات العملاء من حقل الحالة الحالي في قاعدة بيانات CRM. الحالات الأخرى تدخل في الإجمالي فقط.');
  return {ok:true,...structure,trackingStart:start,crm:aggregateReportCustomers(customers)};
}
async function campaignMetrics(sql:Sql,c:ReportCampaign,from:string,to:string):Promise<ReportMetricResult>{
  try{
    return await withAdSyncDeadline(85_000,async()=>{
      const parts:ReportMetricResult[]=[];
      for(const range of reportDateWindows(from,to)){
        let data:Omit<ReportMetricResult,'key'>;
        if(c.provider==='meta')data=await metaUnifiedReportMetrics(sql,c.accountId,c.campaignId,range.from,range.to);
        else if(c.provider==='tiktok')data=await tiktokUnifiedReportMetrics(sql,c.accountId,c.campaignId,range.from,range.to,c.identities);
        else if(c.provider==='google')data=await googleUnifiedReportMetrics(sql,c.accountId,c.campaignId,range.from,range.to);
        else if(c.provider==='snapchat'&&windsorDirectEnabled())data=await windsorUnifiedReportMetrics(c.accountId,c.campaignId,range.from,range.to);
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
        if(body.action==='save_merge')return res.status(200).json(await saveReportMerge(sql,{id:str(body.id),primaryKey:str(body.primaryKey),memberKeys:Array.isArray(body.memberKeys)?body.memberKeys.map(str):[]},user.id));
        if(body.action==='delete_merge')return res.status(200).json(await deleteReportMerge(sql,str(body.id)));
        if(body.action==='save_crm_links'){
          const target=str(body.target);if(!target||!Array.isArray(body.links))throw new Error('اختر حملة وروابط CRM صالحة.');
          if(!(await reportOptions(sql)).selections.some(s=>s.id===target))throw new Error('اختر حملة متاحة.');
          const links=body.links.map((r:Record<string,unknown>)=>({campaignKey:str(r?.campaignKey),sourceKey:str(r?.sourceKey),campaignName:typeof r?.campaignName==='string'?r.campaignName:'',carName:typeof r?.carName==='string'?r.carName:null}));
          return res.status(200).json(await saveReportCrmLinks(sql,target,links,user.id));
        }
        return res.status(400).json({ok:false,error:'عملية الدمج غير صالحة'});
      }catch(e){const message=e instanceof Error?e.message:'';return res.status(400).json({ok:false,error:/[\u0600-\u06ff]/.test(message)?message:'تعذر حفظ الدمج؛ تحقق من عدم تكرار الحملة أو نفّذ تهيئة الجداول.'});}
    }
    const mode=str(req.query.mode)||'options',target=str(req.query.target);
    if(mode==='options')return res.status(200).json(await reportOptions(sql));
    if(mode==='report')return res.status(200).json(await reportBase(sql,target));
    if(mode==='crm_links'){
      if(!hasPermission(user,'marketing.campaign.edit')&&!hasPermission(user,'platform.superadmin'))return res.status(403).json({ok:false,error:'لا توجد صلاحية لربط الحملات'});
      if(!(await reportOptions(sql)).selections.some(s=>s.id===target))throw new Error('اختر حملة متاحة.');
      return res.status(200).json(await reportCrmLinkOptions(sql,target));
    }
    if(mode==='metrics'){
      const s=await reportStructure(sql,target),c=s.campaigns.find(c=>c.key===str(req.query.key));
      if(!c)return res.status(400).json({ok:false,error:'الحملة ليست ضمن التقرير المحدد'});
      return res.status(200).json({ok:true,...await campaignMetrics(sql,c,s.from,s.to)});
    }
    return res.status(400).json({ok:false,error:'نوع التقرير غير صالح'});
  }catch(e){console.error('Unified marketing report read failed',e instanceof Error?e.message:'unknown');const message=e instanceof Error?e.message:'';return res.status(400).json({ok:false,error:/[\u0600-\u06ff]/.test(message)?message:'تعذر عرض التقرير. تحقق من بيانات الحملة واكتمال المزامنة الإعلانية.'});}
}
