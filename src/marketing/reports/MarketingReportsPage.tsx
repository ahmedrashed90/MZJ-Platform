import { useEffect, useRef, useState } from 'react';
import { ArrowClockwise, ChartBar, FilePdf, GitMerge, LinkSimple } from '@phosphor-icons/react';
import { useAuth } from '../../auth/AuthContext';
import { hasPermission } from '../../systemAccess';
import { marketingFetch, marketingQuery } from '../api';
import { emptyMetrics, REPORT_PROVIDERS, type ReportBase, type ReportMerge, type ReportMetricResult, type ReportSelection } from '../../../shared/marketing-unified-report';
import type { PublishCatalogCampaign } from '../../../shared/publish-campaign-catalog';
import { CampaignMergeDialog, providerNames, REPORTS_API, campaignOptionName } from './CampaignMergeDialog';
import { ReportCrmLinksDialog } from './ReportCrmLinksDialog';
import { ReportContent, printMarketingReport } from './ReportContent';
import './marketingReports.css';

type ReportOptions = { selections: ReportSelection[]; catalog: PublishCatalogCampaign[]; merges: ReportMerge[]; mergeReady: boolean; crmLinksReady: boolean; undatedCount: number; hiddenMerges: ReportMerge[]; websiteMigrationPending: boolean };

