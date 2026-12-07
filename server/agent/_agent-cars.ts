import { agentConfig } from "./_agent-config.js";

/**
 * Car suggestion for the ideas of one assignment (needs the Claude API). It only SUGGESTS: the owner confirms each idea's cars
 * with the existing «تأكيد السيارات» button in «إنشاء التكليفات». Nothing is written here and no date is involved.
 * Rules (mzj-assignment-creation): cars named in the brief are chosen exactly; several candidates to compare = compare mode;
 * if the brief names none and the idea needs a car, pick from the real stock by category match (Hyundai first); brand ideas
 * usually need none; never mix specifications; a car missing from the stock is reported, not invented.
 */
export type CarIdeaInput = { code: string; title: string; category: string; kind: string; brief: string };
export type CarSuggestion = { code: string; mode: "none" | "single" | "compare"; indexes: number[]; note: string };

const SYSTEM = `أنت مدير تسويق لمعارض MZJ للسيارات في السعودية. مهمتك اختيار السيارات لكل فكرة من الاستوك الفعلي فقط.
القواعد: لو ذكر البريف سيارات بالاسم فاخترها بالظبط ولا تبدّلها؛ لو ذكر أكثر من مرشح للمقارنة فاختر المذكورين فقط (mode=compare)؛ لو لم يذكر وهي محتاجة سيارة فاختر من الاستوك مطابقًا للفئة (أولوية هيونداي ثم نيسان ثم فورد وجيب ثم إم جي) ولا تخلط المواصفات؛ أفكار «تعريفي - بالبراند» غالبًا بدون سيارة (mode=none) إلا لو البريف يحتاج؛ لو السيارة المطلوبة غير موجودة في الاستوك فلا تخترع واذكر ذلك في note. لا تذكر أسعارًا ولا تواريخ.
أخرج JSON فقط: مصفوفة عناصرها {"code":"","mode":"none|single|compare","indexes":[أرقام صفوف الاستوك],"note":"سطر قصير"}. none بلا indexes، single واحد على الأقل، compare اثنان على الأقل.`;

export function parseCarSuggestions(text: string, ideas: CarIdeaInput[], stockSize: number): CarSuggestion[] {
  const match = text.match(/\[[\s\S]*\]/);
  if (!match) throw new Error("رد Claude لم يكن بصيغة صالحة");
  const raw = JSON.parse(match[0]) as unknown;
  if (!Array.isArray(raw)) throw new Error("رد Claude لم يكن بصيغة صالحة");
  const codes = new Set(ideas.map((i) => i.code));
  const out: CarSuggestion[] = [];
  for (const row of raw as Record<string, unknown>[]) {
    const code = String(row?.code || "");
    if (!codes.has(code) || out.some((o) => o.code === code)) continue;
    const mode = String(row.mode) as CarSuggestion["mode"];
    const indexes = [...new Set((Array.isArray(row.indexes) ? row.indexes : []).map(Number))].filter((n) => Number.isInteger(n) && n >= 0 && n < stockSize);
    const valid = (mode === "none" && indexes.length === 0) || (mode === "single" && indexes.length >= 1) || (mode === "compare" && indexes.length >= 2);
    out.push({ code, mode: valid ? mode : "none", indexes: valid ? indexes : [], note: String(row.note || "").slice(0, 200) + (valid ? "" : " (الاقتراح غير صالح فتُرك بدون سيارة)") });
  }
  return out;
}

export async function suggestCars(ideas: CarIdeaInput[], stock: string[]): Promise<CarSuggestion[]> {
  const cfg = agentConfig();
  if (!cfg.configured) throw new Error("مفتاح Claude API غير مضبوط");
  if (!ideas.length || ideas.length > 12) throw new Error("اختر من 1 إلى 12 فكرة");
  if (!stock.length || stock.length > 600) throw new Error("الاستوك غير متاح أو كبير جدًا");
  const user = [
    "الاستوك (الرقم ثم الوصف):", ...stock.map((line, i) => `${i}: ${line}`.slice(0, 200)),
    "", "الأفكار:", ...ideas.map((i) => `- ${i.code} | ${i.category} | ${i.kind === "video" ? "فيديو" : "صورة"} | ${i.title}\n${i.brief.slice(0, 1800)}`),
  ].join("\n");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": cfg.anthropicKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: cfg.model, max_tokens: 2000, system: SYSTEM, messages: [{ role: "user", content: user }] }),
      signal: controller.signal,
    });
    const payload: any = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`Claude API ${response.status}: ${String(payload?.error?.message || "").slice(0, 200)}`);
    const text = (Array.isArray(payload.content) ? payload.content : []).filter((b: any) => b.type === "text").map((b: any) => String(b.text || "")).join("\n");
    return parseCarSuggestions(text, ideas, stock.length);
  } finally { clearTimeout(timer); }
}
