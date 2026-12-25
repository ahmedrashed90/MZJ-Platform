import type { CampaignExclusion } from '../../../shared/campaign-exclusions';
import { useEffect, useRef, useState } from 'react';
import { ChartBar, FilePdf, GitMerge, LinkSimple } from '@phosphor-icons/react';
import { useAuth } from '../../auth/AuthContext';
import { hasPermission } from '../../systemAccess';
import { marketingFetch, marketingQuery } from '../api';
import { emptyMetrics, type ApprovedReportPlan, type ReportBase, type ReportMerge, type ReportMetricResult, type ReportSelection } from '../../../shared/marketing-unified-report';
import type { PublishCatalogCampaign } from '../../../shared/publish-campaign-catalog';
import { CampaignMergeDialog, REPORTS_API } from './CampaignMergeDialog';
import { ReportCrmLinksDialog } from './ReportCrmLinksDialog';
import { ReportContent, printMarketingReport } from './ReportContent';
import { MarketingReportCampaignPicker } from './MarketingReportCampaignPicker';
import './marketingReports.css';

type ReportOptions = { selections: ReportSelection[]; plans:ApprovedReportPlan[]; catalog: PublishCatalogCampaign[]; merges: ReportMerge[]; exclusions?: CampaignExclusion[]; mergeReady: boolean; crmLinksReady: boolean; undatedCount: number; hiddenMerges: ReportMerge[]; websiteMigrationPending: boolean };

