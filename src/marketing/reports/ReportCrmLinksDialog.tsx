import { useEffect, useState } from 'react';
import { X } from '@phosphor-icons/react';
import { marketingFetch, marketingQuery } from '../api';
import { reportPlatformLabels, type ReportMerge } from '../../../shared/marketing-unified-report';
import { legacyAliasKey, legacySourcePlatform, legacySourceProvider, type LegacyCrmLink, type LegacyCrmLinksPayload } from '../../../shared/marketing-report-crm-links';
import type { PublishCatalogCampaign } from '../../../shared/publish-campaign-catalog';
import { REPORTS_API } from './CampaignMergeDialog';

const platforms=['facebook','instagram','meta','tiktok','snapchat','google','youtube'];
export function ReportCrmLinksDialog({ merge, catalog, onClose, onSaved }: { merge:ReportMerge; catalog:PublishCatalogCampaign[]; onClose:()=>void; onSaved:()=>void }) {
  const target=`merge:${merge.id}`;
  const members=catalog.filter(c=>merge.memberKeys.includes(c.key));
  const [data,setData]=useState<LegacyCrmLinksPayload|null>(null);
  const [links,setLinks]=useState<LegacyCrmLink[]>([]);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [search,setSearch]=useState('');
  useEffect(()=>{let alive=true;setLoading(true);setError('');
    marketingFetch<LegacyCrmLinksPayload>(REPORTS_API+marketingQuery({mode:'crm_links',target})).then(result=>{if(alive){setData(result);setLinks(result.links);}}).catch(e=>{if(alive)setError(e instanceof Error?e.message:'تعذر تحميل أسماء حملات CRM');}).finally(()=>{if(alive)setLoading(false);});
    return ()=>{alive=false;};
  },[target]);
  const aliasId=(l:LegacyCrmLink)=>legacyAliasKey(l.sourceKey,l.campaignName);
  const selected=new Set(links.map(aliasId));
  async function save(){setBusy(true);setError('');try{
    await marketingFetch(REPORTS_API,{method:'POST',body:JSON.stringify({action:'save_crm_links',target,links})});onSaved();
  }catch(e){setError(e instanceof Error?e.message:'تعذر حفظ الربط');}finally{setBusy(false);}}
  return <div className="mr-overlay" onClick={busy?undefined:onClose}>
    <section className="mr-dialog mr-crm-dialog" role="dialog" aria-modal="true" aria-labelledby="mr-crm-links-title" onClick={e=>e.stopPropagation()}>
      <header><h2 id="mr-crm-links-title">ربط الحملات بـ CRM</h2><button type="button" className="mr-close" aria-label="إغلاق" disabled={busy} onClick={onClose}><X size={19}/></button></header>
      <div className="mr-primary-field"><small>الحملة المدمجة</small><h3 dir="auto">{merge.name}</h3></div>
      <p className="mr-dialog-hint">اختر أسماء الحملات القديمة كما هي في CRM لكل مصدر (من 1 نوفمبر 2026 حتى تفعيل التتبع). الربط للتقارير فقط، ولا يغيّر سجلات العملاء أو ينسبهم إلى إعلانات بالتخمين.</p>
      {loading&&<p role="status" className="mr-progress">جاري تحميل أسماء الحملات من CRM…</p>}
      {data&&!data.ready&&<p className="mr-alert">تهيئة الربط أو تفعيل التتبع غير مكتمل. نفّذ ملف SQL الخاص بربط التقارير.</p>}
      {data?.ready&&<><label><span>بحث باسم حملة CRM أو المصدر</span><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="بحث في الحملات القديمة"/></label>
      <div className="mr-provider-grid">{platforms.map(platform=>{
        const member=members.find(c=>c.platform===legacySourceProvider(platform));if(!member)return null;
        const options=data.options.filter(o=>o.platform===platform);
        const visible=options.filter(o=>`${o.campaignName} ${o.sourceName}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
        const saved=links.filter(l=>l.campaignKey===member.key&&legacySourcePlatform(l.sourceKey)===platform);
        return <div key={platform} className="mr-provider-field mr-crm-field" data-platform={platform}>
          <label><span>{reportPlatformLabels[platform]} <small>{saved.length} مرتبط</small></span><small className="mr-crm-member" title={member.campaignName}>{member.campaignName}</small>
          <select value="" disabled={busy||!visible.some(o=>!o.occupied&&!selected.has(legacyAliasKey(o.sourceKey,o.campaignName)))} onChange={e=>{const option=visible.find(o=>legacyAliasKey(o.sourceKey,o.campaignName)===e.target.value);if(option&&!option.occupied&&!selected.has(e.target.value))setLinks(old=>[...old,{campaignKey:member.key,sourceKey:option.sourceKey,campaignName:option.campaignName}]);}}>
            <option value="">{visible.length?'اختر اسم الحملة في CRM':'لا توجد أسماء متاحة'}</option>
            {visible.map(o=><option key={legacyAliasKey(o.sourceKey,o.campaignName)} value={legacyAliasKey(o.sourceKey,o.campaignName)} disabled={o.occupied||selected.has(legacyAliasKey(o.sourceKey,o.campaignName))}>{o.campaignName} — {o.sourceName||o.sourceKey} ({o.customers} عميل){o.occupied?' · مرتبط بتقرير آخر':''}</option>)}
          </select></label>
          {saved.map(l=>{const o=options.find(o=>legacyAliasKey(o.sourceKey,o.campaignName)===aliasId(l));return <div key={aliasId(l)} className="mr-crm-chip"><div><strong dir="auto" title={l.campaignName}>{l.campaignName}</strong><small>{o?.sourceName||l.sourceKey} · {o?.customers??0} عميل</small></div><button type="button" disabled={busy} aria-label={`إزالة ${l.campaignName}`} onClick={()=>setLinks(old=>old.filter(x=>aliasId(x)!==aliasId(l)))}><X size={14}/></button></div>;})}
        </div>;
      })}</div><p className="mr-dialog-hint">{links.length} ارتباط · العملاء بعد تفعيل التتبع يُحسبون تلقائيًا بالمعرفات الموثقة. مصدر Website متاح لجوجل فقط عند اختياره يدويًا.</p></>}
      {error&&<p className="mr-alert" role="alert">{error}</p>}
      <footer><button type="button" disabled={busy} onClick={onClose}>إلغاء</button><button type="button" className="mr-primary" disabled={busy||loading||!data?.ready} onClick={()=>void save()}>{busy?'جاري الحفظ…':'حفظ الربط'}</button></footer>
    </section>
  </div>;
}
