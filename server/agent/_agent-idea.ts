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

export type AgentIdea = { type: "image" | "video"; marketingCategory: string; title: string; imageCount?: number; platforms?: string[]; imageSlides?: Record<string, unknown>[]; scenes?: Record<string, unknown>[]; captionsByPlatform?: Record<string, string>; hashtagsByPlatform?: Record<string, string>; [key: string]: unknown };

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
  const allowed = new Set(["type", "marketingCategory", "imageCount", "platforms", "imageSlides", "scenes", "captionsByPlatform", "hashtagsByPlatform", ...Object.keys(IDEA_TEXT_LIMITS)]);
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
  if (input.platforms != null) {
    if (!Array.isArray(input.platforms) || input.platforms.some((p) => !(PLATFORM_KEYS as readonly string[]).includes(String(p)))) throw new Error("platforms من: facebook, instagram, tiktok, snapchat");
    idea.platforms = [...new Set(input.platforms.map(String))];
  }
  return idea as AgentIdea;
}
