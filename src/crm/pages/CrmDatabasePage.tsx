import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowClockwise, Car, FilePdf, FileXls, MagnifyingGlass, PencilSimple, Trash, UsersThree, X, Database } from "@phosphor-icons/react";
import { useEscapeToClose } from "../../components/useEscapeToClose";
import { useAuth } from "../../auth/AuthContext";
import { hasPermission } from "../../systemAccess";
import { crmFetch, departmentLabel, formatDate, queryString } from "../api";
import { CrmPageHeader } from "../components/CrmPageHeader";
import { downloadXlsx } from "../xlsx";
import { LeadDrawer } from "../components/LeadDrawer";
import { CrmContactMergeDialog } from "../components/CrmContactMergeDialog";
import { sourceLabel } from "../sourceCatalog";
import type { CrmLead, CrmMeta } from "../types";

const emptyFilters = { from: "", to: "", source: "", car: "", payment: "", campaign: "", adCampaign: "", adGroup: "", ad: "", status: "", department: "", branch: "", agent: "", callCenter: "", q: "" };

type AdTrackingOption = {
  provider: string; account_id: string; campaign_key: string; campaign_name: string;
  group_key: string | null; group_name: string | null; ad_key: string | null; ad_name: string | null;
};
const providerNames: Record<string,string> = {meta: "Meta", tiktok: "TikTok", snapchat: "Snapchat", google: "Google Ads"};
function uniqueOptions(items: Array<{key:string;label:string}>) {
  return [...new Map(items.filter(item => item.key).map(item => [item.key, item])).values()];
}
const trackingStatusLabels: Record<string,string> = {ad: "مطابق للإعلان", group: "مطابق للمجموعة", campaign: "مطابق للحملة", unresolved: "بانتظار المطابقة", no_ref: "بدون رابط تتبع", ambiguous: "مطابقة غير مؤكدة"};
function trackingStatus(row: CrmLead) { return row.ad_tracking_status ? trackingStatusLabels[row.ad_tracking_status] || row.ad_tracking_status : ""; }
function campaignLabel(row: CrmLead) { return row.ad_tracking_campaign_name || row.campaign_name || ""; }

