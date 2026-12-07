import { getSql } from "../_db.js";
import { createProposal, ensureProposalSchema } from "./_agent-proposals.js";
import { taskPlanPreview } from "./_agent-taskplan-preview.js";
import { createNotification, notificationDedupe } from "../_notifications.js";
import { notifyAgent } from "./_agent-notify.js";
import { buildSnapshot } from "./_agent-taskcreate.js";

/**
 * Watcher for approved ideas. Runs inside the existing hourly agent-alerts tick (no extra cron, no Claude call).
 * When the suggested ideas for the next agenda month are complete (4 tasks x 9) it adds ONE entry to the approvals inbox,
 * once per month, telling the owner the draft is ready. The month watched is the one after the latest existing agenda (first: month 3 of 2027). It creates no task, agenda or campaign and sends no dates.
 */
/** The system starts from agenda month 3 of 2027: months 12 / 1 / 2 are already done by hand. */
export const FIRST_WATCHED_MONTH = { year: 2027, month: 3 };

/** Pure: the month after the latest agenda that already exists (never earlier than the first watched month). */
export function monthAfter(latest: { year: number; month: number } | null) {
  const next = latest ? (latest.month === 12 ? { year: latest.year + 1, month: 1 } : { year: latest.year, month: latest.month + 1 }) : FIRST_WATCHED_MONTH;
  const before = next.year < FIRST_WATCHED_MONTH.year || (next.year === FIRST_WATCHED_MONTH.year && next.month < FIRST_WATCHED_MONTH.month);
  return before ? FIRST_WATCHED_MONTH : next;
}

/** An agenda belongs to the month its first idea is published (publishing starts around the 4th of the agenda month). */
export async function nextAgendaMonth() {
  const sql = getSql();
  const rows = await sql<{ y: number; m: number }[]>`
    select extract(year from first_day)::int as y, extract(month from first_day)::int as m from (
      select min(l.scheduled_on) as first_day
      from marketing.work_plan_items l join marketing.work_plans p on p.id=l.plan_id
      where l.is_deleted=false and p.is_deleted=false and p.kind='agenda' and l.scheduled_on is not null
      group by p.id
    ) t order by y desc, m desc limit 1`;
  return monthAfter(rows[0] ? { year: rows[0].y, month: rows[0].m } : null);
}

export const draftRef = (year: number, month: number) => `taskdraft:${year}-${String(month).padStart(2, "0")}`;

export type SubmitResult = { month: string; created: boolean; reason: string | null; proposalId?: string };

/**
 * Builds the month's draft (rules only, no Claude) and, when the 36 ideas are complete, sends it to the owner:
 * one approvals-inbox entry + one bell notification. Creates no task, agenda or campaign.
 * `onDemand` (the owner asked for it): a new round is allowed after the previous one was rejected / changes were requested.
 * Automatic (hourly watcher): once per month, whatever the earlier decision was.
 */
