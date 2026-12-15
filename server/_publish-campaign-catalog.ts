/** Read-only projection of Direct Publish's verified advertising identity catalog.
 * Used exclusively for dashboard publish-preparation selection and validation.
 * No report API, date filter, CRM write, provider write, or live fetch. */
import {REPORT_CAMPAIGN_START,reportStartDay} from '../shared/marketing-unified-report.js';
import type {getSql} from './_db.js';
import {isPublishCatalogProvider, PUBLISH_CATALOG_LABELS, publishCatalogProvider,
  type PublishCatalogCampaign,type PublishCatalogDetails,type PublishCatalogProvider} from '../shared/publish-campaign-catalog.js';
import type {CampaignAdChoice,CampaignAdGroup} from '../shared/campaign-ad-details.js';
import {marketingStrategyCampaignAdGroupLinksReady,marketingStrategyCampaignCreativeLinksReady,marketingStrategyCampaignSharedAdsReady} from './_marketing-workflow-schema.js';
type Sql=ReturnType<typeof getSql>;
const clean=(value:unknown)=>typeof value==='string'?value.trim():'';
export function publishCatalogIdentity(platform:unknown,accountId:unknown,campaignId:unknown){
  const p=clean(platform),a=clean(accountId),c=clean(campaignId);
  if(!isPublishCatalogProvider(p)||![a,c].every(v=>v.length>0&&v.length<=180&&!/[\s\x00-\x1f]/.test(v)))throw new Error('اختر حملة وحسابًا صحيحين من النشر المباشر');
  return {platform:p,accountId:a,campaignId:c};
}
async function requireCatalog(sql:Sql){
  const [row]=await sql<{ready:boolean}[]>`select to_regclass('marketing.ad_tracking_catalog') is not null as ready`;
  if(!row?.ready)throw new Error('مرجع النشر المباشر غير مهيأ؛ نفّذ تهيئة التتبع الإعلاني أولًا.');
}
export async function listPublishCatalog(sql:Sql,filter:unknown){
  await requireCatalog(sql);
  const platform=clean(filter);
  if(platform&&!isPublishCatalogProvider(platform))throw new Error('منصة غير مدعومة في النشر المباشر');
  // Prefer the dedicated campaign identity, with a fallback to a verified child.
  const rows=await sql<{provider:PublishCatalogProvider;account_id:string;campaign_id:string;campaign_name:string;objective:string;refreshed_at:string}[]>`
    select distinct on (provider,account_id,campaign_id) provider,account_id,campaign_id,campaign_name,objective,
      (max(refreshed_at) over(partition by provider,account_id,campaign_id))::text as refreshed_at
    from marketing.ad_tracking_catalog c where account_id<>'' and campaign_id<>'' and (${platform}='' or provider=${platform})
    order by provider,account_id,campaign_id,(campaign_name<>'') desc,(group_id='' and ad_id='') desc,c.refreshed_at desc`;
  // Account display names only from the already saved Direct Publish overview.
  // Identity and membership never depend on overview dates or metrics.
  const [state]=await sql<{ready:boolean}[]>`select to_regclass('marketing.ad_tracking_sync_state') is not null as ready`;
  const snapshots=state?.ready?await sql<{provider:string;accounts:unknown;campaigns:unknown;period?:unknown;overview_day?:string}[]>`
    select provider,overview->'accounts' as accounts,overview->'campaigns' as campaigns,overview->'period' as period,overview_day::text from marketing.ad_tracking_sync_state
    where (${platform}='' or provider=${platform}) and overview is not null`:[];
  const accountNames=new Map<string,string>(),campaignStarts=new Map<string,Set<string>>(),campaignEnds=new Map<string,Set<string>>(),activity=new Set<string>();
  for(const snapshot of snapshots){
    for(const account of Array.isArray(snapshot.accounts)?snapshot.accounts:[]){const id=clean(account?.accountId)||clean(account?.id),name=clean(account?.name);if(id&&name)accountNames.set(JSON.stringify([snapshot.provider,id]),name);}
    for(const c of Array.isArray(snapshot.campaigns)?snapshot.campaigns:[]){
      const account=clean(c?.accountId),id=clean(c?.id),date=clean(c?.startTime).slice(0,10);
      if(!account||!id)continue;
      const k=JSON.stringify([snapshot.provider,account.replace(snapshot.provider==='meta'?/^act_/:/^$/,''),id]);
      const record=(map:Map<string,Set<string>>,day:string)=>{if(reportStartDay(day)){const days=map.get(k)||new Set<string>();days.add(day);map.set(k,days);}};
      record(campaignStarts,date);record(campaignEnds,clean(c?.stopTime).slice(0,10));
      const period=snapshot.period as {since?:string;until?:string;preset?:string}|null;
      let from=reportStartDay(period?.since),to=reportStartDay(period?.until);
      if(!from&&period?.preset==='last_30d'&&reportStartDay(snapshot.overview_day)){to=snapshot.overview_day!;from=new Date(Date.parse(to)-30*86400000).toISOString().slice(0,10);}
      if(from>=REPORT_CAMPAIGN_START&&to>=from&&c?.hasDelivery===true)activity.add(k);
    }
  }
  const uniqueDate=(map:Map<string,Set<string>>,key:string)=>{const dates=map.get(key);return dates?.size===1?[...dates][0]:'';};
  const campaigns:PublishCatalogCampaign[]=rows.map(row=>({...(row.provider==='x'||row.provider==='linkedin'?{reportActivitySinceNovember:true}:{}),key:JSON.stringify([row.provider,row.account_id,row.campaign_id]),
    platform:row.provider,platformName:PUBLISH_CATALOG_LABELS[row.provider],accountId:row.account_id,
    accountName:accountNames.get(JSON.stringify([row.provider,row.account_id]))||row.account_id,
    campaignId:row.campaign_id,campaignName:row.campaign_name||row.campaign_id,objective:row.objective,refreshedAt:row.refreshed_at,startDate:uniqueDate(campaignStarts,JSON.stringify([row.provider,row.account_id,row.campaign_id])),endDate:uniqueDate(campaignEnds,JSON.stringify([row.provider,row.account_id,row.campaign_id])),reportActivitySinceNovember:activity.has(JSON.stringify([row.provider,row.account_id,row.campaign_id]))}));
  return {ok:true as const,rows:campaigns};
}
type CatalogRow={campaign_name:string;group_id:string;group_name:string;ad_id:string;ad_name:string;creative_id:string;objective:string;group_conflict:boolean;ad_conflict:boolean};
/** Use only exact provider ad IDs, not grouped variants, asset names or titles. */
export function projectPublishCatalog(rows:CatalogRow[]){
  const campaign=rows.find(row=>!row.group_id&&!row.ad_id&&row.campaign_name)||rows.find(row=>row.campaign_name)||rows[0];
  const groups=new Map<string,CampaignAdGroup>(),ads=new Map<string,CampaignAdChoice>();
  let conflicted=false;
  for(const row of rows){
    if(!row.group_id)continue;
    if(row.group_conflict){conflicted=true;continue;}
    const group=groups.get(row.group_id);
    if(!group||(!group.groupName&&row.group_name))groups.set(row.group_id,{groupId:row.group_id,groupName:row.group_name,status:'',adCount:0});
    if(!row.ad_id)continue;
    if(row.ad_conflict){conflicted=true;continue;}
    ads.set(row.ad_id,{adId:row.ad_id,name:row.ad_name||row.ad_id,groupId:row.group_id,groupName:row.group_name||row.group_id,
      status:'',creativeId:row.creative_id,kind:'unknown',thumbnailUrl:'',mediaUrls:[],videoUrl:'',spend:null,impressions:null,clicks:null,
      leads:null,interactions:null,videoViews:null,memberAdIds:[row.ad_id],variantCount:1});
  }
  for(const ad of ads.values()){const group=groups.get(ad.groupId)!;group.adCount=(group.adCount||0)+1;ad.groupName=group.groupName||ad.groupName;}
  const warnings:string[]=[];
  if(conflicted)warnings.push('تم استبعاد المعرفات ذات الآباء المتعارضين من قائمة الربط.');
  if(campaign?.objective==='PERFORMANCE_MAX'&&ads.size)warnings.push('حملة Performance Max: مجموعة الأصول هي المجموعة والكرييتيف معًا (لا توجد مجموعات إعلانية في هذا النوع).');
  if(!ads.size)warnings.push('لا توجد إعلانات موثقة في المرجع لهذه الحملة. راجع تحديث البيانات في النشر المباشر؛ لن يتم تخمين إعلان.');
  return {campaignName:campaign?.campaign_name||'',groups:[...groups.values()].map(g=>({...g,groupName:g.groupName||g.groupId})),ads:[...ads.values()],warnings};
}
export async function readPublishCampaign(sql:Sql,platform:unknown,accountId:unknown,campaignId:unknown){
  const identity=publishCatalogIdentity(platform,accountId,campaignId);
  await requireCatalog(sql);
  const rows=await sql<CatalogRow[]>`select c.campaign_name,c.group_id,c.group_name,c.ad_id,c.ad_name,c.creative_id,c.objective,
    (c.group_id<>'' and exists(select 1 from marketing.ad_tracking_catalog x where x.provider=c.provider and x.group_id=c.group_id
      and (x.account_id,x.campaign_id)<>(c.account_id,c.campaign_id))) as group_conflict,
    (c.ad_id<>'' and exists(select 1 from marketing.ad_tracking_catalog x where x.provider=c.provider and x.ad_id=c.ad_id
      and (x.account_id,x.campaign_id,x.group_id)<>(c.account_id,c.campaign_id,c.group_id))) as ad_conflict
    from marketing.ad_tracking_catalog c where c.provider=${identity.platform} and c.account_id=${identity.accountId} and c.campaign_id=${identity.campaignId}
    and not (c.provider='x' and c.group_id<>'' and c.group_id=c.campaign_id and exists(select 1 from marketing.ad_tracking_catalog r where r.provider='x' and r.account_id=c.account_id and r.campaign_id=c.campaign_id and r.group_id<>'' and r.group_id<>r.campaign_id))
    order by (c.group_id='') desc,(c.ad_id='') desc,c.refreshed_at desc,c.group_id,c.ad_id`;
  if(!rows.length)throw new Error('الحملة غير موجودة في مرجع النشر المباشر. حدّث بيانات المنصة أولًا.');
  const data=projectPublishCatalog(rows);
  return {...identity,...data,campaignName:data.campaignName||identity.campaignId};
}
/** «ربط مبدئي»: allowed only while the platform source returns NO verified ad for the campaign.
 * Once ads exist the post must be linked to a real group and ad (never guessed). */
