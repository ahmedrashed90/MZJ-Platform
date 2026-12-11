import { publishPlatformGroup } from "../../shared/marketing-publish-kinds.js";

/**
 * Platform selection for an agenda draft, by the owner's rules (skill «اختيار المنصات وأنواع النشر»). Pure, no Claude, no I/O.
 *  - Facebook, Instagram, TikTok, Snapchat: every idea, one post per platform (video = reel/Spotlight..., image = photo post/story).
 *  - LinkedIn, YouTube, Google, X: 2 posts a week (up to 3) on the fitting ideas, about a third of the agenda:
 *    LinkedIn = institutional ideas (brand, website, specs) first, any media; Google = video or image; YouTube = Shorts, VIDEO ONLY (owner: no images on YouTube).
 * Publish days are read for ORDER and gap statistics only: nothing here returns or changes a date.
 */
export type FitGroup = "facebook" | "instagram" | "tiktok" | "snapchat" | "linkedin" | "youtube" | "google" | "x";
export const DAILY_GROUPS: FitGroup[] = ["facebook", "instagram", "tiktok", "snapchat"];
export const EXTRA_GROUPS: FitGroup[] = ["linkedin", "youtube", "google", "x"];
export const GROUP_LABEL: Record<FitGroup, string> = { facebook: "فيسبوك", instagram: "إنستجرام", tiktok: "تيك توك", snapchat: "سناب شات", linkedin: "لينكد إن", youtube: "يوتيوب", google: "جوجل", x: "X (تويتر)" };
const VIDEO_ONLY = new Set<FitGroup>(["youtube"]);

export type FitIdea = { entryId: string; code: string; title: string; kind: "video" | "image"; category: string; day: string };
export type FitCatalog = Partial<Record<FitGroup, { video: boolean; image: boolean }>>;
export type FitItem = { entryId: string; code: string; groups: FitGroup[]; reason: string };
export type FitStats = { perGroup: Record<string, number>; weeks: number; minPerWeek: Record<string, number>; maxGapDays: Record<string, number> };

const MS_DAY = 86400000;
const dayNumber = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / MS_DAY);

/** Which categories each extra platform prefers (first tier), by words in the category name. */
const PREFERS: Record<"linkedin" | "youtube" | "google" | "x", RegExp> = {
  linkedin: /براند|الموقع|ويب|مواصفات/i,
  youtube: /مواصفات|ويب|الموقع|براند/i,
  google: /بيعي|مواصفات/i,
  x: /بيعي|براند|مواصفات|ويب|الموقع/i,
};

export function groupOfCode(code: unknown): FitGroup | null {
  const g = publishPlatformGroup(code);
  return (DAILY_GROUPS as string[]).includes(g) || (EXTRA_GROUPS as string[]).includes(g) ? (g as FitGroup) : null;
}

export function extraTarget(total: number) { return total >= 30 ? Math.min(12, Math.max(10, Math.round(total / 3))) : Math.max(2, Math.round(total / 3)); }

