import {useEffect,useMemo,useRef,useState} from 'react';
import {CaretDown,Check,CheckCircle, MagnifyingGlass, X} from '@phosphor-icons/react';
import {platformText,type CampaignOption} from './campaignInsightsTypes';

/** One lightweight campaign selector for the existing reports, not another report API.
 * Filter and paginate in-memory; the server remains the authority on campaign IDs. */
export function CampaignMultiPicker({options,selected,onChange,loading}:{
  options:CampaignOption[]; selected:string[]; onChange:(ids:string[])=>void;loading:boolean;
}) {
  const [open,setOpen]=useState(false);
  const [platform,setPlatform]=useState('all');
  const [account,setAccount]=useState('all');
  const [search,setSearch]=useState('');
  const [visibleLimit,setVisibleLimit]=useState(25);
  const panel=useRef<HTMLDivElement>(null);
  const chosen=new Set(selected);
  const byId=useMemo(()=>new Map(options.map(option=>[option.id,option])),[options]);
  const platforms=useMemo(()=>['all',...new Set(options.map(option=>option.platform||'').filter(Boolean))], [options]);
  const accounts=useMemo(()=>options.filter(option=>platform==='all'||option.platform===platform)
    .reduce<Array<{id:string;name:string}>>((result,option)=>{
      const id=`${option.platform||''}:${option.accountId||''}`;
      if(!result.some(value=>value.id===id))result.push({id,name:option.accountName||'حساب إعلاني'});
      return result;
    },[]),[options,platform]);
  const visible=useMemo(()=>{
    const term=search.trim().toLocaleLowerCase('ar');
    return options.filter(option=>{
      if(platform!=='all'&&option.platform!==platform)return false;
      if(account!=='all'&&`${option.platform||''}:${option.accountId||''}`!==account)return false;
      return !term||`${option.name} ${option.accountName||''} ${platformText(option.platform||'')}`.toLocaleLowerCase('ar').includes(term);
    }).sort((a,b)=>{
      const dateOrder=String(b.from||'').localeCompare(String(a.from||''));
      return dateOrder||a.name.localeCompare(b.name,'ar');
    });
  },[options,platform,account,search]);
  useEffect(()=>{setVisibleLimit(25)},[platform,account,search]);
  useEffect(()=>{
    if(!open)return;
    const close=(e:PointerEvent)=>{if(panel.current&&!panel.current.contains(e.target as Node))setOpen(false)};
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')setOpen(false)};
    document.addEventListener('pointerdown',close);
    document.addEventListener('keydown',escape);
    return ()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',escape)};
  },[open]);
  const toggle=(id:string,checked:boolean)=>onChange(checked
    ? [...selected.filter(value=>value!==id),id].slice(0,30)
    : selected.filter(value=>value!==id));
  const takeVisible=()=>onChange([...new Set([...selected,...visible.slice(0,visibleLimit).map(x=>x.id)])].slice(0,30));
  return <div className="ci-campaign-picker" ref={panel}>
    <label htmlFor="ci-campaign-select-button">الحملات الإعلانية</label>
    <button id="ci-campaign-select-button" type="button" className="ci-campaign-picker-trigger" aria-expanded={open}
      aria-controls="ci-campaign-select-popup" onClick={()=>setOpen(value=>!value)}>
      <span>{selected.length?`${selected.length} حملة مختارة`:'اختر الحملة بالاسم'}</span>
      <CaretDown size={16}/>
    </button>
    {selected.length>0?<div className="ci-campaign-selected" aria-label="الحملات المختارة">
      {selected.slice(0,4).map(id=><span key={id} title={byId.get(id)?.name||id}>{byId.get(id)?.name||'حملة'}
        <button type="button" title="إلغاء اختيار الحملة" aria-label={`إلغاء اختيار ${byId.get(id)?.name||'الحملة'}`}
          onClick={()=>toggle(id,false)}><X size={12}/></button></span>)}
      {selected.length>4?<span>+{selected.length-4}</span>:null}
      <button type="button" className="ci-clear-campaigns" onClick={()=>onChange([])}>مسح الاختيار</button>
    </div>:null}
    {open?<div id="ci-campaign-select-popup" className="ci-campaign-picker-popup" role="group" aria-label="اختيار حملات الإعلانات">
      <div className="ci-campaign-platforms" role="group" aria-label="المنصة">
        {platforms.map(code=><button key={code} type="button" aria-pressed={platform===code}
          className={platform===code?'active':''} onClick={()=>{setPlatform(code);setAccount('all')}}>
          {code==='all'?'الكل':platformText(code)}
          <small>{code==='all'?options.length:options.filter(item=>item.platform===code).length}</small>
        </button>)}
      </div>
      <div className="ci-campaign-search-line">
        <label className="ci-searchbox"><MagnifyingGlass size={18}/><input autoFocus type="search" value={search}
          onChange={event=>setSearch(event.target.value)} placeholder="ابحث باسم الحملة..." aria-label="البحث عن حملة" /></label>
        {accounts.length>1?<select value={account} onChange={event=>setAccount(event.target.value)} aria-label="تصفية الحساب الإعلاني">
          <option value="all">كل الحسابات</option>{accounts.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
        </select>:null}
      </div>
      <div className="ci-picker-results-header"><span>{loading?'جاري تحديث الحملات...':`${visible.length} حملة`}</span>
        <button type="button" disabled={!visible.length || selected.length>=30} onClick={takeVisible}><CheckCircle size={15}/> تحديد الظاهر (30 كحد أقصى)</button>
      </div>
      <div className="ci-campaign-results" role="group" aria-label="نتائج البحث">
        {visible.slice(0,visibleLimit).map(option=><label className="ci-campaign-choice" key={option.id}>
          <input type="checkbox" checked={chosen.has(option.id)} disabled={!chosen.has(option.id)&&selected.length>=30}
            onChange={event=>toggle(option.id,event.target.checked)}/>
          <span className="ci-campaign-choice-name"><strong>{option.name}</strong>
            <small>{platformText(option.platform||'')} · {option.accountName||'الحساب الإعلاني'}{option.from?` · ${option.from.slice(0,10)}`:''}</small></span>
          {chosen.has(option.id)?<Check size={15} weight="bold"/>:null}
        </label>)}
        {!visible.length?<p className="ci-muted">لا توجد حملات تطابق البحث. جرّب منصة أخرى أو غيّر كلمة البحث.</p>:null}
      </div>
      {visible.length>visibleLimit?<button type="button" className="ci-more-campaigns" onClick={()=>setVisibleLimit(limit=>limit+25)}>
        عرض {Math.min(25,visible.length-visibleLimit)} حملة إضافية
      </button>:null}
      <div className="ci-campaign-picker-bottom"><small>اختر بالاسم؛ المعرّفات محفوظة تلقائيًا.</small>
        <button type="button" className="primary" onClick={()=>setOpen(false)}>تم الاختيار</button></div>
    </div>:null}
  </div>;
}
