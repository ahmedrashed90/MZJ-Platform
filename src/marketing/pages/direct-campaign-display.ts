/** Display-only rules. Never infer zero from an unavailable reporting metric. */
export type CreativePerformance = {
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  reach?: number | null;
  leads: number | null;
  results: number | null;
  videoViews: number | null;
  interactions: number | null;
  ctr?: number | null;
  costPerResult: number | null;
};

export function isZeroActivityCreative(ad: CreativePerformance): boolean {
  // These three delivery metrics are requested by both providers, even in
  // their fallback reports. A null/missing value is not evidence of inactivity.
  if (ad.spend !== 0 || ad.impressions !== 0 || ad.clicks !== 0) return false;
  return [ad.reach, ad.leads, ad.results, ad.videoViews, ad.interactions, ad.ctr, ad.costPerResult]
    .every((value) => value == null || value === 0);
}

export function visibleCreativeAds<T extends CreativePerformance>(ads: readonly T[]): T[] {
  return ads.filter((ad) => !isZeroActivityCreative(ad));
}

export function creativeCountsByGroup<T extends { groupId: string }>(ads: readonly T[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const ad of ads) counts.set(ad.groupId, (counts.get(ad.groupId) || 0) + 1);
  return counts;
}
