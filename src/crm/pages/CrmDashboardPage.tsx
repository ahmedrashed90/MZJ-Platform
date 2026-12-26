import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ArrowClockwise, CaretDown, ChatCircleDots, CheckCircle, MagnifyingGlass, PhoneCall, UserPlus, UsersThree, X, Gauge, Money, Bank, Headset } from "@phosphor-icons/react";
import { useEscapeToClose } from "../../components/useEscapeToClose";
import { crmFetch, formatDate, queryString } from "../api";
import { CrmPageHeader, CrmTabRail } from "../components/CrmPageHeader";
import { LeadDrawer } from "../components/LeadDrawer";
import { leadHasUnreadMessage } from "../unreadState";
import { sourceLabel } from "../sourceCatalog";
import type { CrmLead, CrmMeta, CrmStatus } from "../types";

const departments = [
  { key: "cash", label: "مبيعات الكاش" },
  { key: "finance", label: "مبيعات التمويل" },
  { key: "service", label: "خدمة العملاء" },
];

const departmentStorageKey = "mzj.crm.dashboard.department";

const dashboardReportCards = [
  { key: "marketing", label: "جودة التسويق", field: "marketingQuality", suffix: "%" },
  { key: "total", label: "إجمالي العملاء", field: "total", suffix: "" },
  { key: "notContacted", label: "لم يتم الاتصال", field: "notContacted", suffix: "" },
  { key: "potential", label: "لم يتم الرد", field: "potential", suffix: "" },
  { key: "waste", label: "غير مؤهل", field: "notQualified", suffix: "" },
  { key: "qualified", label: "مؤهل", field: "qualified", suffix: "" },
  { key: "sold", label: "تم البيع", field: "sold", suffix: "" },
  { key: "sales", label: "جودة المبيعات", field: "salesQuality", suffix: "%" },
] as const;

type DashboardReportSummary = {
  filters?: { from: string; to: string; department: string; branch: string; agent: string; q: string };
  totals: Record<string, number>;
  quality?: { summary_cards?: string[]; qualified_statuses?: string[] };
};

function initialDepartment(requestedDepartment: string) {
  if (departments.some((item) => item.key === requestedDepartment)) return requestedDepartment;
  try {
    const stored = window.sessionStorage.getItem(departmentStorageKey) || "";
    if (departments.some((item) => item.key === stored)) return stored;
  } catch {}
  return "cash";
}

function leadStatus(lead: CrmLead) {
  return String(lead.status_label || lead.status_code || "عميل جديد").trim();
}

function readPatch(lead: CrmLead): CrmLead {
  return {
    ...lead,
    unread_count: 0,
    dashboard_unread: false,
    has_unread_message: false,
    has_unread_messages: false,
    message_unread: false,
    is_unread: false,
    dashboard_message_read_at: new Date().toISOString(),
  };
}

function isDashboardTerminalStatus(department: string, value: string, statuses: CrmStatus[]) {
  const status = String(value || "").trim();
  if (department === "cash" || department === "finance") {
    if (status !== "تم البيع") return false;
    return !statuses.some((item) => item.is_active !== false && item.show_on_dashboard !== false && String(item.value || item.label).trim() === status);
  }
  if (department === "service") return ["تم الانتهاء", "تم الإنتهاء"].includes(status);
  return false;
}

function isDangerStatusColumn(department: string, value: string) {
  const status = String(value || "").trim();
  return (department === "cash" || department === "finance") && ["غير مؤهل", "تم البيع"].includes(status);
}

