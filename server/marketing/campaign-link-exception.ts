import type { SessionUser } from '../_auth.js';
import type { getSql } from '../_db.js';
import { isPlatformAdmin } from '../../shared/system-access.js';
import { W } from '../../shared/marketing-workflow-labels.js';
import { classifyWorkPublicationTiming } from '../../shared/marketing-publication-timing.js';

type Sql = ReturnType<typeof getSql>;
const ACTION = 'work_campaign_link_timing_exception';
type Identity = {platform:string;accountId:string;campaignId:string};
/** The first link day remains factual. A waiver only changes its classification,
 * and is recorded by the authenticated administrator on the exact line/identity. */
export function campaignLinkExceptionReason(user:SessionUser, value:unknown):string {
  if (value === undefined || value === null) return '';
  if (!isPlatformAdmin(user)) throw new Error(W.denied);
  if (typeof value !== 'string' || value.trim().length<5 || value.trim().length>500) throw new Error('اكتب سبب استثناء تأخر الربط (من 5 إلى 500 حرف).');
  return value.trim();
}
export async function recordCampaignLinkExceptions(tx:any,user:SessionUser,reason:string,planId:string,identity:Identity,lineIds:string[],strategy:boolean) {
  if (!reason) return [] as string[];
  // Defense in depth: the caller must have checked role before any mutation.
  if (!isPlatformAdmin(user)) throw new Error(W.denied);
  const rows=await tx`select l.id::text, l.scheduled_on::text as scheduled_on, link.linked_on::text
    from marketing.work_plan_items l
    join marketing.strategy_campaign_links link on link.line_id=l.id
    where l.plan_id=${planId}::uuid and l.id=any(${lineIds}::uuid[])`;
  const fundingRows=strategy?await tx`select line_id::text,funding_on::text from marketing.strategy_plan_line_meta where line_id=any(${lineIds}::uuid[])`:[];
  const funding=new Map<string,string>(fundingRows.map((r:any)=>[r.line_id,r.funding_on]));
  const excused:string[]=[];
  for(const row of rows){
    const plannedOn=funding.get(row.id)||row.scheduled_on;
    if(classifyWorkPublicationTiming(plannedOn,true,row.linked_on)!=='late')continue;
    await tx`insert into audit.activity_log(user_id,system_code,action,entity_type,entity_id,after_data)
      values(${user.id}::uuid,'marketing',${ACTION},'marketing_work_plan_item',${row.id},${tx.json({planId,...identity,linkedOn:row.linked_on,plannedOn,reason,actorName:user.fullName})})`;
    excused.push(row.id);
  }
  // A concurrently refreshed first-link date can leave no late lines. A valid
  // link still succeeds, without an audit entry or invented exception.
  // Administrator authorization and nonempty reason are checked before writes.
  return excused;
}
/** Audit entries are scoped to the exact saved ad campaign and its original link
 * day, and never reclassify a different campaign following a later re-link. */
export async function campaignLinkExceptions(sql:Sql,lineIds:string[]) {
  if(!lineIds.length)return new Map<string,string>();
  const rows=await sql<{line_id:string;reason:string}[]>`select distinct on (l.line_id) l.line_id::text,a.after_data->>'reason' as reason
    from marketing.strategy_campaign_links l join audit.activity_log a on a.entity_id=l.line_id::text
    where l.line_id=any(${lineIds}::uuid[]) and a.system_code='marketing' and a.action=${ACTION} and a.entity_type='marketing_work_plan_item'
      and a.after_data->>'platform'=l.platform and a.after_data->>'accountId'=l.account_id
      and a.after_data->>'campaignId'=l.campaign_id and a.after_data->>'linkedOn'=l.linked_on::text
    order by l.line_id,a.created_at desc,a.id desc`;
  return new Map(rows.map(row=>[row.line_id,row.reason]));
}
