/** UI-only batch selection. An incomplete post must not block
 * other selected posts that already satisfy the existing identity rules.
 * The server still validates the entire submitted batch and owns persistence. */
type Assignment = { lineId: string; adGroupId: string; adId: string };
type BatchInput = {
  lineIds: string[];
  groupByLine: Record<string, string>;
  creativeByLine: Record<string, string>;
  groups: ReadonlyArray<{ groupId: string }>;
  ads: ReadonlyArray<{ adId: string; groupId: string }>;
};

export function campaignLinkBatch({ lineIds, groupByLine, creativeByLine, groups, ads }: BatchInput) {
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
  // Multiple posts may reference the same verified provider ad. The line ID
  // remains unique; only incomplete or inconsistent identities stay pending.
  return { ready: complete, missingGroupCount, missingCreativeCount, remainingCount: selectedIds.length - complete.length };
}
