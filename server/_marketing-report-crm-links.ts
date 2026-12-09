/** Read-only CRM queries; writes are restricted to the independent report link table. */
import type {getSql} from './_db.js';
import {trackingStart} from './_forward-ad-tracking.js';
import {REPORT_CAMPAIGN_START,reportKey,type ReportCampaign} from '../shared/marketing-unified-report.js';
import {legacySourcePlatform,legacySourceProvider,validateLegacyCrmLinks,legacyReportCustomers,type LegacyCrmLink,type LegacyCrmOption,type LegacyCrmRow} from '../shared/marketing-report-crm-links.js';
type Sql=ReturnType<typeof getSql>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type LinkRow={provider:string;account_id:string;campaign_id:string;source_key:string;crm_campaign_name:string};
type OptionRow={sourceKey:string;sourceName:string;campaignName:string;customers:number;occupied:boolean};
export async function reportCrmLinksReady(sql:Sql){const [r]=await sql<{ready:boolean}[]>`select to_regclass('marketing.report_campaign_crm_links') is not null as ready`;return Boolean(r?.ready);}
export async function listReportCrmLinks(sql:Sql,id:string):Promise<LegacyCrmLink[]>{
  const rows=await sql<LinkRow[]>`select provider,account_id,campaign_id,source_key,crm_campaign_name from marketing.report_campaign_crm_links where merge_id=${id}::uuid order by provider,source_key,crm_campaign_name`;
  return rows.map(r=>({campaignKey:reportKey(r.provider,r.account_id,r.campaign_id),sourceKey:r.source_key,campaignName:r.crm_campaign_name}));
}
// Match the campaign, source and status columns displayed by the CRM database page.
// Include only customers registered before activation. No fuzzy matching or historical event creation.
async function listLegacyOptions(sql:Sql,id:string,start:string,providers:Set<string>):Promise<LegacyCrmOption[]>{
  const rows=await sql<OptionRow[]>`with legacy as (
    select l.id, l.campaign_name as name,
      case when nullif(trim(l.source_code),'') is not null then 'code:'||trim(l.source_code) else 'name:'||trim(coalesce(l.source_name,'')) end as source_key,
      coalesce(nullif(src.name,''),nullif(l.source_name,''),l.source_code,'') as source_name
    from crm.leads l left join core.sources src on src.code=l.source_code
    where not l.is_deleted and nullif(trim(l.campaign_name),'') is not null
      and l.created_at<${start}::timestamptz and coalesce(l.registered_at,l.created_at)<${start}::timestamptz
      and (coalesce(l.registered_at,l.created_at) at time zone 'Asia/Riyadh')::date >= ${REPORT_CAMPAIGN_START}::date
      and not exists(select 1 from marketing.ad_tracking_resolved e where e.lead_id=l.id and e.match_count=1 and e.occurred_at>=${start}::timestamptz)
  ) select a.source_key as "sourceKey",max(a.source_name) as "sourceName",a.name as "campaignName",count(distinct a.id)::int as customers,
      coalesce(bool_or(b.merge_id<>${id}::uuid),false) as occupied
    from legacy a left join marketing.report_campaign_crm_links b on b.source_key=a.source_key and b.crm_campaign_name=a.name
    group by a.source_key,a.name order by max(a.source_name),a.name`;
  return rows.flatMap(r=>{const platform=legacySourcePlatform(r.sourceKey),provider=legacySourceProvider(platform);return providers.has(provider)?[{...r,platform,provider}]:[];});
}
export async function reportCrmLinkOptions(sql:Sql,id:string,campaigns:Pick<ReportCampaign,'key'|'provider'>[]){
  const ready=await reportCrmLinksReady(sql),start=await trackingStart(sql);
  if(!ready||!start)return {ok:true as const,ready:false,options:[],links:[]};
  const [options,links]=await Promise.all([listLegacyOptions(sql,id,start,new Set(campaigns.map(c=>c.provider))),listReportCrmLinks(sql,id)]);
  return {ok:true as const,ready:true,options,links};
}
export async function saveReportCrmLinks(sql:Sql,id:string,links:LegacyCrmLink[],userId:string){
  if(!uuid.test(id)||!await reportCrmLinksReady(sql))throw new Error('نفّذ تهيئة ربط تقارير CRM أولًا.');
  const start=await trackingStart(sql);if(!start)throw new Error('التتبع الجديد غير مفعّل.');
  return sql.begin(async transaction=>{
    const tx=transaction as unknown as Sql;
    // Same lock ordering as merge edits; serializes link claims across reports.
    await tx`lock table marketing.report_campaign_merges,marketing.report_campaign_merge_members in share row exclusive mode`;
    await tx`lock table marketing.report_campaign_crm_links in share row exclusive mode`;
    const members=await tx<{provider:string;account_id:string;campaign_id:string}[]>`select provider,account_id,campaign_id from marketing.report_campaign_merge_members where merge_id=${id}::uuid`;
    if(!members.length)throw new Error('الحملة المدمجة غير موجودة.');
    const campaigns=members.map(m=>({key:reportKey(m.provider,m.account_id,m.campaign_id),provider:m.provider}));
    const existing=await listReportCrmLinks(tx,id),options=await listLegacyOptions(tx,id,start,new Set(members.map(m=>m.provider)));
    const verified=validateLegacyCrmLinks(links,campaigns,options,existing);
    await tx`delete from marketing.report_campaign_crm_links where merge_id=${id}::uuid`;
    for(const link of verified){const m=members.find(m=>reportKey(m.provider,m.account_id,m.campaign_id)===link.campaignKey)!;
      await tx`insert into marketing.report_campaign_crm_links(merge_id,provider,account_id,campaign_id,source_key,crm_campaign_name,created_by) values(${id}::uuid,${m.provider},${m.account_id},${m.campaign_id},${link.sourceKey},${link.campaignName},${userId}::uuid)`;
    }
    return {ok:true};
  });
}
export async function readLegacyReportCustomers(sql:Sql,id:string,start:string,campaigns:ReportCampaign[]){
  if(!await reportCrmLinksReady(sql))return {ready:false,links:0,customers:[]};
  const links=await listReportCrmLinks(sql,id);if(!links.length)return {ready:true,links:0,customers:[]};
  const rows=await sql<LegacyCrmRow[]>`select l.id::text as "leadId",b.source_key as "sourceKey",l.campaign_name as "campaignName",coalesce(l.registered_at,l.created_at)::text as "occurredAt",l.status_label as status
    from marketing.report_campaign_crm_links b join crm.leads l on l.campaign_name=b.crm_campaign_name and b.source_key=(case when nullif(trim(l.source_code),'') is not null then 'code:'||trim(l.source_code) else 'name:'||trim(coalesce(l.source_name,'')) end)
    where b.merge_id=${id}::uuid and not l.is_deleted and l.created_at<${start}::timestamptz and coalesce(l.registered_at,l.created_at)<${start}::timestamptz
      and (coalesce(l.registered_at,l.created_at) at time zone 'Asia/Riyadh')::date >= ${REPORT_CAMPAIGN_START}::date
      and not exists(select 1 from marketing.ad_tracking_resolved e where e.lead_id=l.id and e.match_count=1 and e.occurred_at>=${start}::timestamptz)`;
  return {ready:true,links:links.length,customers:legacyReportCustomers(rows,links,campaigns)};
}
