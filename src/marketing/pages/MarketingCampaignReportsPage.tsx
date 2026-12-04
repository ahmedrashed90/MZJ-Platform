import { useEffect, useMemo, useState } from 'react';
import { ChartBar, FilePdf, ArrowClockwise } from '@phosphor-icons/react';
import { marketingFetch } from '../api';
import { PlanReport } from '../workflow/PlanReport';
import { printCampaignInsightsPdf } from '../reporting/campaignInsightsPdf';
import { countText, moneyText, percentText, qualityLabel, platformText, type CampaignOption, type CampaignInsightReport } from '../reporting/campaignInsightsTypes';
import '../reporting/campaignInsights.css';

export function MarketingCampaignReportsPage() {
  const [options,setOptions] = useState<CampaignOption[]>([]);
  const [campaignSearch,setCampaignSearch]=useState('');
  const [selected,setSelected] = useState<string[]>([]);
  const [kind,setKind] = useState<'initial'|'final'>('final');
  const [report,setReport] = useState<CampaignInsightReport|null>(null);
  const [planModal,setPlanModal] = useState('');
  const [loading,setLoading] = useState(false);
  const [error,setError] = useState('');
  const [optionsError,setOptionsError] = useState('');
  useEffect(()=>{
    let active=true;
    const qs=new URLSearchParams({view:'marketing',mode:'options'});
    setOptionsError('');
    void marketingFetch<{campaigns:CampaignOption[]}>(`/api/campaign-insights?${qs}`)
      .then(payload=>{if(active){setOptions(payload.campaigns)}})
      .catch(err=>{if(active)setOptionsError(String(err?.message||err))});
    return ()=>{active=false};
  },[]);
  const visibleCampaigns=useMemo(()=>options.filter(c=>`${c.name} ${c.planNo} ${c.accountName||''}`.toLowerCase().includes(campaignSearch.trim().toLowerCase())),[options,campaignSearch]);
  const selectedNames=useMemo(()=>options.filter(x=>selected.includes(x.id)).map(x=>x.name),[options,selected]);
  async function load(which: 'initial'|'final'=kind) {
    setKind(which);setError('');setReport(null);
    if(!selected.length){setError('اختر حملة واحدة على الأقل');return}
    setLoading(true);
    try {
      const query=new URLSearchParams({view:'marketing',mode:which,keys:selected.join(',')});
      const data=await marketingFetch<CampaignInsightReport>(`/api/campaign-insights?${query}`);
      setReport(data);
    } catch(err){setError(err instanceof Error?err.message:'تعذر تحميل التقرير')}
    finally{setLoading(false)}
  }
  return <div className="mzj-ci" dir="rtl">
    <header className="ci-head"><div><h1><ChartBar size={26} weight="duotone"/> تقارير الحملات</h1><p>اختيار الحملات من مصادر الإعلانات · العملاء من سجلات الاستيراد الأصلية بدون فلتر تاريخ التسجيل</p></div></header>
    <section className="ci-panel ci-filters">
      <div className="ci-picker"><label>الحملة أو الحملات</label><details><summary>{selectedNames.length?selectedNames.join('، '):'اختر حملة أو أكثر'} ({selected.length})</summary><div className="options"><input type="search" value={campaignSearch} onChange={e=>setCampaignSearch(e.target.value)} placeholder="بحث باسم الحملة أو المنصة أو الحساب" aria-label="بحث الحملات الإعلانية"/><label><input type="checkbox" checked={visibleCampaigns.length>0&&visibleCampaigns.every(c=>selected.includes(c.id))} onChange={ev=>setSelected(old=>ev.target.checked?[...new Set([...old,...visibleCampaigns.map(x=>x.id)])].slice(0,30):old.filter(key=>!visibleCampaigns.some(c=>c.id===key)))} />تحديد النتائج المعروضة (بحد أقصى 30)</label>{visibleCampaigns.map(option=><label key={option.id}><input type="checkbox" checked={selected.includes(option.id)} onChange={ev=>setSelected(old=>ev.target.checked?[...old.filter(id=>id!==option.id),option.id].slice(0,30):old.filter(id=>id!==option.id))}/>{option.planNo} — {option.name} ({option.accountName || option.accountId || 'الحساب غير محدد'})</label>)}{!visibleCampaigns.length?<p className="ci-muted">لا توجد حملات مطابقة للبحث من نوفمبر 2026 أو لم ترجع المنصات بيانات.</p>:null}</div></details></div>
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
          ['الميزانية المخططة',moneyText(report.plannedBudget)],['عدد المنتجات',countText(report.plans.length?report.products.length:null)],['الحملات المختارة',countText(report.campaigns?.length)],
        ]:[
          ['قيمة الحملة الفعلية',moneyText(report.spend)],['الميزانية المخططة',moneyText(report.plannedBudget)],
          ['عدد المنتجات',countText(report.plans.length?report.products.length:null)],['إجمالي العملاء',countText(report.crm?.leads)],
          ['متوسط تكلفة الليد',moneyText(report.costPerLead)],['التفاعل',countText(report.interactions)],
          ['غير مؤهل',countText(report.crm?.unqualified)],['مؤجل',countText(report.crm?.postponed)],['عميل جديد',countText(report.crm?.newCustomers)],['مؤهل',countText(report.crm?.qualified)],
          ['تم البيع',countText(report.crm?.sold)],['نسبة جودة الحملة',percentText(report.quality)],
        ]).map(([title,value])=><article className="ci-kpi" key={title}><span>{title}</span><strong>{value}</strong>{title==='نسبة جودة الحملة'?<small>{qualityLabel(report.quality)}</small>:null}</article>)}
      </section>
      <section className="ci-panel"><h2>الحملات الإعلانية من تفاعل النشر</h2><div className="ci-table-wrap"><table><thead><tr><th>المنصة</th><th>الحساب</th><th>الحملة</th></tr></thead><tbody>{(report.campaigns||[]).map(c=><tr key={c.id}><td>{c.planNo}</td><td>{c.accountName||c.accountId||'—'}</td><td>{c.name}</td></tr>)}</tbody></table></div></section>
      <section className="ci-panel"><div className="ci-head"><h2>خطط التسويق المرتبطة بالحملات المختارة</h2><span className="ci-muted">التقرير الأولي التفصيلي يظهر فقط للخطط المرتبطة فعليًا</span></div><div className="ci-table-wrap"><table><thead><tr><th>رقم الحملة</th><th>الاسم</th><th>عدد المنتجات</th><th>الميزانية المخططة</th><th>من</th><th>إلى</th><th>التقرير الأساسي</th></tr></thead><tbody>{report.plans.map(p=><tr key={p.id}><td>{p.planNo}</td><td>{p.name}</td><td>{countText(p.productCount)}</td><td>{moneyText(p.plannedBudget)}</td><td>{p.from||'—'}</td><td>{p.to||'—'}</td><td><button onClick={()=>setPlanModal(p.id)}>فتح التقرير الأولي</button></td></tr>)}</tbody></table></div></section>
      {kind==='final' && (report.crmByCampaign||[]).length>0 ? <section className="ci-panel"><h2>نتائج عملاء CRM لكل حملة مختارة</h2><p className="ci-muted">رقم الحملة من حدث الاستيراد الأصلي، أو اسم Meta الموثق عند غياب الرقم. تغيير السيارة أو تاريخ تسجيل العميل لا يحذف ارتباطه بالحملة. يتم منع تكرار العميل بين الشيتات.</p><div className="ci-table-wrap"><table><thead><tr><th>الحملة</th><th>المنصة</th><th>العملاء</th><th>غير مؤهل</th><th>مؤجل</th><th>عميل جديد</th><th>مؤهل</th><th>تم البيع</th><th>الجودة</th></tr></thead><tbody>{(report.crmByCampaign||[]).map(row=><tr key={row.key}><td>{row.name}</td><td>{platformText(row.platform)}</td><td>{countText(row.leads)}</td><td>{countText(row.unqualified)}</td><td>{countText(row.postponed)}</td><td>{countText(row.newCustomers)}</td><td>{countText(row.qualified)}</td><td>{countText(row.sold)}</td><td>{percentText(row.quality)}</td></tr>)}</tbody></table></div></section>:null}
      {kind==='final'?<section className="ci-panel"><h2>نتائج العملاء حسب المنصة</h2><p className="ci-muted">العملاء المرتبطون بأحداث حملات موثقة فقط. لا تُستخدم أسماء السيارات أو إجابات العملاء كمصدر للحملة.</p><div className="ci-table-wrap"><table><thead><tr><th>المنصة</th><th>العملاء</th><th>غير مؤهل</th><th>مؤجل</th><th>عميل جديد</th><th>مؤهل</th><th>تم البيع</th><th>الجودة</th></tr></thead><tbody>{(report.byPlatform||[]).map(r=><tr key={r.platform}><td>{platformText(r.platform)}</td><td>{countText(r.leads)}</td><td>{countText(r.unqualified)}</td><td>{countText(r.postponed)}</td><td>{countText(r.newCustomers)}</td><td>{countText(r.qualified)}</td><td>{countText(r.sold)}</td><td>{percentText(r.quality)}</td></tr>)}</tbody></table></div></section>:null}
      {kind==='final' && (report.creatives||[]).length>0 ? <section className="ci-panel"><h2>المحتوى / الكرييتيف — تفاصيل الإعلانات</h2><p className="ci-muted">البيانات من الإعلانات التابعة للحملات المختارة في تقرير تفاعل النشر. تفاعل الإعلان المدفوع غير تفاعل المنشور العضوي، والإعلانات التي لا ترجع أداءً تفصيليًا تظهر بشرطة، ولا تُنسب لمنتج بالتخمين.</p><div className="ci-table-wrap"><table><thead><tr><th>الحملة</th><th>المنصة</th><th>المحتوى / الكرييتيف</th><th>المصروف</th><th>الليدات الإعلانية</th><th>التفاعل الإعلاني</th></tr></thead><tbody>{(report.creatives||[]).map(c=><tr key={`${c.campaignKey}-${c.adId}`}><td>{c.campaignName}</td><td>{platformText(c.platform)}</td><td>{c.name}</td><td>{moneyText(c.spend)}</td><td>{countText(c.leads)}</td><td>{countText(c.interactions)}</td></tr>)}</tbody></table></div></section>:null}
      {kind==='final' && (report.postCreatives||[]).length>0 ? <section className="ci-panel"><h2>تفاعل المحتوى / الكرييتيف المنشور</h2><p className="ci-muted">من تفاعل النشر — Facebook / Instagram / YouTube. الربط بمعرف المنشور وجدول النشر الداخلي، وليس بتشابه الأسماء. هذه تفاعلات عضوية منفصلة عن إجمالي التفاعل الإعلاني.</p><div className="ci-table-wrap"><table><thead><tr><th>المنتج / المطلوب</th><th>المنصة</th><th>المحتوى / الكرييتيف</th><th>تاريخ النشر</th><th>لايك</th><th>كومنت</th><th>مشاركة</th><th>إجمالي التفاعل</th></tr></thead><tbody>{(report.postCreatives||[]).map(p=><tr key={p.postId}><td>{report.products.find(x=>x.planId===p.planId&&x.productId===p.productId)?.name||'—'}</td><td>{platformText(p.platform)}</td><td>{p.creativeName}</td><td>{p.publishedAt||'—'}</td><td>{countText(p.likes)}</td><td>{countText(p.comments)}</td><td>{countText(p.shares)}</td><td>{countText(p.interactions)}</td></tr>)}</tbody></table></div></section>:null}
      <section className="ci-panel"><h2>تفاصيل الحملة حسب المنتج</h2><p className="ci-muted">تاريخ تمويل المنتج المسجل في الاستراتيجية، وليس بالضرورة تاريخ الإعلان الفعلي. الأرقام غير المنسوبة تظهر بشرطة.</p><div className="ci-table-wrap"><table><thead><tr><th>الحملة</th><th>المنتج</th><th>تاريخ التمويل</th><th>الميزانية</th>{kind==='final'?<><th>تفاعل المنشورات</th><th>المصروف الفعلي</th><th>عدد العملاء</th><th>تكلفة الليد</th><th>التفاعل</th><th>غير مؤهل</th><th>مؤهل</th><th>تم البيع</th></>:null}</tr></thead><tbody>{report.products.map(p=><tr key={`${p.planId}-${p.productId}`}><td>{report.plans.find(v=>v.id===p.planId)?.name||'—'}</td><td>{p.name}</td><td>{p.fundingOn||'غير مسجل'}</td><td>{moneyText(p.plannedBudget)}</td>{kind==='final'?<><td>{countText(p.postInteractions)}</td><td>{moneyText(p.spend)}</td><td>{countText(p.leads)}</td><td>{moneyText(p.costPerLead)}</td><td>{countText(p.interactions)}</td><td>{countText(p.unqualified)}</td><td>{countText(p.qualified)}</td><td>{countText(p.sold)}</td></>:null}</tr>)}</tbody></table></div></section>
      {kind==='final' && (report.spend!==null || report.crm?.leads!=null)?<section className="ci-panel">
        <h2>نتائج الحملة غير المنسوبة للمنتجات</h2>
        <p>حتى تتوفر هوية الإعلان المرتبط بكل منتج، تظل نتائج الحملات الإعلانية مجمعة ولا تُقسّم بالتخمين.</p>
        <div className="ci-kpis" style={{marginTop:12}}>
          <div className="ci-kpi"><span>المصروف غير المنسوب</span><strong>{moneyText(report.spend)}</strong></div>
          <div className="ci-kpi"><span>العملاء غير المنسوبين لمنتج</span><strong>{countText(report.crm?.leads)}</strong></div>
          <div className="ci-kpi"><span>التفاعل غير المنسوب</span><strong>{countText(report.interactions)}</strong></div>
        </div>
      </section>:null}
      {kind==='final' && (report.sourceOnlyByPlatform||[]).length>0 ? <section className="ci-panel"><h2>عملاء مصادر المنصات — غير منسوبين لحملة محددة</h2><p className="ci-muted">مصدر «ميتا ليد / تيك توك ليد / سناب شات ليد» يحدد المنصة الإعلانية فقط. الأعداد التالية من بيانات CRM الأصلية، لكنها غير مدرجة في جودة الحملات أو ملخص الحملة لأن اسم الحملة أو رقمها غير مؤكد.</p><div className="ci-table-wrap"><table><thead><tr><th>المصدر</th><th>العملاء</th><th>غير مؤهل</th><th>مؤجل</th><th>عميل جديد</th><th>مؤهل</th><th>تم البيع</th><th>جودة المصدر</th></tr></thead><tbody>{(report.sourceOnlyByPlatform||[]).map(row=><tr key={row.platform}><td>{platformText(row.platform)}</td><td>{countText(row.leads)}</td><td>{countText(row.unqualified)}</td><td>{countText(row.postponed)}</td><td>{countText(row.newCustomers)}</td><td>{countText(row.qualified)}</td><td>{countText(row.sold)}</td><td>{percentText(row.quality)}</td></tr>)}</tbody></table></div></section>:null}
      {report.warnings.map((warning,i)=><div className="ci-alert" key={i}>{warning}</div>)}
    </>:null}
    {planModal?<PlanReport id={planModal} onClose={()=>setPlanModal('')}/>:null}
  </div>;
}
