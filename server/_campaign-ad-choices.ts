/** A single verified, read-only campaign/ad loader shared by the report and
 * optional idea-link workflow. Warm-instance caching prevents a second full
 * media/statistics API sweep when saving a selection just displayed to staff. */
import {metaStandaloneCampaignAds} from './_marketing-meta-ads.js';
import {tiktokStandaloneCampaignAds} from './_marketing-tiktok-ads.js';
import {snapchatStandaloneCampaignAds} from './_marketing-windsor-snapchat.js';
import {validateCampaignReportRange} from '../shared/campaign-report.js';
import {groupCampaignAdChoices, type CampaignAdDetail, type CampaignAdChoice} from '../shared/campaign-ad-details.js';
import type {getSql} from './_db.js';
type Sql=ReturnType<typeof getSql>;
export type CampaignAdRead = {ads:CampaignAdDetail[];sourceCurrency:string;incomplete:boolean;warnings:string[]};
const cache=new Map<string,{expires:number;data:CampaignAdRead}>();
const pending=new Map<string,Promise<CampaignAdRead>>();
export function campaignAdChoices(data:CampaignAdRead):CampaignAdChoice[]{return groupCampaignAdChoices(data.ads);}
export async function loadCampaignAdChoices(sql:Sql,platform:string,accountId:string,campaignId:string,from:string,to:string):Promise<CampaignAdRead>{
  validateCampaignReportRange(from,to);
  if(!['meta','tiktok','snapchat'].includes(platform)||!accountId||!campaignId)throw new Error('بيانات الحملة غير صالحة');
  const key=JSON.stringify([platform,accountId,campaignId,from,to]);
  const hit=cache.get(key);
  if(hit&&hit.expires>Date.now())return hit.data;
  const active=pending.get(key);
  if(active)return active;
  const job=(async():Promise<CampaignAdRead>=>{
    if(platform==='meta')return metaStandaloneCampaignAds(sql,accountId,campaignId,from,to);
    if(platform==='tiktok')return tiktokStandaloneCampaignAds(sql,accountId,campaignId,from,to);
    return snapchatStandaloneCampaignAds(accountId,campaignId,from,to);
  })();
  pending.set(key,job);
  try{const data=await job;cache.set(key,{data,expires:Date.now()+75_000});
    while(cache.size>12)cache.delete(cache.keys().next().value!);return data;
  }finally{if(pending.get(key)===job)pending.delete(key);}
}
