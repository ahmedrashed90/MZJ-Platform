import type {getSql} from './_db.js';
import {listReportCatalog} from './_marketing-report-catalog.js';
import {reportCrmLinksReady} from './_marketing-report-crm-links.js';
import {eligibleReportCampaigns,hiddenReportCampaign,reportKey,validateReportMerge,type ReportMerge} from '../shared/marketing-unified-report.js';
type Sql=ReturnType<typeof getSql>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function reportMergesReady(sql:Sql){const [r]=await sql<{ready:boolean}[]>`select to_regclass('marketing.report_campaign_merges') is not null and to_regclass('marketing.report_campaign_merge_members') is not null as ready`;return Boolean(r?.ready);}
export async function listReportMerges(sql:Sql):Promise<ReportMerge[]>{
  if(!await reportMergesReady(sql))return [];
  const rows=await sql<{id:string;name:string;provider:string;account_id:string;campaign_id:string;is_primary:boolean}[]>`select g.id::text,g.name,m.provider,m.account_id,m.campaign_id,m.is_primary from marketing.report_campaign_merges g join marketing.report_campaign_merge_members m on m.merge_id=g.id order by g.updated_at desc,m.is_primary desc,m.provider`;
  const map=new Map<string,ReportMerge>();for(const r of rows){const k=reportKey(r.provider,r.account_id,r.campaign_id);let g=map.get(r.id);if(!g){g={id:r.id,name:r.name,primaryKey:'',memberKeys:[]};map.set(r.id,g);}g.memberKeys.push(k);if(r.is_primary)g.primaryKey=k;}
  return [...map.values()];
}
export async function saveReportMerge(sql:Sql,input:{id:string;primaryKey:string;memberKeys:string[]},userId:string){
  if(input.id&&!uuid.test(input.id))throw new Error('معرف الدمج غير صالح');
  if(!await reportMergesReady(sql))throw new Error('نفّذ تهيئة جداول دمج التقارير أولًا.');
  return sql.begin(async transaction=>{
    const tx=transaction as unknown as Sql;
    await tx`lock table marketing.report_campaign_merges,marketing.report_campaign_merge_members in share row exclusive mode`;
    const groups=await listReportMerges(tx);
    if(input.id&&!groups.some(g=>g.id===input.id))throw new Error('الدمج غير موجود');
    const occupied=new Set(groups.filter(g=>g.id!==input.id).flatMap(g=>g.memberKeys));
    const {rows}=await listReportCatalog(tx);
    const linksReady=await reportCrmLinksReady(tx);
    if(linksReady)await tx`lock table marketing.report_campaign_crm_links in share row exclusive mode`;
    const verified=validateReportMerge(input.primaryKey,input.memberKeys,eligibleReportCampaigns(rows).filter(r=>!hiddenReportCampaign(r)||groups.some(g=>g.id===input.id&&g.memberKeys.includes(r.key))),occupied);
    let id=input.id;
    if(id){await tx`update marketing.report_campaign_merges set name=${verified.name},updated_at=now() where id=${id}::uuid`;// Keep identical members so report-only CRM links survive edits. Removed members retain their own reporting links as standalone aliases.
      await tx`update marketing.report_campaign_merge_members set is_primary=false where merge_id=${id}::uuid`;
      const kept=verified.memberKeys.map(k=>{const [provider,account_id,campaign_id]=JSON.parse(k) as string[];return {provider,account_id,campaign_id};});
      if(linksReady)await tx`update marketing.report_campaign_crm_links b set merge_id=null where b.merge_id=${id}::uuid and not exists(select 1 from jsonb_to_recordset(${tx.json(kept)}::jsonb) as k(provider text,account_id text,campaign_id text) where (b.provider,b.account_id,b.campaign_id)=(k.provider,k.account_id,k.campaign_id))`;
      await tx`delete from marketing.report_campaign_merge_members m where m.merge_id=${id}::uuid and not exists(select 1 from jsonb_to_recordset(${tx.json(kept)}::jsonb) as k(provider text,account_id text,campaign_id text) where (m.provider,m.account_id,m.campaign_id)=(k.provider,k.account_id,k.campaign_id))`;}
    else{const [created]=await tx<{id:string}[]>`insert into marketing.report_campaign_merges(name,created_by) values(${verified.name},${userId}::uuid) returning id::text`;id=created.id;}
    for(const key of verified.memberKeys){const row=rows.find(r=>r.key===key)!;await tx`insert into marketing.report_campaign_merge_members(merge_id,provider,account_id,campaign_id,is_primary) values(${id}::uuid,${row.platform},${row.accountId},${row.campaignId},${key===verified.primaryKey}) on conflict(merge_id,provider) do update set is_primary=excluded.is_primary`;}
    if(linksReady)await tx`update marketing.report_campaign_crm_links b set merge_id=${id}::uuid from marketing.report_campaign_merge_members m where m.merge_id=${id}::uuid and b.merge_id is null and (b.provider,b.account_id,b.campaign_id)=(m.provider,m.account_id,m.campaign_id)`;
    return {ok:true,id};
  });
}
export async function deleteReportMerge(sql:Sql,id:string){
  if(!uuid.test(id)||!await reportMergesReady(sql))throw new Error('معرف الدمج غير صالح');
  return sql.begin(async transaction=>{const tx=transaction as unknown as Sql;await tx`lock table marketing.report_campaign_merges,marketing.report_campaign_merge_members in share row exclusive mode`;if(await reportCrmLinksReady(tx)){await tx`lock table marketing.report_campaign_crm_links in share row exclusive mode`;await tx`update marketing.report_campaign_crm_links set merge_id=null where merge_id=${id}::uuid`;}const rows=await tx`delete from marketing.report_campaign_merges where id=${id}::uuid returning id`;if(!rows.length)throw new Error('الدمج غير موجود');return {ok:true};});
}