export async function verifyPendingCampaignLink(sql:Sql,platform:unknown,accountId:unknown,campaignId:unknown,groupIds:string[]=[]){
  const data=await readPublishCampaign(sql,platform,accountId,campaignId);
  if(data.ads.length)throw new Error('لهذه الحملة إعلانات موثقة الآن؛ اختر المجموعة والإعلان الصحيح بدل الربط المبدئي.');
  // A group may be linked provisionally only when the verified catalog returned it for this exact campaign.
  const groups=new Map(data.groups.map(group=>[group.groupId,group.groupName||group.groupId]));
  for(const groupId of groupIds)if(groupId&&!groups.has(groupId))throw new Error('المجموعة المختارة لا تتبع هذه الحملة في مرجع النشر المباشر.');
  return {platform:data.platform,accountId:data.accountId,campaignId:data.campaignId,campaignName:data.campaignName,groupNames:groups};
}
/** Pending links whose campaign now has verified ads in the catalog: ready to be completed by the owner. */
export async function pendingLinksWithAds(sql:Sql,lineIds:string[]){
  if(!lineIds.length)return new Set<string>();
  const rows=await sql<{line_id:string}[]>`select l.line_id::text from marketing.strategy_campaign_links l
    where l.line_id=any(${lineIds}::uuid[]) and l.creative_pending
      and exists(select 1 from marketing.ad_tracking_catalog c where c.provider=l.platform and c.account_id=l.account_id
        and c.campaign_id=l.campaign_id and c.ad_id<>'')`;
  return new Set(rows.map(row=>row.line_id));
}
export async function publishCatalogDetails(sql:Sql,platform:unknown,accountId:unknown,campaignId:unknown):Promise<PublishCatalogDetails>{
  const data=await readPublishCampaign(sql,platform,accountId,campaignId);
  const schemaReady=await marketingStrategyCampaignAdGroupLinksReady(sql);
  const creativeSchemaReady=schemaReady&&await marketingStrategyCampaignCreativeLinksReady(sql);
  const sharedAdsReady=creativeSchemaReady&&await marketingStrategyCampaignSharedAdsReady(sql);
  return {ok:true,...data,schemaReady,creativeSchemaReady,sharedAdsReady};
}
export async function verifyPublishCatalogAssignments(sql:Sql,platform:unknown,accountId:unknown,campaignId:unknown,
  assignments:Array<{lineId:string;adGroupId:string;adId:string}>){
  const data=await readPublishCampaign(sql,platform,accountId,campaignId);
  const byId=new Map(data.ads.map(ad=>[ad.adId,ad]));
  const seenLines=new Set<string>();
  if(!assignments.length)throw new Error('اختر إعلانًا لكل منشور محدد.');
  const verified=assignments.map(item=>{
    const ad=byId.get(item.adId);
    if(!ad||ad.groupId!==item.adGroupId)throw new Error('الإعلان المختار لا يتبع المجموعة والحملة والحساب في مرجع النشر المباشر.');
    if(!item.lineId||seenLines.has(item.lineId))throw new Error('لا يمكن تكرار نفس المنشور في طلب الربط.');
    seenLines.add(item.lineId);
    return {lineId:item.lineId,adGroupId:ad.groupId,adGroupName:ad.groupName,adId:ad.adId,adName:ad.name,creativeId:ad.creativeId};
  });
  return {campaignName:data.campaignName,assignments:verified};
}
export function assertPublishCatalogLinePlatforms(platform:string,lines:Array<{platform_code:string;platform_name:string}>){
  if(!isPublishCatalogProvider(platform)||lines.some(line=>publishCatalogProvider(line.platform_code,line.platform_name)!==platform))
    throw new Error('لا يمكن ربط منشور بمنصة إعلانية مختلفة عن منصة النشر المحددة له.');
}
