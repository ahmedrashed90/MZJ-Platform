import { useEffect, useMemo, useState } from 'react';
import { ChartBar, FilePdf, MagnifyingGlass, ArrowClockwise } from '@phosphor-icons/react';
import { crmFetch } from '../api';
import { printCampaignInsightsPdf } from '../../marketing/reporting/campaignInsightsPdf';
import { countText, percentText, qualityLabel, platformText, type CampaignOption, type CampaignInsightReport } from '../../marketing/reporting/campaignInsightsTypes';
import './CrmCampaignPerformance.css';

export function CrmCampaignPerformance(){
  const [campaigns,setCampaigns]=useState<CampaignOption[]>([]);
  const [campaignSearch,setCampaignSearch]=useState('');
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
  const visibleCampaigns=useMemo(()=>campaigns.filter(c=>
    `${c.name} ${c.planNo} ${c.accountName||''} ${c.accountId||''} ${c.campaignId||''} ${platformText(c.platform||'')}`.toLowerCase().includes(campaignSearch.toLowerCase().trim())
  ),[campaigns,campaignSearch]);
  const selectionLimit=30;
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
    <section className="crm-campaign-select" aria-label="الحملات الإعلانية">
      <div className="crm-campaign-picker-heading">
        <div><h3>الحملات الإعلانية</h3><p>اختر حملة أو أكثر من القائمة الظاهرة، ويمكنك البحث للتصفية</p></div>
        <div className="crm-campaign-selection-summary" aria-live="polite">
          <strong>{selected.length}</strong> / {selectionLimit} محددة
          <span>{campaigns.length} حملة متاحة</span>
        </div>
      </div>
      <div className="crm-campaign-picker">
        <div className="crm-campaign-picker-controls">
          <label className="crm-campaign-search"><MagnifyingGlass size={17} aria-hidden="true"/>
            <input type="search" value={campaignSearch} onChange={e=>setCampaignSearch(e.target.value)}
              placeholder="ابحث باسم الحملة أو المنصة أو الحساب" aria-label="ابحث باسم الحملة أو المنصة أو الحساب"/>
          </label>
          <div className="crm-campaign-picker-actions">
            <label className="crm-campaign-pick-all"><input type="checkbox" checked={allVisibleSelected}
              disabled={optionsLoading||!visibleCampaigns.length}
              onChange={e=>changeVisibleSelection(e.target.checked)}/>تحديد النتائج المعروضة</label>
            <button type="button" className="crm-campaign-clear" disabled={!selected.length}
              onClick={()=>{setSelected([]);setReport(null)}}>مسح التحديد</button>
          </div>
        </div>
        <div className="crm-campaign-options" role="group" aria-label="قائمة الحملات الإعلانية">
          {optionsLoading?<div className="crm-campaign-empty">جاري تحميل الحملات...</div>:
            visibleCampaigns.map(c=><label className={`crm-campaign-option${selected.includes(c.id)?' is-selected':''}`} key={c.id}>
              <input type="checkbox" checked={selected.includes(c.id)}
                disabled={!selected.includes(c.id)&&selected.length>=selectionLimit}
                onChange={e=>changeCampaign(c.id,e.target.checked)}/>
              <span className="crm-campaign-option-detail">
                <strong dir="auto">{c.name}</strong>
                <small>{platformText(c.platform||'')} {c.accountName||c.accountId?` - ${c.accountName||c.accountId}`:''}</small>
              </span>
            </label>)}
          {!optionsLoading&&!visibleCampaigns.length?<div className="crm-campaign-empty">لا توجد حملات مطابقة للبحث</div>:null}
        </div>
      </div>
      <div className="crm-campaign-picker-footnote">
        <span>الحملات تظهر تلقائيًا، وممكن تصفحها بالتمرير داخل القائمة</span>
        {selected.length>=selectionLimit?<strong>تم بلوغ الحد الأقصى: 30 حملة</strong>:null}
      </div>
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
      {(report.sourceOnlyByPlatform||[]).length>0?<section className="crm-campaign-group"><div className="crm-campaign-group-head"><h3>مصادر غير مرتبطة بحملة محددة</h3><p>للمراجعة فقط؛ لا تدخل في عدد العملاء أو جودة أي حملة مختارة.</p></div>
        <div className="crm-table-shell"><table className="crm-table reports"><thead><tr><th>المنصة</th><th>عملاء بحاجة لربط</th><th>غير مؤهل</th><th>مؤجل</th><th>عميل جديد</th><th>مؤهل</th><th>تم البيع</th></tr></thead>
          <tbody>{(report.sourceOnlyByPlatform||[]).map(row=><tr key={row.platform}><td>{platformText(row.platform)}</td><td>{countText(row.leads)}</td><td>{countText(row.unqualified)}</td><td>{countText(row.postponed)}</td><td>{countText(row.newCustomers)}</td><td>{countText(row.qualified)}</td><td>{countText(row.sold)}</td></tr>)}</tbody></table></div>
      </section>:null}
      {(report.warnings||[]).map((warning,i)=><p className="crm-campaign-notice" key={i}>{warning}</p>)}
    </>:null}
  </section>;
}