export async function submitTaskDraft(year: number, month: number, onDemand: boolean): Promise<SubmitResult> {
  const label = `${year}-${month}`;
  const ref = draftRef(year, month);
  await ensureProposalSchema();
  const sql = getSql();
  const existing = await sql<{ id: string; status: string }[]>`select id::text, status from marketing.agent_proposals where target_ref=${ref} order by created_at desc`;
  if (!onDemand && existing.length) return { month: label, created: false, reason: "already-proposed" };
  if (onDemand && existing.some((row) => row.status === "pending" || row.status === "approved")) return { month: label, created: false, reason: "already-proposed", proposalId: existing[0].id };
  const preview = await taskPlanPreview({ year, month });
  if (!preview.ok) {
    await notifyAgent({ eventType: "agent_taskdraft_failed", title: `تعذر تجهيز مسودة شهر ${month} ${year}`, body: String(preview.error || "تعذر قراءة الأفكار من الاستراتيجية"), severity: "danger", entityType: "agent_taskdraft", entityId: ref, dedupeScope: "agent-taskdraft-failed", dedupeId: `${ref}:${new Date().toISOString().slice(0, 10)}` });
    return { month: label, created: false, reason: "preview-failed" };
  }
  if (!preview.allComplete) {
    const lacking = preview.tasks.map((t) => ({ name: t.name, short: t.rows.filter((r) => r.missing).length })).filter((t) => t.short > 0);
    const total = lacking.reduce((n, t) => n + t.short, 0);
    const none = preview.tasks.every((t) => t.rows.every((r) => r.missing));
    await notifyAgent({
      eventType: "agent_ideas_short", severity: "warning", entityType: "agent_taskdraft", entityId: ref,
      title: none ? `لا توجد أفكار معتمدة تناسب شهر ${month} ${year}` : `أفكار شهر ${month} ${year} غير كافية: ينقص ${total} من 36`,
      body: `${lacking.map((t) => `${t.name}: ينقص ${t.short}`).join(" · ")}. اعتمد أفكارًا تناسب مناسبات وموسم فترة النشر ثم أعد طلب المسودة.`,
      dedupeScope: "agent-ideas-short", dedupeId: `${ref}:${lacking.map((t) => `${t.name}${t.short}`).join(",")}:${new Date().toISOString().slice(0, 10)}`,
      metadata: { year, month, total },
    });
    return { month: label, created: false, reason: "ideas-incomplete" };
  }
  const issues = preview.draft?.violations.length || 0;
  const round = existing.length + 1;
  const snapshot = buildSnapshot(preview as unknown as Parameters<typeof buildSnapshot>[0], year, month);
  const created = await createProposal({
    kind: "other", target_ref: ref, taskDraft: snapshot, __rulesBuilt: true,
    title: `مسودة تكليفات شهر ${month} ${year} جاهزة للمراجعة${round > 1 ? ` (المرة ${round})` : ""}`,
    body: `الأفكار المقترحة اكتملت (36 فكرة في 4 تكليفات). افتح تبويب «تجهيز التكليفات» واختر الشهر لمراجعة المنفذين والتواريخ وتصدير PDF لكل تكليف.${issues ? ` فيه ${issues} ملاحظة على القواعد تحتاج نظرتك.` : " ولا توجد ملاحظات على القواعد."} بعد موافقتك ينشئ المدير التاسكات الأربعة والأجندة والحملة بنفس هذه المسودة. لا يُنشأ شيء قبل موافقتك.`,
  });
  // Bell notification. Recipients: MZJ_AGENT_ALERT_USER_IDS when set, otherwise the system administrators see it (same as the other agent alerts).
  const audience = String(process.env.MZJ_AGENT_ALERT_USER_IDS || "").split(",").map((v) => v.trim()).filter(Boolean);
  await createNotification({
    systemCode: "marketing", eventType: "agent_taskdraft_ready", title: `مسودة تكليفات شهر ${month} ${year} جاهزة لمراجعتك`,
    body: issues ? `36 فكرة في 4 تكليفات، وفيها ${issues} ملاحظة على القواعد. اعتمدها أو اطلب تعديلها من صندوق الموافقات.` : "36 فكرة في 4 تكليفات. اعتمدها أو اطلب تعديلها من صندوق الموافقات.",
    entityType: "agent_taskdraft", entityId: ref, actionUrl: "/marketing/agent", severity: "warning", actorName: "مدير التسويق الذكي",
    audienceUserIds: audience, metadata: { year, month, issues, round },
    dedupeKey: notificationDedupe("agent-taskdraft", ref, round),
  }).catch((error) => console.warn("Task draft notification failed", error instanceof Error ? error.message : error));
  return { month: label, created: true, reason: null, proposalId: created.id };
}

export async function watchTaskDraft(_now = new Date()) {
  const { year, month } = await nextAgendaMonth();
  return submitTaskDraft(year, month, false);
}
