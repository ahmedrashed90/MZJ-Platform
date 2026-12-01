import { useEffect, useMemo, useState } from "react";
import { FloppyDisk, Warning } from "@phosphor-icons/react";
import { crmFetch } from "../api";

type Template = { id: string; name: string; display_name?: string; content: string };

type Form = {
  inquiryEnabled: boolean; inquiryFirstMinutes: number; inquiryFirstPhone: string; inquirySecondMinutes: number; inquirySecondPhone: string; inquiryTemplateId: string;
  reviewEnabled: boolean; reviewFirstMinutes: number; reviewFirstPhone: string; reviewSecondMinutes: number; reviewSecondPhone: string; reviewTemplateId: string;
};

const defaults: Form = {
  inquiryEnabled: false, inquiryFirstMinutes: 10, inquiryFirstPhone: "", inquirySecondMinutes: 20, inquirySecondPhone: "", inquiryTemplateId: "",
  reviewEnabled: false, reviewFirstMinutes: 30, reviewFirstPhone: "", reviewSecondMinutes: 60, reviewSecondPhone: "", reviewTemplateId: "",
};

function fromApi(raw: any): Form {
  if (!raw) return defaults;
  return {
    inquiryEnabled: Boolean(raw.inquiry_enabled), inquiryFirstMinutes: Number(raw.inquiry_first_minutes) || 10, inquiryFirstPhone: raw.inquiry_first_phone || "",
    inquirySecondMinutes: Number(raw.inquiry_second_minutes) || 20, inquirySecondPhone: raw.inquiry_second_phone || "", inquiryTemplateId: raw.inquiry_template_id || "",
    reviewEnabled: Boolean(raw.review_enabled), reviewFirstMinutes: Number(raw.review_first_minutes) || 30, reviewFirstPhone: raw.review_first_phone || "",
    reviewSecondMinutes: Number(raw.review_second_minutes) || 60, reviewSecondPhone: raw.review_second_phone || "", reviewTemplateId: raw.review_template_id || "",
  };
}

