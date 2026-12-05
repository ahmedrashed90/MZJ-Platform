import {useEffect, useMemo, useState} from 'react';
import {ArrowSquareOut, FilmStrip, ImagesSquare, SpinnerGap, WarningCircle} from '@phosphor-icons/react';
import {marketingFetch} from '../api';
import {countText, moneyText, platformText, type CampaignOption} from './campaignInsightsTypes';
import type {CampaignAdDetail, CampaignAdDetailsPayload} from '../../../shared/campaign-ad-details';

function formatLabel(kind: CampaignAdDetail['kind']) {
  return {image:'صورة',video:'فيديو',carousel:'مجموعة صور / أصول',unknown:'نوع المحتوى غير متاح'}[kind];
}
function groupTitle(ad: CampaignAdDetail) {
  return ad.groupName || (ad.groupId ? `مجموعة ${ad.groupId}` : 'مجموعة غير محددة');
}
function AdPreview({ad}:{ad:CampaignAdDetail}) {
  const images=[...new Set(ad.mediaUrls)].filter(url=>url!==ad.thumbnailUrl);
  return <div className="ci-ad-preview">
    {ad.kind==='video' && ad.videoUrl ? <video controls preload="none" playsInline poster={ad.thumbnailUrl||undefined} src={ad.videoUrl} aria-label={`فيديو الإعلان ${ad.name}`}/> :
      ad.thumbnailUrl ? <img src={ad.thumbnailUrl} loading="lazy" referrerPolicy="no-referrer" alt={`معاينة الإعلان ${ad.name}`}/> :
      <div className="ci-media-unavailable">{ad.kind==='video'?<FilmStrip size={30}/>:<ImagesSquare size={30}/>}<span>المعاينة غير متاحة من المنصة</span></div>}
    {ad.kind==='carousel' && images.length>0 ? <div className="ci-ad-thumbnails">{images.slice(0,8).map(url=><a key={url} href={url} target="_blank" rel="noopener noreferrer" title="فتح الصورة"><img src={url} loading="lazy" alt="صورة من المجموعة"/></a>)}</div>:null}
    {ad.kind==='video' && !ad.videoUrl && ad.thumbnailUrl ? <span className="ci-video-label"><FilmStrip size={15}/> معاينة الفيديو بصورة مصغّرة</span>:null}
  </div>;
}
export function CampaignAdsDetailsPanel({campaign,from,to}:{campaign:CampaignOption;from:string;to:string}) {
  const [result,setResult]=useState<CampaignAdDetailsPayload|null>(null);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  useEffect(()=>{
    let live=true;
    setLoading(true);setError('');setResult(null);
    if(!campaign.platform || !campaign.accountId || !campaign.campaignId) {
      setError('لا توجد معرّفات موثقة للحساب والحملة، لذلك لا يمكن جلب الإعلانات بأمان.');
      setLoading(false);return;
    }
    if(!['tiktok','meta','snapchat'].includes(campaign.platform)){
      setError('تفاصيل الصور والفيديوهات متاحة حاليًا لمنصات TikTok وMeta وSnapchat فقط.');
      setLoading(false);return;
    }
    const query=new URLSearchParams({view:'marketing',mode:'ad_details',platform:campaign.platform,
      accountId:campaign.accountId,campaignId:campaign.campaignId,from,to});
    void marketingFetch<CampaignAdDetailsPayload>(`/api/campaign-insights?${query}`)
      .then(value=>{if(live)setResult(value)})
      .catch(e=>{if(live)setError(e instanceof Error?e.message:'تعذر قراءة منتجات الحملة')})
      .finally(()=>{if(live)setLoading(false)});
    return ()=>{live=false};
  },[campaign.platform,campaign.accountId,campaign.campaignId,from,to]);
  const groups=useMemo(()=>{
    const map=new Map<string,{name:string;items:CampaignAdDetail[]}>();
    for(const ad of result?.ads||[]){
      const key=ad.groupId||ad.groupName||'unknown';
      if(!map.has(key))map.set(key,{name:groupTitle(ad),items:[]});
      map.get(key)!.items.push(ad);
    }
    return [...map.values()];
  },[result]);
  const spendTotal=result && !result.incomplete && result.ads.length>0 && result.ads.every(ad=>ad.spend!==null)
    ? result.ads.reduce((sum,ad)=>sum+(ad.spend||0),0):null;
  return <section className="ci-campaign-ads" aria-label={`منتجات حملة ${campaign.name}`}>
    <div className="ci-campaign-ads-head"><div><h3>إعلانات ومنتجات الحملة: {campaign.name}</h3>
      <p>{platformText(campaign.platform||'')} · {campaign.accountName||campaign.accountId||'الحساب'} · بيانات الحساب الإعلاني الفعلية</p></div>
      {result?<span className="ci-ad-total">{result.ads.length} إعلان</span>:null}
    </div>
    {loading?<div className="ci-ad-notice"><SpinnerGap size={20} className="spin"/> جاري تحميل إعلانات هذه الحملة فقط...</div>:null}
    {error?<div className="ci-error"><WarningCircle size={18}/> {error}</div>:null}
    {result? <>
      <div className="ci-ad-summary"><span>عدد الإعلانات: <strong>{countText(result.ads.length)}</strong></span>
        <span>المجموع الموثق للإعلانات المعروضة: <strong>{moneyText(spendTotal)}</strong></span>
        <small>الفترة: {result.from} إلى {result.to} · المبلغ ليس بديلًا عن إجمالي الحملة الأساسي</small></div>
      {(result.warnings||[]).map((warn,index)=><p className="ci-ad-warning" key={`${warn}-${index}`}><WarningCircle size={16}/>{warn}</p>)}
      {!result.ads.length?<p className="ci-muted">لا توجد إعلانات قابلة للعرض من حساب هذه الحملة في الاتصال الحالي.</p>:null}
      {groups.map((group,index)=><div className="ci-ad-group" key={`${group.name}-${index}`}>
        <h4>{group.name}<small>{group.items.length} إعلان</small></h4>
        <div className="ci-ad-list">{group.items.map(ad=><article className="ci-ad-item" key={ad.adId}>
          <AdPreview ad={ad}/>
          <div className="ci-ad-main">
            <div className="ci-ad-title"><strong>{ad.name}</strong><span>{formatLabel(ad.kind)}</span></div>
            <div className="ci-ad-ids">معرّف الإعلان: {ad.adId}{ad.creativeId?` · الكرييتيف: ${ad.creativeId}`:''}{ad.status?` · ${ad.status}`:''}</div>
            <div className="ci-ad-metrics">
              <div><span>المصروف</span><strong>{moneyText(ad.spend)}</strong></div>
              <div><span>ليدات الإعلان</span><strong>{countText(ad.leads)}</strong></div>
              <div><span>تكلفة الليد</span><strong>{moneyText(ad.spend!==null && ad.leads!==null && ad.leads>0 ? ad.spend/ad.leads:null)}</strong></div>
              <div><span>الظهور</span><strong>{countText(ad.impressions)}</strong></div>
              <div><span>النقرات</span><strong>{countText(ad.clicks)}</strong></div>
              <div><span>التفاعل</span><strong>{countText(ad.interactions)}</strong></div>
              <div><span>مشاهدات الفيديو</span><strong>{countText(ad.videoViews)}</strong></div>
            </div>
            {(ad.videoUrl||ad.thumbnailUrl||ad.mediaUrls[0])?<a className="ci-ad-open" href={ad.videoUrl||ad.thumbnailUrl||ad.mediaUrls[0]} target="_blank" rel="noopener noreferrer"><ArrowSquareOut size={15}/> فتح الملف المتاح من المنصة</a>:null}
          </div>
        </article>)}</div>
      </div>)}
      <p className="ci-ad-footnote">مؤشرات الأداء محسوبة لكل إعلان، وليس لكل صورة داخل الكاروسيل. عدم إتاحة المعلومة يظهر «—» ولا يُحوّل إلى صفر.</p>
    </>:null}
  </section>;
}