export function MarketingReportsPage() {
  const { user } = useAuth();
  const canMerge = hasPermission(user, 'marketing.campaign.edit') || hasPermission(user, 'platform.superadmin');
  const [options, setOptions] = useState<ReportOptions | null>(null);
  const [selectionId, setSelectionId] = useState('');
  const [base, setBase] = useState<ReportBase | null>(null);
  const [metrics, setMetrics] = useState<ReportMetricResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const [editor, setEditor] = useState<{ merge: ReportMerge | null } | null>(null);
  const [crmEditor,setCrmEditor]=useState(false);
  const generation = useRef(0);
  const optionGeneration = useRef(0);
  const printRef = useRef<HTMLDivElement>(null);
  const selection = options?.selections.find(s => s.id === selectionId);
  const selectedMerge = options?.merges.find(m => m.planId === selection?.planId);

  function select(id: string) {
    generation.current++; setSelectionId(id); setBase(null); setMetrics([]); setLoading(false); setProgress(''); setError('');
    if(id)void showReport(id);
  }
  async function refreshOptions(next?: string) {
    const run = ++optionGeneration.current;
    setOptionsLoading(true); setError('');
    try {
      const result = await marketingFetch<ReportOptions>(`${REPORTS_API}?mode=options`);
      if (run !== optionGeneration.current) return;
      setOptions(result);
      if (next !== undefined) { select(next); }
    } catch (e) { if (run === optionGeneration.current) setError(e instanceof Error ? e.message : 'تعذر تحميل الحملات'); }
    finally { if (run === optionGeneration.current) setOptionsLoading(false); }
  }
  useEffect(() => { void refreshOptions(); return () => { generation.current++; optionGeneration.current++; }; }, []);

  async function showReport(id=selectionId) {
    if (!id) return;
    const run = ++generation.current;
    setLoading(true); setError(''); setBase(null); setMetrics([]); setProgress('جاري قراءة الحملة وحالات العملاء…');
    try {
      const params = { target: id };
      const data = await marketingFetch<ReportBase>(REPORTS_API + marketingQuery({ ...params, mode: 'report' }));
      if (run !== generation.current) return;
      setBase(data);
      let done = 0;
      setProgress(`جاري جلب الإحصائيات (${done}/${data.campaigns.length})`);
      for (let i = 0; i < data.campaigns.length; i += 3) {
        const batch = await Promise.all(data.campaigns.slice(i, i + 3).map(async campaign => {
          try { return await marketingFetch<ReportMetricResult>(REPORTS_API + marketingQuery({ ...params, mode: 'metrics', key: campaign.key })); }
          catch { return { key: campaign.key, total: emptyMetrics(), rows: [], incomplete: true, warnings: [`تعذر جلب بيانات ${campaign.name}.`] }; }
        }));
        if (run !== generation.current) return;
        done += batch.length; setMetrics(old => [...old, ...batch]); setProgress(`جاري جلب الإحصائيات (${done}/${data.campaigns.length})`);
      }
    } catch (e) { if (run === generation.current) setError(e instanceof Error ? e.message : 'تعذر عرض التقرير'); }
    finally { if (run === generation.current) { setLoading(false); setProgress(''); } }
  }
  return <main dir="rtl" className="mr-page">
    <header className="mr-page-header"><h1><ChartBar size={25}/> التقارير</h1><div className="mr-actions">
      {canMerge && <button type="button" disabled={!options?.mergeReady || loading || optionsLoading} onClick={() => setEditor({ merge: null })}><GitMerge size={17}/> دمج الحملات</button>}
      {canMerge && selectedMerge && <button type="button" disabled={loading || optionsLoading} onClick={() => setEditor({ merge: selectedMerge })}>تعديل / فك الدمج</button>}
      {canMerge && <button type="button" disabled={!selection?.mergeId || !options?.crmLinksReady || loading || optionsLoading} title={!selection?.mergeId ? 'ادمج الحملات الإعلانية أولًا' : !options?.crmLinksReady ? 'نفّذ تهيئة ربط CRM' : undefined} onClick={() => setCrmEditor(true)}><LinkSimple size={17}/> ربط الحملات بـ CRM</button>}
      <button type="button" disabled={!base || loading} onClick={() => { try { if (printRef.current) printMarketingReport(printRef.current, base?.plan.name || 'التقرير'); } catch (e) { setError(e instanceof Error ? e.message : 'تعذر تصدير التقرير'); } }}><FilePdf size={17}/> تصدير PDF</button>
    </div></header>
    <section className="mr-filters mr-filters-report">
      <MarketingReportCampaignPicker
        options={options?.selections || []}
        value={selectionId}
        onChange={select}
        loading={optionsLoading}
        disabled={optionsLoading || !options}
        optionLabel={s=>s.name}
      />
    </section>
    {error && <div role="alert" className="mr-alert">{error}{!options && <button type="button" disabled={optionsLoading} onClick={() => void refreshOptions()}>إعادة المحاولة</button>}</div>}
    {options?.websiteMigrationPending && <p className="mr-note">نقل ارتباط الموقع إلى Google Ads لم يكتمل. نفّذ SQL الخاص بتوحيد تقرير الموقع؛ الارتباط القديم محفوظ حتى النقل.</p>}
    {progress && <p role="status" className="mr-progress">{progress}</p>}
    {selection&&!selection.mergeId&&!loading&&options?.mergeReady&&<p className="mr-note">لم تُربط الحملات الإعلانية بهذه الحملة المعتمدة بعد. استخدم دمج الحملات لإظهار بياناتها.</p>}
    {!optionsLoading && options && !options.selections.length && <p className="mr-empty">لا توجد حملات معتمدة في الداش بورد.</p>}
    {base ? <div ref={printRef}><ReportContent base={base} metrics={metrics} loading={loading}/></div> : !loading && options?.selections.length ? <div className="mr-empty">اختر الحملة المعتمدة لعرض التقرير تلقائيًا.</div> : null}
    {options && !options.mergeReady && <p className="mr-note">نفّذ SQL الخاص بالحملات المعتمدة للتقارير. جميع الارتباطات السابقة محفوظة.</p>}
    {options?.mergeReady && canMerge && options.hiddenMerges.some(m=>!m.planId) && <div className="mr-note mr-legacy-notice"><span>{options.hiddenMerges.filter(m=>!m.planId).length} دمج سابق محفوظ يحتاج اختيار الحملة الأساسية المعتمدة. لا يلزم إعادة ربط العملاء.</span><button type="button" disabled={loading||optionsLoading} onClick={()=>setEditor({merge:null})}>ربط الدمجات السابقة</button></div>}
    {options && (options.undatedCount>0 || !options.crmLinksReady) && <details className="mr-note"><summary>ملاحظات قائمة الحملات</summary>{options.undatedCount>0&&<p>{options.undatedCount} حملة إعلانية بدون تاريخ بداية موثق لم تظهر في اختيار الدمج.</p>}{!options.crmLinksReady&&<p>تهيئة ربط الحملات بـ CRM غير مكتملة؛ نفّذ SQL الخاص بربط التقارير.</p>}</details>}
    {crmEditor && selection && options && <ReportCrmLinksDialog key={selection.id} selection={selection} onClose={()=>setCrmEditor(false)} onSaved={()=>{setCrmEditor(false);void showReport();}}/>}
    {editor && options && <CampaignMergeDialog catalog={options.catalog} exclusions={options.exclusions||[]} onExclusionsChanged={()=>refreshOptions()} plans={options.plans} merges={options.merges} existing={editor.merge} initialPlanId={selection?.planId&&!selectedMerge?selection.planId:undefined} onClose={() => setEditor(null)} onSaved={id => { setEditor(null); select(''); void refreshOptions(id); }}/>}
  </main>;
}
