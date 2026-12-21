import { Fragment, useEffect, useMemo, useState } from 'react';
import { campaignPreparationLines, hasCompleteCampaignLink } from '../../../shared/marketing-campaign-link-order';
import { classifyWorkPublicationTiming, saudiCalendarDay } from '../../../shared/marketing-publication-timing';
import { sortProductsByPublishDate } from './strategyProductOrder';
import { campaignLinkBatch } from './campaignLinkBatch';
import { CalendarBlank, CaretDown, CaretLeft, CaretRight, CheckCircle, FolderOpen, LinkSimple, MagnifyingGlass, PaperPlaneTilt, Trash, WarningCircle, Stack, ShieldCheck, ArrowsClockwise, ImageSquare } from '@phosphor-icons/react';
import { Modal } from '../../components/Modal';
import { Empty, Readiness, Status, W, WorkAlert } from './components';
import { showDate, useWorkQuery, workGet, workPost } from './api';
import { marketingFetch } from '../api';
import type { CampaignGoalOption } from '../../../shared/marketing-campaign-goals';
import { adMediaUrl, type CampaignAdDetail } from '../../../shared/campaign-ad-details';
import { publishCatalogProvider, type PublishCatalogList, type PublishCatalogCampaign, type PublishCatalogDetails } from '../../../shared/publish-campaign-catalog';
import type { WorkPlanLine } from '../../../shared/marketing-workflow';
import { PlanExecutorDates } from './PlanExecutorDates';
import { TaskDetail, RatingStars } from './TaskDetail';
import { groupDraftIdeas, ideaTaskCategory } from './strategyIdeaCategories';
import './strategyDrafts.css';
import { PublishingPlatformIcon, PublishingProductLabel } from './PublishingWorkspace';

/** Strategy flow (second flow). Native agenda/campaign screens are unchanged;
 * these components only render drafts created from «إنشاء التكليفات». */
import { LifecycleTimeline } from './LifecycleTimeline';
import { StrategyProductsTable, type StrategyDraft, type StrategyDraftIdea, type StrategyDraftPlatform } from './StrategyProductsTable';
import { publishTypeFullLabel } from '../../../shared/marketing-publish-kinds';

export { PlanProductsSection, PlanProductsTable, StrategyProductsTable } from './StrategyProductsTable';
export type { StrategyDraft, StrategyDraftIdea, StrategyDraftPlatform } from './StrategyProductsTable';

const kindName = (kind: string) => kind === 'campaign' ? W.campaign : W.agenda;
const mediaName = (kind: string) => kind === 'video' ? W.video : W.image;
const period = (from: string | null, to: string | null) => from ? `${showDate(from)} — ${to ? showDate(to) : 'غير محدد'}` : 'تُحدد من تواريخ الأفكار';

/** Outside view = summary only, same layout family as the agenda/campaign card. */
export function StrategyDraftCard({ draft, onOpen, onReport }: { draft: StrategyDraft; onOpen: () => void; onReport: () => void }) {
  const readiness = draft.productCount ? Math.round(draft.readyCount * 100 / draft.productCount) : 0;
  return <article className="mkw-dashboard-publish-card mkw-strategy-draft-card" aria-label={`مسودة ${kindName(draft.kind)} ${draft.name}`}>
    <div className="mkw-dashboard-publish-card-head">
      <div className="mkw-dashboard-publish-head-main">
        <span className="mkw-code">{draft.planNo || 'الكود يُحدد عند الإرسال للمراجعة'}</span>
        <h3>{draft.name}</h3>
        <div className="mkw-dashboard-publish-meta-line">
          <span className="mkw-kind-label">{kindName(draft.kind)}</span>
          <span className="mkw-muted">{draft.platforms.map(platform => platform.name).filter(Boolean).join(' • ') || 'لم تُحدد المنصات بعد'}</span>
        </div>
        <span className="mkw-muted">تاريخ الإنشاء: {showDate(draft.createdAt)}</span>
      </div>
      <div className="mkw-plan-status-badges"><span className="mkw-strategy-draft-badge">مسودة {kindName(draft.kind)}</span></div>
    </div>
    <div className="mkw-dashboard-publish-stats">
      <div><small>{draft.kind === 'agenda' ? 'فترة نشر الأجندة' : 'فترة التمويل'}</small><strong>{period(draft.periodFrom, draft.periodTo)}</strong></div>
      <div><small>عدد الأفكار</small><strong>{draft.ideaCount}</strong></div>
      <div><small>عدد المنصات</small><strong>{draft.platforms.length}</strong></div>
      <div><small>تم التنفيذ</small><strong>{draft.executedCount} / {draft.productCount}</strong></div>
    </div>
    <div className="mkw-dashboard-publish-progress-wrap">
      <Readiness value={readiness} label="جاهزية المسودة"/>
      <div className="mkw-dashboard-publish-quick-stats">
        <span>جاهز للإرسال: <strong>{draft.readyCount}</strong> / {draft.productCount}</span>
        <span>تم الإعداد: <strong>{draft.configuredCount}</strong> / {draft.productCount}</span>
      </div>
    </div>
    <div className="mkw-dashboard-publish-actions">
      <button type="button" className="secondary" onClick={onReport}><CalendarBlank size={17}/>التقرير</button>
      <button type="button" className="primary" onClick={onOpen}><FolderOpen size={17}/>فتح المسودة</button>
    </div>
  </article>;
}

export function StrategyDraftReport({ draftId, onClose }: { draftId: string; onClose: () => void }) {
  const query = useWorkQuery<{ draft: StrategyDraft | null }>('strategy_report', { draftId });
  const draft = query.data?.draft;
  return <Modal open title={`التقرير${draft ? ` — ${draft.name}` : ''}`} onClose={onClose} className="mkw-fullscreen mkw-plan-report-modal">
    <div className="mkw mkw-plan-report"><WorkAlert>{query.error}</WorkAlert>
      {!draft ? <Empty>{query.loading ? W.loading : W.noData}</Empty> : <>
        <div className="mkw-section-title"><div><span className="mkw-code">{draft.planNo || '—'}</span><strong>مسودة {kindName(draft.kind)} · {draft.name}</strong></div><span className="mkw-strategy-draft-badge">مسودة</span></div>
        <PlanExecutorDates draftId={draftId}/>
        <StrategyProductsTable draft={draft}/>
      </>}
    </div>
  </Modal>;
}

type EntryForm = { scheduledOn: string; fundingOn: string; platforms: Record<string, Record<string, string>> };
type CatalogPlatform = { platformId: string; platformName: string; platformCode: string;
  postTypes: Array<{ id: string; name: string; width: number | null; height: number | null; mediaKinds: Array<'image' | 'video'> }> };
