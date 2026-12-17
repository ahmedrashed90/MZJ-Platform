import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { X } from "@phosphor-icons/react";
import { marketingFetch } from "../api";
import { useAuth } from "../../auth/AuthContext";
import { hasPermission } from "../../systemAccess";
import { IdeaRow, DEFAULT_FILTERS, IdeaFilters, SourceTab, applyFilters, executorOf, isApproved, isLinked, mediaType, reviewCounts, reviewStatusOf, sourceCounts, sourceTabIdeas, visibleIdeas, wasUsed } from "./ideasLogic";
import { IdeaBrief, IdeaFull } from "./IdeaBrief";
import "./ideas.css";

const ASSIGNMENTS_READY = true;
const SOURCE_TABS: [string, SourceTab][] = [["الكل", "all"], ["أفكار مستخدمة", "used"], ["Claude", "claude"], ["يدوي", "manual"]];
const CATEGORIES: [string, string][] = [["all", "كل التصنيفات"], ["تعريفي - بالبراند", "تعريفي - بالبراند"], ["تعريفي - بالويب سايت", "تعريفي - بالويب سايت"], ["تعريفي - مواصفات السيارات", "تعريفي - مواصفات السيارات"], ["بيعي", "بيعي (قسط وكاش)"], ["بيعي - قسط", "بيعي - قسط"], ["بيعي - كاش", "بيعي - كاش"]];
const shorten = (text: string, count = 150) => (text.length > count ? `${text.slice(0, count)}…` : text);
const dateLabel = (iso?: string) => (iso ? new Intl.DateTimeFormat("ar-EG-u-nu-latn", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Riyadh" }).format(new Date(`${iso}T12:00:00Z`)) : "لم يُحدد");

export function IdeasPage() {
  const { user } = useAuth();
  const canReview = hasPermission(user, "marketing.ideas.review");
  const [ideas, setIdeas] = useState<IdeaRow[]>([]);
  const [filters, setFilters] = useState<IdeaFilters>(DEFAULT_FILTERS);
  const [searchText, setSearchText] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [openCode, setOpenCode] = useState("");
  const [detail, setDetail] = useState<IdeaFull | null>(null);
  const [detailError, setDetailError] = useState("");
  const [deciding, setDeciding] = useState(false);
  const [decideMsg, setDecideMsg] = useState("");

  const load = useCallback(() => {
    setLoading(true);
    return marketingFetch<{ ideas: IdeaRow[] }>("/api/strategy-ideas")
      .then((r) => { setIdeas(r.ideas || []); setError(""); })
      .catch((e) => setError(e instanceof Error ? e.message : "تعذر قراءة الأفكار من الاستراتيجية"))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!openCode) { setDetail(null); setDetailError(""); return; }
    setDetail(null); setDetailError("");
    marketingFetch<{ idea: IdeaFull }>(`/api/strategy-ideas?code=${encodeURIComponent(openCode)}`)
      .then((r) => setDetail(r.idea))
      .catch((e) => setDetailError(e instanceof Error ? e.message : "تعذر فتح البريف"));
  }, [openCode]);

  useEffect(() => {
    if (!openCode) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpenCode(""); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openCode]);

  async function decide(decision: "معتمد" | "مرفوض") {
    if (!detail || deciding) return;
    if (decision === "مرفوض" && !window.confirm("رفض الفكرة ونقلها إلى أرشيف الأفكار في الاستراتيجية؟")) return;
    setDeciding(true); setDecideMsg("");
    try {
      await marketingFetch("/api/strategy-ideas", { method: "POST", body: JSON.stringify({ action: "review", code: detail.code, decision }) });
      await load();
      setOpenCode("");
    } catch (e) { setDecideMsg(e instanceof Error ? e.message : "تعذر تسجيل القرار"); }
    finally { setDeciding(false); }
  }
  const detailPending = detail ? (detail.reviewStatus !== "معتمد" && detail.reviewStatus !== "مرفوض") : false;

  const raw = useMemo(() => visibleIdeas(ideas), [ideas]);
  const counts = useMemo(() => sourceCounts(raw), [raw]);
  const base = useMemo(() => sourceTabIdeas(raw, filters.sourceTab), [raw, filters.sourceTab]);
  const rc = useMemo(() => reviewCounts(base), [base]);
  const shown = useMemo(() => applyFilters(raw, filters), [raw, filters]);
  const set = (patch: Partial<IdeaFilters>) => setFilters((cur) => ({ ...cur, ...patch }));

  return (
    <div className="marketing-page ideas-page" dir="rtl">
      {error ? <p className="ideas-warn">{error}</p> : null}

      <div className="ideas-source-tabs" aria-label="مصدر الأفكار">
        {SOURCE_TABS.map(([label, value]) => <button key={value} type="button" className={filters.sourceTab === value ? "is-active" : ""} onClick={() => set({ sourceTab: value })}>{label} <small>{counts[value]}</small></button>)}
      </div>
      <div className="ideas-review-strip" aria-label="فلاتر مراحل المراجعة">
        {([["كل الأفكار", "all", rc.all], ["بانتظار المراجعة", "بانتظار المراجعة", rc.pending], ["معتمد", "معتمد", rc.approved]] as [string, IdeaFilters["review"], number][]).map(([label, value, count]) => (
          <button key={value} type="button" className={filters.review === value ? "is-selected" : ""} onClick={() => set({ review: value })}>{label} <small>{count}</small></button>
        ))}
      </div>
      <div className="ideas-filters">
        <label>نوع المحتوى<select value={filters.kind} onChange={(e) => set({ kind: e.target.value as IdeaFilters["kind"] })}><option value="all">صورة وفيديو</option><option value="video">فيديو</option><option value="image">صورة</option></select></label>
        <label>تصنيف الفكرة<select value={filters.category} onChange={(e) => set({ category: e.target.value })}>{CATEGORIES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>حالة مراجعة الفكرة<select value={filters.review} onChange={(e) => set({ review: e.target.value as IdeaFilters["review"] })}><option value="all">كل حالات المراجعة</option><option value="بانتظار المراجعة">بانتظار المراجعة</option><option value="معتمد">معتمد</option></select></label>
        <label>البحث عن فكرة<input value={searchText} onChange={(e) => setSearchText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") set({ search: searchText }); }} placeholder="ابحث باسم الفكرة" /></label>
        <button type="button" className="ideas-btn" onClick={() => set({ search: searchText })}>بحث</button>
      </div>

      {loading && !ideas.length ? <p className="ideas-note">جارٍ قراءة الأفكار…</p> : null}
      <div className="ideas-grid">
        {shown.map((idea) => {
          const status = reviewStatusOf(idea);
          const linked = isLinked(idea);
          const media = mediaType(idea);
          return (
            <article key={idea.code} className={`ideas-card${idea.source === "claude" ? " claude" : ""}`} data-cat={idea.marketingCategory || ""} data-status={status} role="button" tabIndex={0} onClick={() => setOpenCode(idea.code)} onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) setOpenCode(idea.code); }}>
              <div className="ideas-card-head">
                {idea.source === "claude" ? <span className="ideas-badge">Claude</span> : null}
                {idea.marketingCategory ? <span className="ideas-cat">{idea.marketingCategory}</span> : null}
                <span className="ideas-pill">{media === "video" ? "فيديو" : "صورة"}</span>
                {media === "image" && Number(idea.imageCount) > 1 ? <span className="ideas-pill">{idea.imageCount} صور</span> : null}
              </div>
              <h3>{idea.title}</h3>
              <p>{shorten(idea.message || idea.audienceAndGoal || idea.hook || "")}</p>
              <div className="ideas-tags">
                <b className={`ideas-tag ${status === "معتمد" ? "ok" : status === "مرفوض" ? "bad" : "wait"}`}>{status}</b>
                <b className={`ideas-tag ${wasUsed(idea) ? "used" : "unused"}`}>{wasUsed(idea) ? "تم الاستخدام" : "لم يتم الاستخدام"}</b>
              </div>
              <dl className="ideas-meta">
                <div><dt>المنفذ</dt><dd>{executorOf(idea)}</dd></div>
                <div><dt>التسليم</dt><dd>{dateLabel(idea.dueDate)}</dd></div>
              </dl>
              <div className="ideas-foot" onClick={(e) => e.stopPropagation()}>
                <span>{linked ? `مرتبط بتاسك ${idea.marketingTaskNo || ""}` : status === "معتمد" ? "جاهز للتكليف بعد اختيار السيارات" : "بانتظار قرار المراجعة"}</span>
                <div>
                  <button type="button" className="ideas-btn small" onClick={() => setOpenCode(idea.code)}>{status === "معتمد" ? "عرض البريف" : "مراجعة الفكرة"}</button>
                  {ASSIGNMENTS_READY && isApproved(idea) ? <Link className="ideas-btn small primary" to={`/marketing/assignments?idea=${encodeURIComponent(idea.code)}`}>{linked ? "متابعة التكليف" : "إنشاء تكليف"}</Link> : null}
                </div>
              </div>
            </article>
          );
        })}
        {!loading && !shown.length ? <div className="ideas-note">لا توجد أفكار مطابقة للبحث والفلاتر الحالية.</div> : null}
      </div>

      {openCode ? (
        <div className="ideas-drawer" role="dialog" aria-modal="true">
          <div className="ideas-drawer-bar"><b>{openCode}</b><button type="button" onClick={() => setOpenCode("")} aria-label="إغلاق"><X size={18} /></button></div>
          {detailError ? <p className="ideas-warn">{detailError}</p> : detail ? (
            <>
              {detailPending && canReview ? (
                <div className="ideas-decision">
                  <b>قرار الفكرة</b>
                  <button type="button" className="ideas-btn primary" disabled={deciding} onClick={() => void decide("معتمد")}>اعتماد الفكرة</button>
                  <button type="button" className="ideas-btn" disabled={deciding} onClick={() => void decide("مرفوض")}>رفض ونقل للأرشيف</button>
                  {decideMsg ? <p className="ideas-warn">{decideMsg}</p> : null}
                </div>
              ) : <div className="ideas-decision"><b>قرار الفكرة:</b> {detail.reviewStatus}</div>}
              <IdeaBrief idea={detail} />
            </>
          ) : <p className="ideas-note">جارٍ فتح البريف…</p>}
        </div>
      ) : null}
    </div>
  );
}
