/**
 * Campaign identity comes from an immutable inbound import event (or a separately
 * reviewed manual link). Never infer an advertising campaign from crm.leads.car_name,
 * CRM status, registration date, or the source label alone.
 *
 * Pure helpers: this module performs no SQL and no CRM mutations.
 */
import type { CampaignReportRow } from '../shared/campaign-report.js';

export type CampaignEvidence = {
  leadId: string;
  sourceCode: string;
  provider: string;
  accountId: string;
  campaignId: string;
  campaignName: string;
  adId: string;
  adName: string;
  formId: string;
  formName: string;
  adSetId: string;
  externalLeadId: string;
  eventKey: string;
  occurredAt: string;
  metaPlatform: string;
};
export type Attribution = { key: string; method: 'id' | 'name'; };
const asText = (v: unknown) => String(v == null ? '' : v).trim();
const first = (...values: unknown[]) => values.map(asText).find(Boolean) || '';
export const campaignIdKey = (value: unknown) => asText(value).replace(/^c:/i, '').trim();
const accountKey = (value: unknown) => asText(value).replace(/^act_/i, '').toLowerCase();
const titleKey = (value: unknown) => asText(value).toLocaleLowerCase('ar').replace(/\s+/g, ' ');

export function campaignSourceProvider(source: unknown): string {
  const v = asText(source).toLowerCase().replace(/[-\s]+/g,'_');
  if (['meta_lead','facebook_lead','instagram_lead','ميتا_ليد','فيسبوك_ليد','انستجرام_ليد','إنستجرام_ليد'].includes(v)) return 'meta';
  if (['snapchat_lead','سناب_شات_ليد'].includes(v)) return 'snapchat';
  if (['tiktok_lead','تيك_توك_ليد'].includes(v)) return 'tiktok';
  if (['google_lead','google_ads_lead','youtube_lead'].includes(v)) return 'google';
  return '';
}
export function extractCampaignEvidence(payload: Record<string, any>, leadId = '', eventKey = ''): CampaignEvidence {
  const raw: Record<string, any> = payload?.raw && typeof payload.raw === 'object' && !Array.isArray(payload.raw) ? payload.raw
    : payload?.rawSheetRow && typeof payload.rawSheetRow === 'object' ? payload.rawSheetRow
    : payload?.raw_sheet_row && typeof payload.raw_sheet_row === 'object' ? payload.raw_sheet_row : {};
  const sourceCode = first(payload?.sourceCode,payload?.source_code,payload?.leadSourceCode,payload?.source);
  const provider = campaignSourceProvider(sourceCode);
  return {
    leadId, eventKey, sourceCode, provider,
    accountId:first(payload?.adAccountId,payload?.ad_account_id,payload?.accountId,payload?.account_id,raw.adAccountId,raw.ad_account_id,raw.account_id),
    campaignId:campaignIdKey(first(payload?.campaignId,payload?.campaign_id,raw.campaignId,raw.campaign_id)),
    campaignName:first(payload?.originalCampaignName,payload?.original_campaign_name,raw.campaignName,raw.campaign_name,payload?.sheetCampaignName,payload?.sheet_campaign_name),
    adId:first(payload?.adId,payload?.ad_id,raw.adId,raw.ad_id),
    adName:first(payload?.adName,payload?.ad_name,raw.adName,raw.ad_name),
    formId:first(payload?.formId,payload?.form_id,raw.formId,raw.form_id),
    formName:first(payload?.formName,payload?.form_name,raw.formName,raw.form_name),
    adSetId:first(payload?.adSetId,payload?.ad_set_id,payload?.adSquadId,raw.adSetId,raw.adset_id,raw.adSquadId),
    externalLeadId:first(payload?.externalLeadId,payload?.external_lead_id,raw.leadId,raw.lead_id,raw['TikTok Lead ID'],raw.id),
    occurredAt:first(payload?.leadCreatedAt,payload?.lead_created_at,raw.createTime,raw.created_time,raw['Lead creation time'],payload?.occurredAt,payload?.occurred_at),
    metaPlatform:first(payload?.metaPlatform,payload?.meta_platform,payload?.platformKey),
  };
}
/** Explicit ID outranks names. Account disambiguation is mandatory when IDs overlap. */
export function resolveEvidenceCampaign(evidence: CampaignEvidence, catalog: CampaignReportRow[]): Attribution | null {
  if (!evidence.provider) return null;
  const pool = catalog.filter(row => row.platform === evidence.provider);
  if (evidence.campaignId) {
    const idMatches = pool.filter(row => campaignIdKey(row.campaignId) === evidence.campaignId);
    if (idMatches.length) {
      const matches = evidence.accountId
        ? idMatches.filter(row=>accountKey(row.accountId)===accountKey(evidence.accountId))
        : idMatches;
      return matches.length===1 ? {key:matches[0].key,method:'id'} : null;
    }
    // An ID not returned by the ads API is NOT evidence for another name-match.
    return null;
  }
  // Only a provider-authored Meta campaign name is eligible for exact-name recovery.
  // Snapchat's legacy campaign_name column sometimes contained a customer answer.
  if (evidence.provider !== 'meta' || !evidence.campaignName) return null;
  const matches=pool.filter(row=>titleKey(row.campaignName)===titleKey(evidence.campaignName) &&
    (!evidence.accountId || accountKey(row.accountId)===accountKey(evidence.accountId)));
  return matches.length===1 ? {key:matches[0].key,method:'name'} : null;
}

