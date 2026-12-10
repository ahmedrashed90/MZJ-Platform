import { useEffect, useMemo, useState } from 'react';
import { X, CaretDown, MagnifyingGlass } from '@phosphor-icons/react';
import { marketingFetch, marketingQuery } from '../api';
import type { ReportSelection } from '../../../shared/marketing-unified-report';
import type { LegacyCrmLink, LegacyCrmLinksPayload } from '../../../shared/marketing-report-crm-links';
import { applyCrmSelection, crmChoiceGroups, crmFieldName, crmLinkId, crmSavedGroups, crmSelectionPreview, type CrmLinkMode } from '../../../shared/marketing-report-crm-selection';
import { REPORTS_API } from './CampaignMergeDialog';

const modes: {id:CrmLinkMode;label:string;hint:string}[]=[
  {id:'campaign',label:'باسم الحملة',hint:'اختر أسماء الحملات، وستضاف أسماء السيارات المطابقة والمتاحة تحت كل اسم.'},
  {id:'car',label:'باسم السيارة',hint:'اختر أسماء السيارات، وستضاف كل أسماء الحملات المطابقة والمتاحة تحت كل اسم.'},
  {id:'exact',label:'ربط دقيق',hint:'اختر كل تطابق مستقل بين اسم الحملة واسم السيارة.'},
];
const fmt=(n:number)=>n.toLocaleString('en-US');
export function ReportCrmLinksDialog({ selection, onClose, onSaved }: { selection:ReportSelection; onClose:()=>void; onSaved:()=>void }) {
  const target=selection.id;
  const [data,setData]=useState<LegacyCrmLinksPayload|null>(null);
  const [links,setLinks]=useState<LegacyCrmLink[]>([]);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [search,setSearch]=useState('');
  const [source,setSource]=useState('');
  const [mode,setMode]=useState<CrmLinkMode>('car');
  const [chosen,setChosen]=useState<Set<string>>(new Set());
  const [confirmPending,setConfirmPending]=useState(false);
  const [reviewCampaign,setReviewCampaign]=useState<string|null>(null);
  const [savedSearch,setSavedSearch]=useState('');
  useEffect(()=>{let alive=true;setLoading(true);setError('');
    marketingFetch<LegacyCrmLinksPayload>(REPORTS_API+marketingQuery({mode:'crm_links',target})).then(result=>{if(alive){setData(result);setLinks(result.links);}}).catch(e=>{if(alive)setError(e instanceof Error?e.message:'تعذر تحميل بيانات CRM');}).finally(()=>{if(alive)setLoading(false);});
    return ()=>{alive=false;};
  },[target]);
  const options=useMemo(()=>data?.options||[],[data]);
  const byId=useMemo(()=>new Map(options.map(o=>[crmLinkId(o),o])),[options]);
  const sources=useMemo(()=>[...new Map([...links.map(l=>[l.sourceKey,l.sourceKey] as const),...options.map(o=>[o.sourceKey,o.sourceName||o.sourceKey] as const)]).entries()].sort((a,b)=>a[1].localeCompare(b[1],'ar')),[options,links]);
  const sourceLabel=(key:string)=>sources.find(([k])=>k===key)?.[1]||key;
  const groups=useMemo(()=>crmChoiceGroups(options,links,source,mode),[options,links,source,mode]);
  const term=search.trim().toLocaleLowerCase();
  const visible=groups.filter(g=>(reviewCampaign===null||g.options.some(o=>o.campaignName===reviewCampaign))&&(!term||`${g.label} ${g.detail}`.toLocaleLowerCase().includes(term)));
  const selectable=visible.filter(g=>g.available.length||g.canReview);
  const preview=useMemo(()=>crmSelectionPreview(groups,chosen,links),[groups,chosen,links]);
  const pending=links.filter(l=>l.carName===null);
  const saved=useMemo(()=>crmSavedGroups(links,options),[links,options]);
  const count=saved.reduce((n,g)=>n+g.customers,0);
  const savedTerm=savedSearch.trim().toLocaleLowerCase();
  const shownSaved=saved.filter(g=>!savedTerm||`${g.sourceName} ${g.carName} ${g.links.map(l=>l.campaignName).join(' ')}`.toLocaleLowerCase().includes(savedTerm));
  const allVisible=selectable.length>0&&selectable.every(g=>chosen.has(g.id));
  function resetChoice(){setChosen(new Set());setConfirmPending(false);setSearch('');setReviewCampaign(null);}
  function toggle(id:string){setChosen(old=>{const next=new Set(old);if(next.has(id))next.delete(id);else next.add(id);return next;});setConfirmPending(false);}
  function toggleAll(){setChosen(old=>{const next=new Set(old);for(const g of selectable)allVisible?next.delete(g.id):next.add(g.id);return next;});setConfirmPending(false);}
  function review(l:LegacyCrmLink){setSource(l.sourceKey);setMode('exact');resetChoice();setReviewCampaign(l.campaignName);document.getElementById('mr-crm-picker')?.scrollIntoView({block:'nearest'});}
  function add(){
    if(!preview.options.length&&!(confirmPending&&preview.pending.length))return;
    const next=applyCrmSelection(links,preview,confirmPending);
    if(next.length>500){setError('الحد الأقصى 500 ارتباط دقيق للتقرير الواحد. قلّل الاختيارات الجديدة.');return;}
    setLinks(next);setChosen(new Set());setConfirmPending(false);setError('');
  }
  function remove(l:LegacyCrmLink){setLinks(old=>old.filter(x=>crmLinkId(x)!==crmLinkId(l)));setChosen(new Set());setConfirmPending(false);}
  async function save(){setBusy(true);setError('');try{
    await marketingFetch(REPORTS_API,{method:'POST',body:JSON.stringify({action:'save_crm_links',target,links})});onSaved();
  }catch(e){setError(e instanceof Error?e.message:'تعذر حفظ الربط');}finally{setBusy(false);}}
  return <div className="mr-overlay" onClick={busy?undefined:onClose}>
    <section className="mr-dialog mr-crm-dialog" role="dialog" aria-modal="true" aria-labelledby="mr-crm-links-title" onClick={e=>e.stopPropagation()}>
      <header><h2 id="mr-crm-links-title">ربط الحملات بـ CRM</h2><button type="button" className="mr-close" aria-label="إغلاق" disabled={busy} onClick={onClose}><X size={19}/></button></header>
      <div className="mr-primary-field"><small>الحملة المختارة</small><h3 dir="auto">{selection.name}</h3></div>
      <p className="mr-dialog-hint">العملاء داخل فترة التمويل ({selection.from} — {selection.to}) ومن 1 نوفمبر 2026 فصاعدًا. الربط للتقارير فقط؛ التتبع الموثق له الأولوية. الاختيار الجماعي يحفظ التطابقات الدقيقة المعروضة فقط، ولا يغير البيانات أو يضيف أسماء مستقبلية تلقائيًا.</p>
      {loading&&<p role="status" className="mr-progress">جاري تحميل بيانات CRM…</p>}
      {data&&!data.ready&&<p className="mr-alert">تهيئة ربط تقارير CRM غير مكتملة. نفّذ ملف SQL الخاص بربط نوفمبر.</p>}
      {data?.ready&&<>
        <div className="mr-crm-picker" id="mr-crm-picker">
          <label><span>المصدر</span><select value={source} disabled={busy} onChange={e=>{setSource(e.target.value);resetChoice();}}><option value="">اختر المصدر</option>{sources.map(([k,n])=><option key={k} value={k}>{n}</option>)}</select></label>
          <label><span>طريقة الربط</span><select value={mode} disabled={busy} onChange={e=>{setMode(e.target.value as CrmLinkMode);resetChoice();}}>{modes.map(m=><option key={m.id} value={m.id}>{m.label}</option>)}</select></label>
          <p className="mr-dialog-hint mr-crm-wide">{modes.find(m=>m.id===mode)?.hint}</p>
          {source&&<>
            {reviewCampaign!==null&&<div className="mr-crm-wide mr-crm-review"><span>مراجعة ارتباط سابق: <b dir="auto">{crmFieldName(reviewCampaign,'بدون اسم حملة')}</b></span><button type="button" disabled={busy} onClick={resetChoice}>عرض الكل</button></div>}
            <div className="mr-crm-wide mr-crm-tools"><label className="mr-crm-search"><span><MagnifyingGlass size={14}/> بحث في الاختيارات</span><input value={search} disabled={busy} onChange={e=>setSearch(e.target.value)} placeholder={mode==='car'?'اسم السيارة في CRM':mode==='campaign'?'اسم الحملة في CRM':'اسم الحملة أو السيارة'}/></label><button type="button" disabled={busy||!selectable.length} onClick={toggleAll}>{allVisible?'إلغاء تحديد الظاهر':'تحديد كل المتاح الظاهر'}</button></div>
            <div className="mr-crm-wide mr-crm-choice-list" role="group" aria-label="اختيارات الربط">
              {!visible.length&&<p className="mr-dialog-hint mr-crm-empty">لا توجد اختيارات مطابقة.</p>}
              {visible.map(g=><div className="mr-crm-option" key={g.id}>
                <label className="mr-crm-check"><input type="checkbox" checked={chosen.has(g.id)} disabled={busy||(!g.available.length&&!g.canReview)} onChange={()=>toggle(g.id)}/><span><strong dir="auto">{g.label}</strong>{g.detail&&<small dir="auto">{g.detail}</small>}<small>{fmt(g.options.length)} تطابق · {fmt(g.saved)} مضاف{g.occupied>0?` · ${fmt(g.occupied)} مرتبط بتقرير آخر (مستبعد)`:''}</small></span><b className="mr-crm-number">+{fmt(g.customers)} <small>عميل</small></b></label>
                {mode!=='exact'&&<details className="mr-crm-choice-details"><summary>عرض التطابقات ({fmt(g.options.length)})</summary><div className="mr-crm-mini-table">{g.options.map(o=><div key={crmLinkId(o)}><span dir="auto">{mode==='car'?crmFieldName(o.campaignName,'بدون اسم حملة'):crmFieldName(o.carName,'بدون اسم سيارة')}</span><small>{o.occupied?'مرتبط بتقرير آخر':links.some(l=>crmLinkId(l)===crmLinkId(o))?'مضاف':`${fmt(o.customers)} عميل`}</small></div>)}</div></details>}
              </div>)}
            </div>
          </>}
          <div className="mr-crm-preview"><div><strong>{fmt(preview.options.length)} ارتباط جديد · {fmt(preview.customers)} عميل إضافي</strong><small>من {fmt(preview.totalCustomers)} سجل في CRM ضمن الاختيارات الجديدة. الموجود بالفعل مستبعد من الإضافة.</small></div><button type="button" className="mr-primary" disabled={busy||(!preview.options.length&&!(confirmPending&&preview.pending.length))} onClick={add}>إضافة الاختيارات</button></div>
          {preview.pending.length>0&&<label className="mr-crm-wide mr-crm-confirm"><input type="checkbox" checked={confirmPending} disabled={busy} onChange={e=>setConfirmPending(e.target.checked)}/><span>تأكيد {fmt(preview.pending.length)} ارتباط سابق معلّق واستبداله بالتطابقات الدقيقة المختارة فقط.<small>لن يُضاف أي اسم آخر: {preview.pending.map(l=>crmFieldName(l.campaignName,'بدون اسم حملة')).join('، ')}</small></span></label>}
        </div>
        <div className="mr-crm-saved">
          <div className="mr-crm-saved-heading"><h3>الارتباطات المختارة</h3><span>{fmt(links.length)} ارتباط · {fmt(count)} عميل للربط اليدوي</span></div>
          {pending.length>0&&<div className="mr-crm-pending"><h4>{fmt(pending.length)} ارتباط سابق يحتاج تأكيد</h4><p className="mr-dialog-hint">محفوظة وغير محتسبة حتى تختار أسماء السيارات الصحيحة.</p>{pending.map(l=><div key={crmLinkId(l)} className="mr-crm-pending-row"><div><strong dir="auto">{crmFieldName(l.campaignName,'بدون اسم حملة')}</strong><small>{sourceLabel(l.sourceKey)}</small></div><button type="button" disabled={busy} onClick={()=>review(l)}>مراجعة</button><button type="button" disabled={busy} aria-label={`إزالة ${l.campaignName}`} onClick={()=>remove(l)}><X size={15}/></button></div>)}</div>}
          {saved.length>0&&<label className="mr-crm-saved-search"><span>بحث في الارتباطات المحفوظة والمختارة</span><input value={savedSearch} onChange={e=>setSavedSearch(e.target.value)} placeholder="المصدر أو اسم الحملة أو السيارة"/></label>}
          {!links.length&&<p className="mr-dialog-hint">لم تتم إضافة ارتباطات بعد.</p>}
          {saved.length>0&&!shownSaved.length&&<p className="mr-dialog-hint">لا توجد ارتباطات مطابقة للبحث.</p>}
          {shownSaved.length>0&&<div className="mr-crm-saved-table"><div className="mr-crm-group-head"><span>المصدر / اسم السيارة في CRM</span><span>الارتباطات</span><span>العملاء</span><span>التفاصيل</span></div>{shownSaved.map(g=><details key={g.id} className="mr-crm-group"><summary className="mr-crm-group-head"><span className="mr-crm-group-name"><small>{g.sourceName}</small><strong dir="auto">{crmFieldName(g.carName,'بدون اسم سيارة')}</strong></span><b>{fmt(g.links.length)}</b><b>{fmt(g.customers)}</b><span className="mr-crm-group-action"><CaretDown size={16}/></span></summary><div className="mr-crm-saved-rows"><table><thead><tr><th>اسم الحملة في CRM</th><th>العملاء</th><th>إزالة</th></tr></thead><tbody>{g.links.map(l=>{const o=byId.get(crmLinkId(l));return <tr key={crmLinkId(l)}><td><span dir="auto">{crmFieldName(l.campaignName,'بدون اسم حملة')}</span></td><td>{o?fmt(o.customers):'—'}</td><td><button type="button" disabled={busy} aria-label={`إزالة ${l.campaignName}`} onClick={()=>remove(l)}><X size={15}/></button></td></tr>;})}</tbody></table>{g.unavailable>0&&<p className="mr-dialog-hint">{fmt(g.unavailable)} ارتباط محفوظ بلا سجلات متاحة حاليًا.</p>}</div></details>)}</div>}
          <p className="mr-dialog-hint">التجميع للعرض فقط، ولا يحذف أو يوسع أي ارتباط. لا تُكرر الأعداد مع العملاء المطابقين بالمعرفات، ولا تُوزع على الإعلانات بالتخمين.</p>
        </div>
      </>}
      {error&&<p className="mr-alert" role="alert">{error}</p>}
      <footer><span className="mr-dialog-hint">{chosen.size?'أضف الاختيارات أولًا قبل حفظ الربط.':'حفظ الربط يحفظ التغييرات في التقارير فقط.'}</span><button type="button" disabled={busy} onClick={onClose}>إلغاء</button><button type="button" className="mr-primary" disabled={busy||loading||!data?.ready||chosen.size>0} onClick={()=>void save()}>{busy?'جاري الحفظ…':'حفظ الربط'}</button></footer>
    </section>
  </div>;
}