function formFromIdea(idea: StrategyDraftIdea): EntryForm {
  const platforms: EntryForm['platforms'] = {};
  for (const platform of idea.platforms) platforms[platform.platformId] = Object.fromEntries(platform.postTypes.map(type => [type.postTypeId, String(type.budget ?? '')]));
  return { scheduledOn: idea.publishOn || '', fundingOn: idea.fundingOn || '', platforms };
}
const money = (value: number) => value.toLocaleString('ar-SA-u-nu-latn', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function formPlatforms(form: EntryForm, campaign: boolean): StrategyDraftPlatform[] {
  return Object.entries(form.platforms).map(([platformId, types]) => ({ platformId,
    postTypes: Object.entries(types).map(([postTypeId, budget]) => ({ postTypeId, budget: (campaign ? budget : 0) as unknown as number })) }));
}

/** Inside view: ideas → ONE step: dates on top, then one row per platform with
 * its publish types (budget per type for a campaign) and the campaign goal.
 * «إرسال للمراجعة» does not wait for execution; preparation does. */
export function StrategyDraftEditor({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const query = useWorkQuery<{ draft: StrategyDraft; platforms: CatalogPlatform[] }>('strategy_draft', { id });
  const draft = query.data?.draft;
  const catalog = query.data?.platforms || [];
  const campaign = draft?.kind === 'campaign';
  const goalsQuery = useWorkQuery<{ goals: CampaignGoalOption[]; migrationRequired: boolean }>('campaign_goal_settings', {}, campaign);
  const goalOptions = goalsQuery.data?.goals || [];
  const [selectedId, setSelectedId] = useState(''), [filter, setFilter] = useState<'all' | 'incomplete' | 'ready'>('all');
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<EntryForm | null>(null), [dirty, setDirty] = useState(false);
  const [dateDirty, setDateDirty] = useState(false), [configurationDirty, setConfigurationDirty] = useState(false);
  const [goals, setGoals] = useState<Record<string, string[]>>({});
  const [campaignEndOn, setCampaignEndOn] = useState('');
  const [submissionNote, setSubmissionNote] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  const ideas = draft?.ideas || [];
  const selected = ideas.find(idea => idea.id === selectedId) || null;
  useEffect(() => { if (!selectedId && ideas.length) setSelectedId((ideas.find(idea => !idea.configured) || ideas[0]).id); }, [ideas.length, selectedId]);
  useEffect(() => { if (selected) { setForm(formFromIdea(selected)); setDirty(false); setDateDirty(false); setConfigurationDirty(false); } }, [selected?.id]);
  useEffect(() => { if (draft) setGoals(Object.fromEntries(draft.platformGoals.map(row => [row.platformId, row.goalIds]))); }, [draft?.id, JSON.stringify(draft?.platformGoals)]);
  useEffect(() => { setCampaignEndOn(draft?.campaignEndOn || ''); }, [draft?.id, draft?.campaignEndOn]);
  useEffect(() => { setSubmissionNote(draft?.submissionNote || ''); }, [draft?.id, draft?.submissionNote]);
  const usedPlatforms = draft?.platforms || [];
  const platformsWithoutGoal = campaign ? usedPlatforms.filter(platform => !(draft!.platformGoals.find(row => row.platformId === platform.platformId)?.goalIds.length)) : [];
  const allReady = Boolean(draft && ideas.length && ideas.every(idea => idea.ready) && !platformsWithoutGoal.length);
  const term = search.trim().toLocaleLowerCase('ar');
  const visibleIdeas = ideas.filter(idea => (filter === 'all' || (filter === 'ready' ? idea.ready : !idea.ready)) &&
    (!term || [idea.ideaName, idea.ideaCode, idea.assignmentNo, idea.taskNo, ideaTaskCategory(idea)].some(value => String(value || '').toLocaleLowerCase('ar').includes(term))));
  const groupedIdeas = groupDraftIdeas(visibleIdeas);
  const selectedIndex = ideas.findIndex(idea => idea.id === selectedId);
  const producedIds = new Set(selected?.formats.map(format => format.id) || []);
  const rows = selected ? catalog.map(platform => ({ ...platform, postTypes: platform.postTypes.filter(type => type.mediaKinds.includes(selected.mediaKind)) })) : [];
  const usable = rows.filter(row => row.postTypes.length), unusable = rows.filter(row => !row.postTypes.length);
  const ideaBudget = form ? Object.values(form.platforms).reduce((sum, types) => sum + Object.values(types).reduce((total, value) => total + (Number(value) || 0), 0), 0) : 0;
  const selectedCount = form ? Object.values(form.platforms).reduce((sum, types) => sum + Object.keys(types).length, 0) : 0;
  const readiness = draft?.productCount ? Math.round(draft.readyCount * 100 / draft.productCount) : 0;

  async function run(action: string, body: Record<string, unknown>, done: string) {
    setBusy(true); setError(''); setMessage('');
    try { await workPost(action, body); await query.reload(); onChanged(); setMessage(done); return true; }
    catch (failure) { setError(failure instanceof Error ? failure.message : W.invalid); return false; }
    finally { setBusy(false); }
  }
  async function submitForReview() {
    if (!draft || busy || !allReady || dirty) return;
    setBusy(true); setError(''); setMessage('');
    try {
      // Keep a draft note even if plan creation fails, and include it in the
      // native review history once the plan is successfully submitted.
      if (submissionNote.trim() !== (draft.submissionNote || ''))
        await workPost('strategy_save_draft', { draftId: draft.id, submissionNote });
      await workPost('strategy_submit_draft', { draftId: draft.id });
      await query.reload(); onChanged(); onClose();
    } catch (failure) { setError(failure instanceof Error ? failure.message : W.invalid); }
    finally { setBusy(false); }
  }
  async function saveCampaignEnd() {
    if (!draft || draft.kind !== 'campaign') return;
    const fundingDates = ideas.map(idea => idea.fundingOn).filter(Boolean).sort() as string[];
    if (campaignEndOn && (!/^20\d{2}-\d{2}-\d{2}$/.test(campaignEndOn) ||
      (fundingDates.length > 0 && campaignEndOn < fundingDates[fundingDates.length - 1]))) {
      setError('نهاية الحملة يجب ألا تسبق تواريخ تمويل الأفكار.'); return;
    }
    await run('strategy_save_draft', { draftId: draft.id, campaignEndOn }, 'تم حفظ تاريخ نهاية الحملة');
  }
  function selectIdea(nextId: string) {
    if (nextId === selectedId) return;
    if (dirty && !window.confirm('توجد تعديلات غير محفوظة على الفكرة الحالية. الانتقال بدون حفظ؟')) return;
    setSelectedId(nextId);
  }
  function update(next: (current: EntryForm) => EntryForm, scope: 'dates' | 'configuration' = 'configuration') {
    setForm(current => current ? next(current) : current); setDirty(true); setMessage('');
    if (scope === 'dates') setDateDirty(true); else setConfigurationDirty(true);
  }
  function togglePlatform(platformId: string, checked: boolean) {
    update(current => { const platforms = { ...current.platforms };
      if (checked) platforms[platformId] = platforms[platformId] || {}; else delete platforms[platformId];
      return { ...current, platforms }; });
  }
  function toggleType(platformId: string, postTypeId: string) {
    update(current => { const types = { ...(current.platforms[platformId] || {}) };
      if (types[postTypeId] !== undefined) delete types[postTypeId]; else types[postTypeId] = '';
      return { ...current, platforms: { ...current.platforms, [platformId]: types } }; });
  }
  function toggleGoal(platformId: string, goalId: string) {
    setGoals(current => { const list = current[platformId] || [];
      return { ...current, [platformId]: list.includes(goalId) ? list.filter(value => value !== goalId) : [...list, goalId] }; });
    setDirty(true); setConfigurationDirty(true); setMessage('');
  }
  function validate(): string {
    if (!form || !draft) return W.invalid;
    if (campaign && !form.fundingOn) return 'حدد تاريخ التمويل';
    if (!campaign && !form.scheduledOn) return 'حدد تاريخ النشر';
    const entries = Object.entries(form.platforms);
    if (!entries.length) return 'اختر منصة واحدة على الأقل';
    if (entries.some(([, types]) => !Object.keys(types).length)) return 'اختر نوع نشر واحدًا على الأقل لكل منصة محددة';
    if (campaign && entries.some(([, types]) => Object.values(types).some(value => value === '' || !(Number(value) >= 0)))) return 'أدخل ميزانية لكل نوع نشر';
    return '';
  }
  function goalsPayload(extraPlatformIds: string[]) {
    const ids = [...new Set([...usedPlatforms.map(platform => platform.platformId), ...extraPlatformIds])];
    return ids.map(platformId => ({ platformId, goalIds: goals[platformId] || [] }));
  }
  async function saveIdea() {
    if (!selected || !form || !draft) return;
    const problem = validate();
    if (problem) { setError(problem); return; }
    setBusy(true); setError(''); setMessage('');
    try {
      await workPost('strategy_save_entry', { draftId: draft.id, entryId: selected.id, version: selected.version,
        ...(campaign ? { fundingOn: form.fundingOn } : { scheduledOn: form.scheduledOn }), platforms: formPlatforms(form, campaign) });
      if (campaign) await workPost('strategy_save_draft', { draftId: draft.id, platformGoals: goalsPayload(Object.keys(form.platforms)) });
      await query.reload(); onChanged(); setDirty(false); setDateDirty(false); setConfigurationDirty(false); setMessage('تم حفظ إعداد الفكرة');
    } catch (failure) { setError(failure instanceof Error ? failure.message : W.invalid); }
    finally { setBusy(false); }
  }
  /** Save dates alone, even when no platform, publication type, goal or budget
   * has been entered. Keep unsaved publication settings in the editor. */
  async function saveDates() {
    if (!selected || !form || !draft) return;
    const date = campaign ? form.fundingOn : form.scheduledOn;
    if (!/^20\d\d-\d\d-\d\d$/.test(date)) {
      setError(campaign ? 'حدد تاريخ تمويل صحيحًا أولًا' : 'حدد تاريخ نشر صحيحًا أولًا'); return;
    }
    setBusy(true); setError(''); setMessage('');
    try {
      await workPost('strategy_save_entry_dates', { draftId: draft.id, entryId: selected.id, version: selected.version,
        ...(campaign ? { fundingOn: form.fundingOn } : { scheduledOn: form.scheduledOn }) });
      await query.reload(); onChanged(); setDateDirty(false); setDirty(configurationDirty);
      setMessage(campaign ? 'تم حفظ تاريخ التمويل. تاريخ النشر يُقرأ من الأجندة المرتبطة.' : 'تم حفظ تاريخ النشر، ويمكن استكمال أنواع النشر لاحقًا');
    } catch (failure) { setError(failure instanceof Error ? failure.message : W.invalid); }
    finally { setBusy(false); }
  }

  /** Same platforms/types (and budgets) for ideas not configured yet; each idea
   * keeps its own dates, and only types matching its media are copied. */
  async function copyToIncomplete() {
    if (!form || !draft || !selected) return;
    const problem = validate();
    if (problem) { setError(problem); return; }
    const targets = ideas.filter(idea => idea.id !== selected.id && !idea.configured);
    if (!targets.length) { setMessage('كل الأفكار الأخرى معدّة بالفعل'); return; }
    if (!window.confirm(`تطبيق نفس المنصات وأنواع النشر${campaign ? ' والميزانيات' : ''} على ${targets.length} فكرة غير مكتملة؟ تاريخ كل فكرة يظل كما هو.`)) return;
    setBusy(true); setError(''); setMessage('');
    let done = 0; const skipped: string[] = [];
    try {
      for (const idea of targets) {
        const platforms = formPlatforms(form, campaign).map(platform => ({ ...platform, postTypes: platform.postTypes.filter(type =>
          catalog.find(row => row.platformId === platform.platformId)?.postTypes.find(row => row.id === type.postTypeId)?.mediaKinds.includes(idea.mediaKind)) }))
          .filter(platform => platform.postTypes.length);
        const plannedOn = campaign ? idea.fundingOn || form.fundingOn : idea.scheduledOn || form.scheduledOn;
        if (!platforms.length || !plannedOn) { skipped.push(idea.ideaName); continue; }
        await workPost('strategy_save_entry', { draftId: draft.id, entryId: idea.id, version: idea.version,
          ...(campaign ? { fundingOn: plannedOn } : { scheduledOn: plannedOn }), platforms });
        done++;
      }
      if (campaign) await workPost('strategy_save_draft', { draftId: draft.id, platformGoals: goalsPayload(Object.keys(form.platforms)) });
      setMessage(`تم تطبيق الإعداد على ${done} فكرة${skipped.length ? ` · لم يُطبق على: ${skipped.join('، ')} (نوع الوسائط مختلف)` : ''}`);
    } catch (failure) { setError(failure instanceof Error ? failure.message : W.invalid); }
    finally { setBusy(false); await query.reload(); onChanged(); }
  }

  return <Modal open title={draft ? `مسودة ${kindName(draft.kind)} — ${draft.name}` : 'المسودة'} onClose={onClose} className="mkw-strategy-draft-modal">
    <div className="mkw mkw-strategy-draft-editor">
      {!draft ? <Empty>{query.loading ? W.loading : query.error || W.noData}</Empty> : <>
        {!!draft.revisionNote && <section className="mkw-plan-review-note" aria-label="ملاحظة المراجع"><strong>مطلوب تعديل</strong><p style={{ whiteSpace: 'pre-wrap' }}>{draft.revisionNote}</p></section>}
        <section className="mkw-sd-hero">
          <div className="mkw-sd-hero-title">
            <span className="mkw-code">{draft.planNo || 'الكود يُحدد عند الإرسال للمراجعة'}</span>
            <h2>أفكار {kindName(draft.kind)} · {draft.name}</h2>
            <div className="mkw-sd-chips"><span className="mkw-strategy-draft-badge">مسودة {kindName(draft.kind)}</span><span>تاريخ الإنشاء: {showDate(draft.createdAt)}</span><span>جاهز للإرسال: {draft.readyCount} من {draft.productCount}</span></div>
          </div>
          <div className="mkw-sd-tiles">
            <div><small>عدد الأفكار</small><strong>{draft.ideaCount}</strong></div>
            <div><small>مكتمل الإعداد</small><strong>{draft.configuredCount}<em>/ {draft.productCount}</em></strong></div>
            <div><small>تم التنفيذ</small><strong>{draft.executedCount}<em>/ {draft.productCount}</em></strong></div>
            <div><small>{draft.kind === 'agenda' ? 'فترة نشر الأجندة' : 'فترة التمويل'}</small><strong className="mkw-sd-period">{period(draft.periodFrom, draft.periodTo)}</strong></div>
          </div>
          <Readiness value={readiness} label={`تقدم إعداد المسودة: ${readiness}%`}/>
          {draft.canEdit && <div className="mkw-sd-management" aria-label="إجراءات المسودة">
            <p className={allReady && !dirty ? 'mkw-sd-ready-note' : 'mkw-muted'}>{dirty ? 'احفظ تعديلات الفكرة الحالية قبل إرسال المسودة للمراجعة.'
              : allReady ? 'جميع الأفكار مكتملة وجاهزة للمراجعة.'
                : `المسودة محفوظة · يمكنك استكمال إعداد الأفكار لاحقًا (${draft.readyCount} من ${draft.productCount} مكتمل).`}</p>
            <div className="mkw-sd-submit-note-group">
              <button type="button" className="primary mkw-sd-submit" disabled={busy || !allReady || dirty}
                onClick={() => void submitForReview()}><PaperPlaneTilt size={18}/>إرسال للمراجعة</button>
              <label className="mkw-sd-review-note" htmlFor="mkw-sd-review-note-input">ملاحظة للمراجعة (اختياري)
                <textarea id="mkw-sd-review-note-input" value={submissionNote} maxLength={10000} rows={3}
                  disabled={busy} onChange={event => setSubmissionNote(event.target.value)}
                  placeholder="اكتب ملاحظتك للمراجع قبل إرسال الحملة أو الأجندة"/>
              </label>
              <div className="mkw-sd-review-note-actions">
                <small>تُحفظ الملاحظة عند الإرسال، ويمكن حفظها مع المسودة قبل ذلك.</small>
                <button type="button" className="secondary" disabled={busy || submissionNote.trim() === (draft.submissionNote || '')}
                  onClick={() => void run('strategy_save_draft', { draftId: draft.id, submissionNote }, 'تم حفظ ملاحظة المراجعة')}>
                  حفظ الملاحظة
                </button>
              </div>
            </div>
            <button type="button" className="secondary mkw-sd-delete" disabled={busy} onClick={() => { if (window.confirm('حذف المسودة؟ لن يتم حذف التاسكات أو المنتجات.')) void run('strategy_delete_draft', { draftId: draft.id }, 'تم حذف المسودة').then(ok => { if (ok) onClose(); }); }}><Trash size={17}/>حذف المسودة</button>
          </div>}
        </section>
        {campaign && <section className="mkw-sd-campaign-end" aria-label="فترة الحملة">
          <label htmlFor="mkw-sd-campaign-end-input">تاريخ نهاية الحملة
            <input id="mkw-sd-campaign-end-input" type="date" value={campaignEndOn} disabled={!draft.canEdit || busy}
              min={(ideas.map(idea => idea.fundingOn).filter(Boolean).sort() as string[]).at(-1) || undefined}
              onChange={event => setCampaignEndOn(event.target.value)}/>
          </label>
          <small>تاريخ مستقل عن تمويل كل فكرة. يُحفظ مع مسودة الحملة ويظهر بعد إرسالها للمراجعة.</small>
          {draft.canEdit && <button type="button" className="secondary" disabled={busy || campaignEndOn === (draft.campaignEndOn || '')}
            onClick={() => void saveCampaignEnd()}>حفظ تاريخ نهاية الحملة</button>}
        </section>}
        <PlanExecutorDates draftId={draft.id}/>
        <WorkAlert>{query.error || error}</WorkAlert><WorkAlert success>{message}</WorkAlert>
        <div className="mkw-strategy-draft-layout">
          <aside className="mkw-strategy-draft-ideas" aria-label="أفكار المسودة">
            <div className="mkw-sd-sidebar-head"><strong>أفكار {kindName(draft.kind)} ({ideas.length})</strong><span>{draft.readyCount} جاهزة</span></div>
            <label className="mkw-sd-search"><MagnifyingGlass size={18}/><input type="search" placeholder="ابحث باسم الفكرة أو كود الفكرة" aria-label="البحث في أفكار المسودة" value={search} onChange={event => setSearch(event.target.value)}/></label>
            <div className="mkw-sd-filter" role="tablist">
              {([['all', `الكل (${ideas.length})`], ['incomplete', `غير مكتمل (${ideas.filter(idea => !idea.ready).length})`], ['ready', `مكتمل (${draft.readyCount})`]] as const).map(([key, label]) =>
                <button key={key} type="button" role="tab" aria-selected={filter === key} onClick={() => setFilter(key)}>{label}</button>)}
            </div>
            {groupedIdeas.map(group => <section className="mkw-sd-category-group" key={group.category} aria-label={`تصنيف ${group.category}`}>
              <h3 className="mkw-sd-category-heading">{group.category}<span>{group.items.length}</span></h3>
              {group.items.map(idea => <button type="button" key={idea.id} className={`mkw-strategy-draft-idea ${idea.id === selectedId ? 'is-active' : ''} ${idea.ready ? 'is-ready' : 'is-incomplete'}`}
              onClick={() => selectIdea(idea.id)}>
              <span className="mkw-sd-idea-index">{ideas.indexOf(idea) + 1}</span>
              <span className="mkw-sd-idea-body">
                <strong>{idea.ideaName}</strong>
                <small>{mediaName(idea.mediaKind)} · <span dir="ltr">{idea.assignmentNo}</span></small>
                <span className="mkw-sd-idea-flags">
                  <span className={idea.configured ? 'is-ok' : 'is-wait'}>{idea.configured ? `${idea.platforms.length} منصة` : 'الإعداد ناقص'}</span>
                  <span className={idea.executed ? 'is-ok' : 'is-info'}>{idea.executed ? 'منفذة' : 'لم تُنفذ بعد'}</span>
                </span>
              </span>
              {idea.ready ? <CheckCircle size={18} weight="fill" className="mkw-sd-ok"/> : <WarningCircle size={18} weight="fill" className="mkw-sd-warn"/>}
            </button>)}
            </section>)}
            {!visibleIdeas.length && <Empty>لا توجد أفكار في هذا الفلتر</Empty>}
          </aside>
          <section className="mkw-strategy-draft-panel">
            {!selected || !form ? <Empty>اختر فكرة من القائمة.</Empty> : <>
              <header className="mkw-sd-idea-head">
                <div><div className="mkw-sd-idea-heading"><strong>{selected.ideaName}</strong><span className={`mkw-publish-timing ${selected.executed ? 'is-on-time' : 'is-pending'}`}>{selected.executed ? 'تم التنفيذ والاعتماد' : 'لم يتم التنفيذ بعد'}</span></div>
                  <div className="mkw-sd-chips"><span>{mediaName(selected.mediaKind)}</span><span>{selected.category || 'بدون تصنيف'}</span><span dir="ltr">{selected.taskNo}</span><span>المنفذ: {selected.assigneeName || '—'}</span><span>موعد التسليم: {showDate(selected.dueOn)}</span></div></div>
                <nav className="mkw-sd-idea-nav" aria-label="التنقل بين الأفكار">
                  <button type="button" className="secondary" disabled={selectedIndex <= 0} title="الفكرة السابقة" onClick={() => selectIdea(ideas[selectedIndex - 1].id)}><CaretRight size={18}/></button>
                  <span>الفكرة {selectedIndex + 1} من {ideas.length}</span>
                  <button type="button" className="secondary" disabled={selectedIndex >= ideas.length - 1} title="الفكرة التالية" onClick={() => selectIdea(ideas[selectedIndex + 1].id)}><CaretLeft size={18}/></button>
                </nav>
              </header>
              {!!selected.missing.length && <div className="mkw-sd-missing"><WarningCircle size={16} weight="fill"/>{selected.missing.join(' · ')}</div>}
              <div className="mkw-sd-setup">
                <div className="mkw-sd-setup-top">
                  <div className={`mkw-sd-date-field ${campaign ? 'mkw-sd-agenda-date' : ''}`}>
                    <label>تاريخ النشر <CalendarBlank size={17}/></label>
                    {campaign ? <><output className="mkw-sd-date-output" aria-label="تاريخ النشر من مسودة الأجندة">{selected.publishOn ? showDate(selected.publishOn) : 'غير محدد في الأجندة'}</output>
                      <small>{selected.agendaName ? `مرتبط بأجندة «${selected.agendaName}» · التعديل من مسودة الأجندة` : 'لا توجد أجندة مرتبطة بنفس التكليف لهذه الفكرة'}</small></>
                      : <input type="date" value={form.scheduledOn} disabled={!draft.canEdit || busy} onChange={event => update(current => ({ ...current, scheduledOn: event.target.value }), 'dates')}/>}
                  </div>
                  {campaign && <div className="mkw-sd-date-field mkw-sd-funding-date"><label htmlFor="mkw-sd-funding-input">تاريخ التمويل <CalendarBlank size={17}/></label><input id="mkw-sd-funding-input" type="date" value={form.fundingOn} disabled={!draft.canEdit || busy} onChange={event => update(current => ({ ...current, fundingOn: event.target.value }), 'dates')}/><small>مستقل عن تاريخ النشر في الأجندة</small></div>}
                  {draft.canEdit && <button type="button" className="primary mkw-sd-save-dates" disabled={busy || !(campaign ? form.fundingOn : form.scheduledOn)} onClick={() => void saveDates()}><CalendarBlank size={17}/>{campaign ? (dateDirty ? 'حفظ تاريخ التمويل *' : 'حفظ تاريخ التمويل') : (dateDirty ? 'حفظ تاريخ النشر *' : 'حفظ تاريخ النشر')}</button>}
                  <div className="mkw-sd-summary"><strong>{Object.keys(form.platforms).length}</strong> منصة · <strong>{selectedCount}</strong> نوع نشر{campaign && <> · الإجمالي <strong>{money(ideaBudget)}</strong> ر.س</>}</div>
                  {draft.canEdit && <small className="mkw-sd-date-note">{campaign ? 'تاريخ النشر مأخوذ من الأجندة المرتبطة بنفس الفكرة. يمكن حفظ التمويل دون إدخال الميزانيات.' : 'يمكن حفظ تاريخ النشر لكل فكرة الآن دون إدخال المنصات أو استكمال إعداد النشر.'}</small>}
                </div>
                <div className={`mkw-sd-rows ${campaign ? 'is-campaign' : ''}`} role="table" aria-label="المنصات وأنواع النشر">
                  <div className="mkw-sd-row mkw-sd-row-head" role="row"><span role="columnheader">المنصة</span><span role="columnheader">{campaign ? 'أنواع النشر والميزانية (ر.س)' : 'أنواع النشر'}</span>{campaign && <span role="columnheader">الهدف من الحملة</span>}</div>
                  {usable.map(platform => {
                    const checked = Boolean(form.platforms[platform.platformId]);
                    const chosen = form.platforms[platform.platformId] || {};
                    const platformGoals = goals[platform.platformId] || [];
                    return <div key={platform.platformId} role="row" className={`mkw-sd-row ${checked ? 'is-checked' : ''}`}>
                      <label className="mkw-sd-row-platform" role="cell"><input type="checkbox" disabled={!draft.canEdit || busy} checked={checked} onChange={event => togglePlatform(platform.platformId, event.target.checked)}/><strong>{platform.platformName}</strong></label>
                      <div className="mkw-sd-row-types" role="cell">
                        {platform.postTypes.map(type => {
                          const on = chosen[type.id] !== undefined;
                          return <span key={type.id} className={`mkw-sd-pill ${on ? 'is-on' : ''}`}>
                            <button type="button" disabled={!draft.canEdit || busy} aria-pressed={on} onClick={() => { if (!checked) togglePlatform(platform.platformId, true); toggleType(platform.platformId, type.id); }}>
                              {type.name}{producedIds.has(type.id) && <i title="مقاس منفذ في التاسك">●</i>}</button>
                            {campaign && on && <input type="number" min={0} step="0.01" inputMode="decimal" placeholder="الميزانية" aria-label={`ميزانية ${platform.platformName} ${type.name}`} disabled={!draft.canEdit || busy}
                              value={chosen[type.id]} onChange={event => { const value = event.target.value; update(current => ({ ...current, platforms: { ...current.platforms, [platform.platformId]: { ...current.platforms[platform.platformId], [type.id]: value } } })); }}/>}
                          </span>;
                        })}
                      </div>
                      {campaign && <div className="mkw-sd-row-goals" role="cell">
                        {checked ? goalOptions.map(goal => <button type="button" key={goal.id} disabled={!draft.canEdit || busy} aria-pressed={platformGoals.includes(goal.id)}
                          className={`mkw-sd-goal ${platformGoals.includes(goal.id) ? 'is-on' : ''}`} onClick={() => toggleGoal(platform.platformId, goal.id)}>{goal.name}</button>)
                          : <small className="mkw-muted">اختر المنصة أولًا</small>}
                        {checked && !goalOptions.length && <small className="mkw-muted">{goalsQuery.data?.migrationRequired ? 'حدّث أهداف الحملات من الإعدادات' : 'لا توجد أهداف في الإعدادات'}</small>}
                      </div>}
                    </div>;
                  })}
                  {!usable.length && <Empty>لا توجد منصات فعالة مناسبة.</Empty>}
                </div>
                {!!unusable.length && <small className="mkw-muted">غير متاحة لـ{mediaName(selected.mediaKind)}: {unusable.map(row => row.platformName).join('، ')}</small>}
                <small className="mkw-muted mkw-sd-legend"><i>●</i> مقاس منفذ في التاسك</small>
              </div>
              {draft.canEdit && <div className="mkw-sd-panel-actions">
                <button type="button" className="secondary" disabled={busy} onClick={() => void copyToIncomplete()}>تطبيق نفس الإعداد على الأفكار غير المكتملة</button>
                <button type="button" className="primary" disabled={busy} onClick={() => void saveIdea()}>{dirty ? 'حفظ إعداد الفكرة *' : 'حفظ إعداد الفكرة'}</button>
              </div>}
            </>}
          </section>
        </div>

        <LifecycleTimeline entries={draft.timeline || []} />
      </>}
    </div>
  </Modal>;
}

/** Strategy plans: caption + hashtags before the product is delivered. The
 * post link (نشر في الموعد / تأخر) is entered from «فتح» after delivery. */
export function StrategyLineCopyModal({ line, onClose, onChanged }: { line: WorkPlanLine; onClose: () => void; onChanged: () => void | Promise<void> }) {
  const [caption, setCaption] = useState(String(line.caption || '')), [hashtags, setHashtags] = useState(String(line.hashtags || ''));
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  async function save() {
    setBusy(true); setError(''); setMessage('');
    try { await workPost('strategy_save_line_copy', { lineId: line.id, caption, hashtags }); await onChanged(); setMessage('تم حفظ الكابشن والهاشتاج'); }
    catch (failure) { setError(failure instanceof Error ? failure.message : W.invalid); }
    finally { setBusy(false); }
  }
  return <Modal open level={1} title={`الكابشن والهاشتاج — ${line.idea_name}`} onClose={onClose} className="mkw-modal">
    <div className="mkw mkw-strategy-copy">
      <div className="mkw-sd-chips"><span>{line.platform_name || '—'} · {(line.post_type_name ? publishTypeFullLabel(line.post_type_name, line.media_kind) : '—')}</span><span>تاريخ النشر: {showDate(line.scheduled_on)}</span>{line.strategy_funding_on && <span>تاريخ التمويل: {showDate(line.strategy_funding_on)}</span>}</div>
      <WorkAlert>{error}</WorkAlert><WorkAlert success>{message}</WorkAlert>
      <label className="mkw-field"><span>الكابشن</span><textarea rows={6} value={caption} disabled={busy} onChange={event => setCaption(event.target.value)}/></label>
      <label className="mkw-field"><span>الهاشتاج</span><textarea rows={3} value={hashtags} disabled={busy} onChange={event => setHashtags(event.target.value)}/></label>
      <div className="mkw-sd-missing"><WarningCircle size={16} weight="fill"/>رابط المنشور (نشر في الموعد / تأخر في النشر) يُضاف من زر «فتح» في تجهيز النشر بعد تسليم الملفات النهائية واعتمادها.</div>
      <div className="mkw-actions"><button type="button" className="secondary" onClick={onClose}>إغلاق</button><button type="button" className="primary" disabled={busy} onClick={() => void save()}>حفظ الكابشن والهاشتاج</button></div>
    </div>
  </Modal>;
}

/** Publish-preparation linking uses the synchronized Direct Publish identity
 * catalog. Reporting ranges and engagement permissions are not required. */
export function StrategyCampaignLinkModal({ lines, onClose, onChanged, canExceptTiming=false, focusPending=false }: { lines: WorkPlanLine[]; onClose: () => void; onChanged: () => void; canExceptTiming?:boolean; focusPending?:boolean }) {
  const adapterFor = (line: WorkPlanLine) => publishCatalogProvider(line.platform_code,line.platform_name);
  const platformCodes = Array.from(new Set(lines.map(adapterFor).filter(Boolean)));
  const singlePlatform = platformCodes.length === 1 ? platformCodes[0] : '';
  const platformLabel = singlePlatform ? (lines[0]?.platform_name || '') : '';
  const [catalog,setCatalog]=useState<PublishCatalogList|null>(null);
  const [details,setDetails]=useState<PublishCatalogDetails|null>(null);
  const [reloadKey,setReloadKey]=useState(0);
  const [discovering,setDiscovering]=useState(false);
  const [discoveryNote,setDiscoveryNote]=useState('');
  const [autoLoadedKeys,setAutoLoadedKeys]=useState<string[]>([]);
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  const [search,setSearch]=useState(''),[selectedKey,setSelectedKey]=useState('');
  const [platformFilter,setPlatformFilter]=useState('all'),[accountFilter,setAccountFilter]=useState('all');
  const [visibleCount,setVisibleCount]=useState(25);
  const [campaignListOpen,setCampaignListOpen]=useState(true);
  const [lineIds,setLineIds]=useState<string[]>([]);
  const [adGroupsLoading,setAdGroupsLoading]=useState(false),[adGroupsError,setAdGroupsError]=useState('');
  const [groupByLine,setGroupByLine]=useState<Record<string,string>>({});
  const [creativeByLine,setCreativeByLine]=useState<Record<string,string>>({});
  const [bulkGroupId,setBulkGroupId]=useState('');
  const [savedByLine,setSavedByLine]=useState<Record<string,NonNullable<WorkPlanLine['strategy_campaign_link']>>>({});
  const [preview,setPreview]=useState<{key:string;ads:CampaignAdDetail[]}|null>(null);
  const [previewLoadingKey,setPreviewLoadingKey]=useState(''),[previewError,setPreviewError]=useState('');
  const [refreshingKey,setRefreshingKey]=useState(''),[refreshError,setRefreshError]=useState('');
  const [refreshAttempted,setRefreshAttempted]=useState<string[]>([]);
  const [showLinked,setShowLinked]=useState(()=>lines.every(hasCompleteCampaignLink));
  const [exceptTiming,setExceptTiming]=useState(false),[exceptionReason,setExceptionReason]=useState('');
  const [savedExceptions,setSavedExceptions]=useState<Record<string,string>>({});
  const today=saudiCalendarDay();
  const allowedPlatforms=new Set(platformCodes);
  const previousLinkFor=(line:WorkPlanLine)=>savedByLine[line.id]||line.strategy_campaign_link;
  const isLinked=(line:WorkPlanLine)=>hasCompleteCampaignLink({strategy_campaign_link:previousLinkFor(line)});
  const exceptionFor=(line:WorkPlanLine)=>{
    const prior=previousLinkFor(line),original=line.strategy_campaign_link;
    return savedExceptions[line.id]||(prior&&original&&prior.platform===original.platform&&prior.accountId===original.accountId&&prior.campaignId===original.campaignId?line.campaign_link_exception_reason:null);
  };
  const plannedDay=(line:WorkPlanLine)=>String(line.strategy_funding_on||line.scheduled_on||'').slice(0,10);
  const isLateLink=(line:WorkPlanLine)=>classifyWorkPublicationTiming(plannedDay(line),true,previousLinkFor(line)?.linkedOn||today,today)==='late';
  useEffect(()=>{
    const controller=new AbortController();
    setLoading(true);setError('');
    // X / LinkedIn identities are refreshed by a write request first; the catalog read itself never writes.
    // A multi-platform campaign (one with X or LinkedIn among its platforms) needs the same refresh.
    const prepare=platformCodes.some(code=>code==='x'||code==='linkedin')
      ?refreshAdsCatalog(singlePlatform,false):Promise.resolve('');
    void prepare.then(note=>{if(!controller.signal.aborted)setDiscoveryNote(note);}).then(()=>workGet<PublishCatalogList>('publish_campaign_catalog',{platform:singlePlatform},controller.signal))
      .then(result=>{if(!controller.signal.aborted)setCatalog(result);})
      .catch(failure=>{if(!controller.signal.aborted){setCatalog(null);setError(failure instanceof Error?failure.message:'تعذر قراءة مرجع النشر المباشر');}})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[singlePlatform,reloadKey]);
  /** X / LinkedIn identities come from Windsor.ai. Returns a note naming the real reason when one of the
   * campaign's platforms could not be refreshed, so an empty list is never left unexplained. */
  async function refreshAdsCatalog(platform:string,force:boolean):Promise<string>{
    const names:Record<string,string>={x:'X',linkedin:'لينكد إن'};
    try{
      const result=await marketingFetch<{outcomes?:{platform:string;status:string;reason:string}[]}>('/api/marketing',{method:'POST',body:JSON.stringify({action:'work_refresh_ads_catalog',platform:platform==='x'||platform==='linkedin'?platform:'',force})});
      return (result?.outcomes||[]).filter(o=>(platformCodes as string[]).includes(o.platform)&&(o.status==='failed'||o.status==='skipped'||(o.status==='ok'&&o.reason)))
        .map(o=>`${names[o.platform]||o.platform}: ${o.reason||'تعذر تحديث المرجع'}`).join(' · ');
    }catch(failure){return `تعذر تحديث مرجع X ولينكد إن: ${failure instanceof Error?failure.message:'خطأ غير معروف'}`;}
  }
  /** Reads every campaign identity straight from the ad platforms (never limited by a reporting period)
   * and stores it in the catalog, so newly created campaigns appear without opening Direct Publish first. */
  async function discoverCampaigns(){
    if(discovering)return;
    setDiscovering(true);setDiscoveryNote('');
    const providers=['meta','tiktok','youtube','snapchat'];
    const results=await Promise.allSettled(providers.map(provider=>marketingFetch('/api/marketing/direct-publish',{method:'POST',
      body:JSON.stringify({action:'ads',provider,forceRefresh:true,...(provider==='snapchat'?{datePreset:'maximum'}:{})})})));
    const failed=results.map((r,i)=>r.status==='rejected'?providers[i]:'').filter(Boolean);
    const adsNote=platformCodes.some(code=>code==='x'||code==='linkedin')?await refreshAdsCatalog('',true):'';
    const notes=[failed.length?`تعذر تحديث: ${failed.join('، ')} — تظهر آخر المعرفات المحفوظة لهذه المنصات.`:'',adsNote].filter(Boolean);
    setDiscoveryNote(notes.join(' '));
    setDiscovering(false);setReloadKey(n=>n+1);
  }
  const available=(catalog?.rows||[]).filter(row=>allowedPlatforms.has(row.platform));
  const platforms=[...new Set(available.map(row=>row.platform))];
  const accounts=[...new Map(available.filter(row=>platformFilter==='all'||row.platform===platformFilter)
    .map(row=>[`${row.platform}:${row.accountId}`,{id:`${row.platform}:${row.accountId}`,name:`${row.accountName} · ${row.accountId}`}])).values()];
  const rows=available.filter(row=>{
    const term=search.trim().toLocaleLowerCase('ar');
    return (platformFilter==='all'||row.platform===platformFilter)&&(accountFilter==='all'||`${row.platform}:${row.accountId}`===accountFilter)&&
      (!term||`${row.campaignName} ${row.accountName} ${row.accountId} ${row.campaignId} ${row.platformName}`.toLocaleLowerCase('ar').includes(term));
  }).sort((a,b)=>Date.parse(b.refreshedAt)-Date.parse(a.refreshedAt)||a.campaignName.localeCompare(b.campaignName,'ar'));
  useEffect(()=>{setVisibleCount(25)},[search,platformFilter,accountFilter]);
  const selected=available.find(row=>row.key===selectedKey)||null;
  const visibleLines=campaignPreparationLines(selected?lines.filter(line=>adapterFor(line)===selected.platform):lines.filter(line=>platformFilter==='all'||adapterFor(line)===platformFilter),isLinked);
  const linkedLines=visibleLines.filter(isLinked),pendingLines=visibleLines.filter(line=>!isLinked(line));
  function chooseCampaign(row:PublishCatalogCampaign|null){
    setSelectedKey(row?.key||'');setCampaignListOpen(!row);setDetails(null);setGroupByLine({});setCreativeByLine({});setBulkGroupId('');
    setAdGroupsError('');setPreview(null);setPreviewError('');setMessage('');setError('');setRefreshError('');
    setExceptTiming(false);setExceptionReason('');
    const platformLines=row?lines.filter(line=>adapterFor(line)===row.platform):[];
    setShowLinked(platformLines.length>0&&platformLines.every(isLinked));
    // Nothing is pre-selected: several campaigns can start on the same day, so the owner ticks the posts of this one.
    setLineIds([]);
  }
  // «استكمال»: open straight on the campaign these posts were provisionally linked to.
  useEffect(()=>{
    if(!focusPending||selectedKey||loading||!lines.length)return;
    const link=lines.find(line=>line.strategy_campaign_link?.pendingCreative)?.strategy_campaign_link;
    const row=link?available.find(item=>item.platform===link.platform&&item.accountId===link.accountId&&item.campaignId===link.campaignId):null;
    if(row)chooseCampaign(row);
  },[focusPending,selectedKey,loading,available.length,lines.length]);
  useEffect(()=>{
    if(!selected){setAdGroupsLoading(false);return;}
    const controller=new AbortController();
    setAdGroupsLoading(true);setAdGroupsError('');setDetails(null);
    void workGet<PublishCatalogDetails>('publish_campaign_catalog',{platform:selected.platform,accountId:selected.accountId,campaignId:selected.campaignId},controller.signal)
      .then(payload=>{
        if(controller.signal.aborted)return;
        setDetails(payload);
        const matches=(line:WorkPlanLine)=>{const link=previousLinkFor(line);return link&&link.platform===selected.platform&&link.accountId===selected.accountId&&link.campaignId===selected.campaignId?link:null;};
        const soleGroup=payload.groups.length===1?payload.groups[0].groupId:'';
        setGroupByLine(current=>({...Object.fromEntries(lines.filter(line=>adapterFor(line)===selected.platform).map(line=>[line.id,matches(line)?.adGroupId||(!isLinked(line)&&!line.strategy_product_pending?soleGroup:'')])),...current}));
        setCreativeByLine(current=>({...Object.fromEntries(lines.filter(line=>adapterFor(line)===selected.platform).map(line=>[line.id,matches(line)?.adId||''])),...current}));
        if(soleGroup)setBulkGroupId(current=>current||soleGroup);
      })
      .catch(failure=>{if(!controller.signal.aborted)setAdGroupsError(failure instanceof Error?failure.message:'تعذر تحميل معرفات الحملة');})
      .finally(()=>{if(!controller.signal.aborted)setAdGroupsLoading(false);});
    return ()=>controller.abort();
  },[selected?.key,reloadKey]);
  const activeDetails=details&&selected&&details.platform===selected.platform&&details.accountId===selected.accountId&&details.campaignId===selected.campaignId?details:null;
  const adGroups=activeDetails?.groups||[],adGroupsSchemaReady=!!activeDetails?.schemaReady,creativeSchemaReady=!!activeDetails?.creativeSchemaReady;
  const sharedAdsReady=!!activeDetails?.sharedAdsReady;
  const adGroupsWarnings=activeDetails?.warnings||[];
  // Media is optional and requested on demand directly from the same provider.
  // It can decorate, but never add or replace, a verified catalog identity.
  const previewAds=preview?.key===selected?.key?preview?.ads||[]:[];
  const creativeChoices=(activeDetails?.ads||[]).map(ad=>{
    const media=previewAds.find(item=>item.adId===ad.adId&&item.groupId===ad.groupId);
    return media?{...ad,kind:media.kind,thumbnailUrl:adMediaUrl(media.thumbnailUrl),mediaUrls:(media.mediaUrls||[]).map(adMediaUrl).filter(Boolean),videoUrl:adMediaUrl(media.videoUrl)}:ad;
  });
  async function loadPreviews(){
    if(!selected||previewLoadingKey)return;
    const key=selected.key;setPreviewLoadingKey(key);setPreviewError('');
    try{
      const payload=await marketingFetch<{ads:CampaignAdDetail[]}>('/api/marketing/direct-publish',{method:'POST',body:JSON.stringify({action:'ads_details',provider:selected.platform==='google'?'youtube':selected.platform,adAccountId:selected.accountId,campaignId:selected.campaignId,datePreset:selected.platform==='snapchat'?'last_90d':'last_30d',forceRefresh:true})});
      setPreview({key,ads:payload.ads||[]});
      // ads_details may add verified identities to the catalog. Re-read without
      // clearing any selected posts, groups, or creatives.
      const updated=await workGet<PublishCatalogDetails>('publish_campaign_catalog',{platform:selected.platform,accountId:selected.accountId,campaignId:selected.campaignId});
      setDetails(current=>current&&current.platform===updated.platform&&current.accountId===updated.accountId&&current.campaignId===updated.campaignId?updated:current);
    }catch(failure){setPreviewError(failure instanceof Error?failure.message:'المعاينة غير متاحة');}
    finally{setPreviewLoadingKey('');}
  }
  async function refreshSnapchatIdentities(){
    if(!selected||selected.platform!=='snapchat'||refreshingKey||busy)return;
    const key=selected.key;
    setRefreshingKey(key);setRefreshError('');setRefreshAttempted(current=>current.includes(key)?current:[...current,key]);
    try{
      const updated=await workPost<PublishCatalogDetails>('refresh_snapchat_link_catalog',{accountId:selected.accountId,campaignId:selected.campaignId});
      setDetails(current=>current&&current.platform===updated.platform&&current.accountId===updated.accountId&&current.campaignId===updated.campaignId?updated:current);
      if(updated.groups.length===1){const group=updated.groups[0].groupId;setBulkGroupId(current=>current||group);setGroupByLine(current=>({...current,...Object.fromEntries(lineIds.filter(id=>!current[id]).map(id=>[id,group]))}));}
      if(!updated.ads.length)setRefreshError('تم التحديث ولكن لم يرجع المصدر أي إعلان موثق. راجع حالة مصدر بيانات سناب أدناه.');
    }catch(failure){setRefreshError(failure instanceof Error?failure.message:'تعذر تحديث معرفات سناب شات');}
    finally{setRefreshingKey('');}
  }
  useEffect(()=>{
    if(!selected||!activeDetails||adGroupsLoading||previewLoadingKey)return;
    if(selected.platform==='x'||selected.platform==='linkedin'||selected.platform==='snapchat')return;
    if(activeDetails.ads.length||autoLoadedKeys.includes(selected.key))return;
    setAutoLoadedKeys(current=>[...current,selected.key]);
    void loadPreviews();
  },[selected?.key,activeDetails,adGroupsLoading,previewLoadingKey]);
  const selectedGroup=adGroups.find(group=>group.groupId===bulkGroupId)||null;
  const selectedGroupCreatives=creativeChoices.filter(ad=>ad.groupId===bulkGroupId);
  useEffect(()=>{
    if(selected?.platform==='snapchat'&&activeDetails&&!adGroupsLoading&&!busy&&!refreshingKey&&!refreshAttempted.includes(selected.key)&&
      (!creativeChoices.length||(bulkGroupId&&!selectedGroupCreatives.length)||lineIds.some(id=>groupByLine[id]&&!creativeChoices.some(ad=>ad.groupId===groupByLine[id]))))void refreshSnapchatIdentities();
  },[selected?.key,activeDetails,adGroupsLoading,busy,refreshingKey,refreshAttempted,bulkGroupId,selectedGroupCreatives.length,creativeChoices.length,groupByLine,lineIds]);
  const {ready:lineAssignments,missingGroupCount,missingCreativeCount,remainingCount}=campaignLinkBatch({
    lineIds,groupByLine,creativeByLine,groups:adGroups,ads:creativeChoices
  });
  const readyCount=lineAssignments.length;
  const readyIds=new Set(lineAssignments.map(item=>item.lineId));
  const lateReadyCount=visibleLines.filter(line=>lineAssignments.some(item=>item.lineId===line.id)&&isLateLink(line)).length;
  const pendingReasons=[missingGroupCount?`بدون مجموعة صحيحة: ${missingGroupCount}`:'',
    missingCreativeCount?`بدون كرييتيف صحيح: ${missingCreativeCount}`:''].filter(Boolean).join(' · ');
  function applyGroupToSelected(){
    if(!selectedGroup||!lineIds.length||busy)return;
    setGroupByLine(current=>({...current,...Object.fromEntries(lineIds.map(lineId=>[lineId,selectedGroup.groupId]))}));
    setCreativeByLine(current=>({...current,...Object.fromEntries(lineIds.filter(lineId=>groupByLine[lineId]!==selectedGroup.groupId).map(lineId=>[lineId,'']))}));
  }
  async function save(){
    if(!selected||!activeDetails||!lineIds.length||busy||loading||adGroupsLoading||adGroupsError||refreshingKey)return;
    if(!creativeSchemaReady||!adGroupsSchemaReady){setError('يلزم تحديث قاعدة بيانات التسويق إلى schema-26 قبل حفظ الربط.');return;}
    if(!sharedAdsReady){setError('يلزم تحديث قاعدة بيانات التسويق إلى schema-28 للسماح بربط الإعلان بأكثر من منشور.');return;}
    if(lineIds.some(lineId=>!visibleLines.some(line=>line.id===lineId))){setError('راجع منصة المنشورات المختارة.');return;}
    if(!readyCount){setError(`لا توجد منشورات جاهزة للربط. ${pendingReasons || 'اختر المجموعة والإعلان الصحيح لكل منشور.'}`);return;}
    const useTimingException=canExceptTiming&&exceptTiming&&lateReadyCount>0;
    if(useTimingException&&exceptionReason.trim().length<5){setError('اكتب سبب الاستثناء (5 أحرف على الأقل).');return;}
    const batchLineIds=lineAssignments.map(item=>item.lineId);
    setBusy(true);setError('');setMessage('');
    try{
      const action=lines[0]?.strategy_draft_id?'strategy_link_campaign':'save_prep_campaign_link';
      const result=await workPost<{ok:boolean;excusedLineIds?:string[]}>(action,{planId:lines[0].plan_id,lineIds:batchLineIds,lineAssignments,platform:selected.platform,accountId:selected.accountId,campaignId:selected.campaignId,...(useTimingException?{timingExceptionReason:exceptionReason.trim()}:{})});
      setSavedExceptions(current=>{const next={...current};for(const id of batchLineIds){const prior=previousLinkFor(lines.find(line=>line.id===id)!);if(prior?.platform!==selected.platform||prior?.accountId!==selected.accountId||prior?.campaignId!==selected.campaignId)delete next[id];}for(const id of result?.excusedLineIds||[])next[id]=exceptionReason.trim();return next;});
      setSavedByLine(current=>({...current,...Object.fromEntries(lineAssignments.map(item=>{
        const ad=creativeChoices.find(ad=>ad.adId===item.adId&&ad.groupId===item.adGroupId)!;
        return [item.lineId,{platform:selected.platform,accountId:selected.accountId,campaignId:selected.campaignId,campaignName:activeDetails.campaignName,
          adGroupId:ad.groupId,adGroupName:ad.groupName,adId:ad.adId,adName:ad.name,creativeId:ad.creativeId,linkedOn:previousLinkFor(lines.find(line=>line.id===item.lineId)!)?.linkedOn||today}];
      }))}));
      const savedIds=new Set(batchLineIds);
      setLineIds(current=>current.filter(lineId=>!savedIds.has(lineId)));
      setMessage(`تم ربط ${batchLineIds.length} منشور بالحملة والمجموعة والإعلان الفعلي لكل بوست${remainingCount?` · متبقي ${remainingCount} منشور لاستكمال الربط`:''}${result?.excusedLineIds?.length?` · تم تسجيل استثناء ${result.excusedLineIds.length} منشور`:''}`);
      setExceptTiming(false);setExceptionReason('');
      onChanged();
    }catch(failure){setError(failure instanceof Error?failure.message:W.invalid);}
    finally{setBusy(false);}
  }
  /** «ربط مبدئي»: only while the platform returns no verified ad for the campaign. */
  const canSavePending=!!selected&&!!activeDetails&&!activeDetails.ads.length&&!adGroupsLoading&&!previewLoadingKey&&!refreshingKey&&!adGroupsError;
  const pendingTargets=lineIds.filter(id=>{const line=lines.find(item=>item.id===id);return !!line&&!line.strategy_product_pending&&!isLinked(line);});
  async function savePending(){
    if(!selected||!activeDetails||!pendingTargets.length||busy||loading)return;
    if(!window.confirm(`ربط ${pendingTargets.length} منشور بالحملة «${selected.campaignName}» ربطًا مبدئيًا؟ سيظهر زر «استكمال» حتى يتوفر الإعلان.`))return;
    setBusy(true);setError('');setMessage('');
    try{
      const action=lines[0]?.strategy_draft_id?'strategy_link_campaign':'save_prep_campaign_link';
      const result=await workPost<{ok:boolean;pendingLineIds?:string[]}>(action,{planId:lines[0].plan_id,lineIds:pendingTargets,pendingCreative:true,lineAssignments:pendingTargets.map(lineId=>({lineId,adGroupId:adGroups.some(group=>group.groupId===groupByLine[lineId])?groupByLine[lineId]:''})),platform:selected.platform,accountId:selected.accountId,campaignId:selected.campaignId});
      const saved=new Set(result?.pendingLineIds||pendingTargets);
      setLineIds(current=>current.filter(id=>!saved.has(id)));
      setMessage(`تم الربط المبدئي لـ ${saved.size} منشور بالحملة. سيظهر زر «استكمال» لاختيار المجموعة والإعلان عند توفرهما.`);
      onChanged();
    }catch(failure){setError(failure instanceof Error?failure.message:W.invalid);}
    finally{setBusy(false);}
  }
  return <Modal open level={1} title={singlePlatform ? `ربط الحملة بالنشر المباشر — ${platformLabel}` : 'ربط الحملة بالنشر المباشر'} onClose={onClose} className="mkw-fullscreen mkw-strategy-link-modal mzp-workspace">
    <div className="mkw mkw-strategy-link mzp-link-workspace">
      <WorkAlert>{error}</WorkAlert><WorkAlert success>{message}</WorkAlert>
      <div className="mzp-link-steps"><span className="is-current"><span>1</span>اختيار الحملة</span><span className={selected?'is-current':''}><span>2</span>المجموعة والكرييتيف</span><span className={readyCount?'is-current':''}><span>3</span>ربط المنشورات</span></div>
      <p className="mkw-muted mzp-link-instructions">اختَر الحملة أولًا، ثم المجموعة الإعلانية المناسبة، وبعدها اربطها بكل منشور. الحملات مأخوذة من «النشر المباشر — المرجع الإعلاني المتزامن»{singlePlatform ? ` الخاصة بمنصة ${platformLabel}` : ''}. يوم الربط يُقارن بتاريخ النشر المخطط: في نفس اليوم أو قبله = نشر في الموعد، بعده = تأخر في النشر.</p>
      <div className="mkw-campaign-quick-filters">
        {!singlePlatform&&platforms.length>1?<select aria-label="منصة الحملة" value={platformFilter} disabled={busy||!!refreshingKey||!!previewLoadingKey} onChange={event=>{chooseCampaign(null);setPlatformFilter(event.target.value);setAccountFilter('all')}}>
          <option value="all">كل المنصات</option>{platforms.map(code=><option key={code} value={code}>{available.find(row=>row.platform===code)?.platformName||code}</option>)}
        </select>:null}
        {accounts.length>1?<select aria-label="الحساب الإعلاني" value={accountFilter} disabled={busy||!!refreshingKey||!!previewLoadingKey} onChange={event=>{chooseCampaign(null);setAccountFilter(event.target.value);}}>
          <option value="all">كل الحسابات</option>{accounts.map(account=><option key={account.id} value={account.id}>{account.name}</option>)}
        </select>:null}
        <label className="mkw-search"><MagnifyingGlass size={17}/><input type="search" placeholder="ابحث باسم الحملة..." value={search} onChange={event => setSearch(event.target.value)}/></label>
      </div>
      {selected?<div className="mkw-campaign-current-choice"><PublishingPlatformIcon code={selected.platform}/><div><small>الحملة المختارة</small><strong>{selected.campaignName}</strong><small>{selected.platformName} · {selected.accountName} · <bdi dir="ltr">{selected.campaignId}</bdi></small></div><button type="button" className="secondary" onClick={()=>setCampaignListOpen(v=>!v)} aria-expanded={campaignListOpen}><CaretDown size={16}/>{campaignListOpen?'طي الحملات':'تغيير الحملة'}</button></div>:null}
      <p className="mkw-muted">{rows.length} حملة مطابقة · آخر المعرفات المحفوظة من المزامنة التلقائية، دون فلتر فترة التقارير.</p>
      <div className="mkw-actions"><button type="button" className="secondary" disabled={loading||busy||discovering||!!refreshingKey||!!previewLoadingKey} onClick={()=>void discoverCampaigns()}><ArrowsClockwise size={17}/>{discovering?'جاري قراءة الحملات من المنصات…':'إعادة قراءة المرجع الإعلاني'}</button></div>
      {discoveryNote?<p className="mkw-muted">{discoveryNote}</p>:null}
      {!platformCodes.length?<WorkAlert>لا توجد منصة مدعومة ضمن المنشورات المحددة.</WorkAlert>:null}
      {loading ? <Empty>جاري قراءة مرجع النشر المباشر…</Empty> : campaignListOpen && <div className="mkw-strategy-link-list" role="radiogroup" aria-label="حملات النشر المباشر">
        {rows.slice(0,visibleCount).map(row => <label key={row.key} className={row.key === selectedKey ? 'is-checked' : ''}>
          <input type="radio" name="strategy-campaign" checked={row.key === selectedKey} disabled={busy||loading||!!refreshingKey||!!previewLoadingKey} onChange={() => chooseCampaign(row)}/>
          <span className="mkw-strategy-campaign-card-main"><strong>{row.campaignName}</strong><small>{row.platformName} · {row.accountName}</small><small>معرّف الحملة: <bdi dir="ltr">{row.campaignId}</bdi>{row.objective?` · ${row.objective}`:''}</small></span>
          <span className="mkw-strategy-campaign-card-tag">{row.key === selectedKey ? 'محددة' : 'اختيار الحملة'}</span>
        </label>)}
        {!rows.length && <Empty>{singlePlatform ? `لا توجد حملات لمنصة ${platformLabel} في مرجع النشر المباشر.` : 'لا توجد حملات في مرجع النشر المباشر.'}</Empty>}
      </div>}
      {campaignListOpen&&rows.length>visibleCount?<button type="button" className="secondary mkw-campaign-show-more" onClick={()=>setVisibleCount(count=>count+25)}>
        عرض {Math.min(25,rows.length-visibleCount)} حملة إضافية
      </button>:null}
      {selected?<section className="mkw-campaign-adgroups-panel">
        <div className="mkw-campaign-adgroups-head"><div><strong>مجموعات الإعلانات داخل الحملة</strong><small>{selected.campaignName} · اختر المجموعة ثم الكرييتيف الخاص بكل بوست من الإعلانات الموجودة داخلها.</small></div><span>{adGroups.length} مجموعة</span></div>
        {adGroupsLoading?<Empty>جاري تحميل مجموعات الإعلانات من المرجع…</Empty>:null}
        {adGroupsError?<WorkAlert>{adGroupsError}</WorkAlert>:null}
        {selected.platform==='snapchat'&&<div className="mkw-actions"><button type="button" className="secondary" disabled={!!refreshingKey||busy||adGroupsLoading||!!previewLoadingKey} onClick={()=>void refreshSnapchatIdentities()}><ArrowsClockwise size={17}/>{refreshingKey?'جاري تحديث معرفات سناب شات…':'تحديث المجموعات والإعلانات من سناب شات'}</button></div>}
        {refreshError&&<WorkAlert>{refreshError}</WorkAlert>}
        {activeDetails&&!adGroupsSchemaReady&&!adGroupsLoading?<WorkAlert>يلزم تحديث قاعدة بيانات التسويق إلى schema-25 من لوحة الإدارة قبل حفظ ربط المجموعات الإعلانية.</WorkAlert>:null}
        {activeDetails&&!creativeSchemaReady&&!adGroupsLoading?<WorkAlert>يلزم تحديث قاعدة بيانات التسويق إلى schema-26 قبل حفظ ربط الكرييتيف بالبوست.</WorkAlert>:null}
        {activeDetails&&creativeSchemaReady&&!sharedAdsReady&&!adGroupsLoading?<WorkAlert>يلزم تحديث قاعدة بيانات التسويق إلى schema-28 للسماح بربط الإعلان بأكثر من منشور.</WorkAlert>:null}
        {!adGroupsLoading&&!adGroupsError&&!adGroups.length&&!canSavePending?<WorkAlert>لا توجد مجموعات إعلانية بمعرّفات موثقة لهذه الحملة؛ لن يتم حفظ ربط غير موثق.</WorkAlert>:null}
        {adGroupsWarnings.map((warning,index)=><small className="mkw-muted" key={`${warning}-${index}`}>{warning}</small>)}
        {canSavePending&&!adGroupsLoading?<div className="mkw-actions mkw-pending-link-box">
          <small className="mkw-muted">الحملة لسه ما رجعش لها إعلان من المصدر{adGroups.length?' (المجموعة ظاهرة)':''}. علّم المنشورات اللي تخص الحملة دي{adGroups.length?'، واختر مجموعة لكل منشور،':''} واربطها مبدئيًا، والإعلان يتكمل من «استكمال» لما يظهر.</small>
          <button type="button" className="secondary" disabled={busy||loading||!pendingTargets.length} onClick={()=>void savePending()}>ربط مبدئي بالحملة ({pendingTargets.length} منشور)</button>
        </div>:null}
        {!!adGroups.length&&<div className="mzp-ad-choose-grid">
          <div className="mzp-ad-groups"><div className="mkw-campaign-adgroups-grid">{adGroups.map(group=><button type="button" key={group.groupId}
            className={`mkw-campaign-adgroup-card ${bulkGroupId===group.groupId?'is-selected':''}`} disabled={busy||loading} onClick={()=>setBulkGroupId(group.groupId)}>
            <strong><Stack size={17}/>{group.groupName}</strong><small>معرّف المجموعة: <bdi dir="ltr">{group.groupId}</bdi></small>{group.status&&<span>{group.status}</span>}
          </button>)}</div>
          <div className="mkw-campaign-adgroups-apply"><label>المجموعة المختارة<select value={bulkGroupId} disabled={busy||loading} onChange={event=>setBulkGroupId(event.target.value)}><option value="">اختر مجموعة إعلانية</option>{adGroups.map(group=><option key={group.groupId} value={group.groupId}>{group.groupName} · {group.groupId}</option>)}</select></label>
            <button type="button" className="secondary" disabled={busy||loading||!!refreshingKey||!selectedGroup||!lineIds.length} onClick={applyGroupToSelected}>تطبيق على {lineIds.length} منشور محدد</button>
          </div></div>
          {bulkGroupId?<div className="mkw-campaign-creatives-panel">
            <div className="mkw-campaign-adgroups-head"><div><strong>الكرييتيف داخل المجموعة المحددة</strong>
              <small>{selectedGroup?.groupName} · كل بطاقة تمثل إعلانًا حقيقيًا من المنصة، وليس ملفًا مخزنًا في MZJ.</small></div>
              <span>{selectedGroupCreatives.length} كرييتيف</span></div>
            <button type="button" className="secondary" disabled={!!previewLoadingKey||busy||!!refreshingKey} onClick={()=>void loadPreviews()}>{previewLoadingKey===selectedKey?'جاري تحميل المعاينات…':'تحميل المعاينات من النشر المباشر (اختياري)'}</button>
            {previewError?<WorkAlert>{previewError} — الربط بالمعرفات متاح دون المعاينة.</WorkAlert>:null}
            {!selectedGroupCreatives.length&&!refreshingKey?<WorkAlert>لا توجد إعلانات موثقة قابلة للربط داخل هذه المجموعة. {selected.platform==='snapchat'?'حدّث معرفات سناب شات من الزر أعلاه.':''}</WorkAlert>:null}
            <div className="mkw-campaign-creatives-grid">{selectedGroupCreatives.map(ad=><button key={ad.adId} type="button" disabled={busy||loading}
              className={`mkw-campaign-creative-card ${lineIds.length>0&&lineIds.every(id=>creativeByLine[id]===ad.adId&&groupByLine[id]===ad.groupId)?'is-selected':''}`}
              title={lineIds.length>1?`تطبيق الإعلان على ${lineIds.length} منشور محدد`:'اختيار الإعلان للمنشور المحدد'}
              onClick={()=>{if(!lineIds.length){setError('حدد المنشورات أولًا لاختيار الكرييتيف.');return;}
                if(lineIds.length>1&&!window.confirm(`تطبيق الإعلان «${ad.name}» على ${lineIds.length} منشور محدد؟`))return;
                setError('');setGroupByLine(current=>({...current,...Object.fromEntries(lineIds.map(id=>[id,ad.groupId]))}));setCreativeByLine(current=>({...current,...Object.fromEntries(lineIds.map(id=>[id,ad.adId]))}));}}>
              <span className="mkw-campaign-creative-media">{ad.thumbnailUrl||ad.mediaUrls[0]
                ? <img src={ad.thumbnailUrl||ad.mediaUrls[0]} alt={`معاينة ${ad.name}`} loading="lazy" referrerPolicy="no-referrer"/>
                : <span><ImageSquare size={28}/>المعاينة غير متاحة</span>}{ad.kind==='video'?<em>فيديو</em>:null}</span>
              <strong>{ad.name}</strong><small>{ad.kind==='video'?'فيديو':ad.kind==='carousel'?'كاروسيل':ad.kind==='image'?'صورة':'محتوى غير محدد'} · Ad ID: <bdi dir="ltr">{ad.adId}</bdi></small>
              {ad.variantCount>1?<small>{ad.variantCount} نسخ لنفس الإعلان</small>:null}
            </button>)}</div>
          </div>:<div className="mzp-empty-creatives"><ImageSquare size={32}/><span>اختر المجموعة الإعلانية لعرض الكرييتيفات.</span></div>}
        </div>}
      </section>:null}
      <section className="mkw-campaign-link-lines">
        <div className="mkw-campaign-link-lines-head"><div><strong>المنشورات المطلوب ربطها</strong><small>غير المرتبطة أولًا بما فيها التواريخ القادمة. اختر المجموعة والكرييتيف الصحيح لكل منشور.</small></div><span>{lineIds.length} محدد · {readyCount} جاهز للربط · {remainingCount} يحتاج استكمال</span></div>
        {selected&&<div className="mzp-selection-actions"><button type="button" className="secondary" disabled={busy||adGroupsLoading||!!refreshingKey} onClick={()=>{const ids=pendingLines.filter(line=>!line.strategy_product_pending).map(line=>line.id);setLineIds(ids);if(adGroups.length===1)setGroupByLine(current=>({...current,...Object.fromEntries(ids.filter(id=>!current[id]).map(id=>[id,adGroups[0].groupId]))}));}}>تحديد المنشورات المتبقية</button><button type="button" className="secondary" disabled={busy||!lineIds.length} onClick={()=>setLineIds([])}>إلغاء التحديد</button></div>}
        <div className="mkw-table-wrap"><table>
          <thead><tr><th>اختيار</th><th>الفكرة / البوست</th><th>المنصة · نوع النشر</th><th>تاريخ التمويل</th><th>المجموعة الإعلانية</th><th>الكرييتيف / الإعلان</th><th>الحالة</th></tr></thead>
          <tbody><tr className="mkw-platform-row-heading"><th colSpan={7}>المنشورات غير المرتبطة ({pendingLines.length})</th></tr>
          {!pendingLines.length&&<tr><td colSpan={7}>تم ربط كل المنشورات الظاهرة.</td></tr>}
          {[...pendingLines,...linkedLines].map((line,index) => {
            const checked = lineIds.includes(line.id);
            const previousLink = previousLinkFor(line);
            const linked=isLinked(line), firstLinked=linked&&index===pendingLines.length;
            return <Fragment key={line.id}>
              {firstLinked&&<tr className="mkw-platform-row-heading"><th colSpan={7}><button className="secondary" type="button" onClick={()=>setShowLinked(current=>!current)} aria-expanded={showLinked}>{showLinked?'طي':'عرض'} المنشورات المرتبطة ({linkedLines.length})</button></th></tr>}
              {(!linked||showLinked||checked)&&<tr>
              <td><input type="checkbox" aria-label={`اختيار ${line.idea_name}`} checked={checked} disabled={!selected||busy||loading||adGroupsLoading||!!refreshingKey||!!line.strategy_product_pending} onChange={event => {if(event.target.checked&&adGroups.length===1&&!groupByLine[line.id])setGroupByLine(current=>({...current,[line.id]:adGroups[0].groupId}));setLineIds(current => event.target.checked ? [...current, line.id] : current.filter(value => value !== line.id));}}/></td>
              <td><PublishingProductLabel line={line}/></td>
              <td><span className="mzp-platform-cell"><PublishingPlatformIcon code={line.platform_code} name={line.platform_name}/>{line.platform_name || '—'}</span> · {(line.post_type_name ? publishTypeFullLabel(line.post_type_name, line.media_kind) : '—')}</td>
              <td>{showDate(line.strategy_funding_on || line.scheduled_on)}{plannedDay(line)>today&&<small className="mkw-muted" style={{display:'block'}}>موعد قادم</small>}</td>
              <td><select aria-label={`المجموعة الإعلانية للبوست ${line.idea_name}`} value={groupByLine[line.id] || ''}
                disabled={busy||loading||!checked || !selected || adGroupsLoading || !!refreshingKey || !adGroups.length}
                onChange={event => {setGroupByLine(current => ({...current,[line.id]:event.target.value}));setCreativeByLine(current=>({...current,[line.id]:''}));}}>
                <option value="">{checked ? 'اختر المجموعة' : (previousLink?.adGroupName || 'حدد المنشور أولًا')}</option>
                {previousLink?.adGroupId && !adGroups.some(group=>group.groupId===previousLink.adGroupId) ? <option value={previousLink.adGroupId} disabled>{previousLink.adGroupName || previousLink.adGroupId} · محفوظة سابقًا</option> : null}
                {adGroups.map(group=><option key={group.groupId} value={group.groupId}>{group.groupName} · {group.groupId}</option>)}
              </select></td>
              <td><select aria-label={`الكرييتيف للبوست ${line.idea_name}`}
                value={creativeByLine[line.id]||''} disabled={busy||loading||adGroupsLoading||!!refreshingKey||!checked||!groupByLine[line.id]||!creativeChoices.length}
                onChange={event=>setCreativeByLine(current=>({...current,[line.id]:event.target.value}))}>
                <option value="">اختر الكرييتيف الفعلي</option>
                {previousLink?.adId&&previousLink.adGroupId===groupByLine[line.id]&&
                  !creativeChoices.some(ad=>ad.adId===previousLink.adId)?
                  <option value={previousLink.adId} disabled>{previousLink.adName||previousLink.adId} · محفوظ سابقًا، غير متاح</option>:null}
                {creativeChoices.filter(ad=>ad.groupId===groupByLine[line.id]).map(ad=><option key={ad.adId} value={ad.adId}>
                  {ad.name} · {ad.kind==='video'?'فيديو':ad.kind==='image'?'صورة':ad.kind==='carousel'?'كاروسيل':'محتوى'} · {ad.adId}
                </option>)}
              </select></td>
              <td>{checked&&readyIds.has(line.id)?<span className="mkw-publish-timing is-on-time"><CheckCircle size={15}/>جاهز للربط</span>:previousLink ? <span className={`mkw-publish-timing ${linked?'is-on-time':'is-pending'}`}>{linked?'مرتبطة:':'ربط غير مكتمل:'} {previousLink.campaignName}{previousLink.adGroupName ? ` · ${previousLink.adGroupName}` : ' · مجموعة غير محددة'}{previousLink.adName ? ` · ${previousLink.adName}` : ' · كرييتيف غير محدد'}</span> : <span className="mkw-publish-timing is-pending">غير مرتبطة</span>}{line.strategy_product_pending&&<small className="mkw-muted" style={{display:'block'}}>بانتظار اعتماد الملفات النهائية</small>}{exceptionFor(line)&&<small className="mkw-muted" style={{display:'block'}} title={exceptionFor(line)||undefined}>استثناء تأخر الربط</small>}</td>
            </tr>}</Fragment>;
          })}</tbody>
        </table></div>
      </section>
      {selected&&activeDetails&&!adGroupsLoading&&lineIds.length>0&&remainingCount>0&&<p className="mkw-muted" role="status">
        {readyCount?`سيتم ربط ${readyCount} منشور جاهز فقط، ويظل ${remainingCount} منشور محدد لاستكمال الربط.`:'لا توجد منشورات جاهزة للربط حاليًا.'} {pendingReasons}
      </p>}
      <div className="mzp-link-footer">
      {canExceptTiming&&selected&&<section className="mkw-campaign-link-exception">
        <strong><ShieldCheck size={21}/>استثناء تأخر الربط — مدير النظام</strong>
        <label><input type="checkbox" checked={exceptTiming} disabled={busy||!!refreshingKey} onChange={event=>setExceptTiming(event.target.checked)}/> استثناء المنشورات المتأخرة المحددة</label>
        <small className="mkw-muted">{lateReadyCount} منشور متأخر جاهز للربط. {lateReadyCount?'الاستثناء لا يغير تاريخ النشر أو يوم الربط الحقيقي.':'لا يوجد تأخر محسوب حسب تاريخ الربط الأول؛ سيتم الربط العادي دون تسجيل استثناء.'} لا يتجاوز التحقق من معرفات الإعلانات.</small>
        {exceptTiming&&lateReadyCount>0&&<label>سبب الاستثناء<textarea rows={2} maxLength={500} value={exceptionReason} disabled={busy} placeholder="مثال: تأخر المزامنة من منصة سناب شات" onChange={event=>setExceptionReason(event.target.value)}/></label>}
      </section>}
      <div className="mkw-actions">
        <button type="button" className="primary" disabled={busy || loading || !selected || !activeDetails || !readyCount || adGroupsLoading || !adGroupsSchemaReady || !creativeSchemaReady || !sharedAdsReady || !adGroups.length || !!adGroupsError || !!refreshingKey || (exceptTiming&&canExceptTiming&&lateReadyCount>0&&exceptionReason.trim().length<5)}
          onClick={() => void save()}><LinkSimple size={17}/>{readyCount?`ربط ${readyCount} منشور بالحملة والمجموعة والكرييتيف`:'ربط المنشورات المحددة بالحملة والمجموعة والكرييتيف'}</button>
      </div></div>
    </div>
  </Modal>;
}

type StrategyProductRow = {
  serial: number; itemId: string; taskId: string; ideaCode: string; createdAt: string; category: string; taskName: string; mediaKind: 'image' | 'video';
  itemStatus: string; assignmentNo: string; taskNo: string; orderNo: string; orderName: string; orderKind: string; orderStatus: string;
  assigneeName: string; ideaName: string; readiness: number; dueOn: string | null; approvedOn: string | null; publishOn: string | null; fundingOn: string | null;
  ratingPercentage?: number | null;
  publishDates?: string[]; fundingDates?: string[];
  orderRefs?: Array<{ number: string; name: string; kind: string; status: string }>;
};
/** Products tab «منتجات الاستراتيجية» with the requested tracking columns. */
export function StrategyProductsTab({ search, statusFilter = "all" }: { search: string; statusFilter?: string }) {
  const [selectedRequirement, setSelectedRequirement] = useState<{ taskId: string; itemId: string } | null>(null);
  const query = useWorkQuery<{ ready: boolean; rows: StrategyProductRow[] }>('strategy_products');
  const term = search.trim().toLocaleLowerCase();
  const rows = sortProductsByPublishDate((query.data?.rows || []).filter(row => (statusFilter === "all" || row.itemStatus === statusFilter) && (!term || `${row.ideaName} ${row.ideaCode} ${row.taskNo} ${row.orderNo} ${(row.orderRefs || []).map(order=>order.number).join(" ")} ${row.orderName} ${row.assigneeName} ${row.category}`.toLocaleLowerCase().includes(term))));
  return <>
    <WorkAlert>{query.error}</WorkAlert>
    <div className="mkw-table-wrap mkw-strategy-products-table mkw-strategy-products-tracking-table"><table>
      <thead>
        <tr><th rowSpan={2}>م</th><th rowSpan={2}>تاريخ الإنشاء</th><th colSpan={7}>البيان</th><th colSpan={6}>التراكينج</th></tr>
        <tr><th>التصنيف</th><th>المطلوب</th><th>رقم التكليف</th><th>رقم التاسك</th><th>رقم الطلب</th><th>اسم المنفذ</th><th>اسم الفكرة</th><th>الحالة</th><th>الجاهزية</th><th>التقييم</th><th>تاريخ التنفيذ</th><th>تاريخ النشر</th><th>تاريخ التمويل</th></tr>
      </thead>
      <tbody>{rows.map((row, index) => <tr key={row.itemId}>
        <td><span className="mkw-code">{index + 1}</span></td>
        <td>{showDate(row.createdAt)}</td>
        <td>{row.category || '—'}</td>
        <td>{mediaName(row.mediaKind)}</td>
        <td dir="ltr">{row.assignmentNo && row.taskId ? <button type="button" className="mkw-assignment-open" title="عرض المطلوب" aria-label={`عرض المطلوب ${row.assignmentNo}`} onClick={() => setSelectedRequirement({ taskId: row.taskId, itemId: row.itemId })}>{row.assignmentNo}</button> : row.assignmentNo || '—'}</td>
        <td dir="ltr">{row.taskNo || '—'}</td>
        <td>{(row.orderRefs || []).length ? row.orderRefs!.map(order => <div key={`${order.kind}:${order.number}`} className="mkw-sp-order-ref">
          <span dir="ltr">{order.number}</span><small className="mkw-muted">{order.kind === 'campaign' ? W.campaign : W.agenda}: {order.name}</small>
        </div>) : row.orderNo || '—'}</td>
        <td>{row.assigneeName || '—'}</td>
        <td>{row.ideaName}{row.ideaCode && <small className="mkw-muted" style={{ display: 'block' }}>كود الفكرة: <span dir="ltr">{row.ideaCode}</span></small>}</td>
        <td>{row.itemStatus ? <Status value={row.itemStatus}/> : <span className="mkw-muted">—</span>}</td>
        <td className="mkw-sp-readiness"><span><b style={{ width: `${Math.max(0, Math.min(100, row.readiness || 0))}%` }}/></span><small>{Math.round(row.readiness || 0)}%</small></td>
        <td>{row.ratingPercentage == null ? <span className="mkw-muted">—</span> : <span className="mkw-product-rating"><strong dir="ltr">{row.ratingPercentage.toLocaleString('ar-SA-u-nu-latn',{maximumFractionDigits:2})}%</strong><RatingStars percentage={row.ratingPercentage}/></span>}</td>
        <td>{row.approvedOn ? showDate(row.approvedOn) : <span className="mkw-muted">لم يُنفذ (التسليم {showDate(row.dueOn)})</span>}</td>
        <td>{(row.publishDates?.length ? row.publishDates : row.publishOn ? [row.publishOn] : []).map(date => <div key={date}>{showDate(date)}</div>)}{!row.publishDates?.length && !row.publishOn && '—'}</td>
        <td>{(row.fundingDates?.length ? row.fundingDates : row.fundingOn ? [row.fundingOn] : []).map(date => <div key={date}>{showDate(date)}</div>)}{!row.fundingDates?.length && !row.fundingOn && '—'}</td>
      </tr>)}</tbody>
    </table>{!rows.length && <Empty>{query.loading ? W.loading : query.data && !query.data.ready ? 'حدّث قاعدة بيانات التسويق لعرض ربط الأجندة والحملة.' : W.noData}</Empty>}</div>
    {selectedRequirement && <TaskDetail key={selectedRequirement.itemId} id={selectedRequirement.taskId} onlyItems={[selectedRequirement.itemId]} focusItemId={selectedRequirement.itemId} popup onClose={() => setSelectedRequirement(null)} onChanged={() => void query.reload()}/>}
  </>;
}
