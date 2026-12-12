import { useCallback, useEffect, useState } from "react";
import { ArrowClockwise, PaperPlaneRight } from "@phosphor-icons/react";
import { marketingFetch } from "../api";

type Row = { plan_no: string; task_no: string; idea: string; date: string; platform: string; post_type: string; state: string; time: string | null; time_source: "scheduled" | "expected" | null; issues: string[]; ok: boolean; published: boolean; post_url: string | null; link: "recorded" | "missing" | "pending" | "none"; link_source: "auto" | "manual" | null; manual?: boolean; timing: "on_time" | "late" | "upcoming" };
type Brief = { ok: boolean; error?: string; date: string; checked: number; published: number; waiting: number; problems: number; late: number; missingLinks: number; rows: Row[] };

type Missing = { ok: boolean; error?: string; count: number; rows: Row[] };
const STATE: Record<string, string> = { published: "منشور", scheduled: "مجدول", waiting: "بانتظار الموعد", failed: "فشل", verification_required: "يحتاج تحقق" };

/** "بيان نشر اليوم": read-only list of the day's posts with their real publish time and what could stop them. No Claude call. */
export function PublishBrief() {
  const [date, setDate] = useState("");
  const [data, setData] = useState<Brief | null>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);
  const [miss, setMiss] = useState<Missing | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      void marketingFetch<Missing>("/api/agent?missing_links=1").then((m) => { if (m.ok) setMiss(m); }).catch(() => undefined);
      const r = await marketingFetch<Brief>(`/api/agent?brief=1${date ? `&date=${date}` : ""}`);
      if (r.ok) { setData(r); setErr(""); } else setErr(r.error || "تعذر قراءة بيان النشر");
    } catch (e) { setErr(e instanceof Error ? e.message : "تعذر قراءة بيان النشر"); }
    finally { setLoading(false); }
  }, [date]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 60000);
    return () => window.clearInterval(timer);
  }, [load]);

  return (
    <section className="agent-card ld-root">
      <div className="ld-head">
        <div className="ld-heading"><span className="agent-section-icon"><PaperPlaneRight size={24} /></span><div><h3>بيان نشر اليوم</h3><p>كل بوستات اليوم بموعدها الفعلي وحالتها وأي شيء يمنع نشرها</p></div></div>
        <input type="date" value={date || data?.date || ""} onChange={(e) => setDate(e.target.value)} aria-label="يوم البيان" />
        <button type="button" className="agent-refresh" onClick={() => void load()} disabled={loading} aria-label="تحديث البيان"><ArrowClockwise size={14} /></button>
      </div>
      {miss && miss.count ? (
        <div className="ld-attention"><h4>روابط ناقصة (آخر 7 أيام): {miss.count}</h4>
          <ul className="ld-brief">{miss.rows.slice(0, 25).map((r, i) => <li key={`${r.plan_no}${r.task_no}${r.platform}${r.post_type}${i}`}>{r.date} · {r.platform} · {r.post_type} · {r.idea}</li>)}</ul>
          {miss.count > 25 ? <p className="agent-note">+ {miss.count - 25} أخرى</p> : null}</div>
      ) : null}
      {err ? <p className="agent-warn">{err}</p> : null}
      {!data && !err ? <p className="agent-note">جارٍ القراءة…</p> : null}
      {data ? (
        <>
          <div className="ld-kpis">
            <div><b>{data.checked}</b><span>إجمالي منشورات اليوم</span></div>
            <div><b>{data.published}</b><span>منشور</span></div>
            <div><b>{data.waiting}</b><span>جاهز وينتظر موعده</span></div>
            <div className={data.late ? "hot" : ""}><b>{data.late}</b><span>تأخر في النشر</span></div>
            <div className={data.missingLinks ? "hot" : ""}><b>{data.missingLinks}</b><span>رابط غير مسجّل</span></div>
          </div>
          {data.rows.length ? (
            <div className="agent-table-scroll"><table className="ld-table">
              <thead><tr><th>الموعد</th><th>المنصة والنوع</th><th>الفكرة</th><th>الحالة</th><th>الرابط</th><th>ملاحظات</th></tr></thead>
              <tbody>{data.rows.map((r, i) => (
                <tr key={`${r.plan_no}${r.task_no}${r.platform}${r.post_type}${i}`} className={r.manual ? "ld-manual" : ""}>
                  <td>{r.time || "—"}{r.time_source === "expected" && <small style={{ display: "block" }}>متوقع</small>}</td>
                  <td>{r.platform} · {r.post_type}{r.manual ? <span className="ld-manual-badge">نشر يدوي</span> : null}</td>
                  <td>{r.idea}<br /><small>{r.plan_no} · {r.task_no}</small></td>
                  <td className={r.ok ? "ok" : "bad"}>{STATE[r.state] || r.state}</td>
                  <td className={r.link === "missing" ? "bad" : r.link === "recorded" ? "ok" : ""}>{r.link === "recorded" ? <a href={r.post_url || "#"} target="_blank" rel="noreferrer">{r.link_source === "auto" ? "تلقائي ✓" : "يدوي ✓"}</a> : r.link === "missing" ? "ناقص" : r.link === "none" ? "ستوري بلا رابط" : "بعد النشر"}</td>
                  <td className={r.issues.length ? "bad" : ""}>{r.manual ? <b className="ld-manual-note">نشر يدوي{r.issues.length || r.timing === "on_time" ? " · " : ""}</b> : null}{r.issues.length ? r.issues.join(" · ") : r.timing === "on_time" ? "نُشر في الموعد" : r.manual ? "تنشره بنفسك" : "جاهز"}</td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : <p className="ld-empty">لا توجد منشورات في هذا اليوم.</p>}
        </>
      ) : null}
    </section>
  );
}
