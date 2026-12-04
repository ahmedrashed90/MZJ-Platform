import { useEffect, useMemo, useState } from 'react';
import { ChartBar, FilePdf, ArrowClockwise } from '@phosphor-icons/react';
import { marketingFetch } from '../api';
import { PlanReport } from '../workflow/PlanReport';
import { printCampaignInsightsPdf } from '../reporting/campaignInsightsPdf';
import { countText, moneyText, percentText, qualityLabel, platformText, type CampaignOption, type CampaignInsightReport } from '../reporting/campaignInsightsTypes';
import '../reporting/campaignInsights.css';

const dateNow = () => new Date().toLocaleDateString('en-CA', {timeZone:'Asia/Riyadh'});
export function MarketingCampaignReportsPage() {
  const [from,setFrom] = useState(() => `${dateNow().slice(0,7)}-01`);
  const [to,setTo] = useState(dateNow);
  const [options,setOptions] = useState<CampaignOption[]>([]);
  const [selected,setSelected] = useState<string[]>([]);
  const [kind,setKind] = useState<'initial'|'final'>('initial');
  const [report,setReport] = useState<CampaignInsightReport|null>(null);
  const [planModal,setPlanModal] = useState('');
  const [loading,setLoading] = useState(false);
  const [error,setError] = useState('');
  const [optionsError,setOptionsError] = useState('');
  useEffect(()=>{
    let active=true;
    void marketingFetch<{campaigns:CampaignOption[]}>('/api/campaign-insights?view=marketing&mode=options')
      .then(payload=>{if(active)setOptions(payload.campaigns)}).catch(err=>{if(active)setOptionsError(String(err?.message||err))});
    return ()=>{active=false};
  },[]);
  const selectedNames=useMemo(()=>options.filter(x=>selected.includes(x.id)).map(x=>x.name),[options,selected]);
  async function load(which: 'initial'|'final'=kind) {
    setKind(which);setError('');setReport(null);
    if(!selected.length){setError('اختر حملة واحدة على الأقل');return}
    if(!from||!to||from>to){setError('حدد فترة زمنية صحيحة');return}
    setLoading(true);
    try {
      const query=new URLSearchParams({view:'marketing',mode:which,ids:selected.join(','),from,to});
      const data=await marketingFetch<CampaignInsightReport>(`/api/campaign-insights?${query}`);
      setReport(data);
    } catch(err){setError(err instanceof Error?err.message:'تعذر تحميل التقرير')}
    finally{setLoading(false)}
  }
  return <div className="mzj-ci" dir="rtl">
    <header className="ci-head"><div><h1><ChartBar size={26} weight="duotone"/> تقارير الحملات</h1><p>التقرير الأولي والتقرير النهائي للحملات — بيانات مخططة ونتائج موثّقة</p></div></header>
    <section className="ci-panel ci-filters">
      <div className="ci-picker"><label>الحملة أو الحملات</label><details><summary>{selectedNames.length?selectedNames.join('، '):'اختر حملة أو أكثر'} ({selected.length})</summary><div className="options"><label><input type="checkbox" checked={selected.length===options.length&&options.length>0} onChange={ev=>setSelected(ev.target.checked?options.map(x=>x.id):[])} />تحديد الكل</label>{options.map(option=><label key={option.id}><input type="checkbox" checked={selected.includes(option.id)} onChange={ev=>setSelected(old=>ev.target.checked?[...old,option.id]:old.filter(id=>id!==option.id))}/>{option.planNo} — {option.name}</label>)}</div></details></div>
      <label>من تاريخ<input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label>
      <label>إلى تاريخ<input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label>
      <button type="button" className="primary" disabled={loading} onClick={()=>void load()}><ArrowClockwise size={17}/> {loading?'جاري التحميل':'عرض التقرير'}</button>
      <button type="button" disabled={!report||loading} onClick={()=>{if(report)try{printCampaignInsightsPdf(report,kind)}catch(err){setError(err instanceof Error?err.message:'تعذر التصدير')}}}><FilePdf size={17}/> تصدير PDF</button>
    </section>
    <nav className="ci-tabs" aria-label="نوع التقرير"><button className={kind==='initial'?'active':''} onClick={()=>void load('initial')} disabled={loading}>التقرير الأولي</button><button className={kind==='final'?'active':''} onClick={()=>void load('final')} disabled={loading}>التقرير النهائي</button></nav>
    {optionsError?<div className="ci-error">{optionsError}</div>:null}
    {error?<div className="ci-error">{error}</div>:null}
    {loading?<div className="ci-panel">جاري قراءة بيانات الحملات...</div>:null}
    {report?<>
      <section className="ci-kpis" aria-label="ملخص الحملة">
        {(kind==='initial'?[
          ['الميزانية المخططة',moneyText(report.plannedBudget)],['عدد المنتجات',countText(report.products.length)],['الحملات المختارة',countText(report.plans.length)],
        ]:[
          ['قيمة الحملة الفعلية',moneyText(report.spend)],['الميزانية المخططة',moneyText(report.plannedBudget)],
          ['عدد المنتجات',countText(report.products.length)],['إجمالي العملاء',countText(report.crm?.leads)],
          ['متوسط تكلفة الليد',moneyText(report.costPerLead)],['التفاعل',countText(report.interactions)],
          ['غير مؤهل',countText(report.crm?.unqualified)],['مؤهل',countText(report.crm?.qualified)],
          ['تم البيع',countText(report.crm?.sold)],['نسبة جودة الحملة',percentText(report.quality)],
        ]).map(([title,value])=><article className="ci-kpi" key={title}><span>{title}</span><strong>{value}</strong>{title==='نسبة جودة الحملة'?<small>{qualityLabel(report.quality)}</small>:null}</article>)}
      </section>
      <section className="ci-panel"><div className="ci-head"><h2>الحملات المختارة</h2><span className="ci-muted">التقرير الأولي الكامل متاح لكل حملة</span></div><div className="ci-table-wrap"><table><thead><tr><th>رقم الحملة</th><th>الاسم</th><th>عدد المنتجات</th><th>الميزانية المخططة</th><th>من</th><th>إلى</th><th>التقرير الأساسي</th></tr></thead><tbody>{report.plans.map(p=><tr key={p.id}><td>{p.planNo}</td><td>{p.name}</td><td>{countText(p.productCount)}</td><td>{moneyText(p.plannedBudget)}</td><td>{p.from||'—'}</td><td>{p.to||'—'}</td><td><button onClick={()=>setPlanModal(p.id)}>فتح التقرير الأولي</button></td></tr>)}</tbody></table></div></section>
      {kind==='final'?<section className="ci-panel"><h2>نتائج العملاء حسب المنصة</h2><p className="ci-muted">العملاء المنسوبون برقم حملة موثّق فقط؛ لا يتم تخمين المطابقة بالاسم.</p><div className="ci-table-wrap"><table><thead><tr><th>المنصة</th><th>العملاء</th><th>غير مؤهل</th><th>مؤهل</th><th>تم البيع</th><th>الجودة</th></tr></thead><tbody>{(report.byPlatform||[]).map(r=><tr key={r.platform}><td>{platformText(r.platform)}</td><td>{countText(r.leads)}</td><td>{countText(r.unqualified)}</td><td>{countText(r.qualified)}</td><td>{countText(r.sold)}</td><td>{percentText(r.quality)}</td></tr>)}</tbody></table></div></section>:null}
      <section className="ci-panel"><h2>تفاصيل الحملة حسب المنتج</h2><p className="ci-muted">تاريخ تمويل المنتج المسجل في الاستراتيجية، وليس بالضرورة تاريخ الإعلان الفعلي. الأرقام غير المنسوبة تظهر بشرطة.</p><div className="ci-table-wrap"><table><thead><tr><th>الحملة</th><th>المنتج</th><th>تاريخ التمويل</th><th>الميزانية</th>{kind==='final'?<><th>المصروف الفعلي</th><th>عدد العملاء</th><th>تكلفة الليد</th><th>التفاعل</th><th>غير مؤهل</th><th>مؤهل</th><th>تم البيع</th></>:null}</tr></thead><tbody>{report.products.map(p=><tr key={`${p.planId}-${p.productId}`}><td>{report.plans.find(v=>v.id===p.planId)?.name||'—'}</td><td>{p.name}</td><td>{p.fundingOn||'غير مسجل'}</td><td>{moneyText(p.plannedBudget)}</td>{kind==='final'?<><td>{moneyText(p.spend)}</td><td>{countText(p.leads)}</td><td>{moneyText(p.costPerLead)}</td><td>{countText(p.interactions)}</td><td>{countText(p.unqualified)}</td><td>{countText(p.qualified)}</td><td>{countText(p.sold)}</td></>:null}</tr>)}</tbody></table></div></section>
      {kind==='final' && (report.spend!==null || report.crm?.leads!=null)?<section className="ci-panel">
        <h2>نتائج الحملة غير المنسوبة للمنتجات</h2>
        <p>حتى تتوفر هوية الإعلان المرتبط بكل منتج، تظل نتائج الحملات الإعلانية مجمعة ولا تُقسّم بالتخمين.</p>
        <div className="ci-kpis" style={{marginTop:12}}>
          <div className="ci-kpi"><span>المصروف غير المنسوب</span><strong>{moneyText(report.spend)}</strong></div>
          <div className="ci-kpi"><span>العملاء غير المنسوبين لمنتج</span><strong>{countText(report.crm?.leads)}</strong></div>
          <div className="ci-kpi"><span>التفاعل غير المنسوب</span><strong>{countText(report.interactions)}</strong></div>
        </div>
      </section>:null}
      {report.warnings.map((warning,i)=><div className="ci-alert" key={i}>{warning}</div>)}
    </>:null}
    {planModal?<PlanReport id={planModal} onClose={()=>setPlanModal('')}/>:null}
  </div>;
}
