import { useEffect, useState } from "react";
import { CreditCard, FloppyDisk, LinkSimple, Package, Palette, PencilSimple, Plus, Trash, UsersThree, WarningCircle, PaperPlaneTilt, Megaphone } from "@phosphor-icons/react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext";
import { hasPermission } from "../../systemAccess";
import { marketingFetch } from "../api";
import { DepartmentsPage } from "../pages/DepartmentsPage";
import { PlatformConnectionsPage } from "../pages/PlatformConnectionsPage";
import { SubscriptionSettings } from "./SubscriptionSettings";
import { useWorkQuery, workPost } from "../workflow/api";
import { WorkflowEvaluationSettings } from "./WorkflowEvaluationSettings";
import { CampaignGoalSettings } from "./CampaignGoalSettings";
import { MarketingSmsSettings } from "./MarketingSmsSettings";
import "../marketing.css";

type MarketingSettingsTab = "departments" | "colors" | "packages" | "evaluations" | "platforms" | "subscriptions" | "publishing" | "goals" | "sms";
type UserColorRow = { id: string; full_name: string; email?: string | null; color: string };
type LookupRow = { id: string; name: string; sort_order: number };

type PackageSettingsPayload = {
  categories: LookupRow[];
  salesTypes: LookupRow[];
};

function resolveMarketingSettingsTab(value: string | null, canViewSettings: boolean, canViewConnections: boolean, canManageSubscriptions: boolean): MarketingSettingsTab {
  if (canViewSettings && (value === "departments" || value === "colors" || value === "packages" || value === "evaluations" || value === "publishing" || value === "goals" || value === "sms")) return value;
  if (value === "platforms" && canViewConnections) return "platforms";
  if (value === "subscriptions" && canManageSubscriptions) return "subscriptions";
  if (canViewSettings) return "departments";
  if (canViewConnections) return "platforms";
  return "subscriptions";
}

