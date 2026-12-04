import { useEffect, useState } from 'react';
import { FilePdf, ChartBar } from '@phosphor-icons/react';
import { crmFetch } from '../api';
import { printCampaignInsightsPdf } from '../../marketing/reporting/campaignInsightsPdf';
import { countText, percentText, qualityLabel, platformText, type CampaignOption, type CampaignInsightReport } from '../../marketing/reporting/campaignInsightsTypes';
import '../../marketing/reporting/campaignInsights.css';
const day=()=>new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Riyadh'});
export function CrmCampaignPerformance(){
  const [campaigns,setCampaigns]=useState<CampaignOption[]>([]);
  const [campaignSearch,setCampaignSearch]=useState('');
  const [agents,setAgents]=useState<Array<{id:string;name:string}>>([]);
  const [selected,setSelected]=useState<string[]>([]);
  const [agent,setAgent]=useState('');
  const [from,setFrom]=useState('2026-11-01');
  const [to,setTo]=useState(day);
  const [report,setReport]=useState<CampaignInsightReport|null>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{let active=true;const qs=new URLSearchParams({view:'crm',mode:'options',from,to});
    void crmFetch<{campaigns:CampaignOption[];users:Array<{id:string;name:string}>}>(`/api/campaign-insights?${qs}`)
      .then(d=>{if(active){setCampaigns(d.campaigns);setAgents(d.users)}})
      .catch(err=>{if(active)setError(String(err?.message||err))});return()=>{active=false}},[from,to]);
  async function load(){setError('');setReport(null);if(!agent||!selected.length){setError('اختر المندوب وحملة واحدة على الأقل');return}setLoading(true);try{
    const qs=new URLSearchParams({view:'crm',mode:'final',keys:selected.join(','),agent,from,to});
    const data=await crmFetch<CampaignInsightReport>(`/api/campaign-insights?${qs}`);setReport(data);
  }catch(e){setError(e instanceof Error?e.message:'تعذر تحميل التقرير')}finally{setLoading(false)}}
  const agentName=agents.find(a=>a.id===agent)?.name||'';
  return <section className="mzj-ci ci-panel" aria-label="تقرير المندوب في الحملات" dir="rtl">
    <div className="ci-head"><div><h2><ChartBar size={23}/> تقرير المندوب في الحملات</h2><p>حملات تفاعل النشر الإعلانية حسب المندوب والمنصة</p></div></div>
    <div className="ci-filters">
      <label>المندوب<select value={agent} onChange={e=>setAgent(e.target.value)}><option value="">اختر المندوب</option>{agents.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
      <div className="ci-picker"><label>الحملات (اختيار متعدد)</label><details><summary>{selected.length?`${selected.length} حملة محددة`:'اختر الحملات'}</summary><div className="options"><input type="search" value={campaignSearch} onChange={e=>setCampaignSearch(e.target.value)} placeholder="بحث بالحملة أو المنصة أو الحساب" aria-label="بحث الحملات الإعلانية"/>{campaigns.filter(c=>`${c.name} ${c.planNo} ${c.accountName||''}`.toLowerCase().includes(campaignSearch.trim().toLowerCase())).map(c=><label key={c.id}><input type="checkbox" checked={selected.includes(c.id)} onChange={e=>setSelected(old=>e.target.checked?[...old.filter(id=>id!==c.id),c.id].slice(0,30):old.filter(id=>id!==c.id))}/>{c.planNo} — {c.name} ({c.accountName||c.accountId||'الحساب غير محدد'})</label>)}</div></details></div>
      <label>من<input type="date" min="2026-11-01" value={from} onChange={e=>setFrom(e.target.value)}/></label>
      <label>إلى<input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label>
      <button className="primary" disabled={loading} onClick={()=>void load()}>{loading?'جارٍ التحميل...':'عرض التقرير'}</button>
      <button disabled={!report||loading} onClick={()=>{if(report)try{printCampaignInsightsPdf(report,'final',agentName)}catch(e){setError(e instanceof Error?e.message:'تعذر تصدير PDF')}}}><FilePdf size={17}/> تصدير PDF</button>
    </div>
    {error?<div className="ci-error">{error}</div>:null}
    {report?<>
      <div className="ci-kpis">{[
        ['إجمالي العملاء',countText(report.crm?.leads)],['غير مؤهل',countText(report.crm?.unqualified)],
        ['مؤهل',countText(report.crm?.qualified)],['تم البيع',countText(report.crm?.sold)],
        ['نسبة جودة المندوب',percentText(report.quality)],
      ].map(([label,value])=><div key={label} className="ci-kpi"><span>{label}</span><strong>{value}</strong>{label==='نسبة جودة المندوب'?<small>{qualityLabel(report.quality)}</small>:null}</div>)}</div>
      <div className="ci-table-wrap"><table><thead><tr><th>المنصة</th><th>العملاء</th><th>غير مؤهل</th><th>مؤهل</th><th>تم البيع</th><th>نسبة الجودة</th></tr></thead><tbody>{(report.byPlatform||[]).map(r=><tr key={r.platform}><td>{platformText(r.platform)}</td><td>{countText(r.leads)}</td><td>{countText(r.unqualified)}</td><td>{countText(r.qualified)}</td><td>{countText(r.sold)}</td><td>{percentText(r.quality)}</td></tr>)}</tbody></table></div>
      {(report.crmByCampaign||[]).length>0?<div className="ci-panel"><h3>نتائج المندوب لكل حملة</h3><div className="ci-table-wrap"><table><thead><tr><th>الحملة</th><th>المنصة</th><th>العملاء</th><th>غير مؤهل</th><th>مؤهل</th><th>تم البيع</th><th>الجودة</th></tr></thead><tbody>{(report.crmByCampaign||[]).map(row=><tr key={row.key}><td>{row.name}</td><td>{platformText(row.platform)}</td><td>{countText(row.leads)}</td><td>{countText(row.unqualified)}</td><td>{countText(row.qualified)}</td><td>{countText(row.sold)}</td><td>{percentText(row.quality)}</td></tr>)}</tbody></table></div></div>:null}
      {(report.sourceOnlyByPlatform||[]).length>0?<div className="ci-panel"><h3>عملاء المنصات بدون حملة محددة</h3><p className="ci-muted">الأرقام مأخوذة من مصدر العميل في CRM، ومتعلقة بالمندوب المختار. لم تُضف إلى مؤشرات الحملات حتى لا تُنسب لغير حملتها.</p><div className="ci-table-wrap"><table><thead><tr><th>المنصة</th><th>العملاء</th><th>غير مؤهل</th><th>مؤهل</th><th>تم البيع</th><th>جودة المصدر</th></tr></thead><tbody>{(report.sourceOnlyByPlatform||[]).map(row=><tr key={row.platform}><td>{platformText(row.platform)}</td><td>{countText(row.leads)}</td><td>{countText(row.unqualified)}</td><td>{countText(row.qualified)}</td><td>{countText(row.sold)}</td><td>{percentText(row.quality)}</td></tr>)}</tbody></table></div></div>:null}
      {report.warnings.map((warning,i)=><div className="ci-alert" key={i}>{warning}</div>)}
    </>:null}
  </section>;
}
