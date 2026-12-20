import { getSql } from "../_db.js";
import { strategyRead } from "./_agent-strategy-client.js";
import { pendingCount } from "./_agent-proposals.js";

/**
 * Live dashboard for the AI manager. STRICTLY READ-ONLY: SELECT statements and a read-only strategy gateway call.
 * It never writes and never touches any existing logic; it only reports what the system looks like right now
 * (Riyadh time), so the manager can flag what needs attention without being asked.
 */
const TZ = "Asia/Riyadh";
const TASK_STATUSES = ["in_progress", "submitted", "revision", "editing", "approved", "rejected", "inquiry"];
/** One task = 9 ideas = 4 video + 5 image (workflow rule). */
export const IDEAS_PER_TASK = { total: 9, video: 4, image: 5 } as const;

function day(value: unknown) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : String(value).slice(0, 10);
}
export function riyadhToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
function addDays(iso: string, n: number) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const text = (v: unknown, max = 120) => String(v ?? "").slice(0, max);

type ItemRow = { task_no: string; task_name: string; item_id: string; idea_name: string; media_kind: string; status: string; due_on: unknown; assignee: string; submitted_at: unknown; review_note: string; wait_days: number | null; late_days: number | null };
function mapItem(r: ItemRow) {
  return {
    taskNo: r.task_no, taskName: text(r.task_name, 80), itemId: r.item_id, idea: text(r.idea_name, 100), kind: r.media_kind, status: r.status,
    assignee: r.assignee, dueOn: day(r.due_on), submittedAt: r.submitted_at ? new Date(String(r.submitted_at)).toISOString() : null,
    waitingDays: r.wait_days, lateDays: r.late_days, note: text(r.review_note, 160),
  };
}