function LookupManager({
  title,
  description,
  rows,
  lookupType,
  entity,
  readOnly,
  onReload,
}: {
  title: string;
  description: string;
  rows: LookupRow[];
  lookupType: "category" | "sales_type";
  entity: "package_category" | "package_sales_type";
  readOnly: boolean;
  onReload: () => Promise<void>;
}) {
  const [form, setForm] = useState({ id: "", name: "", sortOrder: 0 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    if (!form.name.trim()) {
      setError("اكتب الاسم أولًا");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await marketingFetch("/api/marketing", {
        method: "POST",
        body: JSON.stringify({ action: "save_package_lookup", lookupType, ...form }),
      });
      setForm({ id: "", name: "", sortOrder: 0 });
      await onReload();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر الحفظ");
    } finally {
      setBusy(false);
    }
  }

  async function remove(row: LookupRow) {
    if (!window.confirm(`حذف ${row.name} من الاختيارات الجديدة؟`)) return;
    setBusy(true);
    setError("");
    try {
      await marketingFetch("/api/marketing", {
        method: "POST",
        body: JSON.stringify({ action: "delete_setting", entity, id: row.id }),
      });
      if (form.id === row.id) setForm({ id: "", name: "", sortOrder: 0 });
      await onReload();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر الحذف");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="marketing-package-setting-card">
      <header>
        <div><h3>{title}</h3><p>{description}</p></div>
        <span>{rows.length.toLocaleString("ar-SA-u-nu-latn")}</span>
      </header>
      {error ? <div className="connection-banner"><WarningCircle size={17} />{error}</div> : null}
      <div className="marketing-package-setting-form">
        <label><span>الاسم</span><input disabled={readOnly} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
        <label><span>الترتيب</span><input disabled={readOnly} type="number" value={form.sortOrder} onChange={(event) => setForm({ ...form, sortOrder: Number(event.target.value) || 0 })} /></label>
        <button type="button" className="primary" disabled={readOnly || busy} onClick={() => void save()}>{form.id ? <FloppyDisk size={17} /> : <Plus size={17} />}{form.id ? "حفظ التعديل" : "إضافة"}</button>
        {form.id ? <button type="button" className="secondary" disabled={readOnly || busy} onClick={() => setForm({ id: "", name: "", sortOrder: 0 })}>إلغاء</button> : null}
      </div>
      <div className="marketing-package-setting-list">
        {rows.map((row) => (
          <article key={row.id}>
            <div><strong>{row.name}</strong><small>الترتيب: {row.sort_order.toLocaleString("ar-SA-u-nu-latn")}</small></div>
            <div className="marketing-row-actions">
              <button type="button" className="secondary compact-button" disabled={readOnly || busy} onClick={() => setForm({ id: row.id, name: row.name, sortOrder: row.sort_order })}><PencilSimple size={16} />تعديل</button>
              <button type="button" className="danger compact-button" disabled={readOnly || busy} onClick={() => void remove(row)}><Trash size={16} />حذف</button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

export function MarketingSettingsPanel({ readOnly = false }: { readOnly?: boolean }) {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const canViewMarketingSettings = hasPermission(user, "settings.marketing.view") || hasPermission(user, "settings.marketing.manage");
  const canViewConnections = hasPermission(user, "marketing.platforms.view");
  const canManageSubscriptions = hasPermission(user, "marketing.subscriptions.manage");
  const [tab, setTab] = useState<MarketingSettingsTab>(() => resolveMarketingSettingsTab(requestedTab, canViewMarketingSettings, canViewConnections, canManageSubscriptions));
  const [rows, setRows] = useState<UserColorRow[]>([]);
  const [packageSettings, setPackageSettings] = useState<PackageSettingsPayload>({ categories: [], salesTypes: [] });
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const publishSettings = useWorkQuery<{ enabled: boolean; migrationRequired: boolean }>("publish_button_settings", {}, tab === "publishing");
  const [publishEnabled, setPublishEnabled] = useState(false);
  useEffect(() => { if (publishSettings.data) setPublishEnabled(publishSettings.data.enabled); }, [publishSettings.data]);

  useEffect(() => {
    setTab(resolveMarketingSettingsTab(requestedTab, canViewMarketingSettings, canViewConnections, canManageSubscriptions));
  }, [requestedTab, canViewMarketingSettings, canViewConnections, canManageSubscriptions]);

  async function loadColors() {
    setError("");
    try {
      const payload = await marketingFetch<{ rows: UserColorRow[] }>("/api/marketing?resource=user_colors");
      setRows(payload.rows);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر تحميل إعدادات التسويق");
    }
  }

  async function loadPackageSettings() {
    setError("");
    try {
      const payload = await marketingFetch<PackageSettingsPayload>("/api/marketing?resource=package_settings");
      setPackageSettings(payload);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر تحميل إعدادات الباقات");
    }
  }

  useEffect(() => {
    if (tab === "colors") void loadColors();
    if (tab === "packages") void loadPackageSettings();
  }, [tab]);

  function chooseTab(next: MarketingSettingsTab) {
    setTab(next);
    setMessage("");
    setError("");
    setSearchParams({ section: "marketing", tab: next }, { replace: true });
  }

  async function savePublishing() {
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await workPost<{ message: string }>("save_publish_button_settings", { enabled: publishEnabled });
      setMessage(result.message);
      await publishSettings.reload();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "تعذر حفظ إعداد النشر"); }
    finally { setBusy(false); }
  }

  async function saveColors() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await marketingFetch<{ message: string }>("/api/marketing", {
        method: "POST",
        body: JSON.stringify({ action: "save_user_colors", colors: rows.map((row) => ({ userId: row.id, color: row.color })) }),
      });
      setMessage(result.message);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر حفظ الألوان");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="marketing-settings-root">
      <section className="panel marketing-settings-panel marketing-settings-header">
        <div className="settings-card-title"><div><h2>إعدادات سيستم التسويق</h2></div></div>
        <nav className="marketing-settings-tabs" aria-label="إعدادات سيستم التسويق">
          {canViewMarketingSettings ? <button type="button" className={tab === "departments" ? "active" : ""} onClick={() => chooseTab("departments")}><UsersThree size={18} weight="duotone" />الأقسام</button> : null}
          {canViewMarketingSettings ? <button type="button" className={tab === "colors" ? "active" : ""} onClick={() => chooseTab("colors")}><Palette size={18} weight="duotone" />تعيين لون لكل مسؤول</button> : null}
          {canViewMarketingSettings ? <button type="button" className={tab === "packages" ? "active" : ""} onClick={() => chooseTab("packages")}><Package size={18} weight="duotone" />إعدادات الباقات</button> : null}
          {canViewMarketingSettings ? <button type="button" className={tab === "goals" ? "active" : ""} onClick={() => chooseTab("goals")}><Megaphone size={18} weight="duotone" />الهدف من الحملة</button> : null}
          {canViewMarketingSettings ? <button type="button" className={tab === "sms" ? "active" : ""} onClick={() => chooseTab("sms")}><PaperPlaneTilt size={18} weight="duotone" />SMS+ التسويق</button> : null}
          {canViewMarketingSettings ? <button type="button" className={tab === "publishing" ? "active" : ""} onClick={() => chooseTab("publishing")}><PaperPlaneTilt size={18} weight="duotone" />النشر</button> : null}
          {canViewMarketingSettings ? <button type="button" className={tab === "evaluations" ? "active" : ""} onClick={() => chooseTab("evaluations")}><UsersThree size={18} weight="duotone" />الملاحظات والتقييم</button> : null}
          {canViewConnections ? <button type="button" className={tab === "platforms" ? "active" : ""} onClick={() => chooseTab("platforms")}><LinkSimple size={18} weight="duotone" />ربط المنصات</button> : null}
          {canManageSubscriptions ? <button type="button" className={tab === "subscriptions" ? "active" : ""} onClick={() => chooseTab("subscriptions")}><CreditCard size={18} weight="duotone" />الاشتراكات</button> : null}
        </nav>
      </section>

      {tab !== "platforms" && tab !== "subscriptions" && readOnly ? <div className="connection-banner"><WarningCircle size={18} /><span>صلاحية مشاهدة فقط؛ تعديل إعدادات التسويق يحتاج صلاحية الإدارة.</span></div> : null}
      {tab !== "platforms" && tab !== "subscriptions" && error ? <div className="connection-banner"><WarningCircle size={18} />{error}</div> : null}
      {tab !== "platforms" && tab !== "subscriptions" && message ? <div className="success-banner">{message}</div> : null}

      {tab === "platforms" ? <PlatformConnectionsPage embedded /> : null}
      {tab === "subscriptions" ? <SubscriptionSettings readOnly={!canManageSubscriptions} /> : null}

      {tab !== "platforms" && tab !== "subscriptions" ? <fieldset className="settings-readonly-fieldset" disabled={readOnly}>
        {tab === "departments" ? <DepartmentsPage embedded /> : null}

        {tab === "sms" ? <MarketingSmsSettings readOnly={readOnly}/> : null}
        {tab === "evaluations" ? <WorkflowEvaluationSettings readOnly={readOnly}/> : null}
        {tab === "goals" ? <CampaignGoalSettings readOnly={readOnly}/> : null}
        {tab === "publishing" ? <section className="panel marketing-settings-panel marketing-publish-control">
          <h3>التحكم في زر النشر التلقائي</h3>
          <p>النشر اليدوي وروابط المنشورات وتجهيز النشر تظل متاحة دائمًا. هذا الخيار يُظهر أو يُخفي زر «النشر» في قسم النشر بالداش بورد فقط، دون تغيير آلية النشر الحالية.</p>
          {publishSettings.error ? <div className="connection-banner">{publishSettings.error}</div> : null}
          {publishSettings.data?.migrationRequired ? <div className="connection-banner">حدّث قاعدة بيانات التسويق من الداش بورد أولًا لحفظ هذا الإعداد.</div> : null}
          <label className="marketing-publish-control-toggle"><input type="checkbox" checked={publishEnabled} disabled={readOnly || busy || publishSettings.loading || publishSettings.data?.migrationRequired} onChange={event => setPublishEnabled(event.target.checked)} /><strong>{publishEnabled ? "زر النشر مفعل" : "زر النشر متوقف (النشر يدوي)"}</strong></label>
          <button type="button" className="primary" disabled={readOnly || busy || publishSettings.loading || publishSettings.data?.migrationRequired || !publishSettings.data || publishEnabled === publishSettings.data.enabled} onClick={() => void savePublishing()}><FloppyDisk size={18}/>حفظ إعداد النشر</button>
        </section> : null}

        {tab === "colors" ? (
          <section className="panel marketing-settings-panel">
            <h3>تعيين لون لكل مسؤول</h3>
            <div className="marketing-color-list">
              {rows.map((row) => (
                <label key={row.id}>
                  <span className="marketing-user-color" style={{ backgroundColor: row.color }} />
                  <div><strong>{row.full_name}</strong><small>{row.email || "—"}</small></div>
                  <input type="color" value={row.color} onChange={(event) => setRows((current) => current.map((item) => item.id === row.id ? { ...item, color: event.target.value } : item))} />
                </label>
              ))}
            </div>
            <button className="save-user-button" disabled={busy} onClick={() => void saveColors()}><FloppyDisk size={18} />حفظ ألوان المسؤولين</button>
          </section>
        ) : null}

        {tab === "packages" ? (
          <section className="panel marketing-settings-panel">
            <div className="marketing-package-settings-grid">
              <LookupManager title="تصنيفات الباقات" description="الاختيارات التي تظهر في حقل التصنيف عند إنشاء الباقة." rows={packageSettings.categories} lookupType="category" entity="package_category" readOnly={readOnly} onReload={loadPackageSettings} />
              <LookupManager title="أنواع المبيعات" description="الاختيارات التي تظهر في حقل المبيعات عند إنشاء الباقة." rows={packageSettings.salesTypes} lookupType="sales_type" entity="package_sales_type" readOnly={readOnly} onReload={loadPackageSettings} />
            </div>
          </section>
        ) : null}
      </fieldset> : null}
    </div>
  );
}
