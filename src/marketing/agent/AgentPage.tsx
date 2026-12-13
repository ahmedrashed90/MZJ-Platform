import { useCallback, useEffect, useRef, useState } from "react";
import { Robot, PaperPlaneRight, CheckCircle, XCircle, ArrowClockwise, Tray, BookOpen, ClockCounterClockwise, ChartBar, Sparkle } from "@phosphor-icons/react";
import { marketingFetch } from "../api";
import { useAuth } from "../../auth/AuthContext";
import { hasPermission } from "../../systemAccess";
import { LiveDashboard } from "./LiveDashboard";
import { PublishBrief } from "./PublishBrief";
import { TaskPlanPreview } from "./TaskPlanPreview";
import "./agent.css";

type Msg = { role: "user" | "assistant"; content: string };
type Proposal = { id: string; created_at: string; kind: string; title: string; body: string; target_ref: string | null; payload?: { taskDraft?: { tasks: { block: string; name: string; input?: { rows: { code: string; title: string; executor: string; executorDelivery: string; najiDate: string | null; publishOn: string; fundOn: string | null }[] } }[]; done: { block: string; taskNo: string }[] }; idea?: Record<string, unknown>; platformPlan?: { items?: { code: string; groups: string[]; reason: string }[] }; captionPlan?: { items?: { lineId: string; platform: string; postType: string; ideaName: string; caption: string; hashtags: string }[] }; fixPlan?: { links?: { lineId: string; url: string; platform: string; postType: string; ideaName: string; note: string }[]; resets?: { targetId: string; platform: string; postType: string; ideaName: string; verified: boolean; note: string }[] } } | null; status: "pending" | "approved" | "rejected" | "done"; decision_note: string | null };
type Status = { mode: string; configured: boolean; strategyConfigured: boolean; callsToday: number; dailyCallLimit: number; pending: number; spendTodayUsd: number | null; spendMonthUsd: number | null; audit?: { created_at: string; kind: string; tool: string | null; result_summary: string | null; ok: boolean }[] };

const KIND: Record<string, string> = { review_note: "ملاحظة مراجعة", caption_suggestion: "اقتراح كابشن", overdue_alert: "تنبيه تأخير", platform_suggestion: "اقتراح منصات", idea_suggestion: "اقتراح فكرة", stock_alert: "تنبيه استوك", publish_fix: "إصلاح نشر", experience_suggestion: "اقتراح خبرة", other: "اقتراح" };
const PLATFORM_AR: Record<string, string> = { facebook: "فيسبوك", instagram: "إنستجرام", tiktok: "تيك توك", snapchat: "سناب", x: "X", linkedin: "لينكد إن", youtube: "يوتيوب", google: "جوجل" };
const IDEA_LABELS: [string, string][] = [["marketingCategory", "التصنيف"], ["type", "النوع"], ["hook", "الهوك"], ["audienceAndGoal", "الجمهور والهدف"], ["message", "الرسالة"], ["creativeTreatment", "المعالجة"], ["visualDescription", "الوصف البصري"], ["screenText", "نص الشاشة"], ["script", "السكربت"], ["executionMethod", "أسلوب التنفيذ"], ["productionNotes", "تنبيهات التنفيذ"], ["shootingAssets", "مطلوبات التصوير"]];
const FILTERS: [string, string][] = [["pending", "بانتظار موافقتي"], ["approved", "تمت الموافقة"], ["done", "تم التنفيذ"], ["rejected", "مرفوضة"]];
const IDEA_CATEGORIES = ["تعريفي - بالبراند", "تعريفي - بالويب سايت", "تعريفي - مواصفات السيارات", "بيعي - قسط", "بيعي - كاش"];
const IDEA_TYPES: [string, string][] = [["image", "صور"], ["video", "فيديو"]];
const SUGGESTIONS = ["إيه وضع التسويق النهارده؟", "إيه التاسكات المتأخرة؟ ولو فيه تأخير ضيفه للصندوق", "اعرض جدول النشر الأسبوع الجاي", "لخّص الأجندات الحالية"];

