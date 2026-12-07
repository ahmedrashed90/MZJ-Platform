import { getSql } from "../_db.js";
import { createProposal, ensureProposalSchema } from "./_agent-proposals.js";
import { taskPlanPreview } from "./_agent-taskplan-preview.js";

/**
 * Watcher for approved ideas. Runs inside the existing hourly agent-alerts tick (no extra cron, no Claude call).
 * When the suggested ideas for the next agenda month are complete (4 tasks x 9) it adds ONE entry to the approvals inbox,
 * once per month, telling the owner the draft is ready. It creates no task, agenda or campaign and sends no dates.
 */
export function nextAgendaMonth(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit" }).format(now).split("-").map(Number);
  const [year, month] = parts;
  return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
}

export const draftRef = (year: number, month: number) => `taskdraft:${year}-${String(month).padStart(2, "0")}`;

export async function watchTaskDraft(now = new Date()) {
  const { year, month } = nextAgendaMonth(now);
  const ref = draftRef(year, month);
  await ensureProposalSchema();
  const sql = getSql();
  const [{ n }] = await sql<{ n: string }[]>`select count(*)::text as n from marketing.agent_proposals where target_ref=${ref}`;
  if (Number(n) > 0) return { month: `${year}-${month}`, created: false, reason: "already-proposed" };
  const preview = await taskPlanPreview({ year, month });
  if (!preview.ok) return { month: `${year}-${month}`, created: false, reason: "preview-failed" };
  if (!preview.allComplete) return { month: `${year}-${month}`, created: false, reason: "ideas-incomplete" };
  const issues = preview.draft?.violations.length || 0;
  await createProposal({
    kind: "other", target_ref: ref,
    title: `مسودة تكليفات شهر ${month} ${year} جاهزة للمراجعة`,
    body: `الأفكار المقترحة اكتملت (36 فكرة في 4 تكليفات). افتح تبويب «تجهيز التكليفات» واختر الشهر لمراجعة المنفذين والتواريخ وتصدير PDF لكل تكليف.${issues ? ` فيه ${issues} ملاحظة على القواعد تحتاج نظرتك.` : " ولا توجد ملاحظات على القواعد."}`,
  });
  return { month: `${year}-${month}`, created: true, reason: null };
}
