import { BLOCKS, BLOCK_AR, addDays, planDates, type Block } from "./_agent-calendar.js";

/**
 * Assignment DRAFT builder (pure, no I/O). Takes the rows of buildTaskPlan and adds, per idea, the publish date and the
 * funding date, then checks the owner's rules. It never changes a date: a broken rule is REPORTED as a violation.
 *
 * Publish dates follow the real month-2 agenda (AGD-000039, 2027-02-04 → 03-08), as day offsets from the window start:
 *  sales 0..8 (one a day) · brand 9..14 then three on 15 · specs 16..24 · website 25,26,27 then two on 28, then 29..32.
 * The funding date is the task's funding date; an idea published on or after it is agenda-only («لا يوجد»).
 * Rules (owner): publish on or before the funding day (after it = agenda only) · funded ideas >= 6 per task · Naji's delivery strictly before every other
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
/** Naji must deliver at least this many days before the other executor (real agendas: month 2 = 16 to 24 days, month 1 only 4 to 11 which the owner does not want). Flag only, never changes a date. */
export const MIN_NAJI_GAP_DAYS = 12;
const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/**
 * Size mix of every task (owner rule, enforced by the marketing server): 3 vertical videos + 1 horizontal video +
 * 4 vertical images + 1 square image. Vertical = Facebook / Instagram / TikTok / Snapchat; the square image is only for
 * LinkedIn and Google (no images on YouTube); the horizontal video is for LinkedIn / YouTube.
 * The manager PROPOSES the slot (the last video is the horizontal one, the last image is the square one) and the owner may swap it.
 */
export type SizeSlot = "videoVertical" | "videoHorizontal" | "imageVertical" | "imageSquare";
export const SIZE_SLOTS: Record<SizeSlot, { label: string; sizes: string[]; platforms: string }> = {
  videoVertical: { label: "فيديو رأسي", sizes: ["1080 × 1920 (9:16)"], platforms: "فيسبوك، إنستجرام، تيك توك، سناب" },
  videoHorizontal: { label: "فيديو أفقي", sizes: ["1920 × 1080 (16:9)"], platforms: "لينكد إن، يوتيوب" },
  imageVertical: { label: "صورة رأسية", sizes: ["1440 × 1800 (4:5)", "1080 × 1920 (9:16)"], platforms: "فيسبوك، إنستجرام، تيك توك، سناب" },
  imageSquare: { label: "صورة مربعة", sizes: ["1200 × 1200 (1:1)", "720 × 720 (1:1)"], platforms: "لينكد إن، جوجل" },
};
export const SIZE_MIX: Record<SizeSlot, number> = { videoVertical: 3, videoHorizontal: 1, imageVertical: 4, imageSquare: 1 };
const NO_DATE = "لا يوجد";

export type DraftViolation = { block: Block; taskName: string; code: string | null; title: string | null; rule: "funded_min" | "size_mix" | "naji_before_executor" | "delivery_before_publish"; message: string };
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
      const funded = !row.missing && publishOn <= funding;
      return { ...row, publishOn, fundOn: funded ? funding : null, funded };
    });
    const filled = rows.filter((r) => !r.missing);
    const lastOf = (kind: string) => [...filled].reverse().find((r) => r.kind === kind)?.position;
    const slotOf = (r: (typeof rows)[number]): SizeSlot => r.kind === "video" ? (r.position === lastOf("video") ? "videoHorizontal" : "videoVertical") : (r.position === lastOf("image") ? "imageSquare" : "imageVertical");
    const slotCounts: Record<SizeSlot, number> = { videoVertical: 0, videoHorizontal: 0, imageVertical: 0, imageSquare: 0 };
    for (const r of filled) slotCounts[slotOf(r)] += 1;
    const fundedCount = filled.filter((r) => r.funded).length;
    const bad = (r: (typeof rows)[number] | null, rule: DraftViolation["rule"], message: string) =>
      violations.push({ block, taskName: task.name, code: r?.code ?? null, title: r?.title ?? null, rule, message });
    if (filled.length && fundedCount < MIN_FUNDED) bad(null, "funded_min", `الممولة ${fundedCount} فقط والحد الأدنى ${MIN_FUNDED}: الأفكار المنشورة بعد يوم التمويل أجندة فقط`);
    if (filled.length === 9) {
      const off = (Object.keys(SIZE_MIX) as SizeSlot[]).filter((k) => slotCounts[k] !== SIZE_MIX[k]).map((k) => `${SIZE_SLOTS[k].label} ${slotCounts[k]} بدل ${SIZE_MIX[k]}`);
      if (off.length) bad(null, "size_mix", `توزيع المقاسات غير مطابق (3 فيديو رأسي + 1 أفقي + 4 صور رأسية + 1 مربعة): ${off.join("، ")}`);
    }
    for (const r of filled) {
      if (r.najiDate && r.najiDate >= r.executorDelivery) bad(r, "naji_before_executor", "تسليم ناجي لازم يسبق تسليم المنفذ (ومش نفس اليوم)");
      else if (r.najiDate && dayDiff(r.najiDate, r.executorDelivery) < MIN_NAJI_GAP_DAYS) bad(r, "naji_before_executor", `تسليم ناجي يسبق المنفذ بـ ${dayDiff(r.najiDate, r.executorDelivery)} أيام فقط والمطلوب ${MIN_NAJI_GAP_DAYS} أيام على الأقل`);
      if (r.executorDelivery >= r.publishOn) bad(r, "delivery_before_publish", "تسليم المنفذ لازم يسبق تاريخ النشر");
    }
    const ideas: PdfIdea[] = filled.map((r) => {
      const production: PdfRow = { executor: r.executor, requirement: r.kind === "video" ? VIDEO_AR : IMAGE_AR, dueOn: r.executorDelivery, publishOn: r.publishOn, fundOn: r.fundOn || NO_DATE };
      const shoot: PdfRow | null = r.najiDate ? { executor: r.naji, requirement: "تصوير", dueOn: r.najiDate, publishOn: "", fundOn: "" } : null;
      return { code: String(r.code), title: String(r.title), rows: shoot ? [shoot, production] : [production] };
    });
    groups.push({ number: groups.length + 1, category: PDF_CATEGORY[block], ideas });
    return { block, name: task.name, funding, sizeMix: slotCounts, funded: fundedCount, ideas: filled.length, rows: rows.map((r) => ({ position: r.position, code: r.code, publishOn: r.publishOn, fundOn: r.fundOn, funded: r.funded, sizeSlot: r.missing ? null : slotOf(r) })) };
  });
  return {
    perTask,
    violations,
    ok: violations.length === 0,
    report: { season: "", seasonFrom: "", seasonTo: "", campaignEnd: dates.campaignEnd, groups },
  };
}