export function MarketingExecutionAlertsCard() {
  const [form, setForm] = useState<Form>(defaults);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [loadError, setLoadError] = useState("");

  async function load() {
    try {
      const result = await crmFetch<{ ok: boolean; settings: any; templates: Template[] }>("/api/crm/marketing-execution-alerts");
      setForm(fromApi(result.settings));
      setTemplates(result.templates || []);
      setLoadError("");
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "تعذر تحميل إعدادات تنبيهات التسويق");
    }
  }
  useEffect(() => { void load(); }, []);

  const inquiryTemplate = useMemo(() => templates.find((t) => t.id === form.inquiryTemplateId), [templates, form.inquiryTemplateId]);
  const reviewTemplate = useMemo(() => templates.find((t) => t.id === form.reviewTemplateId), [templates, form.reviewTemplateId]);
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((current) => ({ ...current, [key]: value }));

  async function save() {
    setSaving(true); setNotice("");
    try {
      await crmFetch("/api/crm/marketing-execution-alerts", { method: "PUT", body: JSON.stringify(form) });
      setNotice("تم حفظ إعدادات تنبيهات التسويق فقط. إعدادات وكيل صندوق الوارد لم تتغير.");
      await load();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "تعذر حفظ إعدادات تنبيهات التسويق");
    } finally { setSaving(false); }
  }

  return <>
    {loadError ? <div className="ia-card ia-card-full"><p className="ia-hint"><Warning size={14}/> {loadError}</p><p className="ia-hint">هذا الخطأ خاص بتنبيهات التسويق فقط ولا يوقف وكيل صندوق الوارد.</p></div> : null}

    <div className="ia-card ia-card-wide">
      <div className="ia-card-title">تنبيه استفسار قسم التنفيذ</div>
      <label className="ia-toggle-row"><span>تفعيل تنبيه الاستفسار</span><input type="checkbox" checked={form.inquiryEnabled} onChange={(e)=>set("inquiryEnabled",e.target.checked)}/></label>
      <div className="ia-fields">
        <label className="ia-field"><span>التنبيه الأول بعد (دقيقة)</span><input type="number" min={1} value={form.inquiryFirstMinutes} onChange={(e)=>set("inquiryFirstMinutes",Math.max(1,Number(e.target.value)||1))}/></label>
        <label className="ia-field"><span>رقم التنبيه الأول</span><input dir="ltr" value={form.inquiryFirstPhone} onChange={(e)=>set("inquiryFirstPhone",e.target.value)}/></label>
        <label className="ia-field"><span>التنبيه الثاني بعد (دقيقة)</span><input type="number" min={2} value={form.inquirySecondMinutes} onChange={(e)=>set("inquirySecondMinutes",Math.max(2,Number(e.target.value)||2))}/></label>
        <label className="ia-field"><span>رقم التنبيه الثاني</span><input dir="ltr" value={form.inquirySecondPhone} onChange={(e)=>set("inquirySecondPhone",e.target.value)}/></label>
      </div>
      <select className="ia-select" value={form.inquiryTemplateId} onChange={(e)=>set("inquiryTemplateId",e.target.value)}>
        <option value="">اختر قالب الاستفسار</option>
        {templates.filter((t)=>t.id!==form.reviewTemplateId).map((t)=><option key={t.id} value={t.id}>{t.display_name||t.name}</option>)}
      </select>
      {inquiryTemplate ? <pre className="ia-template-preview">{inquiryTemplate.content}</pre> : null}
      <p className="ia-hint">القوالب الظاهرة هنا فقط التي تحتوي 3 متغيرات: {"{{1}}"} اسم التاسك، {"{{2}}"} المنفذ، {"{{3}}"} الاستفسار.</p>
    </div>

    <div className="ia-card ia-card-wide">
      <div className="ia-card-title">تنبيه تأخر «قيد المراجعة»</div>
      <label className="ia-toggle-row"><span>تفعيل تنبيه قيد المراجعة</span><input type="checkbox" checked={form.reviewEnabled} onChange={(e)=>set("reviewEnabled",e.target.checked)}/></label>
      <div className="ia-fields">
        <label className="ia-field"><span>التنبيه الأول بعد (دقيقة)</span><input type="number" min={1} value={form.reviewFirstMinutes} onChange={(e)=>set("reviewFirstMinutes",Math.max(1,Number(e.target.value)||1))}/></label>
        <label className="ia-field"><span>رقم التنبيه الأول</span><input dir="ltr" value={form.reviewFirstPhone} onChange={(e)=>set("reviewFirstPhone",e.target.value)}/></label>
        <label className="ia-field"><span>التنبيه الثاني بعد (دقيقة)</span><input type="number" min={2} value={form.reviewSecondMinutes} onChange={(e)=>set("reviewSecondMinutes",Math.max(2,Number(e.target.value)||2))}/></label>
        <label className="ia-field"><span>رقم التنبيه الثاني</span><input dir="ltr" value={form.reviewSecondPhone} onChange={(e)=>set("reviewSecondPhone",e.target.value)}/></label>
      </div>
      <select className="ia-select" value={form.reviewTemplateId} onChange={(e)=>set("reviewTemplateId",e.target.value)}>
        <option value="">اختر قالب قيد المراجعة</option>
        {templates.filter((t)=>t.id!==form.inquiryTemplateId).map((t)=><option key={t.id} value={t.id}>{t.display_name||t.name}</option>)}
      </select>
      {reviewTemplate ? <pre className="ia-template-preview">{reviewTemplate.content}</pre> : null}
      <p className="ia-hint">القوالب الظاهرة هنا فقط التي تحتوي 3 متغيرات: {"{{1}}"} اسم التاسك، {"{{2}}"} المنفذ، {"{{3}}"} مدة قيد المراجعة.</p>
    </div>

    <div className="ia-save-row">
      <button className="crm-secondary-button ia-save-btn" disabled={saving || Boolean(loadError)} onClick={()=>void save()}>
        <FloppyDisk size={18}/>{saving ? "جاري حفظ تنبيهات التسويق..." : "حفظ تنبيهات التسويق فقط"}
      </button>
      {notice ? <span className="ia-hint">{notice}</span> : null}
    </div>
  </>;
}
