import { useState } from 'react';
import { ArrowsLeftRight, CheckCircle, MagnifyingGlass, X } from '@phosphor-icons/react';
import { useNavigate } from 'react-router-dom';
import { crmFetch, queryString,formatDate } from '../api';
import './crm-contact-merge.css';

type RecordData = { id:string; display_name?:string; primary_phone?:string; primary_phone_normalized?:string; leads_count:number; conversations_count:number; requests:Array<{status:string;state:string;date:string}>;leads:Array<{note?:string;status?:string;phone?:string;source?:string;date?:string}> };
type MergePreview = { reapply?:boolean;oldPhone:string;newPhone:string;oldContact:RecordData;newContact:RecordData};
export function CrmContactMergeDialog({onClose,onUpdated}:{onClose:()=>void;onUpdated:()=>void}) {
  const navigate=useNavigate();
  const [oldPhone,setOldPhone]=useState('');const [newPhone,setNewPhone]=useState('');
  const [preview,setPreview]=useState<MergePreview|null>(null);const [primary,setPrimary]=useState('');const [note,setNote]=useState('');
  const [busy,setBusy]=useState(false);const [error,setError]=useState('');
  const [result,setResult]=useState<{contactId:string;primaryPhone:string;phones:string[];statusMigrated?:{from:string;to:string}|null}|null>(null);
  async function loadPreview() {
    setBusy(true);setError('');setPreview(null);setResult(null);
    try{const response=await crmFetch<MergePreview>(`/api/crm/merge-contacts${queryString({oldPhone,newPhone})}`);setPreview(response);setPrimary(response.newPhone);}
    catch(error){setError(error instanceof Error?error.message:'تعذر العثور على السجلين');}
    finally{setBusy(false);}
  }
  async function confirmMerge() {
    if(!preview||!primary)return;
    if(!window.confirm('تأكيد ربط السجلين في ملف واحد؟ حالة السجل القديم ستنتقل للسجل الأساسي، ويُسجَّل تغيّر الرقم والحالة في سجل الحركات مع الحفاظ على التاريخ.'))return;
    setBusy(true);setError('');
    try{const response=await crmFetch<{contactId:string;primaryPhone:string;phones:string[];statusMigrated?:{from:string;to:string}|null}>('/api/crm/merge-contacts',{method:'POST',body:JSON.stringify({oldPhone:preview.oldPhone,newPhone:preview.newPhone,primaryPhone:primary,note,confirm:true})});setResult(response);setPreview(null);onUpdated();}
    catch(error){setError(error instanceof Error?error.message:'تعذر دمج السجلين');}
    finally{setBusy(false);}
  }
  function showContact(contact:RecordData,label:string){return <section className="crm-merge-contact" key={contact.id}><header><strong>{label}</strong><b dir="ltr">{contact.primary_phone || contact.primary_phone_normalized}</b></header><h3>{contact.display_name || 'عميل'}</h3><div className="crm-merge-counts"><span>ملفات CRM: {contact.leads_count}</span><span>المحادثات: {contact.conversations_count}</span><span>طلبات الخدمة: {contact.requests.length}</span></div><h4>سجل حالات الطلبات</h4><div className="crm-merge-timeline">{contact.requests.map((entry,index)=><div key={index}><b>{entry.status}</b><span>{entry.state==='open'?'مفتوح':'مغلق'}</span><small>{formatDate(entry.date)}</small></div>)}{!contact.requests.length&&<p>لا توجد طلبات مرتبطة</p>}</div><h4>البيانات والملاحظات</h4><div className="crm-merge-timeline">{contact.leads.map((entry,index)=><div key={index}><b>{entry.status||'—'}</b><span dir="ltr">{entry.phone}</span><small>{entry.note||'بدون ملاحظات'}</small></div>)}</div></section>}
  return <div className="crm-modal-backdrop crm-merge-backdrop" onMouseDown={onClose} role="presentation"><div className="crm-modal-card crm-merge-dialog" role="dialog" aria-modal="true" aria-label="تحديث بيانات العميل ودمج السجلات" onMouseDown={event=>event.stopPropagation()}>
    <header><div><h2><ArrowsLeftRight size={23}/> تحديث بيانات العميل — دمج السجلات</h2><p>ربط رقمَي الجوال بملف واحد، مع الحفاظ على كل الطلبات والحالات والملاحظات دون حذف.</p></div><button className="crm-icon-button" type="button" onClick={onClose} aria-label="إغلاق"><X size={20}/></button></header>
    {error&&<div className="crm-alert error" role="alert">{error}</div>}
    {result?<section className="crm-merge-success"><CheckCircle size={30}/><h3>تم توحيد ملف العميل بنجاح</h3><p>الرقم الأساسي: <b dir="ltr">{result.primaryPhone}</b></p>{result.statusMigrated&&<p>تم ترحيل الحالة: <b>{result.statusMigrated.from||'—'}</b> ← <b>{result.statusMigrated.to}</b></p>}<p>الأرقام المرتبطة: <b dir="ltr">{result.phones.join(' — ')}</b></p><button type="button" className="crm-primary-button" onClick={()=>{onClose();navigate(`/crm/contacts?contact=${result.contactId}`);}}>عرض الملف الموحد في جهات الاتصال</button></section>:<>
      <div className="crm-merge-search"><label>رقم الجوال القديم<input dir="ltr" inputMode="tel" value={oldPhone} disabled={busy||!!preview} placeholder="0508821819" onChange={event=>setOldPhone(event.target.value)}/></label><label>رقم الجوال الجديد من NextERP<input dir="ltr" inputMode="tel" value={newPhone} disabled={busy||!!preview} placeholder="0508821811" onChange={event=>setNewPhone(event.target.value)}/></label>{preview?<button type="button" className="crm-secondary-button" onClick={()=>{setPreview(null);setError('');}}>تغيير الأرقام</button>:<button type="button" className="crm-primary-button" disabled={busy||!oldPhone.trim()||!newPhone.trim()} onClick={()=>void loadPreview()}><MagnifyingGlass size={17}/>{busy?'جاري البحث':'عرض السجلين'}</button>}</div>
      {preview&&<>{preview.reapply&&<div className="crm-alert" role="status">هذان الرقمان مدموجان من قبل. التأكيد سيعيد ترحيل حالة الرقم القديم للسجل الأساسي ويسجّل الرقم والحالة في سجل الحركات دون تغيير الدمج نفسه.</div>}<div className="crm-merge-comparison">{showContact(preview.oldContact,'السجل القديم — CRM')}{showContact(preview.newContact,'السجل الجديد — NextERP')}</div><div className="crm-merge-final"><h3>اختيار رقم الجوال الأساسي الصحيح</h3><div className="crm-merge-choices">{[preview.oldPhone,preview.newPhone].map(phone=><label key={phone}><input type="radio" name="crm-merge-primary" checked={primary===phone} onChange={()=>setPrimary(phone)}/><span dir="ltr">{phone}</span></label>)}</div><label>ملاحظة الدمج (اختياري)<textarea rows={2} value={note} maxLength={1000} onChange={event=>setNote(event.target.value)} placeholder="سبب ربط السجلين"/></label><div className="crm-merge-actions"><button type="button" className="crm-secondary-button" onClick={onClose}>إلغاء</button><button type="button" className="crm-primary-button" disabled={busy||!primary} onClick={()=>void confirmMerge()}><ArrowsLeftRight size={18}/>{busy?'جاري الدمج':'تأكيد دمج السجلين'}</button></div></div></>}
    </>}
  </div></div>;
}
