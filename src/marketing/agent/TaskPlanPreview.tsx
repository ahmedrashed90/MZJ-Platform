import { useState, type ReactNode } from "react";
import { FilePdf, ArrowClockwise, CalendarBlank, ChartBar, Camera, Flag, Gift, VideoCamera, Image as ImageIcon, WarningCircle } from "@phosphor-icons/react";
import { marketingFetch } from "../api";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext";
import { hasPermission } from "../../systemAccess";
import { downloadAssignmentPdf } from "./assignment-pdf";
import { PREFILL_KEY, type PrefillInput, type SizeSlot } from "./draftPrefill";

type Row = { position: number; code: string | null; title: string | null; kind: string; category: string | null; executor: string; executorDelivery: string; naji: string; najiDate: string | null; missing: boolean; season?: string };
type Excluded = { code: string; title: string; reason: string };
type Task = { block: string; name: string; complete: boolean; shortage: { video: number; image: number }; funding: string; ideasFound: number; rows: Row[]; excluded?: Excluded[] };
type Needs = { occasions: { key: string; label: string; start: string; end: string; blocks: string[] | null }[]; perBlock: { block: string; name: string; need: { video: number; image: number; total: number }; have: { video: number; image: number; occasion: number }; shortage: { video: number; image: number } }[] };
type Violation = { block: string; taskName: string; code: string | null; title: string | null; rule: string; message: string };
type PdfGroup = { number: number; category: string; ideas: unknown[] };
type Draft = { ok: boolean; violations: Violation[]; perTask: { block: string; funded: number; ideas: number; rows: { position: number; publishOn: string; fundOn: string | null; sizeSlot: string | null }[] }[]; report: { title: string; season: string; seasonFrom: string; seasonTo: string; campaignEnd: string; groups: PdfGroup[] } };
type Plan = { draft?: Draft; ok: boolean; needs: Needs; error?: string; month: string; allComplete: boolean; publishWindow: { start: string; end: string; days: number }; campaignEnd: string; najiStart: string | null; najiSource: "manual" | "auto" | "none"; najiLastDelivery: string | null; tasks: Task[]; note: string };

