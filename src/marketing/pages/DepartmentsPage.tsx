import { useEffect, useMemo, useState } from "react";
import { CheckSquare, MagnifyingGlass, PencilSimple, Plus, Square, Trash } from "@phosphor-icons/react";
import { MarketingPage, MarketingAlert } from "../components/MarketingPage";
import { marketingFetch } from "../api";
import type { MarketingMeta } from "../types";

type PlatformPostDraft = { name: string; width: string; height: string };

const CREATIVE_PUBLISH_FORMAT_OPTIONS = [
  { value: "story", label: "Story" },
  { value: "reel", label: "Reel" },
  { value: "photo_post", label: "Photo Post" },
  { value: "carousel", label: "Carousel" },
  { value: "video", label: "Video" },
  { value: "short", label: "Shorts" },
] as const;

const MEDIA_TYPE_LABEL = { image: "صورة", video: "فيديو" } as const;
const ORIENTATION_LABEL = { vertical: "رأسي", horizontal: "أفقي", square: "مربع" } as const;
const ASPECT_RATIO_OPTIONS = [
  { value: "4:5", orientation: "رأسي" },
  { value: "9:16", orientation: "رأسي" },
  { value: "1:1", orientation: "مربع" },
  { value: "16:9", orientation: "أفقي" },
] as const;

