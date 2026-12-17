/** Pure validation of an idea suggested by the agent (no imports, unit-tested). Mirrors the strategy gateway allowlist. */
export const IDEA_CATEGORIES = ["تعريفي - بالبراند", "تعريفي - بالويب سايت", "تعريفي - مواصفات السيارات", "بيعي - قسط", "بيعي - كاش"] as const;
export const PLATFORM_KEYS = ["facebook", "instagram", "tiktok", "snapchat"] as const;
export const IDEA_TEXT_LIMITS: Record<string, number> = {
  title: 200, category: 120, audienceAndGoal: 3000, message: 3000, hook: 3000, creativeTreatment: 5000,
  visualDescription: 7000, screenText: 5000, script: 18000, productionNotes: 5000, qualityNotes: 5000, executionMethod: 200, shootingAssets: 5000,
};
const SLIDE_LIMITS: Record<string, number> = { title: 160, screenText: 5000, visualDescription: 7000, supportingText: 3000, notes: 3000 };
const SCENE_TEXT_KEYS = ["title", "goal", "location", "visual", "voiceOver", "screenText", "camera", "sound", "transition"] as const;
const ISO_DATE_INSIDE = /\d{4}-\d{2}-\d{2}/;

/** Sizes are ratio + orientation only (never pixels). One source for the idea validator and the platform-fit planner. */
export type SizeGroup = "facebook" | "instagram" | "tiktok" | "snapchat" | "linkedin" | "youtube" | "google" | "x";
export type FitRatio = "9:16" | "16:9" | "4:5" | "1:1";
export const FIT_RATIOS: FitRatio[] = ["9:16", "16:9", "4:5", "1:1"];
/** Which ratios each platform takes, per media kind. X takes the same sizes as Facebook/Instagram (owner decision 2026-12-13): video 9:16, image 4:5. */
export const SIZE_RULES: Record<SizeGroup, { video: FitRatio[]; image: FitRatio[] }> = {
  facebook: { video: ["9:16"], image: ["4:5"] },
  instagram: { video: ["9:16"], image: ["4:5"] },
  tiktok: { video: ["9:16"], image: ["9:16"] },
  snapchat: { video: ["9:16"], image: ["9:16"] },
  youtube: { video: ["9:16"], image: [] },
  linkedin: { video: ["16:9"], image: ["1:1"] },
  google: { video: ["16:9"], image: ["1:1"] },
  x: { video: ["9:16"], image: ["4:5"] },
};
export function ratioFits(group: SizeGroup, kind: "video" | "image", ratios: FitRatio[]) {
  return ratios.some((r) => SIZE_RULES[group][kind].includes(r));
}


export type AgentIdea = { type: "image" | "video"; marketingCategory: string; title: string; imageCount?: number; platforms?: string[]; sizes?: FitRatio[]; publishPlan?: { platform: SizeGroup; postType: string; ratio: FitRatio }[]; imageSlides?: Record<string, unknown>[]; scenes?: Record<string, unknown>[]; captionsByPlatform?: Record<string, string>; hashtagsByPlatform?: Record<string, string>; [key: string]: unknown };

function cleanText(value: unknown, max: number, label: string): string {
  if (value == null) return "";
  if (typeof value !== "string") throw new Error(`${label} يجب أن يكون نصًا`);
  const out = value.trim().slice(0, max);
  if (ISO_DATE_INSIDE.test(out)) throw new Error(`${label} يحتوي تاريخًا، والـ Agent لا يكتب تواريخ`);
  return out;
}

