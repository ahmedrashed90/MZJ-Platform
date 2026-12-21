import { Fragment, lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CaretDown, CheckCircle, PaperPlaneTilt, CalendarBlank, ImageSquare, PencilSimple } from '@phosphor-icons/react';
import { Modal } from '../../components/Modal';
import { YouTubeOptionsFields } from '../components/YouTubeOptionsFields';
import { marketingFetch, marketingQuery } from '../api';
import { W, Empty, Field, FormatSelector, MediaLabel, ProductViewButton, Search, Status, WorkAlert, WorkHeader } from './components';
import { fileUrl, showDate, useWorkQuery, workPost } from './api';
import { AgendaSyncButton } from './AgendaSyncButton';
import { ProductReference } from './ProductReference';
import { PublishMediaPreview } from './PublishMediaPreview';
import { PublishingPlatformIcon } from './PublishingWorkspace';
import { publishTypeFullLabel, publishTargetFullLabel } from '../../../shared/marketing-publish-kinds';
import { publishCopyOptional } from '../../../shared/marketing-publish-preparation';
import type { WorkCapabilities, WorkPlanLine, WorkProduct, WorkFormat } from '../../../shared/marketing-workflow';
import { workPlatformUsesBulkPublish, workPlatformPublishable, workManualOnlyPublish, matchingWorkflowPublishFiles, fallbackWorkPublishFiles } from '../../../shared/marketing-workflow';
import { normalizeYouTubePublishOptions, YOUTUBE_CATEGORY_FALLBACKS, type YouTubePublishOptions, type YouTubePublishSettings, type YouTubeOptionItem } from '../../../shared/youtube-publishing';
const ManualPublishPage = lazy(() => import('../pages/ManualPublishPage').then(module => ({ default: module.ManualPublishPage })));

/** Presentation only: backend and publisher continue using 24h HH:mm internally. */
export function formatPublishTime12Hour(value:string|null|undefined) {
  const matched=/^(\d{1,2}):(\d{2})$/.exec(String(value||''));
  if(!matched)return value||'—';
  const h=Number(matched[1]),minute=Number(matched[2]);
  if(h>23||minute>59)return value||'—';
  return `${String(h%12||12).padStart(2,'0')}:${matched[2]} ${h<12?'AM':'PM'}`;
}
function changeTime12Part(value:string,part:'hour'|'minute'|'period',next:string) {
  const match=/^(\d{1,2}):(\d{2})$/.exec(value);
  const h=match?Number(match[1]):12,m=match?Number(match[2]):0;
  const hour12=h%12||12;
  const period=h>=12?'PM':'AM';
  const nextHour=part==='hour'?Number(next):hour12;
  const nextMinute=part==='minute'?Number(next):m;
  const nextPeriod=part==='period'?next:period;
  return `${String(nextHour%12+(nextPeriod==='PM'?12:0)).padStart(2,'0')}:${String(nextMinute).padStart(2,'0')}`;
}
type PublishTarget = { id: string; post_type_id: string; schedule_id: string; status: string; publish_result: { error?: string; postId?: number; scheduledAt?: string; url?: string }; updated_at?: string; platform_code: string; platform_name: string; post_type_name: string; publish_options: { youtube?: YouTubePublishOptions; publishTime?: string; manualOnly?: boolean; autoPublish?: boolean } };
type PrepData = { draftFormatIds?: string[]; plannedFormat?: WorkFormat | null; line: WorkPlanLine & { caption: string; hashtags: string; version: number; missing_persisted_url?: boolean }; product: WorkProduct; targets: PublishTarget[]; youtubeDefaults: YouTubePublishSettings; capabilities: WorkCapabilities; autoPublish?: { enabled: boolean; canActivate: boolean; platforms: string[] }; bulkSchedule?: { mode: 'queued' | 'at_time' | 'direct'; time: string } | null; canSaveLinks: boolean; canCorrectPublishedDate: boolean; canRestoreOriginalUrl?: boolean };
type ProductDraft = { product_id: string; format_ids: string[]; caption: string; hashtags: string; updated_at: string };
type PublishingData = { products: WorkProduct[]; lines: WorkPlanLine[]; drafts: ProductDraft[]; capabilities: WorkCapabilities };

