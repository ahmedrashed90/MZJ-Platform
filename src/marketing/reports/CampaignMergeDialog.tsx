import { useState } from 'react';
import { EyeSlash, MagnifyingGlass, X } from '@phosphor-icons/react';
import { marketingFetch } from '../api';
import { REPORT_PROVIDERS, primaryReportPlans, validateReportMerge, type ApprovedReportPlan, type ReportMerge } from '../../../shared/marketing-unified-report';
import type { PublishCatalogCampaign } from '../../../shared/publish-campaign-catalog';
import { isCampaignExcluded, type CampaignExclusion } from '../../../shared/campaign-exclusions';
import { ExcludedCampaigns, saveCampaignExclusions, type ExclusionInput } from '../components/CampaignExclusions';

export const REPORTS_API = '/api/marketing/unified-reports';
export const providerNames:Record<string,string>={meta:'Meta',tiktok:'TikTok',snapchat:'Snapchat',google:'Google Ads',x:'X',linkedin:'LinkedIn'};
export function campaignOptionName(c:PublishCatalogCampaign,options:PublishCatalogCampaign[]){
  return options.some(o=>o.key!==c.key&&o.campaignName===c.campaignName&&o.platform===c.platform)?`${c.campaignName} · ${c.accountName} (${c.campaignId})`:c.campaignName;
}
const asExclusion=(c:PublishCatalogCampaign):ExclusionInput=>({provider:c.platform,accountId:c.accountId,campaignId:c.campaignId,campaignName:c.campaignName,accountName:c.accountName});
export function CampaignMergeDialog({catalog,exclusions=[],plans,merges,existing,initialPlanId,onClose,onSaved,onExclusionsChanged}:{catalog:PublishCatalogCampaign[];exclusions:CampaignExclusion[];plans:ApprovedReportPlan[];merges:ReportMerge[];existing:ReportMerge|null;initialPlanId?:string;onClose:()=>void;onSaved:(id:string)=>void;onExclusionsChanged:()=>Promise<void>}){
  const [primary,setPrimary]=useState(existing?.planId||initialPlanId||'');
  const [members,setMembers]=useState<string[]>(existing?.memberKeys||[]);
  const [search,setSearch]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const current=merges.find(m=>m.planId===primary),primaryPlan=plans.find(p=>p.id===primary);
  const occupied=new Set(merges.filter(m=>m.planId&&m.id!==current?.id).flatMap(m=>m.memberKeys));
  const available=catalog.filter(c=>!occupied.has(c.key));
  const legacy=merges.filter(m=>!m.planId);
  // Merged (even in a saved legacy merge) and excluded campaigns are not offered again, unless already ticked here.
  const legacyTaken=new Set(legacy.flatMap(g=>g.memberKeys));
  const visible=available.filter(c=>members.includes(c.key)||(!legacyTaken.has(c.key)&&!isCampaignExcluded(exclusions,c.platform,c.accountId,c.campaignId)));
  const selectablePlans=primaryReportPlans(plans.filter(p=>!merges.some(m=>m.planId===p.id)||p.id===primary));
  const term=search.trim().toLocaleLowerCase();
  const rank=(c:PublishCatalogCampaign)=>REPORT_PROVIDERS.indexOf(c.platform as typeof REPORT_PROVIDERS[number]);
  const shown=visible.filter(c=>!term||`${c.campaignName} ${c.accountName}`.toLocaleLowerCase().includes(term))
    .sort((a,b)=>rank(a)-rank(b)||String(a.accountName||'').localeCompare(String(b.accountName||''),'ar')||String(b.startDate||'').localeCompare(String(a.startDate||''))||String(a.campaignName||'').localeCompare(String(b.campaignName||''),'ar'));
  const accounts=[...new Map(shown.map(c=>[`${c.platform}:${c.accountId}`,c])).values()];
  function toggle(key:string){setError('');setMembers(old=>old.includes(key)?old.filter(k=>k!==key):[...old,key]);}
  function adopt(group:ReportMerge){setError('');setMembers(old=>group.memberKeys.every(k=>old.includes(k))?old.filter(k=>!group.memberKeys.includes(k)):[...new Set([...old,...group.memberKeys])]);}
  async function setExcluded(items:ExclusionInput[],excluded:boolean){setBusy(true);setError('');try{await saveCampaignExclusions(items,excluded);await onExclusionsChanged();}catch(e){setError(e instanceof Error?e.message:'تعذر حفظ الاستبعاد');}finally{setBusy(false);}}
  async function save(){setBusy(true);setError('');try{
    validateReportMerge(primaryPlan,members,available,merges,current?.id||'');
    const saved=await marketingFetch<{planId:string}>(REPORTS_API,{method:'POST',body:JSON.stringify({action:'save_merge',id:current?.id||'',planId:primary,memberKeys:members})});onSaved(`plan:${saved.planId}`);
  }catch(e){setError(e instanceof Error?e.message:'تعذر حفظ الدمج');}finally{setBusy(false);}}
  async function remove(){if(!current||!window.confirm('فك ارتباط الحملة المعتمدة؟ سيظل الدمج السابق وروابط CRM محفوظين لإعادة الربط.'))return;setBusy(true);setError('');try{await marketingFetch(REPORTS_API,{method:'POST',body:JSON.stringify({action:'delete_merge',id:current.id})});onSaved(`plan:${primary}`);}catch(e){setError(e instanceof Error?e.message:'تعذر فك الدمج');}finally{setBusy(false);}}
  return <div className="mr-overlay mr-overlay-full" onClick={busy?undefined:onClose}><section className="mr-merge" role="dialog" aria-modal="true" aria-labelledby="mr-merge-title" onClick={e=>e.stopPropagation()}>
    <header className="mr-merge-head"><div><h2 id="mr-merge-title">{current?'تعديل الدمج':'دمج الحملات'}</h2><p>اربط الحملة المعتمدة بحملاتها الإعلانية لتظهر أرقامها في تقرير واحد.</p></div><button type="button" className="mr-close" aria-label="إغلاق" disabled={busy} onClick={onClose}><X size={19}/></button></header>
    <div className="mr-merge-body">
      <label className="mr-primary-field"><span>الحملة المعتمدة</span><select value={primary} disabled={busy||!!existing?.planId} onChange={e=>{const id=e.target.value;setPrimary(id);setMembers(merges.find(m=>m.planId===id)?.memberKeys||[]);setError('');}}><option value="">اختر الحملة الأساسية</option>{selectablePlans.map(p=><option value={p.id} key={p.id}>{p.name} · {p.from||'—'} — {p.to||'—'}</option>)}</select>{primaryPlan&&<small>فترة التمويل: {primaryPlan.from||'—'} — {primaryPlan.to||'—'}</small>}</label>
      {legacy.length>0&&<details className="mr-note"><summary>الدمجات السابقة المحفوظة ({legacy.length})</summary><p>اختر الدمج السابق كاملًا لنقل ارتباطاته إلى الحملة الأساسية دون إعادة ربط العملاء.</p><div className="mr-legacy-groups">{legacy.map(g=><button type="button" key={g.id} disabled={busy||!primary||g.memberKeys.some(k=>!available.some(c=>c.key===k))} aria-pressed={g.memberKeys.every(k=>members.includes(k))} onClick={()=>adopt(g)}>{g.name} · {g.memberKeys.length} حملة {g.memberKeys.every(k=>members.includes(k))?'✓':''}</button>)}</div></details>}
      <label className="mr-merge-find"><MagnifyingGlass size={16}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="ابحث باسم الحملة أو الحساب" aria-label="بحث في الحملات الإعلانية"/></label>
      <div className="mr-merge-accounts">{accounts.length?accounts.map(account=>{
        const rows=shown.filter(c=>c.platform===account.platform&&c.accountId===account.accountId),keys=rows.map(c=>c.key);
        const all=keys.every(k=>members.includes(k));
        return <section className="mr-account" data-platform={account.platform} key={`${account.platform}:${account.accountId}`}>
          <header><div><em>{providerNames[account.platform]}</em><strong dir="auto">{account.accountName}</strong><small>{rows.length} حملة</small></div>
            <button type="button" disabled={busy||!primary} onClick={()=>setMembers(old=>all?old.filter(k=>!keys.includes(k)):[...new Set([...old,...keys])])}>{all?'إلغاء التحديد':'تحديد الكل'}</button></header>
          <div className="mr-account-list">{rows.map(c=><div className={`mr-account-row${members.includes(c.key)?' is-picked':''}`} key={c.key}>
            <label><input type="checkbox" checked={members.includes(c.key)} disabled={busy||!primary} onChange={()=>toggle(c.key)}/><span><strong dir="auto">{campaignOptionName(c,available)}</strong>{c.startDate&&<small>بدأت {c.startDate}{c.endDate?` · حتى ${c.endDate}`:''}</small>}</span></label>
            {!members.includes(c.key)&&<button type="button" className="mr-exclude" aria-label={`استبعاد ${c.campaignName}`} disabled={busy} onClick={()=>void setExcluded([asExclusion(c)],true)}><EyeSlash size={14}/> استبعاد</button>}
          </div>)}</div>
        </section>;
      }):<p className="mr-merge-empty">{term?'لا توجد حملات مطابقة.':'لا توجد حملات جديدة متاحة للدمج.'}</p>}</div>
      <ExcludedCampaigns items={exclusions} busy={busy} canEdit providerLabels={providerNames} onRestore={item=>void setExcluded([item],false)}/>
      {members.some(k=>!available.some(c=>c.key===k))&&<p className="mr-alert">بعض الحملات السابقة غير متاحة في مرجع النشر المباشر. لن تُحذف تلقائيًا؛ استعد المزامنة أولًا.</p>}
      {error&&<p className="mr-alert" role="alert">{error}</p>}
    </div>
    <footer className="mr-merge-foot">
      <span><b>{members.length}</b> حملة إعلانية مختارة{!primary&&' · اختر الحملة المعتمدة أولًا'}</span>{current&&<button type="button" disabled={busy} onClick={()=>void remove()}>فك الدمج</button>}<button type="button" disabled={busy} onClick={onClose}>إلغاء</button><button type="button" className="mr-primary" disabled={busy||!primary||!members.length} onClick={()=>void save()}>{busy?'جاري الحفظ…':'حفظ الدمج'}</button>
    </footer>
  </section></div>;
}