const SLOT_LABEL: Record<string, string> = { videoVertical: "رأسي 9:16", videoHorizontal: "أفقي 16:9", imageVertical: "رأسية 4:5 + 9:16", imageSquare: "مربعة 1:1 (لينكد إن وجوجل)" };
const dayFmt = new Intl.DateTimeFormat("ar-u-nu-latn-ca-gregory", { day: "numeric", month: "long", timeZone: "UTC" });
const dayLongFmt = new Intl.DateTimeFormat("ar-u-nu-latn-ca-gregory", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const fmt = (iso: string | null | undefined, withWeekday = false) => (iso && ISO.test(iso) ? (withWeekday ? dayLongFmt : dayFmt).format(new Date(`${iso}T00:00:00Z`)) : "—");
const NAJI_SOURCE: Record<Plan["najiSource"], string> = { auto: "محسوب من آخر تسليم له", manual: "أدخلته أنت", none: "غير محدد" };

function Stat({ icon, label, value, hint }: { icon: ReactNode; label: string; value: string; hint?: string }) {
  return <div className="tp-stat"><span className="tp-stat-icon">{icon}</span><div><small>{label}</small><strong>{value}</strong>{hint ? <em>{hint}</em> : null}</div></div>;
}

/** «تجهيز التكليفات»: read-only table of the 4 assignments for one agenda month. No Claude call, nothing is created. */
export function TaskPlanPreview() {
  const now = new Date();
  // The system starts from agenda month 3 of 2027 (months 12 / 1 / 2 were done by hand).
  const calendarNext = { year: now.getMonth() + 2 > 12 ? now.getFullYear() + 1 : now.getFullYear(), month: now.getMonth() + 2 > 12 ? 1 : now.getMonth() + 2 };
  const start = calendarNext.year * 12 + calendarNext.month < 2027 * 12 + 3 ? { year: 2027, month: 3 } : calendarNext;
  const [year, setYear] = useState(start.year);
  const [month, setMonth] = useState(start.month);
  const { user } = useAuth();
  const canSend = hasPermission(user, "marketing.agent.decide");
  const [sendMsg, setSendMsg] = useState("");
  const [sending, setSending] = useState(false);
  async function sendDraft() {
    setSending(true); setSendMsg("");
    try {
      const r = await marketingFetch<{ ok: boolean; created: boolean; reason: string | null; error?: string }>("/api/agent", { method: "POST", body: JSON.stringify({ action: "submit_taskdraft", year, month }) });
      setSendMsg(r.created ? "تم إرسال المسودة لمراجعتك: راجع صندوق الموافقات والإشعارات." : r.reason === "already-proposed" ? "فيه مسودة لنفس الشهر بانتظار قرارك أو معتمدة بالفعل." : r.reason === "ideas-incomplete" ? "الأفكار المعتمدة لا تكفي لهذا الشهر (36 فكرة)، فلم تُرسل المسودة." : r.error || "تعذر إرسال المسودة.");
    } catch (e) { setSendMsg(e instanceof Error ? e.message : "تعذر إرسال المسودة"); }
    finally { setSending(false); }
  }
  const [naji, setNaji] = useState("");
  const navigate = useNavigate();
  const [data, setData] = useState<Plan | null>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);

  async function load() {
    setLoading(true); setErr("");
    try {
      const r = await marketingFetch<Plan>(`/api/agent?task_plan=1&year=${year}&month=${month}${naji ? `&naji=${naji}` : ""}`);
      if (r.ok) setData(r); else { setData(null); setErr(r.error || "تعذر بناء الجدول"); }
    } catch (e) { setData(null); setErr(e instanceof Error ? e.message : "تعذر بناء الجدول"); }
    finally { setLoading(false); }
  }

  const [pdfErr, setPdfErr] = useState("");
  async function exportPdf(groups: PdfGroup[]) {
    if (!data?.draft || !groups.length) return;
    setPdfErr("");
    try { await downloadAssignmentPdf({ ...data.draft.report, groups }); }
    catch (e) { setPdfErr(e instanceof Error ? e.message : "تعذر تصدير PDF"); }
  }

  function openInAssignments(task: Task, dt: NonNullable<Draft["perTask"]>[number] | undefined, category: string) {
    if (!dt) return;
    const rows = task.rows.map((r, i) => ({ r, d: dt.rows[i] })).filter((x) => x.r.code && !x.r.missing && x.d);
    const input: PrefillInput = { year, month, block: task.block, category, rows: rows.map(({ r, d }) => ({ code: r.code as string, title: r.title || "", kind: r.kind, executor: r.executor, executorDelivery: r.executorDelivery, naji: r.naji, najiDate: r.najiDate, sizeSlot: d.sizeSlot as SizeSlot | null, publishOn: d.publishOn, fundOn: d.fundOn })) };
    try { sessionStorage.setItem(PREFILL_KEY, JSON.stringify(input)); } catch { setPdfErr("تعذر تجهيز البيانات للنقل"); return; }
    navigate("/marketing/assignments?prefill=1");
  }

  const total = data ? data.tasks.reduce((n, t) => n + t.ideasFound, 0) : 0;

  return (
    <section className="agent-card agent-taskplan" data-testid="task-plan">
      <div className="agent-section-heading">
        <span className="agent-section-icon"><ChartBar size={23} /></span>
        <div><h3>تجهيز التكليفات</h3><p>جدول اقتراح الأربع تكليفات للشهر. هذه المعاينة للمراجعة فقط ولا تستخدم Claude. الإنشاء يتم بعد موافقتك على المسودة من صندوق الموافقات.</p></div>
      </div>

      <div className="tp-controls">
        <label><span>السنة</span><input type="number" min={2026} max={2040} value={year} onChange={(e) => setYear(Number(e.target.value))} /></label>
        <label><span>شهر الأجندة</span><input type="number" min={1} max={12} value={month} onChange={(e) => setMonth(Number(e.target.value))} /></label>
        <label className="tp-wide"><span>أول يوم تصوير لناجي <small>(اختياري، وإلا يُحسب من آخر تسليم له)</small></span><input type="date" value={naji} onChange={(e) => setNaji(e.target.value)} /></label>
        <button type="button" className="tp-build" disabled={loading} onClick={() => void load()}><ArrowClockwise size={17} /> {loading ? "جارٍ البناء…" : "ابنِ الجدول"}</button>
        {canSend ? <button type="button" className="tp-build" disabled={sending} onClick={() => void sendDraft()}>{sending ? "جارٍ الإرسال…" : "أرسل المسودة لمراجعتي"}</button> : null}
      </div>
      {sendMsg ? <p className="tp-alert"><WarningCircle size={18} /> {sendMsg}</p> : null}
      {err ? <p className="tp-alert bad"><WarningCircle size={18} /> {err}</p> : null}

      {data ? (
        <>
          <div className="tp-stats">
            <Stat icon={<CalendarBlank size={20} />} label="نافذة النشر" value={`${fmt(data.publishWindow.start)} ← ${fmt(data.publishWindow.end)}`} hint={`${data.publishWindow.days} يوم · تاريخ كل فكرة تحدده أنت`} />
            <Stat icon={<Flag size={20} />} label="انتهاء الحملة" value={fmt(data.campaignEnd)} />
            <Stat icon={<Camera size={20} />} label="أول تصوير لناجي" value={data.najiStart ? fmt(data.najiStart, true) : "غير محدد"} hint={data.najiSource === "auto" && data.najiLastDelivery ? `${NAJI_SOURCE.auto} (${fmt(data.najiLastDelivery)})` : NAJI_SOURCE[data.najiSource]} />
            <Stat icon={<ChartBar size={20} />} label="الأفكار" value={`${total} من 36`} hint={data.allComplete ? "كل التكليفات مكتملة" : "ينقص أفكار"} />
          </div>
          {!data.allComplete ? <p className="tp-alert bad"><WarningCircle size={18} /> الأفكار المعتمدة غير المستخدمة لا تكفي لإكمال كل التكليفات. السطور الفارغة ناقصها أفكار جديدة.</p> : null}
          {data.najiSource === "none" ? <p className="tp-alert warn"><WarningCircle size={18} /> لا يوجد تسليم سابق لناجي في التاسكات، فأدخل أول يوم تصوير له يدويًا.</p> : null}

          <div className="tp-panel" data-testid="task-needs">
            <div className="tp-panel-head"><Gift size={20} /><h4>الأفكار المقترحة</h4></div>
            {data.needs.occasions.length ? (
              <ul className="tp-occasions">{data.needs.occasions.map((o) => (
                <li key={`${o.key}${o.start}`}><b>{o.label}</b><span>تُنشر من {fmt(o.start)} إلى {fmt(o.end)} <small>(قبل المناسبة أو في يومها فقط)</small></span><em>{o.blocks ? `تصنيف ${o.blocks.join(" / ")} فقط` : "كل التصنيفات"} · عدد أفكارها تحدده أنت</em></li>
              ))}</ul>
            ) : <p className="agent-note">لا مناسبة جديدة في هذه الفترة: كل الأفكار عامة.</p>}
            <div className="tp-table-wrap"><table className="tp-table tp-needs">
              <colgroup><col style={{ width: "30%" }} /><col style={{ width: "22%" }} /><col style={{ width: "18%" }} /><col style={{ width: "14%" }} /><col style={{ width: "16%" }} /></colgroup>
              <thead><tr><th>التصنيف</th><th>المقترح</th><th>المتوفر (فيديو / صور)</th><th>للمناسبة</th><th>الحالة</th></tr></thead>
              <tbody>{data.needs.perBlock.map((b) => {
                const short = b.shortage.video + b.shortage.image;
                return (
                  <tr key={b.block}>
                    <td><b>{b.name}</b></td>
                    <td>{b.need.total} <small>({b.need.video} فيديو + {b.need.image} صور)</small></td>
                    <td>{b.have.video} / {b.have.image}</td>
                    <td>{b.have.occasion || "—"}</td>
                    <td>{short ? <span className="tp-badge bad">ينقص {b.shortage.video ? `${b.shortage.video} فيديو` : ""}{b.shortage.video && b.shortage.image ? " و" : ""}{b.shortage.image ? `${b.shortage.image} صور` : ""}</span> : <span className="tp-badge ok">مكتمل</span>}</td>
                  </tr>
                );
              })}</tbody>
            </table></div>
          </div>

          {data.draft ? (
            <div className="tp-panel" data-testid="task-draft">
              <div className="tp-panel-head"><FilePdf size={20} /><h4>مسودة التكليفات</h4>
                <span className={`tp-badge ${data.draft.ok ? "ok" : "bad"}`}>{data.draft.ok ? "القواعد سليمة" : `${data.draft.violations.length} ملاحظة على القواعد`}</span>
                <button type="button" className="tp-build" disabled={!data.draft.report.groups.some((g) => g.ideas.length)} onClick={() => void exportPdf(data.draft!.report.groups.filter((g) => g.ideas.length))}><FilePdf size={17} /> تصدير PDF للأربع تكليفات</button>
              </div>
              <p className="agent-note">تاريخ النشر والتمويل لكل فكرة من قالب الأجندة الحقيقية. المدير لا يغيّر أي تاريخ: أي مخالفة لقاعدة تظهر هنا فقط لتقرر أنت.</p>
              {data.draft.violations.length ? <ul className="tp-occasions">{data.draft.violations.map((v, i) => (
                <li key={i}><b>{v.taskName}</b><span>{v.title ? `${v.title} · ` : ""}{v.message}</span></li>))}</ul> : null}
              {pdfErr ? <p className="tp-alert bad"><WarningCircle size={18} /> {pdfErr}</p> : null}
            </div>
          ) : null}

          {data.tasks.map((task) => {
            const dt = data.draft?.perTask.find((t) => t.block === task.block);
            const dg = data.draft?.report.groups.find((g) => g.number === (data.tasks.indexOf(task) + 1)) ;
            const shoots = task.block === "sales" || task.block === "specs";
            return (
              <div key={task.block} className="tp-panel tp-task">
                <div className="tp-panel-head">
                  <h4>{task.name}</h4>
                  <span className={`tp-badge ${task.complete ? "ok" : "bad"}`}>{task.ideasFound} / 9 فكرة</span>
                  <span className="tp-badge soft">تمويل {fmt(task.funding)}</span>
                  {dt ? <span className={`tp-badge ${dt.funded >= 6 ? "ok" : "bad"}`}>ممولة {dt.funded}</span> : null}
                  {data.draft && dg ? <button type="button" className="tp-build" onClick={() => void exportPdf([dg])}><FilePdf size={16} /> PDF</button> : null}
                  {data.draft && dg && task.complete ? <button type="button" className="tp-build" onClick={() => openInAssignments(task, dt, String((dg as { category?: string }).category || ""))}>افتح في إنشاء التكليفات</button> : null}
                  {!task.complete ? <span className="tp-badge bad">ينقص {[task.shortage.video ? `${task.shortage.video} فيديو` : "", task.shortage.image ? `${task.shortage.image} صور` : ""].filter(Boolean).join(" و")}</span> : null}
                </div>
                <div className="tp-table-wrap"><table className="tp-table tp-rows">
                  <colgroup><col style={{ width: "4%" }} /><col style={{ width: "27%" }} /><col style={{ width: "8%" }} /><col style={{ width: "12%" }} /><col style={{ width: "14%" }} /><col style={{ width: "13%" }} /><col style={{ width: "11%" }} /><col style={{ width: "11%" }} /></colgroup>
                  <thead><tr><th>#</th><th>الفكرة</th><th>النوع</th><th>المنفذ</th><th>تسليمه</th><th>تصوير ناجي</th><th>النشر</th><th>التمويل</th></tr></thead>
                  <tbody>{task.rows.map((r) => (
                    <tr key={r.position} className={r.missing ? "missing" : ""}>
                      <td className="tp-num">{r.position}</td>
                      <td>{r.missing ? <span className="tp-missing">فكرة ناقصة</span> : (<><span className="tp-title">{r.title}</span><span className="tp-meta"><code>{r.code}</code>{r.season ? <span className="tp-badge occ">{r.season}</span> : null}</span></>)}</td>
                      <td><span className={`tp-kind ${r.kind}`}>{r.kind === "video" ? <VideoCamera size={15} /> : <ImageIcon size={15} />}{r.kind === "video" ? "فيديو" : "صورة"}</span>{!r.missing && dt?.rows[r.position - 1]?.sizeSlot ? <small className="tp-dim"> {SLOT_LABEL[dt.rows[r.position - 1].sizeSlot as string]}</small> : null}</td>
                      <td>{r.executor}</td>
                      <td>{fmt(r.executorDelivery, true)}</td>
                      <td>{r.missing ? "" : r.najiDate ? fmt(r.najiDate, true) : <span className="tp-dim">{shoots ? "بدون تاريخ" : "بدون تصوير"}</span>}</td>
                      <td>{r.missing || !dt ? "" : fmt(dt.rows[r.position - 1]?.publishOn)}</td>
                      <td>{r.missing || !dt ? "" : dt.rows[r.position - 1]?.fundOn ? fmt(dt.rows[r.position - 1].fundOn) : <span className="tp-dim">أجندة فقط</span>}</td>
                    </tr>))}</tbody>
                </table></div>
                {task.excluded?.length ? (
                  <details className="tp-excluded"><summary>{task.excluded.length} فكرة مستبعدة (مناسبتها خارج فترة النشر أو مغطاة أو لتصنيف آخر)</summary>
                    <ul>{task.excluded.map((x) => <li key={x.code}><b>{x.title}</b> <code>{x.code}</code><span>{x.reason}</span></li>)}</ul>
                  </details>
                ) : null}
              </div>
            );
          })}
          <p className="agent-note">{data.note}</p>
        </>
      ) : null}
    </section>
  );
}
