/** Pure validation of an idea suggested by the agent (no imports, unit-tested). Mirrors the strategy gateway allowlist. */
export const IDEA_CATEGORIES = ["تعريفي - بالبراند", "تعريفي - بالويب سايت", "تعريفي - مواصفات السيارات", "بيعي - قسط", "بيعي - كاش"] as const;
export const PLATFORM_KEYS = ["facebook", "instagram", "tiktok", "snapchat"] as const;
export const IDEA_TEXT_LIMITS: Record<string, number> = {
  title: 200, category: 120, audienceAndGoal: 3000, message: 3000, hook: 3000, creativeTreatment: 5000,
  visualDescription: 7000, screenText: 5000, script: 18000, productionNotes: 5000, qualityNotes: 5000, executionMethod: 200,
};
const ISO_DATE_INSIDE = /\d{4}-\d{2}-\d{2}/;

export type AgentIdea = { type: "image" | "video"; marketingCategory: string; title: string; imageCount?: number; platforms?: string[]; [key: string]: unknown };

export function sanitizeIdea(raw: unknown): AgentIdea {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("الفكرة يجب أن تكون كائنًا كاملًا في الحقل idea");
  const input = raw as Record<string, unknown>;
  const allowed = new Set(["type", "marketingCategory", "imageCount", "platforms", ...Object.keys(IDEA_TEXT_LIMITS)]);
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
    const count = Number(input.imageCount ?? 1);
    if (!Number.isInteger(count) || count < 1 || count > 24) throw new Error("imageCount من 1 إلى 24");
    idea.imageCount = count;
  }
  if (input.platforms != null) {
    if (!Array.isArray(input.platforms) || input.platforms.some((p) => !(PLATFORM_KEYS as readonly string[]).includes(String(p)))) throw new Error("platforms من: facebook, instagram, tiktok, snapchat");
    idea.platforms = [...new Set(input.platforms.map(String))];
  }
  return idea as AgentIdea;
}
