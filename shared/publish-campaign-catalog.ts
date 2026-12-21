/** Publish preparation uses identities already synchronized by Direct Publish.
 * No report metrics or date range participate in selecting an ad. */
import { campaignReportPlatformCode } from './campaign-report.js';
import type { CampaignAdGroup, CampaignAdChoice } from './campaign-ad-details.js';
export const PUBLISH_CATALOG_PROVIDERS = ['meta','tiktok','snapchat','google','x','linkedin'] as const;
export type PublishCatalogProvider = typeof PUBLISH_CATALOG_PROVIDERS[number];
export const isPublishCatalogProvider = (value: string): value is PublishCatalogProvider =>
  (PUBLISH_CATALOG_PROVIDERS as readonly string[]).includes(value);
export function publishCatalogProvider(code: unknown, name?: unknown): PublishCatalogProvider | '' {
  for (const value of [code,name]) {
    const normalized = campaignReportPlatformCode(value);
    if (isPublishCatalogProvider(normalized)) return normalized;
    if (/فيس\s*بوك|انست[غج]رام|إنست[غج]رام|ميتا/.test(normalized)) return 'meta';
    if (/تيك\s*توك/.test(normalized)) return 'tiktok';
    if (/سناب/.test(normalized)) return 'snapchat';
    if (/جوجل|قوقل|يوتيوب|غوغل/.test(normalized)) return 'google';
    if (/لينكد|لنكد/.test(normalized)) return 'linkedin';
    if (/^(x|اكس|إكس)$|تويتر/.test(normalized.trim())) return 'x';
  }
  return '';
}
export const PUBLISH_CATALOG_LABELS: Record<PublishCatalogProvider,string> = {
  meta:'Meta (Facebook + Instagram)', tiktok:'TikTok', snapchat:'Snapchat', google:'Google Ads / YouTube', x:'X', linkedin:'LinkedIn',
};
export type PublishCatalogCampaign = {
  key:string; platform:PublishCatalogProvider; platformName:string; accountId:string; accountName:string;
  campaignId:string; campaignName:string; objective:string; refreshedAt:string; startDate?:string; endDate?:string; reportActivitySinceNovember?:boolean;
};
export type PublishCatalogList = {ok:true; rows:PublishCatalogCampaign[]};
export type PublishCatalogDetails = {ok:true; platform:PublishCatalogProvider; accountId:string; campaignId:string;
  campaignName:string; groups:CampaignAdGroup[]; ads:CampaignAdChoice[]; warnings:string[];
  schemaReady:boolean; creativeSchemaReady:boolean; sharedAdsReady:boolean};
