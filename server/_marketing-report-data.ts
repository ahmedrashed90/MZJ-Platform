/** Canonical read-only report data shared by Marketing and CRM representative reports. */
import type {getSql} from './_db.js';
import {marketingStrategyCampaignCreativeLinksReady,marketingStrategyCampaignAdGroupLinksReady} from './_marketing-workflow-schema.js';
import {trackingId,trackingProvider,trackingStart} from './_forward-ad-tracking.js';
import {projectPublishCatalog} from './_publish-campaign-catalog.js';
import {listCampaignExclusions} from './_marketing-campaign-exclusions.js';
import {listReportCatalog} from './_marketing-report-catalog.js';
import {WEBSITE_REPORT_TARGET,isWebsiteGoogleReportName} from '../shared/marketing-report-crm-links.js';
import {listApprovedReportPlans,listReportMerges,reportMergesReady} from './_marketing-report-merges.js';
import {reportCrmLinksReady,listReportCrmLinks,readLegacyReportCustomers} from './_marketing-report-crm-links.js';
import {aggregateReportCustomers,fundingReportPeriod,eligibleReportCampaigns,hiddenReportCampaign,reportStartDay,reportKey,reportPlatform,REPORT_CAMPAIGN_START,type ReportBase,type ReportPlan,type ReportProduct,type ReportCampaign,type RawReportCustomer,type ReportSelection} from '../shared/marketing-unified-report.js';
type Sql=ReturnType<typeof getSql>;
export const saudiDay=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
type Line={lineId:string;productId:string;name:string;platformCode:string;platformName:string;provider:string;accountId:string;campaignId:string;groupId:string;adId:string};
type Catalog={provider:string;account_id:string;campaign_id:string;campaign_name:string;group_id:string;group_name:string;ad_id:string;ad_name:string;creative_id:string;objective:string;group_conflict:boolean;ad_conflict:boolean};
export async function reportOptions(sql:Sql){
  await (await import('./_direct-windsor-ads.js')).ensureWindsorAdsCatalog(sql);
  const [all,merges,mergeReady,crmLinksReady,plans]=await Promise.all([listReportCatalog(sql),listReportMerges(sql),reportMergesReady(sql),reportCrmLinksReady(sql),listApprovedReportPlans(sql)]);
  const occupied=new Set(merges.flatMap(g=>g.memberKeys));
  const catalog=all.rows.filter(c=>occupied.has(c.key)||(!hiddenReportCampaign(c)&&eligibleReportCampaigns([c]).length>0));
  const selections:ReportSelection[]=plans.map(p=>{
    const merge=merges.find(m=>m.planId===p.id);
    return {id:'plan:'+p.id,name:p.name,kind:'approved',from:p.from,to:p.to,detail:p.from&&p.to?`${p.from} — ${p.to}`:'فترة التمويل غير مكتملة',planId:p.id,mergeId:merge?.id};
  });
  const websiteMigrationPending=crmLinksReady&&(await listReportCrmLinks(sql,WEBSITE_REPORT_TARGET)).length>0;
  const exclusions=await listCampaignExclusions(sql);
  return {ok:true as const,selections,catalog,exclusions,merges,plans,mergeReady,crmLinksReady,websiteMigrationPending,undatedCount:all.rows.filter(c=>!catalog.some(x=>x.key===c.key)&&!reportStartDay(c.startDate)).length,hiddenMerges:merges.filter(g=>!g.planId||!plans.some(p=>p.id===g.planId))};
}
export async function reportStructure(sql:Sql,target:string,options?:Awaited<ReturnType<typeof reportOptions>>){
  options=options??await reportOptions(sql);
  const selection=options.selections.find(s=>s.id===target);
  if(!selection)throw new Error('اختر حملة معتمدة من الداش بورد.');
  const approved=options.plans.find(p=>p.id===selection.planId)!;
  if(!reportStartDay(approved.from)||!reportStartDay(approved.to)||approved.to<approved.from)throw new Error('فترة التمويل للحملة المعتمدة غير مكتملة أو غير صحيحة.');
  const range=fundingReportPeriod(approved,REPORT_CAMPAIGN_START,saudiDay());
  const from=range?.from||[approved.from,REPORT_CAMPAIGN_START].sort().at(-1)!,to=range?.to||[approved.to,saudiDay()].sort()[0];
  const merge=options.merges.find(g=>g.planId===approved.id);
  const selectedKeys=merge?.memberKeys||[];
  const aliasTarget=merge?'merge:'+merge.id:null;
  const plan:ReportPlan={id:target,name:approved.name,planNo:approved.planNo,from:approved.from,to:approved.to,products:0};
  if(!await marketingStrategyCampaignAdGroupLinksReady(sql)||!await marketingStrategyCampaignCreativeLinksReady(sql))throw new Error('ربط المجموعات والإعلانات غير مهيأ في التسويق.');
  const lines=await sql<Line[]>`select l.id::text as "lineId",l.product_id::text as "productId",coalesce(w.idea_name,'') as name,
    coalesce(pf.code,'') as "platformCode",coalesce(pf.name,'') as "platformName",coalesce(a.platform,'') as provider,
    coalesce(a.account_id,'') as "accountId",coalesce(a.campaign_id,'') as "campaignId",coalesce(a.ad_group_id,'') as "groupId",coalesce(a.ad_id,'') as "adId"
    from marketing.work_plan_items l join marketing.work_items w on w.id=l.product_id
    left join marketing.platform_post_types pt on pt.id=l.post_type_id left join marketing.platforms pf on pf.id=pt.platform_id
    left join marketing.strategy_campaign_links a on a.line_id=l.id
    join marketing.work_plans p on p.id=l.plan_id and not p.is_deleted and p.kind='campaign' and p.review_status in ('publishing','published')
    where not l.is_deleted and l.plan_id=${approved.id}::uuid order by l.id`;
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
    on (c.provider,c.account_id,c.campaign_id)=(k.provider,k."accountId",k."campaignId") where true and not (c.provider='x' and c.group_id<>'' and c.group_id=c.campaign_id and exists(select 1 from marketing.ad_tracking_catalog r where r.provider='x' and r.account_id=c.account_id and r.campaign_id=c.campaign_id and r.group_id<>'' and r.group_id<>r.campaign_id)) order by c.provider,c.account_id,c.campaign_id,c.group_id,c.ad_id`:[];
  const campaigns:ReportCampaign[]=[],warnings:string[]=[];
  if(!options.mergeReady)warnings.push('نفّذ تهيئة الحملات المعتمدة للتقارير أولًا؛ الارتباطات القديمة محفوظة.');
  if(!merge)warnings.push('لم تُدمج الحملات الإعلانية مع الحملة المعتمدة بعد.');
  if(!range)warnings.push('لا توجد فترة تمويل بدأت ضمن نطاق التقرير.');
  for(const [key,c] of linked){
    const rows=catalog.filter(r=>reportKey(r.provider,r.account_id,r.campaign_id)===key);if(!rows.length){warnings.push('حملة مرتبطة غير موجودة في مرجع النشر المباشر: '+c.campaignId);campaigns.push({...c,key,name:c.campaignId,objective:'',platform:c.provider,identities:[]});continue;}
    const projection=projectPublishCatalog(rows);const placements=new Set(normalized.filter(r=>r.key===key).map(r=>r.platform));
    const platform=c.provider==='google'?(isWebsiteGoogleReportName(projection.campaignName||'')?'google':rows[0].objective==='SEARCH'?'google':rows[0].objective==='VIDEO'?'youtube':placements.has('youtube')||['DEMAND_GEN','PERFORMANCE_MAX'].includes(rows[0].objective)?'google_mixed':'google'):c.provider;
    campaigns.push({...c,key,name:projection.campaignName||c.campaignId,objective:rows[0].objective,platform,
      identities:[...projection.groups.map(g=>({groupId:g.groupId,adId:'',name:g.groupName})),...projection.ads.map(a=>({groupId:a.groupId,adId:a.adId,name:a.name}))]});
    warnings.push(...projection.warnings.map(w=>`${projection.campaignName||c.campaignId}: ${w}`));
    if(c.provider==='google'&&isWebsiteGoogleReportName(projection.campaignName||''))warnings.push('Google Ads: عملاء فورم الموقع محسوبون في الحملة الإعلانية، ومصدرهم الأصلي في CRM لم يتغير؛ لا يتم توزيع المصروف على شبكات العرض.');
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
  return {plan,from,to,campaigns,products,warnings,aliasTarget};
}
export type ReportCustomerStructure=Pick<Awaited<ReturnType<typeof reportStructure>>,'campaigns'|'plan'|'from'|'to'|'aliasTarget'>;
export async function readReportCustomers(sql:Sql,target:string,structure:ReportCustomerStructure,start:string|null,leadIds?:string[]){
  const keys=structure.campaigns.map(c=>({provider:c.provider,accountId:c.accountId,campaignId:c.campaignId}));
  if(structure.from>structure.to||(leadIds&&leadIds.length===0))return {customers:[] as RawReportCustomer[],warnings:[] as string[]};
  const warnings:string[]=[];
  const raw=start&&keys.length?await sql<{leadId:string;requestId:string|null;occurredAt:string;eventKey:string;provider:string;accountId:string;campaignId:string;groupId:string;adId:string;sourceCode:string;status:string|null}[]>`
    select e.lead_id::text as "leadId",e.request_id::text as "requestId",e.occurred_at::text as "occurredAt",e.event_key as "eventKey",e.provider,
      e.verified_account_id as "accountId",e.verified_campaign_id as "campaignId",e.verified_group_id as "groupId",e.verified_ad_id as "adId",e.source_code as "sourceCode",l.status_label as status
    from marketing.ad_tracking_resolved e join crm.leads l on l.id=e.lead_id and not l.is_deleted
    join jsonb_to_recordset(${sql.json(keys)}::jsonb) as k(provider text,"accountId" text,"campaignId" text) on (e.provider,e.verified_account_id,e.verified_campaign_id)=(k.provider,k."accountId",k."campaignId")
    where e.match_count=1 and nullif(e.verified_account_id,'') is not null and nullif(e.verified_campaign_id,'') is not null and e.occurred_at>=${start}::timestamptz and e.occurred_at<=now()
      and (coalesce(l.registered_at,l.created_at) at time zone 'Asia/Riyadh')::date between ${structure.from}::date and ${structure.to}::date
      and (${leadIds===undefined}::boolean or l.id=any(${leadIds??[]}::uuid[]))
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
  if(!start)warnings.push('التتبع الجديد غير مفعّل؛ لا يمكن إسناد العملاء إلى الإعلانات.');
  if(structure.aliasTarget){
    const legacy=await readLegacyReportCustomers(sql,structure.aliasTarget,start,structure.campaigns,undefined,leadIds,{from:structure.from,to:structure.to});
    customers.push(...legacy.customers);
    if(!legacy.ready)warnings.push('ربط حملات CRM يحتاج تهيئة نوفمبر؛ نفّذ SQL الخاص بربط التقارير.');
    else if(!legacy.links)warnings.push('لم يتم اختيار أسماء حملات CRM لهذا التقرير.');
    else warnings.push(`تمت قراءة ${legacy.links} روابط المصدر واسم الحملة واسم السيارة من CRM؛ لا تُنسب إلى مجموعة أو إعلان دون تتبع موثق.`);
    if(legacy.pending)warnings.push(`${legacy.pending} روابط قديمة تحتاج تحديد اسم السيارة؛ لم تدخل في أعداد العملاء.`);
  }
  warnings.push('حالات العملاء من حقل الحالة الحالي في CRM؛ المؤهل يشمل كل الحالات باستثناء غير مؤهل وتم البيع، للتقرير فقط.');
  return {customers,warnings};
}
export async function reportBase(sql:Sql,target:string):Promise<ReportBase>{
  const structure=await reportStructure(sql,target),start=await trackingStart(sql);
  const {customers,warnings}=await readReportCustomers(sql,target,structure,start);
  return {ok:true,...structure,warnings:[...structure.warnings,...warnings],trackingStart:start,crm:aggregateReportCustomers(customers)};
}

