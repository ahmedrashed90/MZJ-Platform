/** Assignment rules mirrored from the strategy system (site/marketing-bridge.js) so both screens behave the same. */
import { sizeMixSlot, sizeMixProblems, SIZE_MIX_QUOTA, SIZE_MIX_LABEL, type SizeMixSlot } from "./marketing-size-mix.js";

/** Shared by the browser («إنشاء التكليفات») and the server (creation after the owner approves the manager's draft), so both apply the same rules. */
export type IdeaFull = {
  code: string; title: string; kind?: string; audienceAndGoal?: string; message?: string; hook?: string; script?: string; screenText?: string;
  visualDescription?: string; creativeTreatment?: string; productionNotes?: string; qualityNotes?: string; shootingAssets?: string; imageCount?: number;
  imageSlides?: { title?: string; screenText?: string; visualDescription?: string; supportingText?: string; notes?: string }[];
  scenes?: { number?: number; startSecond?: number; endSecond?: number; title?: string; visual?: string; voiceOver?: string; screenText?: string; camera?: string; sound?: string; transition?: string }[];
  captionsByPlatform?: Record<string, string>; hashtagsByPlatform?: Record<string, string>; marketingCategory?: string; reviewStatus?: string;
  marketingTaskNo?: string; executionMethod?: string;
};


export type Car = { car_name: string; statement: string; model_year: string; exterior_color: string; interior_color: string };
export type Executor = { user_id: string; full_name: string; department_id: string; department_name: string };
export type TaskType = { id: string; name: string };
export type Format = { id: string; name: string; width: number | null; height: number | null; platform_name: string; mediaKinds: ("image" | "video")[]; media_type?: "image" | "video"; aspect_ratio?: string; orientation?: "vertical" | "horizontal" | "square"; platforms?: { code: string; name: string }[] };
export type PlanDraft = { id: string; kind: "agenda" | "campaign"; name: string; planNo?: string; ideaCount?: number };
export type Row = { assignee: string; dueOn: string };
export type Placement = {
  kind: "" | "none" | "agenda" | "campaign" | "shared"; draftId: string; name: string; date: string;
  agendaDraftId: string; agendaName: string; agendaDate: string; campaignDraftId: string; campaignName: string; campaignDate: string;
};
export type IdeaCfg = { rows: Row[]; formatIds: string[]; placement: Placement; mode: "none" | "single" | "compare"; cars: string[] };

export const NEW_DRAFT = "__new__";
export const emptyPlacement = (): Placement => ({ kind: "", draftId: "", name: "", date: "", agendaDraftId: "", agendaName: "", agendaDate: "", campaignDraftId: "", campaignName: "", campaignDate: "" });
export const emptyCfg = (today: string): IdeaCfg => ({ rows: [{ assignee: "", dueOn: today }], formatIds: [], placement: emptyPlacement(), mode: "single", cars: [] });

export const SALES = new Set(["بيعي - قسط", "بيعي - كاش", "بيعي"]);
export const sameCategoryGroup = (a?: string, b?: string) => (SALES.has(String(a)) && SALES.has(String(b))) || a === b;

export const nowInRiyadh = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
export const validISODate = (v: string) => /^20\d\d-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v + "T12:00:00Z")) && new Date(v + "T12:00:00Z").toISOString().slice(0, 10) === v;

