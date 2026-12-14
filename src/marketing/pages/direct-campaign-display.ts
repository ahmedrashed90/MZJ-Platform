/** Count the verified ad identities, independent of delivery metrics. */
export function creativeCountsByGroup<T extends { groupId: string }>(ads: readonly T[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const ad of ads) counts.set(ad.groupId, (counts.get(ad.groupId) || 0) + 1);
  return counts;
}
