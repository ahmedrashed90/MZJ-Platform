import { BLOCKS, BLOCK_AR, deliveryDates, najiDates, publishWindow, type Block } from "./_agent-calendar.js";
import { OCCASION_LABEL, occasionAllowedInBlock, occasionsInWindow, seasonVerdict, type OccasionKey } from "./_agent-occasions.js";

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
  const window = publishWindow(year, month);
  let najiPool: string[] = [];
  const najiNeeded = najiStart ? NAJI_BLOCKS.length * 9 : 0;
  if (najiStart) najiPool = najiDates(najiStart, najiNeeded);
  const used = new Set<string>();
  let najiCursor = 0;
  const tasks = BLOCKS.map((block) => {
    // Season fit: an idea about an occasion (Founding Day, Eid, Ramadan...) is used only when that occasion falls inside the
    // agenda's publishing window. Occasion ideas that fit come first (they must be published in their time), then general ideas.
    const candidates = ideas.filter((i) => isEligible(i) && BLOCK_CATEGORIES[block].includes(String(i.marketingCategory)) && i.code && !used.has(i.code))
      .map((i) => ({ idea: i, season: seasonVerdict(i, window) }));
    const names = (keys: OccasionKey[]) => keys.map((k) => OCCASION_LABEL[k]).join(" / ");
    const reasonOf = (c: (typeof candidates)[number]) => {
      if (c.season.verdict === "outside") return `عن ${names(c.season.occasions)} وهذه المناسبة خارج فترة النشر`;
      if (c.season.verdict === "covered") return `عن ${names(c.season.occasions)} وأجندتها وحملتها موجودتان في السيستم`;
      if (c.season.verdict === "fits" && !c.season.occasions.some((k) => occasionAllowedInBlock(k, block))) return `عن ${names(c.season.occasions)} وهذه المناسبة تخص بيعي (قسط وكاش) فقط`;
      return "";
    };
    const excluded = candidates.filter((c) => reasonOf(c)).map((c) => ({ code: c.idea.code || "", title: c.idea.title || "", reason: reasonOf(c) }));
    const rank = (v: string) => (v === "fits" ? 0 : 1);
    const pool = candidates.filter((c) => !reasonOf(c))
      .sort((a, b) => rank(a.season.verdict) - rank(b.season.verdict) || String(a.idea.code).localeCompare(String(b.idea.code)));
    const seasonOf = new Map(pool.map((c) => [c.idea.code, c.season.occasions.map((k) => OCCASION_LABEL[k]).join(" / ")]));
    const videos = pool.map((c) => c.idea).filter((i) => i.kind === "video"), images = pool.map((c) => c.idea).filter((i) => i.kind !== "video");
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
        season: idea?.code ? seasonOf.get(idea.code) || "" : "",
        naji: "احمد ناجي", najiDate: idea ? najiDate : null, missing: !idea,
      });
    });
    return { block, name: BLOCK_AR[block], have: { video: videos.length, image: images.length, occasion: pool.filter((c) => c.season.verdict === "fits").length }, complete: shortage.video === 0 && shortage.image === 0, shortage, rows, excluded };
  });
  return {
    month: `${year}-${String(month).padStart(2, "0")}`,
    status: "proposal-only",
    note: "اقتراح للعرض والتعديل فقط. لم يُنشأ شيء. الاختيار بترتيب الكود، وأحمد يبدّل أي فكرة أو منفذ. تاريخ النشر لا يُلمس. ناجي: تواريخ التصوير للبيعي والمواصفات فقط، والبراند والويب سايت فارغة إلا لو فكرة تحتاج تصوير.",
    tasks,
    needs: {
      occasions: occasionsInWindow(window).map((o) => ({ ...o, blocks: o.blocks ? o.blocks.map((b) => BLOCK_AR[b as Block]) : null })),
      perBlock: tasks.map((t) => ({ block: t.block, name: t.name, need: { video: NEED.video, image: NEED.image, total: 9 }, have: t.have, shortage: t.shortage })),
    },
    allComplete: tasks.every((t) => t.complete),
  };
}
