import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowClockwise, Brain, Broadcast, ChartLineUp, Gear, UserFocus, UsersThree } from "@phosphor-icons/react";
import { useAuth } from "../../auth/AuthContext";
import { hasPermission } from "../../systemAccess";
import { crmFetch, formatDate, queryString } from "../api";
import "./CrmSalesAgentPage.css";

type LeadCard = { id: string; customer: string; status: string; agent: string; branch: string; hours: number };
type LiveData = {
  generatedAt: string;
  totals: { open: number; unanswered: number; overdue: number; windowClosing: number; closuresToday: number; salesToday: number; quickClosures7d: number };
  unanswered: LeadCard[]; overdue: LeadCard[]; windowClosing: LeadCard[];
  quickClosures: Array<{ id: string; customer: string; agent: string; closedBy: string; branch: string; hours: number; humanMessages: number; note: string }>;
  bulkClosures: Array<{ day: string; actorId: string; actorName: string; count: number }>;
};
type RepsData = {
  showKpi: boolean;
  rows: Array<{ id: string; name: string; branch: string; open: number; unanswered: number; overdue: number; closures: number; quickClosures: number; silentClosures: number; sales: number; registered: number; conversion: number; kpi: null | { rate: number; rating: string; from: string; to: string } }>;
};
type ManagersData = {
  showKpi: boolean;
  rows: Array<{ branchCode: string; branch: string; managers: string[]; reps: number; open: number; unanswered: number; overdue: number; closures: number; quickClosures: number; silentClosures: number; sales: number; evaluated: string[]; notEvaluated: string[]; stuck: Array<{ name: string; unanswered: number; overdue: number }> }>;
};
type Breakdown = Array<{ name: string; customers: number; sold: number; notQualified: number; conversion: number }>;
type SalesData = {
  totals: { customers: number; sold: number; notQualified: number; conversion: number; earlierBuyers: number };
  branches: Breakdown; departments: Breakdown; sources: Breakdown; statuses: Array<{ name: string; count: number }>;
};
type Settings = { apiEnabled: boolean; alertsEnabled: boolean; updatedAt: string | null; updatedByName: string | null };

type Tab = "live" | "reps" | "managers" | "sales" | "settings";

function today() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh" }).format(new Date());
}

function duration(hours: number) {
  if (hours < 1) return "أقل من ساعة";
  if (hours < 24) return `${hours} ساعة`;
  return `${Math.floor(hours / 24)} يوم`;
}

function Card({ label, value, tone }: { label: string; value: ReactNode; tone?: "danger" | "warning" }) {
  return <div className="sales-agent-card" data-tone={tone}><span>{label}</span><strong>{value}</strong></div>;
}

function Section({ title, hint, empty, headers, rows }: { title: string; hint?: string; empty: string; headers: string[]; rows: ReactNode[][] }) {
  return (
    <section className="sales-agent-section">
      <header><h2>{title}</h2>{hint ? <small>{hint}</small> : null}</header>
      {rows.length ? (
        <div className="sales-agent-table">
          <table>
            <thead><tr>{headers.map((header) => <th key={header}>{header}</th>)}</tr></thead>
            <tbody>{rows.map((cells, index) => <tr key={index}>{cells.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}</tr>)}</tbody>
          </table>
        </div>
      ) : <div className="sales-agent-empty">{empty}</div>}
    </section>
  );
}