export const planNameKey = (v: string) => String(v || "").normalize("NFKC").replace(/[ً-ٰٟـ]/g, "").replace(/[إأآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").trim().replace(/\s+/g, " ").toLowerCase();

const FIELDS = ["car_name", "statement", "model_year", "exterior_color", "interior_color"] as const;
export const formatStock = (car: Car) => FIELDS.map((k) => String(car?.[k] || "").trim()).filter(Boolean).join(" | ");
export const stockId = (car: Car) => JSON.stringify(FIELDS.map((k) => String(car?.[k] || "").trim()));
const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩", PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
export const normalizeStockSearch = (v: string) => String(v ?? "").normalize("NFKC").toLocaleLowerCase()
  .replace(/[٠-٩۰-۹]/g, (d) => String(ARABIC_DIGITS.indexOf(d) >= 0 ? ARABIC_DIGITS.indexOf(d) : PERSIAN_DIGITS.indexOf(d)))
  .replace(/[ً-ٰٟـ]/g, "").replace(/[إأآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/[^\p{L}\p{N}]/gu, "");
export function filterStockCars(cars: Car[], query: string) {
  const term = normalizeStockSearch(query);
  const tokens = String(query || "").trim().split(/[\s,،|/+-]+/).map(normalizeStockSearch).filter(Boolean);
  return !term ? cars : cars.filter((car) => { const h = normalizeStockSearch(formatStock(car)); return h.includes(term) || tokens.every((t) => h.includes(t)); });
}
/** The car object a stored id stands for (stock may have changed since it was saved). */
export const carFromId = (cars: Car[], id: string) => cars.find((c) => stockId(c) === id);

export const ORIENTATION_LABEL = { vertical: "رأسي", horizontal: "أفقي", square: "مربع" } as const;
/** One checkbox per approved size profile (type + aspect ratio + size + platforms). */
export function dedupeFormats(formats: Format[]) {
  return formats.map((f) => ({ key: f.id, width: f.width, height: f.height, ids: [f.id], rep: f.id,
    ratio: f.aspect_ratio || "", orientation: f.orientation ? ORIENTATION_LABEL[f.orientation] : "",
    platforms: (f.platforms || []).map((p) => p.name).join("، ") }));
}

export const optionalDate = (person?: Executor) => planNameKey(person?.full_name || "") === "احمد ناجي";
export function validAssignmentDate(person: Executor | undefined, dueOn: string, today: string) {
  if (!person) return false;
  return dueOn === "" ? optionalDate(person) : validISODate(dueOn) && dueOn >= today;
}
export const deliveryModeFor = (person: Executor) => (/تصوير|photograph|shoot/i.test(person.department_name) ? "drive_link" : "files");

export function groupedName(category: string, titles: string[]) {
  const full = category + " " + titles.join(" + ");
  if (full.length <= 250) return full;
  let name = category, included = 0;
  for (const t of titles) { const next = name + (included ? " + " : " ") + t; if (next.length > 220) break; name = next; included++; }
  const remaining = titles.length - included;
  if (remaining > 0) name += (included ? " + " : " ") + remaining + " فكرة أخرى";
  return name.slice(0, 250);
}
/** Default task type: «تعريف» types for تعريفي ideas, «بيع» types for بيعي, when exactly one matches. */
export function defaultTypeId(types: TaskType[], category: string) {
  const pref = category.startsWith("تعريفي") ? "تعريف" : category.startsWith("بيعي") ? "بيع" : "";
  const matching = types.filter((t) => pref && String(t.name || "").includes(pref));
  return matching.length === 1 ? matching[0].id : "";
}

type PlacementRow = { ideaCode: string; kind: "agenda" | "campaign"; date: string; category: string; draftId?: string; name?: string };
function single(drafts: PlanDraft[], idea: { code: string; title: string; marketingCategory?: string }, p: { kind: "agenda" | "campaign"; draftId: string; name: string; date: string }, today: string): PlacementRow {
  const label = idea.title || idea.code;
  const dateLabel = p.kind === "agenda" ? "تاريخ النشر" : "تاريخ التمويل";
  if (!validISODate(p.date) || p.date < today) throw new Error(`حدد ${dateLabel} (اليوم أو بعده) للفكرة: ${label}`);
  const base = { ideaCode: idea.code, kind: p.kind, date: p.date, category: String(idea.marketingCategory || "").slice(0, 120) };
  if (p.draftId && p.draftId !== NEW_DRAFT) {
    const d = drafts.find((x) => x.id === p.draftId);
    if (!d || d.kind !== p.kind) throw new Error(`اختر اسم ${p.kind === "agenda" ? "الأجندة" : "الحملة"} من القائمة أو اكتب اسمًا جديدًا: ${label}`);
    return { ...base, draftId: d.id };
  }
  if (!p.name || p.name.length > 250) throw new Error(`اكتب اسم ${p.kind === "agenda" ? "الأجندة" : "الحملة"} الجديدة للفكرة: ${label}`);
  return { ...base, name: p.name };
}
/** null = تاسك فقط. Throws an Arabic reason otherwise. */
export function placementPayload(drafts: PlanDraft[], idea: { code: string; title: string; marketingCategory?: string }, p: Placement | undefined, today: string): PlacementRow[] | null {
  const label = idea.title || idea.code;
  if (!p || !p.kind) throw new Error(`حدد وجهة الفكرة: أجندة أو حملة أو مشتركة أو تاسك فقط: ${label}`);
  if (p.kind === "none") return null;
  if (p.kind === "shared") return [
    single(drafts, idea, { kind: "agenda", draftId: p.agendaDraftId, name: p.agendaName, date: p.agendaDate }, today),
    single(drafts, idea, { kind: "campaign", draftId: p.campaignDraftId, name: p.campaignName, date: p.campaignDate }, today)];
  return [single(drafts, idea, { kind: p.kind, draftId: p.draftId, name: p.name, date: p.date }, today)];
}

const cleanVisual = (v?: string) => String(v || "").replace(/الشريحة\s+\d+\s+\(I\d+\)\s*[:—-]?\s*/g, "").trim();
/** Same text as the strategy system's toCreativeTreatmentText (single idea, no carousel groups). */
export function creativeTreatmentText(idea: IdeaFull): string {
  const lines: string[] = [`البريف — ${idea.title}`];
  if (idea.creativeTreatment) lines.push("التصور / المعالجة:", idea.creativeTreatment);
  lines.push("الهوك:", idea.hook || idea.screenText || "—", "النص / الفويس أوفر:", idea.script || "—", "السيناريو التفصيلي:");
  if (idea.kind === "video") {
    for (const s of idea.scenes || []) lines.push(`المشهد ${s.number}: ${s.title || ""}`, `الحدث: ${s.visual || ""}`, `الكاميرا: ${s.camera || ""}`, `الفويس أوفر: ${s.voiceOver || ""}`, `نص الشاشة: ${s.screenText || ""}`, `الصوت: ${s.sound || ""}`, `الانتقال: ${s.transition || ""}`, "");
    if (idea.shootingAssets) lines.push("مطلوبات التصوير:", idea.shootingAssets);
    if (idea.qualityNotes) lines.push("معايير الجودة:", idea.qualityNotes);
  } else {
    const slides = idea.imageSlides?.length ? idea.imageSlides : [{ title: "التصميم", screenText: idea.screenText || idea.script || "", visualDescription: idea.visualDescription || idea.creativeTreatment || "", notes: "" }];
    slides.forEach((s, i) => lines.push(`الصورة ${i + 1}: ${s.title || ""}`, `النص: ${cleanVisual(s.screenText)}`, `التصور: ${cleanVisual(s.visualDescription)}`, s.notes ? `ملاحظات: ${s.notes}` : "", ""));
  }
  return lines.join("\n");
}
export type IdeaAssignFields = IdeaFull & { briefNotes?: string; executionMethod?: string; approvedVehicles?: Car[]; approvedCarMode?: string; creativeApprovedAt?: string | null; integrationRequestKey?: string };
export function ideaBriefTexts(idea: IdeaAssignFields, cars: Car[]) {
  const carText = cars.length ? cars.map(formatStock).join("\n") : "لا توجد سيارات محددة للفكرة";
  const ideaText = [`بريف إبداعي: ${idea.title}`, idea.briefNotes ? `ملخص الفكرة: ${idea.briefNotes}` : "", idea.executionMethod ? `أسلوب التنفيذ: ${idea.executionMethod}` : "", `السيارات المعتمدة:\n${carText}`].filter(Boolean).join("\n");
  return { idea: ideaText, explanation: `الجمهور والهدف:\n${idea.audienceAndGoal || ""}\n\nالرسالة:\n${idea.message || ""}`, creativeTreatment: creativeTreatmentText(idea) };
}

/** Deterministic UUID v5-like key per (request, idea, executor) so a retry maps to the same work item. */
export async function clientKeyFor(requestKey: string, code: string, assignee: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${requestKey}:${code}:${assignee}`));
  const b = new Uint8Array(digest).slice(0, 16); b[6] = (b[6] & 15) | 0x50; b[8] = (b[8] & 63) | 0x80;
  const h = [...b].map((v) => v.toString(16).padStart(2, "0")).join("");
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20, 32)].join("-");
}

/** What is still missing for one idea (empty = ready). */
export function ideaMissing(args: { cfg: IdeaCfg; idea: { code: string; title: string; kind?: string; marketingCategory?: string }; executors: Executor[]; formats: Format[]; drafts: PlanDraft[]; stock: Car[]; today: string; confirmed: boolean }) {
  const { cfg, idea, executors, formats, drafts, stock, today, confirmed } = args;
  const missing: string[] = [];
  try { placementPayload(drafts, idea, cfg.placement, today); } catch (e) { missing.push(e instanceof Error ? e.message : "الوجهة"); }
  const rows = cfg.rows;
  const person = (r: Row) => executors.find((x) => x.user_id + "|" + x.department_id === r.assignee);
  if (!rows.length || rows.length > 10 || rows.some((r) => !validAssignmentDate(person(r), r.dueOn, today)) || new Set(rows.map((r) => r.assignee.split("|")[0])).size !== rows.length) missing.push("المنفذون ومواعيد التسليم");
  const kind = idea.kind === "video" ? "video" : "image";
  if (!cfg.formatIds.length || (kind === "video" && cfg.formatIds.length !== 1) || cfg.formatIds.some((id) => !formats.some((f) => f.id === id && f.mediaKinds?.includes(kind)))) missing.push(kind === "video" ? "مقاسات الفيديو" : "مقاسات الصور");
  if (!confirmed) missing.push("تأكيد السيارات");
  void stock;
  return missing;
}

/** Size-mix check for the whole assignment (3 vertical videos, 1 horizontal video, 4 vertical images, 1 square image). */
export function assignmentSizeMix(args: { codes: string[]; cfgs: Record<string, IdeaCfg>; ideas: Map<string, { kind?: string }>; formats: Format[] }) {
  const { codes, cfgs, ideas, formats } = args;
  const slots = codes.map((code) => sizeMixSlot(ideas.get(code)?.kind === "video" ? "video" : "image", cfgs[code]?.formatIds || [], formats));
  const counts = (Object.keys(SIZE_MIX_QUOTA) as SizeMixSlot[]).map((slot) => ({ slot, label: SIZE_MIX_LABEL[slot], have: slots.filter((v) => v === slot).length, need: SIZE_MIX_QUOTA[slot] }));
  return { counts, problems: sizeMixProblems(slots) };
}