export function MarketingReportsPage() {
  const { user } = useAuth();
  const canMerge = hasPermission(user, 'marketing.campaign.edit') || hasPermission(user, 'platform.superadmin');
  const [options, setOptions] = useState<ReportOptions | null>(null);
  const [selectionId, setSelectionId] = useState('');
  const [search, setSearch] = useState('');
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
  const selectedMerge = options?.merges.find(m => `merge:${m.id}` === selectionId);

  function select(id: string) {
    generation.current++; setSelectionId(id); setBase(null); setMetrics([]); setLoading(false); setProgress(''); setError('');
  }
  async function refreshOptions(next?: string) {
    const run = ++optionGeneration.current;
    setOptionsLoading(true); setError('');
    try {
      const result = await marketingFetch<ReportOptions>(`${REPORTS_API}?mode=options`);
      if (run !== optionGeneration.current) return;
      setOptions(result);
      if (next !== undefined) { select(next); setSearch(''); }
    } catch (e) { if (run === optionGeneration.current) setError(e instanceof Error ? e.message : 'تعذر تحميل الحملات'); }
    finally { if (run === optionGeneration.current) setOptionsLoading(false); }
  }
  useEffect(() => { void refreshOptions(); return () => { generation.current++; optionGeneration.current++; }; }, []);

  async function showReport() {
    if (!selection) return;
    const run = ++generation.current;
    setLoading(true); setError(''); setBase(null); setMetrics([]); setProgress('جاري قراءة الحملة وحالات العملاء…');
    try {
      const params = { target: selectionId };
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
  function optionLabel(s: ReportSelection) {
    const row = options?.catalog.find(c => `ad:${c.key}` === s.id);
    return row ? campaignOptionName(row, options!.catalog) : s.name;
  }
  const visible = options?.selections.filter(s => s.id === selectionId || `${s.name} ${s.detail}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) || [];
  return <main dir="rtl" className="mr-page">
    <header className="mr-page-header"><h1><ChartBar size={25}/> التقارير</h1><div className="mr-actions">
      {canMerge && <button type="button" disabled={!options?.mergeReady || loading || optionsLoading} onClick={() => setEditor({ merge: null })}><GitMerge size={17}/> دمج الحملات</button>}
      {canMerge && selectedMerge && <button type="button" disabled={loading || optionsLoading} onClick={() => setEditor({ merge: selectedMerge })}>تعديل / فك الدمج</button>}
      {canMerge && <button type="button" disabled={!selection || !options?.crmLinksReady || loading || optionsLoading} title={!selection ? 'اختر حملة أولًا' : !options?.crmLinksReady ? 'نفّذ تهيئة ربط CRM' : undefined} onClick={() => setCrmEditor(true)}><LinkSimple size={17}/> ربط الحملات بـ CRM</button>}
      <button type="button" disabled={!base || loading} onClick={() => { try { if (printRef.current) printMarketingReport(printRef.current, base?.plan.name || 'التقرير'); } catch (e) { setError(e instanceof Error ? e.message : 'تعذر تصدير التقرير'); } }}><FilePdf size={17}/> تصدير PDF</button>
    </div></header>
    <section className="mr-filters">
      <label className="mr-search"><span>بحث</span><input value={search} onChange={e => setSearch(e.target.value)} placeholder="اسم الحملة"/></label>
      <label className="mr-select"><span>الحملة الإعلانية</span><select value={selectionId} disabled={optionsLoading || !options} onChange={e => select(e.target.value)}><option value="">{optionsLoading ? 'جاري تحميل الحملات…' : 'اختر الحملة'}</option>{['merged', ...REPORT_PROVIDERS, 'website'].map(provider => { const items = visible.filter(s => provider === 'merged' ? s.kind === 'merged' : s.provider === provider); return items.length > 0 && <optgroup key={provider} label={provider === 'merged' ? 'الحملات المدمجة' : provider === 'website' ? 'الموقع الإلكتروني (Website)' : providerNames[provider as keyof typeof providerNames]}>{items.map(s => <option key={s.id} value={s.id}>{optionLabel(s)}</option>)}</optgroup>; })}</select></label>
      <button type="button" className="mr-primary" disabled={!selection || loading || optionsLoading} onClick={() => void showReport()}><ArrowClockwise size={16}/> {loading ? 'جاري التحميل…' : 'عرض التقرير'}</button>
    </section>
    {selection && !base && <div className="mr-selected"><strong dir="auto">{selection.name}</strong><small>{selection.detail}</small></div>}
    {error && <div role="alert" className="mr-alert">{error}{!options && <button type="button" disabled={optionsLoading} onClick={() => void refreshOptions()}>إعادة المحاولة</button>}</div>}
    {options?.websiteMigrationPending && <p className="mr-note">نقل ارتباط الموقع إلى Google Ads لم يكتمل. نفّذ SQL الخاص بتوحيد تقرير الموقع؛ الارتباط القديم محفوظ حتى النقل.</p>}
    {progress && <p role="status" className="mr-progress">{progress}</p>}
    {!optionsLoading && options && !options.selections.length && <p className="mr-empty">لا توجد حملات متاحة من نوفمبر 2026 فصاعدًا.</p>}
    {base ? <div ref={printRef}><ReportContent base={base} metrics={metrics} loading={loading}/></div> : !loading && options?.selections.length ? <div className="mr-empty">اختر الحملة ثم اضغط عرض التقرير.</div> : null}
    {options && (options.undatedCount > 0 || !options.mergeReady || !options.crmLinksReady || (canMerge && options.hiddenMerges.length > 0)) && <details className="mr-note"><summary>ملاحظات قائمة الحملات</summary>{options.undatedCount > 0 && <p>{options.undatedCount} حملة بدون تاريخ بداية موثق لم تظهر في القائمة.</p>}{!options.mergeReady && <p>تهيئة دمج الحملات غير مكتملة؛ نفّذ SQL الخاص بالمرحلة الثانية.</p>}{!options.crmLinksReady && <p>تهيئة ربط الحملات بـ CRM غير مكتملة؛ نفّذ SQL الخاص بربط التقارير.</p>}{canMerge && options.hiddenMerges.map((m, i) => <button type="button" disabled={loading} key={m.id} onClick={() => setEditor({ merge: m })}>إدارة دمج سابق: {m.name || i + 1}</button>)}</details>}
    {crmEditor && selection && options && <ReportCrmLinksDialog key={selection.id} selection={selection} onClose={()=>setCrmEditor(false)} onSaved={()=>{setCrmEditor(false);void showReport();}}/>}
    {editor && options && <CampaignMergeDialog catalog={options.catalog} merges={options.merges} existing={editor.merge} onClose={() => setEditor(null)} onSaved={id => { setEditor(null); select(''); void refreshOptions(id); }}/>}
  </main>;
}
