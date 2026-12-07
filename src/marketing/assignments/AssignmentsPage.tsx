import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { marketingFetch } from "../api";
import { useAuth } from "../../auth/AuthContext";
import { hasPermission } from "../../systemAccess";
import { PREFILL_KEY, buildPrefill, type PrefillInput } from "../agent/draftPrefill";
import { IdeaRow, isApproved, isEligibleForAssignment, mediaType, wasUsed } from "../ideas/ideasLogic";
import {
  Car, Executor, Format, IdeaAssignFields, IdeaCfg, Placement, PlanDraft, TaskType, NEW_DRAFT, carFromId, clientKeyFor, dedupeFormats, deliveryModeFor, defaultTypeId, emptyCfg, emptyPlacement,
  filterStockCars, formatStock, assignmentSizeMix, groupedName, ideaBriefTexts, ideaMissing, nowInRiyadh, optionalDate, placementPayload, sameCategoryGroup, stockId, validAssignmentDate,
} from "./assignmentsLogic";
import "./assignments.css";

const API = "/api/strategy-assignments";
const MAX_IDEAS = 100;
const get = <T,>(resource: string, extra = "") => marketingFetch<T>(`${API}?resource=${resource}${extra}`);
const post = <T,>(body: Record<string, unknown>) => marketingFetch<T>(API, { method: "POST", body: JSON.stringify(body) });
const kindLabel = (k?: string) => (k === "video" ? "فيديو" : "صورة");