function LiveTab({ data }: { data: LiveData }) {
  const t = data.totals;
  const leadRows = (rows: LeadCard[]) => rows.map((row) => [row.customer, row.agent, row.branch, row.status, duration(row.hours)]);
  return (
    <>
      <div className="sales-agent-cards">
        <Card label="عملاء مستنيين رد" value={t.unanswered} tone={t.unanswered ? "danger" : undefined} />
        <Card label="متابعات فات ميعادها" value={t.overdue} tone={t.overdue ? "warning" : undefined} />
        <Card label="نافذة الرد قربت تقفل" value={t.windowClosing} tone={t.windowClosing ? "warning" : undefined} />
        <Card label="عملاء مفتوحين" value={t.open} />
        <Card label="اتقفلوا النهارده" value={t.closuresToday} />
        <Card label="مبيعات النهارده" value={t.salesToday} />
        <Card label="إقفال سريع آخر 7 أيام" value={t.quickClosures7d} tone={t.quickClosures7d ? "danger" : undefined} />
      </div>
      {data.bulkClosures.length ? (
        <Section title="إقفال بالجملة" hint="15 عميل أو أكثر اتحولوا «غير مؤهل» من نفس المستخدم في نفس اليوم، آخر 7 أيام" empty=""
          headers={["اليوم", "مين قفل", "عدد العملاء"]} rows={data.bulkClosures.map((row) => [row.day, row.actorName, row.count])} />
      ) : null}
      <Section title="عملاء بعتوا ومحدش رد عليهم" hint="آخر رسالة من العميل ومفيش بعدها رد من موظف. المكالمات مش ظاهرة هنا." empty="مفيش عملاء مستنيين رد"
        headers={["العميل", "المندوب", "الفرع", "الحالة", "مستني من"]} rows={leadRows(data.unanswered)} />
      <Section title="نافذة الرد قربت تقفل" hint="عدى 18 ساعة أو أكثر على رسالة العميل بدون رد" empty="مفيش نوافذ قربت تقفل"
        headers={["العميل", "المندوب", "الفرع", "الحالة", "مستني من"]} rows={leadRows(data.windowClosing)} />
      <Section title="متابعات فات ميعادها" empty="مفيش متابعات فايتة"
        headers={["العميل", "المندوب", "الفرع", "الحالة", "متأخرة"]} rows={leadRows(data.overdue)} />
      <Section title="إقفال سريع" hint="اتحولوا «غير مؤهل» خلال 48 ساعة من التسجيل، آخر 7 أيام" empty="مفيش إقفال سريع"
        headers={["العميل", "المندوب", "مين قفل", "الفرع", "اتقفل بعد", "رسائل الموظفين قبلها", "ملاحظة الإقفال"]}
        rows={data.quickClosures.map((row) => [row.customer, row.agent, row.closedBy, row.branch, duration(row.hours), row.humanMessages, row.note || "—"])} />
    </>
  );
}

function RepsTab({ data }: { data: RepsData }) {
  return (
    <>
      <Section title="المناديب" empty="مفيش مناديب في نطاقك"
        headers={["المندوب", "الفرع", "المبيعات", "عملاء الفترة", "التحويل", "مفتوحين الآن", "مستنيين رد", "متابعات فايتة", "اتقفلوا في الفترة", "إقفال سريع", "إقفال بدون رسالة", ...(data.showKpi ? ["آخر KPI"] : [])]}
        rows={data.rows.map((row) => [row.name, row.branch, row.sales, row.registered, `${row.conversion}%`, row.open, row.unanswered, row.overdue, row.closures, row.quickClosures, row.silentClosures,
          ...(data.showKpi ? [row.kpi ? `${row.kpi.rate}% ${row.kpi.rating}` : "بدون تقييم"] : [])])} />
      <p className="sales-agent-note">
        المبيعات وعملاء الفترة بنفس حساب صفحة التقارير. التحويل = المبيعات ÷ عملاء الفترة.
        «إقفال بدون رسالة» = العميل اتحول غير مؤهل ومفيش ولا رسالة خارجة من موظف قبلها في الشات (ممكن يكون اتكلم تليفون).
        «مفتوحين الآن» و«مستنيين رد» و«متابعات فايتة» حالة اللحظة دي، مش مربوطين بالفترة.
      </p>
    </>
  );
}

