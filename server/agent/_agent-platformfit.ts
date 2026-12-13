import { publishPlatformGroup } from "../../shared/marketing-publish-kinds.js";
import { FIT_RATIOS, ratioFits, type FitRatio } from "./_agent-idea.js";
export { FIT_RATIOS, ratioFits };

/**
 * Platform selection for an agenda draft, by the owner's rules. Pure, no Claude, no I/O.
 * Sizes are ratio + orientation only (never pixels):
 *   video 9:16 = Facebook, Instagram, TikTok, Snapchat, YouTube Shorts (+ X daily) | video 16:9 = LinkedIn, Google (YouTube HD is rare and manual: never auto-marked)
 *   image 4:5 = Facebook, Instagram | image 9:16 = TikTok, Snapchat | image 1:1 = LinkedIn, Google | YouTube has no images.
 *  - Daily group: Facebook, Instagram, TikTok, Snapchat, X: every idea whose size fits that platform (a gap is REPORTED, never filled with a wrong size).
 *  - YouTube: vertical 9:16 video ideas only, 2 a week at least where the agenda has them (up to 3).
 *  - LinkedIn, Google: only 16:9 video or 1:1 image ideas; they are few, no forced 2/week: weeks below 2 are reported.
 * An idea with no known size is placed on the daily group only and reported. Publish days are read for ORDER and gap statistics only: nothing here returns or changes a date.
 */
export type FitGroup = "facebook" | "instagram" | "tiktok" | "snapchat" | "linkedin" | "youtube" | "google" | "x";
export const DAILY_GROUPS: FitGroup[] = ["facebook", "instagram", "tiktok", "snapchat", "x"];
export const EXTRA_GROUPS: FitGroup[] = ["linkedin", "youtube", "google"];
export const GROUP_LABEL: Record<FitGroup, string> = { facebook: "فيسبوك", instagram: "إنستجرام", tiktok: "تيك توك", snapchat: "سناب شات", linkedin: "لينكد إن", youtube: "يوتيوب", google: "جوجل", x: "X (تويتر)" };
export type { FitRatio };

export type FitIdea = { entryId: string; code: string; title: string; kind: "video" | "image"; category: string; day: string; ratios?: FitRatio[] };
export type FitCatalog = Partial<Record<FitGroup, { video: boolean; image: boolean }>>;
export type FitItem = { entryId: string; code: string; groups: FitGroup[]; reason: string };
export type FitStats = { perGroup: Record<string, number>; weeks: number; minPerWeek: Record<string, number>; maxGapDays: Record<string, number> };

const MS_DAY = 86400000;
const dayNumber = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / MS_DAY);

export function groupOfCode(code: unknown): FitGroup | null {
  const g = publishPlatformGroup(code);
  return (DAILY_GROUPS as string[]).includes(g) || (EXTRA_GROUPS as string[]).includes(g) ? (g as FitGroup) : null;
}