export function PublishPage() {
  const [params, setParams] = useSearchParams();
  const [manual, setManual] = useState(false), [search, setSearch] = useState('');
  const [expandedProduct, setExpandedProduct] = useState('');
  const query = useWorkQuery<PublishingData>('publishing');
  const selectedLine = params.get('line') || '';
  const term = search.trim().toLocaleLowerCase();
  const products = (query.data?.products || []).filter(product =>
    `${product.task_name} ${product.idea_name} ${product.task_no} ${product.statement}`.toLocaleLowerCase().includes(term));
  const groups = new Map<string, WorkProduct[]>();
  for (const product of products) groups.set(product.task_id, [...(groups.get(product.task_id) || []), product]);
  const plannedCount = (query.data?.lines || []).length;
  const draftCount = (query.data?.products || []).filter(product => { const draft = query.data?.drafts.find(row=>row.product_id===product.id); return String(draft?.caption || product.caption || '').trim() && String(draft?.hashtags || product.hashtags || '').trim(); }).length;

  return <div className="mkw mkw-publishing-page">
    <WorkHeader title={W.publishing} onRefresh={() => void query.reload()} loading={query.loading}>
      {query.data?.capabilities.prepare && <button type="button" className="secondary" onClick={() => setManual(value => !value)}>{manual ? W.prepare : W.manual}</button>}
    </WorkHeader>
    <WorkAlert>{query.error}</WorkAlert>
    {manual ? <Suspense fallback={<Empty>{W.loading}</Empty>}><ManualPublishPage /></Suspense> : <>
      <div className="mkw-publish-summary">
        <div><small>{W.productCount}</small><strong>{query.data?.products.length ?? '—'}</strong></div>
        <div><small>{W.prepare}</small><strong>{query.data ? draftCount : '—'}</strong></div>
        <div><small>{W.agenda} / {W.campaign}</small><strong>{query.data ? plannedCount : '—'}</strong></div>
      </div>
      <div className="mkw-toolbar mkw-publish-toolbar"><Search value={search} onChange={setSearch} /></div>
      {!query.data ? <section className="mkw-panel mkw-loading-panel"><strong>{query.loading ? W.loading : query.error || W.noData}</strong><button className="secondary" type="button" disabled={query.loading} onClick={() => void query.reload()}>{W.refresh}</button></section> : null}
      {query.data && !groups.size && <Empty>{W.noData}</Empty>}
      {[...groups.entries()].map(([taskId, items]) => <details key={taskId} className="mkw-publish-group mkw-publish-table-group">
        <summary className="mkw-publish-group-header"><div><span className="mkw-code">{items[0].task_no}</span><h2>{items[0].task_name}</h2></div><span className="mkw-publish-count">{W.productCount}: {items.length}</span><CaretDown size={18} className="mkw-publish-group-caret" /></summary>
        <div className="mkw-publish-table-scroll"><table className="mkw-publish-list-table"><thead><tr><th>#</th><th>{W.ideaName}</th><th>{W.type}</th><th>{W.sizes}</th><th>{W.assignee}</th><th>{W.agenda} / {W.campaign}</th><th>{W.status}</th><th>{W.view}</th></tr></thead><tbody>
          {items.map((product, index) => {
            const open = expandedProduct === product.id;
            const draft = query.data?.drafts.find(row => row.product_id === product.id);
            const plans = (query.data?.lines || []).filter(line => line.product_id === product.id);
            const hasCaption = Boolean(draft?.caption?.trim() || product.caption?.trim());
            const hasHashtags = Boolean(draft?.hashtags?.trim() || product.hashtags?.trim());
            return <Fragment key={product.id}><tr className={open ? 'mkw-publish-expanded-row' : ''}>
              <td className="mkw-publish-numeric">{index + 1}</td>
              <td className="mkw-publish-product-title"><strong>{product.idea_name || product.statement}</strong></td>
              <td><MediaLabel kind={product.media_kind} /></td>
              <td><span className="mkw-muted">{product.formats.length} {W.sizes}</span></td>
              <td className="mkw-publish-assignee">{product.assignee_name || '—'}</td>
              <td><span className="mkw-publish-count">{plans.length}</span></td>
              <td><span className={`mkw-publish-draft-state ${hasCaption && hasHashtags ? 'is-ready' : ''}`}>
                {hasCaption && hasHashtags ? <><CheckCircle size={16} weight="fill"/>تم حفظ الكابشن والهاشتاج</> : !hasCaption ? 'الكابشن لم يُحفظ' : 'الهاشتاج لم يُحفظ'}
              </span></td>
              <td><div className="mkw-publish-row-actions"><ProductViewButton id={product.id} /><button type="button" className="secondary" aria-expanded={open} onClick={() => setExpandedProduct(open ? '' : product.id)}>{open ? 'إغلاق' : W.open}<CaretDown size={15} className={open ? 'mkw-publish-up' : ''}/></button></div></td>
            </tr>{open && <tr className="mkw-publish-detail-row"><td colSpan={8}><div className="mkw-publish-product-body">
              <ProductDraftEditor product={product} draft={draft} canSave={!!query.data?.capabilities.prepare} onSaved={() => void query.reload()}/>
              <div className="mkw-publish-plans"><header><h4>{W.agenda} / {W.campaign}</h4><div className="mkw-actions">
                {query.data?.capabilities.createAgenda && <Link className="mkw-link-button" to={`/marketing/create?mode=agenda&product=${encodeURIComponent(product.id)}`}>{W.createAgenda}</Link>}
                {query.data?.capabilities.createCampaign && <Link className="mkw-link-button" to={`/marketing/create?mode=campaign&product=${encodeURIComponent(product.id)}`}>{W.createCampaign}</Link>}
              </div></header>
                {plans.length ? plans.map(line => <div key={line.id} className="mkw-publish-plan-row"><div><strong>{line.name}</strong><span className="mkw-muted">{line.kind === 'agenda' ? W.publishDate : W.fundingDate}: {showDate(line.scheduled_on)} · {publishTargetFullLabel(line.platform_name, line.post_type_name, line.media_kind)}</span></div><Status value={line.status}/><button type="button" className="secondary" onClick={() => setParams({ line: line.id })}>{W.prepare}</button></div>) : <p className="mkw-muted">اختر المنتج في {W.createAgenda} أو {W.createCampaign} لتحديد تاريخ النشر أو التمويل.</p>}
              </div>
            </div></td></tr>}</Fragment>;
          })}
        </tbody></table></div>
      </details>)}
    </>}
    {selectedLine && <PreparationModal id={selectedLine} onClose={() => setParams({})} onChanged={() => void query.reload()} />}
  </div>;
}

