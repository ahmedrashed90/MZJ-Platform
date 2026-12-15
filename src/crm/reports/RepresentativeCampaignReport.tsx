import { useEffect, useRef, useState } from 'react';
import { CaretDown, ChartBar, FilePdf, MagnifyingGlass, X } from '@phosphor-icons/react';
import { crmFetch } from '../api';
import { REPORT_CAMPAIGN_START } from '../../../shared/marketing-unified-report';
import { representativeReportPeriod, representativeGrade, type RepresentativeOptions, type RepresentativeReport, type RepresentativeStat } from '../../../shared/crm-representative-campaign-report';
import { printRepresentativeReport } from './printRepresentativeReport';
import './representativeCampaignReport.css';

const API='/api/crm/representative-campaign-report';
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const number=(n:number)=>n.toLocaleString('en-US');
const monthStart=()=>{const start=`${today().slice(0,7)}-01`;return start<REPORT_CAMPAIGN_START?REPORT_CAMPAIGN_START:start;};


function CustomerSummary({title,stat,overall=false}:{title:string;stat:RepresentativeStat;overall?:boolean}){
  return <section className={`rc-customer-summary${overall?' rc-customer-summary-overall':''}`}><h4>{title}</h4><dl>
    <div><dt>{overall?'إجمالي العملاء خلال الفترة':'إجمالي العملاء'}</dt><dd>{number(stat.customers)}</dd></div>
    <div><dt>{overall?'عدد العملاء غير مؤهل':'غير مؤهل'}</dt><dd>{number(stat.unqualified)}</dd></div>
    <div><dt>{overall?'عدد العملاء مؤهل':'مؤهل'}</dt><dd>{number(stat.qualified)}</dd></div>
    <div><dt>{overall?'عدد العملاء تم البيع':'تم البيع'}</dt><dd className="rc-sold">{number(stat.sold)}</dd>{stat.buyers!==stat.sold&&<small>{number(stat.buyers)} عميل</small>}</div>
  </dl>{stat.notContacted+stat.noAnswer>0&&<p className="rc-note">لم يتم الاتصال: {number(stat.notContacted)} — لم يتم الرد: {number(stat.noAnswer)}</p>}</section>;
}

