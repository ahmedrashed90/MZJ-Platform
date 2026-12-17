import type {getSql} from './_db.js';
import {marketingStrategyCampaignPendingCreativeReady} from './_marketing-workflow-schema.js';
type Sql=ReturnType<typeof getSql>;
export const PENDING_LINK_MIGRATION_MESSAGE='شغّل ملف SQL الخاص بالربط المبدئي (schema-29) على قاعدة البيانات أولًا.';
export async function requirePendingCreativeReady(sql:Sql){
  if(!(await marketingStrategyCampaignPendingCreativeReady(sql)))throw new Error(PENDING_LINK_MIGRATION_MESSAGE);
}
/** Saves campaign-level links (no group/ad yet). A line that already has a complete link is never downgraded. */
export async function savePendingCampaignLinks(tx:any,user:{id:string},today:string,
  link:{platform:string;accountId:string;campaignId:string;campaignName:string},lineIds:string[],groupByLine:Map<string,{id:string;name:string}>=new Map()){
  const saved:string[]=[];
  for(const lineId of lineIds){
    const group=groupByLine.get(lineId);
    const rows=await tx`insert into marketing.strategy_campaign_links
      (line_id,platform,account_id,campaign_id,campaign_name,ad_group_id,ad_group_name,ad_id,ad_name,creative_id,creative_pending,linked_on,linked_by)
      values(${lineId}::uuid,${link.platform},${link.accountId},${link.campaignId},${link.campaignName},${group?.id||null},${group?.name||null},null,null,null,true,${today}::date,${user.id}::uuid)
      on conflict(line_id) do update set platform=excluded.platform,account_id=excluded.account_id,campaign_id=excluded.campaign_id,
        campaign_name=excluded.campaign_name,ad_group_id=excluded.ad_group_id,ad_group_name=excluded.ad_group_name,creative_pending=true,updated_at=now()
      where marketing.strategy_campaign_links.ad_id is null returning line_id::text`;
    if(rows.length)saved.push(lineId);
  }
  return saved;
}
/** A completed link clears the pending flag. */
export async function clearPendingFlag(tx:any,lineIds:string[]){
  await tx`update marketing.strategy_campaign_links set creative_pending=false where line_id=any(${lineIds}::uuid[]) and creative_pending`;
}
