export type CampaignOption = {id:string; planNo:string; name:string; from:string|null; to:string|null; plannedBudget:number; productCount:number};
export type CampaignInsightProduct = {planId:string;productId:string;name:string;fundingOn:string|null;plannedBudget:number;
  spend:number|null;interactions:number|null;leads:number|null;qualified:number|null;unqualified:number|null;sold:number|null;
  costPerLead:number|null;attribution:'unlinked'};
export type CampaignMetrics = {leads:number;qualified:number;unqualified:number;sold:number;quality:number|null};
export type CampaignInsightReport = {ok:true;view:string;from:string;to:string;generatedAt:string;plans:CampaignOption[];
  plannedBudget:number;products:CampaignInsightProduct[];spend?:number|null;interactions?:number|null;leadsFromAds?:number|null;
  crm?:CampaignMetrics|null;quality?:number|null;costPerLead?:number|null;hasConfirmedLeadAttribution?:boolean;
  byPlatform?:Array<{platform:string;leads:number|null;qualified:number|null;unqualified:number|null;sold:number|null;quality:number|null}>;
  linkedCampaigns?:Array<{key:string;campaignName:string;platform:string;spend:number|null;interactions:number|null;leadsFromAds:number|null}>;
  warnings:string[];agentId?:string;};
export const countText = (value:number|null|undefined,decimals=0) => value == null || !Number.isFinite(value)
  ? '—' : value.toLocaleString('ar-SA-u-nu-latn',{minimumFractionDigits:decimals,maximumFractionDigits:decimals});
export const moneyText = (value:number|null|undefined) => value == null ? '—' : `${countText(value,2)} ر.س`;
export const percentText = (value:number|null|undefined) => value == null ? '—' : `${countText(value,1)}%`;
export const qualityLabel = (value:number|null|undefined) => value == null ? 'غير متاحة' : value >= 30 ? 'جيد' : value >= 20 ? 'متوسط' : 'ضعيف';
export const platformText = (value:string) => ({facebook:'فيسبوك',instagram:'إنستجرام',meta:'ميتا (غير محدد)',google:'جوجل / يوتيوب',tiktok:'تيك توك',snapchat:'سناب شات'}[value] || value);
