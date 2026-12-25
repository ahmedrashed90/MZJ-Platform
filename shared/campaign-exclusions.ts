/** One hidden ad campaign, or a whole ad account when campaignId is empty. Ids are canonical (no act_ prefix). */
export type CampaignExclusion={provider:string;accountId:string;campaignId:string;campaignName:string;accountName:string};
export const isCampaignExcluded=(list:readonly CampaignExclusion[],provider:string,accountId:string,campaignId:string)=>
  list.some(e=>e.provider===provider&&e.accountId===accountId&&(e.campaignId===''||e.campaignId===campaignId));