export function AgentPage() {
  const { user } = useAuth();
  const canDecide = hasPermission(user, "marketing.agent.decide");
  const canChat = hasPermission(user, "marketing.agent.chat");
  const canTrain = hasPermission(user, "marketing.agent.train");
  const [tab, setTab] = useState<"inbox" | "chat" | "plan" | "knowledge" | "log">("inbox");
  const [sections, setSections] = useState<{ key: string; title: string; chars: number }[]>([]);
  const [kKey, setKKey] = useState("");
  const [kBody, setKBody] = useState("");
  const [kMsg, setKMsg] = useState("");
  type Plan = { items: number; itemsWithReviewNotes: number; batches: number; batchesDone: number; estimateUsd: number; draft: { updated_at: string } | null; activeUpdatedAt: string | null };
  const [plan, setPlan] = useState<Plan | null>(null);
  const [expBusy, setExpBusy] = useState(false);
  const [expMsg, setExpMsg] = useState("");
  const loadPlan = useCallback(() => marketingFetch<Plan & { ok: boolean }>("/api/agent?experience=1").then(setPlan).catch(() => setPlan(null)), []);
  const [status, setStatus] = useState<Status | null>(null);
  const [filter, setFilter] = useState("pending");
  const [items, setItems] = useState<Proposal[]>([]);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [messages, setMessages] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);
  const [ideaTopic, setIdeaTopic] = useState("");
  const [ideaCount, setIdeaCount] = useState(3);
  const [ideaCats, setIdeaCats] = useState<string[]>([]);
  const [ideaTypes, setIdeaTypes] = useState<string[]>(["image", "video"]);
  const [ideaNotes, setIdeaNotes] = useState("");
  const [ideaBusy, setIdeaBusy] = useState(false);
  const [ideaMsg, setIdeaMsg] = useState("");
  type StockRow = { approvedUnused: number; approvedUsed: number; pendingReview: number; video: number; image: number };
  const [stock, setStock] = useState<{ stock: Record<string, StockRow>; salesCombined: { approvedUnused: number; video: number; image: number } } | null>(null);
  const [stockErr, setStockErr] = useState("");
  const loadStock = useCallback(() => marketingFetch<{ ok: boolean; error?: string; stock?: Record<string, StockRow>; salesCombined?: { approvedUnused: number; video: number; image: number } }>("/api/agent?stock=1")
    .then((r) => { if (r.ok && r.stock && r.salesCombined) { setStock({ stock: r.stock, salesCombined: r.salesCombined }); setStockErr(""); } else setStockErr(r.error || "تعذر قراءة الرصيد"); })
    .catch((e) => setStockErr(e instanceof Error ? e.message : "تعذر قراءة الرصيد")), []);

  const loadStatus = useCallback((withAudit = false) => marketingFetch<Status & { ok: boolean }>(`/api/agent${withAudit ? "?audit=1" : ""}`).then(setStatus).catch(() => setStatus(null)), []);
  const loadInbox = useCallback(() => marketingFetch<{ proposals: Proposal[]; pending: number }>(`/api/agent?inbox=1&status=${filter}`)
    .then((r) => { setItems(r.proposals); setStatus((s) => (s ? { ...s, pending: r.pending } : s)); setError(""); })
    .catch((e) => setError(e instanceof Error ? e.message : "تعذر تحميل الصندوق")), [filter]);

  useEffect(() => { void loadStatus(tab === "log"); }, [loadStatus, tab]);
  useEffect(() => { if (tab === "inbox") void loadInbox(); }, [tab, loadInbox]);
  useEffect(() => { if (tab === "inbox") void loadStock(); }, [tab, loadStock]);
  useEffect(() => { if (tab === "knowledge") void loadPlan(); }, [tab, loadPlan]);
  useEffect(() => { if (tab === "knowledge") marketingFetch<{ sections: typeof sections }>("/api/agent?knowledge=1").then((r) => setSections(r.sections)).catch(() => setError("تعذر تحميل المكتبة")); }, [tab]);
  async function runExperience() {
    if (!plan || expBusy) return;
    if (!window.confirm(`سيحلل ${plan.items} فكرة على ${plan.batches} دفعة، وتكلفته التقريبية ${plan.estimateUsd} دولار. نبدأ؟`)) return;
    setExpBusy(true); setExpMsg("");
    try {
      let offset = 0, n = 0;
      for (let guard = 0; guard < 40; guard += 1) {
        n += 1; setExpMsg(`تحليل الدفعة ${n} من ${plan.batches}…`);
        const r = await marketingFetch<{ done: boolean; nextOffset: number }>("/api/agent", { method: "POST", body: JSON.stringify({ action: "experience_batch", offset }) });
        offset = r.nextOffset;
        if (r.done) break;
      }
      setExpMsg("دمج النتائج في مسودة الدليل…");
      await marketingFetch("/api/agent", { method: "POST", body: JSON.stringify({ action: "experience_synthesize" }) });
      setExpMsg("المسودة جاهزة: افتح قسم «دليل الخبرة (مسودة)» وراجعها ثم اعتمدها.");
      await loadPlan();
      const r = await marketingFetch<{ sections: typeof sections }>("/api/agent?knowledge=1"); setSections(r.sections);
    } catch (e) { setExpMsg(e instanceof Error ? e.message : "تعذر التحليل"); }
    finally { setExpBusy(false); }
  }
  async function approveGuide() {
    if (!window.confirm("اعتماد المسودة؟ سيبدأ المدير يقرأ دليل الخبرة في توليد الأفكار والمراجعة والكابشن.")) return;
    try { await marketingFetch("/api/agent", { method: "POST", body: JSON.stringify({ action: "experience_approve" }) }); setExpMsg("تم اعتماد دليل الخبرة"); await loadPlan(); const r = await marketingFetch<{ sections: typeof sections }>("/api/agent?knowledge=1"); setSections(r.sections); }
    catch (e) { setExpMsg(e instanceof Error ? e.message : "تعذر الاعتماد"); }
  }
  async function openSection(key: string) {
    setKKey(key); setKMsg("");
    const r = await marketingFetch<{ section: { body: string } | null }>(`/api/agent?knowledge=1&key=${encodeURIComponent(key)}`).catch(() => null);
    setKBody(r?.section?.body || "");
  }
  async function saveSection(reset = false) {
    setKMsg("");
    try {
      await marketingFetch("/api/agent", { method: "POST", body: JSON.stringify(reset ? { action: "knowledge_reset", key: kKey } : { action: "knowledge_save", key: kKey, body: kBody }) });
      if (reset) await openSection(kKey);
      setKMsg(reset ? "رجع للنص الأصلي" : "تم الحفظ");
    } catch (e) { setKMsg(e instanceof Error ? e.message : "تعذر الحفظ"); }
  }
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [messages, busy]);

  async function applyFit(id: string) {
    if (!window.confirm("سيتم حفظ المنصات وأنواع النشر لكل فكرة في المسودة. تاريخ النشر لكل فكرة يبقى كما هو. نكمل؟")) return;
    setBusyId(id); setError("");
    try {
      const r = await marketingFetch<{ ok?: boolean; error?: string; note?: string; failed?: string[] }>("/api/agent", { method: "POST", body: JSON.stringify({ action: "platformfit_apply", id }) });
      if (r.ok === false) throw new Error(r.error || "تعذر تطبيق المنصات");
      if (r.failed?.length) setError(`${r.note || ""} ${r.failed.slice(0, 4).join(" · ")}`);
      await loadInbox();
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر تطبيق المنصات"); }
    finally { setBusyId(""); }
  }
  async function applyCaptionPlan(id: string) {
    if (!window.confirm("سيتم حفظ الكابشن والهاشتاج لكل منشور في «تجهيز النشر». المنشورات التي لها كابشن لا تُمس، ولا يتغير أي تاريخ. نكمل؟")) return;
    setBusyId(id); setError("");
    try {
      const r = await marketingFetch<{ ok?: boolean; error?: string; note?: string; failed?: string[] }>("/api/agent", { method: "POST", body: JSON.stringify({ action: "captions_apply", id }) });
      if (r.ok === false) throw new Error(r.error || "تعذر حفظ الكابشنات");
      if (r.failed?.length) setError(`${r.note || ""} ${r.failed.slice(0, 4).join(" · ")}`);
      await loadInbox();
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر حفظ الكابشنات"); }
    finally { setBusyId(""); }
  }
  async function applyFixPlan(id: string) {
    if (!window.confirm("سيتم تسجيل الروابط التي وجدها المدير على الصفحة (لا تُعدَّل بعد الحفظ) وإعادة المنشورات العالقة للانتظار بعد تأكده أنها لم تُنشر. لا يتغير أي تاريخ. نكمل؟")) return;
    setBusyId(id); setError("");
    try {
      const r = await marketingFetch<{ ok?: boolean; error?: string; note?: string; failed?: string[] }>("/api/agent", { method: "POST", body: JSON.stringify({ action: "fix_apply", id }) });
      if (r.ok === false) throw new Error(r.error || "تعذر تنفيذ إصلاح النشر");
      if (r.failed?.length) setError(`${r.note || ""} ${r.failed.slice(0, 4).join(" · ")}`);
      await loadInbox();
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر تنفيذ إصلاح النشر"); }
    finally { setBusyId(""); }
  }
  const canCreateTasks = hasPermission(user, "marketing.assignments.create");
  const [createMsg, setCreateMsg] = useState<Record<string, { text: string; problems?: string[] }>>({});
  /** Owner approved the draft: the server creates the 4 tasks + agenda + campaign, one task per call (resumable, never duplicates). */
  async function createFromDraft(id: string, approveFirst: boolean) {
    setBusyId(id); setError("");
    try {
      if (approveFirst) await marketingFetch("/api/agent", { method: "POST", body: JSON.stringify({ action: "decide", id, decision: "approve" }) });
      for (let guard = 0; guard < 8; guard++) {
        const r = await marketingFetch<{ ok: boolean; finished?: boolean; done?: number; total?: number; note?: string; problems?: string[] }>("/api/agent", { method: "POST", body: JSON.stringify({ action: "taskdraft_step", id }) });
        if (!r.ok) { setCreateMsg((cur) => ({ ...cur, [id]: { text: `توقف الإنشاء بعد ${r.done ?? 0} من ${r.total ?? 4} تاسكات. لم يُغيَّر شيء غير ما تم إنشاؤه:`, problems: r.problems } })); break; }
        setCreateMsg((cur) => ({ ...cur, [id]: { text: r.finished ? (r.note || "تم الإنشاء") : `تم إنشاء ${r.done} من ${r.total} تاسكات…` } }));
        if (r.finished) {
          // The mechanical rest: platforms on the agenda draft, date check, send for review. Stops with the reason if anything is off.
          setCreateMsg((cur) => ({ ...cur, [id]: { text: "تم إنشاء التاسكات. المدير يطبّق المنصات ويرسل الأجندة للمراجعة…" } }));
          const c = await marketingFetch<{ ok: boolean; steps?: string[]; problems?: string[] }>("/api/agent", { method: "POST", body: JSON.stringify({ action: "agenda_chain", id }) });
          setCreateMsg((cur) => ({ ...cur, [id]: c.ok ? { text: (c.steps || []).join(" · ") + ". الاعتماد النهائي للأجندة لك." } : { text: "توقفت خطوات الأجندة (التاسكات اتعملت):", problems: c.problems } }));
          break;
        }
      }
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر الإنشاء"); }
    finally { setBusyId(""); await loadInbox(); }
  }

  async function decide(id: string, decision: "approve" | "reject" | "done" | "reopen" | "changes", note = "") {
    setBusyId(id); setError("");
    try { await marketingFetch("/api/agent", { method: "POST", body: JSON.stringify({ action: "decide", id, decision, note }) }); await loadInbox(); }
    catch (e) { setError(e instanceof Error ? e.message : "تعذر تسجيل القرار"); }
    finally { setBusyId(""); }
  }

  async function requestIdeas() {
    const topic = ideaTopic.trim();
    if (ideaBusy) return;
    if (!topic) { setIdeaMsg("اكتب الفكرة أو الموضوع المطلوب"); return; }
    if (!ideaCats.length) { setIdeaMsg("اختر تصنيفًا واحدًا على الأقل"); return; }
    if (!ideaTypes.length) { setIdeaMsg("اختر النوع: صور أو فيديو أو الاثنين"); return; }
    const cats = IDEA_CATEGORIES.filter((c) => ideaCats.includes(c));
    const types = IDEA_TYPES.map(([k]) => k).filter((k) => ideaTypes.includes(k));
    const requests = Array.from({ length: ideaCount }, (_, i) => {
      const category = cats[i % cats.length];
      const typeLabel = types[Math.floor(i / cats.length) % types.length] === "video" ? "فيديو" : "صورة";
      return `اقترح فكرة واحدة عن: ${topic}\n\nالتصنيف: ${category}\nالنوع: ${typeLabel}\n${ideaNotes.trim() ? `\nملاحظات المالك: ${ideaNotes.trim()}\n` : ""}\nهذه الفكرة رقم ${i + 1} من ${ideaCount} في نفس الطلب وتُكتب بالتوازي مع الباقي، فاختر زاوية مميزة (مثل: عاطفية، معلوماتية، عرض، سؤال وجواب، قصة قصيرة) ولا تتكرر مع باقي الزوايا. راجع existing_ideas عشان ما تتكررش مع فكرة موجودة، واسحب إلهام من الملهمات.\n\nأضفها كاقتراح idea_suggestion في استدعاء propose_action واحد بحقل idea كامل، والتصنيف والنوع بالظبط زي ما كتبتهم. بدون تواريخ ولا منفذين ولا أكواد، وبدون أي سعر أو قسط أو نسبة غير مؤكدة.`;
    });
    setIdeaBusy(true); setIdeaMsg(""); setError("");
    try {
      const results = await Promise.allSettled(requests.map((message) => marketingFetch<{ reply: string }>("/api/agent", { method: "POST", body: JSON.stringify({ message, history: [] }) })));
      const failed = results.filter((r) => r.status === "rejected").length;
      setIdeaMsg(failed ? `اكتمل ${results.length - failed} من ${results.length}. ${failed} فشلت، جرّب "هات الأفكار" مرة تانية للباقي.` : "تمت إضافة الأفكار للصندوق. راجعها بالأسفل.");
      setFilter("pending"); await loadInbox(); void loadStatus();
    } catch (e) { setIdeaMsg(e instanceof Error ? e.message : "تعذر توليد الأفكار"); }
    finally { setIdeaBusy(false); }
  }

  async function send(value: string) {
    const message = value.trim();
    if (!message || busy) return;
    setError(""); setText(""); setBusy(true);
    const history = messages;
    setMessages([...history, { role: "user", content: message }]);
    try {
      const r = await marketingFetch<{ reply: string }>("/api/agent", { method: "POST", body: JSON.stringify({ message, history }) });
      setMessages((c) => [...c, { role: "assistant", content: r.reply }]);
      void loadStatus();
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر تنفيذ الطلب"); }
    finally { setBusy(false); }
  }

  return (
    <div className="marketing-page agent-page" dir="rtl">
      {status && !status.configured ? <p className="agent-warn">مفتاح Claude API غير مضبوط في Vercel.</p> : null}
      {status && status.configured && !status.strategyConfigured ? <p className="agent-warn">الربط مع سيستم الاستراتيجية غير مفعّل (MZJ_STRATEGY_AGENT_KEY).</p> : null}
      <header className="agent-hero">
        <div className="agent-hero-main">
          <span className="agent-hero-icon"><Robot size={32} weight="duotone" /></span>
          <div><span className="agent-eyebrow">MZJ · MARKETING INTELLIGENCE</span><h1>مدير التسويق الذكي</h1><p>مركز متابعة الأداء والأفكار والموافقات</p></div>
        </div>
        {status ? <div className="agent-hero-metrics" aria-label="استخدام المدير الذكي">
          <div><span>رسائل اليوم</span><strong dir="ltr">{status.callsToday} <small>/ {status.dailyCallLimit}</small></strong></div>
          {status.spendTodayUsd !== null ? <><div><span>تكلفة اليوم (تقريبية)</span><strong dir="ltr">${status.spendTodayUsd}</strong></div><div><span>تكلفة الشهر (تقريبية)</span><strong dir="ltr">${status.spendMonthUsd}</strong></div></> : null}
        </div> : null}
      </header>
      <div className="agent-tabs" role="tablist" aria-label="أقسام مدير التسويق الذكي">
        <button type="button" role="tab" aria-selected={tab === "inbox"} className={tab === "inbox" ? "on" : ""} onClick={() => setTab("inbox")}><Tray size={16} /> صندوق الموافقات{status?.pending ? <b>{status.pending}</b> : null}</button>
        <button type="button" role="tab" aria-selected={tab === "chat"} className={tab === "chat" ? "on" : ""} onClick={() => setTab("chat")}><Robot size={16} /> المحادثة</button>
        <button type="button" role="tab" aria-selected={tab === "plan"} className={tab === "plan" ? "on" : ""} onClick={() => setTab("plan")}><ChartBar size={18} /> تجهيز التكليفات</button>
        <button type="button" role="tab" aria-selected={tab === "knowledge"} className={tab === "knowledge" ? "on" : ""} onClick={() => setTab("knowledge")}><BookOpen size={18} /> مكتبة المعرفة</button>
        <button type="button" role="tab" aria-selected={tab === "log"} className={tab === "log" ? "on" : ""} onClick={() => setTab("log")}><ClockCounterClockwise size={18} /> سجل النشاط</button>
        <button type="button" className="agent-refresh" onClick={() => { void loadStatus(tab === "log"); if (tab === "inbox") void loadInbox(); }} aria-label="تحديث"><ArrowClockwise size={16} /></button>
      </div>
      {error ? <p className="agent-warn">{error}</p> : null}

      {tab === "inbox" ? <PublishBrief /> : null}
      {tab === "inbox" ? <LiveDashboard /> : null}

      {tab === "inbox" ? (
        <>
        <section className="agent-card agent-stock">
          <h3><ChartBar size={21} /> رصيد الأفكار (معتمدة ولم تُستخدم) <button type="button" className="agent-refresh" onClick={() => void loadStock()} aria-label="تحديث الرصيد"><ArrowClockwise size={14} /></button></h3>
          {stockErr ? <p className="agent-note">{stockErr}</p> : null}
          {stock ? (
            <div className="agent-table-scroll"><table>
              <thead><tr><th>التصنيف</th><th>المتاح</th><th>فيديو</th><th>صور</th><th>الناقص عن 9</th></tr></thead>
              <tbody>
                {([["بيعي (قسط + كاش)", stock.salesCombined.approvedUnused, stock.salesCombined.video, stock.salesCombined.image], ...["تعريفي - بالبراند", "تعريفي - مواصفات السيارات", "تعريفي - بالويب سايت"].map((c): [string, number, number, number] => [c, stock.stock[c]?.approvedUnused ?? 0, stock.stock[c]?.video ?? 0, stock.stock[c]?.image ?? 0])] as [string, number, number, number][]).map(([label, n, v, im]) => (
                  <tr key={label}><td>{label}</td><td>{n}</td><td>{v} / 4</td><td>{im} / 5</td><td className={n >= 9 && v >= 4 && im >= 5 ? "ok" : "bad"}>{Math.max(0, 9 - n)}{n >= 9 && (v < 4 || im < 5) ? " (النوع ناقص)" : ""}</td></tr>
                ))}
              </tbody>
            </table></div>
          ) : !stockErr ? <p className="agent-note">جارٍ القراءة…</p> : null}
        </section>
        <section className="agent-card agent-ideas">
          <div className="agent-section-heading"><span className="agent-section-icon"><Sparkle size={23} /></span><div><h3>أفكار جديدة</h3><p>حدد الموضوع والتصنيف ونوع المحتوى</p></div></div>
          <label>الفكرة أو الموضوع المطلوب
            <input value={ideaTopic} onChange={(e) => setIdeaTopic(e.target.value)} placeholder="مثال: عيد الأم" disabled={ideaBusy} />
          </label>
          <div className="agent-ideas-row">
            <label>عدد الأفكار
              <select value={ideaCount} onChange={(e) => setIdeaCount(Number(e.target.value))} disabled={ideaBusy}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}</select>
            </label>
            <fieldset disabled={ideaBusy} className="agent-types"><legend>النوع (اختر واحدًا أو الاثنين)</legend>
              {IDEA_TYPES.map(([k, label]) => <label key={k} className="agent-check"><input type="checkbox" checked={ideaTypes.includes(k)} onChange={(e) => setIdeaTypes((cur) => e.target.checked ? [...cur, k] : cur.filter((x) => x !== k))} /> {label}</label>)}
            </fieldset>
          </div>
          <fieldset disabled={ideaBusy}><legend>التصنيف (اختر واحدًا أو أكثر)</legend>
            {IDEA_CATEGORIES.map((c) => <label key={c} className="agent-check"><input type="checkbox" checked={ideaCats.includes(c)} onChange={(e) => setIdeaCats((cur) => e.target.checked ? [...cur, c] : cur.filter((x) => x !== c))} /> {c}</label>)}
          </fieldset>
          <label>ملاحظات (اختياري)
            <input value={ideaNotes} onChange={(e) => setIdeaNotes(e.target.value)} placeholder="مثال: نبرة عاطفية بدون مبالغة" disabled={ideaBusy} />
          </label>
          <button type="button" className="agent-ideas-go" onClick={() => void requestIdeas()} disabled={ideaBusy}>{ideaBusy ? "جارٍ توليد الأفكار… قد يستغرق دقيقة" : "هات الأفكار"}</button>
          {ideaMsg ? <p className="agent-note">{ideaMsg}</p> : null}
          {ideaCats.length > 1 || ideaTypes.length > 1 ? <p className="agent-note">الأفكار توزَّع على التصنيفات والأنواع المختارة بالتناوب.</p> : null}
        </section>
        <section className="agent-card agent-inbox">
          <div className="agent-section-heading"><span className="agent-section-icon"><Tray size={23} /></span><div><h3>صندوق الموافقات</h3><p>مراجعة الاقتراحات والقرارات</p></div></div>
          <div className="agent-filters">{FILTERS.map(([k, label]) => <button type="button" key={k} className={filter === k ? "on" : ""} onClick={() => setFilter(k)}>{label}</button>)}</div>
          {!items.length ? (
            <div className="agent-empty"><p>{filter === "pending" ? "لا توجد اقتراحات بانتظارك. اطلب من المدير فحص التأخير أو مراجعة المحتوى من تبويب المحادثة وسيضع اقتراحاته هنا." : "لا يوجد شيء في هذه القائمة."}</p></div>
          ) : items.map((p) => (
            <article key={p.id} className={`agent-proposal ${p.status}`}>
              <div className="agent-proposal-head"><span className="agent-kind">{KIND[p.kind] || KIND.other}</span>{p.target_ref ? <code>{p.target_ref}</code> : null}<small>{new Date(p.created_at).toLocaleDateString("ar-SA")}</small></div>
              <h3>{p.title}</h3>
              {p.body ? <p>{p.body}</p> : null}
              {p.kind === "idea_suggestion" && p.payload?.idea ? (
                <details className="agent-idea" open={p.status === "pending"}>
                  <summary>تفاصيل الفكرة (ستُرفع لأفكار الاستراتيجية عند الموافقة)</summary>
                  {IDEA_LABELS.filter(([k]) => p.payload?.idea?.[k]).map(([k, label]) => <div key={k}><b>{label}:</b> {k === "type" ? (p.payload?.idea?.[k] === "video" ? "فيديو" : "صورة") : String(p.payload?.idea?.[k])}</div>)}
                  {Array.isArray(p.payload?.idea?.publishPlan) && (p.payload.idea.publishPlan as { platform: string; postType: string; ratio: string }[]).length ? <div><b>المنصة · نوع النشر · المقاس:</b> {(p.payload.idea.publishPlan as { platform: string; postType: string; ratio: string }[]).map((x) => `${PLATFORM_AR[x.platform] || x.platform} · ${x.postType} · ${x.ratio}`).join("  |  ")}</div> : null}
                  {Array.isArray(p.payload?.idea?.imageSlides) ? (p.payload.idea.imageSlides as Record<string, string>[]).map((sl, i) => <div key={`s${i}`} className="agent-idea-block"><b>الصورة {i + 1}{sl.title ? ` – ${sl.title}` : ""}</b><div>النص: {sl.screenText}</div><div>التصور: {sl.visualDescription}</div>{sl.supportingText ? <div>المساند: {sl.supportingText}</div> : null}{sl.notes ? <div>ملاحظات: {sl.notes}</div> : null}</div>) : null}
                  {Array.isArray(p.payload?.idea?.scenes) ? (p.payload.idea.scenes as Record<string, string | number>[]).map((sc, i) => <div key={`c${i}`} className="agent-idea-block"><b>المشهد {i + 1}{sc.title ? ` – ${sc.title}` : ""}{sc.startSecond != null ? ` (${sc.startSecond}–${sc.endSecond ?? ""} ث)` : ""}</b><div>المرئي: {sc.visual}</div>{sc.voiceOver ? <div>الفويس أوفر: {sc.voiceOver}</div> : null}{sc.screenText ? <div>النص: {sc.screenText}</div> : null}{sc.camera ? <div>الكاميرا: {sc.camera}</div> : null}</div>) : null}
                  {p.payload?.idea?.captionsByPlatform ? <div><b>كابشن لكل منصة:</b> {Object.keys(p.payload.idea.captionsByPlatform as object).join("، ")}</div> : null}
                </details>
              ) : null}
              {p.kind === "platform_suggestion" && p.payload?.platformPlan?.items ? (
                <details className="agent-idea">
                  <summary>المنصات المقترحة لكل فكرة ({p.payload.platformPlan.items.length})</summary>
                  {p.payload.platformPlan.items.map((it) => <div key={it.code}><b>{it.code}:</b> {it.reason}</div>)}
                </details>
              ) : null}
              {p.kind === "caption_suggestion" && p.payload?.captionPlan?.items ? (
                <details className="agent-idea">
                  <summary>الكابشنات المقترحة ({p.payload.captionPlan.items.length})</summary>
                  {p.payload.captionPlan.items.map((it) => <div key={it.lineId} className="agent-idea-block"><b>{it.ideaName} · {it.platform} · {it.postType}</b><div style={{ whiteSpace: "pre-wrap" }}>{it.caption}</div><div>{it.hashtags}</div></div>)}
                </details>
              ) : null}
              {p.kind === "publish_fix" && p.payload?.fixPlan ? (
                <details className="agent-idea" open>
                  <summary>الإصلاحات المقترحة ({(p.payload.fixPlan.links?.length || 0) + (p.payload.fixPlan.resets?.length || 0)})</summary>
                  {(p.payload.fixPlan.links || []).map((it) => <div key={it.lineId} className="agent-idea-block"><b>رابط · {it.ideaName} · {it.platform} · {it.postType}</b><div>{it.note}</div><a href={it.url} target="_blank" rel="noreferrer">فتح المنشور للتأكد</a></div>)}
                  {(p.payload.fixPlan.resets || []).map((it) => <div key={it.targetId} className="agent-idea-block"><b>إعادة تعيين · {it.ideaName} · {it.platform} · {it.postType}</b><div>{it.note}</div></div>)}
                </details>
              ) : null}
              {p.payload?.taskDraft ? <details className="agent-draft" open>
                <summary>المسودة المجمّدة المرفوعة للموافقة ({p.payload.taskDraft.tasks.reduce((n, t) => n + (t.input?.rows.length || 0), 0)} فكرة)</summary>
                {p.payload.taskDraft.tasks.map((t) => <div key={t.block}>
                  <h4>{t.name}</h4>
                  <table><thead><tr><th>#</th><th>الفكرة</th><th>المنفذ</th><th>التسليم</th><th>تصوير ناجي</th><th>النشر</th><th>التمويل</th></tr></thead>
                  <tbody>{(t.input?.rows || []).map((r, i) => <tr key={r.code}><td>{i + 1}</td><td>{r.title} <small>{r.code}</small></td><td>{r.executor}</td><td>{r.executorDelivery}</td><td>{r.najiDate || "بدون"}</td><td>{r.publishOn}</td><td>{r.fundOn || "أجندة فقط"}</td></tr>)}</tbody></table>
                </div>)}
              </details> : null}
              {p.decision_note ? <p className="agent-note">{p.decision_note}</p> : null}
              <div className="agent-proposal-actions">
                {!canDecide ? <span className="agent-note">للعرض فقط — الاعتماد والتنفيذ يحتاجان صلاحية «اعتماد أو رفض اقتراحات المدير».</span> : null}
                {p.status === "pending" ? <>
                  <button type="button" className="ok" disabled={busyId === p.id || !canDecide || (!!p.payload?.taskDraft && !canCreateTasks)} onClick={() => (p.payload?.taskDraft ? createFromDraft(p.id, true) : p.kind === "platform_suggestion" && p.payload?.platformPlan ? applyFit(p.id) : p.kind === "caption_suggestion" && p.payload?.captionPlan ? applyCaptionPlan(p.id) : p.kind === "publish_fix" && p.payload?.fixPlan ? applyFixPlan(p.id) : decide(p.id, "approve"))}><CheckCircle size={16} weight="fill" /> {p.kind === "idea_suggestion" && p.payload?.idea ? "موافقة ورفع للاستراتيجية" : p.kind === "platform_suggestion" && p.payload?.platformPlan ? "تطبيق على المسودة" : p.kind === "publish_fix" && p.payload?.fixPlan ? "موافقة وتنفيذ" : "موافقة"}</button>
                  {p.target_ref?.startsWith("taskdraft:") ? <>
                    <button type="button" disabled={busyId === p.id || !canDecide} onClick={() => { const note = window.prompt("اكتب التعديل المطلوب على المسودة:") || ""; if (note.trim()) void decide(p.id, "changes", note); }}>طلب تعديل</button>
                  </> : null}
                  <button type="button" className="no" disabled={busyId === p.id || !canDecide} onClick={() => decide(p.id, "reject")}><XCircle size={16} weight="fill" /> رفض</button>
                </> : null}
                {p.status === "approved" && p.payload?.taskDraft ? <button type="button" className="ok" disabled={busyId === p.id || !canDecide || !canCreateTasks} onClick={() => createFromDraft(p.id, false)}>استكمال إنشاء التاسكات</button> : null}
                {createMsg[p.id] ? <div className="agent-note">{createMsg[p.id].text}{createMsg[p.id].problems?.length ? <ul>{createMsg[p.id].problems!.map((m, i) => <li key={i}>{m}</li>)}</ul> : null}</div> : null}
                {p.status === "approved" && !p.payload?.taskDraft ? <button type="button" className="ok" disabled={busyId === p.id || !canDecide} onClick={() => decide(p.id, "done")}>تم التنفيذ</button> : null}
                {p.status === "rejected" || p.status === "approved" ? <button type="button" disabled={busyId === p.id || !canDecide} onClick={() => decide(p.id, "reopen")}>إعادة للانتظار</button> : null}
              </div>
            </article>
          ))}
          <p className="agent-note">الموافقة على باقي الاقتراحات تعني اعتمادها فقط، وتنفّذها أنت يدويًا ثم تضغط "تم التنفيذ". استثناء: مسودة التكليفات وتطبيق المنصات ينفّذهما المدير بنفسه بعد موافقتك.</p>
        </section>
        </>
      ) : null}

      {tab === "chat" ? (
        <section className="agent-card agent-chat">
          <div className="agent-section-heading"><span className="agent-section-icon"><Robot size={25} weight="duotone" /></span><div><h3>المحادثة مع مدير التسويق</h3><p>تحليل ومتابعة واقتراحات مبنية على بيانات السيستم</p></div></div>
          <div className="agent-body">
            {!messages.length ? (
              <div className="agent-empty"><Robot size={38} weight="duotone" /><h3>كيف أقدر أساعدك اليوم؟</h3><p>اسأل عن حالة التسويق أو اطلب فحصًا. أي إجراء يستحق أضعه في صندوق الموافقات.</p>
                <div className="agent-chips">{SUGGESTIONS.map((s) => <button type="button" key={s} disabled={!canChat} onClick={() => send(s)}>{s}</button>)}</div></div>
            ) : messages.map((m, i) => <div key={i} className={`agent-msg ${m.role}`}><span className="agent-msg-name">{m.role === "user" ? "أنت" : "مدير التسويق الذكي"}</span>{m.content}</div>)}
            {busy ? <div className="agent-msg assistant agent-typing">يقرأ البيانات…</div> : null}
            <div ref={endRef} />
          </div>
          <form onSubmit={(e) => { e.preventDefault(); void send(text); }}>
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder={canChat ? "اكتب سؤالك…" : "المحادثة تحتاج صلاحية «محادثة مدير التسويق»"} maxLength={4000} disabled={!canChat} />
            <button type="submit" disabled={busy || !canChat || !text.trim()} aria-label="إرسال"><PaperPlaneRight size={18} weight="fill" /></button>
          </form>
        </section>
      ) : null}

      {tab === "plan" ? <TaskPlanPreview /> : null}

      {tab === "knowledge" ? (
        <section className="agent-card agent-knowledge">
          <div className="agent-section-heading"><span className="agent-section-icon"><BookOpen size={23} /></span><div><h3>مكتبة المعرفة</h3><p>تعليمات العمل ودليل الخبرة</p></div></div>
          <p className="agent-note">هذه تعليمات العمل اللي بيقرأها المدير قبل توليد الأفكار والكابشن والمراجعة. عدّل النص هنا والتغيير يسري فورًا بدون نشر. نصوص فقط، ولا تحتوي تواريخ أو جدولة.</p>
          <div className="agent-experience">
            <b>دليل الخبرة</b>
            <p>{plan ? `${plan.items} فكرة في السيستم (${plan.itemsWithReviewNotes} منها عليها ملاحظات مراجعة). التحليل على ${plan.batches} دفعة، وتكلفته التقريبية ${plan.estimateUsd} دولار.` : "جاري تحميل البيانات…"}</p>
            <div className="agent-proposal-actions">
              <button type="button" className="ok" disabled={!canTrain || !plan || expBusy || !plan.items} onClick={() => void runExperience()}>{plan?.draft ? "إعادة التحليل" : "ابدأ التحليل"}</button>
              {plan?.draft ? <button type="button" disabled={expBusy || !canTrain} onClick={() => void approveGuide()}>اعتماد المسودة</button> : null}
              {plan?.activeUpdatedAt ? <small>الدليل المعتمد فعّال</small> : null}
              {expMsg ? <small>{expMsg}</small> : null}
            </div>
          </div>
          <div className="agent-filters">{sections.map((s) => <button type="button" key={s.key} className={kKey === s.key ? "on" : ""} onClick={() => void openSection(s.key)}>{s.title}</button>)}</div>
          {kKey ? <>
            <textarea className="agent-textarea" value={kBody} onChange={(e) => setKBody(e.target.value)} rows={18} dir="rtl" />
            <div className="agent-proposal-actions">
              <button type="button" className="ok" disabled={!canTrain} onClick={() => void saveSection()}>حفظ</button>
              <button type="button" disabled={!canTrain} onClick={() => { if (window.confirm("الرجوع للنص الأصلي؟ سيُستبدل نصك الحالي.")) void saveSection(true); }}>رجوع للنص الأصلي</button>
              {kMsg ? <small>{kMsg}</small> : null}
            </div>
          </> : <p className="agent-note">اختر قسمًا.</p>}
        </section>
      ) : null}

      {tab === "log" ? (
        <section className="agent-card agent-audit">
          <div className="agent-section-heading"><span className="agent-section-icon"><ClockCounterClockwise size={23} /></span><div><h3>سجل النشاط</h3><p>متابعة العمليات المسجّلة</p></div></div>
          {!status?.audit?.length ? <div className="agent-empty"><p>لا يوجد نشاط مسجّل بعد.</p></div> : status.audit.map((a, i) => (
            <div key={i} className={`agent-log${a.ok ? "" : " bad"}`}><small>{new Date(a.created_at).toLocaleString("ar-SA")}</small><b>{a.kind}{a.tool ? ` · ${a.tool}` : ""}</b><span>{a.result_summary || ""}</span></div>
          ))}
        </section>
      ) : null}
    </div>
  );
}
