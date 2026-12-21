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
  /** Parent Smart+ ad, when TikTok returns individual generated variants. */
  parentAdId?: string;
  /** Original TikTok/Meta post ID when exposed by the provider. */
  postId?: string;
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
export type CampaignAdGroup = {
  groupId: string;
  groupName: string;
  status: string;
  /** Number of distinct ads returned for this group in the selected campaign. */
  adCount?: number;
};
export type CampaignAdGroupsPayload = {
  ok: true;
  platform: 'meta' | 'tiktok' | 'snapchat';
  campaignId: string;
  accountId: string;
  groups: CampaignAdGroup[];
  incomplete: boolean;
  warnings: string[];
  schemaReady?: boolean;
  creativeSchemaReady?: boolean;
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
  adGroups: CampaignAdGroup[];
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

/** Keep the provider's individual ad rows as the accounting source, while showing
 * Smart+ generated variants under the one parent the user actually selected.
 * Do NOT multiply a variant's metrics by its carousel/video asset count. */
export type CampaignAdChoice = CampaignAdDetail & {
  memberAdIds: string[];
  variantCount: number;
};
export function groupCampaignAdChoices(ads: CampaignAdDetail[]): CampaignAdChoice[] {
  const byParent = new Map<string, CampaignAdDetail[]>();
  for (const ad of ads) {
    const parent = String(ad.parentAdId || ad.adId).trim();
    if (!parent || !ad.adId) continue;
    if (!byParent.has(parent)) byParent.set(parent, []);
    const list = byParent.get(parent)!;
    if (!list.some(item => item.adId === ad.adId)) list.push(ad);
  }
  return [...byParent].map(([parentId, variants]) => {
    const original = variants.find(item => Boolean(item.postId))
      || variants.find(item => item.adId === parentId)
      || variants.find(item => Boolean(item.thumbnailUrl || item.videoUrl))
      || variants[0];
    const total = (key: 'spend'|'impressions'|'clicks'|'leads'|'interactions'|'videoViews') => {
      if (variants.some(item => item[key] === null)) return null;
      return variants.reduce((sum,item) => sum + Number(item[key]),0);
    };
    return {
      ...original, adId:parentId,
      memberAdIds: variants.map(item => item.adId), variantCount:variants.length,
      spend:total('spend'), impressions:total('impressions'),clicks:total('clicks'),
      leads:total('leads'),interactions:total('interactions'),videoViews:total('videoViews'),
    };
  });
}
