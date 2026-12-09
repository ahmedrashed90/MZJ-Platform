/** Marketing > Reports. Read-only: approved internal plan -> verified Direct
 * Publish identities -> paid metrics + current CRM request status. No backfill. */
import type {VercelRequest,VercelResponse} from '@vercel/node';
import {getSql} from '../_db.js';
import {requireUser} from '../_auth.js';
import {hasPermission} from '../_access-control.js';
import {marketingStrategyCampaignCreativeLinksReady,marketingStrategyCampaignAdGroupLinksReady} from '../_marketing-workflow-schema.js';
import {trackingId,trackingProvider,trackingStart} from '../_forward-ad-tracking.js';
import {projectPublishCatalog,listPublishCatalog} from '../_publish-campaign-catalog.js';
import {listReportMerges,reportMergesReady,saveReportMerge,deleteReportMerge} from '../_marketing-report-merges.js';
import {validateCampaignReportRange} from '../../shared/campaign-report.js';
import {aggregateReportCustomers,emptyMetrics,reportKey,reportPlatform,type ReportBase,type ReportPlan,type ReportProduct,type ReportCampaign,type ReportMetricResult,type RawReportCustomer,type ReportSelection} from '../../shared/marketing-unified-report.js';
import {metaUnifiedReportMetrics} from '../_direct-meta.js';
import {tiktokUnifiedReportMetrics} from '../_direct-tiktok-ads.js';
import {googleUnifiedReportMetrics} from '../_direct-google-ads.js';
import {windsorDirectEnabled,windsorUnifiedReportMetrics} from '../_direct-windsor-snapchat.js';
import {withAdSyncDeadline} from '../_ad-sync-deadline.js';

