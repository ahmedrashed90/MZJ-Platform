/** Standalone Marketing > Campaign Reports ad/creative drill-down.
 * Read-only. Never multiply an ad's metrics across carousel media assets. */
export type AdMediaKind = 'image' | 'video' | 'carousel' | 'unknown';
export type CampaignAdDetail = {
  adId: string;
  name: string;
  groupId: string;
  groupName: string;
  status: string;
  creativeId: string;
  kind: AdMediaKind;
  thumbnailUrl: string;
  mediaUrls: string[];
  videoUrl: string;
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  leads: number | null;
  interactions: number | null;
  videoViews: number | null;
};
export type CampaignAdDetailsPayload = {
  ok: true;
  platform: 'meta' | 'tiktok' | 'snapchat';
  campaignId: string;
  accountId: string;
  from: string;
  to: string;
  currency: 'SAR';
  sourceCurrency: string;
  ads: CampaignAdDetail[];
  incomplete: boolean;
  warnings: string[];
};
/** A source value absent from the API is unknown, never a numeric zero. */
export function adMetric(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
/** Only pass media URLs supplied by the ad provider to the browser. */
export function adMediaUrl(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (raw.length > 2048) return '';
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password ? raw : '';
  } catch { return ''; }
}
export function adMoneySar(value: unknown, currency: unknown): number | null {
  const number = adMetric(value);
  const c = String(currency || '').trim().toUpperCase();
  if (number === null) return null;
  const multiplier = c === 'SAR' ? 1 : c === 'USD' ? 3.75 : null;
  return multiplier === null ? null : Math.round(number * multiplier * 1_000_000) / 1_000_000;
}
