import { useEffect, useRef, useState } from 'react';
import { CaretDown, CheckCircle, Clock, FileArrowDown, PaperPlaneTilt, UploadSimple, UserCircle, X, Star, PencilSimple, Trash, Plus } from '@phosphor-icons/react';
import { Modal } from '../../components/Modal';
import { useAuth } from '../../auth/AuthContext';
import { hasPermission } from '../../systemAccess';
import { finalCoverage, ideaFileAllowed, workFileMatches, workItemReadiness, workReviewableFormats, type WorkCapabilities, type WorkItem, type WorkTask, type WorkEvaluationSettings, workRatingLevel, isBinaryProductDecisionCriterion, supportsWorkMedia, type WorkFormat, type WorkItemRating } from '../../../shared/marketing-workflow';
import { W, Empty, Field, FileLink, FilesPreview, Formats, FormatSelector, MediaLabel, Readiness, Status, WorkAlert, workFormatDisplay } from './components';
import { showDate, showRange, uploadWorkFile, useWorkQuery, workPost } from './api';
import { filterDashboardExecutorItems } from './dashboardSearch';
import { ItemInquiry } from './ItemInquiry';
import { parseReviewNote } from '../../../shared/marketing-review-note-format';
import { downloadCreativeTreatmentDocx } from './creativeDocx';
import { STRATEGY_TASK_CATEGORIES, taskCategoryLabel, taskIdeaGroups, taskIdeaTitles } from './taskPresentation';
import { inspectFinalSelection, assertFinalVideoDurations } from './mediaDimensions';
import { ENFORCE_FINAL_MEDIA_DIMENSIONS } from '../../../shared/marketing-media-dimensions';

function submittedDayInRiyadh(value: string | null | undefined) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString('ar-SA-u-ca-gregory-nu-latn', { timeZone: 'Asia/Riyadh' }) : '—';
}
/** Dates from work_items.due_on are calendar days. Render as a fixed, LTR
 * Gregorian YYYY/MM/DD string, not a locale string with RTL control marks. */
function requirementDueLabel(value: string | null | undefined): string {
  const day = String(value || '').slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return match ? `${match[1]}/${match[2]}/${match[3]}` : '—';
}
function riyadhToday() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

type RejectedRatingItem = {
  id: string; assignee_name: string; idea_name: string; media_kind: 'image' | 'video';
  status: 'rejected'; rejected_at: string; rejection_note: string; rating: WorkItemRating | null;
  revision_notes?: Array<{revision_number: number;note: string;created_at: string;executor_response?: string}>;
};

type Detail = {
  task: WorkTask & { items: WorkItem[] };
  rejectedItems: RejectedRatingItem[];
  events: { id: string; action: string; note: string; actor_name: string; created_at: string; item_id: string | null }[];
  formatOptions: WorkFormat[];
  capabilities: WorkCapabilities;
  canRate: boolean;
};

/** Number of images a carousel idea asks for, read from the brief headings «الصورة 1 من 4». 1 = a single image. */
export function carouselImageCount(idea: string): number {
  let total = 1;
  for (const match of String(idea || '').matchAll(/الصورة\s+\d+\s+من\s+(\d+)/g)) total = Math.max(total, Number(match[1]) || 1);
  return Math.min(total, 10);
}
const SLOT_NAMES = ['الأولى', 'الثانية', 'الثالثة', 'الرابعة', 'الخامسة', 'السادسة', 'السابعة', 'الثامنة', 'التاسعة', 'العاشرة'];
const slotName = (index: number) => `الصورة ${SLOT_NAMES[index] || `رقم ${index + 1}`}`;

function canEvaluateItem(item: WorkItem | RejectedRatingItem): boolean {
  return item.status === 'approved' || item.status === 'rejected';
}

// Read-only structured presentation of Strategy creative briefs.
// The original idea text stays editable and unchanged in Marketing storage.
function StrategyIdeaBrief({ value }: { value: string }) {
  const text = String(value || '');
  if(!text.includes('بريف إبداعي:'))return <p className="mkw-idea-text">{text}</p>;
  const lines = text.split(/\r?\n/);
  const sections: { heading: string; lines: string[]; visual: boolean }[] = [];
  let current = { heading: 'ملخص الفكرة', lines: [] as string[], visual: false };
  for(const line of lines){
    const clean=line.trim();
    const image=clean.match(/^الصورة\s+\d+\s+من\s+\d+(?:\s+[—-]\s+.*)?$/);
    const scene=clean.match(/^المشهد\s+\d+\s*[:：].*$/);
    if(image||scene){
      if(current.lines.length||current.heading!=='ملخص الفكرة')sections.push(current);
      current={heading:clean.replace(/\s*\(I\d+\)/g,''),lines:[],visual:true};
    }else current.lines.push(line);
  }
  if(current.lines.length||current.visual)sections.push(current);
  const renderLines=(content:string[])=>content.map((line,index)=>{
    const trimmed=line.trim();
    if(!trimmed)return <div key={index} className="mkw-brief-line-break"/>;
    const match=trimmed.match(/^([^:：]{2,55})[:：]\s*(.*)$/);
    return <p key={index} className="mkw-brief-line">{match
       ? <><strong>{match[1]}:</strong> {match[2]}</>
       : trimmed}</p>;
  });
  return <div className="mkw-strategy-brief" dir="rtl">
    {sections.map((section,index)=><section key={index} className={section.visual?'mkw-brief-visual-card':'mkw-brief-intro'}>
      {section.visual && <h5>{section.heading}</h5>}
      <div className="mkw-brief-contents">{renderLines(section.lines)}</div>
    </section>)}
  </div>;
}

