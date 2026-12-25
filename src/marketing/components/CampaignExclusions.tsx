import { ArrowCounterClockwise, EyeSlash } from '@phosphor-icons/react';
import { marketingFetch } from '../api';
import type { CampaignExclusion } from '../../../shared/campaign-exclusions';
import './campaignExclusions.css';

export type ExclusionInput = { provider: string; accountId: string; campaignId: string; campaignName: string; accountName: string };
export const saveCampaignExclusions = (items: ExclusionInput[], excluded: boolean) =>
  marketingFetch('/api/marketing/direct-publish', { method: 'POST', body: JSON.stringify({ action: 'set_campaign_exclusions', items, excluded }) });

/** Hidden campaigns and accounts, each restorable. */
export function ExcludedCampaigns({ items, busy, canEdit, onRestore, providerLabels }: { items: CampaignExclusion[]; busy: boolean; canEdit: boolean; onRestore: (item: CampaignExclusion) => void; providerLabels?: Record<string, string> }) {
  if (!items.length) return null;
  return <details className="cx-hidden">
    <summary><EyeSlash size={16} /><span>الحملات المستبعدة</span><b>{items.length}</b></summary>
    <ul>{items.map(item => <li key={`${item.provider}:${item.accountId}:${item.campaignId}`}>
      <span><strong dir="auto">{item.campaignId ? item.campaignName || item.campaignId : `الحساب الإعلاني كاملًا: ${item.accountName || item.accountId}`}</strong>
        <small dir="auto">{[providerLabels?.[item.provider], item.campaignId ? item.accountName || item.accountId : item.accountId].filter(Boolean).join(' · ')}</small></span>
      {canEdit && <button type="button" disabled={busy} onClick={() => onRestore(item)}><ArrowCounterClockwise size={14} /> استرجاع</button>}
    </li>)}</ul>
  </details>;
}
