import { useEffect, useMemo, useState } from 'react';
import { ChartBar, FilePdf, MagnifyingGlass, ArrowClockwise, CaretDown, CaretLeft, CaretRight, X, FunnelSimple } from '@phosphor-icons/react';
import { crmFetch } from '../api';
import { printCampaignInsightsPdf } from '../../marketing/reporting/campaignInsightsPdf';
import { countText, percentText, qualityLabel, platformText, type CampaignOption, type CampaignInsightReport } from '../../marketing/reporting/campaignInsightsTypes';
import './CrmCampaignPerformance.css';

export function CrmCampaignPerformance(){
  const [campaigns,setCampaigns]=useState<CampaignOption[]>([]);
  const [campaignSearch,setCampaignSearch]=useState('');
  const [campaignPlatform,setCampaignPlatform]=useState('all');
  const [showSelectedOnly,setShowSelectedOnly]=useState(false);
  const [pickerOpen,setPickerOpen]=useState(false);
  const [expandedSelected,setExpandedSelected]=useState(false);
  const [campaignPage,setCampaignPage]=useState(0);
  const [agents,setAgents]=useState<Array<{id:string;name:string}>>([]);
  const [selected,setSelected]=useState<string[]>([]);
  const [agent,setAgent]=useState('');
  const [report,setReport]=useState<CampaignInsightReport|null>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [optionsLoading,setOptionsLoading]=useState(true);
  useEffect(()=>{
    let active=true;
    const qs=new URLSearchParams({view:'crm',mode:'options'});
    void crmFetch<{campaigns:CampaignOption[];users:Array<{id:string;name:string}>}>(`/api/campaign-insights?${qs}`)
      .then(d=>{if(active){setCampaigns(d.campaigns||[]);setAgents(d.users||[])}})
      .catch(err=>{if(active)setError(String(err?.message||err))})
      .finally(()=>{if(active)setOptionsLoading(false)});
    return()=>{active=false};
  },[]);
  const selectionLimit=30;
  const pageSize=8;
  const availablePlatforms=useMemo(()=>[...new Set(campaigns.map(c=>c.platform||'').filter(Boolean))]
    .sort((a,b)=>platformText(a).localeCompare(platformText(b),'ar')),[campaigns]);
  const campaignsById=useMemo(()=>new Map<string,CampaignOption>(campaigns.map(c=>[c.id,c])),[campaigns]);
  const selectedCampaigns=selected.map(id=>campaignsById.get(id)).filter((c):c is CampaignOption=>Boolean(c));
  const visibleCampaigns=useMemo(()=>campaigns.filter(c=>
    (campaignPlatform==='all'||(c.platform||'')===campaignPlatform) &&
    (!showSelectedOnly||selected.includes(c.id)) &&
    `${c.name} ${c.planNo} ${c.accountName||''} ${c.accountId||''} ${c.campaignId||''} ${platformText(c.platform||'')}`.toLowerCase().includes(campaignSearch.toLowerCase().trim())
  ),[campaigns,campaignSearch,campaignPlatform,showSelectedOnly,selected]);
  const maxPage=Math.max(0,Math.ceil(visibleCampaigns.length/pageSize)-1);
  const activePage=Math.min(campaignPage,maxPage);
  const pageCampaigns=visibleCampaigns.slice(activePage*pageSize,(activePage+1)*pageSize);
  const allVisibleSelected=visibleCampaigns.length>0&&visibleCampaigns.every(c=>selected.includes(c.id));
  function changeCampaign(id:string,checked:boolean){
    setSelected(previous=>{
      if(!checked) return previous.filter(item=>item!==id);
      if(previous.includes(id)||previous.length>=selectionLimit) return previous;
      return [...previous,id];
    });
    setReport(null);
  }
  function changeVisibleSelection(checked:boolean){
    setSelected(previous=>{
      if(!checked){
        const visibleIds=new Set(visibleCampaigns.map(c=>c.id));
        return previous.filter(id=>!visibleIds.has(id));
      }
      const remaining=selectionLimit-previous.length;
      return remaining<=0?previous:[...previous,...visibleCampaigns.filter(c=>!previous.includes(c.id)).slice(0,remaining).map(c=>c.id)];
    });
    setReport(null);
  }
  async function load(){
    setError('');setReport(null);
    if(!agent||!selected.length){setError('اختر المندوب وحملة إعلانية واحدة على الأقل');return;}
    setLoading(true);
    try{
      const qs=new URLSearchParams({view:'crm',mode:'final',keys:selected.join(','),agent});
      setReport(await crmFetch<CampaignInsightReport>(`/api/campaign-insights?${qs}`));
    }catch(e){setError(e instanceof Error?e.message:'تعذر تحميل تقرير المندوب');}
    finally{setLoading(false);}
  }
  const agentName=agents.find(x=>x.id===agent)?.name||'';
  return <section className="crm-panel crm-report-section crm-campaign-report" aria-label="تقرير المندوب في الحملات" dir="rtl">
    <header className="crm-campaign-title">
      <div><h2><ChartBar size={22} weight="duotone"/> تقرير المندوب في الحملات</h2>
        <p>عملاء الحملات الإعلانية، الحالات الحالية وجودة المندوب — دون تغيير بيانات المبيعات أو فلاتر التاريخ</p>
      </div><span className="crm-campaign-subtitle">نتائج موثقة من CRM</span>
    </header>
    <div className="crm-campaign-toolbar">
      <label className="crm-campaign-field"><span>المندوب</span><select value={agent} onChange={e=>{setAgent(e.target.value);setReport(null)}}>
        <option value="">اختر المندوب</option>{agents.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
      </select></label>
      <button className="crm-primary-button" disabled={loading} onClick={()=>void load()}><ArrowClockwise size={17}/>{loading?'جاري التحميل':'عرض التقرير'}</button>
      <button className="crm-secondary-button" disabled={!report||loading} onClick={()=>{if(report)try{printCampaignInsightsPdf(report,'final',agentName)}catch(e){setError(e instanceof Error?e.message:'تعذر تصدير PDF')}}}>
        <FilePdf size={17}/> تصدير PDF
      </button>
    </div>
    <section className="crm-campaign-select" aria-label="اختيار الحملات الإعلانية">
      <div className="crm-campaign-picker-heading">
        <div className="crm-campaign-picker-heading-copy">
          <h3>الحملات الإعلانية</h3>
          <p>اختر الحملات التي تريد قياس أداء المندوب فيها. القائمة قابلة للبحث والتصفية بدون تمرير طويل.</p>
        </div>
        <div className="crm-campaign-picker-header-actions">
          <div className="crm-campaign-selection-summary" aria-live="polite">
            <strong>{selected.length}</strong><span>من {selectionLimit} حملة محددة</span>
          </div>
          <button type="button" className={`crm-campaign-toggle${pickerOpen?' is-open':''}`}
            aria-expanded={pickerOpen} aria-controls="crm-campaign-picker-panel"
            onClick={()=>setPickerOpen(open=>!open)}>
            <FunnelSimple size={17} aria-hidden="true"/>
            {pickerOpen?'إغلاق قائمة الحملات':'اختيار الحملات'}
            <CaretDown size={15} aria-hidden="true"/>
          </button>
        </div>
      </div>
      <div className="crm-campaign-selected" aria-label="الحملات المحددة" aria-live="polite">
        {selectedCampaigns.length ? selectedCampaigns.slice(0,expandedSelected?undefined:4).map(c=><button type="button" key={c.id}
          className="crm-campaign-selected-item" title={`إزالة ${c.name}`} aria-label={`إزالة الحملة ${c.name}`}
          onClick={()=>changeCampaign(c.id,false)}>
          <span className="crm-campaign-selected-platform">{platformText(c.platform||'')}</span>
          <span className="crm-campaign-selected-name" dir="auto">{c.name}</span>
          <X size={14} aria-hidden="true"/>
        </button>) : <p className="crm-campaign-selection-placeholder">لم تحدد أي حملة بعد. افتح «اختيار الحملات» للبحث وإضافة الحملات المطلوبة.</p>}
        {selectedCampaigns.length>4?<button type="button" className="crm-campaign-show-selected"
          onClick={()=>setExpandedSelected(open=>!open)}>
          {expandedSelected?'عرض أقل':`+${selectedCampaigns.length-4} حملات أخرى`}
        </button>:null}
      </div>
      {pickerOpen?<div className="crm-campaign-picker" id="crm-campaign-picker-panel">
        <div className="crm-campaign-picker-controls">
          <label className="crm-campaign-search"><MagnifyingGlass size={18} aria-hidden="true"/>
            <input type="search" value={campaignSearch} onChange={e=>{setCampaignSearch(e.target.value);setCampaignPage(0)}}
              placeholder="ابحث باسم الحملة أو رقمها أو الحساب..." aria-label="البحث عن حملة"/>
          </label>
          <label className="crm-campaign-platform-filter"><span>المنصة</span>
            <select value={campaignPlatform} aria-label="تصفية الحملات حسب المنصة"
              onChange={e=>{setCampaignPlatform(e.target.value);setCampaignPage(0)}}>
              <option value="all">كل المنصات</option>
              {availablePlatforms.map(platform=><option key={platform} value={platform}>{platformText(platform)}</option>)}
            </select>
          </label>
          <label className="crm-campaign-only-selected">
            <input type="checkbox" checked={showSelectedOnly} onChange={e=>{setShowSelectedOnly(e.target.checked);setCampaignPage(0)}}/>
            المحددة فقط
          </label>
        </div>
        <div className="crm-campaign-picker-actions">
          <span className="crm-campaign-search-count" aria-live="polite">
            {optionsLoading?'جاري تحميل الحملات...':`${visibleCampaigns.length} نتيجة من ${campaigns.length} حملة`}
          </span>
          <div className="crm-campaign-picker-bulk">
            <label className="crm-campaign-pick-all"><input type="checkbox" checked={allVisibleSelected}
              disabled={optionsLoading||!visibleCampaigns.length||(!allVisibleSelected&&selected.length>=selectionLimit)}
              onChange={e=>changeVisibleSelection(e.target.checked)}/>تحديد نتائج البحث</label>
            <button type="button" className="crm-campaign-clear" disabled={!selected.length}
              onClick={()=>{setSelected([]);setReport(null)}}>مسح التحديد</button>
          </div>
        </div>
        <div className="crm-campaign-options" role="group" aria-label="قائمة الحملات الإعلانية">
          {optionsLoading?<div className="crm-campaign-empty">جاري تحميل الحملات...</div>:
            pageCampaigns.map(c=><label className={`crm-campaign-option${selected.includes(c.id)?' is-selected':''}`} key={c.id}>
              <input type="checkbox" checked={selected.includes(c.id)}
                disabled={!selected.includes(c.id)&&selected.length>=selectionLimit}
                onChange={e=>changeCampaign(c.id,e.target.checked)}/>
              <span className="crm-campaign-option-detail">
                <strong dir="auto" title={c.name}>{c.name}</strong>
                <small dir="auto">{c.accountName||c.accountId||'حساب غير محدد'}</small>
              </span>
              <span className="crm-campaign-provider-tag">{platformText(c.platform||'')}</span>
            </label>)}
          {!optionsLoading&&!visibleCampaigns.length?<div className="crm-campaign-empty">لا توجد حملات مطابقة. جرّب تغيير البحث أو فلتر المنصة.</div>:null}
        </div>
        <div className="crm-campaign-picker-pagination">
          <span>{visibleCampaigns.length?`عرض ${activePage*pageSize+1}–${Math.min((activePage+1)*pageSize,visibleCampaigns.length)} من ${visibleCampaigns.length}`:'لا توجد نتائج'}</span>
          <div className="crm-campaign-page-buttons">
            <button type="button" aria-label="الصفحة السابقة" disabled={activePage===0}
              onClick={()=>setCampaignPage(page=>Math.max(0,page-1))}><CaretRight size={17} aria-hidden="true"/> السابق</button>
            <span aria-live="polite">{activePage+1} / {maxPage+1}</span>
            <button type="button" aria-label="الصفحة التالية" disabled={activePage>=maxPage}
              onClick={()=>setCampaignPage(page=>Math.min(maxPage,page+1))}>التالي <CaretLeft size={17} aria-hidden="true"/></button>
          </div>
        </div>
        <p className="crm-campaign-picker-footnote">التحديد من نتائج البحث الحالية حتى {selectionLimit} حملة. اختيار المندوب أو الحملة لا يغيّر بيانات العملاء الأصلية.</p>
        {selected.length>=selectionLimit?<p className="crm-campaign-picker-limit">وصلت للحد الأقصى ({selectionLimit} حملة). احذف حملة من المحددة لإضافة غيرها.</p>:null}
      </div>:null}
    </section>
    {error?<div className="crm-inline-notice crm-campaign-error">{error}</div>:null}
    {loading?<div className="crm-loading-panel">جاري تحميل بيانات الحملات الموثقة...</div>:null}
    {report?<>
      <div className="crm-campaign-kpis">{[
        ['إجمالي العملاء',countText(report.crm?.leads)],['غير مؤهل',countText(report.crm?.unqualified)],
        ['مؤجل',countText(report.crm?.postponed)],['عميل جديد',countText(report.crm?.newCustomers)],
        ['مؤهل',countText(report.crm?.qualified)],['تم البيع',countText(report.crm?.sold)],
        ['نسبة جودة المندوب',percentText(report.quality)],
      ].map(([name,value])=><article key={name}><span>{name}</span><strong>{value}</strong>
        {name==='نسبة جودة المندوب'?<small>{qualityLabel(report.quality)}</small>:null}</article>)}
      </div>
      <section className="crm-campaign-group"><div className="crm-campaign-group-head"><h3>نتائج كل حملة</h3><p>نفس العميل يُحسب مرة واحدة لكل حملة، وبدون تغيير حالة العميل أو طلباته.</p></div>
        <div className="crm-table-shell"><table className="crm-table reports"><thead><tr><th>الحملة</th><th>المنصة</th><th>العملاء</th><th>غير مؤهل</th><th>مؤجل</th><th>عميل جديد</th><th>مؤهل</th><th>تم البيع</th><th>الجودة</th></tr></thead>
          <tbody>{(report.crmByCampaign||[]).map(row=><tr key={row.key}><td><strong>{row.name}</strong></td><td>{platformText(row.platform)}</td><td>{countText(row.leads)}</td><td>{countText(row.unqualified)}</td><td>{countText(row.postponed)}</td><td>{countText(row.newCustomers)}</td><td>{countText(row.qualified)}</td><td>{countText(row.sold)}</td><td><span className="crm-quality-pill sales">{percentText(row.quality)}</span></td></tr>)}</tbody>
        </table></div>
      </section>
      <section className="crm-campaign-group"><div className="crm-campaign-group-head"><h3>الأداء حسب المنصة</h3><p>العملاء الموثقون فقط؛ لا يُفترض ارتباط الليد بحملة من مجرد مصدره.</p></div>
        <div className="crm-table-shell"><table className="crm-table reports"><thead><tr><th>المنصة</th><th>العملاء</th><th>غير مؤهل</th><th>مؤجل</th><th>عميل جديد</th><th>مؤهل</th><th>تم البيع</th><th>الجودة</th></tr></thead>
        <tbody>{(report.byPlatform||[]).map(row=><tr key={row.platform}><td>{platformText(row.platform)}</td><td>{countText(row.leads)}</td><td>{countText(row.unqualified)}</td><td>{countText(row.postponed)}</td><td>{countText(row.newCustomers)}</td><td>{countText(row.qualified)}</td><td>{countText(row.sold)}</td><td>{percentText(row.quality)}</td></tr>)}</tbody></table></div>
      </section>
      {(report.sourceOnlyByPlatform||[]).length>0?<section className="crm-campaign-group"><div className="crm-campaign-group-head"><h3>عملاء المنصة بلا حملة موثقة</h3><p>العدد يخص المنصة والمندوب المحددين، ولا يتغير بتبديل الحملات داخل نفس المنصة؛ هؤلاء فقط لم تثبت لهم أي حملة على المنصة.</p></div>
        <div className="crm-table-shell"><table className="crm-table reports"><thead><tr><th>المنصة</th><th>عملاء دون حملة موثقة</th><th>غير مؤهل</th><th>مؤجل</th><th>عميل جديد</th><th>مؤهل</th><th>تم البيع</th></tr></thead>
          <tbody>{(report.sourceOnlyByPlatform||[]).map(row=><tr key={row.platform}><td>{platformText(row.platform)}</td><td>{countText(row.leads)}</td><td>{countText(row.unqualified)}</td><td>{countText(row.postponed)}</td><td>{countText(row.newCustomers)}</td><td>{countText(row.qualified)}</td><td>{countText(row.sold)}</td></tr>)}</tbody></table></div>
      </section>:null}
      {(report.warnings||[]).map((warning,i)=><p className="crm-campaign-notice" key={i}>{warning}</p>)}
    </>:null}
  </section>;
}
