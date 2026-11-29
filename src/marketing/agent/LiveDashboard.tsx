import { useCallback, useEffect, useState } from "react";
import { ArrowClockwise, Pulse, ClipboardText, WarningCircle, PencilSimple, CalendarBlank, PaperPlaneRight, CalendarCheck, UsersThree, Stack, ChatCircleDots } from "@phosphor-icons/react";
import { marketingFetch } from "../api";
import "./live-dashboard.css";

type Item = { taskNo: string; taskName: string; itemId: string; idea: string; kind: string; status: string; assignee: string; dueOn: string | null; waitingDays: number | null; lateDays: number | null; note: string };
type PubRow = { platform: string; postType: string; status: string; count: number };
type Totals = { total: number; waiting: number; published: number; failed: number };
type Live = {
  ok: boolean; error?: string; generatedAt: string; today: string; attention: string[]; activeTasks: number; statusCounts: Record<string, number>;
  waitingReview: { count: number; oldestWaitingDays: number; items: Item[] };
  overdue: { count: number; items: Item[] }; atExecutorRevisions: Item[]; dueSoon: Item[];
  assignees: { name: string; inProgress: number; submitted: number; revision: number }[];
  publishing: { totals: { today: Totals; tomorrow: Totals }; today: PubRow[]; tomorrow: PubRow[]; failedLast7Days: { date: string; platform: string; postType: string; caption: string }[] };
  agendaMissingCaption: { planNo: string; plan: string; date: string; idea: string }[];
  ideaStock: { ok: boolean; error?: string; rows?: { label: string; unused: number; video: number; image: number; videoGap: number; imageGap: number; enough: boolean }[] };
  pendingProposals: number;
};

const KIND = (k: string) => (k === "video" ? "فيديو" : "صورة");
const STATUS: Record<string, string> = { in_progress: "قيد التنفيذ", submitted: "بانتظار المراجعة", revision: "تعديل", editing: "تحرير" };

function ItemList({ items, mode }: { items: Item[]; mode: "wait" | "late" | "soon" }) {
  if (!items.length) return <p className="ld-empty">لا يوجد.</p>;
  return (
    <ul className="ld-list">
      {items.slice(0, 12).map((i) => (
        <li key={i.itemId}>
          <b>{i.idea || "—"}</b>
          <span>{i.taskNo} · {i.assignee} · {KIND(i.kind)}{mode === "late" ? ` · ${STATUS[i.status] || i.status}` : ""}</span>
          <em className={mode === "wait" || (mode === "late" && (i.lateDays ?? 0) > 0) ? "bad" : "soon"}>
            {mode === "wait" ? (i.waitingDays ? `ينتظر ${i.waitingDays} يوم` : "اليوم") : (mode === "late" && (i.lateDays ?? 0) > 0) ? `متأخر ${i.lateDays} يوم` : `التسليم ${i.dueOn}`}
          </em>
        </li>
      ))}
      {items.length > 12 ? <li className="ld-more">+ {items.length - 12} أخرى</li> : null}
    </ul>
  );
}