type Sql=ReturnType<typeof getSql>;
const str=(v:unknown)=>typeof v==='string'?v.trim():'';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const saudiDay=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
async function plans(sql:Sql,id=''):Promise<ReportPlan[]>{
  const rows=await sql<{id:string;name:string;planNo:string;from:string;to:string;products:number}[]>`
    select p.id::text,p.name,p.plan_no as "planNo",
      coalesce(nullif(c.payload->>'fundingFrom',''),min(l.scheduled_on)::text,'') as "from",
      coalesce(nullif(c.payload->>'fundingTo',''),'') as "to",count(distinct l.product_id)::int as products
    from marketing.work_plans p left join marketing.campaigns c on c.id=p.id
    left join marketing.work_plan_items l on l.plan_id=p.id and not l.is_deleted
    where p.kind='campaign' and not p.is_deleted and p.review_status in ('publishing','published')
      and (${id}='' or p.id::text=${id})
    group by p.id,p.name,p.plan_no,p.created_at,c.payload order by p.created_at desc`;
  return rows.map(r=>({...r,products:Number(r.products)}));
}
function planPeriod(plan:ReportPlan){
  const today=saudiDay(),from=plan.from,to=plan.to&&plan.to<today?plan.to:today;
  if(!from)throw new Error('لا توجد بداية تمويل مسجلة للحملة؛ راجع إعداداتها أولًا.');
  if(from>today)throw new Error('فترة تمويل هذه الحملة لم تبدأ بعد.');
  // TikTok and Google custom ranges are bounded to 365 inclusive days.
  const period=validateCampaignReportRange(from,to);
  if((Date.parse(to)-Date.parse(from))/86400000>=365)throw new Error('فترة الحملة تتجاوز 365 يومًا؛ يلزم تقسيم الفترة قبل عرض التقرير.');
  return period;
}
type Line={lineId:string;productId:string;name:string;platformCode:string;platformName:string;provider:string;accountId:string;campaignId:string;groupId:string;adId:string};
type Catalog={provider:string;account_id:string;campaign_id:string;campaign_name:string;group_id:string;group_name:string;ad_id:string;ad_name:string;creative_id:string;objective:string;group_conflict:boolean;ad_conflict:boolean};
async function reportOptions(sql:Sql){
  const [approved,catalog,merges,mergeReady]=await Promise.all([plans(sql),listPublishCatalog(sql,''),listReportMerges(sql),reportMergesReady(sql)]);
  const occupied=new Set(merges.flatMap(g=>g.memberKeys));
  const selections:ReportSelection[]=[...merges.map(g=>({id:'merge:'+g.id,name:g.name,kind:'merged' as const,detail:`${g.memberKeys.length} منصات إعلانية`})),
    ...approved.map(p=>({id:'plan:'+p.id,name:p.name,kind:'plan' as const,from:p.from,to:p.to,detail:p.planNo})),
    ...catalog.rows.filter(c=>!occupied.has(c.key)).map(c=>({id:'ad:'+c.key,name:c.campaignName,kind:'campaign' as const,detail:c.platformName+' · '+c.accountName}))];
  return {ok:true as const,selections,catalog:catalog.rows,merges,mergeReady};
}
function requestedPeriod(from:string,to:string){
  const range=validateCampaignReportRange(from,to);if(to>saudiDay()||(Date.parse(to)-Date.parse(from))/86400000>=365)throw new Error('حدد فترة لا تتجاوز 365 يومًا ولا تنتهي في المستقبل.');return range;
}
async function reportStructure(sql:Sql,target:string,fromInput='',toInput=''){
  const planId=target.startsWith('plan:')?target.slice(5):'';
  let plan:ReportPlan,selectedKeys:string[]=[];
  if(planId){if(!uuid.test(planId))throw new Error('اختر حملة تسويقية معتمدة.');const [p]=await plans(sql,planId);if(!p)throw new Error('الحملة غير موجودة أو غير معتمدة.');plan=p;}
  else{
    const options=await reportOptions(sql),selection=options.selections.find(s=>s.id===target&&s.kind!=='plan');
    if(!selection)throw new Error('الحملة غير موجودة أو تم دمجها؛ حدّث قائمة التقارير.');
    selectedKeys=selection.kind==='merged'?options.merges.find(g=>'merge:'+g.id===target)!.memberKeys:[target.slice(3)];
    plan={id:target,name:selection.name,planNo:'',from:fromInput,to:toInput,products:0};
  }
  const {from,to}=fromInput||toInput?requestedPeriod(fromInput,toInput):planPeriod(plan);
  if(!await marketingStrategyCampaignAdGroupLinksReady(sql)||!await marketingStrategyCampaignCreativeLinksReady(sql))throw new Error('ربط المجموعات والإعلانات غير مهيأ في التسويق.');
  const lines=await sql<Line[]>`select l.id::text as "lineId",l.product_id::text as "productId",coalesce(w.idea_name,'') as name,
    coalesce(pf.code,'') as "platformCode",coalesce(pf.name,'') as "platformName",coalesce(a.platform,'') as provider,
    coalesce(a.account_id,'') as "accountId",coalesce(a.campaign_id,'') as "campaignId",coalesce(a.ad_group_id,'') as "groupId",coalesce(a.ad_id,'') as "adId"
    from marketing.work_plan_items l join marketing.work_items w on w.id=l.product_id
    left join marketing.platform_post_types pt on pt.id=l.post_type_id left join marketing.platforms pf on pf.id=pt.platform_id
    left join marketing.strategy_campaign_links a on a.line_id=l.id
    join marketing.work_plans p on p.id=l.plan_id and not p.is_deleted and p.kind='campaign' and p.review_status in ('publishing','published')
    where not l.is_deleted and (${planId}='' or l.plan_id::text=${planId}) and (${planId}<>'' or regexp_replace(a.campaign_id,'^c:','','i')=any(${selectedKeys.map(k=>(JSON.parse(k) as string[])[2])}::text[])) order by l.id`;
  const linked=new Map<string,{provider:string;accountId:string;campaignId:string}>();
  const normalizedAll=lines.map(l=>{
    const provider=trackingProvider(l.provider),accountId=trackingId(l.accountId,'account',provider),campaignId=trackingId(l.campaignId,'campaign',provider),groupId=trackingId(l.groupId,'group',provider),adId=trackingId(l.adId,'ad',provider),platform=reportPlatform(l.platformCode,l.platformName);
    const key=provider&&accountId&&campaignId?reportKey(provider,accountId,campaignId):'';
    const allowed=provider==='meta'?['facebook','instagram','meta'].includes(platform):provider==='google'?['google','youtube'].includes(platform):provider===platform;
    if(key&&allowed&&(planId||selectedKeys.includes(key)))linked.set(key,{provider,accountId,campaignId});
    return {...l,platform,provider,accountId,campaignId,groupId,adId,key:allowed?key:''};
  });
  const normalized=planId?normalizedAll:normalizedAll.filter(l=>selectedKeys.includes(l.key));
  if(!planId)for(const key of selectedKeys){const [provider,accountId,campaignId]=JSON.parse(key) as string[];linked.set(key,{provider,accountId,campaignId});}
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
  // Same provider campaign can legitimately be linked from more than one plan.
  // Report full campaign spend once within the selected plan, disclose overlap.
  if(planId&&candidates.length){const [overlap]=await sql<{found:boolean}[]>`select exists(select 1 from marketing.strategy_campaign_links a join marketing.work_plan_items l on l.id=a.line_id and not l.is_deleted join marketing.work_plans p on p.id=l.plan_id and not p.is_deleted
    join jsonb_to_recordset(${sql.json(candidates)}::jsonb) as k(provider text,"accountId" text,"campaignId" text) on a.platform=k.provider and regexp_replace(a.account_id,'^act_','','i')=k."accountId" and a.campaign_id=k."campaignId"
    where l.plan_id::text<>${planId} and p.kind='campaign' and p.review_status in ('publishing','published')) as found`;
    if(overlap?.found)warnings.push('بعض الحملات الإعلانية مرتبطة بخطط تسويقية أخرى أيضًا؛ هذا التقرير يعرض إجمالي الحملة الفعلية، فلا تجمع تقارير الخطط المتداخلة.');}
  if(!planId)plan.products=new Set(products.map(p=>p.productId)).size;
  return {plan,from,to,campaigns,products,warnings};
}
async function reportBase(sql:Sql,target:string,from:string,to:string):Promise<ReportBase>{
  const structure=await reportStructure(sql,target,from,to),start=await trackingStart(sql);
  const keys=structure.campaigns.map(c=>({provider:c.provider,accountId:c.accountId,campaignId:c.campaignId}));
  const raw=start&&keys.length?await sql<{leadId:string;requestId:string|null;occurredAt:string;eventKey:string;provider:string;accountId:string;campaignId:string;groupId:string;adId:string;sourceCode:string;status:string|null}[]>`
    select e.lead_id::text as "leadId",e.request_id::text as "requestId",e.occurred_at::text as "occurredAt",e.event_key as "eventKey",e.provider,
      e.verified_account_id as "accountId",e.verified_campaign_id as "campaignId",e.verified_group_id as "groupId",e.verified_ad_id as "adId",e.source_code as "sourceCode",r.status_label as status
    from marketing.ad_tracking_resolved e join crm.leads l on l.id=e.lead_id and not l.is_deleted
    join jsonb_to_recordset(${sql.json(keys)}::jsonb) as k(provider text,"accountId" text,"campaignId" text) on (e.provider,e.verified_account_id,e.verified_campaign_id)=(k.provider,k."accountId",k."campaignId")
    left join crm.service_requests r on r.id=e.request_id and r.lead_id=e.lead_id
    where e.match_count=1 and e.occurred_at>=${start}::timestamptz and (e.occurred_at at time zone 'Asia/Riyadh')::date between ${structure.from}::date and ${structure.to}::date`:[];
  const byKey=new Map(structure.campaigns.map(c=>[c.key,c]));
  const customers:RawReportCustomer[]=raw.flatMap(r=>{
    const key=reportKey(r.provider,r.accountId,r.campaignId),c=byKey.get(key);if(!c)return [];
    const source=reportPlatform(r.sourceCode),platform=r.provider==='meta'?(['facebook','instagram'].includes(source)?source:'meta'):c.platform;
    // Rows from ambiguous parent identities are only counted at the verified safe level.
    const groupId=c.identities.some(i=>i.groupId===r.groupId&&!i.adId)?r.groupId:'',adId=groupId&&c.identities.some(i=>i.groupId===groupId&&i.adId===r.adId&&i.adId)?r.adId:'';
    return [{leadId:r.leadId,requestId:r.requestId||'',occurredAt:r.occurredAt,eventKey:r.eventKey,key,platform,groupId,adId,status:r.status}];
  });
  if(!start)structure.warnings.push('التتبع الجديد غير مفعّل؛ لا يمكن إسناد العملاء إلى الإعلانات.');
  if(start&&structure.from<=start.slice(0,10))structure.warnings.push('أرقام CRM تبدأ من تاريخ تفعيل التتبع الجديد فقط؛ المصروف يغطي فترة التقرير كاملة، وبالتالي تكلفة الليد والجودة تعكسان العملاء الموثقين فقط.');
  structure.warnings.push('حالة العميل محسوبة من طلب الخدمة المرتبط بالتتبع؛ الطلب غير الموثق أو الحالة الأخرى لا يُعد بيعًا أو تأهيلًا.');
  return {ok:true,...structure,trackingStart:start,crm:aggregateReportCustomers(customers)};
}
async function campaignMetrics(sql:Sql,c:ReportCampaign,from:string,to:string):Promise<ReportMetricResult>{
  try{
    const data=await withAdSyncDeadline(85_000,async()=>{
      if(c.provider==='meta')return metaUnifiedReportMetrics(sql,c.accountId,c.campaignId,from,to);
      if(c.provider==='tiktok')return tiktokUnifiedReportMetrics(sql,c.accountId,c.campaignId,from,to,c.identities);
      if(c.provider==='google')return googleUnifiedReportMetrics(sql,c.accountId,c.campaignId,from,to);
      if(c.provider==='snapchat'&&windsorDirectEnabled())return windsorUnifiedReportMetrics(c.accountId,c.campaignId,from,to);
      throw new Error('لا تتوفر إحصائيات للفترة من اتصال سناب الحالي');
    });
    return {key:c.key,...data,warnings:data.warnings.map(w=>`${c.name}: ${w}`)};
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
        return res.status(400).json({ok:false,error:'عملية الدمج غير صالحة'});
      }catch(e){const message=e instanceof Error?e.message:'';return res.status(400).json({ok:false,error:/[\u0600-\u06ff]/.test(message)?message:'تعذر حفظ الدمج؛ تحقق من عدم تكرار الحملة أو نفّذ تهيئة الجداول.'});}
    }
    const mode=str(req.query.mode)||'options',target=str(req.query.target),from=str(req.query.from),to=str(req.query.to);
    if(mode==='options')return res.status(200).json(await reportOptions(sql));
    if(mode==='report')return res.status(200).json(await reportBase(sql,target,from,to));
    if(mode==='metrics'){
      const s=await reportStructure(sql,target,from,to),c=s.campaigns.find(c=>c.key===str(req.query.key));
      if(!c)return res.status(400).json({ok:false,error:'الحملة ليست مرتبطة بالخطة المحددة'});
      return res.status(200).json({ok:true,...await campaignMetrics(sql,c,s.from,s.to)});
    }
    return res.status(400).json({ok:false,error:'نوع التقرير غير صالح'});
  }catch(e){console.error('Unified marketing report read failed',e instanceof Error?e.message:'unknown');const message=e instanceof Error?e.message:'';return res.status(400).json({ok:false,error:/[\u0600-\u06ff]/.test(message)?message:'تعذر عرض التقرير. تحقق من اعتماد الحملة وفترة التمويل واكتمال إعدادات الربط.'});}
}
