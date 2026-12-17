/** A single verified, read-only campaign/ad loader shared by the report and
 * optional idea-link workflow. Warm-instance caching prevents a second full
 * media/statistics API sweep when saving a selection just displayed to staff. */
import {metaStandaloneCampaignAds,metaStandaloneCampaignAdGroups} from './_marketing-meta-ads.js';
import {tiktokStandaloneCampaignAds,tiktokStandaloneCampaignAdGroups} from './_marketing-tiktok-ads.js';
import {snapchatStandaloneCampaignAds,snapchatStandaloneCampaignAdGroups} from './_marketing-windsor-snapchat.js';
import {validateCampaignReportRange} from '../shared/campaign-report.js';
import {groupCampaignAdChoices, type CampaignAdDetail, type CampaignAdChoice, type CampaignAdGroup} from '../shared/campaign-ad-details.js';
import type {getSql} from './_db.js';
type Sql=ReturnType<typeof getSql>;
export type CampaignAdRead = {ads:CampaignAdDetail[];adGroups:CampaignAdGroup[];sourceCurrency:string;incomplete:boolean;warnings:string[]};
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


export type CampaignAdGroupRead={groups:CampaignAdGroup[];incomplete:boolean;warnings:string[]};
const groupCache=new Map<string,{expires:number;data:CampaignAdGroupRead}>();
const groupPending=new Map<string,Promise<CampaignAdGroupRead>>();
/** Read only the groups of one verified campaign; used by publish-preparation linking. */
export async function loadCampaignAdGroups(sql:Sql,platform:string,accountId:string,campaignId:string,from:string,to:string):Promise<CampaignAdGroupRead>{
  validateCampaignReportRange(from,to);
  if(!['meta','tiktok','snapchat'].includes(platform)||!accountId||!campaignId)throw new Error('بيانات الحملة غير صالحة');
  const key=JSON.stringify([platform,accountId,campaignId,from,to]);
  const hit=groupCache.get(key);
  if(hit&&hit.expires>Date.now())return hit.data;
  const active=groupPending.get(key);
  if(active)return active;
  const job=(async():Promise<CampaignAdGroupRead>=>{
    if(platform==='meta')return metaStandaloneCampaignAdGroups(sql,accountId,campaignId);
    if(platform==='tiktok')return tiktokStandaloneCampaignAdGroups(sql,accountId,campaignId);
    return snapchatStandaloneCampaignAdGroups(accountId,campaignId,from,to);
  })();
  groupPending.set(key,job);
  try{const data=await job;groupCache.set(key,{data,expires:Date.now()+75_000});
    while(groupCache.size>24)groupCache.delete(groupCache.keys().next().value!);return data;
  }finally{if(groupPending.get(key)===job)groupPending.delete(key);}
}

/** Verify each exact provider creative against its parent group before linking to a post.
 * Never infer a link from a title or filename; incomplete API reads cannot be saved. */
export async function verifyCampaignCreativeAssignments(sql:Sql,platform:string,accountId:string,campaignId:string,
  assignments:Array<{lineId:string;adGroupId:string;adId:string}>,from:string,to:string){
  const data=await loadCampaignAdChoices(sql,platform,accountId,campaignId,from,to);
  if(data.incomplete)throw new Error('بيانات الكرييتيف غير مكتملة من المنصة. أعد التحميل قبل الحفظ.');
  const byId=new Map(campaignAdChoices(data).map(ad=>[ad.adId,ad]));
  const used=new Set<string>();
  if(!assignments.length)throw new Error('اختر كرييتيف لكل منشور محدد.');
  return assignments.map(item=>{
    const adId=String(item.adId||'').trim(),adGroupId=String(item.adGroupId||'').trim();
    const ad=byId.get(adId);
    if(!ad||!adId||ad.groupId!==adGroupId)throw new Error('إحدى الكرييتيفات المختارة لا تتبع المجموعة الإعلانية الحالية. أعد تحميل الإعلانات.');
    if(used.has(adId))throw new Error('لا يمكن ربط الإعلان نفسه بأكثر من منشور في نفس الحملة؛ اختر الإعلان الصحيح لكل منشور.');
    used.add(adId);
    return {lineId:item.lineId,adGroupId,adId:ad.adId,adName:ad.name,creativeId:ad.creativeId||''};
  });
}

/** Verify every selected group against the provider's current campaign catalog. */
export async function verifyCampaignAdGroupAssignments(sql:Sql,platform:string,accountId:string,campaignId:string,
  assignments:Array<{lineId:string;adGroupId:string;adGroupName?:string}>,from:string,to:string) {
  const catalog=await loadCampaignAdGroups(sql,platform,accountId,campaignId,from,to);
  const byId=new Map(catalog.groups.map(group=>[group.groupId,group]));
  const seen=new Set<string>();
  if(!assignments.length)throw new Error('اختر مجموعة إعلانية لكل منشور قبل الحفظ.');
  return assignments.map(item=>{
    const lineId=String(item.lineId||'').trim(),adGroupId=String(item.adGroupId||'').trim();
    if(!lineId||!adGroupId||seen.has(lineId))throw new Error('بيانات ربط المنشورات بالمجموعات الإعلانية غير مكتملة أو مكررة.');
    seen.add(lineId);
    const group=byId.get(adGroupId);
    if(!group)throw new Error('إحدى المجموعات المختارة لا تتبع الحملة الحالية أو لم تعد متاحة. أعد تحميل مجموعات الحملة.');
    return {lineId,adGroupId:group.groupId,adGroupName:group.groupName};
  });
}
