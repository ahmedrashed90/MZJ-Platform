/** One report-only alias store for merged, individual and Website reports. CRM is read-only. */
import type {getSql} from './_db.js';
import {trackingStart} from './_forward-ad-tracking.js';
import {REPORT_CAMPAIGN_START,reportKey,type ReportCampaign} from '../shared/marketing-unified-report.js';
import {WEBSITE_REPORT_TARGET,WEBSITE_REPORT_KEY,legacySourcePlatform,legacySourceProvider,validateLegacyCrmLinks,legacyReportCustomers,type LegacyCrmLink,type LegacyCrmOption,type LegacyCrmRow} from '../shared/marketing-report-crm-links.js';
type Sql=ReturnType<typeof getSql>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type LinkRow={provider:string;account_id:string;campaign_id:string;source_key:string;crm_campaign_name:string;crm_car_name:string|null};
type OptionRow={sourceKey:string;sourceName:string;campaignName:string;carName:string;customers:number;totalCustomers:number;occupied:boolean};
type Owner={mergeId:string|null;provider:string;accountId:string;campaignId:string;key:string};
function owner(target:string):Owner {
  if(target.startsWith('merge:')&&uuid.test(target.slice(6)))return {mergeId:target.slice(6),provider:'',accountId:'',campaignId:'',key:''};
  const key=target===WEBSITE_REPORT_TARGET?WEBSITE_REPORT_KEY:target.startsWith('ad:')?target.slice(3):'';
  let values:unknown;try{values=JSON.parse(key);}catch{throw new Error('اختر حملة صالحة.');}
  if(!Array.isArray(values)||values.length!==3||!values.every(v=>typeof v==='string'&&v.length>0))throw new Error('اختر حملة صالحة.');
  const [provider,accountId,campaignId]=values as string[];
  if(target!==WEBSITE_REPORT_TARGET&&!['meta','tiktok','snapchat','google','x','linkedin'].includes(provider))throw new Error('منصة غير صالحة.');
  return {mergeId:null,provider,accountId,campaignId,key};
}
export async function reportCrmLinksReady(sql:Sql){const [r]=await sql<{ready:boolean}[]>`select exists(select 1 from information_schema.columns where table_schema='marketing' and table_name='report_campaign_crm_links' and column_name='crm_car_name') as ready`;return Boolean(r?.ready);}
export async function listReportCrmLinks(sql:Sql,target:string):Promise<LegacyCrmLink[]>{
  const o=owner(target);
  const rows=await sql<LinkRow[]>`select provider,account_id,campaign_id,source_key,crm_campaign_name,crm_car_name from marketing.report_campaign_crm_links
    where merge_id is not distinct from ${o.mergeId}::uuid and (${o.mergeId}::uuid is not null or (provider,account_id,campaign_id)=(${o.provider},${o.accountId},${o.campaignId})) order by provider,source_key,crm_campaign_name,crm_car_name`;
  return rows.map(r=>({campaignKey:reportKey(r.provider,r.account_id,r.campaign_id),sourceKey:r.source_key,campaignName:r.crm_campaign_name,carName:r.crm_car_name}));
}
// Registration date is the same date used by CRM Database. There is NO upper cutoff at activation.
// A verified event anywhere wins over manual aliases; unverified new leads remain eligible.
async function listLegacyOptions(sql:Sql,target:string,start:string|null,period?:{from:string;to:string}):Promise<LegacyCrmOption[]>{
  const o=owner(target);
  const rows=await sql<OptionRow[]>`with legacy as (
    select l.id, coalesce(l.campaign_name,'') as name, coalesce(l.car_name,'') as car,
      case when nullif(trim(l.source_code),'') is not null then 'code:'||trim(l.source_code) else 'name:'||trim(coalesce(l.source_name,'')) end as source_key,
      coalesce(nullif(src.name,''),nullif(l.source_name,''),l.source_code,'') as source_name,
      not exists(select 1 from marketing.ad_tracking_resolved e where e.lead_id=l.id and e.match_count=1 and nullif(e.verified_account_id,'') is not null and nullif(e.verified_campaign_id,'') is not null and e.occurred_at>=${start}::timestamptz and e.occurred_at<=now()) as unmatched
    from crm.leads l left join core.sources src on src.code=l.source_code
    where not l.is_deleted and (nullif(trim(l.source_code),'') is not null or nullif(trim(l.source_name),'') is not null)
      and (coalesce(l.registered_at,l.created_at) at time zone 'Asia/Riyadh')::date between ${period?.from||REPORT_CAMPAIGN_START}::date and coalesce(${period?.to||null}::date,(now() at time zone 'Asia/Riyadh')::date)
  ) select a.source_key as "sourceKey",max(a.source_name) as "sourceName",a.name as "campaignName",a.car as "carName",count(distinct a.id) filter(where a.unmatched)::int as customers,count(distinct a.id)::int as "totalCustomers",
      coalesce(bool_or(b.source_key is not null and not (b.merge_id is not distinct from ${o.mergeId}::uuid and (${o.mergeId}::uuid is not null or (b.provider,b.account_id,b.campaign_id)=(${o.provider},${o.accountId},${o.campaignId})))),false) as occupied
    from legacy a left join marketing.report_campaign_crm_links b on b.source_key=a.source_key and b.crm_campaign_name=a.name and b.crm_car_name=a.car
    group by a.source_key,a.name,a.car order by max(a.source_name),a.name,a.car`;
  return rows.flatMap(r=>{const platform=legacySourcePlatform(r.sourceKey,r.sourceName,r.campaignName),provider=legacySourceProvider(platform);return target!==WEBSITE_REPORT_TARGET||platform==='website'?[{...r,platform,provider}]:[];});
}
export async function reportCrmLinkOptions(sql:Sql,target:string,period?:{from:string;to:string}){
  if(!await reportCrmLinksReady(sql))return {ok:true as const,ready:false,options:[],links:[]};
  const start=await trackingStart(sql);
  const [options,links]=await Promise.all([listLegacyOptions(sql,target,start,period),listReportCrmLinks(sql,target)]);
  return {ok:true as const,ready:true,options,links};
}
export async function saveReportCrmLinks(sql:Sql,target:string,links:LegacyCrmLink[],userId:string,period?:{from:string;to:string},planId?:string){
  const o=owner(target);if(!await reportCrmLinksReady(sql))throw new Error('نفّذ تهيئة ربط تقارير CRM أولًا.');
  const start=await trackingStart(sql);
  return sql.begin(async transaction=>{
    const tx=transaction as unknown as Sql;
    // Same lock ordering as merge edits; serializes alias claims and conversion of singles into merges.
    await tx`lock table marketing.report_campaign_merges,marketing.report_campaign_merge_members in share row exclusive mode`;
    await tx`lock table marketing.report_campaign_crm_links in share row exclusive mode`;
    if(planId){const [bound]=await tx<{ok:boolean}[]>`select exists(select 1 from marketing.report_campaign_merges where id=${o.mergeId}::uuid and plan_id=${planId}::uuid) as ok`;if(!bound?.ok)throw new Error('تغير دمج الحملة؛ أعد تحميل التقرير.');}
    const members=o.mergeId?await tx<{provider:string;account_id:string;campaign_id:string;is_primary:boolean}[]>`select provider,account_id,campaign_id,is_primary from marketing.report_campaign_merge_members where merge_id=${o.mergeId}::uuid order by is_primary desc,provider`:[{provider:o.provider,account_id:o.accountId,campaign_id:o.campaignId,is_primary:true}];
    if(!members.length)throw new Error('الحملة المدمجة غير موجودة.');
    if(!o.mergeId&&target!==WEBSITE_REPORT_TARGET){const [taken]=await tx<{taken:boolean}[]>`select exists(select 1 from marketing.report_campaign_merge_members where (provider,account_id,campaign_id)=(${o.provider},${o.accountId},${o.campaignId})) as taken`;if(taken?.taken)throw new Error('الحملة أصبحت ضمن دمج. أعد تحميل التقارير.');}
    const campaigns=members.map(m=>({key:reportKey(m.provider,m.account_id,m.campaign_id),provider:m.provider}));
    const existing=await listReportCrmLinks(tx,target),options=await listLegacyOptions(tx,target,start,period);
    const verified=validateLegacyCrmLinks(links,campaigns,options,existing,campaigns[0].key);
    await tx`delete from marketing.report_campaign_crm_links where merge_id is not distinct from ${o.mergeId}::uuid and (${o.mergeId}::uuid is not null or (provider,account_id,campaign_id)=(${o.provider},${o.accountId},${o.campaignId}))`;
    for(const link of verified){const m=members.find(m=>reportKey(m.provider,m.account_id,m.campaign_id)===link.campaignKey)!;
      await tx`insert into marketing.report_campaign_crm_links(merge_id,provider,account_id,campaign_id,source_key,crm_campaign_name,crm_car_name,created_by) values(${o.mergeId}::uuid,${m.provider},${m.account_id},${m.campaign_id},${link.sourceKey},${link.campaignName},${link.carName},${userId}::uuid)`;
    }
    return {ok:true};
  });
}
export async function readLegacyReportCustomers(sql:Sql,target:string,start:string|null,campaigns:ReportCampaign[],primaryKey?:string,leadIds?:string[],period?:{from:string;to:string}){
  if(!await reportCrmLinksReady(sql))return {ready:false,links:0,pending:0,customers:[]};
  const o=owner(target),links=await listReportCrmLinks(sql,target);if(!links.length)return {ready:true,links:0,pending:0,customers:[]};
  const rows=await sql<LegacyCrmRow[]>`select l.id::text as "leadId",b.source_key as "sourceKey",coalesce(nullif(src.name,''),nullif(l.source_name,''),l.source_code,'') as "sourceName",coalesce(l.campaign_name,'') as "campaignName",coalesce(l.car_name,'') as "carName",coalesce(l.registered_at,l.created_at)::text as "occurredAt",l.status_label as status
    from marketing.report_campaign_crm_links b join crm.leads l on coalesce(l.campaign_name,'')=b.crm_campaign_name and coalesce(l.car_name,'')=b.crm_car_name and b.source_key=(case when nullif(trim(l.source_code),'') is not null then 'code:'||trim(l.source_code) else 'name:'||trim(coalesce(l.source_name,'')) end)
    left join core.sources src on src.code=l.source_code
    where (${leadIds===undefined}::boolean or l.id=any(${leadIds??[]}::uuid[])) and b.merge_id is not distinct from ${o.mergeId}::uuid and (${o.mergeId}::uuid is not null or (b.provider,b.account_id,b.campaign_id)=(${o.provider},${o.accountId},${o.campaignId})) and not l.is_deleted
      and (coalesce(l.registered_at,l.created_at) at time zone 'Asia/Riyadh')::date between ${period?.from||REPORT_CAMPAIGN_START}::date and coalesce(${period?.to||null}::date,(now() at time zone 'Asia/Riyadh')::date)
      and not exists(select 1 from marketing.ad_tracking_resolved e where e.lead_id=l.id and e.match_count=1 and nullif(e.verified_account_id,'') is not null and nullif(e.verified_campaign_id,'') is not null and e.occurred_at>=${start}::timestamptz and e.occurred_at<=now())`;
  return {ready:true,links:links.filter(l=>l.carName!==null).length,pending:links.filter(l=>l.carName===null).length,customers:legacyReportCustomers(rows,links,campaigns,primaryKey)};
}
