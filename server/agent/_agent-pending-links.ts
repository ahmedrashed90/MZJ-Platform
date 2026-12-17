import { getSql } from "../_db.js";
import { createNotification, notificationDedupe } from "../_notifications.js";
import { createProposal } from "./_agent-proposals.js";
import { marketingStrategyCampaignPendingCreativeReady } from "../_marketing-workflow-schema.js";

/**
 * «استكمال الربط»: posts linked to a campaign only (the platform had no ad yet) whose campaign NOW has verified ads in the catalog.
 * The manager only tells the owner (notification + one inbox entry per campaign); it never picks an ad and never saves a link.
 */
export const PENDING_LINK_REF = "pendinglink";
export async function watchPendingCreativeLinks(day: string) {
  const sql = getSql();
  if (!(await marketingStrategyCampaignPendingCreativeReady(sql))) return { created: 0 };
  const rows = await sql<{ platform: string; account_id: string; campaign_id: string; campaign_name: string; plan_name: string; posts: string }[]>`
    select l.platform,l.account_id,l.campaign_id,max(l.campaign_name) as campaign_name,max(p.name) as plan_name,count(*)::text as posts
    from marketing.strategy_campaign_links l
    join marketing.work_plan_items i on i.id=l.line_id and not i.is_deleted
    join marketing.work_plans p on p.id=i.plan_id and not p.is_deleted
    where l.creative_pending
      and exists(select 1 from marketing.ad_tracking_catalog c where c.provider=l.platform and c.account_id=l.account_id and c.campaign_id=l.campaign_id and c.ad_id<>'')
    group by l.platform,l.account_id,l.campaign_id`;
  let created = 0;
  for (const row of rows) {
    const ref = `${PENDING_LINK_REF}:${row.platform}:${row.campaign_id}`.slice(0, 80);
    const [open] = await sql<{ id: string }[]>`select id::text from marketing.agent_proposals where target_ref=${ref} and status='pending' limit 1`;
    const title = `استكمال ربط: ${row.campaign_name || row.campaign_id}`;
    const body = `ظهرت إعلانات للحملة «${row.campaign_name || row.campaign_id}» (${row.plan_name}). ${row.posts} منشور مربوط مبدئيًا وينتظر اختيار المجموعة والإعلان. افتح الداش بورد ← قسم النشر ← زر «استكمال».`;
    await createNotification({
      systemCode: "marketing", eventType: "agent_pending_link_ready", title, body, entityType: "agent_alert", actionUrl: "/marketing", severity: "warning",
      actorName: "مدير التسويق الذكي", audienceUserIds: String(process.env.MZJ_AGENT_ALERT_USER_IDS || "").split(",").map((v) => v.trim()).filter(Boolean),
      metadata: { posts: Number(row.posts), campaignId: row.campaign_id, day }, dedupeKey: notificationDedupe("agent-alert", ref, row.posts, day),
    }).then((id) => { if (id) created += 1; });
    if (!open) { try { await createProposal({ kind: "other", title, body, target_ref: ref }); } catch (error) { console.warn("Pending link proposal failed", error instanceof Error ? error.message : error); } }
  }
  return { created };
}
