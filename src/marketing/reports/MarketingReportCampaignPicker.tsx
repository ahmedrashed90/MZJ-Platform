import { useEffect, useMemo, useRef, useState } from 'react';
import { CaretDown, CheckCircle, MagnifyingGlass, X } from '@phosphor-icons/react';
import type { ReportSelection } from '../../../shared/marketing-unified-report';

type Props = { options:ReportSelection[]; value:string; onChange:(id:string)=>void; loading:boolean; disabled:boolean; optionLabel:(selection:ReportSelection)=>string };
export function MarketingReportCampaignPicker({options,value,onChange,loading,disabled,optionLabel}:Props){
  const [open,setOpen]=useState(false),[search,setSearch]=useState('');
  const panel=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null);
  const selected=options.find(o=>o.id===value);
  const visible=useMemo(()=>options.filter(o=>`${o.name} ${o.detail}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())),[options,search]);
  useEffect(()=>{
    if(!open)return;
    const close=(event:PointerEvent)=>{if(panel.current&&!panel.current.contains(event.target as Node))setOpen(false);};
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){setOpen(false);trigger.current?.focus();}};
    document.addEventListener('pointerdown',close);document.addEventListener('keydown',escape);
    return()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',escape);};
  },[open]);
  useEffect(()=>{if(disabled)setOpen(false);},[disabled]);
  return <div className="mr-campaign-picker" ref={panel}>
    <label htmlFor="mr-campaign-picker-trigger">الحملة الإعلانية</label>
    <div className="mr-campaign-control">
      <button ref={trigger} type="button" id="mr-campaign-picker-trigger" className="mr-campaign-picker-trigger" disabled={disabled} aria-expanded={open} aria-controls="mr-campaign-picker-popup" onClick={()=>{setSearch('');setOpen(v=>!v);}}>
        <span className="mr-campaign-picker-trigger-content"><strong dir="auto">{selected?optionLabel(selected):loading?'جاري تحميل الحملات…':'اختر الحملة المعتمدة'}</strong><small>{selected?selected.detail:`${options.length} حملة معتمدة`}</small></span><CaretDown size={16}/>
      </button>
      {selected&&<button type="button" className="mr-campaign-clear" aria-label="مسح الاختيار" title="مسح الاختيار" onClick={()=>{setOpen(false);onChange('');}} disabled={disabled}><X size={18}/></button>}
    </div>
    {open&&<div id="mr-campaign-picker-popup" className="mr-campaign-picker-popup" role="group" aria-label="الحملات المعتمدة">
      <div className="mr-campaign-picker-top"><label className="mr-campaign-search"><MagnifyingGlass size={17}/><input autoFocus type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="ابحث باسم الحملة" aria-label="ابحث باسم الحملة"/></label><span className="mr-campaign-picker-stats"><strong>{visible.length}</strong><small>حملة</small></span></div>
      <div className="mr-campaign-groups"><div className="mr-campaign-group-list">{visible.length?visible.map(o=><button key={o.id} type="button" className={`mr-campaign-option${o.id===value?' active':''}`} aria-pressed={o.id===value} onClick={()=>{setOpen(false);setSearch('');onChange(o.id);trigger.current?.focus();}}><span className="mr-campaign-option-text"><strong dir="auto">{optionLabel(o)}</strong><small>{o.detail}</small></span>{o.id===value&&<CheckCircle size={18}/>}</button>):<p className="mr-campaign-empty">لا توجد حملات مطابقة.</p>}</div></div>
    </div>}
  </div>;
}