export function CrmDatabasePage() {
  const { user } = useAuth();
  const canMergeContacts = hasPermission(user,"crm.contacts.purge");
  const [meta, setMeta] = useState<CrmMeta | null>(null);
  const [filters, setFilters] = useState(emptyFilters);
  const [trackingOptions, setTrackingOptions] = useState<AdTrackingOption[]>([]);
  const [legacyCampaigns, setLegacyCampaigns] = useState<string[]>([]);
  const [trackingOptionsError, setTrackingOptionsError] = useState("");
  const requestSequence = useRef(0);
  const [rows, setRows] = useState<CrmLead[]>([]);
  const [total, setTotal] = useState(0);
  const pageSize = 50;
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<CrmLead | null>(null);
  const [vehicle, setVehicle] = useState<CrmLead | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [transferOpen, setTransferOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [newAgentId, setNewAgentId] = useState("");
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState("");

  useEscapeToClose(Boolean(vehicle), () => setVehicle(null));
  useEscapeToClose(transferOpen, () => setTransferOpen(false));
  useEscapeToClose(mergeOpen, () => setMergeOpen(false));

  useEffect(() => { void loadMeta(); void loadTrackingOptions(); }, []);
  useEffect(() => { const timer = window.setTimeout(() => void loadRows(), 220); return () => window.clearTimeout(timer); }, [filters, page]);

  async function loadMeta() {
    try { setMeta(await crmFetch<CrmMeta>("/api/crm/meta")); } catch (error) { setNotice(error instanceof Error ? error.message : "تعذر تحميل الفلاتر"); }
  }

  async function loadTrackingOptions() {
    setTrackingOptionsError("");
    try {
      const result = await crmFetch<{options:AdTrackingOption[];legacyCampaigns:string[]}>("/api/crm/leads?view=ad_tracking_options");
      setTrackingOptions(result.options || []);
      setLegacyCampaigns(result.legacyCampaigns || []);
    } catch (error) {
      setTrackingOptionsError(error instanceof Error ? error.message : "تعذر تحميل فلاتر الحملات الإعلانية");
    }
  }

  async function loadRows() {
    const sequence = ++requestSequence.current;
    setLoading(true);
    setNotice("");
    try {
      const result = await crmFetch<{ ok: boolean; rows: CrmLead[]; total: number }>(`/api/crm/leads${queryString({ view: "database", ...filters, limit: pageSize, offset: page * pageSize })}`);
      if (sequence !== requestSequence.current) return;
      setRows(result.rows || []);
      setTotal(result.total || 0);
      setChecked((current) => new Set([...current].filter((id) => result.rows.some((row) => row.id === id))));
    } catch (error) {
      if (sequence === requestSequence.current) setNotice(error instanceof Error ? error.message : "تعذر تحميل قاعدة البيانات");
    } finally { if (sequence === requestSequence.current) setLoading(false); }
  }

  const cars = useMemo(() => [...new Set(rows.map((row) => row.car_name).filter(Boolean))] as string[], [rows]);
  const campaigns = useMemo(() => uniqueOptions(trackingOptions.map(row => ({key:row.campaign_key, label:`${row.campaign_name} · ${providerNames[row.provider] || row.provider} · ${row.account_id}`}))), [trackingOptions]);
  const groups = useMemo(() => uniqueOptions(trackingOptions.filter(row => !filters.adCampaign || row.campaign_key === filters.adCampaign).map(row => ({key:row.group_key || "",label:`${row.group_name || ""}${filters.adCampaign ? "" : ` · ${row.campaign_name} · ${providerNames[row.provider] || row.provider}`}`}))), [trackingOptions, filters.adCampaign]);
  const ads = useMemo(() => uniqueOptions(trackingOptions.filter(row => (!filters.adCampaign || row.campaign_key === filters.adCampaign) && (!filters.adGroup || row.group_key === filters.adGroup)).map(row => ({key:row.ad_key || "",label:`${row.ad_name || ""}${filters.adGroup ? "" : ` · ${row.group_name || row.campaign_name}`}`}))), [trackingOptions, filters.adCampaign, filters.adGroup]);
  const historicalCampaigns = useMemo(() => [...new Set([...legacyCampaigns, ...rows.map(row => row.campaign_name || "").filter(Boolean)])].sort((a,b)=>a.localeCompare(b,"ar")), [legacyCampaigns, rows]);
  const allStatuses = useMemo(() => [...new Set((meta?.statuses || []).map((status) => status.value))], [meta]);
  const salesUsers = useMemo(() => (meta?.users || []).filter((user) => user.department_codes.some((code) => ["cash_sales", "finance_sales", "customer_service"].includes(code))), [meta]);
  const callCenterUsers = useMemo(() => (meta?.users || []).filter((user) => user.department_codes.includes("call_center")), [meta]);

  function setFilter(key: keyof typeof emptyFilters, value: string) {
    ++requestSequence.current; setPage(0);
    setFilters(current => {
      if (key === "adCampaign") return {...current,campaign:"",adCampaign:value,adGroup:"",ad:""};
      if (key === "campaign") return {...current,campaign:value,adCampaign:"",adGroup:"",ad:""};
      if (key === "adGroup") return {...current,adGroup:value,ad:""};
      return {...current,[key]:value};
    });
  }
  function changeCampaign(value:string) {
    if (value.startsWith("legacy:")) setFilter("campaign",value.slice(7));
    else setFilter("adCampaign",value);
  }
  function toggle(id: string) { setChecked((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; }); }

  async function remove(row: CrmLead) {
    if (!window.confirm(`متأكد من حذف العميل ${row.customer_name || ""}؟`)) return;
    try {
      await crmFetch("/api/crm/leads", { method: "DELETE", body: JSON.stringify({ id: row.id }) });
      setRows((current) => current.filter((item) => item.id !== row.id));
      setTotal((current) => Math.max(0, current - 1));
      if (rows.length === 1 && page > 0) setPage((current) => Math.max(0, current - 1));
      setNotice("تم حذف العميل وتحديث العداد");
    } catch (error) { setNotice(error instanceof Error ? error.message : "تعذر حذف العميل"); }
  }

  async function transfer() {
    if (!checked.size || !newAgentId) { setNotice("حدد العملاء والمندوب الجديد"); return; }
    try {
      const result = await crmFetch<{ ok: boolean; count: number }>("/api/crm/transfer", { method: "POST", body: JSON.stringify({ leadIds: [...checked], newAgentId }) });
      setNotice(`تم نقل ${result.count} عميل`);
      setTransferOpen(false); setChecked(new Set()); setNewAgentId(""); await loadRows();
    } catch (error) { setNotice(error instanceof Error ? error.message : "فشل نقل العملاء"); }
  }

  async function loadAllMatchingRows() {
    const batchSize = 500;
    const allRows: CrmLead[] = [];
    let offset = 0;
    let expectedTotal = 0;
    do {
      const result = await crmFetch<{ ok: boolean; rows: CrmLead[]; total: number }>(`/api/crm/leads${queryString({ view: "database", ...filters, limit: batchSize, offset })}`);
      expectedTotal = result.total || 0;
      const batch = result.rows || [];
      allRows.push(...batch);
      offset += batch.length;
      if (!batch.length) break;
    } while (offset < expectedTotal);
    return allRows;
  }

  async function exportRows() {
    setExporting(true);
    setNotice("");
    try {
      const exportRows = await loadAllMatchingRows();
      downloadXlsx("قاعدة-بيانات-CRM.xlsx", exportRows.map((row) => ({
        "اسم العميل": row.customer_name, "الجوال": row.phone || row.phone_normalized, "المكان": row.location,
        "الفرع": row.branch_name || row.branch_code, "المصدر": sourceLabel(row.source_code, row.source_name), "اسم السيارة": row.car_name,
        "الفئة": row.car_category, "الموديل": row.car_model, "اللون": row.color,
        "الدفع": row.payment_type, "نوع التمويل": row.finance_type, "الحالة": row.status_label, "المباع": Number(row.sold_count || 0), "تاريخ تم البيع": formatDate(row.period_sold_at || row.sold_at), "القسم": departmentLabel(row.department_code),
        "المسؤول": row.assigned_name, "الكول سنتر": row.call_center_name, "اسم الحملة": campaignLabel(row),
        "المجموعة الإعلانية": row.ad_tracking_group_name, "الإعلان": row.ad_tracking_ad_name,
        "معرف الحملة": row.ad_tracking_campaign_id, "معرف المجموعة": row.ad_tracking_group_id, "معرف الإعلان": row.ad_tracking_ad_id,
        "حالة المطابقة الإعلانية": trackingStatus(row), "حالة الطلب المرتبط بالتتبع": row.ad_tracking_request_status,
        "تاريخ التسجيل": formatDate(row.registered_at || row.created_at), "آخر تحديث": formatDate(row.updated_at),
      })), "قاعدة بيانات CRM");
      setNotice(`تم تصدير ${exportRows.length} عميل في ملف Excel حقيقي`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "تعذر تصدير قاعدة البيانات");
    } finally {
      setExporting(false);
    }
  }

  function escapeHtml(value: unknown) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  async function printRows() {
    setExporting(true);
    setNotice("");
    try {
      const printRows = await loadAllMatchingRows();
      const popup = window.open("", "_blank", "width=1200,height=800");
      if (!popup) throw new Error("اسمح بفتح النافذة المنبثقة لتصدير PDF");
      popup.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>قاعدة البيانات</title><style>@page{size:A3 landscape;margin:10mm}body{font-family:Tajawal,Arial;padding:12px}table{width:100%;border-collapse:collapse;font-size:10px;overflow-wrap:anywhere}th,td{border:1px solid #ddd;padding:6px;text-align:right}th{background:#f5e8df}</style></head><body><h1>قاعدة البيانات</h1><p>عدد السجلات: ${printRows.length}</p><p>الحالة والمباع يعرضان سجل العميل في CRM، أما حالة الطلب المرتبط فتعبر عن الطلب المنسوب للتتبع الإعلاني الجديد.</p><table><thead><tr><th>اسم العميل</th><th>الجوال</th><th>الفرع</th><th>المصدر</th><th>السيارة</th><th>الحالة</th><th>المباع</th><th>تاريخ تم البيع</th><th>القسم</th><th>المسؤول</th><th>الكول سنتر</th><th>اسم الحملة</th><th>المجموعة الإعلانية</th><th>الإعلان</th><th>حالة المطابقة</th><th>حالة الطلب المرتبط</th><th>آخر تحديث</th></tr></thead><tbody>${printRows.map((row) => `<tr><td>${escapeHtml(row.customer_name)}</td><td>${escapeHtml(row.phone || row.phone_normalized)}</td><td>${escapeHtml(row.branch_name || row.branch_code)}</td><td>${escapeHtml(sourceLabel(row.source_code, row.source_name))}</td><td>${escapeHtml(row.car_name)}</td><td>${escapeHtml(row.status_label)}</td><td>${escapeHtml(Number(row.sold_count || 0))}</td><td>${escapeHtml(formatDate(row.period_sold_at || row.sold_at))}</td><td>${escapeHtml(departmentLabel(row.department_code))}</td><td>${escapeHtml(row.assigned_name)}</td><td>${escapeHtml(row.call_center_name)}</td><td>${escapeHtml(campaignLabel(row))}</td><td>${escapeHtml(row.ad_tracking_group_name)}</td><td>${escapeHtml(row.ad_tracking_ad_name)}</td><td>${escapeHtml(trackingStatus(row))}</td><td>${escapeHtml(row.ad_tracking_request_status)}</td><td>${escapeHtml(formatDate(row.updated_at))}</td></tr>`).join("")}</tbody></table><script>window.onload=()=>window.print()</script></body></html>`);
      popup.document.close();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "تعذر تجهيز ملف PDF");
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="crm-page crm-database-page">
      <CrmPageHeader icon={Database} title="قاعدة البيانات" hint="كل العملاء، فلتر وصدّر وانقل.">{canMergeContacts && <button className="crm-secondary-button" onClick={() => setMergeOpen(true)}><UsersThree size={18} />تحديث بيانات العميل / دمج السجلات</button>}<button className="crm-secondary-button" onClick={() => void exportRows()} disabled={exporting}><FileXls size={18} />{exporting ? "جاري التجهيز..." : "تصدير Excel"}</button><button className="crm-secondary-button" onClick={() => void printRows()} disabled={exporting}><FilePdf size={18} />تصدير PDF</button><button className="crm-primary-button" onClick={() => setTransferOpen(true)} disabled={!checked.size}><UsersThree size={18} />نقل العملاء ({checked.size})</button></CrmPageHeader>

      {filters.status === "تم البيع" && (filters.from || filters.to) ? <p className="muted-line">مع «تم البيع»: التاريخ هو تاريخ البيع، و«المباع» عدد السيارات في الفترة دي.</p> : null}
      <div className="crm-filter-panel">
        <input type="date" title="التاريخ من" value={filters.from} onChange={(event) => setFilter("from", event.target.value)} />
        <input type="date" title="التاريخ إلى" value={filters.to} onChange={(event) => setFilter("to", event.target.value)} />
        <select value={filters.source} onChange={(event) => setFilter("source", event.target.value)}><option value="">كل المصادر</option>{(meta?.sources || []).map((item) => <option key={item.code} value={item.code}>{item.name}</option>)}</select>
        <select aria-label="الحملة الإعلانية" title="الحملة الإعلانية" value={filters.adCampaign || (filters.campaign ? `legacy:${filters.campaign}` : "")} onChange={event => changeCampaign(event.target.value)}><option value="">كل الحملات</option>{campaigns.length > 0 && <optgroup label="الحملات الموثقة (التتبع الجديد)">{campaigns.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}</optgroup>}{historicalCampaigns.length > 0 && <optgroup label="أسماء الحملات المسجلة في CRM (الربط القديم)">{historicalCampaigns.map(item => <option key={`legacy:${item}`} value={`legacy:${item}`}>{item}</option>)}</optgroup>}</select>
        <select aria-label="المجموعة الإعلانية" title="المجموعة الإعلانية" value={filters.adGroup} disabled={Boolean(filters.campaign)} onChange={event => setFilter("adGroup",event.target.value)}><option value="">كل المجموعات الإعلانية</option>{groups.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}</select>
        <select aria-label="الإعلان" title="الإعلان" value={filters.ad} disabled={Boolean(filters.campaign)} onChange={event => setFilter("ad",event.target.value)}><option value="">كل الإعلانات</option>{ads.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}</select>
        <select value={filters.car} onChange={(event) => setFilter("car", event.target.value)}><option value="">كل السيارات</option>{cars.map((item) => <option key={item} value={item}>{item}</option>)}</select>
        <select value={filters.payment} onChange={(event) => setFilter("payment", event.target.value)}><option value="">كل طرق الدفع</option><option>كاش</option><option>تمويل</option><option>خدمة عملاء</option></select>
        <select value={filters.status} onChange={(event) => setFilter("status", event.target.value)}><option value="">كل الحالات</option>{allStatuses.map((item) => <option key={item} value={item}>{item}</option>)}</select>
        <select value={filters.department} onChange={(event) => setFilter("department", event.target.value)}><option value="">كل الأقسام</option><option value="cash_sales">مبيعات الكاش</option><option value="finance_sales">مبيعات التمويل</option><option value="wholesale">قسم الجملة</option><option value="customer_service">خدمة العملاء</option><option value="call_center">كول سنتر</option></select>
        <select value={filters.branch} onChange={(event) => setFilter("branch", event.target.value)}><option value="">كل الفروع مع الأقسام</option>{(meta?.branches || []).map((item) => <option key={item.code} value={item.code}>{item.name}</option>)}</select>
        <select value={filters.agent} onChange={(event) => setFilter("agent", event.target.value)}><option value="">كل المناديب</option>{salesUsers.map((item) => <option key={item.id} value={item.id}>{item.full_name}</option>)}</select>
        <select value={filters.callCenter} onChange={(event) => setFilter("callCenter", event.target.value)}><option value="">كل مناديب الكول سنتر</option>{callCenterUsers.map((item) => <option key={item.id} value={item.id}>{item.full_name}</option>)}</select>
        <label className="crm-search-box wide"><MagnifyingGlass size={18} /><input value={filters.q} onChange={(event) => setFilter("q", event.target.value)} placeholder="بحث باسم العميل / الجوال / السيارة / المصدر / الإعلان" /></label>
        <button className="crm-icon-button" type="button" title="تحديث" onClick={() => {void loadTrackingOptions(); void loadRows();}}><ArrowClockwise size={19} /></button>
      </div>

      {trackingOptionsError && <div className="crm-inline-notice" role="alert">{trackingOptionsError} <button type="button" className="crm-secondary-button" onClick={() => void loadTrackingOptions()}>إعادة المحاولة</button></div>}
      <div className="crm-database-summary"><span>إجمالي العملاء: <b>{total}</b></span><span>نتيجة الفلتر: <b>{total}</b></span><span>المعروض: <b>{rows.length ? `${page * pageSize + 1}-${page * pageSize + rows.length}` : 0}</b></span></div>
      {(filters.adCampaign || filters.adGroup || filters.ad) && <p className="crm-ad-report-note">تصفية التتبع الجديد فقط. حالة العميل والمباع من سجل CRM، وليسا إسنادًا للمبيعات إلى الإعلان. يظهر وضع الطلب المرتبط في تصدير التقارير.</p>}
      {notice ? <div className="crm-inline-notice">{notice}</div> : null}

      <div className="crm-table-shell">
        <table className="crm-table">
          <thead><tr><th><input type="checkbox" checked={rows.length > 0 && rows.every((row) => checked.has(row.id))} onChange={(event) => setChecked(event.target.checked ? new Set(rows.map((row) => row.id)) : new Set())} /></th><th>إجراءات</th><th>اسم العميل</th><th>الجوال</th><th>المكان</th><th>الفرع</th><th>المصدر</th><th>اسم السيارة</th><th>الدفع</th><th>الحالة</th><th>المباع</th><th>تاريخ تم البيع</th><th>القسم</th><th>المسؤول</th><th>الكول سنتر</th><th>اسم الحملة</th><th>المجموعة الإعلانية</th><th>الإعلان</th><th>تاريخ التسجيل</th><th>آخر تحديث</th></tr></thead>
          <tbody>
            {rows.map((row) => <tr key={row.id}><td><input type="checkbox" checked={checked.has(row.id)} onChange={() => toggle(row.id)} /></td><td><div className="crm-row-actions"><button title="تعديل" onClick={() => setSelected(row)}><PencilSimple size={16} /></button><button title="عرض السيارة" onClick={() => setVehicle(row)}><Car size={16} /></button><button title="حذف" onClick={() => void remove(row)}><Trash size={16} /></button></div></td><td>{row.customer_name || "—"}</td><td>{row.phone || row.phone_normalized || "—"}</td><td>{row.location || "—"}</td><td>{row.branch_name || row.branch_code || "—"}</td><td>{sourceLabel(row.source_code, row.source_name)}</td><td>{row.car_name || "—"}</td><td>{row.payment_type || "—"}</td><td><span className={`crm-status-pill ${String(row.status_label).includes("غير مؤهل") ? "danger" : ""}`}>{row.status_label || "عميل جديد"}</span></td><td>{Number(row.sold_count || 0).toLocaleString("ar-SA-u-nu-latn")}</td><td>{row.period_sold_at || row.sold_at ? formatDate(row.period_sold_at || row.sold_at) : "—"}</td><td>{departmentLabel(row.department_code)}</td><td>{row.assigned_name || "غير موزع"}</td><td>{row.call_center_name || "—"}</td><td className="crm-ad-identity-cell" title={row.ad_tracking_campaign_id || undefined}>{campaignLabel(row) || "—"}{row.ad_tracking_status && <small className="crm-ad-identity-status">{trackingStatus(row)}</small>}</td><td className="crm-ad-identity-cell" title={row.ad_tracking_group_id || undefined}>{row.ad_tracking_group_name || "—"}</td><td className="crm-ad-identity-cell" title={row.ad_tracking_ad_id || undefined}>{row.ad_tracking_ad_name || "—"}</td><td>{formatDate(row.registered_at || row.created_at)}</td><td>{formatDate(row.updated_at)}</td></tr>)}
            {!loading && !rows.length ? <tr><td colSpan={20}><div className="crm-empty-state">لا توجد نتائج مطابقة</div></td></tr> : null}
            {loading ? <tr><td colSpan={20}><div className="crm-empty-state">جاري تحميل البيانات...</div></td></tr> : null}
          </tbody>
        </table>
      </div>
      {total > pageSize ? <div className="crm-pagination"><button className="crm-secondary-button" disabled={page === 0 || loading} onClick={() => setPage((current) => Math.max(0, current - 1))}>السابق</button><span>صفحة {page + 1} من {Math.max(1, Math.ceil(total / pageSize))}</span><button className="crm-secondary-button" disabled={(page + 1) * pageSize >= total || loading} onClick={() => setPage((current) => current + 1)}>التالي</button></div> : null}

      {mergeOpen && <CrmContactMergeDialog onClose={() => setMergeOpen(false)} onUpdated={() => void loadRows()}/>}
      <LeadDrawer mode="edit" lead={selected} meta={meta} onClose={() => setSelected(null)} onRead={(updated) => { setRows((current) => current.map((row) => row.id === updated.id ? { ...row, ...updated } : row)); setSelected((current) => current?.id === updated.id ? { ...current, ...updated } : current); }} onSaved={(updated) => { setRows((current) => current.map((row) => row.id === updated.id ? { ...row, ...updated } : row)); setSelected(null); }} />

      {vehicle ? <div className="crm-modal-backdrop" onMouseDown={() => setVehicle(null)}><div className="crm-modal-card small" onMouseDown={(event) => event.stopPropagation()}><header><h2>بيانات السيارة</h2><button className="crm-icon-button" onClick={() => setVehicle(null)}><X size={18} /></button></header><div className="crm-detail-list"><span><b>اسم السيارة</b>{vehicle.car_name || "—"}</span><span><b>الموديل</b>{vehicle.car_model || "—"}</span><span><b>نوع السيارة</b>{vehicle.car_type || "—"}</span><span><b>اللون</b>{vehicle.color || "—"}</span><span><b>ملاحظات السيارة</b>{vehicle.notes || "—"}</span></div></div></div> : null}

      {transferOpen ? <div className="crm-modal-backdrop" onMouseDown={() => setTransferOpen(false)}><div className="crm-modal-card" onMouseDown={(event) => event.stopPropagation()}><header><div><h2>نقل العملاء</h2><p>نقل ذكي بين كل الفروع والأقسام. القسم والفرع يتغيران تلقائيًا حسب المندوب الجديد.</p></div><button className="crm-icon-button" onClick={() => setTransferOpen(false)}><X size={18} /></button></header><div className="crm-transfer-summary"><span>عدد العملاء المحددين</span><strong>{checked.size}</strong></div><label className="crm-form-label"><span>إلى المندوب الجديد</span><select value={newAgentId} onChange={(event) => setNewAgentId(event.target.value)}><option value="">اختر مندوب من أي فرع وأي قسم</option>{salesUsers.map((user) => <option key={user.id} value={user.id}>{user.full_name} - {user.branches.join("، ") || "بدون فرع"} - {user.departments.join("، ")}</option>)}</select></label><div className="crm-modal-actions"><button className="crm-secondary-button" onClick={() => setTransferOpen(false)}>إلغاء</button><button className="crm-primary-button" disabled={!newAgentId || !checked.size} onClick={() => void transfer()}>تأكيد نقل العملاء المحددين وتحديث الفرع والقسم</button></div></div></div> : null}
    </div>
  );
}