export function planPlatforms(ideas: FitIdea[], catalog: FitCatalog) {
  const ordered = [...ideas].sort((a, b) => a.day.localeCompare(b.day) || a.code.localeCompare(b.code));
  const issues: string[] = [];
  const chosen = new Map<string, Set<FitGroup>>(ordered.map((i) => [i.entryId, new Set<FitGroup>()]));
  const supports = (g: FitGroup, kind: "video" | "image") => Boolean(catalog[g]?.[kind]);

  for (const g of DAILY_GROUPS) {
    if (!catalog[g]) { issues.push(`منصة ${GROUP_LABEL[g]} غير موجودة في المنصات النشطة`); continue; }
    for (const idea of ordered) {
      if (supports(g, idea.kind)) chosen.get(idea.entryId)!.add(g);
      else issues.push(`${idea.code}: لا يوجد نوع نشر ${idea.kind === "video" ? "فيديو" : "صورة"} على ${GROUP_LABEL[g]}`);
    }
  }

  const first = ordered.length ? dayNumber(ordered[0].day) : 0;
  const weekOf = (idea: FitIdea) => Math.floor((dayNumber(idea.day) - first) / 7);
  const weeks = ordered.length ? weekOf(ordered[ordered.length - 1]) + 1 : 0;
  const target = extraTarget(ordered.length);
  const usedByExtras = new Map<string, number>();
  for (const g of EXTRA_GROUPS) {
    if (!catalog[g]) { issues.push(`منصة ${GROUP_LABEL[g]} غير موجودة في المنصات النشطة`); continue; }
    const pool = ordered.filter((i) => (!VIDEO_ONLY.has(g) || i.kind === "video") && supports(g, i.kind));
    const perWeek = Array.from({ length: weeks }, (_, w) => pool.filter((i) => weekOf(i) === w));
    const take = new Map<number, number>();
    for (let w = 0; w < weeks; w++) take.set(w, Math.min(2, perWeek[w].length));
    let total = [...take.values()].reduce((n, v) => n + v, 0);
    for (let w = 0; w < weeks && total < target; w++) if ((take.get(w) || 0) < Math.min(3, perWeek[w].length)) { take.set(w, (take.get(w) || 0) + 1); total++; }
    const picked: FitIdea[] = [];
    for (let w = 0; w < weeks; w++) {
      const q = take.get(w) || 0;
      if (q < 2 && ordered.some((i) => weekOf(i) === w)) issues.push(`${GROUP_LABEL[g]}: الأسبوع ${w + 1} فيه ${q} فقط من الأفكار المناسبة والمطلوب 2`);
      const rank = (i: FitIdea) => [PREFERS[g as keyof typeof PREFERS].test(i.category) ? 0 : 1, usedByExtras.get(i.entryId) || 0];
      const pickedWeek = [...perWeek[w]].sort((a, b) => { const ra = rank(a), rb = rank(b); return ra[0] - rb[0] || ra[1] - rb[1] || a.day.localeCompare(b.day); }).slice(0, q);
      picked.push(...pickedWeek);
    }
    for (const idea of picked) { chosen.get(idea.entryId)!.add(g); usedByExtras.set(idea.entryId, (usedByExtras.get(idea.entryId) || 0) + 1); }
  }

  const items: FitItem[] = ordered.map((idea) => {
    const groups = [...chosen.get(idea.entryId)!];
    const extras = groups.filter((g) => EXTRA_GROUPS.includes(g));
    const why = [`الأربع منصات اليومية (${idea.kind === "video" ? "فيديو" : "صورة"})`, ...extras.map((g) => g === "linkedin" ? "لينكد إن: مؤسسي وثقة" : g === "youtube" ? "يوتيوب Shorts: فيديو تعريفي" : g === "x" ? "X: منشور عام يناسب مقاس الفكرة" : "جوجل")];
    return { entryId: idea.entryId, code: idea.code, groups, reason: why.join(" + ") };
  });

  const stats: FitStats = { perGroup: {}, weeks, minPerWeek: {}, maxGapDays: {} };
  for (const g of [...DAILY_GROUPS, ...EXTRA_GROUPS]) {
    const mine = ordered.filter((i) => chosen.get(i.entryId)!.has(g));
    stats.perGroup[g] = mine.length;
    const counts = Array.from({ length: weeks }, (_, w) => mine.filter((i) => weekOf(i) === w).length);
    stats.minPerWeek[g] = counts.length ? Math.min(...counts) : 0;
    const days = [...new Set(mine.map((i) => dayNumber(i.day)))].sort((a, b) => a - b);
    let gap = 0;
    for (let k = 1; k < days.length; k++) gap = Math.max(gap, days[k] - days[k - 1] - 1);
    stats.maxGapDays[g] = gap;
  }
  for (const g of EXTRA_GROUPS) if (catalog[g] && stats.minPerWeek[g] < 2) issues.push(`${GROUP_LABEL[g]}: أقل أسبوع فيه ${stats.minPerWeek[g]} منشور (المطلوب 2 على الأقل)`);
  return { items, stats, issues };
}

/** Plain Arabic summary for the inbox (no dates, so the date lock never trips). */
export function summarizeFit(name: string, plan: ReturnType<typeof planPlatforms>) {
  const lines = [DAILY_GROUPS, EXTRA_GROUPS].flat().map((g) => `${GROUP_LABEL[g]}: ${plan.stats.perGroup[g] || 0} منشور، أقل أسبوع ${plan.stats.minPerWeek[g] || 0}، أطول فجوة ${plan.stats.maxGapDays[g] || 0} يوم`);
  return [`اقتراح المنصات لـ «${name}» (${plan.items.length} فكرة) بقواعد الـ skill. لا تغيير في أي تاريخ.`, ...lines, plan.issues.length ? `ملاحظات (${plan.issues.length}): ${plan.issues.slice(0, 6).join(" · ")}` : "لا توجد ملاحظات."].join("\n");
}