export function LiveDashboard() {
  const [data, setData] = useState<Live | null>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await marketingFetch<Live>("/api/agent?live=1");
      if (r.ok) { setData(r); setErr(""); } else setErr(r.error || "تعذر قراءة اللوحة");
    } catch (e) { setErr(e instanceof Error ? e.message : "تعذر قراءة اللوحة"); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 60000);
    return () => window.clearInterval(timer);
  }, [load]);

  const pt = data?.publishing.totals;
  return (
    <section className="agent-card ld-root">
      <div className="ld-head">
        <div className="ld-heading"><span className="agent-section-icon"><Pulse size={24} /></span><div><h3>اللوحة الحية</h3><p>إيه اللي محتاج انتباهك دلوقتي</p></div></div>
        <small>{data ? `تحديث ${new Date(data.generatedAt).toLocaleTimeString("ar-SA", { hour: "2-digit", minute: "2-digit" })} · تلقائي كل دقيقة` : ""}</small>
        <button type="button" className="agent-refresh" onClick={() => void load()} disabled={loading} aria-label="تحديث اللوحة"><ArrowClockwise size={14} /></button>
      </div>
      {err ? <p className="agent-warn">{err}</p> : null}
      {!data && !err ? <p className="agent-note">جارٍ القراءة…</p> : null}
      {data ? (
        <>
          <div className="ld-attention"><h4><WarningCircle size={21} /> أولويات المتابعة</h4><ul className="ld-brief">{data.attention.map((l) => <li key={l}>{l}</li>)}</ul></div>
          <div className="ld-kpis">
            <div className={data.waitingReview.count ? "hot" : ""}><span className="ld-kpi-icon"><ClipboardText size={21} /></span><b>{data.waitingReview.count}</b><span>بانتظار المراجعة</span></div>
            <div className={data.overdue.count ? "hot" : ""}><span className="ld-kpi-icon"><WarningCircle size={21} /></span><b>{data.overdue.count}</b><span>متأخر</span></div>
            <div className="ld-revision"><span className="ld-kpi-icon"><PencilSimple size={21} /></span><b>{data.atExecutorRevisions.length}</b><span>عند المنفذين للتعديل</span></div>
            <div className="ld-due"><span className="ld-kpi-icon"><CalendarBlank size={21} /></span><b>{data.dueSoon.length}</b><span>يُسلَّم خلال 3 أيام</span></div>
            <div><span className="ld-kpi-icon"><PaperPlaneRight size={21} /></span><b>{pt?.today.total ?? 0}</b><span>نشر اليوم</span></div>
            <div><span className="ld-kpi-icon"><CalendarCheck size={21} /></span><b>{pt?.tomorrow.total ?? 0}</b><span>نشر بكرة</span></div>
          </div>
          <div className="ld-grid">
            <div className="ld-panel ld-review-panel"><h4><ClipboardText size={19} /> ملفات مرفوعة وبانتظار مراجعتك</h4><ItemList items={data.waitingReview.items} mode="wait" /></div>
            <div className="ld-panel ld-overdue-panel"><h4><WarningCircle size={19} /> متأخر عن موعد التسليم</h4><ItemList items={data.overdue.items} mode="late" /></div>
            <div className="ld-panel"><h4><PencilSimple size={19} /> عند المنفذين للتعديل</h4><ItemList items={data.atExecutorRevisions} mode="late" /></div>
            <div className="ld-panel"><h4><CalendarBlank size={19} /> مستحق خلال 3 أيام</h4><ItemList items={data.dueSoon} mode="soon" /></div>
            <div className="ld-panel">
              <h4><PaperPlaneRight size={19} /> النشر اليوم وبكرة</h4>
              {[["اليوم", data.publishing.today], ["بكرة", data.publishing.tomorrow]].map(([label, rows]) => (
                <p className="ld-pub" key={String(label)}><b>{String(label)}:</b> {(rows as PubRow[]).length ? (rows as PubRow[]).map((r) => `${r.platform} · ${r.postType} · ${r.status} (${r.count})`).join(" — ") : "لا يوجد"}</p>
              ))}
              {data.publishing.failedLast7Days.length ? <p className="ld-pub bad">فشل خلال 7 أيام: {data.publishing.failedLast7Days.map((f) => `${f.date} ${f.platform}`).join("، ")}</p> : null}
            </div>
            <div className="ld-panel">
              <h4><ChatCircleDots size={19} /> أجندة تُنشر خلال 7 أيام بدون كابشن</h4>
              {data.agendaMissingCaption.length ? (
                <ul className="ld-list">{data.agendaMissingCaption.slice(0, 10).map((a, i) => <li key={`${a.planNo}${a.date}${i}`}><b>{a.idea}</b><span>{a.planNo}</span><em className="soon">{a.date}</em></li>)}</ul>
              ) : <p className="ld-empty">كل القريب له كابشن.</p>}
            </div>
            <div className="ld-panel ld-wide">
              <h4><UsersThree size={19} /> حمل المنفذين</h4>
              {data.assignees.length ? (
                <div className="agent-table-scroll"><table className="ld-table"><thead><tr><th>المنفذ</th><th>تنفيذ</th><th>مراجعة</th><th>تعديل</th></tr></thead>
                  <tbody>{data.assignees.map((a) => <tr key={a.name}><td>{a.name}</td><td>{a.inProgress}</td><td className={a.submitted ? "bad" : ""}>{a.submitted}</td><td>{a.revision}</td></tr>)}</tbody></table></div>
              ) : <p className="ld-empty">لا يوجد.</p>}
            </div>
            <div className="ld-panel ld-wide">
              <h4><Stack size={19} /> رصيد الأفكار مقابل تاسك كامل (4 فيديو + 5 صور)</h4>
              {data.ideaStock.ok && data.ideaStock.rows ? (
                <div className="agent-table-scroll"><table className="ld-table"><thead><tr><th>التصنيف</th><th>فيديو</th><th>صور</th><th></th></tr></thead>
                  <tbody>{data.ideaStock.rows.map((r) => <tr key={r.label}><td>{r.label}</td><td>{r.video}</td><td>{r.image}</td><td className={r.enough ? "ok" : "bad"}>{r.enough ? "كافٍ" : `ناقص ${r.videoGap ? `${r.videoGap} فيديو ` : ""}${r.imageGap ? `${r.imageGap} صور` : ""}`}</td></tr>)}</tbody></table></div>
              ) : <p className="agent-note">{data.ideaStock.error || "تعذر القراءة"}</p>}
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
