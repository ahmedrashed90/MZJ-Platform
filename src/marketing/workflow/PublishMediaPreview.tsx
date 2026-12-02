import { useEffect, useState } from 'react';
import { FileImage, FilmStrip, CaretLeft, CaretRight, ArrowSquareOut } from '@phosphor-icons/react';
import type { WorkFile, WorkProduct } from '../../../shared/marketing-workflow';
import { fileUrl } from './api';
import { matchingWorkflowPublishFiles, fallbackWorkPublishFiles } from '../../../shared/marketing-workflow';

/** Display real, approved assets from the product, not generic or generated previews. */
export function PublishMediaPreview({ product, formatId }: { product:WorkProduct; formatId?:string|null }) {
  const [active,setActive]=useState(0);
  const chosenFormat=product.formats.find(format=>format.id===formatId);
  const ready=product.files.filter(file=>file.category==='final' && file.status==='ready');
  const exact=chosenFormat?matchingWorkflowPublishFiles(ready,product.formats,chosenFormat,product.media_kind):[];
  const fallbacks=chosenFormat?fallbackWorkPublishFiles(ready,product.formats,chosenFormat,product.media_kind):[];
  const files:WorkFile[]=exact.length?exact:fallbacks.length?fallbacks:ready;
  useEffect(()=>setActive(0),[product.id,formatId]);
  const file=files[Math.min(active,Math.max(0,files.length-1))];
  const video=Boolean(file && (/^video\//i.test(file.mime_type) || /\.(mp4|webm|mov|m4v)$/i.test(file.name)));
  return <div className="mkp-media-pane" aria-label="معاينة ملفات المنتج المعتمدة">
    <div className="mkp-media-stage">
      {file ? video ? <video key={file.id} controls playsInline preload="metadata" src={fileUrl(file.id)} aria-label={`معاينة فيديو ${file.name}`}>المتصفح لا يدعم تشغيل هذا الفيديو.</video>
        : <img key={file.id} src={fileUrl(file.id)} alt={`معاينة الصورة المعتمدة: ${file.name}`} decoding="async" loading="eager"/>
        : <div className="mkp-media-empty">{product.media_kind==='video'?<FilmStrip size={42}/>:<FileImage size={42}/>}<strong>الملف النهائي لم يُعتمد بعد</strong></div>}
      {file && <span className="mkp-media-type">{video?'فيديو':'صورة'} · {active+1} / {files.length}</span>}
    </div>
    <div className="mkp-media-details"><strong>{product.idea_name}</strong><small>{product.task_no} · {product.media_kind==='video'?'فيديو':'صورة'}</small></div>
    {files.length>1&&<div className="mkp-media-pagination"><button type="button" aria-label="الملف السابق" onClick={()=>setActive(n=>(n-1+files.length)%files.length)}><CaretRight size={18}/></button><div className="mkp-media-thumbs">{files.map((item,index)=><button type="button" key={item.id} aria-label={`عرض الملف ${index+1}: ${item.name}`} title={item.name} className={index===active?'active':''} onClick={()=>setActive(index)}>{index+1}</button>)}</div><button type="button" aria-label="الملف التالي" onClick={()=>setActive(n=>(n+1)%files.length)}><CaretLeft size={18}/></button></div>}
    {file&&<a className="mkp-media-open" href={fileUrl(file.id)} target="_blank" rel="noreferrer"><ArrowSquareOut size={16}/>فتح الملف الأصلي</a>}
  </div>;
}