function riyadhDateKey(value: unknown) {
  if (!value) return "";
  const parsed = new Date(String(value));
  if (Number.isNaN(parsed.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(parsed);
  const part = (type: "year" | "month" | "day") => parts.find((item) => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function currentRiyadhMonth() { return riyadhDateKey(new Date()).slice(0, 7); }
function monthDates(month: string) {
  if (!/^\d{4}-\d{2}$/.test(month)) return { from: "", to: "" };
  const [year, part] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, part, 0)).getUTCDate();
  const end = `${month}-${String(lastDay).padStart(2, "0")}`;
  const today = riyadhDateKey(new Date());
  return { from: `${month}-01`, to: month === today.slice(0, 7) ? today : end };
}

type FollowUpState = "none" | "today" | "overdue";

function leadFollowUpState(lead: CrmLead, department: string): FollowUpState {
  if (!["cash", "finance"].includes(department) || leadStatus(lead) !== "مؤجل") return "none";
  const followUpDate = riyadhDateKey(lead.follow_up_at);
  if (!followUpDate) return "none";
  const today = riyadhDateKey(new Date());
  if (followUpDate < today) return "overdue";
  if (followUpDate === today) return "today";
  return "none";
}

function leadHasDueFollowUp(lead: CrmLead, department: string) {
  return leadFollowUpState(lead, department) !== "none";
}

function followUpPriority(lead: CrmLead, department: string) {
  const state = leadFollowUpState(lead, department);
  return state === "overdue" ? 2 : state === "today" ? 1 : 0;
}

export function CrmDashboardPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedLeadId = searchParams.get("lead") || "";
  const requestedDepartment = searchParams.get("department") || "";
  const [meta, setMeta] = useState<CrmMeta | null>(null);
  const [department, setDepartment] = useState(() => initialDepartment(requestedDepartment));
  const [q, setQ] = useState("");
  const [dateMode, setDateMode] = useState<"month" | "range">("month");
  const [month, setMonth] = useState(currentRiyadhMonth);
  const [fromDate, setFromDate] = useState(() => monthDates(currentRiyadhMonth()).from);
  const [toDate, setToDate] = useState(() => monthDates(currentRiyadhMonth()).to);
  const activeDates = dateMode === "month" ? monthDates(month) : { from: fromDate, to: toDate };
  const datesValid = !activeDates.from || !activeDates.to || activeDates.from <= activeDates.to;
  const [branch, setBranch] = useState("");
  const [agent, setAgent] = useState("");
  const [statuses, setStatuses] = useState<CrmStatus[]>([]);
  const [leads, setLeads] = useState<CrmLead[]>([]);
  const [selected, setSelected] = useState<CrmLead | null>(null);
  const [expandedStatusIds, setExpandedStatusIds] = useState<Set<string>>(() => new Set());
  const [reportSummary, setReportSummary] = useState<DashboardReportSummary | null>(null);
  const [summaryView, setSummaryView] = useState<{ title: string; subtitle: string; leads: CrmLead[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const openedRequestedLead = useRef("");
  const dashboardRequestId = useRef(0);
  const summaryRequestId = useRef(0);

  useEffect(() => { void loadMeta(); }, []);
  useEffect(() => {
    if (!departments.some((item) => item.key === requestedDepartment) || requestedDepartment === department) return;
    setDepartment(requestedDepartment);
    setBranch("");
    setAgent("");
    setSelected(null);
    setExpandedStatusIds(new Set());
    setReportSummary(null);
    openedRequestedLead.current = "";
    try { window.sessionStorage.setItem(departmentStorageKey, requestedDepartment); } catch {}
  }, [requestedDepartment, department]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (datesValid) { void loadDashboard(); void loadReportSummary(); }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [department, q, branch, agent, dateMode, month, fromDate, toDate]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        if (datesValid) { void loadDashboard(true); void loadReportSummary(true); }
      }
    }, 10000);
    return () => window.clearInterval(timer);
  }, [department, q, branch, agent, dateMode, month, fromDate, toDate]);

  useEffect(() => {
    if (!requestedLeadId || loading || openedRequestedLead.current === requestedLeadId) return;
    const requested = leads.find((lead) => lead.id === requestedLeadId || lead.legacy_id === requestedLeadId || lead.conversation_id === requestedLeadId);
    if (!requested) return;
    openedRequestedLead.current = requestedLeadId;
    openLead(requested);
  }, [requestedLeadId, loading, leads]);



  async function loadMeta() {
    try {
      const result = await crmFetch<CrmMeta>("/api/crm/meta");
      setMeta(result);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر تحميل إعدادات CRM");
    }
  }

  async function loadDashboard(silent = false) {
    const requestId = ++dashboardRequestId.current;
    if (!silent) setLoading(true);
    if (!silent) setError("");
    try {
      const result = await crmFetch<{ ok: boolean; statuses: CrmStatus[]; leads: CrmLead[] }>(
        `/api/crm/dashboard${queryString({ department, q, branch, agent, from: department === "service" ? undefined : activeDates.from, to: department === "service" ? undefined : activeDates.to })}`,
      );
      if (requestId !== dashboardRequestId.current) return;
      setStatuses(result.statuses || []);
      setLeads(result.leads || []);
      setSelected((current) => current ? (result.leads.find((lead) => lead.id === current.id) || current) : null);
    } catch (failure) {
      if (requestId === dashboardRequestId.current) setError(failure instanceof Error ? failure.message : "تعذر تحميل الداش بورد");
    } finally {
      if (!silent && requestId === dashboardRequestId.current) setLoading(false);
    }
  }

  async function loadReportSummary(silent = false) {
    const requestId = ++summaryRequestId.current;
    if (department === "service") {
      setReportSummary(null);
      return;
    }
    try {
      const result = await crmFetch<DashboardReportSummary>(
        `/api/crm/reports${queryString({ department, q, branch, agent, from: activeDates.from, to: activeDates.to, dashboardPeriod: 1, summaryOnly: 1 })}`,
      );
      if (requestId === summaryRequestId.current) setReportSummary(result);
    } catch (failure) {
      if (requestId === summaryRequestId.current) {
        setReportSummary(null);
        if (!silent) setError(failure instanceof Error ? failure.message : "تعذر تحميل مؤشرات التقارير");
      }
    }
  }

  function openLead(lead: CrmLead) {
    const patched = readPatch(lead);
    setLeads((current) => current.map((item) => item.id === lead.id ? { ...item, ...patched } : item));
    setSelected(patched);
  }

  function selectDepartment(nextDepartment: string) {
    setDepartment(nextDepartment);
    setBranch("");
    setAgent("");
    setSelected(null);
    setExpandedStatusIds(new Set());
    setReportSummary(null);
    openedRequestedLead.current = "";
    try { window.sessionStorage.setItem(departmentStorageKey, nextDepartment); } catch {}
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set("department", nextDepartment);
    nextParams.delete("lead");
    setSearchParams(nextParams, { replace: true });
  }

  function openSummary(title: string, subtitle: string, matches: (lead: CrmLead) => boolean) {
    setSummaryView({ title, subtitle, leads: leads.filter(matches) });
  }

  useEscapeToClose(Boolean(summaryView), () => setSummaryView(null));

  const groups = useMemo(() => {
    const originalOrder = new Map(leads.map((lead, index) => [lead.id, index]));
    const byUnreadFirst = (left: CrmLead, right: CrmLead) => {
      const unreadDifference = Number(leadHasUnreadMessage(right)) - Number(leadHasUnreadMessage(left));
      return unreadDifference || Number(originalOrder.get(left.id) || 0) - Number(originalOrder.get(right.id) || 0);
    };
    const byPostponedPriority = (left: CrmLead, right: CrmLead) => {
      const followUpDifference = followUpPriority(right, department) - followUpPriority(left, department);
      if (followUpDifference) return followUpDifference;
      if (leadHasDueFollowUp(left, department) && leadHasDueFollowUp(right, department)) {
        const dateDifference = riyadhDateKey(left.follow_up_at).localeCompare(riyadhDateKey(right.follow_up_at));
        if (dateDifference) return dateDifference;
      }
      return byUnreadFirst(left, right);
    };
    const statusGroups = statuses
      .filter((status) => status.is_active !== false && status.show_on_dashboard !== false)
      .sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0))
      .map((status) => ({
        ...status,
        unread_messages: false,
        leads: leads
          .filter((lead) => leadStatus(lead) === String(status.value || status.label).trim())
          .sort(String(status.value || status.label).trim() === "مؤجل" ? byPostponedPriority : byUnreadFirst),
      }));
    return [
      ...statusGroups,
      {
        id: `${department}-unread-messages`,
        department_code: department,
        label: "الرسائل غير المقروءة",
        value: "__unread_messages__",
        sort_order: Number.MAX_SAFE_INTEGER,
        is_active: true,
        unread_messages: true,
        leads: leads.filter(leadHasUnreadMessage).sort(byUnreadFirst),
      },
    ];
  }, [statuses, leads, department]);

  const configuredDashboardReportCards = useMemo(() => {
    const byKey = new Map(dashboardReportCards.map((card) => [card.key, card]));
    const configured = reportSummary?.quality?.summary_cards || dashboardReportCards.map((card) => card.key);
    return configured.map((key) => byKey.get(key as typeof dashboardReportCards[number]["key"])).filter(Boolean) as Array<typeof dashboardReportCards[number]>;
  }, [reportSummary]);

  const summary = useMemo(() => {
    const newCount = leads.filter((lead) => leadStatus(lead) === "عميل جديد").length;
    const unread = leads.reduce((sum, lead) => sum + Math.max(Number(lead.unread_count || 0), leadHasUnreadMessage(lead) ? 1 : 0), 0);
    const assigned = leads.filter((lead) => Boolean(lead.assigned_to || lead.assigned_name)).length;
    const completed = leads.filter((lead) => ["تم البيع", "تم الانتهاء"].includes(leadStatus(lead))).length;
    return { total: leads.length, newCount, unread, assigned, completed };
  }, [leads]);

  const dashboardTotals = useMemo(() => {
    // All the headline metrics come from the SAME filtered CRM report snapshot.
    // Counting displayed cards for the total while reading dated sales from
    // transactions mixed two different cohorts and understated cash customers.
    const selected = reportSummary?.filters;
    const matchingSnapshot = selected?.department === department
      && selected?.from === activeDates.from && selected?.to === activeDates.to
      && (selected?.branch || "") === branch && (selected?.agent || "") === agent
      && (selected?.q || "") === q;
    const facts = matchingSnapshot ? reportSummary?.totals : undefined;
    const qualifiedStatuses = new Set((reportSummary?.quality?.qualified_statuses || ["مؤهل"]).map((label) => label.trim()).filter(Boolean));
    qualifiedStatuses.delete("تم البيع");
    const total = facts ? Number(facts.total || 0) : leads.length;
    const sold = facts ? Number(facts.sold || 0) : 0;
    const qualified = facts ? Number(facts.qualified || 0) : leads.filter((lead) => qualifiedStatuses.has(leadStatus(lead))).length;
    const percentage = (value: number) => total ? Math.round((value / total) * 10000) / 100 : 0;
    return {
      ready: Boolean(facts),
      total,
      sold,
      qualified,
      notQualified: facts ? Number(facts.notQualified || 0) : leads.filter((lead) => leadStatus(lead) === "غير مؤهل").length,
      potential: facts ? Number(facts.potential || 0) : leads.filter((lead) => leadStatus(lead) === "لم يتم الرد").length,
      notContacted: facts ? Number(facts.notContacted || 0) : leads.filter((lead) => leadStatus(lead) === "عميل جديد").length,
      marketingQuality: facts ? Number(facts.marketingQuality || 0) : percentage(qualified),
      salesQuality: facts ? Number(facts.salesQuality || 0) : percentage(sold),
    };
  }, [leads, reportSummary, department, activeDates.from, activeDates.to, branch, agent, q]);

  const visibleBranches = useMemo(() => {
    const all = meta?.branches || [];
    if (department === "finance") return all.filter((item) => item.code !== "online" && item.code !== "customer_service");
    if (department === "service") return all.filter((item) => item.code === "customer_service" || item.name.includes("خدمة"));
    return all.filter((item) => item.code !== "online" && item.code !== "customer_service");
  }, [meta, department]);

  const visibleAgents = useMemo(() => {
    const departmentCodes = department === "finance"
      ? new Set(["cash_sales", "finance_sales"])
      : department === "service"
        ? new Set(["customer_service"])
        : new Set(["cash_sales", "wholesale", "wholesale_sales"]);
    return (meta?.users || [])
      .filter((item) => item.can_receive_leads !== false)
      .filter((item) => item.department_codes.some((code) => departmentCodes.has(code)))
      .filter((item) => !branch || item.branch_codes.includes(branch))
      .sort((left, right) => left.full_name.localeCompare(right.full_name, "ar"));
  }, [meta, department, branch]);

  return (
    <div className="crm-page crm-dashboard-page">
      <CrmPageHeader icon={Gauge} title="الداش بورد" hint="العملاء ماشيين إزاي الشهر ده؟">
        <button className="crm-secondary-button" type="button" onClick={() => { void loadDashboard(); void loadReportSummary(); }}>
          <ArrowClockwise size={18} />تحديث البيانات
        </button>
      </CrmPageHeader>

      <CrmTabRail label="قسم المبيعات" active={department} onSelect={selectDepartment} items={departments.map((item) => ({ ...item, icon: item.key === "cash" ? Money : item.key === "finance" ? Bank : Headset }))} />

      {department !== "service" && <div className="crm-toolbar crm-dashboard-date-toolbar" role="group" aria-label="فلتر تاريخ مبيعات CRM">
        <label><span>نوع الفترة</span><select aria-label="نوع الفترة" value={dateMode} onChange={event => setDateMode(event.target.value as "month" | "range")}><option value="month">حسب الشهر</option><option value="range">من تاريخ إلى تاريخ</option></select></label>
        {dateMode === "month" ? <label><span>الشهر</span><input aria-label="الشهر" type="month" value={month} onChange={event => setMonth(event.target.value)} /></label> : <><label><span>من تاريخ</span><input aria-label="من تاريخ" type="date" value={fromDate} onChange={event => setFromDate(event.target.value)} /></label><label><span>إلى تاريخ</span><input aria-label="إلى تاريخ" type="date" value={toDate} onChange={event => setToDate(event.target.value)} /></label></>}
        <span className="crm-dashboard-date-range">{activeDates.from} — {activeDates.to}</span>
        <small className="crm-dashboard-date-hint">المؤشرات من نفس مصدر التقارير: عملاء الفترة هم المسجلون فيها ومن اشترى خلالها من شهور سابقة، و«تم البيع» حسب تاريخ البيع. الأعمدة بالأسفل تعرض أيضًا العملاء المفتوحين من شهور سابقة للمتابعة.</small>
        {!datesValid && <small className="crm-error">تاريخ البداية يجب ألا يكون بعد تاريخ النهاية.</small>}
      </div>}

      {department === "service" ? (
        <section className="crm-dashboard-summary-grid">
          <button type="button" className="crm-dashboard-summary-card" onClick={() => openSummary("إجمالي العملاء", "كل العملاء الظاهرين في القسم الحالي", () => true)}><span className="icon"><UsersThree size={23} /></span><div><small>إجمالي العملاء</small><strong>{summary.total.toLocaleString("ar-SA-u-nu-latn")}</strong></div></button>
          <button type="button" className="crm-dashboard-summary-card" onClick={() => openSummary("العملاء الجدد", "العملاء الموجودون في حالة عميل جديد", (lead) => leadStatus(lead) === "عميل جديد")}><span className="icon"><UserPlus size={23} /></span><div><small>عملاء جدد</small><strong>{summary.newCount.toLocaleString("ar-SA-u-nu-latn")}</strong></div></button>
          <button type="button" className="crm-dashboard-summary-card" onClick={() => openSummary("الرسائل غير المقروءة", "العملاء الذين لديهم رسائل واردة لم يفتحها المندوب بعد", leadHasUnreadMessage)}><span className="icon"><ChatCircleDots size={23} /></span><div><small>رسائل غير مقروءة</small><strong>{summary.unread.toLocaleString("ar-SA-u-nu-latn")}</strong></div></button>
          <button type="button" className="crm-dashboard-summary-card" onClick={() => openSummary("العملاء الموزعون", "العملاء المرتبطون بمندوب أو مسؤول", (lead) => Boolean(lead.assigned_to || lead.assigned_name))}><span className="icon"><PhoneCall size={23} /></span><div><small>عملاء موزعون</small><strong>{summary.assigned.toLocaleString("ar-SA-u-nu-latn")}</strong></div></button>
          <button type="button" className="crm-dashboard-summary-card" onClick={() => openSummary("مكتمل / تم البيع", "العملاء الموجودون في الحالات المكتملة أو تم البيع", (lead) => ["تم البيع", "تم الانتهاء"].includes(leadStatus(lead)))}><span className="icon"><CheckCircle size={23} /></span><div><small>مكتمل / تم البيع</small><strong>{summary.completed.toLocaleString("ar-SA-u-nu-latn")}</strong></div></button>
        </section>
      ) : (
        <section className="crm-report-summary crm-report-summary-eight">
          {configuredDashboardReportCards.map((card) => (
            <article key={card.key}>
              <span>{card.label}</span>
              <strong>{dashboardTotals.ready ? `${Number(dashboardTotals[card.field as keyof typeof dashboardTotals] ?? 0).toLocaleString("ar-SA-u-nu-latn")}${card.suffix}` : "—"}</strong>
            </article>
          ))}
        </section>
      )}

      <div className="crm-toolbar crm-dashboard-toolbar">
        <label className="crm-search-box"><MagnifyingGlass size={18} /><input value={q} onChange={(event) => setQ(event.target.value)} placeholder="بحث باسم العميل أو رقم الجوال" /></label>
        <select value={branch} onChange={(event) => { setBranch(event.target.value); setAgent(""); }}>
          <option value="">كل الفروع</option>
          {visibleBranches.map((item) => <option key={item.code} value={item.code}>{item.name}</option>)}
        </select>
        <select value={agent} onChange={(event) => setAgent(event.target.value)}>
          <option value="">كل المناديب</option>
          {visibleAgents.map((item) => <option key={item.id} value={item.id}>{item.full_name}</option>)}
        </select>
        <div className="crm-toolbar-summary"><UsersThree size={19} /><strong>{leads.length.toLocaleString("ar-SA-u-nu-latn")}</strong><span>عميل ظاهر</span></div>
      </div>

      {error ? <div className="crm-alert error">{error}</div> : null}
      {loading ? <div className="crm-loading-panel">جاري تحميل بيانات CRM...</div> : null}

      {!loading ? (
        <div className="crm-board crm-board-five">
          {groups.map((group) => {
            const groupId = String(group.id);
            const expanded = expandedStatusIds.has(groupId);
            return (
              <section className={`crm-status-column ${expanded ? "is-expanded" : "is-collapsed"} ${group.unread_messages ? "crm-unread-status-column" : ""} ${isDangerStatusColumn(department, String(group.value || group.label)) ? "crm-danger-status-column" : ""}`} key={group.id}>
                <header>
                  <button
                    type="button"
                    className="crm-status-toggle"
                    aria-expanded={expanded}
                    aria-controls={`crm-status-cards-${groupId}`}
                    onClick={() => setExpandedStatusIds((current) => {
                      const next = new Set(current);
                      if (next.has(groupId)) next.delete(groupId);
                      else next.add(groupId);
                      return next;
                    })}
                  >
                    <div><CaretDown className="crm-status-toggle-icon" size={18} weight="bold" /><h2>{group.label}</h2></div>
                    <strong>{group.leads.length.toLocaleString("ar-SA-u-nu-latn")}</strong>
                  </button>
                </header>
                <div className="crm-status-cards" id={`crm-status-cards-${groupId}`}>
                  {group.leads.map((lead) => {
                    const followUpState = leadFollowUpState(lead, department);
                    const followUpLabel = followUpState === "today" ? "متابعة اليوم" : followUpState === "overdue" ? "تأخر المتابعة" : "";
                    return (
                      <button
                        type="button"
                        key={lead.id}
                        className={`crm-lead-card ${leadStatus(lead).includes("غير مؤهل") ? "danger" : ""}`}
                        onClick={() => openLead(lead)}
                      >
                        <div className="crm-lead-card-head compact">
                          <div className="crm-lead-name-block">
                            <strong>{lead.customer_name || "عميل"}</strong>
                            <small>{sourceLabel(lead.source_code, lead.source_name)} · {lead.phone || lead.phone_normalized || "بدون رقم جوال"}</small>
                          </div>
                          <span className="crm-completion-badge">مكتمل {lead.completion_percent ?? 0}%</span>
                          {followUpState !== "none" ? <span className={`crm-follow-up-badge ${followUpState}`} aria-label={followUpLabel} title={followUpLabel}>{followUpLabel}</span> : null}
                          {leadHasUnreadMessage(lead) ? <span className="crm-unread-dot" aria-label="رسالة غير مقروءة" title="رسالة غير مقروءة" /> : null}
                        </div>
                        <div className="crm-lead-card-grid compact">
                          <span>المسؤول: <b>{lead.assigned_name || "غير موزع"}</b></span>
                        </div>
                        <footer><span>{lead.car_name || lead.car_type || "بدون سيارة"}</span><time>{formatDate(lead.last_message_at || lead.updated_at)}</time></footer>
                      </button>
                    );
                  })}
                  {!group.leads.length ? <div className="crm-column-empty">لا يوجد عملاء</div> : null}
                </div>
              </section>
            );
          })}
        </div>
      ) : null}

      {summaryView ? (
        <div className="crm-modal-backdrop" onMouseDown={() => setSummaryView(null)}>
          <div className="crm-modal-card crm-dashboard-summary-modal" onMouseDown={(event) => event.stopPropagation()}>
            <header><div><h2>{summaryView.title}</h2><p>{summaryView.subtitle}</p></div><button className="crm-icon-button" type="button" onClick={() => setSummaryView(null)} aria-label="إغلاق"><X size={19} /></button></header>
            <div className="crm-dashboard-summary-list">
              {summaryView.leads.map((lead) => (
                <button type="button" key={lead.id} className="crm-dashboard-summary-lead" onClick={() => { setSummaryView(null); openLead(lead); }}>
                  <div><strong>{lead.customer_name || "عميل"}</strong><span>{leadStatus(lead)} · {sourceLabel(lead.source_code, lead.source_name)}</span><small>{lead.phone || lead.phone_normalized || "بدون رقم جوال"}{lead.preview_text ? ` · ${lead.preview_text}` : ""}</small></div>
                  <div className="crm-dashboard-summary-lead-meta">{leadHasUnreadMessage(lead) ? <b>{Math.max(1, Number(lead.unread_count || 0)).toLocaleString("ar-SA-u-nu-latn")}</b> : null}<time>{formatDate(lead.last_message_at || lead.updated_at)}</time></div>
                </button>
              ))}
              {!summaryView.leads.length ? <div className="crm-empty-state">لا يوجد عملاء داخل هذا الكارت</div> : null}
            </div>
          </div>
        </div>
      ) : null}

      <LeadDrawer
        lead={selected}
        meta={meta}
        onClose={() => setSelected(null)}
        onRead={(updated) => {
          setLeads((current) => current.map((lead) => lead.id === updated.id ? { ...lead, ...updated } : lead));
          setSelected((current) => current?.id === updated.id ? { ...current, ...updated } : current);
        }}
        onSaved={(updated) => {
          if (isDashboardTerminalStatus(department, leadStatus(updated), statuses)) {
            setLeads((current) => current.filter((lead) => lead.id !== updated.id));
            setSummaryView((current) => current ? { ...current, leads: current.leads.filter((lead) => lead.id !== updated.id) } : current);
            setSelected(null);
            void loadDashboard(true);
            void loadReportSummary(true);
            return;
          }
          setLeads((current) => current.map((lead) => lead.id === updated.id ? { ...lead, ...updated } : lead));
          setSelected((current) => current ? { ...current, ...updated } : current);
          // Reload the actual date-scoped cohort after a status change: a lead
          // moving to "غير مؤهل" may no longer belong to the chosen period.
          void loadDashboard(true);
          void loadReportSummary(true);
        }}
      />
    </div>
  );
}
