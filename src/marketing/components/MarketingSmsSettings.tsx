import { useEffect, useState } from 'react';
import { FloppyDisk, ArrowClockwise, PaperPlaneTilt } from '@phosphor-icons/react';
import { marketingFetch } from '../api';
import '../marketing.css';

type SmsRule = { status:'inquiry'|'submitted'; stage:1|2; enabled:boolean; minutes:number; phones:string[]; channel:'whatsapp'|'sms'; templateId:string|null };
type WaTemplate = { id:string; name:string; display_name?:string|null; content?:string|null };
type SmsHealth = {cronConfigured:boolean;lastStartedAt:string|null;lastScheduledAt:string|null;lastTrigger:'scheduled'|'manual';lastFinishedAt:string|null;state:string;error:string|null;evaluated:number;queued:number;failed:number;activeRules:number};
const initial: SmsRule[] = [
  {status:'inquiry',stage:1,enabled:false,minutes:10,phones:[],channel:'whatsapp',templateId:null},
  {status:'inquiry',stage:2,enabled:false,minutes:20,phones:[],channel:'whatsapp',templateId:null},
  {status:'submitted',stage:1,enabled:false,minutes:10,phones:[],channel:'whatsapp',templateId:null},
  {status:'submitted',stage:2,enabled:false,minutes:20,phones:[],channel:'whatsapp',templateId:null},
];
export function MarketingSmsSettings({ readOnly = false }: { readOnly?:boolean }) {
  const [rows,setRows] = useState<SmsRule[]>(initial);
  const [phoneDrafts,setPhoneDrafts] = useState<Record<string,string>>({});
  const [loading,setLoading] = useState(true);
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState('');
  const [message,setMessage] = useState('');
  const [testPhone,setTestPhone] = useState('');
  const [testing,setTesting] = useState(false);
  const [health,setHealth] = useState<SmsHealth|null>(null);
  const [templates,setTemplates] = useState<WaTemplate[]>([]);
  const [checking,setChecking] = useState(false);
  const [checkResult,setCheckResult] = useState('');
  const [testError,setTestError] = useState('');
  const [testResult,setTestResult] = useState<{phone:string;documentId:string}|null>(null);
  async function load() {
    setLoading(true);setError('');
    try {
      const result = await marketingFetch<{rows:SmsRule[];health?:SmsHealth;templates?:WaTemplate[]}>('/api/marketing/sms-settings');
      setRows(result.rows);setTemplates(result.templates||[]);
      setPhoneDrafts(Object.fromEntries(result.rows.map(rule=>[`${rule.status}:${rule.stage}`,rule.phones.join('\n')])));
      setHealth(result.health||null);
    }
    catch(error) {setError(error instanceof Error?error.message:'تعذر تحميل الإعدادات');}
    finally {setLoading(false);}
  }
  useEffect(()=>{void load();},[]);
  function change(status:SmsRule['status'],stage:SmsRule['stage'],update:Partial<SmsRule>) {
    setRows(existing=>existing.map(row=>row.status===status&&row.stage===stage?{...row,...update}:row));
    setMessage('');
  }
  async function save() {
    setSaving(true);setError('');setMessage('');
    try {
      const payload = rows.map(rule=>({...rule,phones:phoneDrafts[`${rule.status}:${rule.stage}`]??rule.phones.join('\n')}));
      const result=await marketingFetch<{rows:SmsRule[]}>('/api/marketing/sms-settings',{method:'PUT',body:JSON.stringify({rows:payload})});
      setRows(result.rows);
      setPhoneDrafts(Object.fromEntries(result.rows.map(rule=>[`${rule.status}:${rule.stage}`,rule.phones.join('\n')])));
      setMessage('تم حفظ إعدادات SMS+ الخاصة بالتسويق');
    }
    catch(error){setError(error instanceof Error?error.message:'تعذر الحفظ');}
    finally {setSaving(false);}
  }
  async function sendTest() {
    setTesting(true); setTestError(''); setTestResult(null);
    try {
      const result = await marketingFetch<{ok:boolean;status:'queued';phone:string;documentId:string}>(
        '/api/marketing/sms-settings',{method:'POST',body:JSON.stringify({action:'test',phone:testPhone})});
      setTestResult({phone:result.phone,documentId:result.documentId});
    } catch (failure) { setTestError(failure instanceof Error ? failure.message : 'تعذر إضافة رسالة الاختبار إلى SMS+'); }
    finally { setTesting(false); }
  }
  async function runDueCheck() {
    setChecking(true);setError('');setCheckResult('');
    try {
      const result = await marketingFetch<{run:{busy:boolean;evaluated:number;queued:number;failed:number;activeRules:number};health:SmsHealth}>(
        '/api/marketing/sms-settings',{method:'POST',body:JSON.stringify({action:'run_due'})});
      setHealth(result.health);
      setCheckResult(result.run.busy ? 'يوجد فحص آخر قيد التنفيذ' :
        `تم فحص ${result.run.evaluated} مطلوب، وإرسال ${result.run.queued} رسالة، وفشل ${result.run.failed} إرسال. قواعد التنبيه المفعّلة: ${result.run.activeRules}.`);
    } catch (failure) { setError(failure instanceof Error?failure.message:'تعذر تشغيل فحص التذكيرات'); }
    finally {setChecking(false);}
  }
  return <section className="marketing-sms-settings" aria-label="تنبيهات SMS+ للتسويق">
    <header className="marketing-sms-settings-head"><h3>SMS+ — تنبيهات التنفيذ</h3><button type="button" className="secondary" onClick={()=>void load()} disabled={loading||saving}><ArrowClockwise size={18}/>تحديث</button></header>
    {error && <p className="connection-banner" role="alert">{error}</p>}{message && <p className="success-banner">{message}</p>}
    <p className="marketing-sms-settings-intro">يبدأ العداد من لحظة إرسال الاستفسار أو تسليم المطلوب للمراجعة. لا يُرسل تذكير إذا تم الرد أو اتخاذ قرار المراجعة. الرسائل تُرسل تلقائيًا من السيرفر عبر واتساب (قالب مرسال) أو SMS+ حسب القناة المختارة، وتحتوي على رقم المطلوب للبحث عنه في الداشبورد.</p>
    <div className="marketing-sms-test" aria-label="حالة فحص تذكيرات التسويق">
      <h4>حالة التذكيرات التلقائية</h4>
      {!health?.cronConfigured && <p role="alert" className="connection-banner">لم يتم العثور على CRON_SECRET في بيئة التشغيل. إرسال الاختبار اليدوي قد يعمل، لكن الفحص المجدول يحتاج إعداد المتغير في Vercel.</p>}
      <p>{health?.lastScheduledAt
        ? `آخر فحص مجدول: ${new Date(health.lastScheduledAt).toLocaleString('ar-SA',{timeZone:'Asia/Riyadh'})}`
        : 'لم يتم رصد أي فحص مجدول حتى الآن.'}</p>
      {health?.lastStartedAt && <p>آخر تشغيل ({health.lastTrigger==='manual'?'يدوي':'تلقائي'}): {new Date(health.lastStartedAt).toLocaleString('ar-SA',{timeZone:'Asia/Riyadh'})} · {health.state==='ok'?'مكتمل':health.state==='running'?'قيد التنفيذ':'فشل'}</p>}
      {health?.lastStartedAt && <p>الطلبات المفحوصة: {health.evaluated} · الرسائل المضافة: {health.queued} · الفاشلة: {health.failed} · قواعد التنبيه المفعّلة: {health.activeRules}</p>}
      {health?.error && <p className="connection-banner" role="alert">آخر خطأ: {health.error}</p>}
      <button type="button" className="secondary" disabled={readOnly||loading||saving||checking} onClick={()=>void runDueCheck()}>
        <ArrowClockwise size={18}/>{checking?'جارٍ الفحص':'فحص وإرسال التذكيرات المستحقة الآن'}
      </button>
      {checkResult && <p className="success-banner" role="status">{checkResult}</p>}
      <small>الفحص اليدوي يرسل التذكيرات المستحقة الآن فقط، ولا يكرر التذكير المُسجّل. التشغيل التلقائي يعتمد على Cron.</small>
    </div>
    <div className="marketing-sms-settings-groups">{(['inquiry','submitted'] as const).map(status=><div className="marketing-sms-settings-group" key={status}>
      <h4>{status==='inquiry'?'قيد الاستفسار':'قيد المراجعة'}</h4>
      <div className="marketing-sms-settings-pair">{rows.filter(row=>row.status===status).map(rule=><div className="marketing-sms-rule" key={rule.stage}>
        <label className="marketing-sms-active"><input type="checkbox" checked={rule.enabled} disabled={loading||saving||readOnly} onChange={event=>change(status,rule.stage,{enabled:event.target.checked})}/><strong>التذكير {rule.stage===1?'الأول':'الثاني'}</strong></label>
        <label>قناة الإرسال<select value={rule.channel} disabled={loading||saving||readOnly} onChange={event=>change(status,rule.stage,{channel:event.target.value as SmsRule['channel']})}><option value="whatsapp">واتساب (قالب مرسال)</option><option value="sms">SMS+</option></select></label>
        {rule.channel==='whatsapp' && <label>قالب الواتساب<select value={rule.templateId||''} disabled={loading||saving||readOnly} onChange={event=>change(status,rule.stage,{templateId:event.target.value||null})}><option value="">اختر القالب</option>{templates.map(template=><option key={template.id} value={template.id}>{template.display_name||template.name}</option>)}</select>{!templates.length&&<small>لا توجد قوالب مرسال. أنشئ القالب في مرسال ثم اضغط مزامنة القوالب من إعدادات CRM.</small>}</label>}
        <label>الإرسال بعد (دقيقة)<input type="number" min="1" max="10080" step="1" value={rule.minutes} disabled={loading||saving||readOnly} onChange={event=>change(status,rule.stage,{minutes:Number(event.target.value)})}/></label>
        <label>أرقام الجوال المستلمة (رقم لكل سطر)<textarea rows={3} dir="ltr" placeholder="05XXXXXXXX" value={phoneDrafts[`${status}:${rule.stage}`]??rule.phones.join('\n')} disabled={loading||saving||readOnly} onChange={event=>{setPhoneDrafts(current=>({...current,[`${status}:${rule.stage}`]:event.target.value}));setMessage('');}}/></label>
      </div>)}</div>
    </div>)}</div>
    <button type="button" className="primary" disabled={saving||loading||readOnly} onClick={()=>void save()}><FloppyDisk size={18}/>{saving?'جاري الحفظ':'حفظ إعدادات SMS+'}</button>
    <div className="marketing-sms-test" aria-label="اختبار خدمة SMS+ للتسويق">
      <h4>اختبار إرسال SMS+</h4>
      <div className="marketing-sms-test-form">
        <label htmlFor="marketing-sms-test-phone">رقم جوال الاختبار
          <input id="marketing-sms-test-phone" type="tel" inputMode="tel" autoComplete="tel" dir="ltr" placeholder="05XXXXXXXX" value={testPhone} maxLength={18} disabled={readOnly||testing} onChange={event=>{setTestPhone(event.target.value);setTestResult(null);setTestError('');}} />
        </label>
        <button type="button" className="secondary" disabled={readOnly||loading||saving||testing||!testPhone.trim()} onClick={()=>void sendTest()}><PaperPlaneTilt size={18}/>{testing?'جارٍ إرسال الاختبار':'إرسال رسالة اختبار'}</button>
      </div>
      {testError && <p className="connection-banner" role="alert">{testError}</p>}
      {testResult && <div className="success-banner" role="status">تم قبول رسالة الاختبار وإضافتها إلى قائمة SMS+ للرقم <bdi dir="ltr">{testResult.phone}</bdi>. هذا لا يؤكد وصولها للجوال؛ تحقق من استلام الرسالة فعليًا. <small dir="ltr">{testResult.documentId}</small></div>}
    </div>
  </section>;
}
