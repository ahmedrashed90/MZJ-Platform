import type {getSql} from './_db.js';
import {listReportCatalog} from './_marketing-report-catalog.js';
import {listCampaignExclusions} from './_marketing-campaign-exclusions.js';
import {isCampaignExcluded} from '../shared/campaign-exclusions.js';
import {reportCrmLinksReady} from './_marketing-report-crm-links.js';
import {eligibleReportCampaigns,hiddenReportCampaign,reportKey,reportStartDay,REPORT_CAMPAIGN_START,validateReportMerge,type ReportMerge,type ApprovedReportPlan} from '../shared/marketing-unified-report.js';
type Sql=ReturnType<typeof getSql>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function listApprovedReportPlans(sql:Sql):Promise<ApprovedReportPlan[]>{
  const rows=await sql<{id:string;name:string;planNo:string;from:string|null;to:string|null}[]>`select p.id::text,p.name,coalesce(p.plan_no,'') as "planNo",nullif(c.payload->>'fundingFrom','') as "from",nullif(c.payload->>'fundingTo','') as "to"
    from marketing.work_plans p join marketing.campaigns c on c.id=p.id and not c.is_deleted
    where not p.is_deleted and p.kind='campaign' and p.review_status in ('publishing','published')
    order by p.created_at desc,p.id`;
  return rows.map(r=>({...r,from:reportStartDay(r.from),to:reportStartDay(r.to)})).filter(r=>!r.to||r.to>=REPORT_CAMPAIGN_START);
}
export async function reportMergesReady(sql:Sql){const [r]=await sql<{ready:boolean}[]>`select to_regclass('marketing.report_campaign_merges') is not null and to_regclass('marketing.report_campaign_merge_members') is not null and exists(select 1 from information_schema.columns where table_schema='marketing' and table_name='report_campaign_merges' and column_name='plan_id') as ready`;return Boolean(r?.ready);}
export async function listReportMerges(sql:Sql):Promise<ReportMerge[]>{
  if(!await reportMergesReady(sql))return [];
  const rows=await sql<{id:string;name:string;plan_id:string|null;provider:string;account_id:string;campaign_id:string;is_primary:boolean}[]>`select g.id::text,g.name,g.plan_id::text,m.provider,m.account_id,m.campaign_id,m.is_primary from marketing.report_campaign_merges g join marketing.report_campaign_merge_members m on m.merge_id=g.id order by g.updated_at desc,m.is_primary desc,m.provider,m.account_id,m.campaign_id`;
  const map=new Map<string,ReportMerge>();for(const r of rows){const k=reportKey(r.provider,r.account_id,r.campaign_id);let g=map.get(r.id);if(!g){g={id:r.id,name:r.name,planId:r.plan_id,primaryKey:'',memberKeys:[]};map.set(r.id,g);}g.memberKeys.push(k);if(r.is_primary)g.primaryKey=k;}
  return [...map.values()];
}
export async function saveReportMerge(sql:Sql,input:{id:string;planId:string;memberKeys:string[]},userId:string){
  if(!uuid.test(input.planId)||(input.id&&!uuid.test(input.id)))throw new Error('معرف الحملة غير صالح');
  if(!await reportMergesReady(sql))throw new Error('نفّذ تهيئة الحملات المعتمدة للتقارير أولًا.');
  return sql.begin(async transaction=>{
    const tx=transaction as unknown as Sql;
    await tx`lock table marketing.report_campaign_merges,marketing.report_campaign_merge_members in share row exclusive mode`;
    const groups=await listReportMerges(tx),plans=await listApprovedReportPlans(tx);
    const {rows}=await listReportCatalog(tx);
    const linksReady=await reportCrmLinksReady(tx);
    if(!linksReady)throw new Error('تهيئة ربط CRM غير مكتملة؛ لا يمكن نقل الدمج بأمان.');
    await tx`lock table marketing.report_campaign_crm_links in share row exclusive mode`;
    const retained=new Set(groups.flatMap(g=>g.memberKeys));
    const exclusions=await listCampaignExclusions(tx);
    const selectable=rows.filter(r=>retained.has(r.key)||(!isCampaignExcluded(exclusions,r.platform,r.accountId,r.campaignId)&&!hiddenReportCampaign(r)&&eligibleReportCampaigns([r]).length>0));
    const verified=validateReportMerge(plans.find(p=>p.id===input.planId),input.memberKeys,selectable,groups,input.id);
    let id=input.id;
    if(!id){const [created]=await tx<{id:string}[]>`insert into marketing.report_campaign_merges(name,plan_id,created_by) values(${verified.name},${verified.planId}::uuid,${userId}::uuid) returning id::text`;id=created.id;}
    else await tx`update marketing.report_campaign_merges set name=${verified.name},updated_at=now() where id=${id}::uuid`;
    const kept=verified.memberKeys.map(k=>{const [provider,account_id,campaign_id]=JSON.parse(k) as string[];return {provider,account_id,campaign_id};});
    await tx`update marketing.report_campaign_merge_members set is_primary=false where merge_id=${id}::uuid`;
    // Explicit removals detach aliases as standalone; they are never deleted.
    await tx`update marketing.report_campaign_crm_links b set merge_id=null where b.merge_id=${id}::uuid and not exists(select 1 from jsonb_to_recordset(${tx.json(kept)}::jsonb) as k(provider text,account_id text,campaign_id text) where (b.provider,b.account_id,b.campaign_id)=(k.provider,k.account_id,k.campaign_id))`;
    await tx`delete from marketing.report_campaign_merge_members m where m.merge_id=${id}::uuid and not exists(select 1 from jsonb_to_recordset(${tx.json(kept)}::jsonb) as k(provider text,account_id text,campaign_id text) where (m.provider,m.account_id,m.campaign_id)=(k.provider,k.account_id,k.campaign_id))`;
    // Move complete previous groups, including every saved CRM alias, in one transaction.
    for(const old of verified.adopted){
      await tx`update marketing.report_campaign_crm_links set merge_id=null where merge_id=${old.id}::uuid`;
      await tx`update marketing.report_campaign_merge_members set merge_id=${id}::uuid,is_primary=false where merge_id=${old.id}::uuid`;
      await tx`delete from marketing.report_campaign_merges where id=${old.id}::uuid and plan_id is null`;
    }
    for(const key of verified.memberKeys){const row=rows.find(r=>r.key===key)!;await tx`insert into marketing.report_campaign_merge_members(merge_id,provider,account_id,campaign_id,is_primary) values(${id}::uuid,${row.platform},${row.accountId},${row.campaignId},${key===verified.primaryKey}) on conflict(merge_id,provider,account_id,campaign_id) do update set is_primary=excluded.is_primary`;}
    await tx`update marketing.report_campaign_crm_links b set merge_id=${id}::uuid from marketing.report_campaign_merge_members m where m.merge_id=${id}::uuid and b.merge_id is null and (b.provider,b.account_id,b.campaign_id)=(m.provider,m.account_id,m.campaign_id)`;
    return {ok:true,id,planId:verified.planId};
  });
}
export async function deleteReportMerge(sql:Sql,id:string){
  if(!uuid.test(id)||!await reportMergesReady(sql))throw new Error('معرف الدمج غير صالح');
  return sql.begin(async transaction=>{const tx=transaction as unknown as Sql;await tx`lock table marketing.report_campaign_merges,marketing.report_campaign_merge_members in share row exclusive mode`;
    // Unassign the approved plan; keep its old group and every alias available for later adoption.
    const rows=await tx`update marketing.report_campaign_merges set plan_id=null,updated_at=now() where id=${id}::uuid and plan_id is not null returning id`;
    if(!rows.length)throw new Error('الدمج غير موجود');return {ok:true};});
}
