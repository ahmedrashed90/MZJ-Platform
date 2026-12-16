import { useState } from 'react';
import { MagnifyingGlass, X } from '@phosphor-icons/react';
import { marketingFetch } from '../api';
import { REPORT_PROVIDERS, primaryReportPlans, validateReportMerge, type ApprovedReportPlan, type ReportMerge } from '../../../shared/marketing-unified-report';
import type { PublishCatalogCampaign } from '../../../shared/publish-campaign-catalog';

export const REPORTS_API = '/api/marketing/unified-reports';
export const providerNames:Record<string,string>={meta:'Meta',tiktok:'TikTok',snapchat:'Snapchat',google:'Google Ads',x:'X',linkedin:'LinkedIn'};
export function campaignOptionName(c:PublishCatalogCampaign,options:PublishCatalogCampaign[]){
  return options.some(o=>o.key!==c.key&&o.campaignName===c.campaignName&&o.platform===c.platform)?`${c.campaignName} · ${c.accountName} (${c.campaignId})`:c.campaignName;
}
export function CampaignMergeDialog({catalog,plans,merges,existing,initialPlanId,onClose,onSaved}:{catalog:PublishCatalogCampaign[];plans:ApprovedReportPlan[];merges:ReportMerge[];existing:ReportMerge|null;initialPlanId?:string;onClose:()=>void;onSaved:(id:string)=>void}){
  const [primary,setPrimary]=useState(existing?.planId||initialPlanId||'');
  const [members,setMembers]=useState<string[]>(existing?.memberKeys||[]);
  const [search,setSearch]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const current=merges.find(m=>m.planId===primary),primaryPlan=plans.find(p=>p.id===primary);
  const occupied=new Set(merges.filter(m=>m.planId&&m.id!==current?.id).flatMap(m=>m.memberKeys));
  const available=catalog.filter(c=>!occupied.has(c.key));
  const legacy=merges.filter(m=>!m.planId);
  // Campaigns already merged earlier (even in a saved legacy merge) are not offered again; they return only through «adopt» or if already ticked here.
  const legacyTaken=new Set(legacy.flatMap(g=>g.memberKeys));
  const visible=available.filter(c=>!legacyTaken.has(c.key)||members.includes(c.key));
  const selectablePlans=primaryReportPlans(plans.filter(p=>!merges.some(m=>m.planId===p.id)||p.id===primary));
  function toggle(key:string){setError('');setMembers(old=>old.includes(key)?old.filter(k=>k!==key):[...old,key]);}
  function adopt(group:ReportMerge){setError('');setMembers(old=>group.memberKeys.every(k=>old.includes(k))?old.filter(k=>!group.memberKeys.includes(k)):[...new Set([...old,...group.memberKeys])]);}
  async function save(){setBusy(true);setError('');try{
    validateReportMerge(primaryPlan,members,available,merges,current?.id||'');
    const saved=await marketingFetch<{planId:string}>(REPORTS_API,{method:'POST',body:JSON.stringify({action:'save_merge',id:current?.id||'',planId:primary,memberKeys:members})});onSaved(`plan:${saved.planId}`);
  }catch(e){setError(e instanceof Error?e.message:'تعذر حفظ الدمج');}finally{setBusy(false);}}
  async function remove(){if(!current||!window.confirm('فك ارتباط الحملة المعتمدة؟ سيظل الدمج السابق وروابط CRM محفوظين لإعادة الربط.'))return;setBusy(true);setError('');try{await marketingFetch(REPORTS_API,{method:'POST',body:JSON.stringify({action:'delete_merge',id:current.id})});onSaved(`plan:${primary}`);}catch(e){setError(e instanceof Error?e.message:'تعذر فك الدمج');}finally{setBusy(false);}}
  return <div className="mr-overlay" onClick={busy?undefined:onClose}><section className="mr-dialog mr-approved-merge" role="dialog" aria-modal="true" aria-labelledby="mr-merge-title" onClick={e=>e.stopPropagation()}>
    <header><h2 id="mr-merge-title">{current?'تعديل الدمج':'دمج الحملات'}</h2><button type="button" className="mr-close" aria-label="إغلاق" disabled={busy} onClick={onClose}><X size={19}/></button></header>
    <label className="mr-primary-field"><span>الحملة الأساسية — الحملات المعتمدة</span><select value={primary} disabled={busy||!!existing?.planId} onChange={e=>{const id=e.target.value;setPrimary(id);setMembers(merges.find(m=>m.planId===id)?.memberKeys||[]);setError('');}}><option value="">اختر الحملة الأساسية</option>{selectablePlans.map(p=><option value={p.id} key={p.id}>{p.name} · {p.from||'—'} — {p.to||'—'}</option>)}</select>{primaryPlan&&<small>فترة التمويل: {primaryPlan.from||'—'} — {primaryPlan.to||'—'}</small>}</label>
    {legacy.length>0&&<details className="mr-note"><summary>الدمجات السابقة المحفوظة ({legacy.length})</summary><p>اختر الدمج السابق كاملًا لنقل ارتباطاته إلى الحملة الأساسية دون إعادة ربط العملاء.</p><div className="mr-legacy-groups">{legacy.map(g=><button type="button" key={g.id} disabled={busy||!primary||g.memberKeys.some(k=>!available.some(c=>c.key===k))} aria-pressed={g.memberKeys.every(k=>members.includes(k))} onClick={()=>adopt(g)}>{g.name} · {g.memberKeys.length} حملة {g.memberKeys.every(k=>members.includes(k))?'✓':''}</button>)}</div></details>}
    <label className="mr-merge-search"><span><MagnifyingGlass size={15}/> بحث في الحملات الإعلانية</span><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="اسم الحملة أو الحساب"/></label>
    <div className="mr-provider-grid">{REPORT_PROVIDERS.map(provider=>{
      const choices=visible.filter(c=>c.platform===provider&&(`${c.campaignName} ${c.accountName}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())||members.includes(c.key)));
      return <section key={provider} className="mr-provider-field" data-platform={provider}><header><strong>{providerNames[provider]}</strong><small>{available.filter(c=>c.platform===provider&&members.includes(c.key)).length} محددة</small></header><div className="mr-merge-choices">{choices.length?choices.map(c=><label key={c.key} className="mr-merge-choice"><input type="checkbox" checked={members.includes(c.key)} disabled={busy||!primary} onChange={()=>toggle(c.key)}/><span><strong dir="auto">{campaignOptionName(c,available)}</strong><small dir="auto">{c.accountName}</small></span></label>):<p className="mr-dialog-hint">لا توجد حملات متاحة.</p>}</div></section>;
    })}</div>
    {members.some(k=>!available.some(c=>c.key===k))&&<p className="mr-alert">بعض الحملات السابقة غير متاحة في مرجع النشر المباشر. لن تُحذف تلقائيًا؛ استعد المزامنة أولًا.</p>}
    {error&&<p className="mr-alert" role="alert">{error}</p>}
    <footer><span className="mr-dialog-hint" style={{marginInlineEnd:'auto'}}>{members.length} حملة إعلانية مختارة</span>{current&&<button type="button" disabled={busy} onClick={()=>void remove()}>فك الدمج</button>}<button type="button" disabled={busy} onClick={onClose}>إلغاء</button><button type="button" className="mr-primary" disabled={busy||!primary||!members.length} onClick={()=>void save()}>{busy?'جاري الحفظ…':'حفظ الدمج'}</button></footer>
  </section></div>;
}