/** Customers without a verified campaign must be evaluated across ALL campaigns
 * available for their provider, not against the user's selected campaigns.
 * A customer may have an unresolved import event as well as a separate, verified
 * campaign link. In that case they are NOT source-only on that same provider.
 * Keep provider identity in the deduplication key so evidence for another
 * advertising platform cannot hide a genuinely unresolved source. */
export function uniqueUnlinkedProviderCustomers<T extends { id: string; evidence: { provider: string } }>(
  unresolved: T[], globallyLinkedProviderCustomers: ReadonlySet<string>,
): T[] {
  const seen = new Set<string>();
  return unresolved.filter(row => {
    const provider = row.evidence?.provider;
    if (!provider || !row.id) return false;
    const key = `${provider}:${row.id}`;
    if (globallyLinkedProviderCustomers.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Resolve every known provider campaign first, then apply the report's
 * campaign selection ONLY to the attributed portion. Source-only is therefore
 * independent of switching between campaigns within the same provider. */
export function partitionCampaignEvidenceForReport<T extends { id: string; evidence: CampaignEvidence }>(
  rows: T[], catalog: CampaignReportRow[], selectedKeys: ReadonlySet<string>,
): { selectedMatches: Array<T & { linkedCampaignKey: string; attributionMethod: Attribution['method'] }>;
     sourceOnlyByProvider: T[] } {
  const selectedMatches: Array<T & { linkedCampaignKey: string; attributionMethod: Attribution['method'] }> = [];
  const unresolved: T[] = [];
  const linkedProviderCustomers = new Set<string>();
  for (const row of rows) {
    const identity = resolveEvidenceCampaign(row.evidence, catalog);
    if (identity) {
      linkedProviderCustomers.add(`${row.evidence.provider}:${row.id}`);
      if (selectedKeys.has(identity.key))
        selectedMatches.push({ ...row, linkedCampaignKey: identity.key, attributionMethod: identity.method });
    } else unresolved.push(row);
  }
  return { selectedMatches, sourceOnlyByProvider: uniqueUnlinkedProviderCustomers(unresolved, linkedProviderCustomers) };
}

/** Per campaign we count one CRM customer, even if two imported sheets or retries
 * have different event IDs. Across multiple campaigns the overall total also
 * counts each CRM customer only once. */
export function uniqueCustomerRows<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string,T>();
  for (const row of rows) if (row.id && !byId.has(row.id)) byId.set(row.id,row);
  return [...byId.values()];
}
export function uniqueCampaignCustomerRows<T extends { id: string; linkedCampaignKey: string }>(rows: T[]): T[] {
  const byPair = new Map<string,T>();
  for (const row of rows) {
    const key=`${row.linkedCampaignKey}|${row.id}`;
    if (row.id && row.linkedCampaignKey && !byPair.has(key)) byPair.set(key,row);
  }
  return [...byPair.values()];
}
