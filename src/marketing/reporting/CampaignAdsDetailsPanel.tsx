import {useEffect, useMemo, useState} from 'react';
import {ArrowSquareOut, FilmStrip, ImagesSquare, SpinnerGap, WarningCircle} from '@phosphor-icons/react';
import {marketingFetch} from '../api';
import {countText, moneyText, platformText, type CampaignOption} from './campaignInsightsTypes';
import {groupCampaignAdChoices, type CampaignAdChoice, type CampaignAdDetail, type CampaignAdDetailsPayload, type CampaignAdGroup} from '../../../shared/campaign-ad-details';

type IdeaLinksState={schemaReady:boolean;canEdit:boolean;
  links:Array<{adId:string;itemId:string;ideaName:string;taskNo:string}>;
  postLinks?:Array<{lineId:string;adId:string;adGroupId:string;ideaName:string;taskNo:string;adName:string;creativeId:string}>};
function formatLabel(kind: CampaignAdDetail['kind']) {
  return {image:'صورة',video:'فيديو',carousel:'مجموعة صور / أصول',unknown:'نوع المحتوى غير متاح'}[kind];
}
function groupTitle(ad: CampaignAdDetail) {
  return ad.groupName || (ad.groupId ? `مجموعة ${ad.groupId}` : 'مجموعة غير محددة');
}
function AdPreview({ad}:{ad:CampaignAdChoice}) {
  const [videoOpen,setVideoOpen]=useState(false);
  const images=[...new Set(ad.mediaUrls)].filter(url=>url!==ad.thumbnailUrl);
  return <div className="ci-ad-preview">
    {ad.kind==='video' && ad.videoUrl && videoOpen ? <video controls autoPlay preload="metadata" playsInline poster={ad.thumbnailUrl||undefined} src={ad.videoUrl} aria-label={`فيديو الإعلان ${ad.name}`}/> :
      ad.thumbnailUrl ? <div className="ci-preview-cover"><img src={ad.thumbnailUrl} loading="lazy" decoding="async" referrerPolicy="no-referrer" alt={`معاينة الإعلان ${ad.name}`}/>{ad.kind==='video' && ad.videoUrl ? <button type="button" className="ci-video-play" onClick={()=>setVideoOpen(true)}>تشغيل المعاينة</button>:null}</div> :
      <div className="ci-media-unavailable">{ad.kind==='video'?<FilmStrip size={30}/>:<ImagesSquare size={30}/>}<span>المعاينة غير متاحة من المنصة</span></div>}
    {ad.kind==='carousel' && images.length>0 ? <div className="ci-ad-thumbnails">{images.slice(0,3).map(url=><a key={url} href={url} target="_blank" rel="noopener noreferrer" title="فتح الصورة"><img src={url} loading="lazy" alt="صورة من المجموعة"/></a>)}</div>:null}
    {ad.kind==='video' && !ad.videoUrl && ad.thumbnailUrl ? <span className="ci-video-label"><FilmStrip size={15}/> معاينة الفيديو بصورة مصغّرة</span>:null}
  </div>;
}
export function CampaignAdsDetailsPanel({campaign,from,to}:{campaign:CampaignOption;from:string;to:string}) {
  const [result,setResult]=useState<CampaignAdDetailsPayload|null>(null);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  const [visibleCount,setVisibleCount]=useState(8);
  const [selectedGroupKey,setSelectedGroupKey]=useState('');
  const [linkState,setLinkState]=useState<IdeaLinksState|null>(null);
  const [selectedAds,setSelectedAds]=useState<string[]>([]);
  const [linkOpen,setLinkOpen]=useState(false);
  const [ideaSearch,setIdeaSearch]=useState('');
  const [ideas,setIdeas]=useState<Array<{id:string;name:string;taskNo:string;mediaKind:string}>>([]);
  const [ideaId,setIdeaId]=useState('');
  const [ideaLoading,setIdeaLoading]=useState(false);
  const [linkBusy,setLinkBusy]=useState(false);
  const [linkError,setLinkError]=useState('');
  const [linkMessage,setLinkMessage]=useState('');
  const linksQuery=new URLSearchParams({mode:'links',platform:campaign.platform||'',accountId:campaign.accountId||'',campaignId:campaign.campaignId||''}).toString();
  async function refreshLinks(){
    try{setLinkState(await marketingFetch<IdeaLinksState>(`/api/campaign-ad-links?${linksQuery}`));}
    catch{setLinkState({schemaReady:false,canEdit:false,links:[]});}
  }
  useEffect(()=>{
    setLinkState(null);setSelectedAds([]);setLinkOpen(false);setIdeaId('');setLinkError('');setLinkMessage('');
    if(!campaign.platform||!campaign.accountId||!campaign.campaignId)return;
    let active=true;
    void marketingFetch<IdeaLinksState>(`/api/campaign-ad-links?${linksQuery}`)
      .then(payload=>{if(active)setLinkState(payload)})
      .catch(()=>{if(active)setLinkState({schemaReady:false,canEdit:false,links:[]})});
    return ()=>{active=false};
  },[linksQuery,campaign.platform,campaign.accountId,campaign.campaignId]);
  useEffect(()=>{
    if(!linkOpen)return;
    const controller=new AbortController();
    setIdeaLoading(true);
    const timer=window.setTimeout(()=>{
      void marketingFetch<{ideas:Array<{id:string;name:string;taskNo:string;mediaKind:string}>}>(
        `/api/campaign-ad-links?${new URLSearchParams({mode:'ideas',search:ideaSearch}).toString()}`,{signal:controller.signal})
        .then(payload=>setIdeas(payload.ideas))
        .catch(()=>{if(!controller.signal.aborted)setLinkError('تعذر البحث عن الأفكار')})
        .finally(()=>{if(!controller.signal.aborted)setIdeaLoading(false)});
    },220);
    return ()=>{window.clearTimeout(timer);controller.abort()};
  },[linkOpen,ideaSearch]);
  async function updateLink(mode:'save'|'unlink',adIds:string[],replaceExisting=false){
    if(!adIds.length||linkBusy)return;
    setLinkError('');setLinkMessage('');setLinkBusy(true);
    try{
      const payload=await marketingFetch<{ok:true;message?:string;ideaName?:string}>('/api/campaign-ad-links',{
        method:'POST',body:JSON.stringify({mode,confirmed:true,replaceExisting,platform:campaign.platform,
          accountId:campaign.accountId,campaignId:campaign.campaignId,from,to,adIds,itemId:ideaId})});
      await refreshLinks();
      setLinkMessage(mode==='unlink'?'تم فك ربط الإعلان بالفكرة':`تم ربط ${adIds.length} إعلان بالفكرة: ${payload.ideaName||''}`);
      setSelectedAds([]);setLinkOpen(false);setIdeaId('');
    }catch(err){
      const message=err instanceof Error?err.message:'تعذر حفظ الربط';
      if(mode==='save'&&!replaceExisting&&message.includes('استبدال')&&window.confirm('الإعلان مرتبط بفكرة أخرى. هل تريد استبدال الربط القديم بالفكرة المختارة؟')){
        setLinkBusy(false);
        await updateLink('save',adIds,true);
        return;
      }
      setLinkError(message);
    }finally{setLinkBusy(false);}
  }
  const toggleAd=(id:string,checked:boolean)=>setSelectedAds(old=>checked?[...old.filter(x=>x!==id),id]:old.filter(x=>x!==id));
  useEffect(()=>{
    let live=true;
    setLoading(true);setError('');setResult(null);setVisibleCount(8);setSelectedGroupKey('');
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
    const map=new Map<string,{id:string;name:string;status:string;items:CampaignAdChoice[]}>();
    for(const group of result?.adGroups||[]){
      const key=group.groupId||`name:${group.groupName}`;
      if(!map.has(key))map.set(key,{id:group.groupId,name:group.groupName||'مجموعة إعلانية',status:group.status||'',items:[]});
    }
    for(const ad of groupCampaignAdChoices(result?.ads||[])){
      const key=ad.groupId||`name:${ad.groupName||'unknown'}`;
      if(!map.has(key))map.set(key,{id:ad.groupId,name:groupTitle(ad),status:'',items:[]});
      map.get(key)!.items.push(ad);
    }
    return [...map.values()].sort((a,b)=>a.name.localeCompare(b.name,'ar'));
  },[result]);
  const choices=useMemo(()=>groupCampaignAdChoices(result?.ads||[]),[result]);
  const linkedIdeas=useMemo(()=>{
    if(!(linkState?.links.length||linkState?.postLinks?.length) || !choices.length)return [];
    const linkedByAd=new Map<string,{itemId:string;ideaName:string;taskNo:string}>(linkState.links.map(link=>[link.adId,link]));
    // The post-level link is the strongest evidence. Never count the same ad
    // once via its post and again via an older, manual idea association.
    for(const post of linkState.postLinks||[])linkedByAd.set(post.adId,{...post,itemId:post.lineId});
    const groups=new Map<string,{id:string;name:string;taskNo:string;ads:number;spend:number|null;leads:number|null;impressions:number|null}>();
    const add=(total:number|null,value:number|null)=>total===null||value===null?null:total+value;
    for(const ad of choices){
      const link=linkedByAd.get(ad.adId);
      if(!link)continue;
      const row=groups.get(link.itemId)||{id:link.itemId,name:link.ideaName,taskNo:link.taskNo,ads:0,spend:0,leads:0,impressions:0};
      row.ads++;
      row.spend=add(row.spend,ad.spend);
      row.leads=add(row.leads,ad.leads);
      row.impressions=add(row.impressions,ad.impressions);
      groups.set(link.itemId,row);
    }
    return [...groups.values()].sort((a,b)=>(b.spend??-1)-(a.spend??-1));
  },[linkState,choices]);
  const linkedByAd=useMemo(()=>new Map((linkState?.links||[]).map(link=>[link.adId,link])),[linkState]);
  const postsByAd=useMemo(()=>new Map((linkState?.postLinks||[]).map(link=>[link.adId,link])),[linkState]);
  const spendTotal=result && !result.incomplete && result.ads.length>0 && result.ads.every(ad=>ad.spend!==null)
    ? result.ads.reduce((sum,ad)=>sum+(ad.spend||0),0):null;
  const groupKey=(group:{id:string;name:string})=>group.id||`name:${group.name}`;
  const filteredGroups=selectedGroupKey?groups.filter(group=>groupKey(group)===selectedGroupKey):groups;
  const filteredAdCount=filteredGroups.reduce((sum,group)=>sum+group.items.length,0);
  let remaining=visibleCount;
  const visibleGroups=filteredGroups.map(group=>{const items=group.items.slice(0,remaining);remaining=Math.max(0,remaining-items.length);return {...group,items,fullCount:group.items.length,allItems:group.items};}).filter(group=>group.items.length>0 || group.fullCount===0);
  return <section className="ci-campaign-ads" aria-label={`منتجات حملة ${campaign.name}`}>
    <div className="ci-campaign-ads-head"><div><h3>إعلانات ومنتجات الحملة: {campaign.name}</h3>
      <p>{platformText(campaign.platform||'')} · {campaign.accountName||campaign.accountId||'الحساب'} · بيانات الحساب الإعلاني الفعلية</p></div>
      {result?<span className="ci-ad-total">{groups.length} مجموعة · {choices.length} إعلان{choices.length!==result.ads.length?` · ${result.ads.length} نسخة`:''}</span>:null}
    </div>
    {loading?<div className="ci-ad-notice"><SpinnerGap size={20} className="spin"/> جاري تحميل إعلانات هذه الحملة فقط...</div>:null}
    {error?<div className="ci-error"><WarningCircle size={18}/> {error}</div>:null}
    {result? <>
      {linkState?.canEdit && linkState.schemaReady ? <div className="ci-link-toolbar">
        <strong>{selectedAds.length?`${selectedAds.length} إعلان مختار`:'اختر إعلانًا أو أكثر لربطه بالفكرة'}</strong>
        <button type="button" className="primary" disabled={!selectedAds.length} onClick={()=>{setLinkOpen(true);setLinkError('');setLinkMessage('')}}>ربط بالفكرة</button>
        {selectedAds.length?<button type="button" onClick={()=>setSelectedAds([])}>إلغاء التحديد</button>:null}
      </div>:null}
      {linkState && !linkState.schemaReady?<p className="ci-ad-warning">حفظ ربط الإعلانات يحتاج تفعيل جدول Marketing الجديد. عرض الإعلانات والتقارير يعمل كالمعتاد.</p>:null}
      {linkMessage?<p className="ci-link-success">{linkMessage}</p>:null}
      {linkError?<p className="ci-error">{linkError}</p>:null}
      {linkOpen?<div className="ci-link-editor" role="group" aria-label="ربط الإعلانات بالفكرة المعتمدة">
        <label>اختر الفكرة المعتمدة<input type="search" placeholder="ابحث باسم الفكرة أو رقم التكليف" value={ideaSearch} onChange={e=>setIdeaSearch(e.target.value)} autoFocus/></label>
        <div className="ci-idea-list" role="radiogroup" aria-label="الأفكار المعتمدة">
          {ideas.map(idea=><label key={idea.id} className={ideaId===idea.id?'chosen':''}>
            <input type="radio" checked={ideaId===idea.id} onChange={()=>setIdeaId(idea.id)}/>
            <span><strong>{idea.name}</strong><small>{idea.taskNo} · {idea.mediaKind==='video'?'فيديو':'صورة'}</small></span>
          </label>)}
          {ideaLoading?<p className="ci-muted">جاري البحث...</p>:!ideas.length?<p className="ci-muted">لا توجد أفكار معتمدة مطابقة.</p>:null}
        </div>
        <div className="ci-link-actions"><button type="button" className="primary" disabled={!ideaId||linkBusy} onClick={()=>void updateLink('save',selectedAds)}>{linkBusy?'جاري الحفظ':'تأكيد ربط الإعلانات'}</button>
          <button type="button" disabled={linkBusy} onClick={()=>setLinkOpen(false)}>إلغاء</button></div>
      </div>:null}
      <div className="ci-ad-summary"><span>عدد الإعلانات: <strong>{countText(choices.length)}</strong></span>
        <span>المجموع الموثق للإعلانات المعروضة: <strong>{moneyText(spendTotal)}</strong></span>
        <small>الفترة: {result.from} إلى {result.to} · المبلغ ليس بديلًا عن إجمالي الحملة الأساسي</small></div>
      {(result.warnings||[]).map((warn,index)=><p className="ci-ad-warning" key={`${warn}-${index}`}><WarningCircle size={16}/>{warn}</p>)}
      {linkedIdeas.length>0?<div className="ci-table-wrap ci-linked-summary"><table aria-label="نتائج الإعلانات المرتبطة بكل فكرة"><thead><tr><th>الفكرة المعتمدة</th><th>الإعلانات</th><th>الإنفاق</th><th>الليدات الإعلانية</th><th>الظهور</th></tr></thead><tbody>
        {linkedIdeas.map(idea=><tr key={idea.id}><td><strong>{idea.name}</strong><small>{idea.taskNo}</small></td><td>{countText(idea.ads)}</td><td>{moneyText(idea.spend)}</td><td>{countText(idea.leads)}</td><td>{countText(idea.impressions)}</td></tr>)}
      </tbody></table></div>:null}
      {!result.ads.length?<p className="ci-muted">لا توجد إعلانات قابلة للعرض من حساب هذه الحملة في الاتصال الحالي.</p>:null}
      {groups.length>0?<nav className="ci-adgroups-choices" aria-label="اختيار المجموعة الإعلانية داخل الحملة">
        <button type="button" aria-pressed={!selectedGroupKey} className={!selectedGroupKey?'is-selected':''}
          onClick={()=>{setSelectedGroupKey('');setVisibleCount(8)}}>كل المجموعات <small>{groups.length}</small></button>
        {groups.map(group=><button type="button" key={groupKey(group)} aria-pressed={selectedGroupKey===groupKey(group)}
          className={selectedGroupKey===groupKey(group)?'is-selected':''}
          onClick={()=>{setSelectedGroupKey(groupKey(group));setVisibleCount(8)}}>
          <span>{group.name}</span><small>{group.items.length} إعلان</small>
        </button>)}
      </nav>:null}
      {visibleGroups.map((group,index)=>{
        const sumMetric=(key:'spend'|'leads'|'impressions')=>group.allItems.length&&group.allItems.every(ad=>ad[key]!==null)
          ?group.allItems.reduce((sum,ad)=>sum+Number(ad[key]),0):null;
        return <div className="ci-ad-group" key={`${group.id||group.name}-${index}`}>
        <header className="ci-ad-group-head">
          <div><h4>{group.name}</h4><small>{group.id?`معرّف المجموعة: ${group.id}`:'معرّف المجموعة غير متاح'} · {group.fullCount} إعلان</small></div>
          <div className="ci-ad-group-metrics"><span>الصرف <b>{moneyText(sumMetric('spend'))}</b></span><span>الليدات <b>{countText(sumMetric('leads'))}</b></span><span>الظهور <b>{countText(sumMetric('impressions'))}</b></span></div>
        </header>
        {group.items.length?<div className="ci-ad-list">{group.items.map(ad=><article className="ci-ad-item" key={ad.adId}>
          {linkState?.canEdit && linkState.schemaReady ? <label className="ci-ad-select" title="تحديد الإعلان للربط بالفكرة"><input type="checkbox"
            checked={selectedAds.includes(ad.adId)} onChange={event=>toggleAd(ad.adId,event.target.checked)}/><span>تحديد</span></label>:null}
          <AdPreview ad={ad}/>
          <div className="ci-ad-main">
            <div className="ci-ad-title"><strong>{ad.name}</strong><span>{formatLabel(ad.kind)}</span>{ad.variantCount>1?<span>{ad.variantCount} نسخ إعلانية</span>:null}</div>
            {postsByAd.has(ad.adId)?<div className="ci-ad-linked"><span>بوست MZJ المرتبط: <strong>{postsByAd.get(ad.adId)?.ideaName}</strong> · {postsByAd.get(ad.adId)?.taskNo}</span><small>معرّف الكرييتيف: {postsByAd.get(ad.adId)?.creativeId||ad.creativeId||'غير متاح'}</small></div>:null}
            {!postsByAd.has(ad.adId)&&linkedByAd.has(ad.adId) ? <div className="ci-ad-linked">
              <span>الفكرة: {linkedByAd.get(ad.adId)?.ideaName}</span>
              {linkState?.canEdit?<button type="button" disabled={linkBusy} onClick={()=>{
                if(window.confirm('فك الربط بين هذا الإعلان والفكرة؟ لن يتأثر الإعلان أو بيانات العملاء.'))void updateLink('unlink',[ad.adId]);
              }}>فك الربط</button>:null}
            </div>:null}
            {ad.status?<div className="ci-ad-ids">الحالة: {ad.status}</div>:null}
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
        </article>)}</div>:<p className="ci-muted ci-ad-group-empty">لا توجد إعلانات راجعة لهذه المجموعة ضمن الفترة المختارة.</p>}
      </div>})}
      {filteredAdCount>visibleCount?<button type="button" className="ci-more-ads" onClick={()=>setVisibleCount(n=>n+8)}>عرض المزيد من الإعلانات ({filteredAdCount-visibleCount} متبقي)</button>:null}
    </>:null}
  </section>;
}
