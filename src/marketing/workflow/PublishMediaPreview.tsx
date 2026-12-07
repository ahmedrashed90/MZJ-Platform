import { useEffect, useState } from 'react';
import { FileImage, FilmStrip, CaretLeft, CaretRight, ArrowSquareOut } from '@phosphor-icons/react';
import type { WorkProduct } from '../../../shared/marketing-workflow';
import { fileUrl } from './api';
import { matchingWorkflowPublishFiles, fallbackWorkPublishFiles, selectWorkflowPreviewFiles } from '../../../shared/marketing-workflow';

/** Preview the selected post, not every uploaded final file or other platform's assets. */
export function PublishMediaPreview({ product, formatId, postTypeName }: {
  product: WorkProduct; formatId?: string | null; postTypeName?: string | null;
}) {
  const [active, setActive] = useState(0);
  const chosenFormat = product.formats.find(format => format.id === formatId);
  const ready = product.files.filter(file => file.category === 'final' && file.status === 'ready');
  const exact = chosenFormat ? matchingWorkflowPublishFiles(ready, product.formats, chosenFormat, product.media_kind) : [];
  const fallbacks = chosenFormat ? fallbackWorkPublishFiles(ready, product.formats, chosenFormat, product.media_kind) : [];
  const approvedFiles = exact.length ? exact : fallbacks.length ? fallbacks : ready;
  const preview = selectWorkflowPreviewFiles(approvedFiles, product.media_kind, {
    postTypeName, formatName: chosenFormat?.name, ideaName: product.idea_name, taskName: product.task_name,
  });
  useEffect(() => setActive(0), [product.id, formatId, postTypeName]);
  const file = preview.files[Math.min(active, Math.max(0, preview.files.length - 1))];
  const video = Boolean(file && (/^video\//i.test(file.mime_type) || /\.(mp4|webm|mov|m4v)$/i.test(file.name)));
  return <div className="mkp-media-pane" aria-label="معاينة الملف النهائي للمنشور">
    <div className="mkp-media-stage">
      {file ? video
        ? <video key={file.id} controls playsInline preload="metadata" src={fileUrl(file.id)} aria-label={`معاينة فيديو ${file.name}`}>المتصفح لا يدعم تشغيل هذا الفيديو.</video>
        : <img key={file.id} src={fileUrl(file.id)} alt={`معاينة الصورة المعتمدة: ${file.name}`} decoding="async" loading="eager" />
        : <div className="mkp-media-empty">{product.media_kind === 'video' ? <FilmStrip size={42} /> : <FileImage size={42} />}<strong>الملف النهائي لم يُعتمد بعد</strong></div>}
      {file && preview.carousel && <span className="mkp-media-type">{active + 1} / {preview.files.length} · كاروسيل</span>}
      {file && <a className="mkp-media-open" href={fileUrl(file.id)} target="_blank" rel="noreferrer" aria-label="فتح الملف الأصلي" title="فتح الملف الأصلي"><ArrowSquareOut size={17}/></a>}
    </div>
    {preview.carousel && <div className="mkp-media-pagination" aria-label="صور الكاروسيل">
      <button type="button" aria-label="الصورة السابقة" onClick={() => setActive(index => (index - 1 + preview.files.length) % preview.files.length)}><CaretRight size={18}/></button>
      <div className="mkp-media-thumbs">{preview.files.map((item, index) => <button type="button" key={item.id} aria-label={`عرض الصورة ${index + 1}`} title={item.name} aria-current={index === active ? 'true' : undefined} className={index === active ? 'active' : ''} onClick={() => setActive(index)}>{index + 1}</button>)}</div>
      <button type="button" aria-label="الصورة التالية" onClick={() => setActive(index => (index + 1) % preview.files.length)}><CaretLeft size={18}/></button>
    </div>}
  </div>;
}
