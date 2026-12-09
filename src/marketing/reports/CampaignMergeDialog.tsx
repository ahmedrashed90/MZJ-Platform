import { useState } from 'react';
import { X } from '@phosphor-icons/react';
import { marketingFetch } from '../api';
import { REPORT_PROVIDERS, validateReportMerge, type ReportMerge } from '../../../shared/marketing-unified-report';
import type { PublishCatalogCampaign } from '../../../shared/publish-campaign-catalog';

export const REPORTS_API = '/api/marketing/unified-reports';
export const providerNames: Record<string, string> = { meta: 'Meta', tiktok: 'TikTok', snapchat: 'Snapchat', google: 'Google Ads' };

export function campaignOptionName(campaign: PublishCatalogCampaign, options: PublishCatalogCampaign[]) {
  const duplicate = options.some(other => other.key !== campaign.key && other.campaignName === campaign.campaignName && other.platform === campaign.platform);
  return duplicate ? `${campaign.campaignName} · ${campaign.accountName} (${campaign.campaignId})` : campaign.campaignName;
}

export function CampaignMergeDialog({ catalog, merges, existing, onClose, onSaved }: {
  catalog: PublishCatalogCampaign[]; merges: ReportMerge[]; existing: ReportMerge | null; onClose: () => void; onSaved: (id: string) => void;
}) {
  const occupied = new Set(merges.filter(m => m.id !== existing?.id).flatMap(m => m.memberKeys));
  const available = catalog.filter(c => !occupied.has(c.key));
  const [primary, setPrimary] = useState(available.some(c => c.key === existing?.primaryKey) ? existing!.primaryKey : '');
  const [members, setMembers] = useState<string[]>((existing?.memberKeys || []).filter(key => available.some(c => c.key === key)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const primaryCampaign = available.find(c => c.key === primary);
  const selected = available.filter(c => members.includes(c.key));
  const unavailable = (existing?.memberKeys.length || 0) - (existing?.memberKeys.filter(key => available.some(c => c.key === key)).length || 0);

  function selectPrimary(key: string) {
    const campaign = available.find(c => c.key === key);
    setPrimary(key); setError('');
    setMembers(old => key ? [key, ...old.filter(k => k !== key && available.find(c => c.key === k)?.platform !== campaign?.platform)] : old.filter(k => k !== primary));
  }
  function selectPlatform(provider: string, key: string) {
    setError('');
    setMembers(old => [...old.filter(k => available.find(c => c.key === k)?.platform !== provider), ...(key ? [key] : [])]);
  }
  async function save() {
    setError(''); setBusy(true);
    try {
      validateReportMerge(primary, members, available, occupied);
      const saved = await marketingFetch<{ id: string }>(REPORTS_API, { method: 'POST', body: JSON.stringify({ action: 'save_merge', id: existing?.id || '', primaryKey: primary, memberKeys: members }) });
      onSaved(`merge:${saved.id}`);
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذر حفظ الدمج'); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!existing || !window.confirm('فك دمج الحملات؟ ستعود الحملات الأصلية منفصلة بدون تغيير بياناتها.')) return;
    setBusy(true); setError('');
    try {
      await marketingFetch(REPORTS_API, { method: 'POST', body: JSON.stringify({ action: 'delete_merge', id: existing.id }) }); onSaved('');
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذر فك الدمج'); }
    finally { setBusy(false); }
  }
  return <div className="mr-overlay" onClick={busy ? undefined : onClose}>
    <section className="mr-dialog" role="dialog" aria-modal="true" aria-labelledby="mr-merge-title" onClick={e => e.stopPropagation()}>
      <header><h2 id="mr-merge-title">{existing ? 'تعديل الدمج' : 'دمج الحملات'}</h2><button type="button" className="mr-close" aria-label="إغلاق" disabled={busy} onClick={onClose}><X size={19}/></button></header>
      <label className="mr-primary-field"><span>الحملة الأساسية</span><select value={primary} disabled={busy} onChange={e => selectPrimary(e.target.value)}><option value="">اختر الحملة الأساسية</option>{REPORT_PROVIDERS.map(provider => <optgroup key={provider} label={providerNames[provider]}>{available.filter(c => c.platform === provider).map(c => <option key={c.key} value={c.key}>{campaignOptionName(c, available)}</option>)}</optgroup>)}</select></label>
      <div className="mr-provider-grid">{REPORT_PROVIDERS.map(provider => {
        const campaigns = available.filter(c => c.platform === provider);
        const isPrimary = primaryCampaign?.platform === provider;
        return <label key={provider} className="mr-provider-field"><span>{providerNames[provider]}{isPrimary && <small>الحملة الأساسية</small>}</span><select value={selected.find(c => c.platform === provider)?.key || ''} disabled={busy || !primary || isPrimary || !campaigns.length} onChange={e => selectPlatform(provider, e.target.value)}><option value="">{campaigns.length ? 'اختر الحملة' : 'لا توجد حملات متاحة'}</option>{campaigns.map(c => <option key={c.key} value={c.key}>{campaignOptionName(c, campaigns)}</option>)}</select></label>;
      })}</div>
      <p className="mr-dialog-hint">{primaryCampaign ? `${selected.length} من 4 منصات · يظهر التقرير باسم ${primaryCampaign.campaignName}` : 'اختر الحملة الأساسية، ثم حملة واحدة من كل منصة أخرى.'}</p>
      {unavailable > 0 && <p className="mr-alert">يوجد {unavailable} عضو غير متاح في الدمج السابق. حفظ التعديل يستبدل أعضاء الدمج بالاختيارات الظاهرة.</p>}
      {error && <p className="mr-alert" role="alert">{error}</p>}
      <footer>{existing && <button type="button" disabled={busy} onClick={() => void remove()}>فك الدمج</button>}<button type="button" disabled={busy} onClick={onClose}>إلغاء</button><button type="button" className="mr-primary" disabled={busy || !primary || selected.length < 2} onClick={() => void save()}>{busy ? 'جاري الحفظ…' : 'حفظ الدمج'}</button></footer>
    </section>
  </div>;
}
