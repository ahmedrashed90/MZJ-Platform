import { useEffect, useRef, useState } from 'react';
import { ArrowClockwise, CaretDown, ChartBar, FilePdf, MagnifyingGlass, X } from '@phosphor-icons/react';
import { crmFetch } from '../api';
import { REPORT_CAMPAIGN_START, qualityLevel } from '../../../shared/marketing-unified-report';
import { representativeReportPeriod, type RepresentativeOptions, type RepresentativeReport } from '../../../shared/crm-representative-campaign-report';
import { printRepresentativeReport } from './printRepresentativeReport';
import './representativeCampaignReport.css';

const API='/api/crm/representative-campaign-report';
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const number=(n:number)=>n.toLocaleString('en-US');
const limit=30;

export function RepresentativeCampaignReport(){
  const [from,setFrom]=useState(REPORT_CAMPAIGN_START),[to,setTo]=useState(today),[agent,setAgent]=useState('');
  const [options,setOptions]=useState<RepresentativeOptions|null>(null),[selected,setSelected]=useState<string[]>([]);
  const [search,setSearch]=useState(''),[picker,setPicker]=useState(false),[error,setError]=useState('');
  const [optionsLoading,setOptionsLoading]=useState(false),[loading,setLoading]=useState(false),[report,setReport]=useState<RepresentativeReport|null>(null);
  const [retry,setRetry]=useState(0);
  const generation=useRef(0),printRef=useRef<HTMLDivElement>(null);
  const currentOptions=options?.from===from&&options?.to===to?options:null;
  const invalidate=()=>{generation.current++;setReport(null);setLoading(false);setError('');};
  useEffect(()=>{
    const controller=new AbortController();let active=true;
    setOptionsLoading(false);setOptions(null);setPicker(false);setSearch('');setError('');
    try{representativeReportPeriod(from,to,today());}catch(e){setError(e instanceof Error?e.message:'الفترة غير صحيحة');return;}
    setOptionsLoading(true);
    void crmFetch<RepresentativeOptions>(`${API}?${new URLSearchParams({mode:'options',from,to})}`,{signal:controller.signal})
      .then(data=>{if(!active)return;setOptions(data);setSelected(old=>old.filter(id=>data.campaigns.some(c=>c.id===id)));setAgent(old=>data.users.some(u=>u.id===old)?old:'');})
      .catch(e=>{if(active)setError(e instanceof Error?e.message:'تعذر تحميل الحملات');})
      .finally(()=>{if(active)setOptionsLoading(false);});
    return()=>{active=false;controller.abort();};
  },[from,to,retry]);
  useEffect(()=>()=>{generation.current++;},[]);
  const campaigns=currentOptions?.campaigns||[], visible=campaigns.filter(c=>`${c.name} ${c.detail}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const selectedCount=selected.filter(id=>campaigns.some(c=>c.id===id)).length;
  const selectedItems=campaigns.filter(c=>selected.includes(c.id));
  const allVisible=visible.length>0&&visible.every(c=>selected.includes(c.id));
  const choose=(id:string,checked:boolean)=>{invalidate();setSelected(old=>checked?[...new Set([...old,id])].slice(0,limit):old.filter(x=>x!==id));};
  const chooseVisible=()=>{invalidate();setSelected(old=>allVisible?old.filter(id=>!visible.some(c=>c.id===id)):[...new Set([...old,...visible.map(c=>c.id)])].slice(0,limit));};
  async function show(){
    if(!currentOptions||!agent||!selectedCount)return;
    const run=++generation.current;setLoading(true);setError('');setReport(null);setPicker(false);
    try{
      const targets=selected.filter(id=>campaigns.some(c=>c.id===id));
      const qs=new URLSearchParams({mode:'report',from,to,agent,targets:JSON.stringify(targets)});
      const data=await crmFetch<RepresentativeReport>(`${API}?${qs}`);if(run===generation.current)setReport(data);
    }catch(e){if(run===generation.current)setError(e instanceof Error?e.message:'تعذر عرض تقرير المندوب');}
    finally{if(run===generation.current)setLoading(false);}
  }
  return <section className="rc-report" dir="rtl" aria-label="تقرير المندوب في الحملات">
    <header className="rc-heading"><h2><ChartBar size={22} weight="duotone"/> تقرير المندوب في الحملات</h2><button type="button" className="rc-button" disabled={!report||loading} onClick={()=>{try{if(printRef.current&&report)printRepresentativeReport(printRef.current,report.agent.name);}catch(e){setError(e instanceof Error?e.message:'تعذر تصدير PDF');}}}><FilePdf size={17}/> تصدير PDF</button></header>
    <div className="rc-toolbar">
      <label><span>المندوب</span><select value={agent} disabled={!currentOptions||optionsLoading} onChange={e=>{invalidate();setAgent(e.target.value);}}><option value="">اختر المندوب</option>{currentOptions?.users.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
      <label><span>التاريخ من</span><input type="date" min={REPORT_CAMPAIGN_START} max={to||today()} value={from} onChange={e=>{invalidate();setFrom(e.target.value);}}/></label>
      <label><span>التاريخ إلى</span><input type="date" min={from||REPORT_CAMPAIGN_START} max={today()} value={to} onChange={e=>{invalidate();setTo(e.target.value);}}/></label>
      <div className="rc-filter rc-campaign-field"><span>الحملات الإعلانية</span><button type="button" className="rc-button rc-picker-button" disabled={!currentOptions||optionsLoading||!campaigns.length} aria-expanded={picker} aria-controls="rc-campaign-picker" onClick={()=>setPicker(v=>!v)}><span className="rc-picker-trigger-text"><strong>{optionsLoading?'جاري تحميل الحملات…':selectedCount?`${selectedCount} حملة مختارة`:'اختر الحملات بالاسم'}</strong><small>{campaigns.length?`${campaigns.length} حملة متاحة في الفترة المحددة`:'لا توجد حملات متاحة'}</small></span><CaretDown size={16}/></button>{selectedItems.length>0&&<div className="rc-selected-list">{selectedItems.slice(0,4).map(c=><span key={c.id} className="rc-chip"><b dir="auto">{c.name}</b><button type="button" aria-label={`إلغاء اختيار ${c.name}`} onClick={()=>choose(c.id,false)}><X size={12}/></button></span>)}{selectedItems.length>4&&<span className="rc-chip rc-chip-count">+{selectedItems.length-4}</span>}<button type="button" className="rc-link-button" onClick={()=>{invalidate();setSelected([]);}}>مسح الكل</button></div>}</div>
      <button type="button" className="rc-button rc-primary" disabled={!currentOptions||!agent||!selectedCount||loading||optionsLoading} onClick={()=>void show()}><ArrowClockwise size={17}/>{loading?'جاري التحميل…':'عرض التقرير'}</button>
    </div>
    {picker&&currentOptions&&<div className="rc-picker" id="rc-campaign-picker">
      <div className="rc-picker-tools"><label className="rc-search"><MagnifyingGlass size={17}/><input type="search" placeholder="ابحث باسم الحملة" value={search} onChange={e=>setSearch(e.target.value)} /></label><div className="rc-picker-stats"><strong>{visible.length}</strong><small>نتيجة ظاهرة</small></div><button type="button" className="rc-button" disabled={!visible.length} onClick={chooseVisible}>{allVisible?'إلغاء تحديد الظاهر':'تحديد الظاهر'}</button><button type="button" className="rc-button" disabled={!selected.length} onClick={()=>{invalidate();setSelected([]);}}>مسح التحديد</button></div>
      <div className="rc-options" role="group" aria-label="الحملات في الفترة المحددة">{visible.length?visible.map(c=><label key={c.id} className="rc-option"><input type="checkbox" checked={selected.includes(c.id)} disabled={!selected.includes(c.id)&&selected.length>=limit} onChange={e=>choose(c.id,e.target.checked)}/><span><strong dir="auto">{c.name}</strong><small>{c.detail}</small></span>{selected.includes(c.id)&&<em className="rc-option-badge">محدد</em>}</label>):<p className="rc-empty">لا توجد نتائج مطابقة.</p>}</div>
      <div className="rc-picker-footer"><small>{selectedCount} حملة محددة · {campaigns.length} حملة متاحة في الفترة</small><button type="button" className="rc-button rc-primary" onClick={()=>setPicker(false)}>تم</button></div>
    </div>}
    {error&&<p role="alert" className="rc-error">{error}{!currentOptions&&!optionsLoading&&<button type="button" className="rc-button" onClick={()=>setRetry(x=>x+1)}>إعادة المحاولة</button>}</p>}
    {!error&&!optionsLoading&&currentOptions&&!campaigns.length&&<p className="rc-empty">لا توجد حملات مرتبطة بعملاء مسجلين خلال الفترة المحددة.</p>}
    {report&&<div ref={printRef} className="rc-result">
      <header className="rc-result-header"><div><small>تقرير المندوب</small><h3>{report.agent.name}</h3><p dir="ltr">{report.from} — {report.to}</p></div><div className="rc-quality"><span>نسبة جودة المندوب</span><strong>{report.quality===null?'—':`${report.quality.toFixed(1)}%`}</strong><small>{qualityLevel(report.quality)}</small></div></header>
      <div className="rc-campaign-names"><span>الحملات</span><div>{report.campaigns.map(c=><span key={c.id} dir="auto">{c.name}</span>)}</div></div>
      <h4>الإجمالي</h4><div className="rc-totals">
        <div><span>إجمالي العملاء خلال الفترة</span><strong>{number(report.total.customers)}</strong>{report.total.other>0&&<small>أخرى: {number(report.total.other)}</small>}</div>
        <div><span>عدد العملاء - غير مؤهل</span><strong>{number(report.total.unqualified)}</strong></div>
        <div><span>عدد العملاء - مؤهل</span><strong>{number(report.total.qualified)}</strong></div>
        <div><span>عدد العملاء - تم البيع</span><strong className="rc-sold">{number(report.total.sold)}</strong></div>
      </div>
      <h4>المنصات</h4><div className="rc-table-wrap"><table className="rc-table"><thead><tr><th scope="col">المنصة</th><th scope="col">إجمالي العملاء</th><th scope="col">عدد العملاء - غير مؤهل</th><th scope="col">عدد العملاء - مؤهل</th><th scope="col">عدد العملاء - تم البيع</th></tr></thead><tbody>
        {report.platforms.length?report.platforms.map(p=><tr key={p.platform} data-platform={p.platform}><th scope="row"><span className="rc-platform-dot"/>{p.label}</th><td>{number(p.customers)}{p.other>0&&<small>أخرى: {number(p.other)}</small>}</td><td>{number(p.unqualified)}</td><td>{number(p.qualified)}</td><td className="rc-sold">{number(p.sold)}</td></tr>):<tr><td colSpan={5}>لا توجد نتائج للمندوب في الحملات والفترة المحددة.</td></tr>}
      </tbody><tfoot><tr><th scope="row">الإجمالي</th><td>{number(report.total.customers)}</td><td>{number(report.total.unqualified)}</td><td>{number(report.total.qualified)}</td><td>{number(report.total.sold)}</td></tr></tfoot></table></div>
      <p className="rc-note">نسبة جودة المندوب = تم البيع ÷ إجمالي العملاء خلال الفترة × 100. الفترة حسب تاريخ تسجيل العميل، والحالة والمندوب حسب بيانات CRM الحالية. الحالات الأخرى تدخل في الإجمالي فقط. لا يتكرر العميل بين الحملات المحددة.</p>
    </div>}
  </section>;
}
