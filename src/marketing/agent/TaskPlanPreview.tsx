import { useState } from "react";
import { ArrowClockwise } from "@phosphor-icons/react";
import { marketingFetch } from "../api";

type Row = { position: number; code: string | null; title: string | null; kind: string; category: string | null; executor: string; executorDelivery: string; naji: string; najiDate: string | null; missing: boolean; season?: string };
type Excluded = { code: string; title: string; reason: string };
type Task = { block: string; name: string; complete: boolean; shortage: { video: number; image: number }; funding: string; ideasFound: number; rows: Row[]; excluded?: Excluded[] };
type Needs = { occasions: { key: string; label: string; start: string; end: string; blocks: string[] | null }[]; perBlock: { block: string; name: string; need: { video: number; image: number; total: number }; have: { video: number; image: number; occasion: number }; shortage: { video: number; image: number } }[] };
type Plan = { ok: boolean; needs: Needs; error?: string; month: string; allComplete: boolean; publishWindow: { start: string; end: string; days: number }; campaignEnd: string; najiStart: string | null; najiSource: "manual" | "auto" | "none"; najiLastDelivery: string | null; tasks: Task[]; note: string };

const KIND = (k: string) => (k === "video" ? "فيديو" : "صورة");

/** «تجهيز التكليفات»: read-only table of the 4 assignments for one agenda month. No Claude call, nothing is created. */
export function TaskPlanPreview() {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 2 > 12 ? 1 : now.getMonth() + 2);
  const [naji, setNaji] = useState("");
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

  return (
    <section className="agent-card agent-taskplan" data-testid="task-plan">
      <div className="agent-section-heading"><div><h3>تجهيز التكليفات</h3><p>جدول اقتراح الأربع تكليفات للشهر. للمراجعة فقط: لا ينشئ تاسكًا ولا أجندة ولا حملة، ولا يستخدم Claude.</p></div></div>
      <div className="agent-proposal-actions">
        <label>السنة <input type="number" min={2026} max={2040} value={year} onChange={(e) => setYear(Number(e.target.value))} /></label>
        <label>شهر الأجندة <input type="number" min={1} max={12} value={month} onChange={(e) => setMonth(Number(e.target.value))} /></label>
        <label>أول يوم تصوير لناجي (اختياري، وإلا يُحسب من آخر تسليم له) <input type="date" value={naji} onChange={(e) => setNaji(e.target.value)} /></label>
        <button type="button" className="ok" disabled={loading} onClick={() => void load()}><ArrowClockwise size={16} /> {loading ? "جارٍ البناء…" : "ابنِ الجدول"}</button>
      </div>
      {err ? <p className="agent-note bad">{err}</p> : null}
      {data ? (
        <>
          <p className="agent-note">نافذة النشر {data.publishWindow.start} ← {data.publishWindow.end} ({data.publishWindow.days} يوم) · انتهاء الحملة {data.campaignEnd}. تاريخ نشر كل فكرة تحدده أنت.</p>
          <div className="agent-taskplan-block" data-testid="task-needs">
            <b>الأفكار المقترحة</b>
            {data.needs.occasions.length ? (
              <ul>{data.needs.occasions.map((o) => <li key={`${o.key}${o.start}`}>{o.label}: تُنشر من {o.start} إلى {o.end} (قبل المناسبة أو في يومها فقط) · {o.blocks ? `تصنيف ${o.blocks.join(" / ")} فقط` : "كل التصنيفات"}. عدد أفكارها تحدده أنت.</li>)}</ul>
            ) : <p className="agent-note">لا مناسبة جديدة مطلوبة في هذه الفترة: كل الأفكار عامة.</p>}
            <div className="agent-table-scroll"><table>
              <thead><tr><th>التصنيف</th><th>المقترح</th><th>المتوفر (فيديو / صور)</th><th>منها للمناسبة</th><th>ينقص</th></tr></thead>
              <tbody>{data.needs.perBlock.map((b) => (
                <tr key={b.block}><td>{b.name}</td><td>{b.need.total} ({b.need.video} فيديو + {b.need.image} صور)</td><td>{b.have.video} / {b.have.image}</td><td>{b.have.occasion}</td><td>{b.shortage.video + b.shortage.image ? `${b.shortage.video} فيديو و${b.shortage.image} صور` : "—"}</td></tr>))}</tbody>
            </table></div>
          </div>
          <p className="agent-note">{data.najiSource === "auto" ? `أول يوم تصوير لناجي ${data.najiStart}: اليوم التالي لآخر تسليم فعلي له في التاسكات (${data.najiLastDelivery}). ويمكنك تغييره من الحقل أعلاه.` : data.najiSource === "manual" ? `أول يوم تصوير لناجي ${data.najiStart} (أدخلته أنت).` : "لا يوجد تسليم سابق لناجي في التاسكات، فأدخل أول يوم تصوير له يدويًا."}</p>
          {!data.allComplete ? <p className="agent-note bad">الأفكار المعتمدة غير المستخدمة لا تكفي لإكمال كل التكليفات. السطور الفارغة ناقصها أفكار جديدة.</p> : null}
          {data.tasks.map((task) => (
            <div key={task.block} className="agent-taskplan-block">
              <b>{task.name}</b>
              <small> · تمويل {task.funding} · {task.ideasFound}/9 فكرة{task.complete ? "" : ` · ينقص ${task.shortage.video} فيديو و${task.shortage.image} صور`}</small>
              <div className="agent-table-scroll"><table>
                <thead><tr><th>#</th><th>الفكرة</th><th>النوع</th><th>المنفذ</th><th>تسليمه</th><th>ناجي (تصوير)</th></tr></thead>
                <tbody>{task.rows.map((r) => (
                  <tr key={r.position} className={r.missing ? "missing" : ""}>
                    <td>{r.position}</td><td>{r.missing ? "— ناقصة —" : `${r.title || ""} (${r.code})`}{r.season ? <small> · مناسبة: {r.season}</small> : null}</td><td>{KIND(r.kind)}</td>
                    <td>{r.executor}</td><td>{r.executorDelivery}</td><td>{r.missing ? "" : r.najiDate || (task.block === "brand" || task.block === "website" ? "بدون تصوير" : "بدون تاريخ")}</td>
                  </tr>))}</tbody>
              </table></div>
              {task.excluded?.length ? <details className="agent-note"><summary>{task.excluded.length} فكرة مستبعدة (مناسبتها خارج فترة النشر أو مغطاة أو لتصنيف آخر)</summary><ul>{task.excluded.map((x) => <li key={x.code}>{x.title} ({x.code}): {x.reason}</li>)}</ul></details> : null}
            </div>
          ))}
          <p className="agent-note">{data.note}</p>
        </>
      ) : null}
    </section>
  );
}
