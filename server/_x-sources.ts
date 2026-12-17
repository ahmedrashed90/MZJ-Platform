/** X has two read-only sources: X Ads direct (primary) and Windsor.ai (backup). Each campaign is taken from exactly ONE source,
 * never summed, so nothing is counted twice. Both use X's own campaign ids, so they can be matched by id. */
type Row = Record<string, any>;
const key = (row: Row) => `${String(row?.accountId ?? "")}:${String(row?.id ?? "")}`;

/** Direct rows stay as they are. Windsor only adds campaigns the direct read did not return. */
export function mergeXOverview(direct: Row, windsor: Row | null) {
  const rows: Row[] = (direct.campaigns || []).map((row: Row) => ({ ...row, source: "x_ads" }));
  if (!windsor || !Array.isArray(windsor.campaigns)) return { ...direct, campaigns: rows };
  const known = new Set(rows.map(key));
  const extra: Row[] = windsor.campaigns
    .filter((row: Row) => (!direct.selectedAccountId || String(row.accountId) === String(direct.selectedAccountId)) && !known.has(key(row)))
    .map((row: Row) => ({ ...row, source: "windsor", hasDelivery: Number(row.impressions || 0) > 0 || Number(row.spend || 0) > 0 }));
  const warnings = [...(direct.warnings || [])];
  if (extra.length) warnings.push(`${extra.length} حملة غير ظاهرة في القراءة المباشرة أُكملت من Windsor.ai (بدون تكرار).`);
  return { ...direct, campaigns: [...rows, ...extra], warnings };
}

/** Ads come from X direct when it returned any; otherwise the Windsor rows are used as a whole (never mixed). */
export function mergeXDetails(direct: Row, windsor: Row | null) {
  if ((direct.ads || []).length || !windsor || !(windsor.ads || []).length) return direct;
  return { ...windsor, warnings: [...(windsor.warnings || []), "لا إعلانات في القراءة المباشرة من X لهذه الحملة؛ عُرضت إعلانات Windsor.ai."] };
}