export function TaskDetail({ id, onClose, onChanged, onlyItems, searchAssigneeNames, focusRequirementNumber, deliveryFilter = '', captureOnly = false, focusItemId, openRatingOnLoad = false, popup = false }: { id: string; onClose: () => void; onChanged?: () => void; onlyItems?: string[]; searchAssigneeNames?: string[]; focusRequirementNumber?: number; deliveryFilter?: '' | 'on_time' | 'late'; captureOnly?: boolean; focusItemId?: string; openRatingOnLoad?: boolean; popup?: boolean }) {
  const query = useWorkQuery<Detail>('task', { id });
  const settings = useWorkQuery<WorkEvaluationSettings>('evaluation_settings');
  const [ratingItemId, setRatingItemId] = useState('');
  const [ratingScores, setRatingScores] = useState<Record<string, number | ''>>({});
  const [ratingBusy, setRatingBusy] = useState(false);
  const [ratingError, setRatingError] = useState('');
  const [openedRequirementId, setOpenedRequirementId] = useState('');
  const [savedBriefItemId, setSavedBriefItemId] = useState('');
  const focusedRequirementRef = useRef('');
  const focusedRatingRef = useRef('');
  const openedSearchRequirementRef = useRef('');
  const task = query.data?.task;
  const taskCategory = task ? taskCategoryLabel(task.name) : '';
  const taskIdeas = taskIdeaTitles(task?.items || []);
  const executorScoped = Boolean(searchAssigneeNames?.length);
  const visibleItems = filterDashboardExecutorItems(task?.items || [], searchAssigneeNames);
  const items = visibleItems.filter(item => (!onlyItems || onlyItems.includes(item.id)) && (captureOnly ? item.delivery_mode === 'drive_link' : (!deliveryFilter || item.delivery_mode !== 'drive_link')) &&
    (!deliveryFilter || item.delivery_status === deliveryFilter || (deliveryFilter === 'on_time' && item.delivery_status === 'exception_approved')));
  const rejectedItems = !deliveryFilter && !captureOnly ? filterDashboardExecutorItems(query.data?.rejectedItems || [], searchAssigneeNames).filter(item => !onlyItems || onlyItems.includes(item.id)) : [];
  const dueDates = executorScoped ? items.map(item => item.due_on).filter(Boolean).sort() : [];
  const scopedReadiness = items.length ? Math.round(items.reduce((total, item) => total + workItemReadiness(item), 0) / items.length) : 0;
  const visibleHistoryIds = new Set([...items, ...rejectedItems].map(item => item.id));
  const visibleEvents = executorScoped ? (query.data?.events || []).filter(event => event.item_id && visibleHistoryIds.has(event.item_id)) : query.data?.events || [];
  // A single executor requirement opens directly; the executor can still close it.
  useEffect(() => {
    if (!executorScoped || items.length !== 1) return;
    const key = `${id}:${items[0].id}`;
    if (openedSearchRequirementRef.current === key) return;
    openedSearchRequirementRef.current = key;
    setOpenedRequirementId(items[0].id);
  }, [id, executorScoped, items.length, items[0]?.id]);
  async function refresh() { await query.reload(); onChanged?.(); }
  const selectedRatingItem = task?.items.find(item => item.id === ratingItemId)
    || query.data?.rejectedItems?.find(item => item.id === ratingItemId);
  const ratingFinalFiles = selectedRatingItem && 'files' in selectedRatingItem
    ? selectedRatingItem.files.filter(file => file.category === 'final' && file.status === 'ready') : [];
  const canRate = Boolean(query.data?.canRate);
  const ratingRows = canRate ? (settings.data?.criteria || []).map(c => ({ id: c.id, name: c.name, binary: isBinaryProductDecisionCriterion(c.name) }))
    : (selectedRatingItem?.rating?.scores || []).map(c => ({ id: c.criterionId, name: c.criterionName, binary: isBinaryProductDecisionCriterion(c.criterionName) }));
  const ratingAllowed = Boolean(canRate && selectedRatingItem && canEvaluateItem(selectedRatingItem));
  const scored = ratingRows.length > 0 && ratingRows.every(c => Number.isInteger(ratingScores[c.id]) && ratingScores[c.id] !== ''
    && Number(ratingScores[c.id]) >= 0 && Number(ratingScores[c.id]) <= 3 && (!c.binary || [0,3].includes(Number(ratingScores[c.id]))));
  function openItemRating(item: WorkItem | RejectedRatingItem) {
    const rows = canRate ? (settings.data?.criteria || []).map(c => ({ id: c.id })) : (item.rating?.scores || []).map(c => ({ id: c.criterionId }));
    setRatingScores(Object.fromEntries(rows.map(c => [c.id,
      item.rating?.scores.find(s => s.criterionId === c.id)?.score ?? ''])));
    setRatingError(''); setRatingItemId(item.id);
  }
  // Deep-link from delivery-calendar ratings: expand the exact requirement
  // (including requirements due on other dates) and open its grading form once.
  // The existing review and permission gates remain authoritative.
  // Search by "TSK-000084 / 2": open that requirement (position in the task's list).
  useEffect(() => {
    if (!focusRequirementNumber || !query.data) return;
    const target = query.data.task.items[focusRequirementNumber - 1];
    if (!target) return;
    setOpenedRequirementId(target.id);
    window.setTimeout(() => document.getElementById(`mkw-req-${target.id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 150);
  }, [focusRequirementNumber, query.data]);
  useEffect(() => {
    if (!focusItemId || !query.data || focusedRequirementRef.current === focusItemId) return;
    const found = query.data.task.items.some(item => item.id === focusItemId);
    if (!found) return;
    focusedRequirementRef.current = focusItemId;
    setOpenedRequirementId(focusItemId);
  }, [focusItemId, query.data]);
  useEffect(() => {
    if (!focusItemId || !openRatingOnLoad || !query.data || focusedRatingRef.current === focusItemId) return;
    const item = query.data.task.items.find(entry => entry.id === focusItemId)
      || query.data.rejectedItems?.find(entry => entry.id === focusItemId);
    // Always show the requested evaluation form to permitted reviewers;
    // save remains disabled until full approval or rejection.
    if (!item || !query.data.canRate || !settings.data) return;
    focusedRatingRef.current = focusItemId;
    openItemRating(item);
  }, [focusItemId, openRatingOnLoad, query.data, settings.data]);
  async function saveItemRating() {
    if (!selectedRatingItem || !ratingAllowed || !scored) { setRatingError('أكمل التقييم بعد اعتماد المنتج 100% أو رفض المطلوب، وبدرجة 0 أو 3 لبند القبول والرفض'); return; }
    setRatingBusy(true); setRatingError('');
    try {
      const legacyArchive = !task?.items.some(item => item.id === selectedRatingItem.id);
      await workPost(legacyArchive ? 'save_rejected_rating' : 'save_rating', { itemId: selectedRatingItem.id,
        scores: ratingRows.map(row => ({ criterionId: row.id, score: ratingScores[row.id] })) });
      await refresh(); setRatingItemId('');
    } catch (e) { setRatingError(e instanceof Error ? e.message : W.invalid); }
    finally { setRatingBusy(false); }
  }
  return <Modal open title={task ? `${task.task_no} - ${taskCategory}` : W.task} onClose={onClose} className={popup ? "mkw-modal" : "mkw-fullscreen"}>
    <div className="mkw mkw-detail-view">
      <WorkAlert>{query.error}</WorkAlert>
      {!task ? <Empty>{query.loading ? W.loading : W.noData}</Empty> : <>
        <section className="mkw-detail-overview">
          <div className="mkw-detail-title"><div><span className="mkw-code">{task.task_no}</span><h2>{taskCategory}</h2>
            {STRATEGY_TASK_CATEGORIES.some(category => category === taskCategory) && taskIdeas.length > 0 && <div className="mkw-task-idea-groups" aria-label="الأفكار المرتبطة بالتاسك" dir="rtl">
              {taskIdeaGroups(taskIdeas).map((group, groupIndex) => <div className="mkw-task-idea-grid" key={groupIndex}>
                <div className="mkw-task-idea-column">{group.slice(0, 3).map((name, index) => <p key={`${groupIndex}-right-${index}`}>{name}</p>)}</div>
                {group.length > 3 && <div className="mkw-task-idea-column">{group.slice(3, 6).map((name, index) => <p key={`${groupIndex}-left-${index}`}>{name}</p>)}</div>}
              </div>)}
            </div>}
          </div><Status value={task.status} /></div>
          <div className="mkw-summary"><div><small>{W.taskNo}</small><strong dir="ltr">{task.task_no}</strong></div><div><small>{W.taskType}</small><strong>{task.type_name}</strong></div><div><small>{W.createdAt}</small><strong>{showDate(task.created_at, true)}</strong></div><div><small>{W.dueOn}</small><strong>{executorScoped ? showRange(dueDates[0] || null, dueDates[dueDates.length - 1] || null) : showRange(task.due_from, task.due_to)}</strong></div><div><small>{executorScoped ? 'عدد مطلوبات المنفذ' : W.productCount}</small><strong>{executorScoped ? items.length : task.product_count}</strong></div></div>
          {executorScoped && <div className="mkw-task-search-executor-scope" role="status"><UserCircle size={18}/>
            عرض المطلوبات الخاصة بالمنفذ: <strong>{searchAssigneeNames!.join('، ')}</strong>
          </div>}
          {(!executorScoped || items.length > 0) && <Readiness value={executorScoped ? scopedReadiness : task.readiness} />}
        </section>
        <section className="mkw-detail-items"><div className="mkw-section-title"><h2>{captureOnly ? (deliveryFilter === 'on_time' ? 'التصوير في الموعد' : deliveryFilter === 'late' ? 'تأخر في التصوير' : 'مطلوبات التصوير') : deliveryFilter === 'on_time' ? W.deliveryOnTime : deliveryFilter === 'late' ? W.deliveryLate : W.assignments}</h2><span className="mkw-muted">{items.length} {W.required}</span></div>
          {!items.length ? <Empty>{executorScoped ? 'لا توجد مطلوبات مرتبطة بهذا المنفذ حاليًا.' : W.emptyTask}</Empty> : <div className="mkw-requirement-review-list">
            {items.map((item, index) => {
              const opened = openedRequirementId === item.id;
              const reviews = item.format_reviews || [];
              const pending = reviews.filter(r => r.status === 'submitted').length;
              const approved = reviews.filter(r => r.status === 'approved').length;
              const gradeReady = canEvaluateItem(item);
              return <section key={item.id} id={`mkw-req-${item.id}`} className={`mkw-requirement-review-entry ${opened ? 'is-open' : ''} ${item.status === 'rejected' ? 'is-rejected' : ''}`}>
                <button type="button" className="mkw-requirement-review-toggle" aria-expanded={opened} onClick={() => setOpenedRequirementId(opened ? '' : item.id)}>
                  <span className="mkw-item-number">{index + 1}</span>
                  <span className="mkw-requirement-review-identify"><strong>{W.required} {index + 1}: {item.idea_name} </strong><small>{W.assignee}: {item.assignee_name} · {item.delivery_mode === 'drive_link' ? 'التصوير' : item.media_kind === 'video' ? W.video : W.image}</small><small className="mkw-requirement-due-on"><Clock size={14} aria-hidden="true" /> {item.due_on ? <>تاريخ تسليم المطلوب: <time dateTime={item.due_on} dir="ltr">{requirementDueLabel(item.due_on)}</time></> : <strong>بدون تاريخ تسليم</strong>}</small></span>
                  <Status value={item.status}/>
                  {approved > 0 && <span className="mkw-requirement-reviewed"><CheckCircle size={18} weight="fill"/>{approved} / {item.formats.length} مقاس معتمد</span>}
                  {pending > 0 && <span className="mkw-requirement-waiting">{pending} قيد المراجعة</span>}
                  {item.status === 'submitted' && item.latest_review_event?.action === 'revision_declined' && <span className="mkw-requirement-waiting">المنفذ رفض التعديل · بانتظار قرار المراجع</span>}
                  <span className="mkw-requirement-review-label">{opened ? 'إغلاق' : 'فتح المطلوب'}<CaretDown size={16}/></span>
                </button>
                <div className="mkw-requirement-rating-strip">
                  {item.delivery_mode === 'drive_link' && /^https:\/\/(drive|docs)\.google\.com\//i.test(item.capture_url || '') &&
                    <a className="mkw-capture-link-inline" href={item.capture_url || undefined} target="_blank" rel="noopener noreferrer">فتح ملفات التصوير (Google Drive)</a>}
                  {item.rating ? <div className="mkw-requirement-rating-result"><strong>تقييم المنفذ</strong>
                    <strong dir="ltr">{Number(item.rating.percentage).toLocaleString('ar-SA-u-nu-latn',{maximumFractionDigits:2})}%</strong>
                    <span className={`mkw-rating-level is-${workRatingLevel(Number(item.rating.percentage)).css}`}>{workRatingLevel(Number(item.rating.percentage)).label}</span>
                    <RatingStars percentage={Number(item.rating.percentage)}/></div>
                    : <span className="mkw-rating-unrated">لم يتم التقييم</span>}
                  {gradeReady && (canRate || item.rating) && <button type="button" className="secondary" onClick={() => openItemRating(item)}>
                    {canRate ? (item.rating ? 'تعديل التقييم' : 'تقييم المنفذ') : 'عرض التقييم'}
                  </button>}
                  {!gradeReady && canRate && <span className="mkw-rating-gate">التقييم متاح بعد اعتماد المنتج 100% أو رفض المطلوب</span>}
                </div>
                <div className="mkw-requirement-item-readiness"><Readiness value={workItemReadiness(item)} /></div>
                {opened && item.delivery_mode === 'drive_link' && <CaptureItemEditor key={`${item.id}:${item.version}`} item={item} capabilities={query.data!.capabilities} categories={settings.data?.categories || []} refresh={refresh} />}
                {opened && item.delivery_mode !== 'drive_link' && <ItemEditor key={`${item.id}:${item.version}`} item={item} number={index + 1} capabilities={query.data!.capabilities}
                  formatOptions={query.data!.formatOptions || []} canRate={query.data!.canRate} settings={settings.data} refresh={refresh}
                  onBriefSaved={() => setSavedBriefItemId(item.id)} onBriefChanged={() => setSavedBriefItemId('')} />}
                {opened && savedBriefItemId === item.id && <p className="mkw-brief-save-success" role="status">تم حفظ الفكرة والشرح بنجاح في بيانات المطلوب.</p>}
              </section>;
            })}
          </div>}
          {!!rejectedItems.length && <div className="mkw-rejected-section">
            <h3>المطلوبات المرفوضة سابقًا — سجل تاريخي للإصدارات السابقة</h3>
            {rejectedItems.map(item => <section key={item.id} className="mkw-requirement-review-entry is-rejected">
              <div className="mkw-rejected-summary">
                <div><strong>{item.idea_name}</strong><small>المنفذ: {item.assignee_name} · مرفوض · {showDate(item.rejected_at,true)}</small>
                  {item.rejection_note && <small>{item.rejection_note}</small>}
                  {!!item.revision_notes?.length && <div className="mkw-review-revision-records">{item.revision_notes.map((revision, index) =>
                    <div key={index} className="mkw-review-revision-record"><strong>التعديل {revision.revision_number || index+1}</strong>
                      <ReviewNoteDocument text={revision.note}/></div>)}</div>}</div>
                <div className="mkw-actions">
                  {item.rating && <div className="mkw-requirement-rating-result"><strong>تقييم المنفذ</strong>
                    <strong dir="ltr">{Number(item.rating.percentage).toLocaleString('ar-SA-u-nu-latn',{maximumFractionDigits:2})}%</strong>
                    <span className={`mkw-rating-level is-${workRatingLevel(Number(item.rating.percentage)).css}`}>{workRatingLevel(Number(item.rating.percentage)).label}</span>
                    <RatingStars percentage={Number(item.rating.percentage)}/>
                  </div>}
                  {(canRate || item.rating) && <button type="button" className="secondary" onClick={() => openItemRating(item)}>
                    {canRate ? item.rating ? 'تعديل التقييم' : 'تقييم المنفذ' : 'عرض التقييم'}
                  </button>}
                </div>
              </div>
            </section>)}
          </div>}
        </section>
        <details className="mkw-history"><summary>{W.history}</summary>{visibleEvents.map(event => <article key={event.id}><div className="mkw-section-title"><strong>{event.actor_name}</strong><small>{showDate(event.created_at, true)}</small></div><Status value={event.action} />{event.note && <p>{event.note}</p>}</article>)}</details>
      </>}
      <Modal open={Boolean(ratingItemId && selectedRatingItem)} title={`تقييم المنفذ — ${selectedRatingItem?.assignee_name || ''}`}
        onClose={() => setRatingItemId('')} className="mkw-rating-modal">
        <div className="mkw mkw-rating-form">
          <WorkAlert>{ratingError}</WorkAlert>
          {selectedRatingItem && !canEvaluateItem(selectedRatingItem) && <WorkAlert>يمكنك معاينة المطلوب الآن، لكن حفظ التقييم متاح فقط بعد اعتماد المنتج 100% أو رفض المطلوب.</WorkAlert>}
          {selectedRatingItem && <section className="mkw-rating-reference">
            <div className="mkw-rating-reference-head">
              <strong>{selectedRatingItem.idea_name || 'المطلوب'}</strong>
              <small>المنفذ: {selectedRatingItem.assignee_name || '—'} · {selectedRatingItem.media_kind === 'video' ? 'فيديو' : 'صورة'}</small>
            </div>
            {'idea' in selectedRatingItem && selectedRatingItem.idea?.trim() && <p>{selectedRatingItem.idea}</p>}
            {!!ratingFinalFiles.length && <details open={Boolean(focusItemId && openRatingOnLoad)}>
              <summary>معاينة الملفات النهائية ({ratingFinalFiles.length})</summary>
              <FilesPreview files={ratingFinalFiles} formats={'formats' in selectedRatingItem ? selectedRatingItem.formats : []} />
            </details>}
          </section>}
          <div className="mkw-rating-criteria-grid">
            {ratingRows.map(row => <label key={row.id} className="mkw-rating-criterion">
              <span>{row.name}</span>
              {ratingAllowed ? (row.binary
                ? <select className="mkw-rating-binary" value={ratingScores[row.id] ?? ''} disabled={ratingBusy}
                    aria-label={`${row.name} — 0 أو 3 فقط`}
                    onChange={event => setRatingScores(current => ({...current,[row.id]:event.target.value === '' ? '' : Number(event.target.value)}))}>
                    <option value="">اختر 0 أو 3</option><option value="0">0 — رفض</option><option value="3">3 — قبول</option>
                  </select>
                : <input type="number" min="0" max="3" step="1" value={ratingScores[row.id] ?? ''}
                    disabled={ratingBusy} placeholder="0 - 3"
                    onChange={event => { const value = event.target.value;
                      if (value === '') setRatingScores(current => ({...current,[row.id]:''}));
                      else if (/^[0-3]$/.test(value)) setRatingScores(current => ({...current,[row.id]:Number(value)})); }} />)
                : <strong>{ratingScores[row.id] ?? '—'} / 3</strong>}
            </label>)}
          </div>
          {ratingAllowed && <div className="mkw-actions"><button type="button" className="primary" disabled={ratingBusy || !scored}
            onClick={() => void saveItemRating()}>حفظ التقييم</button></div>}
        </div>
      </Modal>
    </div>
  </Modal>;
}

export function RatingStars({ percentage }: { percentage: number }) {
  const level = workRatingLevel(percentage);
  return <span className={`mkw-rating-stars is-${level.css}`} aria-label={`${level.stars} نجوم`}>{Array.from({ length: 5 }, (_, n) =>
    <Star key={n} size={17} weight={n < level.stars ? 'fill' : 'regular'} />)}</span>;
}


function ReviewNoteDocument({ text }: { text: string }) {
  const blocks = parseReviewNote(text);
  return <div className="mkw-review-document" dir="rtl">
    {blocks.map((block, index) => {
      const content = block.text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map((part, partIndex) =>
        part.startsWith('**') && part.endsWith('**')
          ? <strong key={partIndex}>{part.slice(2,-2)}</strong> : <span key={partIndex}>{part}</span>);
      if (block.kind === 'heading') return <h5 key={index}>{content}</h5>;
      if (block.kind === 'bullet' || block.kind === 'numbered') return <div key={index} className="mkw-review-document-point">
        <span aria-hidden="true">{block.kind === 'bullet' ? '•' : `${block.number}.`}</span><p>{content}</p>
      </div>;
      return <p key={index}>{content}</p>;
    })}
  </div>;
}

/** One downloadable brief for both photography and normal production requirements. */
function CreativeBriefDownload({item}: {item: WorkItem}) {
  if(!item.creative_treatment)return null;
  return <section className="mkw-creative-treatment" aria-label="البريف">
    <strong>البريف</strong>
    <button type="button" className="secondary" onClick={() => downloadCreativeTreatmentDocx(item.idea_name,item.creative_treatment || '')}>
      <FileArrowDown size={18}/>تحميل البريف DOCX</button>
    <small>{item.media_kind === 'image' ? 'التصميم صورة بصورة · التصور البصري · تعليمات التنفيذ' : 'الهوك · النص / الفويس أوفر · السيناريو التفصيلي'}</small>
  </section>;
}

/** Photography is a delivery link, not a publishable final file. */
function CaptureItemEditor({ item, capabilities, categories, refresh }: { item: WorkItem; capabilities: WorkCapabilities; categories: Array<{ id: string; name: string }>; refresh: () => Promise<void> }) {
  const { user } = useAuth();
  const own = user?.id === item.assigned_to;
  const canEditIdea = item.status !== 'rejected' && (capabilities.editTask ||
    (own && ['in_progress', 'editing', 'submitted'].includes(item.status)));
  const [editingIdea, setEditingIdea] = useState(false);
  const [idea, setIdea] = useState(item.idea);
  const [explanation, setExplanation] = useState(item.explanation || '');
  const [url,setUrl] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const ideaChanged = idea !== item.idea || explanation !== (item.explanation || '');
  async function saveIdea() {
    if (!canEditIdea || !editingIdea || !ideaChanged || busy) return;
    setBusy(true); setError('');
    try {
      await workPost('save_item', { itemId: item.id, version: item.version, idea, explanation });
      setEditingIdea(false);
      await refresh();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'تعذر حفظ تعديل الفكرة'); }
    finally { setBusy(false); }
  }
  const savedUrl = item.capture_url || '';
  const safeUrl = /^https:\/\/(drive|docs)\.google\.com\//i.test(savedUrl) ? savedUrl : '';
  const revisionNotes = [...(item.review_notes || [])].sort((x, y) => (x.revision_number || 0) - (y.revision_number || 0));
  // Same rule as every other executor: the photographer first accepts or declines the requested revision;
  // only after accepting does the requirement reopen for a corrected link.
  const hasUnansweredRevision = (item.review_notes || []).some(entry => !entry.executor_response);
  const canRespondRevision = own && item.status === 'revision' && hasUnansweredRevision;
  const canResubmit = own && item.status === 'editing' && Boolean(savedUrl);
  const [declineEditor, setDeclineEditor] = useState(false), [declineReason, setDeclineReason] = useState('');
  async function respondRevision(accept: boolean) {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await workPost(accept ? 'accept_revision' : 'decline_revision', accept
        ? { itemId: item.id, version: item.version }
        : { itemId: item.id, version: item.version, reason: declineReason.trim() });
      setDeclineEditor(false); setDeclineReason('');
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذر حفظ الرد على التعديل'); }
    finally { setBusy(false); }
  }
  const canReviewLink = capabilities.review && item.status === 'submitted' && Boolean(safeUrl);
  const canAskRevision = canReviewLink && revisionNotes.length < 3;
  const [noteType, setNoteType] = useState(''), [note, setNote] = useState(''), [revising, setRevising] = useState(false);
  async function decide(decision: 'approve' | 'revise' | 'reject') {
    if (busy) return;
    if (decision === 'revise' && (!note.trim() || !noteType)) { setError('اختر نوع الملاحظة واكتب التفاصيل'); return; }
    if (decision === 'reject' && !window.confirm(W.rejectedConfirm)) return;
    setBusy(true); setError('');
    try {
      await workPost('review', { itemId: item.id, version: item.version, decision,
        note: decision === 'revise' ? note : '', categoryId: decision === 'revise' ? noteType : undefined });
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذر حفظ القرار'); }
    finally { setBusy(false); }
  }
  async function submit() {
    if (!own || (savedUrl && !canResubmit) || busy) return;
    setBusy(true); setError('');
    try {
      await workPost('submit_capture_link', {itemId:item.id,version:item.version,url:url.trim()});
      await refresh();
    } catch(e) { setError(e instanceof Error ? e.message : 'تعذر حفظ رابط التصوير'); }
    finally { setBusy(false); }
  }
  return <article className="mkw-requirement-editor mkw-capture-editor" dir="rtl">
    <WorkAlert>{error}</WorkAlert>
    <div className="mkw-item-detail-grid">
      <section className="mkw-item-idea">
        <div className="mkw-section-title"><h4>{W.idea}</h4></div>
        <div className="mkw-execution-quick-row mkw-strategy-quick-row">
          <Field label={W.required}><p className="mkw-idea-text">{item.media_kind === 'video' ? 'فيديو' : 'صورة'}</p></Field>
          <div className="mkw-execution-formats"><strong>{W.sizes}</strong><Formats formats={item.formats}/></div>
          <div className="mkw-idea-brief-field">
            <Field label="الفكرة — البريف الإبداعي والسيارات المعتمدة">
              {canEditIdea && editingIdea
                ? <textarea aria-label="تعديل فكرة التصوير" value={idea} disabled={busy} maxLength={20000}
                    onChange={event => setIdea(event.target.value)}/>
                : <StrategyIdeaBrief value={item.idea}/>}
            </Field>
            {canEditIdea && <button type="button" className="secondary mkw-idea-edit-toggle" disabled={busy}
              onClick={() => { if (editingIdea) { setIdea(item.idea); setExplanation(item.explanation || ''); } setEditingIdea(value => !value); }}>
              {editingIdea ? 'إلغاء تعديل الفكرة' : 'تعديل الفكرة'}
            </button>}
          </div>
          <div className="mkw-explanation-brief-row">
            <Field label="الشرح — الجمهور والهدف والرسالة">
              {canEditIdea && editingIdea
                ? <textarea aria-label="تعديل شرح فكرة التصوير" value={explanation} disabled={busy} maxLength={20000}
                    onChange={event => setExplanation(event.target.value)}/>
                : <p className="mkw-idea-text">{item.explanation || '—'}</p>}
            </Field>
            <CreativeBriefDownload item={item}/>
          </div>
          {canEditIdea && editingIdea && <div className="mkw-idea-save-actions">
            <button type="button" className="primary" disabled={busy || !ideaChanged} onClick={() => void saveIdea()}>
              حفظ الفكرة والشرح
            </button>
            <small className="mkw-muted">حفظ الفكرة لا يغيّر موعد التسليم أو رابط التصوير أو حالة اعتماد المطلوب.</small>
          </div>}
          <div className="mkw-prominent-due"><Field label="تاريخ تسليم التصوير"><strong>{showDate(item.due_on)}</strong></Field></div>
        </div>
      </section>
    </div>
    <ItemInquiry item={item} own={own} canAnswer={capabilities.review} refresh={refresh}/>
    <section className="mkw-capture-link-section"><h4>رابط ملفات التصوير — Google Drive</h4>
      {safeUrl && <><a href={safeUrl} target="_blank" rel="noopener noreferrer">فتح ملفات التصوير على Google Drive</a>
          <small>تم تسليم الرابط بتاريخ {showDate(item.capture_submitted_at,true)}</small></>}
      {canResubmit || (!safeUrl && own && item.status !== 'inquiry') ? <div className="mkw-capture-link-form"><p>{canResubmit ? 'قبلت التعديل المطلوب على ملفات التصوير. عدّل الملفات على Google Drive ثم أرسل رابط المشاركة من جديد.' : 'ارفع ملفات التصوير على Google Drive ثم ضع رابط المشاركة هنا، ثم يراجعه المراجع مثل باقي المطلوبات.'}</p>
          <input type="url" dir="ltr" aria-label="رابط ملفات التصوير" value={url} placeholder="https://drive.google.com/drive/folders/..." disabled={busy}
            onChange={event => setUrl(event.target.value)} maxLength={1500}/>
          <button type="button" className="primary" disabled={busy || !url.trim()} onClick={() => void submit()}>
            {busy ? 'جارٍ حفظ رابط التصوير' : canResubmit ? 'إرسال الرابط المعدّل للمراجعة' : 'حفظ رابط التصوير وإرساله للمراجعة'}</button></div>
        : !safeUrl && <p className="mkw-muted">بانتظار المصور لرفع ملفات التصوير ومشاركة الرابط.</p>}
    </section>
    <section className="mkw-note-management">
      <div className="mkw-section-title"><h4>ملاحظات المراجعة</h4>
        <span className="mkw-revision-limit">التعديلات المسجلة: {revisionNotes.length} / 3</span></div>
      {revisionNotes.length > 0 ? <div className="mkw-review-revision-records">{revisionNotes.map((entry, index) =>
        <article key={entry.id} className="mkw-review-revision-record">
          <header><strong>التعديل {entry.revision_number || index + 1}</strong><span>{entry.category_name || W.reviewNote}</span></header>
          <ReviewNoteDocument text={entry.note}/>
          <footer>{entry.author_name} · {showDate(entry.created_at, true)}
            {entry.executor_response === 'accepted' ? ' · المنفذ قبل التعديل' :
             entry.executor_response === 'declined' ? ' · المنفذ رفض التعديل' :
             item.status === 'revision' ? ' · بانتظار رد المنفذ' : ''}
          </footer>
        </article>)}</div> : <span className="mkw-muted">لا توجد تعديلات محفوظة لهذا المطلوب.</span>}
      {canRespondRevision && <div className="mkw-revision-decline-action">
        <div className="mkw-actions"><button type="button" className="primary" disabled={busy} onClick={() => void respondRevision(true)}>قبول التعديل · قيد التعديل</button>
          {!declineEditor && <button type="button" className="secondary danger" disabled={busy}
            onClick={() => setDeclineEditor(true)}>رفض التعديل · قيد المراجعة</button>}</div>
        {declineEditor && <div className="mkw-revision-decline-form"><strong>رفض التعديل المطلوب</strong>
          <p>سيعود رابط التصوير الحالي للمراجعة، ويكون قرار اعتماده أو رفضه للمراجع.</p>
          <label>سبب الرفض<textarea rows={3} value={declineReason} maxLength={2000} disabled={busy}
            onChange={event => setDeclineReason(event.target.value)}/></label>
          <div className="mkw-actions"><button type="button" className="primary" disabled={busy}
            onClick={() => void respondRevision(false)}>تأكيد الرفض وإرسال للمراجعة</button>
            <button type="button" className="secondary" disabled={busy}
              onClick={() => { setDeclineEditor(false); setDeclineReason(''); }}>إلغاء</button></div></div>}
      </div>}
      {canReviewLink && !revising && <div className="mkw-actions">
        <button type="button" className="primary" disabled={busy} onClick={() => void decide('approve')}>اعتماد 100%</button>
        {canAskRevision && <button type="button" className="secondary" disabled={busy} onClick={() => { setRevising(true); setError(''); }}>+ إضافة تعديل</button>}
        <button type="button" className="secondary danger" disabled={busy} onClick={() => void decide('reject')}>رفض المطلوب</button>
      </div>}
      {canReviewLink && revising && <div className="mkw-review-controls">
        <div className="mkw-note-fields"><Field label="نوع التعديل"><select value={noteType} disabled={busy} onChange={event => setNoteType(event.target.value)}>
          <option value="">اختر النوع</option>{categories.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
          <Field label={`ملاحظات التعديل ${revisionNotes.length + 1}`}><textarea rows={5} dir="rtl" aria-label="تفاصيل ملاحظة التعديل" value={note} disabled={busy} maxLength={10000}
            placeholder="اكتب التعديل المطلوب. بعد الحفظ لا يمكن تغيير الملاحظة أو حذفها." onChange={event => setNote(event.target.value)}/></Field></div>
        <div className="mkw-actions">
          <button type="button" className="primary" disabled={busy || !noteType || !note.trim()} onClick={() => void decide('revise')}>حفظ التعديل {revisionNotes.length + 1} نهائيًا</button>
          <button type="button" className="secondary" disabled={busy} onClick={() => { setRevising(false); setNote(''); setNoteType(''); }}>إلغاء قبل الحفظ</button>
        </div>
      </div>}
    </section>
  </article>;
}

function ItemEditor({ item, number, capabilities, formatOptions, canRate, settings, refresh, onBriefSaved, onBriefChanged }: {
  item: WorkItem; number: number; capabilities: WorkCapabilities; formatOptions: WorkFormat[]; canRate: boolean;
  settings: WorkEvaluationSettings | null; refresh: () => Promise<void>;
  onBriefSaved: () => void; onBriefChanged: () => void;
}) {
  const { user } = useAuth();
  const own = user?.id === item.assigned_to;
  const editable = !['approved','revision','rejected','inquiry'].includes(item.status) && (own || capabilities.editTask);
  const canEditBrief = item.status !== 'rejected' && (editable || capabilities.editTask);
  const canUpload = !['approved','rejected','revision','inquiry'].includes(item.status) && own && hasPermission(user, 'marketing.task.final_file.upload');
  const canSubmit = canUpload && ['in_progress','editing','revision','submitted'].includes(item.status);
  const lateForSubmission = Boolean(item.due_on && item.due_on < riyadhToday());
  const [idea, setIdea] = useState(item.idea), [ideaName, setIdeaName] = useState(item.idea_name), [explanation, setExplanation] = useState(item.explanation || ''), [dueOn, setDueOn] = useState(item.due_on || '');
  const [editingIdea, setEditingIdea] = useState(false);
  const fromStrategy = Boolean(item.creative_treatment);
  const [note, setNote] = useState(''), [noteType, setNoteType] = useState('');
  const [showNoteEditor, setShowNoteEditor] = useState(false);
  const [revisionFormat, setRevisionFormat] = useState<string | null>(null);
  const [showFormatPicker, setShowFormatPicker] = useState(false);
  // Carousel ideas: the executor picks the image of each position (first, second, …); they are uploaded in exactly that order.
  const carouselCount = item.media_kind === 'image' ? Math.max(item.carousel_count || 1, carouselImageCount(item.idea)) : 1;
  const [slotFiles, setSlotFiles] = useState<Record<string, (File | null)[]>>({});
  const [newFormatIds, setNewFormatIds] = useState<string[]>([]);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ name: string; percent: number } | null>(null);
  const controller = useRef<AbortController | null>(null), version = useRef(item.version);
  // Automatic submission advances the server version when its final file is
  // committed. Keep later review/edit requests on that canonical version.
  useEffect(() => { version.current = item.version; }, [item.version]);
  useEffect(() => () => controller.current?.abort(), []);
  const ideaFiles = item.files.filter(file => file.category === 'idea');
  const finals = item.files.filter(file => file.category === 'final');
  const states = new Map((item.format_reviews || []).map(r => [r.format_id, r.status]));
  const readyToSubmit = !item.format_reviews?.some(r=>r.status === 'revision') &&
    item.formats.some(format => !states.has(format.id) && finalCoverage({ formats: [format], files: item.files, media_kind: item.media_kind }));
  const reviewableFormats = item.status === 'rejected' ? [] : workReviewableFormats(item, 'revise');
  const approvableFormats = item.status === 'rejected' ? [] : workReviewableFormats(item, 'approve');
  const reviewableFormatIds = new Set(reviewableFormats.map(format => format.id));
  const approvableFormatIds = new Set(approvableFormats.map(format => format.id));
  const approvedFormatIds = new Set((item.format_reviews || []).filter(row => row.status === 'approved').map(row => row.format_id));
  const configuredIds = new Set(item.formats.map(format => format.id));
  const configuredSizes = new Set(item.formats.map(workFormatDisplay));
  const availableFormats = formatOptions.filter(format => !configuredIds.has(format.id) && !configuredSizes.has(workFormatDisplay(format)) && supportsWorkMedia(item.media_kind, format.name));
  const categories = settings?.categories || [];
  const rating = item.rating;
  const revisionPending = (item.format_reviews || []).some(row => row.status === 'revision');
  // The item and unanswered review note are the durable revision request.
  // An older task may have a valid outstanding note but no matching format
  // review row after an upgrade. Upload permission is NOT response permission.
  const hasUnansweredRevision = (item.review_notes || []).some(note => !note.executor_response);
  const canRespondRevision = own && item.status === 'revision' && (revisionPending || hasUnansweredRevision);
  const awaitingDecision = item.status === 'submitted' && item.latest_review_event?.action === 'revision_declined';
  const revisionNotes = [...(item.review_notes || [])].sort((a,b) => (a.revision_number || 0) - (b.revision_number || 0) || a.created_at.localeCompare(b.created_at));
  const revisionsLeft = Math.max(0, 3 - revisionNotes.length);
  const canAddRevision = capabilities.review && revisionsLeft > 0 && (item.status === 'revision' ||
    (['in_progress','submitted'].includes(item.status) && reviewableFormats.length > 0));
  const [declineEditor, setDeclineEditor] = useState(false);
  const [declineReason, setDeclineReason] = useState('');
  const noteEditorRef = useRef<HTMLTextAreaElement | null>(null);
  function formatNote(style: 'bold' | 'bullet' | 'numbered' | 'heading') {
    const editor = noteEditorRef.current;
    const from = editor?.selectionStart ?? note.length;
    const to = editor?.selectionEnd ?? note.length;
    const selected = note.slice(from, to);
    const replacement = style === 'bold' ? `**${selected || 'نص مهم'}**`
      : style === 'heading' ? `# ${selected || 'عنوان الملاحظة'}`
      : (selected || 'نقطة جديدة').split('\n').map((line, index) => `${style === 'bullet' ? '•' : `${index + 1}.`} ${line}`).join('\n');
    setNote(note.slice(0, from) + replacement + note.slice(to));
    window.requestAnimationFrame(() => { editor?.focus(); editor?.setSelectionRange(from, from + replacement.length); });
  }
  async function acceptRevision() {
    const saved = await run(() => workPost('accept_revision', {itemId:item.id,version:version.current}));
    if (saved) {setDeclineEditor(false);setDeclineReason('');}
  }
  async function declineRevision() {
    const saved = await run(() => workPost('decline_revision', {
      itemId: item.id, version: version.current, reason: declineReason.trim(),
    }));
    if (saved) { setDeclineEditor(false); setDeclineReason(''); }
  }

  async function persist() {
    if (!canEditBrief) return version.current;
    if (idea === item.idea && ideaName === item.idea_name && explanation === (item.explanation || '') && dueOn === (item.due_on || '')) return version.current;
    const result = await workPost<{ version: number }>('save_item', { itemId: item.id, version: version.current, idea, ideaName, explanation,
      ...(editable && capabilities.editTask ? { ...(dueOn || item.due_on ? { dueOn } : {}) } : {}) });
    version.current = result.version; return result.version;
  }
  async function run(operation: () => Promise<unknown>): Promise<boolean> {
    if (busy) return false;
    setBusy(true); setError('');
    try { await operation(); await refresh(); return true; }
    catch (e) { setError(e instanceof Error ? e.message : W.invalid); return false; }
    finally { setBusy(false); }
  }
  async function upload(files: FileList | File[] | null, category: 'idea' | 'final', formatIds: string[] = [], inOrder = false) {
    if (!files?.length || busy) return;
    const selected = Array.from(files);
    if (selected.some(file => category === 'idea' ? !ideaFileAllowed(file.name) : !workFileMatches(item.media_kind, file.name, file.type))) { setError(W.fileInvalid); return; }
    await run(async () => {
      const uploadController = new AbortController(); controller.current = uploadController;
      try {
        const formats = item.formats.filter(format => formatIds.includes(format.id));
        const dimensions = category === 'final' && ENFORCE_FINAL_MEDIA_DIMENSIONS
          ? await inspectFinalSelection(selected, item.media_kind, formats, uploadController.signal,
            file => setProgress({ name: `\u062c\u0627\u0631\u064a \u0627\u0644\u062a\u062d\u0642\u0642 \u0645\u0646 \u0627\u0644\u0645\u0642\u0627\u0633: ${file.name}`, percent: 0 })) : [];
        if (category === 'final' && item.media_kind === 'video') await assertFinalVideoDurations(selected, uploadController.signal);
        if (uploadController.signal.aborted) throw new DOMException(W.cancel, 'AbortError');
        await persist();
        // Notify the server only with the final file of this selection: a
        // multi-file image upload must not submit after the first image.
        for (const [index, file] of selected.entries()) {
          if (uploadController.signal.aborted) throw new DOMException(W.cancel, 'AbortError');
          await uploadWorkFile(file, { itemId: item.id, category, formatIds, dimensions: dimensions[index], ...(inOrder ? { slot: index } : {}) },
            percent => setProgress({ name: file.name, percent }), uploadController.signal,
            // Video: the single file completes the requirement, so it is sent automatically. Images: the executor may upload one image or
            // several (carousel) in separate picks, so nothing is sent until they press «إرسال للمراجعة».
            category === 'final' && item.media_kind === 'video' && index === selected.length - 1);
        }
      }
      finally { setProgress(null); controller.current = null; }
    });
  }
  function beginRevision(formatId?: string) {
    setRevisionFormat(formatId || 'all');
    setNoteType(''); setNote(''); setShowNoteEditor(true); setError('');
  }
  async function review(decision: 'approve' | 'revise' | 'reject', formatId?: string) {
    if (decision === 'revise' && (!note.trim() || !noteType)) { setError('اختر نوع الملاحظة واكتب التفاصيل'); return; }
    if (decision === 'reject' && !window.confirm(W.rejectedConfirm)) return;
    const saved = await run(() => workPost('review', { itemId: item.id, version: version.current, decision,
      ...(formatId ? { formatId } : {}), note: decision === 'revise' ? note : '', categoryId: decision === 'revise' ? noteType : undefined }));
    if (saved) { setRevisionFormat(null); setShowNoteEditor(false); setNote(''); setNoteType(''); }
  }
  async function undoApproval(formatId?: string) {
    const message = formatId
      ? 'تراجع عن اعتماد هذا المقاس؟ ستبقى الملفات مرفوعة ويعود المقاس للمراجعة.'
      : 'تراجع عن اعتماد المنتج 100% للملفات المرفوعة؟ ستبقى الملفات مرفوعة وتعود المقاسات المعتمدة للمراجعة.';
    if (!window.confirm(message)) return;
    await run(() => workPost('unapprove', { itemId: item.id, version: version.current,
      ...(formatId ? { formatId } : {}) }));
  }
  async function addFormats() {
    if (!newFormatIds.length) { setError(W.selectFormats); return; }
    const saved = await run(() => workPost('add_item_formats', { itemId: item.id, version: version.current, formatIds: newFormatIds }));
    if (saved) { setNewFormatIds([]); setShowFormatPicker(false); }
  }
  async function removeFormat(format: WorkFormat) {
    if (!capabilities.manageFormats || item.formats.length <= 1) return;
    const title = workFormatDisplay(format);
    const attached = finals.filter(file => file.format_id === format.id).length;
    if (!window.confirm(`حذف المقاس «${title}» من المطلوب؟${attached ? `\nسيتم فصل ${attached} ملف/ملفات من المطلوب مع حفظ بياناتها في سجل التغييرات.` : ''}\nستظل كل المقاسات المتبقية إلزامية.`)) return;
    await run(() => workPost('remove_item_format', { itemId: item.id, formatId: format.id, version: version.current }));
  }
  async function requestDeadlineException() {
    const note = window.prompt('سبب طلب استثناء التأخير (اختياري)؟', '') ?? '';
    await run(() => workPost('request_deadline_exception', { itemId: item.id, note }));
  }
  async function decideDeadlineException(decision: 'approve' | 'reject') {
    const note = window.prompt(decision === 'approve' ? 'ملاحظة اعتماد الاستثناء (اختياري)؟' : 'سبب رفض الاستثناء (اختياري)؟', '') ?? '';
    await run(() => workPost(decision === 'approve' ? 'approve_deadline_exception' : 'reject_deadline_exception', { itemId: item.id, note }));
  }
  return <article className="mkw-execution-item"><header className="mkw-execution-header"><div className="mkw-execution-title"><span className="mkw-item-number">{number}</span><div><h3>{W.required} {number}</h3><div className="mkw-muted"><UserCircle size={16} />{W.assignee}: {item.assignee_name} · {W.department}: {item.department_name}</div></div></div><div className="mkw-actions"><MediaLabel kind={item.media_kind} /><Status value={item.status} />{item.delivery_status && <span className={`mkw-delivery-badge ${item.delivery_status === 'on_time' || item.delivery_status === 'exception_approved' ? 'is-on-time' : 'is-late'}`}>{item.delivery_status === 'on_time' ? W.deliveryOnTime : item.delivery_status === 'exception_approved' ? W.deliveryExceptionApproved : W.deliveryLate}</span>}</div></header>
    <div className="mkw-item"><WorkAlert>{error}</WorkAlert>
      {item.status === 'rejected' && <div className="mkw-rejected-final-message" role="status">
        <strong>✕ مرفوض — تم حسم المطلوب</strong>
        <p>المطلوب محفوظ داخل التاسك ويحتسب 100% في جاهزيته، لكنه ليس منتجًا معتمدًا ولا يظهر في المنتجات.</p>
      </div>}
      {awaitingDecision && <div className="mkw-revision-declined-state" role="status">
        <strong>المنفذ رفض التعديل المطلوب — بانتظار قرار المراجع</strong>
        <p>يمكن للأدمن أو مدير النظام اعتماد الملفات المرفوعة المستوفية للمقاسات أو رفض المنتج{revisionsLeft > 0 ? `، أو طلب تعديل جديد (المتبقي ${revisionsLeft} من 3) فيُعاد المطلوب للمنفذ.` : '.'} لا يتم الاعتماد تلقائيًا.</p>
        {item.latest_review_event?.note && <p><strong>رد المنفذ:</strong> {item.latest_review_event.note}</p>}
      </div>}
      {item.delivery_status && <div className="mkw-execution-delivery"><span>{W.dueOn}: <strong>{showDate(item.due_on)}</strong></span><span>{W.deliveredAt}: <strong>{submittedDayInRiyadh(item.submitted_at)}</strong></span></div>}
      {canRate && item.deadline_exception?.status === 'pending' && <section className="mkw-deadline-exception" role="status">
        <strong>طلب استثناء عن موعد التسليم</strong><p>{item.deadline_exception.request_note || 'طلب المنفذ اعتماد استثناء التأخير.'}</p>
        <div className="mkw-actions"><button type="button" className="primary" disabled={busy} onClick={() => void decideDeadlineException('approve')}>قبول الاستثناء</button>
          <button type="button" className="secondary danger" disabled={busy} onClick={() => void decideDeadlineException('reject')}>رفض الاستثناء</button></div>
      </section>}
      {item.deadline_exception?.status === 'approved' && <div className="mkw-revision-declined-state" role="status"><strong>استثناء التأخير معتمد</strong><p>تم اعتماد الاستثناء بواسطة {item.deadline_exception.decided_by_name || 'المراجع'}.</p></div>}
      {item.deadline_exception?.status === 'rejected' && <div className="mkw-revision-declined-state" role="status"><strong>تم رفض استثناء التأخير</strong>{item.deadline_exception.decision_note && <p>{item.deadline_exception.decision_note}</p>}</div>}
      <ItemInquiry item={item} own={own} canAnswer={capabilities.review} refresh={refresh}/>
      <section className="mkw-note-management">
        <div className="mkw-section-title"><h4>ملاحظات المراجعة</h4>
          <span className="mkw-revision-limit">التعديلات المسجلة: {revisionNotes.length} / 3 · لا يمكن تعديل أو حذف أي تعديل محفوظ</span>
          {canAddRevision && <button type="button" className="secondary" disabled={busy} onClick={() => beginRevision()}>
            <Plus size={16}/> + إضافة تعديل</button>}
        </div>
        {revisionNotes.length > 0 ? <div className="mkw-review-revision-records">{revisionNotes.map((entry,index) =>
          <article key={entry.id} className="mkw-review-revision-record">
            <header><strong>التعديل {entry.revision_number || index+1}</strong>
              <span>{entry.category_name || W.reviewNote}</span></header>
            <ReviewNoteDocument text={entry.note}/>
            <footer>{entry.author_name} · {showDate(entry.created_at,true)}
              {entry.executor_response === 'accepted' ? ' · المنفذ قبل التعديل' :
               entry.executor_response === 'declined' ? ' · المنفذ رفض التعديل' :
               item.status === 'revision' ? ' · بانتظار رد المنفذ' : ''}
            </footer>
          </article>)}</div> : <span className="mkw-muted">لا توجد تعديلات محفوظة لهذا المطلوب.</span>}
        {revisionsLeft === 0 && <p className="mkw-revision-limit">تم استنفاد التعديلات الثلاثة لهذا المطلوب. لا يمكن إضافة تعديل رابع حتى بعد رفع ملفات جديدة.</p>}
        {showNoteEditor && canAddRevision && revisionFormat !== null && <div className="mkw-review-controls">
          <div className="mkw-note-fields"><Field label="نوع التعديل"><select value={noteType} disabled={busy}
            onChange={event => setNoteType(event.target.value)}><option value="">اختر النوع</option>
            {categories.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
            <div className="mkw-field"><span>ملاحظات التعديل {revisionNotes.length+1}</span><div className="mkw-note-composer">
              <div className="mkw-note-toolbar" aria-label="تنسيق الملاحظة">
                <button type="button" className="secondary" disabled={busy} onClick={() => formatNote('heading')}>عنوان</button>
                <button type="button" className="secondary" disabled={busy} onClick={() => formatNote('bold')}>غامق</button>
                <button type="button" className="secondary" disabled={busy} onClick={() => formatNote('bullet')}>• نقاط</button>
                <button type="button" className="secondary" disabled={busy} onClick={() => formatNote('numbered')}>1. ترقيم</button>
              </div>
              <textarea ref={noteEditorRef} rows={5} dir="rtl" aria-label="تفاصيل ملاحظة التعديل" value={note} disabled={busy}
                maxLength={10000} placeholder="اكتب التعديل المطلوب. بعد الحفظ لا يمكن تغيير الملاحظة أو حذفها."
                onChange={event=>setNote(event.target.value)}/>
              {!!note.trim() && <details className="mkw-note-preview"><summary>معاينة التنسيق قبل الحفظ</summary><ReviewNoteDocument text={note}/></details>}
            </div></div>
          </div><div className="mkw-actions">
            <button type="button" className="primary" disabled={busy || !noteType || !note.trim()}
              onClick={()=>void review('revise',revisionFormat==='all' ? undefined : revisionFormat || undefined)}>حفظ التعديل {revisionNotes.length+1} نهائيًا</button>
            <button type="button" className="secondary" disabled={busy} onClick={()=>{setShowNoteEditor(false);setRevisionFormat(null);}}>إلغاء قبل الحفظ</button>
          </div>
        </div>}
        {canRespondRevision && <div className="mkw-revision-decline-action">
          <div className="mkw-actions"><button type="button" className="primary" disabled={busy} onClick={()=>void acceptRevision()}>قبول التعديل · قيد التعديل</button>
            {!declineEditor && <button type="button" className="secondary danger" disabled={busy}
              onClick={()=>setDeclineEditor(true)}>رفض التعديل · قيد المراجعة</button>}</div>
          {declineEditor && <div className="mkw-revision-decline-form"><strong>رفض التعديل المطلوب</strong>
            <p>ستعود الملفات الحالية للمراجعة، ويكون للأدمن أو مدير النظام فقط قرار اعتماد المنتج 100% أو رفضه.</p>
            <label>سبب الرفض (اختياري)<textarea rows={3} value={declineReason} maxLength={2000} disabled={busy}
              onChange={event=>setDeclineReason(event.target.value)}/></label>
            <div className="mkw-actions"><button type="button" className="primary" disabled={busy}
              onClick={()=>void declineRevision()}>تأكيد الرفض وإرسال للمراجعة</button>
              <button type="button" className="secondary" disabled={busy}
                onClick={()=>{setDeclineEditor(false);setDeclineReason('');}}>إلغاء</button></div></div>}
        </div>}
      </section>
      {rating && <div className="mkw-rating-reviewer">{rating.reviewer_name} · {showDate(rating.updated_at,true)}</div>}
      <div className="mkw-item-detail-grid">
        <section className="mkw-item-idea"><div className="mkw-section-title"><h4>{W.idea}</h4></div>
          <div className={`mkw-execution-quick-row ${fromStrategy ? 'mkw-strategy-quick-row' : ''}`}>
            <Field label={W.required}>{fromStrategy ? <p className="mkw-idea-text">{item.media_kind === 'video' ? 'فيديو' : 'صورة'}</p> : <input value={ideaName} readOnly={!editable} disabled={busy} maxLength={250} onChange={event => { setIdeaName(event.target.value); onBriefChanged(); }} />}</Field>
            <div className="mkw-execution-formats"><strong>{W.sizes}</strong><Formats formats={item.formats}/></div>
            <div className="mkw-idea-brief-field">
              <Field label={W.idea}>{canEditBrief && editingIdea
                ? <textarea value={idea} disabled={busy} maxLength={20000} onChange={event => { setIdea(event.target.value); onBriefChanged(); }}/>
                : <StrategyIdeaBrief value={idea}/>}</Field>
              {canEditBrief && <button type="button" className="secondary mkw-idea-edit-toggle" disabled={busy}
                onClick={() => { if (editingIdea) { setIdea(item.idea); onBriefChanged(); } setEditingIdea(!editingIdea); }}>
                {editingIdea ? 'إلغاء تعديل الفكرة' : 'تعديل الفكرة'}
              </button>}
            </div>
            {fromStrategy ? <div className="mkw-explanation-brief-row">
              <Field label="الشرح — الجمهور والهدف والرسالة">{canEditBrief ? <textarea aria-label="الشرح" value={explanation} disabled={busy} maxLength={20000} onChange={event => { setExplanation(event.target.value); onBriefChanged(); }}/> : <p className="mkw-idea-text">{explanation || '—'}</p>}</Field>
              <CreativeBriefDownload item={item}/>
            </div> : <Field label="الشرح — شرح الفكرة أو المطلوب">{canEditBrief ? <textarea aria-label="الشرح" value={explanation} disabled={busy} maxLength={20000} onChange={event => { setExplanation(event.target.value); onBriefChanged(); }}/> : <p className="mkw-idea-text">{explanation || '—'}</p>}</Field>}
            <div className="mkw-prominent-due"><Field label={W.dueOn}><input type="date" value={dueOn} readOnly={!editable || !capabilities.editTask} disabled={busy} onChange={event => setDueOn(event.target.value)}/></Field></div>
          </div>
          {canEditBrief && <div className="mkw-idea-save-actions">
            <button type="button" className="primary" disabled={busy || (idea === item.idea && ideaName === item.idea_name && explanation === (item.explanation || '') && dueOn === (item.due_on || ''))}
              onClick={() => void run(persist).then(saved => { if (saved) { setEditingIdea(false); onBriefSaved(); } })}>حفظ الفكرة والشرح</button>
            <small className="mkw-muted">يتم حفظ النصين في التاسك مباشرة دون الحاجة لرفع ملف أو إرسال المطلوب للمراجعة.</small>
          </div>}
          <section className="mkw-upload-section"><h4>{W.ideaFile}</h4>{ideaFiles.map(file => <FileLink key={file.id} file={file} onRemove={editable && !busy ? () => void run(async () => { await persist(); await workPost('remove_upload', { itemId: item.id, fileId: file.id }); }) : undefined} />)}
            {editable && <input type="file" aria-label={W.ideaFile} accept=".doc,.docx,.xls,.xlsx" multiple disabled={busy} onChange={event => { void upload(event.target.files, 'idea'); event.target.value = ''; }} />}
            {!ideaFiles.length && !editable && <span className="mkw-muted">—</span>}
          </section>
        </section>
        <section className="mkw-item-finals"><div className="mkw-section-title"><h4>{W.finalFiles}</h4><div className="mkw-actions"><span className="mkw-muted"><Clock size={16} /> {finals.length} / {item.formats.length}</span>
          {capabilities.review && item.status !== 'rejected' && <button type="button" className="secondary" disabled={busy} onClick={() => { setShowFormatPicker(open => !open); setNewFormatIds([]); setError(''); }}><Plus size={17}/>{W.addFormats}</button>}</div></div>
          {showFormatPicker && capabilities.review && item.status !== 'rejected' && <div className="mkw-upload-format">
            <strong>{W.addFormats} — {item.media_kind === 'image' ? W.image : W.video}</strong>
            <FormatSelector formats={availableFormats} selected={newFormatIds} disabled={busy} onChange={setNewFormatIds}/>
            <div className="mkw-actions"><button type="button" className="primary" disabled={busy || newFormatIds.length === 0} onClick={() => void addFormats()}>{W.save} {W.sizes}</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => { setShowFormatPicker(false); setNewFormatIds([]); }}>{W.cancel}</button></div>
          </div>}
          <div className="mkw-final-grid">{item.formats.map(format => {
            const state = states.get(format.id);
            const locked = state === 'submitted' || state === 'approved';
            const formatFiles = finals.filter(file => file.format_id === format.id);
            return <div className={`mkw-upload-format ${state === 'approved' && item.status !== 'rejected' ? 'mkw-format-approved' : ''}`} key={format.id}>
              <div className="mkw-section-title"><strong dir="ltr">{workFormatDisplay(format)}</strong><div className="mkw-actions">{capabilities.manageFormats && <button type="button" className="icon-button danger" aria-label={`حذف مقاس ${format.name}`} title={item.formats.length <= 1 ? 'لا يمكن حذف آخر مقاس' : locked ? state === 'approved' ? 'تراجع عن اعتماد المقاس أولًا' : 'المقاس قيد المراجعة؛ أعده للتعديل أولًا' : 'حذف المقاس'} disabled={busy || item.formats.length <= 1 || locked || item.status === 'rejected'} onClick={() => void removeFormat(format)}><Trash size={17}/></button>}<span className="mkw-format-state">{item.status === 'rejected' ? 'مرفوض' : state === 'approved' ? 'معتمد' : state === 'submitted' ? 'قيد المراجعة' : state === 'revision' ? item.status === 'editing' ? 'قيد التعديل' : 'مطلوب تعديل' : formatFiles.length ? 'تم الرفع' : 'لم يُرفع'} {item.status === 'rejected' ? <X size={19} weight="bold"/> : state === 'approved' ? <CheckCircle size={19} weight="fill"/> : <UploadSimple size={19}/>}</span></div></div>
              {item.media_kind === 'image' && formatFiles.length > 1 && <span className="mkw-muted" data-testid="carousel-count">كاروسيل · {formatFiles.length} صور بالترتيب</span>}
              {formatFiles.map((file, position) => <FileLink key={`${format.id}:${file.id}`} label={carouselCount > 1 ? slotName(position) : undefined} file={file} onRemove={canUpload && !locked && !busy ? () => void run(async () => { await persist(); await workPost('remove_upload', { itemId: item.id, fileId: file.id }); }) : undefined} />)}
              {canUpload && !locked && carouselCount > 1 && !formatFiles.length && <div className="mkw-carousel-slots" data-testid="carousel-slots">
                <span className="mkw-muted">كاروسيل · {carouselCount} صور: اختر صورة كل ترتيب بالترتيب</span>
                {Array.from({ length: carouselCount }, (_, index) => {
                  const chosen = (slotFiles[format.id] || [])[index] || null;
                  return <label className="mkw-upload-action mkw-carousel-slot" key={index}><UploadSimple size={17}/>
                    <span>{slotName(index)}{chosen ? ` — ${chosen.name}` : ''}</span>
                    <input type="file" accept=".jpg,.jpeg,.png,.webp,.gif,.heic,.heif" disabled={busy}
                      onChange={event => { const picked = event.target.files?.[0] || null; event.target.value = '';
                        setSlotFiles(current => { const next = [...(current[format.id] || Array.from({ length: carouselCount }, () => null))]; next[index] = picked; return { ...current, [format.id]: next }; }); }} />
                  </label>;
                })}
                <button type="button" className="primary" disabled={busy || (slotFiles[format.id] || []).filter(Boolean).length !== carouselCount}
                  onClick={() => { const ordered = (slotFiles[format.id] || []).filter((file): file is File => Boolean(file)); setSlotFiles(current => ({ ...current, [format.id]: [] })); void upload(ordered, 'final', [format.id], true); }}>رفع الصور بالترتيب</button>
              </div>}
              {canUpload && !locked && carouselCount <= 1 && <label className="mkw-upload-action"><UploadSimple size={17}/><span>{item.media_kind === 'image' ? (formatFiles.length ? 'إضافة صور أخرى' : 'رفع صورة أو أكثر (أكثر من صورة = كاروسيل)') : `${W.upload} ${W.finalFiles}`}</span><input type="file" accept={item.media_kind === 'image' ? '.jpg,.jpeg,.png,.webp,.gif,.heic,.heif' : '.mp4,.mov,.m4v,.webm'} multiple={item.media_kind === 'image'} disabled={busy} onChange={event => { void upload(event.target.files, 'final', [format.id]); event.target.value = ''; }} /></label>}
              {capabilities.review && item.status !== 'rejected' && item.status !== 'revision' && reviewableFormatIds.has(format.id) && <div className="mkw-format-review-actions"><button type="button" className="primary" disabled={busy || !approvableFormatIds.has(format.id)} onClick={() => void review('approve', format.id)}>اعتماد المقاس</button>{canAddRevision && <button type="button" className="secondary" disabled={busy} onClick={() => beginRevision(format.id)}><Plus size={15}/> إضافة تعديل</button>}</div>}
              {capabilities.review && item.status !== 'rejected' && approvedFormatIds.has(format.id) && <div className="mkw-format-review-actions"><button type="button" className="secondary" disabled={busy} onClick={() => void undoApproval(format.id)}>تراجع عن الاعتماد</button></div>}
            </div>;
          })}</div>
          {canUpload && <p className="mkw-auto-review-hint">في الصور ارفع صورة واحدة. الكاروسيل: اختر صورة كل ترتيب (الأولى ثم الثانية…) ثم «رفع الصور بالترتيب»، وتُنشر بنفس الترتيب ثم اضغط «إرسال للمراجعة». الفيديو يُرسل تلقائيًا بعد رفعه. المقاسات المعتمدة تظل معتمدة.</p>}
          {item.pending_uploads?.map(file => <div className="mkw-file-link" key={file.id}><span>{file.name}</span><span className="mkw-muted">{W.loading}</span>{canUpload && <button type="button" className="icon-button" aria-label={W.cancel} disabled={busy} onClick={() => void run(() => workPost('remove_upload', { itemId: item.id, fileId: file.id }))}><X size={15} /></button>}</div>)}
          {progress && <div className="mkw-upload-format"><span>{progress.name} {progress.percent}%</span><progress max={100} value={progress.percent} /><button type="button" className="secondary" onClick={() => controller.current?.abort()}>{W.cancel}</button></div>}
          {!!finals.length && <details><summary><FileArrowDown size={17} />{item.status === 'rejected' ? 'معاينة الملفات المرفوضة' : W.viewProduct}</summary><FilesPreview files={finals} formats={item.formats} /></details>}
        </section>
      </div>
      {(editable || canSubmit) && <footer className="mkw-actions">{canSubmit && <><button type="button" className="primary" disabled={busy || !readyToSubmit || !!item.pending_uploads?.length} onClick={() => void run(async () => { const nextVersion = await persist(); await workPost('submit', { itemId: item.id, version: nextVersion }); })}><PaperPlaneTilt size={18} />{W.submit}</button>{item.status === 'submitted' && lateForSubmission && item.deadline_exception?.status !== 'approved' && item.deadline_exception?.status !== 'pending' && <button type="button" className="secondary" disabled={busy} onClick={() => void requestDeadlineException()}>{W.deadlineException}</button>}</>}</footer>}
      {capabilities.review && item.status !== 'rejected' && (item.status !== 'approved' || approvedFormatIds.size > 0) && <section className="mkw-review-controls"><div className="mkw-actions">{item.status !== 'approved' && item.status !== 'revision' && reviewableFormats.length > 0 && <><button type="button" className="primary" disabled={busy || approvableFormats.length === 0} onClick={() => void review('approve')}>{W.approve} الملفات المرفوعة</button></>}{approvedFormatIds.size > 0 && <button type="button" className="secondary" disabled={busy} onClick={() => void undoApproval()}>تراجع عن اعتماد - المنتج 100% الملفات المرفوعة</button>}{item.status !== 'approved' && <button type="button" className="secondary danger" disabled={busy} onClick={() => void review('reject')}>{W.reject}</button>}</div></section>}
    </div>

  </article>;
}