export async function liveSnapshot() {
  const sql = getSql();
  const today = riyadhToday();
  const tomorrow = addDays(today, 1);
  const weekEnd = addDays(today, 7);

  const [byStatus, waiting, overdue, revisions, dueSoon, perAssignee, publishing, publishFailed, noCaption, tasksActive] = await Promise.all([
    sql<{ status: string; n: string }[]>`
      select i.status, count(*)::text as n from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id
      where t.is_deleted=false group by i.status`,
    // Files uploaded and waiting for review: the item is `submitted`.
    sql<ItemRow[]>`
      select t.task_no, t.name as task_name, i.id::text as item_id, i.idea_name, i.media_kind, i.status, i.due_on, u.full_name as assignee,
             i.submitted_at, i.review_note,
             (${today}::date - (i.submitted_at at time zone ${TZ})::date)::int as wait_days, null::int as late_days
      from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id join core.users u on u.id=i.assigned_to
      where t.is_deleted=false and i.status='submitted'
      order by i.submitted_at asc nulls last limit 60`,
    sql<ItemRow[]>`
      select t.task_no, t.name as task_name, i.id::text as item_id, i.idea_name, i.media_kind, i.status, i.due_on, u.full_name as assignee,
             i.submitted_at, i.review_note, null::int as wait_days, (${today}::date - i.due_on)::int as late_days
      from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id join core.users u on u.id=i.assigned_to
      where t.is_deleted=false and i.status in ('in_progress','revision','editing') and i.due_on < ${today}::date
      order by i.due_on asc limit 60`,
    sql<ItemRow[]>`
      select t.task_no, t.name as task_name, i.id::text as item_id, i.idea_name, i.media_kind, i.status, i.due_on, u.full_name as assignee,
             i.submitted_at, i.review_note, null::int as wait_days, (${today}::date - i.due_on)::int as late_days
      from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id join core.users u on u.id=i.assigned_to
      where t.is_deleted=false and i.status in ('revision','editing')
      order by i.due_on asc limit 60`,
    sql<ItemRow[]>`
      select t.task_no, t.name as task_name, i.id::text as item_id, i.idea_name, i.media_kind, i.status, i.due_on, u.full_name as assignee,
             i.submitted_at, i.review_note, null::int as wait_days, (${today}::date - i.due_on)::int as late_days
      from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id join core.users u on u.id=i.assigned_to
      where t.is_deleted=false and i.status='in_progress' and i.due_on >= ${today}::date and i.due_on <= ${addDays(today, 3)}::date
      order by i.due_on asc limit 60`,
    sql<{ assignee: string; status: string; n: string }[]>`
      select u.full_name as assignee, i.status, count(*)::text as n
      from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id join core.users u on u.id=i.assigned_to
      where t.is_deleted=false and i.status in ('in_progress','submitted','revision','editing','inquiry')
      group by u.full_name, i.status`,
    sql<{ publish_date: unknown; status: string; platform: string | null; post_type: string | null; n: string }[]>`
      select s.publish_date, s.status, pl.name as platform, pt.name as post_type, count(*)::text as n
      from marketing.publish_schedule s left join marketing.platforms pl on pl.id=s.platform_id left join marketing.platform_post_types pt on pt.id=s.post_type_id
      where s.publish_date in (${today}::date, ${tomorrow}::date)
      group by s.publish_date, s.status, pl.name, pt.name order by s.publish_date, pl.name`,
    sql<{ publish_date: unknown; platform: string | null; post_type: string | null; caption: string | null }[]>`
      select s.publish_date, pl.name as platform, pt.name as post_type, s.caption
      from marketing.publish_schedule s left join marketing.platforms pl on pl.id=s.platform_id left join marketing.platform_post_types pt on pt.id=s.post_type_id
      where s.status='failed' and s.publish_date >= ${addDays(today, -7)}::date order by s.publish_date desc limit 30`,
    // Agenda/campaign lines coming up within 7 days that still have no caption.
    sql<{ plan_no: string; plan_name: string; kind: string; scheduled_on: unknown; idea_name: string; item_status: string }[]>`
      select p.plan_no, p.name as plan_name, p.kind, l.scheduled_on, i.idea_name, i.status as item_status
      from marketing.work_plan_items l join marketing.work_plans p on p.id=l.plan_id join marketing.work_items i on i.id=l.product_id
      where l.is_deleted=false and p.is_deleted=false and p.kind='agenda'
        and l.scheduled_on >= ${today}::date and l.scheduled_on <= ${weekEnd}::date and btrim(coalesce(l.caption,''))=''
        and not exists(select 1 from marketing.platform_post_types spt join marketing.platforms spf on spf.id=spt.platform_id where spt.id=l.post_type_id and lower(spf.code) like '%snap%' and spt.name ~* 'spotlight|سبوت[[:space:]]*لايت')
      order by l.scheduled_on asc, i.idea_name limit 60`,
    sql<{ n: string }[]>`select count(*)::text as n from marketing.work_tasks where is_deleted=false and status='active'`,
  ]);

  const statusCounts = Object.fromEntries(TASK_STATUSES.map((s) => [s, 0])) as Record<string, number>;
  for (const r of byStatus) statusCounts[r.status] = Number(r.n);

  const assigneeMap = new Map<string, Record<string, number>>();
  for (const r of perAssignee) {
    const row = assigneeMap.get(r.assignee) || {};
    row[r.status] = Number(r.n);
    assigneeMap.set(r.assignee, row);
  }
  const assignees = [...assigneeMap.entries()].map(([name, c]) => ({ name, inProgress: c.in_progress || 0, submitted: c.submitted || 0, revision: (c.revision || 0) + (c.editing || 0) }))
    .sort((a, b) => b.submitted - a.submitted || b.inProgress - a.inProgress);

  const pub = { today: [] as unknown[], tomorrow: [] as unknown[] };
  const pubTotals = { today: { total: 0, waiting: 0, published: 0, failed: 0 }, tomorrow: { total: 0, waiting: 0, published: 0, failed: 0 } };
  for (const r of publishing) {
    const d = day(r.publish_date);
    const key = d === today ? "today" : "tomorrow";
    const n = Number(r.n);
    pub[key].push({ platform: r.platform || "—", postType: r.post_type || "—", status: r.status, count: n });
    const t = pubTotals[key];
    t.total += n;
    if (r.status === "published") t.published += n; else if (r.status === "failed") t.failed += n; else t.waiting += n;
  }

  // Idea stock vs what the next four tasks need (9 ideas each = 4 video + 5 image). Strategy gateway is read-only.
  type StockRow = { approvedUnused?: number; video?: number; image?: number };
  let stock: { ok: boolean; error?: string; rows?: { label: string; unused: number; video: number; image: number; videoGap: number; imageGap: number; enough: boolean }[] } = { ok: false };
  try {
    const res = (await strategyRead("idea_stock", {})) as { ok?: boolean; error?: string; stock?: Record<string, StockRow>; salesCombined?: StockRow };
    if (res.ok && res.stock && res.salesCombined) {
      const mk = (label: string, s: StockRow | undefined) => {
        const video = s?.video ?? 0, image = s?.image ?? 0, unused = s?.approvedUnused ?? 0;
        const videoGap = Math.max(0, IDEAS_PER_TASK.video - video), imageGap = Math.max(0, IDEAS_PER_TASK.image - image);
        return { label, unused, video, image, videoGap, imageGap, enough: videoGap === 0 && imageGap === 0 };
      };
      stock = { ok: true, rows: [mk("بيعي (قسط + كاش)", res.salesCombined), ...["تعريفي - بالبراند", "تعريفي - مواصفات السيارات", "تعريفي - بالويب سايت"].map((c) => mk(c, res.stock?.[c]))] };
    } else stock = { ok: false, error: res.error || "تعذر قراءة رصيد الأفكار" };
  } catch (error) {
    stock = { ok: false, error: error instanceof Error ? error.message : "تعذر قراءة رصيد الأفكار" };
  }

  const pending = await pendingCount().catch(() => 0);
  const waitingItems = waiting.map(mapItem);
  const overdueItems = overdue.map(mapItem);

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    today,
    tomorrow,
    activeTasks: Number(tasksActive[0]?.n || 0),
    statusCounts,
    waitingReview: { count: waitingItems.length, oldestWaitingDays: waitingItems.reduce((m, r) => Math.max(m, r.waitingDays ?? 0), 0), items: waitingItems },
    overdue: { count: overdueItems.length, items: overdueItems },
    atExecutorRevisions: revisions.map(mapItem),
    dueSoon: dueSoon.map(mapItem),
    assignees,
    publishing: { totals: pubTotals, ...pub, failedLast7Days: publishFailed.map((r) => ({ date: day(r.publish_date), platform: r.platform || "—", postType: r.post_type || "—", caption: text(r.caption, 80) })) },
    agendaMissingCaption: noCaption.map((r) => ({ planNo: r.plan_no, plan: text(r.plan_name, 60), date: day(r.scheduled_on), idea: text(r.idea_name, 100), itemStatus: r.item_status })),
    ideaStock: stock,
    pendingProposals: pending,
  };
}