function ProductDraftEditor({ product, draft, canSave, onSaved }: {
  product: WorkProduct; draft?: ProductDraft; canSave: boolean; onSaved: () => void;
}) {
  const [selected, setSelected] = useState<string[]>(() => draft?.format_ids?.length ? draft.format_ids : product.formats.map(f => f.id));
  const [caption, setCaption] = useState(draft?.caption || product.caption || ''), [hashtags, setHashtags] = useState(draft?.hashtags || product.hashtags || '');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  useEffect(() => {
    setSelected(draft?.format_ids?.length ? draft.format_ids : product.formats.map(f => f.id));
    setCaption(draft?.caption || product.caption || ''); setHashtags(draft?.hashtags || product.hashtags || '');
  }, [draft?.updated_at, product.id]);
  const groups = new Map<string, typeof product.formats>();
  for (const format of product.formats) {
    const key = format.platform_id;
    groups.set(key, [...(groups.get(key) || []), format]);
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !canSave) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await workPost('save_product_draft', { productId: product.id, formatIds: selected, caption, hashtags });
      setMessage(W.saved); onSaved();
    } catch (e) { setError(e instanceof Error ? e.message : W.invalid); }
    finally { setBusy(false); }
  }
  return <form className="mkw-publish-draft" onSubmit={save}>
    <div className="mkw-publish-copy-title"><div><h4>{W.required}: {product.idea_name || product.statement}</h4><small>{product.task_no} · {product.task_name} · {product.assignee_name}</small></div>
      <span className={`mkw-publish-draft-state ${(draft?.caption || product.caption)?.trim() && (draft?.hashtags || product.hashtags)?.trim() ? 'is-ready' : ''}`}>
        {(draft?.caption || product.caption)?.trim() && (draft?.hashtags || product.hashtags)?.trim() ? <><CheckCircle size={17} weight="fill"/>تم حفظ النصوص</> : 'أكمل النصوص واحفظها'}
      </span>
    </div>
    <p className="mkw-muted">كل مطلوب له كابشن وهاشتاج مستقلان. اكتب النصين واضغط حفظ؛ بعدها تظهر علامة صح للمطلوب في الجدول.</p>
    <div className="mkw-publish-copy"><div className="mkw-publish-copy-field"><div className="mkw-publish-field-state"><strong>{W.caption}</strong>{(draft?.caption || product.caption)?.trim() && caption === (draft?.caption || product.caption) ? <span className="is-saved"><CheckCircle size={17} weight="fill"/> محفوظ</span> : <span>{caption.trim() ? 'غير محفوظ' : 'لم يُكتب'}</span>}</div><Field label={W.caption}><textarea rows={4} value={caption} maxLength={10000} disabled={busy} readOnly={!canSave} placeholder={W.caption} onChange={event => setCaption(event.target.value)} /></Field></div>
      <div className="mkw-publish-copy-field"><div className="mkw-publish-field-state"><strong>{W.hashtags}</strong>{(draft?.hashtags || product.hashtags)?.trim() && hashtags === (draft?.hashtags || product.hashtags) ? <span className="is-saved"><CheckCircle size={17} weight="fill"/> محفوظ</span> : <span>{hashtags.trim() ? 'غير محفوظ' : 'لم يُكتب'}</span>}</div><Field label={W.hashtags}><textarea rows={4} value={hashtags} maxLength={3000} disabled={busy} readOnly={!canSave} placeholder="#" onChange={event => setHashtags(event.target.value)} /></Field></div></div>
    <details className="mkw-publish-format-details"><summary><strong>المنصات والمقاسات الخاصة بالمطلوب</strong><span>{selected.length} / {product.formats.length} ▾</span></summary>
    <header className="mkw-publish-draft-head"><h4>{W.platforms}</h4><div className="mkw-actions"><span className="mkw-muted">{selected.length} / {product.formats.length}</span>
      <label className="mkw-checkbox"><input type="checkbox" disabled={!canSave || busy || !product.formats.length} checked={!!product.formats.length && product.formats.every(f => selected.includes(f.id))} onChange={event => setSelected(event.target.checked ? product.formats.map(f => f.id) : [])}/>{W.selectAll}</label>
    </div></header>
    <div className="mkw-publish-platforms">{[...groups.entries()].map(([id, formats]) => <section className="mkw-publish-platform" key={id}>
      <header><strong>{formats[0].platform_name || "مقاسات الملفات"}</strong><span className="mkw-muted">{formats.filter(f => selected.includes(f.id)).length} / {formats.length}</span></header>
      <div className="mkw-publish-format-grid">{formats.map(format => <label key={format.id} className={`mkw-publish-format ${selected.includes(format.id) ? 'selected' : ''}`}>
        <input type="checkbox" disabled={!canSave || busy} checked={selected.includes(format.id)} onChange={event => setSelected(current => event.target.checked ? [...current, format.id] : current.filter(id => id !== format.id))}/>
        <span>{publishTypeFullLabel(format.name, product.media_kind)}{format.width && format.height ? <small dir="ltr">{format.width} × {format.height}</small> : null}</span>
      </label>)}</div>
    </section>)}</div>
    </details>
    <div className="mkw-publish-files"><strong>{W.finalFiles}</strong><div>{product.files.filter(file => file.category === 'final' && file.status === 'ready').map(file => <a key={file.id} className="mkw-publish-file" href={fileUrl(file.id, true)} target="_blank" rel="noreferrer">{file.name}</a>)}</div></div>
    <div className="mkw-publish-draft-footer"><div><WorkAlert>{error}</WorkAlert><WorkAlert success>{message}</WorkAlert></div>{canSave && <button type="submit" className="primary" disabled={busy || !selected.length}>{busy ? W.loading : W.save}</button>}</div>
  </form>;
}