export function sanitizeIdea(raw: unknown): AgentIdea {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("الفكرة يجب أن تكون كائنًا كاملًا في الحقل idea");
  const input = raw as Record<string, unknown>;
  const allowed = new Set(["type", "marketingCategory", "imageCount", "platforms", "sizes", "publishPlan", "imageSlides", "scenes", "captionsByPlatform", "hashtagsByPlatform", ...Object.keys(IDEA_TEXT_LIMITS)]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) throw new Error(`الحقل ${key} غير مسموح في الفكرة (لا تواريخ ولا منفذ ولا كود)`);
  const idea: Record<string, unknown> = {};
  for (const [key, max] of Object.entries(IDEA_TEXT_LIMITS)) {
    if (input[key] == null) continue;
    if (typeof input[key] !== "string") throw new Error(`الحقل ${key} يجب أن يكون نصًا`);
    const value = (input[key] as string).trim().slice(0, max);
    if (ISO_DATE_INSIDE.test(value)) throw new Error(`الحقل ${key} يحتوي تاريخًا، والـ Agent لا يكتب تواريخ`);
    if (value) idea[key] = value;
  }
  if (!idea.title || String(idea.title).length < 4) throw new Error("عنوان الفكرة ناقص");
  if (!(IDEA_CATEGORIES as readonly string[]).includes(String(input.marketingCategory))) throw new Error(`marketingCategory يجب أن يكون واحدًا من: ${IDEA_CATEGORIES.join("، ")}`);
  idea.marketingCategory = input.marketingCategory;
  if (input.type !== "image" && input.type !== "video") throw new Error("type يجب أن يكون image أو video");
  idea.type = input.type;
  if (input.type === "image") {
    if (!Array.isArray(input.imageSlides) || !input.imageSlides.length) throw new Error("فكرة الصور تحتاج imageSlides: بلوك لكل صورة (title وscreenText وvisualDescription وsupportingText وnotes)");
    if (input.imageSlides.length > 24) throw new Error("imageSlides حتى 24 صورة");
    idea.imageSlides = input.imageSlides.map((slide, i) => {
      if (!slide || typeof slide !== "object" || Array.isArray(slide)) throw new Error(`الصورة ${i + 1} غير صالحة`);
      const row = slide as Record<string, unknown>;
      for (const key of Object.keys(row)) if (!(key in SLIDE_LIMITS)) throw new Error(`الحقل ${key} غير مسموح داخل imageSlides`);
      const out: Record<string, unknown> = {};
      for (const [key, max] of Object.entries(SLIDE_LIMITS)) { const v = cleanText(row[key], max, `imageSlides[${i + 1}].${key}`); if (v) out[key] = v; }
      if (!out.screenText || !out.visualDescription) throw new Error(`الصورة ${i + 1} تحتاج screenText وvisualDescription`);
      return out;
    });
    if (input.imageCount != null && Number(input.imageCount) !== input.imageSlides.length) throw new Error("imageCount لا يطابق عدد imageSlides");
    idea.imageCount = input.imageSlides.length;
  }
  if (input.type === "video") {
    if (input.imageSlides != null) throw new Error("imageSlides لفكرة الصور فقط");
    if (!Array.isArray(input.scenes) || !input.scenes.length) throw new Error("فكرة الفيديو تحتاج scenes: مشهد لكل لقطة (title وvisual وvoiceOver وscreenText…)");
    if (input.scenes.length > 30) throw new Error("scenes حتى 30 مشهدًا");
    idea.scenes = input.scenes.map((scene, i) => {
      if (!scene || typeof scene !== "object" || Array.isArray(scene)) throw new Error(`المشهد ${i + 1} غير صالح`);
      const row = scene as Record<string, unknown>;
      // Saved proposals already contain the generated scene number. Accept it on re-validation,
      // but always derive the canonical number from the array order instead of trusting the input.
      const okKeys = new Set<string>([...SCENE_TEXT_KEYS, "number", "startSecond", "endSecond"]);
      for (const key of Object.keys(row)) if (!okKeys.has(key)) throw new Error(`الحقل ${key} غير مسموح داخل scenes`);
      const out: Record<string, unknown> = { number: i + 1 };
      for (const key of SCENE_TEXT_KEYS) { const v = cleanText(row[key], 4000, `scenes[${i + 1}].${key}`); if (v) out[key] = v; }
      for (const key of ["startSecond", "endSecond"]) if (row[key] != null) { const n = Number(row[key]); if (!Number.isFinite(n) || n < 0 || n > 600) throw new Error(`scenes[${i + 1}].${key} رقم ثواني من 0 إلى 600`); out[key] = n; }
      for (const key of ["visual", "voiceOver", "screenText", "camera", "sound", "transition"]) if (!out[key]) throw new Error(`المشهد ${i + 1} يحتاج ${key} (اكتب «بدون» لو غير موجود)`);
      return out;
    });
  }
  for (const [field, max] of [["captionsByPlatform", 3000], ["hashtagsByPlatform", 1000]] as const) {
    const raw = input[field];
    if (raw == null) continue;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${field} يجب أن يكون كائنًا بمفاتيح المنصات`);
    const out: Record<string, string> = {};
    for (const [platform, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!(PLATFORM_KEYS as readonly string[]).includes(platform)) throw new Error(`${field}: منصة غير معتمدة ${platform}`);
      const v = cleanText(value, max, `${field}.${platform}`);
      if (v) out[platform] = v;
    }
    if (Object.keys(out).length) idea[field] = out;
  }
  if (input.publishPlan != null) {
    if (!Array.isArray(input.publishPlan) || !input.publishPlan.length || input.publishPlan.length > 8) throw new Error("publishPlan: من منصة إلى 8 منصات، لكل منصة نوع نشر ومقاس");
    const seen = new Set<string>();
    const plan = input.publishPlan.map((row, i) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error(`publishPlan[${i + 1}] غير صالح`);
      const r = row as Record<string, unknown>;
      for (const key of Object.keys(r)) if (!["platform", "postType", "ratio"].includes(key)) throw new Error(`publishPlan[${i + 1}]: الحقل ${key} غير مسموح`);
      const platform = String(r.platform) as SizeGroup, ratio = String(r.ratio) as FitRatio;
      if (!(platform in SIZE_RULES)) throw new Error(`publishPlan[${i + 1}]: منصة غير معتمدة ${platform}`);
      if (!FIT_RATIOS.includes(ratio)) throw new Error(`publishPlan[${i + 1}]: المقاس يُكتب بالنسبة فقط: ${FIT_RATIOS.join(" / ")}`);
      if (seen.has(platform)) throw new Error(`publishPlan: المنصة ${platform} مكررة`);
      seen.add(platform);
      if (!ratioFits(platform, input.type as "image" | "video", [ratio])) throw new Error(`publishPlan[${i + 1}]: ${input.type === "video" ? "فيديو" : "صورة"} ${ratio} لا يناسب ${platform} (الجدول المعتمد: فيديو 9:16 فيسبوك/إنستجرام/تيك توك/سناب/يوتيوب Shorts، فيديو 16:9 لينكد إن/جوجل، صورة 4:5 فيسبوك/إنستجرام، صورة 9:16 تيك توك/سناب، صورة 1:1 لينكد إن/جوجل، ويوتيوب بلا صور)`);
      const postType = cleanText(r.postType, 40, `publishPlan[${i + 1}].postType`);
      if (!postType) throw new Error(`publishPlan[${i + 1}]: اكتب نوع النشر (ريل، Shorts، Spotlight، بوست صور، ستوري…)`);
      return { platform, postType, ratio };
    });
    // A video takes exactly one size; images may take several (4:5 and 9:16 together).
    if (input.type === "video" && new Set(plan.map((p) => p.ratio)).size > 1) throw new Error("الفيديو له مقاس واحد فقط: كل منصات الفكرة لازم تكون على نفس المقاس");
    idea.publishPlan = plan;
    idea.sizes = [...new Set(plan.map((p) => p.ratio))];
    if (input.platforms == null) idea.platforms = [...new Set(plan.map((p) => p.platform).filter((p) => (PLATFORM_KEYS as readonly string[]).includes(p)))];
  }
  if (input.sizes != null) {
    if (!Array.isArray(input.sizes) || input.sizes.some((r) => !FIT_RATIOS.includes(String(r) as FitRatio))) throw new Error("sizes بالنسب فقط: 9:16 / 16:9 / 4:5 / 1:1");
    if (idea.sizes && [...(idea.sizes as string[])].sort().join() !== [...new Set(input.sizes.map(String))].sort().join()) throw new Error("sizes لا تطابق مقاسات publishPlan");
    idea.sizes = [...new Set(input.sizes.map(String))] as FitRatio[];
  }
  if (input.platforms != null) {
    if (!Array.isArray(input.platforms) || input.platforms.some((p) => !(PLATFORM_KEYS as readonly string[]).includes(String(p)))) throw new Error("platforms من: facebook, instagram, tiktok, snapchat");
    idea.platforms = [...new Set(input.platforms.map(String))];
  }
  return idea as AgentIdea;
}
