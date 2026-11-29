import { cloneElement, isValidElement, useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { ArrowClockwise, Eye, FileArrowDown, FilmStrip, ImageSquare, MagnifyingGlass, X, XCircle } from '@phosphor-icons/react';
import { Modal } from '../../components/Modal';
import type { WorkFile, WorkFormat, WorkMediaKind, WorkProduct } from '../../../shared/marketing-workflow';
import { W } from '../../../shared/marketing-workflow-labels';
import { mediaDimensions, type MediaDimensions } from '../../../shared/marketing-media-dimensions';
import { fileUrl, useWorkQuery } from './api';
export { W };

export function WorkAlert({ children, success = false }: { children?: ReactNode; success?: boolean }) {
  return children ? <div className={`mkw-alert ${success ? 'success' : ''}`} role={success ? 'status' : 'alert'}>{children}</div> : null;
}
export function Empty({ children = W.noData }: { children?: ReactNode }) { return <div className="mkw-empty">{children}</div>; }
export function WorkHeader({ title, children, onRefresh, loading }: { title: string; children?: ReactNode; onRefresh?: () => void; loading?: boolean }) {
  return <header className="mkw-page-header"><h1>{title}</h1><div className="mkw-actions">{children}{onRefresh && <button type="button" className="secondary" onClick={onRefresh} disabled={loading}><ArrowClockwise size={18} />{W.refresh}</button>}</div></header>;
}
export function Field({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return <label className={`mkw-field ${className}`}><span>{label}</span>{isValidElement(children) && typeof children.type === 'string' && ['input','select','textarea'].includes(children.type) ? cloneElement(children as ReactElement<{ 'aria-label'?: string }>, { 'aria-label': label }) : children}</label>;
}
export function Search({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <label className="mkw-search"><MagnifyingGlass size={19} /><input aria-label={W.search} placeholder={W.search} value={value} onChange={event => onChange(event.target.value)} /></label>;
}
export function MediaLabel({ kind }: { kind: WorkMediaKind }) { return <span className="mkw-media-label">{kind === 'video' ? <FilmStrip size={19} /> : <ImageSquare size={19} />}{kind === 'video' ? W.video : W.image}</span>; }
const statuses: Record<string, string> = { in_progress: W.in_progress, submitted: W.submitted, revision: W.revision, editing: "قيد التعديل", approved: W.approved, completed: W.completed, active: W.execution, empty: W.emptyTask, waiting: W.waiting, ready_publish: W.prepared, publishing: W.processing, prepared: W.prepared, processing: W.processing, scheduled: "مجدول للنشر", published: W.published, failed: W.failed, verification_required: W.verificationRequired, cancelled: W.cancel, created: W.createdEvent, edited: W.edit, file_removed: W.fileRemoved, formats_added: W.addFormats, action: W.assignmentActions, rejected: 'مرفوض' };
export function Status({ value }: { value: string }) { return <span className={`mkw-status status-${value}`}>{value === 'rejected' && <XCircle size={15} weight="fill" aria-hidden="true" />}{statuses[value] || value}</span>; }
export function Readiness({ value, label = W.readiness }: { value: number; label?: string }) { const normalized = Math.max(0, Math.min(100, Number(value) || 0)); return <div className="mkw-readiness"><span>{label}<strong>{normalized}%</strong></span><progress aria-label={label} max={100} value={normalized} /></div>; }
export function workFormatDisplay(format: WorkFormat): string {
  return Number(format.width) > 0 && Number(format.height) > 0
    ? `${format.width} × ${format.height}` : format.name;
}
export function Formats({ formats }: { formats: WorkFormat[] }) {
  // Task/performer views show the requested OUTPUT SIZE, never the source
  // platform or its publishing purpose. Historical format IDs stay intact.
  const seen = new Set<string>();
  return <div className="mkw-chips">{formats.filter(format => {
    const label = workFormatDisplay(format);
    if(seen.has(label))return false;
    seen.add(label);return true;
  }).map(format => <span key={format.id} dir="ltr">{workFormatDisplay(format)}</span>)}</div>;
}
export function FormatSelector({ formats, selected, onChange, disabled }: { formats: WorkFormat[]; selected: string[]; onChange: (ids: string[]) => void; disabled?: boolean }) {
  // One visible checkbox per output dimension, even for older published formats.
  const uniqueFormats = [...new Map(formats.map(format => [workFormatDisplay(format),format])).values()];
  const selectedDimensions = new Set(formats.filter(format => selected.includes(format.id)).map(workFormatDisplay));
  return <details className="mkw-format-disclosure" open={uniqueFormats.length <= 5}>
    <summary><strong>{W.sizes}</strong><span className="mkw-muted">{selectedDimensions.size} / {uniqueFormats.length} ▾</span></summary>
    <div className="mkw-format-select">
      <div className="mkw-section-title"><strong>مقاسات التنفيذ</strong><label className="mkw-checkbox" onClick={event => event.stopPropagation()}><input type="checkbox" disabled={disabled || !uniqueFormats.length} checked={!!uniqueFormats.length && uniqueFormats.every(format => selectedDimensions.has(workFormatDisplay(format)))} onChange={event => onChange(event.target.checked ? uniqueFormats.map(format => format.id) : [])} />{W.selectAll}</label></div>
      {!uniqueFormats.length ? <Empty>{W.noSizes}</Empty> : <div className="mkw-chips mkw-dimension-options">{uniqueFormats.map(format => {
        const label = workFormatDisplay(format);
        const checked = selectedDimensions.has(label);
        return <label key={format.id} className={`mkw-format-chip ${checked ? 'selected' : ''}`}>
          <input type="checkbox" disabled={disabled} checked={checked} onChange={event => {
            const remainder=selected.filter(id => !formats.some(source => source.id === id && workFormatDisplay(source) === label));
            onChange(event.target.checked ? [...remainder,format.id] : remainder);
          }}/><span dir="ltr">{label}</span>
        </label>;
      })}</div>}
    </div>
  </details>;
}
export function FileLink({ file, onRemove }: { file: WorkFile; onRemove?: () => void }) { return <div className="mkw-file-link"><FileArrowDown size={20} /><a href={fileUrl(file.id, true)} target="_blank" rel="noreferrer">{file.name}</a><small>{(Number(file.file_size || 0) / 1024 / 1024).toFixed(1)} MB</small>{onRemove && <button type="button" className="icon-button" aria-label={W.remove} onClick={onRemove}><X size={16} /></button>}</div>; }
/** Only start a video when requested. Keep the preview's intrinsic aspect
 * ratio, and let users retry or open/download the original if decoding fails. */
function MediaFilePreview({ file, format }: { file: WorkFile; format?: WorkFormat }) {
  const video = file.mime_type.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(file.name);
  const expected = mediaDimensions(format);
  const [actual, setActual] = useState<MediaDimensions | null>(null);
  const [started, setStarted] = useState(!video);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const dimensions = actual || expected;
  useEffect(() => {
    if (!video || !started || loaded || failed) return;
    const timeout = window.setTimeout(() => setFailed(true), 25000);
    return () => window.clearTimeout(timeout);
  }, [video, started, loaded, failed, attempt]);
  const retry = () => { setLoaded(false); setFailed(false); setStarted(true); setAttempt(n => n + 1); };
  const mismatch = actual && expected && (actual.width !== expected.width || actual.height !== expected.height);
  const url = fileUrl(file.id);
  return <article className="mkw-preview-file">
    {format && <strong className="mkw-preview-dimensions" dir="ltr">{workFormatDisplay(format)}</strong>}
    <div className="mkw-preview-stage" style={dimensions ? {
      aspectRatio: `${dimensions.width} / ${dimensions.height}`,
      maxWidth: `${420 * dimensions.width / dimensions.height}px`,
    } : undefined}>
      {failed ? <div className="mkw-preview-notice" role="alert">
        <span>\u062a\u0639\u0630\u0631 \u062a\u062d\u0645\u064a\u0644 \u0627\u0644\u0645\u0639\u0627\u064a\u0646\u0629. \u064a\u0645\u0643\u0646\u0643 \u0641\u062a\u062d \u0623\u0648 \u062a\u0646\u0632\u064a\u0644 \u0627\u0644\u0645\u0644\u0641 \u0627\u0644\u0623\u0635\u0644\u064a.</span>
        <button type="button" className="secondary" onClick={retry}>\u0625\u0639\u0627\u062f\u0629 \u0627\u0644\u0645\u062d\u0627\u0648\u0644\u0629</button>
      </div> : video ? (!started ? <button type="button" className="mkw-preview-play" onClick={() => setStarted(true)}><FilmStrip size={30}/><span>\u062a\u0634\u063a\u064a\u0644 \u0627\u0644\u0641\u064a\u062f\u064a\u0648</span></button> : <>
        <video key={attempt} controls playsInline autoPlay preload="metadata" src={url}
          onLoadedMetadata={event => setActual(mediaDimensions({width:event.currentTarget.videoWidth,height:event.currentTarget.videoHeight}))}
          onLoadedData={() => setLoaded(true)} onPlaying={() => setLoaded(true)} onError={() => setFailed(true)}/>
        {!loaded && <span className="mkw-preview-loading" role="status">{W.loading}</span>}
      </>) : <img key={attempt} src={url} alt={file.name} loading="lazy" onLoad={event => {
        setActual(mediaDimensions({width:event.currentTarget.naturalWidth,height:event.currentTarget.naturalHeight})); setLoaded(true);
      }} onError={() => setFailed(true)}/>}
    </div>
    {actual && <small className={mismatch ? 'mkw-preview-size-warning' : 'mkw-muted'}>
      {mismatch ? '\u0645\u0642\u0627\u0633 \u0627\u0644\u0645\u0644\u0641 \u0627\u0644\u0641\u0639\u0644\u064a (\u064a\u062e\u062a\u0644\u0641 \u0639\u0646 \u0627\u0644\u0645\u0637\u0644\u0648\u0628): ' : '\u0645\u0642\u0627\u0633 \u0627\u0644\u0645\u0644\u0641: '}<b dir="ltr">{actual.width} x {actual.height}</b>
    </small>}
    <FileLink file={file}/><a href={url} target="_blank" rel="noreferrer">{W.newWindow}</a>
  </article>;
}
export function FilesPreview({ files, formats = [] }: { files: WorkFile[]; formats?: WorkFormat[] }) {
  // Keep one card per file AND required format. A historical file can be
  // linked to more than one format; do not silently hide those assignments.
  const unique = [...new Map(files.map(file => [`${file.id}:${file.format_id}`,file])).values()];
  return <div className="mkw-preview-grid">{unique.map(file => <MediaFilePreview key={`${file.id}:${file.format_id}`} file={file} format={formats.find(format => format.id === file.format_id)}/>)}</div>;
}
export function ProductPreview({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, error, loading } = useWorkQuery<{ product: WorkProduct }>('product', { id });
  return <Modal open title={W.viewProduct} onClose={onClose} level={2} className="mkw-modal"><div className="mkw"><WorkAlert>{error}</WorkAlert>{loading && !data ? <Empty>{W.loading}</Empty> : data ? <><h3>{data.product.idea_name}</h3><div className="mkw-muted">{data.product.manual_product ? 'منتج يدوي' : `${data.product.task_no} — ${data.product.task_name}`}</div><Formats formats={data.product.formats} />{!data.product.manual_product && <FilesPreview files={data.product.files.filter(file => file.category === 'final')} formats={data.product.formats} />}</> : null}</div></Modal>;
}
export function ProductViewButton({ id }: { id: string }) { const [open, setOpen] = useState(false); return <><button type="button" className="secondary" onClick={() => setOpen(true)}><Eye size={17} />{W.viewProduct}</button>{open && <ProductPreview id={id} onClose={() => setOpen(false)} />}</>; }