export function PreparationModal({ id, onClose, onChanged, level = 0 }: { id: string; onClose: () => void; onChanged: () => void | Promise<void>; level?: number }) {
  const query = useWorkQuery<PrepData>('prep', { id });
  const [correctionNotice, setCorrectionNotice] = useState('');
  async function refresh() { await query.reload(); await onChanged(); }
  return <Modal open level={level} title={W.prepare} onClose={onClose} className="mkw-fullscreen mkw-preparation-fullscreen mzp-workspace"><div className="mkw mkw-preparation-full-content"><WorkAlert>{query.error}</WorkAlert><WorkAlert success>{correctionNotice}</WorkAlert>{query.data?.line.kind === 'agenda' && <AgendaSyncButton planId={query.data.line.plan_id} canSync={Boolean(query.data.capabilities.prepare)}/>}{!query.data ? <Empty>{query.loading ? W.loading : W.noData}</Empty> : <PreparationEditor key={`${query.data.line.version}:${query.data.targets.map(t => t.status).join(',')}`} data={query.data} refresh={refresh} onDateCorrected={() => setCorrectionNotice('تم حفظ تاريخ النشر المصحح وتسجيل السبب في سجل التدقيق.')} />}</div></Modal>;
}
function PreparationEditor({ data, refresh, onDateCorrected }: { data: PrepData; refresh: () => Promise<void>; onDateCorrected: () => void }) {
  const plannedIds = data.line.post_type_id ? [data.line.post_type_id] : [];
  const initialSelected = plannedIds.length ? plannedIds : data.targets.filter(target => target.status !== 'cancelled').map(target => target.post_type_id);
  const availableFormats = data.plannedFormat && !data.product.formats.some(format => format.id === data.plannedFormat?.id)
    ? [...data.product.formats, data.plannedFormat] : data.product.formats;
  const [formatIds, setFormatIds] = useState(initialSelected.length ? initialSelected : (data.draftFormatIds?.length ? data.draftFormatIds : data.product.formats.map(format => format.id)));
  const [caption, setCaption] = useState(data.line.caption || ''), [hashtags, setHashtags] = useState(data.line.hashtags || '');
  // Snapchat «فيديو · Spotlight» is published without a caption or hashtags.
  const copyOptional = publishCopyOptional(data.line.platform_code || data.line.platform_name || data.plannedFormat?.platform_code, data.line.post_type_name || data.plannedFormat?.name);
  const [postUrl, setPostUrl] = useState(data.line.effective_post_url || data.line.manual_post_url || '');
  // The link can arrive after this editor opened (automatic publishing records it on the schedule): follow the server value until the person types their own.
  const savedPostUrl = data.line.effective_post_url || data.line.manual_post_url || '';
  const postUrlEdited = useRef(false);
  useEffect(() => { if (!postUrlEdited.current) setPostUrl(savedPostUrl); }, [savedPostUrl]);
  const [correctingDate, setCorrectingDate] = useState(false);
  const [correctedPublishedOn, setCorrectedPublishedOn] = useState(String(data.line.manual_published_on || '').slice(0, 10));
  const [correctionReason, setCorrectionReason] = useState('');
  const orphanedOriginalUrl = Boolean(data.line.manual_published_on && data.line.missing_persisted_url);
  const linkFinalized = Boolean(String(data.line.effective_post_url || '').trim() || data.line.manual_published_on);
  const [rescheduleDate, setRescheduleDate] = useState(String(data.line.scheduled_on).slice(0, 10));
  const [rescheduleTime, setRescheduleTime] = useState(data.targets.find(target => workPlatformUsesBulkPublish(target.platform_code))?.publish_options?.publishTime || '20:00');
  const originalYouTube = normalizeYouTubePublishOptions(data.targets.find(target => target.platform_code === 'youtube')?.publish_options?.youtube || {}, data.youtubeDefaults, { title: data.line.caption, description: [data.line.caption, data.line.hashtags].filter(Boolean).join('\n\n') });
  const [youtube, setYouTube] = useState(originalYouTube);
  const [categories, setCategories] = useState<YouTubeOptionItem[]>(YOUTUBE_CATEGORY_FALLBACKS), [playlists, setPlaylists] = useState<YouTubeOptionItem[]>([]);
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const isYouTube = availableFormats.some(format => format.platform_code === 'youtube' && formatIds.includes(format.id));
  const isTikTok = availableFormats.some(format => workPlatformUsesBulkPublish(format.platform_code) && formatIds.includes(format.id));
  const tiktokTargets = data.targets.filter(target => workPlatformUsesBulkPublish(target.platform_code) && target.status !== 'cancelled');
  const hasTikTokWaiting = tiktokTargets.some(target => target.status === 'waiting');
  const locked = data.targets.some(target => ['published', 'scheduled', 'processing', 'verification_required'].includes(target.status));
  useEffect(() => {
    if (!isYouTube) return;
    let active = true;
    void marketingFetch<{ categories: YouTubeOptionItem[]; playlists: YouTubeOptionItem[] }>(`/api/marketing${marketingQuery({ resource: 'youtube_publish_options' })}`).then(result => { if (active) { setCategories(result.categories?.length ? result.categories : YOUTUBE_CATEGORY_FALLBACKS); setPlaylists(result.playlists || []); } }).catch(() => undefined);
    return () => { active = false; };
  }, [isYouTube]);
  async function save(event: FormEvent) {
    event.preventDefault(); if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try { await workPost('save_prep', { lineId: data.line.id, version: data.line.version, formatIds, caption, hashtags, youtubeOptions: youtube }); await refresh(); setMessage(W.saved); }
    catch (e) { setError(e instanceof Error ? e.message : W.invalid); }
    finally { setBusy(false); }
  }
  const autoTarget = data.targets.find(target => target.status !== 'cancelled' && (data.autoPublish?.platforms || ['facebook', 'instagram', 'youtube']).includes(target.platform_code));
  async function toggleAuto(on: boolean) {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try { const result = await workPost<{ message?: string }>(on ? 'activate_line' : 'deactivate_line', { lineId: data.line.id }); await refresh(); setMessage(result?.message || W.saved); }
    catch (failure) { setError(failure instanceof Error ? failure.message : W.invalid); }
    finally { setBusy(false); }
  }
  async function publishNow() {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      // Re-save first so the files linked to this post follow the current platform sizes (a size change after the first save would otherwise leave stale files).
      if (data.capabilities.prepare && !locked && formatIds.length && (copyOptional || (caption.trim() && hashtags.trim()))) await workPost('save_prep', { lineId: data.line.id, version: data.line.version, formatIds, caption, hashtags, youtubeOptions: youtube });
      const result = await workPost<{ message?: string }>('publish_line_now', { lineId: data.line.id }); await refresh(); setMessage(result?.message || W.published); }
    catch (failure) { await refresh().catch(() => undefined); setError(failure instanceof Error ? failure.message : W.invalid); }
    finally { setBusy(false); }
  }
  /** «نشر الآن» before the prep was ever saved: save the prep (creates the platform targets), then publish now.
   * Same server gates as the saved flow (approved plan, saved copy, compatible approved files, publish setting, permission). */
  const hasLiveTarget = data.targets.some(target => target.status !== 'cancelled');
  // Google Business video cannot be published by any scheduler: they are published by hand from the downloaded file.
  const manualReason = (code: string | null | undefined, formatName: string | null | undefined) => workManualOnlyPublish(code, formatName, data.product.media_kind);
  const selectedPublishable = availableFormats.some(format => formatIds.includes(format.id) && workPlatformPublishable(format.platform_code) && !manualReason(format.platform_code, format.name));
  const manualFormats = availableFormats.filter(format => formatIds.includes(format.id) && manualReason(format.platform_code, format.name));
  const manualFiles = (format: WorkFormat) => {
    const approved = data.product.files.filter(file => file.category === 'final' && file.status === 'ready');
    const exact = matchingWorkflowPublishFiles(approved, data.product.formats, format, data.product.media_kind);
    return exact.length ? exact : fallbackWorkPublishFiles(approved, data.product.formats, format, data.product.media_kind);
  };
  async function savePrepAndPublishNow() {
    if (busy) return;
    if (!copyOptional && (!caption.trim() || !hashtags.trim())) { setError('احفظ الكابشن والهاشتاج أولًا'); return; }
    setBusy(true); setError(''); setMessage('');
    try {
      await workPost('save_prep', { lineId: data.line.id, version: data.line.version, formatIds, caption, hashtags, youtubeOptions: youtube });
      const result = await workPost<{ message?: string }>('publish_line_now', { lineId: data.line.id });
      await refresh(); setMessage(result?.message || W.published);
    } catch (failure) { await refresh().catch(() => undefined); setError(failure instanceof Error ? failure.message : W.invalid); }
    finally { setBusy(false); }
  }
  async function saveLink() {
    if (busy || !data.canSaveLinks || linkFinalized) return;
    if (!postUrl.trim()) { setError('أدخل رابط المنشور قبل الحفظ.'); return; }
    // Manual proof of publication is the immutable URL. Copy is optional.
    setBusy(true); setError(''); setMessage('');
    try {
      await workPost('save_plan_post_url', { lineId: data.line.id, url: postUrl.trim() });
      await refresh(); setMessage('تم حفظ رابط المنشور بشكل نهائي وتثبيت تاريخ نشره الفعلي');
    } catch (failure) { setError(failure instanceof Error ? failure.message : W.invalid); }
    finally { setBusy(false); }
  }
  async function restoreOriginalUrl() {
    if (busy || !data.canRestoreOriginalUrl || !orphanedOriginalUrl) return;
    if (!postUrl.trim()) { setError('أدخل الرابط الأصلي للمنشور، وليس رابطًا جديدًا.'); return; }
    if (!window.confirm('استعادة رابط المنشور الأصلي مع الاحتفاظ بتاريخ النشر الفعلي المحفوظ سابقًا؟')) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await workPost('restore_plan_post_url', {lineId:data.line.id,url:postUrl.trim()});
      await refresh(); setMessage('تم استعادة الرابط الأصلي بدون تغيير تاريخ النشر.');
    } catch (failure) { setError(failure instanceof Error ? failure.message : W.invalid); }
    finally { setBusy(false); }
  }
  async function correctPublishedDate() {
    if (busy || !data.canCorrectPublishedDate || !correctingDate) return;
    if (!correctedPublishedOn || correctionReason.trim().length < 5) {
      setError('حدد التاريخ الصحيح واكتب سبب التصحيح (5 أحرف على الأقل).'); return;
    }
    if (correctedPublishedOn === String(data.line.manual_published_on || '').slice(0, 10)) {
      setError('التاريخ الجديد مطابق للتاريخ المسجل.'); return;
    }
    if (!window.confirm(`تأكيد تصحيح تاريخ النشر الفعلي إلى ${showDate(correctedPublishedOn)}؟\nسيُسجل التاريخ السابق وسبب التصحيح في سجل التدقيق، ولن يتغير رابط المنشور.`)) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await workPost('correct_plan_published_on', { lineId:data.line.id, publishedOn:correctedPublishedOn, reason:correctionReason.trim() });
      setCorrectingDate(false);
      await refresh();
      onDateCorrected();
    } catch (failure) { setError(failure instanceof Error ? failure.message : W.invalid); }
    finally { setBusy(false); }
  }
  async function activateTikTok() {
    if (busy || !isTikTok || !data.capabilities.publish) return;
    if (caption !== data.line.caption || hashtags !== data.line.hashtags) {
      setError('احفظ الكابشن والهاشتاج أولًا قبل الضغط على نشر.'); return;
    }
    if (!window.confirm(`جدولة المنشور على التاريخ ${showDate(data.line.scheduled_on)} الساعة ${formatPublishTime12Hour(scheduleTime)} بتوقيت السعودية؟\nلن يتم نشره الآن. سيتم تفعيل جدول النشر بالكامل حسب تواريخه.`)) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await workPost<{ message?: string; errors?: string[] }>('activate_plan', { planId: data.line.plan_id });
      setMessage(result.message || 'تم إرسال الجدولة');
      if (result.errors?.length) setError(result.errors.join('؛ '));
      await refresh();
    } catch (failure) { setError(failure instanceof Error ? failure.message : W.invalid); }
    finally { setBusy(false); }
  }
  async function checkTikTok(target: PublishTarget) {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await workPost<{ message?: string; status: string }>('bulk_status', { scheduleId: target.schedule_id });
      setMessage(result.message || (result.status === 'published' ? 'تم النشر' : 'لم يحن موعد النشر بعد'));
      await refresh();
    } catch (failure) { setError(failure instanceof Error ? failure.message : W.invalid); }
    finally { setBusy(false); }
  }
  async function updateTikTokSchedule(target: PublishTarget) {
    if (busy || !data.capabilities.publish || !data.capabilities.prepare) return;
    if (!window.confirm(`تغيير موعد المنشور المجدول نفسه إلى ${rescheduleDate} الساعة ${formatPublishTime12Hour(rescheduleTime)} بتوقيت السعودية؟\nلن يتم إنشاء منشور جديد.`)) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await workPost<{ message?: string }>('bulk_reschedule', {
        scheduleId: target.schedule_id, date: rescheduleDate, time: rescheduleTime,
      });
      setMessage(result.message || 'تم تعديل موعد الجدولة');
      await refresh();
    } catch (failure) { setError(failure instanceof Error ? failure.message : W.invalid); }
    finally { setBusy(false); }
  }
  async function republishAfterDelete(target: PublishTarget) {
    if (busy || !window.confirm('هل حذفت هذا المنشور فعلًا من المنصة؟\nسيُعاد المنشور إلى حالة الانتظار ويلزم الضغط على «نشر الآن» مرة أخرى. لا تكمل إن كان المنشور ما زال ظاهرًا على المنصة.')) return;
    setBusy(true); setError('');
    try { await workPost('reset_published_repost', { scheduleId: target.schedule_id, confirmedDeletedFromPlatform: true }); await refresh(); setMessage('أُعيد المنشور لحالة الانتظار. احفظ التجهيز ثم اضغط «نشر الآن».'); }
    catch (e) { setError(e instanceof Error ? e.message : W.invalid); }
    finally { setBusy(false); }
  }
  async function resetAfterCheck(target: PublishTarget) {
    if (busy || !window.confirm(W.confirmNotPublished)) return;
    setBusy(true); setError('');
    try { await workPost('reset_publication', { scheduleId: target.schedule_id, confirmedNotPublished: true }); await refresh(); }
    catch (e) { setError(e instanceof Error ? e.message : W.invalid); }
    finally { setBusy(false); }
  }
  const typeLabel = publishTypeFullLabel(data.line.post_type_name, data.product.media_kind);
  const liveTargets = data.targets.filter(target => target.status !== 'cancelled');
  const firstTarget = liveTargets[0];
  const scheduleTime = (autoTarget?.publish_options?.publishTime || firstTarget?.publish_options?.publishTime || data.bulkSchedule?.time || '—');
  const settingsDrifted = Boolean(data.bulkSchedule && firstTarget?.publish_options?.publishTime && firstTarget.publish_options.publishTime !== data.bulkSchedule.time && firstTarget.status === 'waiting');
  const modeText = data.bulkSchedule && data.bulkSchedule.mode !== 'direct'
    ? (data.bulkSchedule.mode === 'at_time' ? 'عند الموعد: تحتفظ به المنصة وترسله عند حلول الساعة ثم ينشر خلال دقائق' : 'إرسال مسبق: يُرسل لـBulkPublish فور التفعيل وينشره في موعده')
    : 'تحتفظ به المنصة وتنشره عند حلول الموعد';
  const captionSaved = Boolean(data.line.caption?.trim() && caption === data.line.caption), hashtagsSaved = Boolean(data.line.hashtags?.trim() && hashtags === data.line.hashtags);
  const copyReady = copyOptional || Boolean(data.line.caption?.trim() && data.line.hashtags?.trim());
  const dateLabel = data.line.kind === 'agenda' ? W.publishDate : W.fundingDate;
  return <form className="mkw mkp" onSubmit={save}><WorkAlert>{error}</WorkAlert><WorkAlert success>{message}</WorkAlert>
    <header className="mkp-head">
      <div className="mkp-head-main">
        <small>{data.line.kind === 'agenda' ? W.agenda : W.campaign} · {data.line.name}</small>
        <h2>{data.product.idea_name}</h2>
        <div className="mkp-chips">
          <span className="mkp-chip is-strong"><PublishingPlatformIcon code={data.line.platform_code} name={data.line.platform_name}/>{data.line.platform_name || '—'}</span>
          <span className="mkp-chip">{typeLabel}</span>
          <span className="mkp-chip">{dateLabel}: {showDate(data.line.scheduled_on)}</span>
          <span className="mkp-chip mkp-code">{data.product.task_no}</span>
          {data.line.kind === 'campaign' && <span className="mkp-chip">الميزانية: {Number(data.line.budget_amount || 0).toLocaleString('ar-SA-u-nu-latn', { minimumFractionDigits: 2 })} ر.س</span>}
          {(data.line.published_ready || linkFinalized) ? <span className="mkp-chip is-ok"><CheckCircle size={14} weight="fill"/> تم النشر</span> : autoTarget?.publish_options?.autoPublish ? <span className="mkp-chip is-ok">مفعّل · {formatPublishTime12Hour(scheduleTime)}</span> : <span className="mkp-chip">{copyReady ? 'جاهز للتفعيل' : 'بانتظار النص'}</span>}
        </div>
      </div>
      <div className="mkp-head-actions"><ProductViewButton id={data.product.id} /><MediaLabel kind={data.product.media_kind} /><ProductReference title={data.product.idea_name} details={data.product}/></div>
    </header>
    <details className="mkp-idea"><summary>الفكرة — فكرة المطلوب</summary><p>{data.product.idea || '—'}</p></details>
    <div className="mkp-grid">
      <div className="mkp-editor-fields">
      <section className="mkp-card mkp-copy" aria-label="الكابشن والهاشتاج">
        <div className="mkp-card-title"><h3><PencilSimple size={21}/>النص المنشور</h3><span className={`mkp-state ${copyReady && (copyOptional || (captionSaved && hashtagsSaved)) ? 'is-ok' : ''}`}>{copyReady && (copyOptional || (captionSaved && hashtagsSaved)) ? <><CheckCircle size={16} weight="fill"/> محفوظ</> : 'بانتظار الحفظ'}</span></div>
        {copyOptional ? <p className="mkp-copy-optional">فيديو Spotlight على سناب شات يُنشر بدون كابشن وهاشتاج.</p> : <>
        <div className="mkw-publish-copy-field"><div className="mkw-publish-field-state"><strong>{W.caption}</strong><span className={captionSaved ? 'is-saved' : ''}>{captionSaved ? <><CheckCircle size={16} weight="fill"/> محفوظ</> : caption.trim() ? 'غير محفوظ' : 'لم يُكتب'}</span></div><Field label={W.caption}><textarea value={caption} rows={6} maxLength={10000} readOnly={!data.capabilities.prepare || locked} disabled={busy} onChange={event => setCaption(event.target.value)} /></Field><small className="mkp-count">{caption.length.toLocaleString('en-US')} / 10,000</small></div>
        <div className="mkw-publish-copy-field"><div className="mkw-publish-field-state"><strong>{W.hashtags}</strong><span className={hashtagsSaved ? 'is-saved' : ''}>{hashtagsSaved ? <><CheckCircle size={16} weight="fill"/> محفوظ</> : hashtags.trim() ? 'غير محفوظ' : 'لم يُكتب'}</span></div><Field label={W.hashtags}><textarea value={hashtags} rows={3} maxLength={3000} readOnly={!data.capabilities.prepare || locked} disabled={busy} onChange={event => setHashtags(event.target.value)} /></Field><small className="mkp-count">{hashtags.length.toLocaleString('en-US')} / 3,000</small></div>
        </>}
        {data.capabilities.prepare && !locked && <footer className="mkp-card-footer"><button type="submit" className="primary" disabled={busy}>{busy ? W.loading : W.save}</button></footer>}
      </section>
      <section className="mkp-card mkp-publish" aria-label="النشر">
        <div className="mkp-card-title"><h3><CalendarBlank size={21}/>النشر</h3></div>
        <dl className="mkp-facts">
          <div><dt>{dateLabel}</dt><dd>{showDate(data.line.scheduled_on)}</dd></div>
          <div><dt>الساعة (السعودية)</dt><dd dir="ltr">{formatPublishTime12Hour(scheduleTime)}</dd></div>
          <div><dt>طريقة النشر</dt><dd>{modeText}</dd></div>
        </dl>
        {data.bulkSchedule && <small className="mkp-note">الساعة{data.bulkSchedule.mode === 'direct' ? '' : ' وطريقة الجدولة'} تُقرأ من «جدولة النشر» في إعدادات التسويق.{settingsDrifted ? ` الإعدادات الحالية ${formatPublishTime12Hour(data.bulkSchedule.time)}؛ احفظ التجهيز لتطبيقها على هذا المنشور.` : ''}</small>}
        {autoTarget && !linkFinalized && <div className="mkw-auto-publish" data-testid="line-auto-publish">
          <strong>النشر التلقائي من المنصة</strong>
          {autoTarget.status === 'published' ? <small>تم نشر هذا المنشور.</small>
            : manualReason(autoTarget.platform_code, autoTarget.post_type_name) ? <small>{manualReason(autoTarget.platform_code, autoTarget.post_type_name)}</small>
            : !data.autoPublish?.enabled ? <small>زر النشر متوقف من إعدادات التسويق.</small>
            : autoTarget.publish_options?.manualOnly ? <small>لا توجد ملفات معتمدة بمقاس متوافق مع هذه المنصة ونوع النشر؛ انشره يدويًا واحفظ رابطه.</small>
            : autoTarget.publish_options?.autoPublish ? <>
                <small>مفعّل: يُنشر يوم {String(data.line.scheduled_on).slice(0, 10)} الساعة {formatPublishTime12Hour(autoTarget.publish_options?.publishTime)} بتوقيت السعودية.</small>
                <div className="mkp-actions">
                  {autoTarget.status === 'waiting' && <button type="button" className="secondary" disabled={busy || !data.autoPublish?.canActivate} onClick={() => void toggleAuto(false)}>إيقاف النشر التلقائي</button>}
                  {autoTarget.status === 'waiting' && <button type="button" className="primary" disabled={busy || !data.autoPublish?.canActivate} onClick={() => void publishNow()}>نشر الآن</button>}
                </div>
              </>
            : <>
                <small>سيُنشر يوم {String(data.line.scheduled_on).slice(0, 10)} الساعة {formatPublishTime12Hour(autoTarget.publish_options?.publishTime)} بتوقيت السعودية بعد التفعيل.</small>
                <div className="mkp-actions">
                  <button type="button" className="primary" disabled={busy || !data.autoPublish?.canActivate || (!copyOptional && (!data.line.caption || !data.line.hashtags))} onClick={() => void toggleAuto(true)}>تفعيل النشر</button>
                  <button type="button" className="secondary" disabled={busy || !data.autoPublish?.canActivate || (!copyOptional && (!data.line.caption || !data.line.hashtags))} onClick={() => void publishNow()}>نشر الآن</button>
                </div>
              </>}
        </div>}
        {!hasLiveTarget && selectedPublishable && !linkFinalized && data.autoPublish?.enabled && <div className="mkw-auto-publish" data-testid="line-publish-now-unsaved">
          <strong>النشر التلقائي من المنصة</strong>
          <small>يحفظ التجهيز الحالي ثم ينشر فورًا، دون انتظار موعد النشر المعتمد.</small>
          <div className="mkp-actions"><button type="button" className="primary" disabled={busy || !data.autoPublish?.canActivate || (!copyOptional && (!caption.trim() || !hashtags.trim()))} onClick={() => void savePrepAndPublishNow()}>نشر الآن</button></div>
        </div>}
        {!linkFinalized && manualFormats.map(format => { const files = manualFiles(format); return <div className="mkw-auto-publish" data-testid="manual-publish-files" key={`manual-${format.id}`}>
          <strong>{format.platform_name} - {publishTypeFullLabel(format.name, data.product.media_kind)}: يُنشر يدويًا</strong>
          <small>{manualReason(format.platform_code, format.name)}</small>
          {files.length ? <div className="mkp-files">{files.map(file => <a key={file.id} className="mkw-publish-file" href={fileUrl(file.id, true)} target="_blank" rel="noreferrer">تحميل الملف: {file.name}</a>)}</div> : <small>لا يوجد ملف معتمد مناسب لهذا النوع بعد.</small>}
        </div>; })}
        {!autoTarget && data.targets.some(target => target.status !== 'cancelled') && !linkFinalized && <small className="mkp-note">هذه المنصة تُنشر خارج المنصة (Zernio أو يدويًا)؛ انشر ثم احفظ الرابط.</small>}
        {isTikTok && data.capabilities.publish && hasTikTokWaiting && <div className="mkw-tiktok-publish-actions"><button type="button" className="secondary" disabled={busy || !data.capabilities.prepare} onClick={() => void activateTikTok()}><PaperPlaneTilt size={17}/> تفعيل جدول النشر كاملًا</button><small>يلزم تجهيز جميع بنود جدول النشر قبل التفعيل.</small></div>}
        {data.line.platform_code && !['facebook', 'instagram', 'youtube'].includes(data.line.platform_code) && !workPlatformUsesBulkPublish(data.line.platform_code) && <WorkAlert>يمكن حفظ التجهيز لهذه المنصة، لكن النشر التلقائي غير متاح لها عبر الربط الحالي. لا يُعتبر تجهيز المحتوى نشرًا فعليًا.</WorkAlert>}
        <div className="mkw-upload-section mkp-targets">{data.targets.filter(target => target.status !== 'cancelled').map(target => <article className="mkw-upload-format" key={target.id}><div className="mkw-section-title"><strong>{publishTargetFullLabel(target.platform_name, target.post_type_name, data.product.media_kind).replace(' · ', ' - ')}</strong><Status value={target.status} /></div>{target.publish_result?.error && <WorkAlert>{target.publish_result.error}</WorkAlert>}{workPlatformUsesBulkPublish(target.platform_code) && target.status === 'scheduled' && <div className="mkw-tiktok-scheduled-state"><p>المنشور مجدول عبر BulkPublish{target.publish_result.scheduledAt ? ` · ${new Date(target.publish_result.scheduledAt).toLocaleString('ar-SA-u-ca-gregory-nu-latn', { timeZone: 'Asia/Riyadh', hour12: true })}` : ''}. لم يتم تأكيد نشره بعد.</p><button type="button" className="secondary" disabled={busy} onClick={() => void checkTikTok(target)}>التحقق من حالة النشر</button>{data.capabilities.publish && data.capabilities.prepare && <div className="mkw-tiktok-reschedule"><Field label="تاريخ النشر الجديد"><input type="date" value={rescheduleDate} disabled={busy || data.targets.filter(item => item.status !== 'cancelled').length > 1} onChange={event => setRescheduleDate(event.target.value)} /></Field><Field label="وقت النشر الجديد (السعودية)"><span className="mkp-twelve-hour">
<select aria-label="الساعة" disabled={busy} value={String(Number(rescheduleTime.split(":")[0])%12||12)} onChange={event=>setRescheduleTime(value=>changeTime12Part(value,"hour",event.target.value))}>{Array.from({length:12},(_,i)=><option key={i+1} value={i+1}>{String(i+1).padStart(2,"0")}</option>)}</select>
<select aria-label="الدقائق" disabled={busy} value={String(Number(rescheduleTime.split(":")[1]||0))} onChange={event=>setRescheduleTime(value=>changeTime12Part(value,"minute",event.target.value))}>{Array.from({length:60},(_,i)=><option key={i} value={i}>{String(i).padStart(2,"0")}</option>)}</select>
<select aria-label="صباحًا أو مساءً" disabled={busy} value={Number(rescheduleTime.split(":")[0])>=12?"PM":"AM"} onChange={event=>setRescheduleTime(value=>changeTime12Part(value,"period",event.target.value))}><option value="AM">AM</option><option value="PM">PM</option></select></span></Field><button type="button" className="secondary" disabled={busy || (rescheduleDate === String(data.line.scheduled_on).slice(0,10) && rescheduleTime === (target.publish_options?.publishTime || '20:00'))} onClick={() => void updateTikTokSchedule(target)}>تحديث الموعد دون تكرار</button></div>}</div>}{workPlatformUsesBulkPublish(target.platform_code) && target.status === 'published' && !!target.publish_result?.url && <a href={target.publish_result.url} target="_blank" rel="noreferrer">فتح المنشور</a>}{workPlatformUsesBulkPublish(target.platform_code) && target.status === 'published' && data.capabilities.publish && data.capabilities.prepare && <button type="button" className="secondary" disabled={busy} onClick={() => void republishAfterDelete(target)}>حذفته من المنصة — إعادة النشر</button>}{data.capabilities.publish && data.capabilities.prepare && (target.status === 'verification_required' || (target.status === 'processing' && !!target.updated_at && Date.now() - new Date(target.updated_at).getTime() > 900000)) && <button type="button" className="secondary" disabled={busy} onClick={() => void resetAfterCheck(target)}>{W.resetAfterCheck}</button>}</article>)}</div>
      </section>
      </div>
      <aside className="mkp-media-side"><div className="mzp-media-heading"><ImageSquare size={20}/><strong>معاينة المنتج</strong></div><PublishMediaPreview product={data.product} formatId={data.plannedFormat?.id || data.line.post_type_id} postTypeName={data.line.post_type_name}/></aside>
    </div>
    <section className="mkp-card mkw-post-link-entry mkp-link" aria-label="بيانات النشر الفعلي">
      <div className="mkp-card-title"><h3>رابط المنشور وتاريخ النشر الفعلي</h3>{linkFinalized && <span className="mkp-state is-ok"><CheckCircle size={16} weight="fill"/> تم النشر</span>}</div>
      <div className="mkw-post-link-fields">
        <label>رابط المنشور<input type="url" value={postUrl} disabled={busy || ((!data.canSaveLinks || linkFinalized) && !data.canRestoreOriginalUrl)} readOnly={linkFinalized && !data.canRestoreOriginalUrl} placeholder="https://..." onChange={event => { postUrlEdited.current = true; setPostUrl(event.target.value); }} /></label>
        <label>تاريخ النشر الفعلي (ثابت)<input type="date" value={String(data.line.manual_published_on || '').slice(0, 10)} readOnly disabled aria-label="تاريخ النشر الفعلي المسجل تلقائيًا" /></label>
      </div>
      {orphanedOriginalUrl && <small className="mkw-publish-legacy-link-warning">هذا سجل منشور قديم: تاريخ النشر الأصلي محفوظ لكن رابط المنشور مفقود من السجل الأساسي. لا تُغيّر التاريخ؛ استعد الرابط الأصلي فقط.</small>}
      {data.canRestoreOriginalUrl && orphanedOriginalUrl && <button type="button" className="secondary" disabled={busy || !postUrl.trim()} onClick={() => void restoreOriginalUrl()}>استعادة رابط المنشور الأصلي دون تغيير التاريخ</button>}
      {!orphanedOriginalUrl && (linkFinalized ? <small className="mkw-publish-final-link-notice"><CheckCircle size={18} weight="fill"/> تم حفظ رابط المنشور وتاريخ نشره الفعلي؛ الكابشن والهاشتاج اختياريان ولا يغيران حالة النشر.</small>
        : <small>يُسجل تاريخ أول حفظ للرابط تلقائيًا بتوقيت السعودية، ويُعتبر المنشور منشورًا فور حفظ الرابط دون اشتراط كابشن أو هاشتاج. المنشورات التلقائية يُحفظ رابطها تلقائيًا بعد النشر.</small>)}
      {data.canCorrectPublishedDate && linkFinalized && <div className="mkw-published-date-correction">
        {!correctingDate ? <button type="button" className="secondary" disabled={busy} onClick={() => setCorrectingDate(true)}>تصحيح تاريخ النشر الفعلي</button> : <>
          <strong>تصحيح التاريخ — للمراجعين المعتمدين فقط</strong>
          <label>التاريخ الصحيح<input type="date" value={correctedPublishedOn} disabled={busy} onChange={event => setCorrectedPublishedOn(event.target.value)} /></label>
          <label>سبب التصحيح<textarea value={correctionReason} maxLength={500} rows={2} disabled={busy} placeholder="اكتب سبب تغيير تاريخ النشر الفعلي" onChange={event => setCorrectionReason(event.target.value)} /></label>
          <div className="mkw-actions"><button type="button" className="primary" disabled={busy || !correctedPublishedOn || correctionReason.trim().length < 5 || correctedPublishedOn === String(data.line.manual_published_on || '').slice(0, 10)} onClick={() => void correctPublishedDate()}>حفظ تصحيح التاريخ</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => { setCorrectingDate(false); setCorrectionReason(''); setError(''); }}>إلغاء</button></div>
        </>}
      </div>}
      {!data.canSaveLinks && !linkFinalized && !data.canRestoreOriginalUrl && <small>يُتاح تسجيل الرابط بعد اعتماد الأجندة أو الحملة.</small>}
      {data.line.effective_post_url && <a href={data.line.effective_post_url} target="_blank" rel="noopener noreferrer">فتح المنشور المحفوظ</a>}
      {data.canSaveLinks && !linkFinalized && !orphanedOriginalUrl && <button type="button" className="secondary" disabled={busy || !postUrl.trim()} onClick={() => void saveLink()}>حفظ رابط المنشور نهائيًا</button>}
    </section>
    <details className="mkw-publish-format-details mkp-advanced"><summary><strong>المقاس والخيارات المتقدمة</strong><span>{formatIds.length} محدد ▾</span></summary>
      <FormatSelector formats={data.line.post_type_id ? availableFormats.filter(format => format.id === data.line.post_type_id) : availableFormats} selected={formatIds} onChange={setFormatIds} disabled={busy || !data.capabilities.prepare || locked || !!data.line.post_type_id} />
      <small className="mkw-muted">يمكن حفظ التجهيز ورابط المنشور اليدوي حتى لو مقاس الملف المعتمد مختلف. النشر التلقائي فقط يحتاج ملفات متوافقة.</small>
      {isYouTube && <fieldset disabled={busy || !data.capabilities.prepare || locked} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}><YouTubeOptionsFields value={youtube} onChange={setYouTube} categories={categories} playlists={playlists} loading={false} /></fieldset>}
    </details>
    {data.line.kind === 'campaign' && <div className="mkw-muted">{W.fundingPlan}</div>}
  </form>;
}