export default function AssignmentsPage() {
  const { user } = useAuth();
  const canCreate = hasPermission(user, "marketing.assignments.create");
  const today = useMemo(() => nowInRiyadh(), []);
  const [params] = useSearchParams();
  const [ideas, setIdeas] = useState<IdeaRow[]>([]);
  const [stock, setStock] = useState<Car[]>([]);
  const [executors, setExecutors] = useState<Executor[]>([]);
  const [types, setTypes] = useState<TaskType[]>([]);
  const [formats, setFormats] = useState<Format[]>([]);
  const [drafts, setDrafts] = useState<PlanDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [active, setActive] = useState("");
  const [cfgs, setCfgs] = useState<Record<string, IdeaCfg>>({});
  const [details, setDetails] = useState<Record<string, IdeaAssignFields>>({});
  const [typeId, setTypeId] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "warn"; text: string } | null>(null);
  const [search, setSearch] = useState("");
  const [usage, setUsage] = useState<"all" | "unused" | "used">("all");
  const [catFilter, setCatFilter] = useState("all");
  const [carSearch, setCarSearch] = useState("");
  const [history, setHistory] = useState<Record<string, { taskNo: string; name: string; assignees: { name: string; dueOn: string }[]; isDeleted: boolean }[]>>({});
  const lastAttempt = useRef<{ fingerprint: string; key: string } | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [list, st, ex, cat, pd] = await Promise.all([
        marketingFetch<{ ok: boolean; ideas?: IdeaRow[]; error?: string }>("/api/strategy-ideas"),
        get<{ cars?: Car[]; error?: string }>("stock"), get<{ executors?: Executor[]; error?: string }>("executors"),
        get<{ taskTypes?: TaskType[]; formats?: Format[]; error?: string }>("catalog"), get<{ drafts?: PlanDraft[]; error?: string }>("plan-drafts"),
      ]);
      if (list.ok === false) throw new Error(list.error || "تعذر قراءة الأفكار");
      setIdeas(list.ideas || []); setStock(st.cars || []); setExecutors(ex.executors || []);
      setTypes(cat.taskTypes || []); setFormats(cat.formats || []); setDrafts(pd.drafts || []);
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر تحميل البيانات"); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void loadAll(); }, [loadAll]);

  const eligible = useMemo(() => ideas.filter((i) => isApproved(i) && isEligibleForAssignment(i)), [ideas]);
  const lockCategory = selected.length ? ideas.find((i) => i.code === selected[0])?.marketingCategory : undefined;
  const shown = useMemo(() => eligible.filter((i) => {
    if (usage === "unused" && wasUsed(i)) return false;
    if (usage === "used" && !wasUsed(i)) return false;
    if (catFilter !== "all" && !sameCategoryGroup(i.marketingCategory, catFilter)) return false;
    if (search.trim() && !(`${i.title} ${i.code}`).toLowerCase().includes(search.trim().toLowerCase())) return false;
    return true;
  }), [eligible, usage, catFilter, search]);
  const byCode = useMemo(() => new Map(ideas.map((i) => [i.code, i])), [ideas]);
  const category = String(lockCategory || "");

  const loadDetail = useCallback(async (code: string) => {
    if (details[code]) return;
    try {
      const r = await marketingFetch<{ ok?: boolean; idea?: IdeaAssignFields; error?: string }>(`/api/strategy-ideas?code=${encodeURIComponent(code)}`);
      if (!r.idea) throw new Error(r.error || "تعذر فتح الفكرة");
      const d = r.idea;
      setDetails((cur) => ({ ...cur, [code]: d }));
      setCfgs((cur) => {
        const base = cur[code] || emptyCfg(today);
        const cars = (d.approvedVehicles || []).map((v) => stockId(v));
        return { ...cur, [code]: { ...base, mode: (d.approvedCarMode as IdeaCfg["mode"]) || base.mode, cars: cars.length ? cars : base.cars } };
      });
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر فتح الفكرة"); }
  }, [details, today]);

  function ensureCfg(code: string) {
    setCfgs((cur) => {
      if (cur[code]) return cur;
      const last = Object.values(cur).slice(-1)[0];
      const next = emptyCfg(today);
      if (last) { next.placement = { ...last.placement }; next.rows = last.rows.map((r) => ({ ...r })); }
      return { ...cur, [code]: next };
    });
  }
  function toggle(code: string) {
    setNotice(null);
    setSelected((cur) => {
      if (cur.includes(code)) { const next = cur.filter((c) => c !== code); if (active === code) setActive(next[0] || ""); return next; }
      const idea = byCode.get(code);
      if (cur.length && !sameCategoryGroup(idea?.marketingCategory, byCode.get(cur[0])?.marketingCategory)) { setNotice({ kind: "warn", text: "اختر أفكارًا من نفس التصنيف في التاسك الواحد (بيعي قسط وكاش يجتمعان)." }); return cur; }
      if (cur.length >= MAX_IDEAS) { setNotice({ kind: "warn", text: `الحد الأقصى ${MAX_IDEAS} فكرة في التاسك` }); return cur; }
      ensureCfg(code); void loadDetail(code); setActive(code);
      return [...cur, code];
    });
  }
  // Deep link from the ideas page: /marketing/assignments?idea=CODE
  const deep = params.get("idea") || "";
  const deepDone = useRef(false);
  useEffect(() => { if (deep && !deepDone.current && eligible.some((i) => i.code === deep)) { deepDone.current = true; toggle(deep); } /* eslint-disable-next-line */ }, [deep, eligible]);
  // Hand-off from the manager's draft («تجهيز التكليفات»): pre-fills everything; the owner reviews and presses create himself.
  const prefillDone = useRef(false);
  useEffect(() => {
    if (params.get("prefill") !== "1" || prefillDone.current || loading || !ideas.length || !executors.length || !formats.length) return;
    prefillDone.current = true;
    let input: PrefillInput | null = null;
    try { input = JSON.parse(sessionStorage.getItem(PREFILL_KEY) || "null"); sessionStorage.removeItem(PREFILL_KEY); } catch { input = null; }
    if (!input) { setNotice({ kind: "warn", text: "لا توجد مسودة من المدير لتعبئتها" }); return; }
    const built = buildPrefill(input, { executors, formats, drafts, types, today });
    const ok = built.codes.filter((c) => eligible.some((i) => i.code === c));
    const skipped = built.codes.filter((c) => !ok.includes(c));
    setSelected(ok); setActive(ok[0] || ""); setCfgs(Object.fromEntries(ok.map((c) => [c, built.cfgs[c]]))); setTypeId(built.typeId || "");
    ok.forEach((c) => void loadDetail(c));
    const warn = [...built.warnings, ...(skipped.length ? [`أفكار غير متاحة للتكليف (مستخدمة أو غير معتمدة): ${skipped.join("، ")}`] : [])];
    setNotice({ kind: warn.length ? "warn" : "ok", text: `تمت تعبئة ${ok.length} فكرة من مسودة المدير. راجع السيارات ثم اضغط إنشاء بنفسك.${warn.length ? " " + warn.join(" · ") : ""}` });
    // eslint-disable-next-line
  }, [params, loading, ideas, executors, formats, drafts, types, eligible]);
  async function suggestCars() {
    const codes = selected.filter((c) => !confirmed(c));
    if (!codes.length) { setNotice({ kind: "ok", text: "كل الأفكار المختارة سياراتها مؤكدة" }); return; }
    setBusy(true); setNotice(null);
    try {
      await Promise.all(codes.map((c) => loadDetail(c)));
      const list = stock.slice(0, 600);
      const payload = codes.slice(0, 12).map((c) => { const i = byCode.get(c); const d = details[c]; return { code: c, title: i?.title || "", category: i?.marketingCategory || "", kind: i?.kind || "", brief: d ? `${d.briefNotes || ""}\n${d.audienceAndGoal || ""}\n${d.message || ""}` : "" }; });
      const r = await marketingFetch<{ ok?: boolean; error?: string; suggestions?: { code: string; mode: IdeaCfg["mode"]; indexes: number[]; note: string }[] }>("/api/agent", { method: "POST", body: JSON.stringify({ action: "suggest_cars", ideas: payload, stock: list.map(formatStock) }) });
      if (r.ok === false || !r.suggestions) throw new Error(r.error || "تعذر اقتراح السيارات");
      for (const sg of r.suggestions) patch(sg.code, (c) => ({ ...c, mode: sg.mode, cars: sg.indexes.map((n) => stockId(list[n])) }));
      setNotice({ kind: "ok", text: `اقتراح Claude لـ ${r.suggestions.length} فكرة (غير محفوظ): ${r.suggestions.map((x) => `${x.code}: ${x.note || x.mode}`).join(" · ")}. راجع كل فكرة ثم اضغط «تأكيد سيارات هذه الفكرة».` });
    } catch (e) { setNotice({ kind: "warn", text: `تعذر اقتراح السيارات: ${e instanceof Error ? e.message : ""}. اختر السيارات يدويًا وسيعمل الاقتراح عند توفر رصيد Claude.` }); }
    finally { setBusy(false); }
  }
  useEffect(() => { if (active) { ensureCfg(active); void loadDetail(active); } /* eslint-disable-next-line */ }, [active]);
  useEffect(() => {
    if (!typeId && category && types.length) setTypeId(defaultTypeId(types, category));
  }, [category, types, typeId]);
  useEffect(() => {
    const idea = byCode.get(active);
    if (!active || !idea || !wasUsed(idea) || history[active]) return;
    get<{ tasks?: { taskNo: string; name: string; assignees: { name: string; dueOn: string }[]; isDeleted: boolean }[] }>("idea-assignments", `&ideaCode=${encodeURIComponent(active)}`)
      .then((r) => setHistory((cur) => ({ ...cur, [active]: r.tasks || [] }))).catch(() => undefined);
  }, [active, byCode, history]);

  const patch = (code: string, fn: (c: IdeaCfg) => IdeaCfg) => setCfgs((cur) => ({ ...cur, [code]: fn(cur[code] || emptyCfg(today)) }));
  const idea = byCode.get(active);
  const detail = details[active];
  const cfg = cfgs[active] || emptyCfg(today);
  const confirmed = (code: string) => Boolean(details[code]?.creativeApprovedAt);

  const missingFor = (code: string) => {
    const i = byCode.get(code);
    return i ? ideaMissing({ cfg: cfgs[code] || emptyCfg(today), idea: i, executors, formats, drafts, stock, today, confirmed: confirmed(code) }) : ["الفكرة"];
  };
  const allMissing = selected.flatMap((code) => missingFor(code).map((m) => `${byCode.get(code)?.title || code}: ${m}`));
  const taskName = groupedName(category, selected.map((c) => byCode.get(c)?.title || c));
  const typeOk = types.some((t) => t.id === typeId);
  const sizeMix = assignmentSizeMix({ codes: selected, cfgs, ideas: byCode, formats });
  const canSubmit = canCreate && selected.length > 0 && typeOk && !allMissing.length && !sizeMix.problems.length && !busy;

  async function confirmCars() {
    if (!idea) return;
    setBusy(true); setNotice(null);
    try {
      const vehicles = cfg.cars.map((id) => carFromId(stock, id)).filter(Boolean);
      if (vehicles.length !== cfg.cars.length) throw new Error("إحدى السيارات المختارة لم تعد في الاستوك");
      const r = await post<{ ok?: boolean; error?: string }>({ action: "confirm-cars", code: idea.code, mode: cfg.mode, vehicles });
      if (r.ok === false) throw new Error(r.error || "تعذر حفظ السيارات");
      setDetails((cur) => ({ ...cur, [idea.code]: { ...cur[idea.code], approvedVehicles: vehicles as Car[], approvedCarMode: cfg.mode, creativeApprovedAt: new Date().toISOString() } }));
      setNotice({ kind: "ok", text: "تم تأكيد سيارات الفكرة وحفظها في الاستراتيجية" });
    } catch (e) { setNotice({ kind: "warn", text: e instanceof Error ? e.message : "تعذر حفظ السيارات" }); }
    finally { setBusy(false); }
  }

  async function submit() {
    setBusy(true); setNotice(null);
    try {
      if (sizeMix.problems.length) throw new Error("توزيع المقاسات غير مطابق: " + sizeMix.problems.join("، "));
      const items: Record<string, unknown>[] = [];
      const placements: unknown[] = [];
      const links: Record<string, unknown>[] = [];
      let fingerprintSource = "";
      // Pending key from an interrupted request (same ideas) is reused so the task is never duplicated.
      const storedKeys = [...new Set(selected.map((c) => details[c]?.integrationRequestKey || ""))];
      const stored = storedKeys.length === 1 && storedKeys[0] ? storedKeys[0] : "";
      const base = JSON.stringify({ selected, cfgs: selected.map((c) => cfgs[c]), typeId, taskName });
      const requestKey = stored || (lastAttempt.current?.fingerprint === base ? lastAttempt.current.key : crypto.randomUUID());
      lastAttempt.current = { fingerprint: base, key: requestKey };
      for (const code of selected) {
        const i = byCode.get(code)!; const d = details[code]; const c = cfgs[code];
        if (!d) throw new Error("افتح الفكرة أولًا لتحميل بريفها: " + i.title);
        const cars = (d.approvedVehicles || []) as Car[];
        const texts = ideaBriefTexts(d, cars);
        if ([texts.idea, texts.explanation, texts.creativeTreatment].some((t) => t.length > 20000)) throw new Error("البريف يتجاوز الحد المسموح: " + i.title);
        const rows = c.rows.map((r) => {
          const [userId, departmentId] = r.assignee.split("|");
          const person = executors.find((x) => x.user_id === userId && x.department_id === departmentId);
          if (!person || !validAssignmentDate(person, r.dueOn, today)) throw new Error("منفذ أو تاريخ تسليم غير صحيح في الفكرة: " + i.title);
          return { person, dueOn: r.dueOn, assignee: r.assignee };
        });
        const made: { clientKey: string; mode: string; dueOn: string }[] = [];
        for (const r of rows) {
          const clientKey = await clientKeyFor(requestKey, code, r.assignee);
          const mode = deliveryModeFor(r.person);
          made.push({ clientKey, mode, dueOn: r.dueOn });
          items.push({ clientKey, ideaCode: code, departmentId: r.person.department_id, assigneeId: r.person.user_id, deliveryMode: mode, mediaKind: mediaType(i), ideaName: i.title,
            idea: texts.idea, explanation: texts.explanation, creativeTreatment: texts.creativeTreatment, dueOn: r.dueOn, formatIds: c.formatIds });
        }
        const primary = made.find((m) => m.mode === "files") || made[0];
        links.push({ code, clientKey: primary.clientKey, executorName: rows.map((r) => r.person.full_name).join("، "),
          newDueDate: made.find((m) => m.mode === "files" && m.dueOn)?.dueOn || made.find((m) => m.dueOn)?.dueOn || "" });
        const pl = placementPayload(drafts, i, c.placement, today);
        if (pl) placements.push(...pl);
        fingerprintSource += code;
      }
      void fingerprintSource;
      if (items.length > 100) throw new Error("التاسك الواحد يدعم 100 مطلوب كحد أقصى. قلل عدد الأفكار أو المنفذين.");
      const result = await post<{ ok?: boolean; error?: string; taskNo?: string | number; linkWarning?: string; drafts?: unknown }>({
        action: "assign", requestKey, typeId, name: taskName, source: { planId: "mzj-2026-launch-cycle-01", ideaCodes: selected }, items, ...(placements.length ? { placements } : {}), links });
      if (result.ok === false) throw new Error(result.error || "تعذر إنشاء التكليف");
      if (result.linkWarning) { setNotice({ kind: "warn", text: result.linkWarning }); return; }
      setNotice({ kind: "ok", text: `تم إنشاء التاسك ${result.taskNo ?? ""} وتسجيل استخدام ${selected.length} فكرة في الاستراتيجية` });
      lastAttempt.current = null;
      setSelected([]); setActive(""); setCfgs({}); setDetails({}); setTypeId(""); setHistory({});
      void loadAll();
    } catch (e) { setNotice({ kind: "warn", text: e instanceof Error ? e.message : "تعذر إنشاء التكليف" }); }
    finally { setBusy(false); }
  }

  async function deleteDraft(id: string, field: "draftId" | "agendaDraftId" | "campaignDraftId") {
    if (!window.confirm("حذف هذا الاسم؟ يُحذف فقط ما لم يُرسل للمراجعة.")) return;
    try {
      const r = await post<{ ok?: boolean; error?: string }>({ action: "delete-draft", draftId: id });
      if (r.ok === false) throw new Error(r.error || "تعذر الحذف");
      setDrafts((cur) => cur.filter((d) => d.id !== id));
      setCfgs((cur) => Object.fromEntries(Object.entries(cur).map(([k, v]) => [k, v.placement[field] === id ? { ...v, placement: { ...v.placement, [field]: "" } } : v])));
    } catch (e) { setNotice({ kind: "warn", text: e instanceof Error ? e.message : "تعذر الحذف" }); }
  }

  const setPl = (p: Partial<Placement>) => patch(active, (c) => ({ ...c, placement: { ...c.placement, ...p } }));
  const kind = idea ? mediaType(idea) : "image";
  const sizes = dedupeFormats(formats.filter((f) => f.mediaKinds?.includes(kind)));
  const carList = filterStockCars(stock, carSearch).slice(0, 80);

  function draftPicker(label: string, dk: "agenda" | "campaign", fields: { draft: keyof Placement; name: keyof Placement; date: keyof Placement }) {
    const list = drafts.filter((d) => d.kind === dk);
    const dv = String(cfg.placement[fields.draft] || "");
    return (
      <div className="asg-pl-box" key={dk}>
        <b>{label}</b>
        <label>الاسم<select value={dv} onChange={(e) => setPl({ [fields.draft]: e.target.value, ...(e.target.value !== NEW_DRAFT ? { [fields.name]: "" } : {}) } as Partial<Placement>)}>
          <option value="">اختر من القائمة</option>{list.map((d) => <option key={d.id} value={d.id}>{d.name}{d.ideaCount ? ` (${d.ideaCount})` : ""}</option>)}<option value={NEW_DRAFT}>+ اسم جديد</option></select></label>
        {dv === NEW_DRAFT ? <label>الاسم الجديد<input value={String(cfg.placement[fields.name] || "")} onChange={(e) => setPl({ [fields.name]: e.target.value } as Partial<Placement>)} placeholder={dk === "agenda" ? "مثال: أجندة ديسمبر" : "مثال: حملة ديسمبر"} /></label> : null}
        {dv && dv !== NEW_DRAFT ? <button type="button" className="asg-link danger" onClick={() => void deleteDraft(dv, fields.draft as "draftId")}>حذف هذا الاسم</button> : null}
        <label>{dk === "agenda" ? "تاريخ النشر" : "تاريخ التمويل"}<input type="date" min={today} value={String(cfg.placement[fields.date] || "")} onChange={(e) => setPl({ [fields.date]: e.target.value } as Partial<Placement>)} /></label>
      </div>
    );
  }

  return (
    <div className="marketing-page asg-page" dir="rtl">
      {error ? <p className="asg-warn">{error} <button type="button" className="asg-link" onClick={() => void loadAll()}>إعادة المحاولة</button></p> : null}
      {notice ? <p className={`asg-notice ${notice.kind}`}>{notice.text}</p> : null}
      <div className="asg-layout">
        <aside className="asg-ideas">
          <h2>الأفكار المعتمدة <small>{shown.length}</small></h2>
          <div className="asg-filters">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="ابحث باسم الفكرة" />
            <select value={catFilter} onChange={(e) => setCatFilter(e.target.value)}><option value="all">كل التصنيفات</option>
              {["تعريفي - بالبراند", "تعريفي - بالويب سايت", "تعريفي - مواصفات السيارات", "بيعي - قسط", "بيعي - كاش"].map((c) => <option key={c} value={c}>{c}</option>)}</select>
            <select value={usage} onChange={(e) => setUsage(e.target.value as typeof usage)}><option value="all">كل الأفكار</option><option value="unused">لم تُستخدم</option><option value="used">استُخدمت</option></select>
          </div>
          {loading ? <p className="asg-note">جارٍ التحميل…</p> : null}
          <div className="asg-idea-list">
            {shown.map((i) => {
              const locked = Boolean(lockCategory) && !selected.includes(i.code) && !sameCategoryGroup(i.marketingCategory, lockCategory);
              const miss = selected.includes(i.code) ? missingFor(i.code).length : -1;
              return (
                <div key={i.code} className={`asg-idea${active === i.code ? " is-active" : ""}${locked ? " is-locked" : ""}`} data-cat={i.marketingCategory}>
                  <input type="checkbox" checked={selected.includes(i.code)} disabled={locked} onChange={() => toggle(i.code)} aria-label={`اختيار ${i.title}`} />
                  <button type="button" onClick={() => { if (!selected.includes(i.code)) toggle(i.code); else setActive(i.code); }} disabled={locked}>
                    <strong>{i.title}</strong>
                    <span><em>{i.marketingCategory}</em><em>{kindLabel(i.kind)}</em>{wasUsed(i) ? <em className="used">استُخدمت</em> : null}{miss === 0 ? <em className="ok">جاهزة</em> : miss > 0 ? <em className="wait">ناقص {miss}</em> : null}</span>
                  </button>
                </div>
              );
            })}
            {!loading && !shown.length ? <p className="asg-note">لا توجد أفكار معتمدة مطابقة.</p> : null}
          </div>
        </aside>

        <main className="asg-main">
          {!idea ? (
            <div className="asg-empty"><h2>اختر فكرة معتمدة من القائمة</h2><p>حدد الفكرة من اليمين لتظهر إعدادات السيارات والمنفذين والمقاسات والوجهة.</p>
              <p>لمراجعة فكرة جديدة واعتمادها: <Link to="/marketing/ideas">صفحة الأفكار</Link></p></div>
          ) : (
            <>
              <header className="asg-idea-head"><div><h2>{idea.title}</h2><span>{idea.marketingCategory} · {kindLabel(idea.kind)} · {idea.code}</span></div>
                {confirmed(idea.code) ? <b className="asg-badge ok">السيارات مؤكدة</b> : <b className="asg-badge wait">السيارات غير مؤكدة</b>}</header>
              {history[idea.code]?.length ? (
                <div className="asg-history"><b>تاسكات سابقة لهذه الفكرة</b>{history[idea.code].map((t, k) => <span key={k}>#{t.taskNo} — {t.name}{t.isDeleted ? " (محذوف)" : ""} · {t.assignees.map((a) => `${a.name} ${a.dueOn || ""}`).join("، ")}</span>)}</div>
              ) : null}

              <div className="asg-three">
                <div className="asg-col">
              <section className="asg-card"><h3>١. نوع التاسك في التسويق</h3>
                <div className="asg-row"><label>نوع التاسك<select value={typeId} onChange={(e) => setTypeId(e.target.value)}><option value="">اختر النوع</option>{types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label></div>
                <p className="asg-note">اسم التاسك: <b>{taskName}</b></p>
              </section>
              <section className="asg-card"><h3>٢. وجهة الفكرة في قسم النشر</h3>
                <label>نوع الوجهة<select value={cfg.placement.kind} onChange={(e) => setPl({ ...emptyPlacement(), kind: e.target.value as Placement["kind"] })}>
                  <option value="">اختر</option><option value="shared">مشتركة (نشر + تمويل)</option><option value="agenda">أجندة (نشر فقط)</option><option value="campaign">حملة (تمويل فقط)</option><option value="none">تاسك فقط</option></select></label>
                <div className="asg-pl">
                  {cfg.placement.kind === "shared" ? <>{draftPicker("الأجندة (تاريخ النشر)", "agenda", { draft: "agendaDraftId", name: "agendaName", date: "agendaDate" })}{draftPicker("الحملة (تاريخ التمويل)", "campaign", { draft: "campaignDraftId", name: "campaignName", date: "campaignDate" })}</> : null}
                  {cfg.placement.kind === "agenda" ? draftPicker("الأجندة (تاريخ النشر)", "agenda", { draft: "draftId", name: "name", date: "date" }) : null}
                  {cfg.placement.kind === "campaign" ? draftPicker("الحملة (تاريخ التمويل)", "campaign", { draft: "draftId", name: "name", date: "date" }) : null}
                </div>
              </section>
                </div>
                <div className="asg-col">
              <section className="asg-card"><h3>٣. المنفذون ومواعيد التسليم</h3>
                {cfg.rows.map((r, idx) => {
                  const person = executors.find((x) => x.user_id + "|" + x.department_id === r.assignee);
                  const bad = Boolean(r.assignee) && !validAssignmentDate(person, r.dueOn, today);
                  return (
                    <div className="asg-row" key={idx}>
                      <label>المنفذ<select value={r.assignee} onChange={(e) => patch(idea.code, (c) => ({ ...c, rows: c.rows.map((x, k) => (k === idx ? { ...x, assignee: e.target.value } : x)) }))}>
                        <option value="">اختر المنفذ</option>{executors.map((x) => <option key={x.user_id + x.department_id} value={x.user_id + "|" + x.department_id}>{x.full_name} — {x.department_name}</option>)}</select></label>
                      <label>تاريخ التسليم{optionalDate(person) ? " (اختياري)" : ""}<input type="date" min={today} value={r.dueOn} className={bad ? "is-bad" : ""} onChange={(e) => patch(idea.code, (c) => ({ ...c, rows: c.rows.map((x, k) => (k === idx ? { ...x, dueOn: e.target.value } : x)) }))} /></label>
                      {cfg.rows.length > 1 ? <button type="button" className="asg-link danger" onClick={() => patch(idea.code, (c) => ({ ...c, rows: c.rows.filter((_, k) => k !== idx) }))}>حذف</button> : null}
                    </div>);
                })}
                <button type="button" className="asg-btn" disabled={cfg.rows.length >= 10} onClick={() => patch(idea.code, (c) => ({ ...c, rows: [...c.rows, { assignee: "", dueOn: today }] }))}>+ إضافة منفذ لهذه الفكرة</button>
              </section>

                </div>
                <div className="asg-col">
              <section className="asg-card"><h3>٤. السيارات</h3>
                <div className="asg-row">
                  <label>نوع اختيار السيارات<select value={cfg.mode} onChange={(e) => patch(idea.code, (c) => ({ ...c, mode: e.target.value as IdeaCfg["mode"], cars: e.target.value === "none" ? [] : c.cars }))}>
                    <option value="none">لا تحتاج سيارة محددة</option><option value="single">سيارة واحدة أو أكثر</option><option value="compare">مقارنة بين سيارتين أو أكثر</option></select></label>
                  {cfg.mode !== "none" ? <label>بحث في الاستوك<input value={carSearch} onChange={(e) => setCarSearch(e.target.value)} placeholder="اسم السيارة أو الموديل" /></label> : null}
                </div>
                {cfg.mode !== "none" ? (
                  <>
                    <p className="asg-note">المحدد: <b>{cfg.cars.length}</b></p>
                    <div className="asg-cars">{carList.map((car) => { const id = stockId(car); return (
                      <label key={id} className="asg-car"><input type="checkbox" checked={cfg.cars.includes(id)} onChange={() => patch(idea.code, (c) => ({ ...c, cars: c.cars.includes(id) ? c.cars.filter((x) => x !== id) : [...c.cars, id] }))} />
                        <span><strong>{car.car_name || "-"} | {car.statement || "-"} | {car.model_year || "-"}</strong><small>الخارجي: {car.exterior_color || "-"} | الداخلي: {car.interior_color || "-"}</small></span></label>); })}
                      {!carList.length ? <p className="asg-note">لا توجد سيارات مطابقة.</p> : null}</div>
                  </>
                ) : null}
                <button type="button" className="asg-btn" disabled={busy || !selected.length} onClick={() => void suggestCars()}>اقتراح السيارات (Claude) للأفكار غير المؤكدة</button>
                <button type="button" className="asg-btn primary" disabled={busy || (cfg.mode === "single" && cfg.cars.length < 1) || (cfg.mode === "compare" && cfg.cars.length < 2)} onClick={() => void confirmCars()}>
                  {confirmed(idea.code) ? "حفظ تأكيد السيارات" : "تأكيد سيارات هذه الفكرة"}</button>
              </section>

              <section className="asg-card"><h3>٥. {kind === "video" ? "مقاس الفيديو (مقاس واحد فقط)" : "مقاسات الصور"}</h3>
                <div className="asg-sizes">{sizes.map((s) => (
                  <label key={s.key} className="asg-size"><input type={kind === "video" ? "radio" : "checkbox"} name={kind === "video" ? `asg-video-size-${idea.code}` : undefined} checked={s.ids.some((id) => cfg.formatIds.includes(id))}
                    onChange={(e) => patch(idea.code, (c) => ({ ...c, formatIds: kind === "video" ? [s.rep] : e.target.checked ? [...c.formatIds.filter((x) => !s.ids.includes(x)), s.rep] : c.formatIds.filter((x) => !s.ids.includes(x)) }))} />
                    <span><b>{kind === "video" ? "فيديو" : "صورة"} · {s.ratio}{s.orientation ? ` · ${s.orientation}` : ""}</b>
                      {s.width && s.height ? <small dir="ltr">{s.width} × {s.height} px</small> : null}
                      <small>{s.platforms ? `المنصات: ${s.platforms}` : "بدون منصات محددة"}</small></span></label>))}
                  {!sizes.length ? <p className="asg-note">لا توجد مقاسات معتمدة لهذا النوع. أضفها من الإعدادات ← مقاسات المحتوى.</p> : null}</div>
              </section>
                </div>
              </div>
              {detail ? null : <p className="asg-note">جارٍ تحميل بريف الفكرة…</p>}
            </>
          )}

          {selected.length ? (
            <section className="asg-card asg-submit">
              <h3>إنشاء التاسك ({selected.length} فكرة)</h3>
              <div className="asg-note">توزيع المقاسات المعتمد: {sizeMix.counts.map((c) => `${c.label} ${c.have}/${c.need}`).join(" · ")}</div>
              {sizeMix.problems.length ? <div className="asg-missing"><b>توزيع المقاسات غير مطابق:</b>{sizeMix.problems.map((m, k) => <span key={k}>{m}</span>)}</div> : null}
              {allMissing.length || !typeOk ? <div className="asg-missing"><b>أكمل المطلوب:</b>{!typeOk ? <span>نوع التاسك</span> : null}{allMissing.map((m, k) => <span key={k}>{m}</span>)}</div> : <div className="asg-ready">كل الأفكار جاهزة للتكليف.</div>}
              <button type="button" className="asg-btn primary big" disabled={!canSubmit} onClick={() => void submit()}>{busy ? "جارٍ التنفيذ…" : `إنشاء تاسك واحد يحتوي ${selected.length} فكرة`}</button>
            </section>
          ) : null}
        </main>
      </div>
    </div>
  );
}
