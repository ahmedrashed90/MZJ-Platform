import { useEffect, useState } from 'react';
import { FloppyDisk, ArrowClockwise, PaperPlaneTilt } from '@phosphor-icons/react';
import { marketingFetch } from '../api';
import '../marketing.css';

type SmsRule = { status:'inquiry'|'submitted'; stage:1|2; enabled:boolean; minutes:number; phones:string[] };
const initial: SmsRule[] = [
  {status:'inquiry',stage:1,enabled:false,minutes:10,phones:[]},
  {status:'inquiry',stage:2,enabled:false,minutes:20,phones:[]},
  {status:'submitted',stage:1,enabled:false,minutes:10,phones:[]},
  {status:'submitted',stage:2,enabled:false,minutes:20,phones:[]},
];
export function MarketingSmsSettings({ readOnly = false }: { readOnly?:boolean }) {
  const [rows,setRows] = useState<SmsRule[]>(initial);
  const [loading,setLoading] = useState(true);
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState('');
  const [message,setMessage] = useState('');
  const [testPhone,setTestPhone] = useState('');
  const [testing,setTesting] = useState(false);
  const [testError,setTestError] = useState('');
  const [testResult,setTestResult] = useState<{phone:string;documentId:string}|null>(null);
  async function load() {
    setLoading(true);setError('');
    try { const result = await marketingFetch<{rows:SmsRule[]}>('/api/marketing/sms-settings');setRows(result.rows); }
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
    try {const result=await marketingFetch<{rows:SmsRule[]}>('/api/marketing/sms-settings',{method:'PUT',body:JSON.stringify({rows})});setRows(result.rows);setMessage('تم حفظ إعدادات SMS+ الخاصة بالتسويق');}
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
  return <section className="marketing-sms-settings" aria-label="تنبيهات SMS+ للتسويق">
    <header className="marketing-sms-settings-head"><h3>SMS+ — تنبيهات التنفيذ</h3><button type="button" className="secondary" onClick={()=>void load()} disabled={loading||saving}><ArrowClockwise size={18}/>تحديث</button></header>
    {error && <p className="connection-banner" role="alert">{error}</p>}{message && <p className="success-banner">{message}</p>}
    <p className="marketing-sms-settings-intro">يبدأ العداد من لحظة إرسال الاستفسار أو تسليم المطلوب للمراجعة. لا يُرسل تذكير إذا تم الرد أو اتخاذ قرار المراجعة. الرسائل تُضاف إلى SMS+ تلقائيًا من السيرفر.</p>
    <div className="marketing-sms-settings-groups">{(['inquiry','submitted'] as const).map(status=><div className="marketing-sms-settings-group" key={status}>
      <h4>{status==='inquiry'?'قيد الاستفسار':'قيد المراجعة'}</h4>
      <div className="marketing-sms-settings-pair">{rows.filter(row=>row.status===status).map(rule=><div className="marketing-sms-rule" key={rule.stage}>
        <label className="marketing-sms-active"><input type="checkbox" checked={rule.enabled} disabled={loading||saving||readOnly} onChange={event=>change(status,rule.stage,{enabled:event.target.checked})}/><strong>التذكير {rule.stage===1?'الأول':'الثاني'}</strong></label>
        <label>الإرسال بعد (دقيقة)<input type="number" min="1" max="10080" step="1" value={rule.minutes} disabled={loading||saving||readOnly} onChange={event=>change(status,rule.stage,{minutes:Number(event.target.value)})}/></label>
        <label>أرقام الجوال المستلمة (رقم لكل سطر)<textarea rows={3} dir="ltr" placeholder="05XXXXXXXX" value={rule.phones.join('\n')} disabled={loading||saving||readOnly} onChange={event=>change(status,rule.stage,{phones:event.target.value.split(/[\n,;، ]+/).filter(Boolean)})}/></label>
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