export function DepartmentsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const [meta, setMeta] = useState<MarketingMeta | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [department, setDepartment] = useState({ id: "", name: "", userIds: [] as string[], isContent: false });
  const [userSearch, setUserSearch] = useState("");
  const [assignmentAction, setAssignmentAction] = useState({ id: "", departmentId: "", name: "", percentage: "", adminOnly: false, sortOrder: "0" });
  const [creative, setCreative] = useState({ id: "", name: "", shortCode: "", primaryDepartmentId: "", supportedPublishFormats: [] as string[] });
  const [campaignType, setCampaignType] = useState({ id: "", name: "", shortCode: "", codePrefix: "" });
  const [platform, setPlatform] = useState({ id: "", name: "", code: "", postTypes: [{ name: "", width: "", height: "" }] as PlatformPostDraft[] });
  const emptyDimension = { id: "", mediaType: "", aspectRatio: "", width: "", height: "", platformCodes: [] as string[] };
  const [dimension, setDimension] = useState(emptyDimension);

  async function load() {
    setError("");
    try { setMeta(await marketingFetch<MarketingMeta>("/api/marketing?resource=meta")); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "تعذر تحميل إعدادات الأقسام"); }
  }
  useEffect(() => { void load(); }, []);

  const postTypesByPlatform = useMemo(() => {
    const map = new Map<string, PlatformPostDraft[]>();
    for (const item of meta?.postTypes || []) {
      const rows = map.get(item.platform_id) || [];
      rows.push({ name: item.name, width: String(item.width || ""), height: String(item.height || "") });
      map.set(item.platform_id, rows);
    }
    return map;
  }, [meta]);


  const filteredUsers = useMemo(() => {
    const term = userSearch.trim().toLowerCase();
    return (meta?.users || []).filter((user) => !term || [user.full_name, user.fullName, user.email].some((value) => String(value || "").toLowerCase().includes(term)));
  }, [meta?.users, userSearch]);

  function toggleDepartmentUser(userId: string) {
    setDepartment((current) => ({ ...current, userIds: current.userIds.includes(userId) ? current.userIds.filter((id) => id !== userId) : [...current.userIds, userId] }));
  }

  async function save(action: string, body: Record<string, unknown>, reset: () => void) {
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await marketingFetch<{ message: string }>("/api/marketing", { method: "POST", body: JSON.stringify({ action, ...body }) });
      setMessage(result.message); reset(); await load();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "تعذر الحفظ"); }
    finally { setBusy(false); }
  }

  async function remove(entity: string, id: string) {
    if (!window.confirm("تأكيد الحذف؟")) return;
    await save("delete_setting", { entity, id }, () => undefined);
  }

  const content = <>
    {error ? <MarketingAlert>{error}</MarketingAlert> : null}{message ? <MarketingAlert type="success">{message}</MarketingAlert> : null}
    <div className="marketing-settings-grid">
      <section className="marketing-card">
        <h2>إضافة قسم جديد</h2>
        <label>اسم القسم<input value={department.name} onChange={(e) => setDepartment({ ...department, name: e.target.value })} /></label>
        <label className="marketing-check"><input type="checkbox" checked={department.isContent} onChange={(e) => setDepartment({ ...department, isContent: e.target.checked })} />إضافة قسم محتوى</label>
        <div className="marketing-department-users-field">
          <div className="marketing-department-users-head"><span>اليوزرات داخل القسم</span><strong>{department.userIds.length.toLocaleString("ar-SA-u-nu-latn")} محدد</strong></div>
          <label className="marketing-department-user-search"><MagnifyingGlass size={17} /><input value={userSearch} onChange={(e) => setUserSearch(e.target.value)} placeholder="ابحث بالاسم أو البريد" /></label>
          <div className="marketing-department-user-list">
            {filteredUsers.map((user) => { const selected = department.userIds.includes(user.id); return <button type="button" key={user.id} className={selected ? "selected" : ""} onClick={() => toggleDepartmentUser(user.id)}>{selected ? <CheckSquare size={19} weight="fill" /> : <Square size={19} />}<span><strong>{user.full_name || user.fullName}</strong><small>{user.email || "حساب فعال في المنصة"}</small></span></button>; })}
            {!filteredUsers.length ? <p>لا توجد حسابات فعالة مطابقة للبحث.</p> : null}
          </div>
          <small className="marketing-department-source-note">الحفظ يحدّث الأقسام المسموحة للمستخدم في نظام التسويق فقط، دون تغيير القسم الأساسي أو أقسام الأنظمة الأخرى.</small>
        </div>
        <div className="marketing-settings-sticky-action"><button className="marketing-primary" disabled={busy} onClick={() => void save("save_department", department, () => { setDepartment({ id: "", name: "", userIds: [], isContent: false }); setUserSearch(""); })}>{department.id ? "حفظ تعديلات القسم" : "إضافة القسم"}</button></div>
      </section>
      <section className="marketing-card marketing-list-card">
        <h2>قائمة الأقسام</h2>
        {(meta?.departments || []).map((item) => <article key={item.id}><div><strong>{item.name}</strong><small>{item.users.map((user) => user.fullName || user.full_name).join("، ") || "لا يوجد يوزرات"}</small></div><div className="marketing-inline-actions"><button onClick={() => { setDepartment({ id: item.id, name: item.name, userIds: item.users.map((user) => user.id), isContent: item.is_content }); setUserSearch(""); window.scrollTo({ top: 0, behavior: "smooth" }); }}><PencilSimple /></button><button className="danger" onClick={() => void remove("department", item.id)}><Trash /></button></div></article>)}
      </section>

      <section className="marketing-card">
        <h2>إجراءات التكليف</h2>
        <label>القسم<select value={assignmentAction.departmentId} onChange={(e) => setAssignmentAction({ ...assignmentAction, departmentId: e.target.value })}><option value="">اختر القسم</option>{meta?.departments.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>اسم الإجراء<input value={assignmentAction.name} onChange={(e) => setAssignmentAction({ ...assignmentAction, name: e.target.value })} /></label>
        <div className="marketing-form-row"><label>النسبة<input type="number" min="0" max="100" value={assignmentAction.percentage} onChange={(e) => setAssignmentAction({ ...assignmentAction, percentage: e.target.value })} /></label><label>الترتيب<input type="number" value={assignmentAction.sortOrder} onChange={(e) => setAssignmentAction({ ...assignmentAction, sortOrder: e.target.value })} /></label></div>
        <label className="marketing-check"><input type="checkbox" checked={assignmentAction.adminOnly} onChange={(e) => setAssignmentAction({ ...assignmentAction, adminOnly: e.target.checked })} />أدمن فقط</label>
        <button className="marketing-primary" disabled={busy} onClick={() => void save("save_assignment_action", assignmentAction, () => setAssignmentAction({ id: "", departmentId: "", name: "", percentage: "", adminOnly: false, sortOrder: "0" }))}>{assignmentAction.id ? "تعديل الإجراء" : "إضافة الإجراء"}</button>
      </section>
      <section className="marketing-card marketing-list-card">
        <h2>إجراءات التكليف الحالية</h2>
        {(meta?.actions || []).map((item) => <article key={item.id}><div><strong>{item.name} — {item.percentage}%</strong><small>{item.department_name}{item.admin_only ? " · أدمن فقط" : ""}</small></div><div className="marketing-inline-actions"><button onClick={() => setAssignmentAction({ id: item.id, departmentId: item.department_id, name: item.name, percentage: String(item.percentage), adminOnly: item.admin_only, sortOrder: String(item.sort_order) })}><PencilSimple /></button><button className="danger" onClick={() => void remove("action", item.id)}><Trash /></button></div></article>)}
      </section>

      <section className="marketing-card">
        <h2>إضافة كرييتيف</h2>
        <label>القسم المرتبط بالكرييتيف<select value={creative.primaryDepartmentId} onChange={(e) => setCreative({ ...creative, primaryDepartmentId: e.target.value })}><option value="">اختر القسم الأساسي</option>{meta?.departments.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>اسم الكرييتيف<input value={creative.name} onChange={(e) => setCreative({ ...creative, name: e.target.value })} /></label>
        <label>الكود المختصر<input dir="ltr" value={creative.shortCode} onChange={(e) => setCreative({ ...creative, shortCode: e.target.value })} /></label>
        <div className="marketing-creative-publish-formats">
          <div className="marketing-creative-publish-formats-head"><span>أنواع النشر المدعومة</span><small>حدد كل الأنواع التي يمكن استخدام هذا الكرييتيف معها في تجهيز النشر.</small></div>
          <div className="marketing-creative-publish-format-options">{CREATIVE_PUBLISH_FORMAT_OPTIONS.map((option) => { const checked = creative.supportedPublishFormats.includes(option.value); return <label key={option.value} className={checked ? "selected" : ""}><input type="checkbox" checked={checked} onChange={(event) => setCreative({ ...creative, supportedPublishFormats: event.target.checked ? [...new Set([...creative.supportedPublishFormats, option.value])] : creative.supportedPublishFormats.filter((value) => value !== option.value) })} /><span>{option.label}</span></label>; })}</div>
          <small className="marketing-department-source-note">إذا لم تحدد أي نوع سيظل الكرييتيف متوافقًا مع السلوك السابق إلى أن يتم ضبطه.</small>
        </div>
        <button className="marketing-primary" disabled={busy} onClick={() => void save("save_creative_type", creative, () => setCreative({ id: "", name: "", shortCode: "", primaryDepartmentId: "", supportedPublishFormats: [] }))}>{creative.id ? "تعديل الكرييتيف" : "إضافة الكرييتيف"}</button>
      </section>
      <section className="marketing-card marketing-list-card">
        <h2>قائمة الكرييتيفات</h2>
        {(meta?.creativeTypes || []).map((item) => <article key={item.id}><div><strong>{item.name} — {item.short_code}</strong><small>{item.primary_department_name}{item.supported_publish_formats?.length ? ` · ${CREATIVE_PUBLISH_FORMAT_OPTIONS.filter((option) => item.supported_publish_formats.includes(option.value)).map((option) => option.label).join("، ")}` : " · أنواع النشر غير محددة"}</small></div><div className="marketing-inline-actions"><button onClick={() => setCreative({ id: item.id, name: item.name, shortCode: item.short_code, primaryDepartmentId: item.primary_department_id, supportedPublishFormats: Array.isArray(item.supported_publish_formats) ? [...item.supported_publish_formats] : [] })}><PencilSimple /></button><button className="danger" onClick={() => void remove("creative_type", item.id)}><Trash /></button></div></article>)}
      </section>

      <section className="marketing-card">
        <h2>إضافة نوع حملة وكود</h2>
        <label>نوع الحملة<input value={campaignType.name} onChange={(e) => setCampaignType({ ...campaignType, name: e.target.value })} /></label>
        <label>الكود المختصر للنوع<input dir="ltr" value={campaignType.shortCode} onChange={(e) => setCampaignType({ ...campaignType, shortCode: e.target.value })} /></label>
        <label>بادئة الكود<input dir="ltr" value={campaignType.codePrefix} onChange={(e) => setCampaignType({ ...campaignType, codePrefix: e.target.value })} /></label>
        <button className="marketing-primary" disabled={busy} onClick={() => void save("save_campaign_type", campaignType, () => setCampaignType({ id: "", name: "", shortCode: "", codePrefix: "" }))}>{campaignType.id ? "تعديل نوع الحملة" : "إضافة نوع الحملة"}</button>
      </section>
      <section className="marketing-card marketing-list-card">
        <h2>أنواع الحملات وأكوادها</h2>
        {(meta?.campaignTypes || []).map((item) => <article key={item.id}><div><strong>{item.name}</strong><small>{item.code_prefix} · {item.short_code}</small></div><div className="marketing-inline-actions"><button onClick={() => setCampaignType({ id: item.id, name: item.name, shortCode: item.short_code, codePrefix: item.code_prefix })}><PencilSimple /></button><button className="danger" onClick={() => void remove("campaign_type", item.id)}><Trash /></button></div></article>)}
      </section>

      <section className="marketing-card">
        <h2>مقاسات المحتوى</h2>
        <p className="marketing-dimensions-hint">حدد النوع ونسبة الأبعاد والمنصات المستخدمة. المقاس بالبكسل اختياري. تعديل مقاس قديم لا يغيّر أبعاده المحفوظة في التاسكات.</p>
        <div className="marketing-form-row">
          <label>النوع<select value={dimension.mediaType} onChange={event => setDimension(current => ({ ...current, mediaType: event.target.value }))}><option value="">اختر النوع</option><option value="image">صورة</option><option value="video">فيديو</option></select></label>
          <label>نسبة الأبعاد<select value={dimension.aspectRatio} onChange={event => setDimension(current => ({ ...current, aspectRatio: event.target.value }))}><option value="">اختر النسبة</option>{ASPECT_RATIO_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.value} — {option.orientation}</option>)}</select></label>
        </div>
        <div className="marketing-form-row">
          <label>العرض (px) — اختياري<input type="number" min="1" max="16384" step="1" dir="ltr" disabled={Boolean(dimension.id)} value={dimension.width} onChange={event => setDimension(current => ({ ...current, width: event.target.value }))} /></label>
          <label>الارتفاع (px) — اختياري<input type="number" min="1" max="16384" step="1" dir="ltr" disabled={Boolean(dimension.id)} value={dimension.height} onChange={event => setDimension(current => ({ ...current, height: event.target.value }))} /></label>
        </div>
        <div className="marketing-creative-publish-formats">
          <div className="marketing-creative-publish-formats-head"><span>المنصات المستخدمة</span></div>
          <div className="marketing-creative-publish-format-options">{(meta?.platforms || []).map(item => { const checked = dimension.platformCodes.includes(item.code); return <label key={item.id} className={checked ? "selected" : ""}><input type="checkbox" checked={checked} onChange={event => setDimension(current => ({ ...current, platformCodes: event.target.checked ? [...new Set([...current.platformCodes, item.code])] : current.platformCodes.filter(code => code !== item.code) }))} /><span>{item.name}</span></label>; })}</div>
        </div>
        <div className="marketing-settings-sticky-action">
          <button type="button" className="marketing-primary" disabled={busy || !dimension.mediaType || !dimension.aspectRatio || (Boolean(dimension.width) !== Boolean(dimension.height))} onClick={() => void save('save_production_dimension', dimension, () => setDimension(emptyDimension))}>{dimension.id ? 'حفظ تعديل المقاس' : 'إضافة مقاس'}</button>
          {dimension.id ? <button type="button" className="marketing-secondary" disabled={busy} onClick={() => setDimension(emptyDimension)}>إلغاء التعديل</button> : null}
        </div>
      </section>
      <section className="marketing-card marketing-list-card">
        <h2>المقاسات المعتمدة</h2>
        <p className="marketing-dimensions-hint">لكل مقاس: النوع، المقاس، نسبة الأبعاد، التوجيه، والمنصات المستخدمة.</p>
        {!(meta?.productionDimensions || []).length ? <p className="marketing-dimensions-hint">لا توجد مقاسات. أضف المقاسات المطلوبة من النموذج.</p> : null}
        {(meta?.productionDimensions || []).map(item => {
          const hasSize = Number(item.width) > 0 && Number(item.height) > 0;
          const platformNames = (item.platform_codes || []).map(code => (meta?.platforms || []).find(platform => platform.code === code)?.name || code).join('، ');
          const orientation = item.orientation ? ORIENTATION_LABEL[item.orientation] : '—';
          return <article key={item.id}>
            <div>
              <strong>{item.media_type ? MEDIA_TYPE_LABEL[item.media_type] : 'غير محدد'} · {item.aspect_ratio || '—'} · {orientation}</strong>
              <small dir="ltr">{hasSize ? `${item.width} × ${item.height} px` : 'بدون مقاس'}</small>
              <small>المنصات: {platformNames || '—'}</small>
            </div>
            <div className="marketing-inline-actions"><button type="button" title="تعديل المقاس" aria-label="تعديل المقاس" disabled={busy} onClick={() => { setDimension({ id: item.id, mediaType: item.media_type || '', aspectRatio: item.aspect_ratio || '', width: hasSize ? String(item.width) : '', height: hasSize ? String(item.height) : '', platformCodes: [...(item.platform_codes || [])] }); window.scrollTo({ top: 0, behavior: 'smooth' }); }}><PencilSimple /></button><button type="button" className="danger" aria-label="حذف المقاس" disabled={busy} onClick={() => void remove('production_dimension', item.id)}><Trash /></button></div>
          </article>;
        })}
      </section>
      <details className="marketing-card marketing-publish-platform-settings">
        <summary><strong>إعدادات قنوات النشر للحملات والأجندة</strong><span>إدارة المنصات وأنواع المنشورات للنشر فقط؛ لا تظهر ضمن مقاسات التنفيذ.</span></summary>
        <div className="marketing-platform-config-grid">
        <section className="marketing-platform-config-card">
        <h2>إضافة / تعديل قناة النشر</h2>
        <label>اسم المنصة<input value={platform.name} onChange={(e) => setPlatform({ ...platform, name: e.target.value })} /></label>
        <label>الكود<input dir="ltr" value={platform.code} onChange={(e) => setPlatform({ ...platform, code: e.target.value })} /></label>
        <div className="marketing-repeat-list">{platform.postTypes.map((item, index) => <div className="marketing-form-row three" key={index}><label>نوع النشر<input value={item.name} onChange={(e) => setPlatform({ ...platform, postTypes: platform.postTypes.map((row, rowIndex) => rowIndex === index ? { ...row, name: e.target.value } : row) })} /></label><label>العرض<input type="number" value={item.width} onChange={(e) => setPlatform({ ...platform, postTypes: platform.postTypes.map((row, rowIndex) => rowIndex === index ? { ...row, width: e.target.value } : row) })} /></label><label>الارتفاع<input type="number" value={item.height} onChange={(e) => setPlatform({ ...platform, postTypes: platform.postTypes.map((row, rowIndex) => rowIndex === index ? { ...row, height: e.target.value } : row) })} /></label></div>)}</div>
        <button className="marketing-secondary" onClick={() => setPlatform({ ...platform, postTypes: [...platform.postTypes, { name: "", width: "", height: "" }] })}><Plus />إضافة نوع نشر</button>
        <button className="marketing-primary" disabled={busy} onClick={() => void save("save_platform", platform, () => setPlatform({ id: "", name: "", code: "", postTypes: [{ name: "", width: "", height: "" }] }))}>{platform.id ? "تعديل المنصة" : "إضافة المنصة"}</button>
      </section>
        <section className="marketing-platform-config-card marketing-list-card">
        <h2>قنوات النشر</h2>
        {(meta?.platforms || []).map((item) => <article key={item.id}><div><strong>{item.name}</strong><small>{(postTypesByPlatform.get(item.id) || []).map((post) => `${post.name} ${post.width && post.height ? `(${post.width}×${post.height})` : ""}`).join("، ") || "لا يوجد أنواع نشر"}</small></div><div className="marketing-inline-actions"><button onClick={() => setPlatform({ id: item.id, name: item.name, code: item.code, postTypes: postTypesByPlatform.get(item.id) || [{ name: "", width: "", height: "" }] })}><PencilSimple /></button><button className="danger" onClick={() => void remove("platform", item.id)}><Trash /></button></div></article>)}
      </section>
        </div>
      </details>
    </div>
  </>;

  if (embedded) return content;
  return <MarketingPage title="الأقسام" description="إدارة الأقسام واليوزرات وإجراءات التكليف والكرييتيفات وأنواع الحملات والمنصات.">{content}</MarketingPage>;
}
