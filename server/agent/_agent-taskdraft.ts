import { BLOCKS, BLOCK_AR, addDays, planDates, type Block } from "./_agent-calendar.js";

/**
 * Assignment DRAFT builder (pure, no I/O). Takes the rows of buildTaskPlan and adds, per idea, the publish date and the
 * funding date, then checks the owner's rules. It never changes a date: a broken rule is REPORTED as a violation.
 *
 * Publish dates follow the real month-2 agenda (AGD-000039, 2027-02-04 → 03-08), as day offsets from the window start:
 *  sales 0..8 (one a day) · brand 9..14 then three on 15 · specs 16..24 · website 25,26,27 then two on 28, then 29..32.
 * The funding date is the task's funding date; an idea published on or after it is agenda-only («لا يوجد»).
 * Rules (owner): publish strictly before funding · funded ideas >= 6 per task · Naji's delivery strictly before every other
 * executor's delivery on the same idea (never the same day) · the executor's delivery strictly before the publish date.
 */
export const PUBLISH_OFFSETS: Record<Block, number[]> = {
  sales: [0, 1, 2, 3, 4, 5, 6, 7, 8],
  brand: [9, 10, 11, 12, 13, 14, 15, 15, 15],
  specs: [16, 17, 18, 19, 20, 21, 22, 23, 24],
  website: [25, 26, 27, 28, 28, 29, 30, 31, 32],
};
export const PDF_CATEGORY: Record<Block, string> = { sales: "بيعي - الموسم", brand: "تعريفي - بالبراند", specs: "تعريفي - مواصفات السيارات", website: "تعريفي - بالويب سايت" };
export const MIN_FUNDED = 6;
const NO_DATE = "لا يوجد";

export type DraftViolation = { block: Block; taskName: string; code: string | null; title: string | null; rule: "funded_min" | "naji_before_executor" | "delivery_before_publish"; message: string };
export type PdfRow = { executor: string; requirement: string; dueOn: string; publishOn: string; fundOn: string };
export type PdfIdea = { code: string; title: string; rows: PdfRow[] };
export type PdfGroup = { number: number; category: string; ideas: PdfIdea[] };
type PlanRow = { position: number; code: string | null; title: string | null; kind: string; executor: string; executorDelivery: string; naji: string; najiDate: string | null; missing: boolean };
type PlanTask = { block: Block; name: string; rows: PlanRow[] };

const VIDEO_AR = "فيديو", IMAGE_AR = "صورة";

export function buildAssignmentDraft(tasks: PlanTask[], year: number, month: number) {
  const dates = planDates(year, month);
  const violations: DraftViolation[] = [];
  const groups: PdfGroup[] = [];
  const perTask = BLOCKS.map((block) => {
    const task = tasks.find((t) => t.block === block);
    if (!task) return { block, name: BLOCK_AR[block], funded: 0, ideas: 0, rows: [] as Record<string, unknown>[] };
    const funding = dates.funding[block];
    const rows = task.rows.map((row, idx) => {
      const publishOn = addDays(dates.publishWindow.start, PUBLISH_OFFSETS[block][idx]);
      const funded = !row.missing && publishOn < funding;
      return { ...row, publishOn, fundOn: funded ? funding : null, funded };
    });
    const filled = rows.filter((r) => !r.missing);
    const fundedCount = filled.filter((r) => r.funded).length;
    const bad = (r: (typeof rows)[number] | null, rule: DraftViolation["rule"], message: string) =>
      violations.push({ block, taskName: task.name, code: r?.code ?? null, title: r?.title ?? null, rule, message });
    if (filled.length && fundedCount < MIN_FUNDED) bad(null, "funded_min", `الممولة ${fundedCount} فقط والحد الأدنى ${MIN_FUNDED}: الأفكار المنشورة في يوم التمويل أو بعده أجندة فقط`);
    for (const r of filled) {
      if (r.najiDate && r.najiDate >= r.executorDelivery) bad(r, "naji_before_executor", "تسليم ناجي لازم يسبق تسليم المنفذ بيوم على الأقل (ومش نفس اليوم)");
      if (r.executorDelivery >= r.publishOn) bad(r, "delivery_before_publish", "تسليم المنفذ لازم يسبق تاريخ النشر");
    }
    const ideas: PdfIdea[] = filled.map((r) => {
      const production: PdfRow = { executor: r.executor, requirement: r.kind === "video" ? VIDEO_AR : IMAGE_AR, dueOn: r.executorDelivery, publishOn: r.publishOn, fundOn: r.fundOn || NO_DATE };
      const shoot: PdfRow | null = r.najiDate ? { executor: r.naji, requirement: "تصوير", dueOn: r.najiDate, publishOn: "", fundOn: "" } : null;
      return { code: String(r.code), title: String(r.title), rows: shoot ? [shoot, production] : [production] };
    });
    groups.push({ number: groups.length + 1, category: PDF_CATEGORY[block], ideas });
    return { block, name: task.name, funding, funded: fundedCount, ideas: filled.length, rows: rows.map((r) => ({ position: r.position, code: r.code, publishOn: r.publishOn, fundOn: r.fundOn, funded: r.funded })) };
  });
  return {
    perTask,
    violations,
    ok: violations.length === 0,
    report: { season: "", seasonFrom: "", seasonTo: "", campaignEnd: dates.campaignEnd, groups },
  };
}
