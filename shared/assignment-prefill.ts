import { NEW_DRAFT, defaultTypeId, emptyCfg, emptyPlacement, planNameKey, type Executor, type Format, type IdeaCfg, type PlanDraft, type TaskType } from "./assignment-flow.js";

/**
 * Turns one task of the manager's assignment draft into the pre-filled state of «إنشاء التكليفات».
 * Pure. It copies the dates exactly as the draft shows them (executor delivery, Naji, publish, funding) and never adjusts one.
 * Whatever cannot be matched (executor, size, agenda/campaign name) is returned as a warning and left empty for the owner.
 */
export type SizeSlot = "videoVertical" | "videoHorizontal" | "imageVertical" | "imageSquare";
export const SLOT_SIZES: Record<SizeSlot, { kind: "video" | "image"; sizes: [number, number][] }> = {
  videoVertical: { kind: "video", sizes: [[1080, 1920]] },
  videoHorizontal: { kind: "video", sizes: [[1920, 1080]] },
  imageVertical: { kind: "image", sizes: [[1440, 1800], [1080, 1920]] },
  imageSquare: { kind: "image", sizes: [[1200, 1200], [720, 720]] },
};
export type PrefillRow = {
  code: string; title: string; kind: string; executor: string; executorDelivery: string; naji: string; najiDate: string | null;
  sizeSlot: SizeSlot | null; publishOn: string; fundOn: string | null;
};
export type PrefillInput = { year: number; month: number; block: string; category: string; rows: PrefillRow[] };
export const PREFILL_KEY = "mzj-agent-assignment-prefill";

export function buildPrefill(input: PrefillInput, env: { executors: Executor[]; formats: Format[]; drafts: PlanDraft[]; types: TaskType[]; today: string }) {
  const warnings: string[] = [];
  const cfgs: Record<string, IdeaCfg> = {};
  const nameKey = (v: string) => planNameKey(v);
  const person = (name: string) => env.executors.find((e) => nameKey(e.full_name) === nameKey(name)) || env.executors.find((e) => nameKey(e.full_name).includes(nameKey(name)));
  const agendaName = `أجندة شهر ${input.month} ${input.year}`, campaignName = `حملة شهر ${input.month} ${input.year}`;
  const existing = (kind: "agenda" | "campaign", name: string) => env.drafts.find((d) => d.kind === kind && nameKey(d.name) === nameKey(name));
  const agenda = existing("agenda", agendaName), campaign = existing("campaign", campaignName);
  const ratioOf = (w: number, h: number) => (w === h ? "1:1" : w * 9 === h * 16 ? "16:9" : w * 16 === h * 9 ? "9:16" : w * 5 === h * 4 ? "4:5" : "");
  const kindOf = (f: Format) => f.media_type || (f.mediaKinds?.length === 1 ? f.mediaKinds[0] : undefined);
  const pickFormats = (slot: SizeSlot | null, label: string) => {
    if (!slot) return [] as string[];
    const spec = SLOT_SIZES[slot];
    const matchesKind = (f: Format) => (f.media_type ? f.media_type === spec.kind : Boolean(f.mediaKinds?.includes(spec.kind)));
    const ids: string[] = [];
    let complete = true;
    for (const [w, h] of spec.sizes) {
      // The catalog may list exact sizes (width x height) or only an approved aspect ratio (width/height empty): match the size first, then the ratio.
      const ratio = ratioOf(w, h);
      const byRatio = (f: Format) => Boolean(ratio) && f.aspect_ratio === ratio && !(Number(f.width) > 0 && Number(f.height) > 0);
      const found = env.formats.find((f) => matchesKind(f) && Number(f.width) === w && Number(f.height) === h) || env.formats.find((f) => matchesKind(f) && byRatio(f));
      if (!found) complete = false;
      else if (!ids.includes(found.id)) ids.push(found.id);
    }
    if (!complete) warnings.push(`${label}: مقاسات «${slot}» غير مكتملة في كتالوج المقاسات`);
    return ids;
  };
  for (const row of input.rows) {
    const cfg = emptyCfg(env.today);
    const rows: IdeaCfg["rows"] = [];
    const naji = person(row.naji);
    if (naji) rows.push({ assignee: `${naji.user_id}|${naji.department_id}`, dueOn: row.najiDate || "" });
    else warnings.push(`${row.title}: المنفذ «${row.naji}» غير موجود في قائمة المنفذين`);
    const exec = person(row.executor);
    if (exec) rows.push({ assignee: `${exec.user_id}|${exec.department_id}`, dueOn: row.executorDelivery });
    else warnings.push(`${row.title}: المنفذ «${row.executor}» غير موجود في قائمة المنفذين`);
    cfg.rows = rows.length ? rows : cfg.rows;
    cfg.formatIds = pickFormats(row.sizeSlot, row.title);
    const funded = Boolean(row.fundOn);
    cfg.placement = {
      ...emptyPlacement(), kind: funded ? "shared" : "agenda",
      ...(funded
        ? { agendaDraftId: agenda?.id || NEW_DRAFT, agendaName: agenda ? "" : agendaName, agendaDate: row.publishOn, campaignDraftId: campaign?.id || NEW_DRAFT, campaignName: campaign ? "" : campaignName, campaignDate: row.fundOn as string }
        : { draftId: agenda?.id || NEW_DRAFT, name: agenda ? "" : agendaName, date: row.publishOn }),
    };
    cfgs[row.code] = cfg;
  }
  return { codes: input.rows.map((r) => r.code), cfgs, typeId: defaultTypeId(env.types, input.category), warnings };
}