function ManagersTab({ data }: { data: ManagersData }) {
  if (!data.rows.length) return <div className="sales-agent-section"><div className="sales-agent-empty">مفيش فروع في نطاقك</div></div>;
  return (
    <div className="sales-agent-managers">
      {data.rows.map((row) => (
        <article className="sales-agent-manager" key={row.branchCode}>
          <h3>{row.branch}<small>{row.managers.length ? `مدير الفرع: ${row.managers.join("، ")}` : "مفيش مستخدم بدور مدير فرع على الفرع ده"}</small></h3>
          <dl>
            <div><dt>مبيعات المناديب</dt><dd>{row.sales}</dd></div>
            <div><dt>مناديب</dt><dd>{row.reps}</dd></div>
            <div><dt>مفتوحين الآن</dt><dd>{row.open}</dd></div>
            <div><dt>مستنيين رد</dt><dd>{row.unanswered}</dd></div>
            <div><dt>متابعات فايتة</dt><dd>{row.overdue}</dd></div>
            <div><dt>اتقفلوا في الفترة</dt><dd>{row.closures}</dd></div>
            <div><dt>إقفال سريع</dt><dd>{row.quickClosures}</dd></div>
            <div><dt>إقفال بدون رسالة</dt><dd>{row.silentClosures}</dd></div>
          </dl>
          {data.showKpi ? (
            <p>
              <b>قيّم في الفترة:</b> {row.evaluated.length ? row.evaluated.join("، ") : "ولا مندوب"}<br />
              <b>ما قيّمش:</b> {row.notEvaluated.length ? row.notEvaluated.join("، ") : "مفيش"}
            </p>
          ) : null}
          {row.stuck.length ? (
            <div>
              <p><b>الواقف في الفرع:</b></p>
              <ul>{row.stuck.map((item) => <li key={item.name}>{item.name}: {item.unanswered} مستني رد، {item.overdue} متابعة فايتة</li>)}</ul>
            </div>
          ) : <p>مفيش حاجة واقفة في الفرع دلوقتي.</p>}
        </article>
      ))}
    </div>
  );
}

function SalesTab({ data }: { data: SalesData }) {
  const table = (title: string, first: string, rows: Breakdown) => (
    <Section title={title} empty="مفيش بيانات في الفترة" headers={[first, "العملاء", "المبيعات", "غير مؤهل", "التحويل"]}
      rows={rows.map((row) => [row.name, row.customers, row.sold, row.notQualified, `${row.conversion}%`])} />
  );
  const t = data.totals;
  return (
    <>
      <div className="sales-agent-cards">
        <Card label="عملاء الفترة" value={t.customers} />
        <Card label="المبيعات" value={t.sold} />
        <Card label="التحويل" value={`${t.conversion}%`} />
        <Card label="غير مؤهل" value={t.notQualified} tone={t.notQualified ? "warning" : undefined} />
        <Card label="مشترين من فترات سابقة" value={t.earlierBuyers} />
      </div>
      <div className="sales-agent-grid2">
        {table("حسب الفرع", "الفرع", data.branches)}
        {table("حسب القسم", "القسم", data.departments)}
        {table("حسب المصدر", "المصدر", data.sources)}
        <Section title="عملاء الفترة وصلوا لفين" empty="مفيش بيانات في الفترة" headers={["الحالة", "العدد", "النسبة"]}
          rows={data.statuses.map((row) => [row.name, row.count, `${t.customers ? Math.round((row.count / t.customers) * 100) : 0}%`])} />
      </div>
      <p className="sales-agent-note">نفس بيانات صفحة تقارير CRM لنفس الفترة. عملاء الفترة = المسجلين فيها + اللي اشتروا فيها وهما مسجلين قبلها.</p>
    </>
  );
}

function SettingsTab({ settings, saving, onToggle }: { settings: Settings; saving: boolean; onToggle: (patch: Partial<Settings>) => void }) {
  const row = (key: "apiEnabled" | "alertsEnabled", title: string, text: string) => (
    <div className="sales-agent-switch">
      <div><b>{title}</b><span>{text}</span></div>
      <button type="button" role="switch" aria-checked={settings[key]} aria-label={title} disabled={saving} onClick={() => onToggle({ [key]: !settings[key] })}><i /></button>
    </div>
  );
  return (
    <div className="sales-agent-settings">
      {row("apiEnabled", settings.apiEnabled ? "تشغيل الـAPI: شغال" : "تشغيل الـAPI: مقفول",
        "يتحكم في تحليل الشاتات والمقترحات والمحادثة (المرحلة الجاية). وهو مقفول مفيش أي طلب يروح لـClaude ومفيش أي تكلفة. اللوحة والمناديب والمديرين وتحليل المبيعات بيشتغلوا من غيره.")}
      {row("alertsEnabled", settings.alertsEnabled ? "التنبيهات: شغالة" : "التنبيهات: مقفولة",
        "ملخص يومي بعد 9 الصبح، وتنبيه لو مستخدم قفل 15 عميل أو أكثر في يوم. بيتحسبوا بالكود بدون API، وبيوصلوا لمدير النظام فقط.")}
      {settings.updatedAt ? <p className="sales-agent-note">آخر تغيير: {formatDate(settings.updatedAt)}{settings.updatedByName ? ` — ${settings.updatedByName}` : ""}</p> : null}
      <p className="sales-agent-note">الوكيل للقراءة فقط: مش بيرد على عميل، ومش بيغير حالة، ومش بينقل عميل، ومش بيعدل تقييم.</p>
    </div>
  );
}

