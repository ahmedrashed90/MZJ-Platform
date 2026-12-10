import { useEffect, useState } from 'react';
import { X } from '@phosphor-icons/react';
import { marketingFetch, marketingQuery } from '../api';
import type { ReportSelection } from '../../../shared/marketing-unified-report';
import { legacyAliasKey, type LegacyCrmLink, type LegacyCrmLinksPayload } from '../../../shared/marketing-report-crm-links';
import { REPORTS_API } from './CampaignMergeDialog';

const aliasId=(l:Pick<LegacyCrmLink,'sourceKey'|'campaignName'|'carName'>)=>legacyAliasKey(l.sourceKey,l.campaignName,l.carName);
const display=(s:string,empty:string)=>s.trim()||empty;
export function ReportCrmLinksDialog({ selection, onClose, onSaved }: { selection:ReportSelection; onClose:()=>void; onSaved:()=>void }) {
  const target=selection.id;
  const [data,setData]=useState<LegacyCrmLinksPayload|null>(null);
  const [links,setLinks]=useState<LegacyCrmLink[]>([]);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [search,setSearch]=useState('');
  const [source,setSource]=useState('');
  // JSON-encoded choice distinguishes empty CRM fields from an unselected dropdown.
  const [campaign,setCampaign]=useState('');
  const [car,setCar]=useState('');
  useEffect(()=>{let alive=true;setLoading(true);setError('');
    marketingFetch<LegacyCrmLinksPayload>(REPORTS_API+marketingQuery({mode:'crm_links',target})).then(result=>{if(alive){setData(result);setLinks(result.links);}}).catch(e=>{if(alive)setError(e instanceof Error?e.message:'تعذر تحميل بيانات CRM');}).finally(()=>{if(alive)setLoading(false);});
    return ()=>{alive=false;};
  },[target]);
  const options=data?.options||[];
  const selected=new Set(links.map(aliasId));
  const sources=[...new Map(options.map(o=>[o.sourceKey,o.sourceName||o.sourceKey])).entries()];
  const sourceOptions=options.filter(o=>o.sourceKey===source);
  const campaigns=[...new Set(sourceOptions.map(o=>o.campaignName))];
  const term=search.trim().toLocaleLowerCase();
  const cars=campaign?sourceOptions.filter(o=>JSON.stringify(o.campaignName)===campaign&&(!term||`${o.campaignName} ${o.carName} ${o.sourceName}`.toLocaleLowerCase().includes(term)||aliasId(o)===car)):[];
  const chosen=cars.find(o=>aliasId(o)===car);
  const pending=links.filter(l=>l.carName===null).length;
  const count=links.reduce((sum,l)=>sum+(options.find(o=>aliasId(o)===aliasId(l))?.customers||0),0);
  function add(){if(!chosen||chosen.occupied||selected.has(aliasId(chosen)))return;
    // Replacing an ambiguous old pair with an exact selection removes only that old report rule.
    setLinks(old=>[...old.filter(l=>!(l.carName===null&&l.sourceKey===chosen.sourceKey&&l.campaignName===chosen.campaignName)),{campaignKey:'',sourceKey:chosen.sourceKey,campaignName:chosen.campaignName,carName:chosen.carName}]);setCar('');
  }
  async function save(){setBusy(true);setError('');try{
    await marketingFetch(REPORTS_API,{method:'POST',body:JSON.stringify({action:'save_crm_links',target,links})});onSaved();
  }catch(e){setError(e instanceof Error?e.message:'تعذر حفظ الربط');}finally{setBusy(false);}}
  return <div className="mr-overlay" onClick={busy?undefined:onClose}>
    <section className="mr-dialog mr-crm-dialog" role="dialog" aria-modal="true" aria-labelledby="mr-crm-links-title" onClick={e=>e.stopPropagation()}>
      <header><h2 id="mr-crm-links-title">ربط الحملات بـ CRM</h2><button type="button" className="mr-close" aria-label="إغلاق" disabled={busy} onClick={onClose}><X size={19}/></button></header>
      <div className="mr-primary-field"><small>الحملة المختارة</small><h3 dir="auto">{selection.name}</h3></div>
      <p className="mr-dialog-hint">العملاء من 1 نوفمبر 2026 حتى اليوم. اختر المصدر ثم اسم الحملة واسم السيارة كما هي في CRM. الربط للتقارير فقط، والتتبع الموثق له الأولوية.</p>
      {loading&&<p role="status" className="mr-progress">جاري تحميل بيانات CRM…</p>}
      {data&&!data.ready&&<p className="mr-alert">نفّذ ملف SQL الجديد الخاص بربط تقارير CRM أولًا.</p>}
      {data?.ready&&<>
        <div className="mr-crm-picker">
          <label><span>المصدر</span><select value={source} disabled={busy} onChange={e=>{setSource(e.target.value);setCampaign('');setCar('');setSearch('');}}><option value="">اختر المصدر</option>{sources.map(([k,n])=><option key={k} value={k}>{n}</option>)}</select></label>
          <label><span>اسم الحملة في CRM</span><select value={campaign} disabled={busy||!source} onChange={e=>{setCampaign(e.target.value);setCar('');setSearch('');}}><option value="">اختر اسم الحملة</option>{campaigns.map(c=><option key={JSON.stringify(c)} value={JSON.stringify(c)}>{display(c,'بدون اسم حملة')}</option>)}</select></label>
          <label><span>بحث باسم السيارة أو الحملة</span><input value={search} disabled={busy||!campaign} onChange={e=>setSearch(e.target.value)} placeholder="بحث في الاختيارات"/></label>
          <label><span>اسم السيارة في CRM</span><select value={car} disabled={busy||!campaign} onChange={e=>setCar(e.target.value)}><option value="">اختر اسم السيارة</option>{cars.map(o=><option key={aliasId(o)} value={aliasId(o)} disabled={o.occupied||selected.has(aliasId(o))}>{display(o.carName,'بدون اسم سيارة')} — {o.customers} عميل غير مطابق{o.occupied?' · مرتبط بتقرير آخر':selected.has(aliasId(o))?' · مضاف':''}</option>)}</select></label>
          <div className="mr-crm-preview"><span>{chosen?`${chosen.customers} عميل للربط اليدوي من أصل ${chosen.totalCustomers} في CRM`:'حدد الحقول الثلاثة لمعاينة العدد'}</span><button type="button" className="mr-primary" disabled={busy||!chosen||chosen.occupied||selected.has(aliasId(chosen))} onClick={add}>إضافة الربط</button></div>
        </div>
        {pending>0&&<p className="mr-alert">{pending} ارتباط سابق يحتاج تأكيد اسم السيارة. لا يدخل في التقرير حتى تحدد الاسم الصحيح؛ لم تُحذف هذه الروابط.</p>}
        <div className="mr-crm-saved"><h3>الارتباطات المختارة</h3>{!links.length&&<p className="mr-dialog-hint">لم تتم إضافة ارتباطات بعد.</p>}{links.map(l=>{const o=options.find(o=>aliasId(o)===aliasId(l));return <div key={aliasId(l)} className="mr-crm-chip"><div><strong dir="auto">{display(l.campaignName,'بدون اسم حملة')} — {l.carName===null?'يحتاج تأكيد اسم السيارة':display(l.carName,'بدون اسم سيارة')}</strong><small>{o?.sourceName||sources.find(([k])=>k===l.sourceKey)?.[1]||l.sourceKey} · {l.carName===null?'غير محتسب':`${o?.customers??0} عميل للربط اليدوي`}</small></div><button type="button" disabled={busy} aria-label={`إزالة ${l.campaignName}`} onClick={()=>setLinks(old=>old.filter(x=>aliasId(x)!==aliasId(l)))}><X size={16}/></button></div>;})}</div>
        <p className="mr-dialog-hint">{links.length} ارتباط · {count} عميل للربط اليدوي. لا تُكرر الأعداد مع العملاء المطابقين بالمعرفات، ولا تُوزع على الإعلانات بالتخمين.</p>
      </>}
      {error&&<p className="mr-alert" role="alert">{error}</p>}
      <footer><button type="button" disabled={busy} onClick={onClose}>إلغاء</button><button type="button" className="mr-primary" disabled={busy||loading||!data?.ready} onClick={()=>void save()}>{busy?'جاري الحفظ…':'حفظ الربط'}</button></footer>
    </section>
  </div>;
}
