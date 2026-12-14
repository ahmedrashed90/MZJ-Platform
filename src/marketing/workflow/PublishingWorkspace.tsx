import { CheckCircle, FacebookLogo, GoogleLogo, ImageSquare, InstagramLogo, LinkSimple, LinkedinLogo, MagnifyingGlass, PaperPlaneTilt, SnapchatLogo, Stack, TiktokLogo, VideoCamera, YoutubeLogo } from '@phosphor-icons/react';
import type { WorkPlanLine } from '../../../shared/marketing-workflow';
import { campaignPreparationPlatform } from '../../../shared/marketing-campaign-link-order';
import { isPublishContentPrepared } from '../../../shared/marketing-publish-preparation';
import { fileUrl } from './api';
import './publishingWorkspace.css';

/** Shared visual vocabulary for preparation, its post editor, and ad linking. */
export function PublishingPlatformIcon({ code, name, size=18 }: {code?: string|null; name?: string|null; size?:number}) {
  const value=`${code||''} ${name||''}`.toLowerCase();
  const match = /instagram|انست|إنست/.test(value) ? {Icon:InstagramLogo,color:'#c13584'}
    : /facebook|فيس|meta/.test(value) ? {Icon:FacebookLogo,color:'#1877f2'}
    : /snap|سناب/.test(value) ? {Icon:SnapchatLogo,color:'#4a3b0c'}
    : /tiktok|تيك/.test(value) ? {Icon:TiktokLogo,color:'#202025'}
    : /youtube|يوتيوب/.test(value) ? {Icon:YoutubeLogo,color:'#c82020'}
    : /google|جوجل|غوغل/.test(value) ? {Icon:GoogleLogo,color:'#4285f4'}
    : /linkedin|لينكد/.test(value) ? {Icon:LinkedinLogo,color:'#0a66c2'}
    : {Icon:PaperPlaneTilt,color:'#795448'};
  return <span className="mzp-platform-icon" aria-hidden="true" style={{color:match.color}}><match.Icon size={size} weight="fill"/></span>;
}

/** Never fabricate a product image: approved media only, otherwise a media icon. */
export function PublishingProductLabel({line}:{line:WorkPlanLine}) {
  const imageId=line.preview_file_id||line.files?.find(file=>file.category==='final'&&file.status==='ready'&&/^image\//i.test(file.mime_type))?.id;
  return <div className="mzp-product-label"><span className="mzp-product-thumb">{imageId?<img src={fileUrl(imageId)} alt="" loading="lazy" decoding="async"/>:line.media_kind==='video'?<VideoCamera size={21}/>:<ImageSquare size={21}/>}</span><div><strong>{line.idea_name}</strong><small className="mkw-muted">{line.task_no} · {line.task_name}</small></div></div>;
}

export type PublishingView='all'|'pending'|'linked';
export function PublishingSummary({lines,isCampaign,isLinked,view,onView,platform,onPlatform,search,onSearch,content,onContent}:{
  lines:WorkPlanLine[];isCampaign:boolean;isLinked:(line:WorkPlanLine)=>boolean;
  view:PublishingView;onView:(v:PublishingView)=>void;platform:string;onPlatform:(v:string)=>void;
  search:string;onSearch:(v:string)=>void;content:string;onContent:(v:string)=>void;
}) {
  const linked=lines.filter(isLinked).length,prepared=lines.filter(isPublishContentPrepared).length;
  const platforms=[...new Map(lines.map(line=>[campaignPreparationPlatform(line),line])).entries()];
  const total=lines.length;
  return <>
    <section className="mzp-summary" aria-label={isCampaign?'ملخص الحملة':'ملخص الأجندة'}>
      <div className="mzp-summary-facts">
        <div><Stack size={22}/><span><small>إجمالي المنشورات</small><strong>{total}</strong></span></div>
        <div><LinkSimple size={22}/><span><small>{isCampaign?'المنتجات المرتبطة بالحملات':'تم حفظ رابط المنشور'}</small><strong>{linked} / {total}</strong></span></div>
        <div><CheckCircle size={22}/><span><small>{isCampaign?'المنتجات غير المرتبطة':'تم تجهيز المطلوب'}</small><strong>{isCampaign?total-linked:prepared}</strong></span></div>
        {!isCampaign&&<div><LinkSimple size={22}/><span><small>ناقص رابط المنشور</small><strong>{total-linked}</strong></span></div>}
        <div className="mzp-summary-progress"><small>اكتمال {isCampaign?'الربط':'روابط النشر'}</small><strong>{total?Math.round(linked/total*100):0}%</strong><progress max={Math.max(total,1)} value={linked}/></div>
      </div>
      <div className="mzp-platform-strip" aria-label="المنصات">
        <button type="button" aria-pressed={platform==='all'} onClick={()=>onPlatform('all')}>كل المنصات</button>
        {platforms.map(([key,line])=>{const rows=lines.filter(row=>campaignPreparationPlatform(row)===key);return <button key={key} type="button" aria-pressed={platform===key} onClick={()=>onPlatform(platform===key?'all':key)}><PublishingPlatformIcon code={line.platform_code} name={line.platform_name}/><span>{line.platform_name||'غير محددة'}</span><small>{rows.filter(isLinked).length}/{rows.length}</small></button>})}
      </div>
    </section>
    <div className="mzp-filter-bar">
      <div className="mzp-tabs" role="group" aria-label="حالة الربط">
        <button type="button" aria-pressed={view==='all'} onClick={()=>onView('all')}>الكل <small>{total}</small></button>
        <button type="button" aria-pressed={view==='pending'} onClick={()=>onView('pending')}>{isCampaign?'غير مرتبطة':'ناقص الرابط'} <small>{total-linked}</small></button>
        <button type="button" aria-pressed={view==='linked'} onClick={()=>onView('linked')}>{isCampaign?'مرتبطة':'الرابط موجود'} <small>{linked}</small></button>
      </div>
      <label className="mzp-search"><MagnifyingGlass size={19}/><input type="search" value={search} onChange={e=>onSearch(e.target.value)} placeholder="ابحث في المنتج أو الفكرة أو رقم التاسك…" aria-label="بحث في المنشورات"/></label>
      {!isCampaign&&<select aria-label="حالة تجهيز المحتوى" value={content} onChange={e=>onContent(e.target.value)}><option value="all">كل حالات التجهيز</option><option value="prepared">تم تجهيز المطلوب</option><option value="missing">ناقص التجهيز</option></select>}
    </div>
  </>;
}