export type LiveSnapshot = Awaited<ReturnType<typeof liveSnapshot>>;

/** Deterministic Arabic summary of what needs attention (also given to the model so the briefing never misses a flag). */
export function attentionLines(s: LiveSnapshot): string[] {
  const out: string[] = [];
  if (s.waitingReview.count) out.push(`🔴 ${s.waitingReview.count} بند مرفوع ملفاته وبانتظار مراجعتك (أقدمها ينتظر ${s.waitingReview.oldestWaitingDays} يوم).`);
  if (s.overdue.count) out.push(`🔴 ${s.overdue.count} بند متأخر عن موعد التسليم.`);
  if (s.atExecutorRevisions.length) out.push(`🟠 ${s.atExecutorRevisions.length} بند عند المنفذين للتعديل.`);
  if (s.dueSoon.length) out.push(`🟡 ${s.dueSoon.length} بند يستحق التسليم خلال 3 أيام.`);
  if (s.publishing.failedLast7Days.length) out.push(`🔴 ${s.publishing.failedLast7Days.length} منشور فشل نشره خلال آخر 7 أيام.`);
  const pt = s.publishing.totals;
  if (pt.today.total || pt.tomorrow.total) out.push(`📅 النشر: اليوم ${pt.today.total} (منشور ${pt.today.published}) · بكرة ${pt.tomorrow.total}.`);
  if (s.agendaMissingCaption.length) out.push(`🟠 ${s.agendaMissingCaption.length} فكرة في الأجندة تُنشر خلال 7 أيام بدون كابشن.`);
  if (s.ideaStock.ok) {
    const short = (s.ideaStock.rows || []).filter((r) => !r.enough).map((r) => r.label);
    if (short.length) out.push(`🟠 رصيد الأفكار ناقص عن تاسك كامل (4 فيديو + 5 صور): ${short.join("، ")}.`);
  }
  if (s.pendingProposals) out.push(`📥 ${s.pendingProposals} اقتراح بانتظار موافقتك.`);
  if (!out.length) out.push("✅ مفيش حاجة عاجلة دلوقتي.");
  return out;
}