export function RepresentativeCampaignReport(){
  const [from,setFrom]=useState(monthStart),[to,setTo]=useState(today),[agent,setAgent]=useState('');
  const [options,setOptions]=useState<RepresentativeOptions|null>(null),[selected,setSelected]=useState<string[]>([]);
  const [search,setSearch]=useState(''),[picker,setPicker]=useState(false),[error,setError]=useState('');
  const [optionsLoading,setOptionsLoading]=useState(false),[loading,setLoading]=useState(false),[report,setReport]=useState<RepresentativeReport|null>(null);
  const [retry,setRetry]=useState(0),[reportRetry,setReportRetry]=useState(0);
  const generation=useRef(0),printRef=useRef<HTMLDivElement>(null);
  const currentOptions=options?.from===from&&options?.to===to?options:null;
  const invalidate=()=>{generation.current++;setReport(null);setLoading(false);setError('');};
  useEffect(()=>{
    const controller=new AbortController();let active=true;
    setOptionsLoading(false);setOptions(null);setPicker(false);setSearch('');setError('');
    try{representativeReportPeriod(from,to,today());}catch(e){setError(e instanceof Error?e.message:'الفترة غير صحيحة');return;}
    setOptionsLoading(true);
    void crmFetch<RepresentativeOptions>(`${API}?${new URLSearchParams({mode:'options',from,to})}`,{signal:controller.signal})
      .then(data=>{if(!active)return;setOptions(data);setSelected(data.campaigns.map(c=>c.id));setAgent(old=>data.users.some(u=>u.id===old)?old:'');})
      .catch(e=>{if(active)setError(e instanceof Error?e.message:'تعذر تحميل الحملات');})
      .finally(()=>{if(active)setOptionsLoading(false);});
    return()=>{active=false;controller.abort();};
  },[from,to,retry]);
  useEffect(()=>()=>{generation.current++;},[]);
  const campaigns=currentOptions?.campaigns||[], visible=campaigns.filter(c=>`${c.name} ${c.detail}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const selectedCount=selected.filter(id=>campaigns.some(c=>c.id===id)).length;
  const selectedItems=campaigns.filter(c=>selected.includes(c.id));
  const grade=report?representativeGrade(report.quality):null;
  // KPI uses the same bands and colours as the representative quality.
  const kpiGrade=report?representativeGrade(report.kpiRate??null):null;
  const allSelected=campaigns.length>0&&selectedCount===campaigns.length;
  const allVisible=visible.length>0&&visible.every(c=>selected.includes(c.id));
  const choose=(id:string,checked:boolean)=>{invalidate();setSelected(old=>checked?[...new Set([...old,id])]:old.filter(x=>x!==id));};
  const chooseVisible=()=>{invalidate();setSelected(old=>allVisible?old.filter(id=>!visible.some(c=>c.id===id)):[...new Set([...old,...visible.map(c=>c.id)])]);};
  // Fetch only after the options for the current period have arrived. Batch
  // campaign edits until the picker closes; date and representative changes
  // refresh automatically. Abort superseded requests and ignore stale replies.
  const targets=selected.filter(id=>campaigns.some(c=>c.id===id));
  const targetQuery=currentOptions&&!optionsLoading
    ? (targets.length===campaigns.length?'all':JSON.stringify(targets)) : '';
  useEffect(()=>{
    if(!targetQuery||!agent||picker){setLoading(false);return;}
    const controller=new AbortController();
    const run=++generation.current;
    setLoading(true);setError('');setReport(null);
    const qs=new URLSearchParams({mode:'report',from,to,agent,targets:targetQuery});
    void crmFetch<RepresentativeReport>(`${API}?${qs}`,{signal:controller.signal})
      .then(data=>{if(!controller.signal.aborted&&run===generation.current)setReport(data);})
      .catch(e=>{if(!controller.signal.aborted&&run===generation.current)setError(e instanceof Error?e.message:'تعذر عرض تقرير المندوب');})
      .finally(()=>{if(!controller.signal.aborted&&run===generation.current)setLoading(false);});
    return()=>{controller.abort();generation.current++;};
  },[from,to,agent,targetQuery,picker,reportRetry]);
  return <section className="rc-report" dir="rtl" aria-label="تقرير المندوب في الحملات">
    <header className="rc-heading"><h2><ChartBar size={22} weight="duotone"/> تقرير المندوب في الحملات</h2><button type="button" className="rc-button" disabled={!report||loading} onClick={()=>{try{if(printRef.current&&report)printRepresentativeReport(printRef.current,report.agent.name);}catch(e){setError(e instanceof Error?e.message:'تعذر تصدير PDF');}}}><FilePdf size={17}/> تصدير PDF</button></header>
    <div className="rc-toolbar">
      <label><span>المندوب</span><select value={agent} disabled={!currentOptions||optionsLoading} onChange={e=>{invalidate();setAgent(e.target.value);}}><option value="">اختر المندوب</option>{currentOptions?.users.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
      <label><span>التاريخ من</span><input type="date" min={REPORT_CAMPAIGN_START} max={to||today()} value={from} onChange={e=>{invalidate();setFrom(e.target.value);}}/></label>
      <label><span>التاريخ إلى</span><input type="date" min={from||REPORT_CAMPAIGN_START} max={today()} value={to} onChange={e=>{invalidate();setTo(e.target.value);}}/></label>
      <div className="rc-filter rc-campaign-field"><span>الحملات الإعلانية</span><button type="button" className="rc-button rc-picker-button" disabled={!currentOptions||optionsLoading||!campaigns.length} aria-expanded={picker} aria-controls="rc-campaign-picker" onClick={()=>setPicker(v=>!v)}><span className="rc-picker-trigger-text"><strong>{optionsLoading?'جاري تحميل الحملات…':allSelected?'كل الحملات محددة':selectedCount?`${selectedCount} حملة مختارة`:'اختر الحملات بالاسم'}</strong><small>{campaigns.length?`${campaigns.length} حملة متاحة في الفترة المحددة`:'لا توجد حملات متاحة'}</small></span><CaretDown size={16}/></button>{selectedItems.length>0&&!allSelected&&<div className="rc-selected-list">{selectedItems.slice(0,4).map(c=><span key={c.id} className="rc-chip"><b dir="auto">{c.name}</b><button type="button" aria-label={`إلغاء اختيار ${c.name}`} onClick={()=>choose(c.id,false)}><X size={12}/></button></span>)}{selectedItems.length>4&&<span className="rc-chip rc-chip-count">+{selectedItems.length-4}</span>}<button type="button" className="rc-link-button" onClick={()=>{invalidate();setSelected([]);}}>مسح الكل</button></div>}</div>
    </div>
    {picker&&currentOptions&&<div className="rc-picker" id="rc-campaign-picker">
      <div className="rc-picker-tools"><label className="rc-search"><MagnifyingGlass size={17}/><input type="search" placeholder="ابحث باسم الحملة" value={search} onChange={e=>setSearch(e.target.value)} /></label><div className="rc-picker-stats"><strong>{visible.length}</strong><small>نتيجة ظاهرة</small></div><button type="button" className="rc-button" disabled={!visible.length} onClick={chooseVisible}>{allVisible?'إلغاء تحديد الظاهر':'تحديد الظاهر'}</button><button type="button" className="rc-button" disabled={!selected.length} onClick={()=>{invalidate();setSelected([]);}}>مسح التحديد</button></div>
      <div className="rc-options" role="group" aria-label="الحملات في الفترة المحددة">{visible.length?visible.map(c=><label key={c.id} className="rc-option"><input type="checkbox" checked={selected.includes(c.id)}  onChange={e=>choose(c.id,e.target.checked)}/><span><strong dir="auto">{c.name}</strong><small>{c.detail}</small></span>{selected.includes(c.id)&&<em className="rc-option-badge">محدد</em>}</label>):<p className="rc-empty">لا توجد نتائج مطابقة.</p>}</div>
      <div className="rc-picker-footer"><small>{selectedCount} حملة محددة · {campaigns.length} حملة متاحة في الفترة</small><button type="button" className="rc-button rc-primary" onClick={()=>setPicker(false)}>تم</button></div>
    </div>}
    {error&&<p role="alert" className="rc-error">{error}{!currentOptions&&!optionsLoading?<button type="button" className="rc-button" onClick={()=>setRetry(x=>x+1)}>إعادة المحاولة</button>:targetQuery&&agent&&!loading&&!picker?<button type="button" className="rc-button" onClick={()=>setReportRetry(x=>x+1)}>إعادة المحاولة</button>:null}</p>}
    {(optionsLoading||loading)&&<p role="status" className="rc-loading">{optionsLoading?'جاري تحميل الحملات…':'جاري إعداد تقرير المندوب…'}</p>}
    {!error&&!optionsLoading&&currentOptions&&!campaigns.length&&<p className="rc-empty">لا توجد حملات معتمدة تتداخل فترة تمويلها مع الفترة المحددة.</p>}
    {report&&<div ref={printRef} className="rc-result">
      <section className="rc-hero" aria-label="ملخص المندوب">
        <header className="rc-result-header"><div><small>تقرير المندوب</small><h3>{report.agent.name}</h3><p dir="ltr">{report.from} — {report.to}</p></div><div className="rc-result-scores"><div className={`rc-quality rc-grade rc-grade-${kpiGrade?.tone||'none'}`}><span>نسبة KPI</span><strong>{report.kpiRate==null?'—':`${report.kpiRate}%`}</strong>{kpiGrade&&<small className="rc-grade-label">{kpiGrade.label}</small>}</div><div className={`rc-quality rc-grade rc-grade-${grade?.tone||'none'}`}><span>نسبة جودة المندوب</span><strong>{report.quality===null?'—':`${report.quality.toFixed(1)}%`}</strong>{grade&&<small className="rc-grade-label">{grade.label}</small>}<small>{number(report.overallCustomers.sold)} من {number(report.salesTarget)} سيارة (الهدف الشهري 20)</small></div></div></header>
        <CustomerSummary title="الإجمالي" stat={report.overallCustomers} overall/>
      </section>
      <div className="rc-customer-summaries">
        <CustomerSummary title="عملاء خلال الفرع" stat={report.branchCustomers}/>
        <CustomerSummary title="عملاء التسويق" stat={report.marketingCustomers}/>
        <CustomerSummary title="عملاء الحملات" stat={report.campaignCustomers}/>
      </div>
      {report.details.length>0&&<h4>تفاصيل الحملات</h4>}
      {report.details.map(c=><section key={c.id} className="rc-campaign-detail">
        <header className="rc-campaign-detail-header"><div><strong dir="auto">{c.name}</strong><small>الفترة المحتسبة: {c.from} — {c.to}</small>{c.linked===false&&<small>لم تُربط الحملات الإعلانية بعد.</small>}</div><span>نسبة الجودة <b>{c.quality===null?'—':`${c.quality.toFixed(1)}%`}</b></span></header>
        <div className="rc-table-wrap"><table className="rc-table"><thead><tr><th scope="col">المنصة</th><th scope="col">إجمالي العملاء</th><th scope="col">عدد العملاء - غير مؤهل</th><th scope="col">عدد العملاء - مؤهل</th><th scope="col">عدد العملاء - تم البيع</th></tr></thead><tbody>
          {c.platforms.length?c.platforms.map(p=><tr key={p.platform} data-platform={p.platform}><th scope="row"><span className="rc-platform-dot"/>{p.label}</th><td>{number(p.customers)}</td><td>{number(p.unqualified)}</td><td>{number(p.qualified)}</td><td className="rc-sold">{number(p.sold)}</td></tr>):<tr><td colSpan={5}>لا توجد نتائج للمندوب في هذه الحملة خلال الفترة المحددة.</td></tr>}
        </tbody><tfoot><tr><th scope="row">إجمالي الحملة</th><td>{number(c.total.customers)}</td><td>{number(c.total.unqualified)}</td><td>{number(c.total.qualified)}</td><td>{number(c.total.sold)}</td></tr></tfoot></table></div>
      </section>)}
    </div>}
  </section>;
}
