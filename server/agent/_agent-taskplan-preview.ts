import { getSql } from "../_db.js";
import { strategyRead } from "./_agent-strategy-client.js";
import { buildTaskPlan, type StrategyIdea } from "./_agent-taskplan.js";
import { buildAssignmentDraft } from "./_agent-taskdraft.js";
import { addDays, planDates } from "./_agent-calendar.js";

/**
 * Read-only preview of the 4 assignments (4 x 9 ideas) for one agenda month, for the «تجهيز التكليفات» tab.
 * It uses no Claude call and no database write: approved unused ideas come from the strategy gateway (ideas_list),
 * the rows from buildTaskPlan, and the dates from the pure calendar. Nothing here creates a task, an agenda or a campaign.
 * The dates are OUTPUT ONLY (shown to the owner); they are never accepted back as input by any agent write tool.
 */
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Naji's last real delivery date (his work items in the marketing system, read-only); his next photography day is the day after. */
export async function najiNextStart() {
  const rows = await getSql()<{ last: string | Date | null }[]>`
    select max(i.due_on) as last
    from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id join core.users u on u.id=i.assigned_to
    where t.is_deleted=false and u.full_name like ${"%ناجي%"}`;
  const last = rows[0]?.last;
  if (!last) return null;
  const lastDay = last instanceof Date ? last.toISOString().slice(0, 10) : String(last).slice(0, 10);
  return ISO.test(lastDay) ? { last: lastDay, start: addDays(lastDay, 1) } : null;
}

export async function taskPlanPreview(input: { year: number; month: number; najiStart?: string }) {
  const year = Number(input.year), month = Number(input.month);
  if (!Number.isInteger(year) || year < 2026 || year > 2040 || !Number.isInteger(month) || month < 1 || month > 12) {
    return { ok: false as const, error: "اختر سنة وشهرًا صحيحين" };
  }
  const manualNaji = input.najiStart && ISO.test(input.najiStart) ? input.najiStart : undefined;
  let auto: Awaited<ReturnType<typeof najiNextStart>> = null;
  if (!manualNaji) { try { auto = await najiNextStart(); } catch { auto = null; } }
  const najiStart = manualNaji || auto?.start;
  const najiSource = manualNaji ? "manual" : auto ? "auto" : "none";
  const res = (await strategyRead("ideas_list", {})) as { ok?: boolean; error?: string; ideas?: StrategyIdea[] };
  if (!res.ok || !res.ideas) return { ok: false as const, error: res.error || "تعذر قراءة الأفكار من الاستراتيجية" };
  const plan = buildTaskPlan(res.ideas, year, month, najiStart);
  const dates = planDates(year, month);
  const tasks = plan.tasks.map((task) => ({
    ...task,
    funding: dates.funding[task.block],
    ideasFound: task.rows.filter((row) => !row.missing).length,
  }));
  const draft = buildAssignmentDraft(tasks as unknown as Parameters<typeof buildAssignmentDraft>[0], year, month);
  const title = `أجندة وحملة شهر ${month} ${year}`;
  return {
    ok: true as const,
    draft: { ...draft, report: { ...draft.report, title } },
    month: plan.month,
    status: plan.status,
    allComplete: plan.allComplete,
    publishWindow: dates.publishWindow,
    campaignEnd: dates.campaignEnd,
    najiStart: najiStart || null,
    najiSource,
    najiLastDelivery: auto?.last || null,
    needs: plan.needs,
    tasks,
    note: "عرض للمراجعة فقط. لم يُنشأ شيء، ولا تواريخ النشر لكل فكرة تُحسب هنا: أنت تحددها. التواريخ ظاهرة للقراءة ولا يرسلها المدير في أي أداة كتابة.",
  };
}