export function planPlatforms(ideas: FitIdea[], catalog: FitCatalog) {
  const ordered = [...ideas].sort((a, b) => a.day.localeCompare(b.day) || a.code.localeCompare(b.code));
  const issues: string[] = [];
  const chosen = new Map<string, Set<FitGroup>>(ordered.map((i) => [i.entryId, new Set<FitGroup>()]));
  const supports = (g: FitGroup, kind: "video" | "image") => Boolean(catalog[g]?.[kind]);
  const known = (i: FitIdea) => (i.ratios || []).length > 0;
  for (const idea of ordered) if (!known(idea)) issues.push(`${idea.code}: مقاس الفكرة غير محدد، وُضعت على المنصات اليومية فقط`);

  for (const g of DAILY_GROUPS) {
    if (!catalog[g]) { issues.push(`منصة ${GROUP_LABEL[g]} غير موجودة في المنصات النشطة`); continue; }
    for (const idea of ordered) {
      if (known(idea) && !ratioFits(g, idea.kind, idea.ratios!)) { issues.push(`${idea.code}: مقاس الفكرة (${idea.ratios!.join(" / ")}) لا يناسب ${GROUP_LABEL[g]}، فلن يُنشر عليها`); continue; }
      if (supports(g, idea.kind)) chosen.get(idea.entryId)!.add(g);
      else issues.push(`${idea.code}: لا يوجد نوع نشر ${idea.kind === "video" ? "فيديو" : "صورة"} على ${GROUP_LABEL[g]}`);
    }
  }

  const first = ordered.length ? dayNumber(ordered[0].day) : 0;
  const weekOf = (idea: FitIdea) => Math.floor((dayNumber(idea.day) - first) / 7);
  const weeks = ordered.length ? weekOf(ordered[ordered.length - 1]) + 1 : 0;
  for (const g of EXTRA_GROUPS) {
    if (!catalog[g]) { issues.push(`منصة ${GROUP_LABEL[g]} غير موجودة في المنصات النشطة`); continue; }
    const pool = ordered.filter((i) => known(i) && supports(g, i.kind) && ratioFits(g, i.kind, i.ratios!));
    const picked = g === "youtube"
      // Shorts: at least 2 a week where vertical video ideas exist, up to 3.
      ? Array.from({ length: weeks }, (_, w) => pool.filter((i) => weekOf(i) === w).slice(0, 3)).flat()
      // LinkedIn / Google: every fitting idea (few), no forced weekly minimum.
      : pool;
    for (const idea of picked) chosen.get(idea.entryId)!.add(g);
    if (g === "youtube") for (let w = 0; w < weeks; w++) { const n = pool.filter((i) => weekOf(i) === w).length; if (n < 2 && ordered.some((i) => weekOf(i) === w)) issues.push(`${GROUP_LABEL[g]}: الأسبوع ${w + 1} فيه ${n} فيديو رأسي 9:16 فقط والمطلوب 2`); }
    if (g !== "youtube") for (let w = 0; w < weeks; w++) { const n = picked.filter((i) => weekOf(i) === w).length; if (n < 2 && ordered.some((i) => weekOf(i) === w)) issues.push(`${GROUP_LABEL[g]}: الأسبوع ${w + 1} فيه ${n} من الأفكار المناسبة لمقاسه (فيديو 16:9 أو صورة 1:1)`); }
  }

  const label = (g: FitGroup) => (g === "youtube" ? "يوتيوب Shorts: فيديو رأسي 9:16" : g === "linkedin" ? "لينكد إن: فيديو 16:9 أو صورة 1:1" : g === "google" ? "جوجل: فيديو 16:9 أو صورة 1:1" : GROUP_LABEL[g]);
  const items: FitItem[] = ordered.map((idea) => {
    const groups = [...chosen.get(idea.entryId)!];
    const daily = groups.filter((g) => DAILY_GROUPS.includes(g)).map((g) => GROUP_LABEL[g]);
    const extras = groups.filter((g) => EXTRA_GROUPS.includes(g)).map(label);
    const size = known(idea) ? ` (${idea.kind === "video" ? "فيديو" : "صورة"} ${idea.ratios!.join(" / ")})` : "";
    return { entryId: idea.entryId, code: idea.code, groups, reason: [`${daily.join("، ") || "—"}${size}`, ...extras].join(" + ") };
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
  return { items, stats, issues };
}

/** Plain Arabic summary for the inbox (no dates, so the date lock never trips). */
export function summarizeFit(name: string, plan: ReturnType<typeof planPlatforms>) {
  const lines = [DAILY_GROUPS, EXTRA_GROUPS].flat().map((g) => `${GROUP_LABEL[g]}: ${plan.stats.perGroup[g] || 0} منشور، أقل أسبوع ${plan.stats.minPerWeek[g] || 0}، أطول فجوة ${plan.stats.maxGapDays[g] || 0} يوم`);
  return [`اقتراح المنصات لـ «${name}» (${plan.items.length} فكرة) بقواعد الـ skill. لا تغيير في أي تاريخ.`, ...lines, plan.issues.length ? `ملاحظات (${plan.issues.length}): ${plan.issues.slice(0, 6).join(" · ")}` : "لا توجد ملاحظات."].join("\n");
}