export function CrmSalesAgentPage() {
  const { user } = useAuth();
  const admin = Boolean(user?.permissions?.includes("platform.superadmin") || user?.roleCodes?.some((code) => ["admin", "system_admin"].includes(code)));
  const tabs = ([
    { key: "live", label: "اللوحة الحية", icon: Broadcast, show: true },
    { key: "reps", label: "المناديب", icon: UserFocus, show: hasPermission(user, "crm.sales_agent.reps") },
    { key: "managers", label: "المديرين", icon: UsersThree, show: hasPermission(user, "crm.sales_agent.managers") },
    { key: "sales", label: "تحليل المبيعات", icon: ChartLineUp, show: hasPermission(user, "crm.sales_agent.sales") },
    { key: "settings", label: "الإعدادات", icon: Gear, show: admin },
  ] as const).filter((item) => item.show);

  const [tab, setTab] = useState<Tab>("live");
  const [from, setFrom] = useState(() => `${today().slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [data, setData] = useState<{ tab: Tab; value: any } | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const requestRef = useRef(0);
  const hasPeriod = tab === "reps" || tab === "managers" || tab === "sales";

  const load = useCallback(async (silent = false) => {
    const id = ++requestRef.current;
    if (!silent) setLoading(true);
    try {
      const value = await crmFetch<any>(`/api/crm/sales-agent${queryString(hasPeriod ? { tab, from, to } : { tab })}`);
      if (id !== requestRef.current) return;
      setData({ tab, value });
      setError("");
    } catch (reason) {
      if (id !== requestRef.current) return;
      setError(reason instanceof Error ? reason.message : "تعذر تحميل البيانات");
    } finally {
      if (id === requestRef.current) setLoading(false);
    }
  }, [tab, from, to, hasPeriod]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (tab !== "live") return;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(true); }, 120_000);
    return () => window.clearInterval(timer);
  }, [tab, load]);

  async function toggle(patch: Partial<Settings>) {
    setSaving(true); setError("");
    requestRef.current += 1;
    try {
      const result = await crmFetch<{ settings: Settings }>("/api/crm/sales-agent", { method: "PUT", body: JSON.stringify(patch) });
      setData({ tab: "settings", value: result });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر حفظ الإعداد");
    } finally {
      setSaving(false);
    }
  }

  const current = data?.tab === tab ? data.value : null;
  return (
    <div className="crm-page sales-agent">
      <div className="sales-agent-head">
        <div>
          <h1><Brain size={24} weight="duotone" /> مدير المبيعات الذكي</h1>
          <p>يتابع المناديب والمديرين والمبيعات. قراءة فقط، ولا يأخذ أي قرار.</p>
        </div>
        <button type="button" onClick={() => void load()} disabled={loading}><ArrowClockwise size={17} /> تحديث</button>
      </div>
      <div className="sales-agent-tabs" role="tablist">
        {tabs.map(({ key, label, icon: Icon }) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? "active" : ""} onClick={() => setTab(key)}>
            <Icon size={17} weight="duotone" /> {label}
          </button>
        ))}
      </div>
      {hasPeriod ? (
        <div className="sales-agent-period">
          <label>من<input type="date" value={from} max={to} onChange={(event) => event.target.value && setFrom(event.target.value)} /></label>
          <label>إلى<input type="date" value={to} min={from} onChange={(event) => event.target.value && setTo(event.target.value)} /></label>
        </div>
      ) : null}
      {error ? <div className="sales-agent-error" role="alert">{error}</div> : null}
      {!current ? (loading ? <div className="crm-loading-panel">جاري التحميل...</div> : null)
        : tab === "live" ? <LiveTab data={current as LiveData} />
        : tab === "reps" ? <RepsTab data={current as RepsData} />
        : tab === "managers" ? <ManagersTab data={current as ManagersData} />
        : tab === "sales" ? <SalesTab data={current as SalesData} />
        : <SettingsTab settings={current.settings as Settings} saving={saving} onToggle={(patch) => void toggle(patch)} />}
    </div>
  );
}
