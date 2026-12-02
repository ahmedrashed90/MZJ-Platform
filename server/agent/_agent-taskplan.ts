import { BLOCKS, BLOCK_AR, deliveryDates, najiDates, type Block } from "./_agent-calendar.js";

/**
 * Proposal builder for the 4 tasks (4 x 9 ideas). Pure: takes the strategy ideas list, returns a PROPOSAL table.
 * It creates nothing and writes nothing; Ahmed edits and approves, and only then the assignments module is used.
 * Executor rule (per task, set by Ahmed): محمود 2 video + 1 image, بلال 2 video + 1 image, عبدالله 3 images; Naji (photography) on every idea.
 */
export type StrategyIdea = {
  code?: string; title?: string; kind?: string; marketingCategory?: string; reviewStatus?: string; retiredFromIdeaBank?: boolean;
  requiresVerification?: boolean; sourceStatus?: string; marketingTaskId?: string; previousTasksCount?: number;
};
export const BLOCK_CATEGORIES: Record<Block, string[]> = {
  sales: ["بيعي - قسط", "بيعي - كاش"],
  brand: ["تعريفي - بالبراند"],
  specs: ["تعريفي - مواصفات السيارات"],
  website: ["تعريفي - بالويب سايت"],
};
const NEED = { video: 4, image: 5 };
/** Photography (Naji) dates apply to sales and specs only; brand/website stay empty unless an idea needs shooting (Ahmed decides). */
const NAJI_BLOCKS: Block[] = ["sales", "specs"];
/** Kind per position 1..9 and the executor for each, so each date group mixes formats and the per-task counts hold. */
const SLOTS: { kind: "video" | "image"; executor: string }[] = [
  { kind: "video", executor: "محمود فؤاد" }, { kind: "image", executor: "عبدالله حسن" }, { kind: "video", executor: "بلال فتحي" },
  { kind: "image", executor: "محمود فؤاد" }, { kind: "video", executor: "محمود فؤاد" }, { kind: "image", executor: "عبدالله حسن" },
  { kind: "video", executor: "بلال فتحي" }, { kind: "image", executor: "بلال فتحي" }, { kind: "image", executor: "عبدالله حسن" },
];

export function isEligible(i: StrategyIdea) {
  return i.reviewStatus === "معتمد" && !i.retiredFromIdeaBank && !i.requiresVerification && i.sourceStatus !== "موقوف"
    && !i.marketingTaskId && !(i.previousTasksCount && i.previousTasksCount > 0);
}

export function buildTaskPlan(ideas: StrategyIdea[], year: number, month: number, najiStart?: string) {
  const delivery = deliveryDates(year, month);
  let najiPool: string[] = [];
  const najiNeeded = najiStart ? NAJI_BLOCKS.length * 9 : 0;
  if (najiStart) najiPool = najiDates(najiStart, najiNeeded);
  const used = new Set<string>();
  let najiCursor = 0;
  const tasks = BLOCKS.map((block) => {
    const pool = ideas.filter((i) => isEligible(i) && BLOCK_CATEGORIES[block].includes(String(i.marketingCategory)) && i.code && !used.has(i.code))
      .sort((a, b) => String(a.code).localeCompare(String(b.code)));
    const videos = pool.filter((i) => i.kind === "video"), images = pool.filter((i) => i.kind !== "video");
    const shortage = { video: Math.max(0, NEED.video - videos.length), image: Math.max(0, NEED.image - images.length) };
    const queue = { video: [...videos], image: [...images] };
    const rows: Record<string, unknown>[] = [];
    SLOTS.forEach((slot, idx) => {
      const idea = queue[slot.kind].shift();
      if (idea?.code) used.add(idea.code);
      const najiDate = najiStart && NAJI_BLOCKS.includes(block) ? najiPool[najiCursor++] : null;
      rows.push({
        position: idx + 1, code: idea?.code || null, title: idea?.title || null, kind: slot.kind, category: idea?.marketingCategory || null,
        executor: slot.executor, executorDelivery: delivery[block][Math.floor(idx / 3)],
        naji: "احمد ناجي", najiDate: idea ? najiDate : null, missing: !idea,
      });
    });
    return { block, name: BLOCK_AR[block], complete: shortage.video === 0 && shortage.image === 0, shortage, rows };
  });
  return {
    month: `${year}-${String(month).padStart(2, "0")}`,
    status: "proposal-only",
    note: "اقتراح للعرض والتعديل فقط. لم يُنشأ شيء. الاختيار بترتيب الكود، وأحمد يبدّل أي فكرة أو منفذ. تاريخ النشر لا يُلمس. ناجي: تواريخ التصوير للبيعي والمواصفات فقط، والبراند والويب سايت فارغة إلا لو فكرة تحتاج تصوير.",
    tasks,
    allComplete: tasks.every((t) => t.complete),
  };
}
