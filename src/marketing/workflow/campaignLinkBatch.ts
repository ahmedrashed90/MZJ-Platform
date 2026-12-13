/** UI-only batch selection. A pending or conflicting post must not block
 * other selected posts that already satisfy the existing identity rules.
 * The server still validates the entire submitted batch and owns persistence. */
type Assignment = { lineId: string; adGroupId: string; adId: string };
type BatchInput = {
  lineIds: string[];
  groupByLine: Record<string, string>;
  creativeByLine: Record<string, string>;
  groups: ReadonlyArray<{ groupId: string }>;
  ads: ReadonlyArray<{ adId: string; groupId: string }>;
  // Existing links in this modal for the selected provider/account/campaign.
  owners: ReadonlyArray<{ lineId: string; adId: string }>;
};

export function campaignLinkBatch({ lineIds, groupByLine, creativeByLine, groups, ads, owners }: BatchInput) {
  const selectedIds = [...new Set(lineIds)];
  const groupIds = new Set(groups.map(group => group.groupId));
  const adById = new Map(ads.map(ad => [ad.adId, ad]));
  const complete: Assignment[] = [];
  let missingGroupCount = 0, missingCreativeCount = 0;
  for (const lineId of selectedIds) {
    const adGroupId = groupByLine[lineId] || '';
    const adId = creativeByLine[lineId] || '';
    const hasGroup = groupIds.has(adGroupId);
    const hasCreative = !!adId && adById.get(adId)?.groupId === adGroupId;
    if (!hasGroup) missingGroupCount++;
    if (!hasCreative) missingCreativeCount++;
    if (hasGroup && hasCreative) complete.push({ lineId, adGroupId, adId });
  }
  // Never pick a winner for a repeated ad. Leave all conflicting selections
  // pending so the user can choose the intended post or a different ad.
  const occurrences = new Map<string, number>();
  for (const item of complete) occurrences.set(item.adId, (occurrences.get(item.adId) || 0) + 1);
  let ready = complete.filter(item => occurrences.get(item.adId) === 1);
  const duplicateCount = complete.length - ready.length;
  const ownersByAd = new Map<string, Set<string>>();
  for (const owner of owners) {
    const ids = ownersByAd.get(owner.adId) || new Set<string>();
    ids.add(owner.lineId);
    ownersByAd.set(owner.adId, ids);
  }
  // Preserve existing links unless their owners are explicitly in the same
  // valid batch. This also preserves the server's supported atomic ad swaps.
  const beforeOwnershipCheck = ready.length;
  while (ready.length) {
    const batchIds = new Set(ready.map(item => item.lineId));
    const next = ready.filter(item => [...(ownersByAd.get(item.adId) || [])]
      .every(owner => owner === item.lineId || batchIds.has(owner)));
    if (next.length === ready.length) break;
    ready = next;
  }
  const occupiedCount = beforeOwnershipCheck - ready.length;
  return { ready, missingGroupCount, missingCreativeCount, duplicateCount, occupiedCount, remainingCount: selectedIds.length - ready.length };
}
