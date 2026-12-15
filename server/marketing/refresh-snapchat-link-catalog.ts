import type { getSql } from '../_db.js';
import { publishCatalogDetails, publishCatalogIdentity } from '../_publish-campaign-catalog.js';
import { snapchatAdsCampaignDetails } from '../_direct-snapchat.js';
import { windsorCampaignLinkCatalog, windsorDirectCampaignDetails, windsorDirectCatalog90, windsorDirectEnabled } from '../_direct-windsor-snapchat.js';
import { catalogHierarchy, type AccountCatalog } from '../_ad-catalog-normalize.js';
import { excludeConflictingWideParents } from '../_ad-tracking-auto-sync.js';
import { syncTrackingCatalog } from '../_forward-ad-tracking.js';

type Sql=ReturnType<typeof getSql>;
/** Identity discovery is independent of reporting, spend, and CRM. Only the
 * selected account/campaign is refreshed, and existing historical identities
 * and attribution bindings are never replaced or removed. */
export async function refreshSnapchatLinkCatalog(sql:Sql,accountInput:unknown,campaignInput:unknown){
  const {accountId,campaignId}=publishCatalogIdentity('snapchat',accountInput,campaignInput);
  const before=await publishCatalogDetails(sql,'snapchat',accountId,campaignId);
  const catalogs:AccountCatalog[]=[];
  const sources:string[]=[];
  const issues:string[]=[];
  const add=(source:string,catalog:AccountCatalog)=>{
    const items=catalog.items.filter(item=>item.campaign.accountId===accountId&&item.campaign.id===campaignId);
    if(items.length){catalogs.push({...catalog,items});if(items.some(item=>item.ads.length))sources.push(source);}
  };
  const needMore=()=>{
    const groups=new Set([...before.groups.map(g=>g.groupId),...catalogs.flatMap(c=>c.items.flatMap(i=>i.groups.map(g=>g.groupId)))]);
    const ads=[...before.ads,...catalogs.flatMap(c=>c.items.flatMap(i=>i.ads))];
    return !ads.length||[...groups].some(groupId=>!ads.some(a=>a.groupId===groupId));
  };
  // The existing production connector for Snapchat Ads may be Windsor only.
  // Prefer its dedicated ID read rather than requiring organic OAuth.
  if(windsorDirectEnabled()){
    try{add('Windsor.ai — معرفات الإعلانات',await windsorCampaignLinkCatalog(accountId,campaignId,true));}
    catch{issues.push('لم تنجح قراءة معرفات الإعلانات من Windsor.ai.');}
    if(needMore())try{add('Windsor.ai — مرجع 90 يومًا',await windsorDirectCatalog90(true));}
    catch{issues.push('تعذر قراءة مرجع Windsor.ai لآخر 90 يومًا.');}
  }
  // Native Ads access is a separate fallback, not a prerequisite of Windsor.
  if(needMore()||!windsorDirectEnabled()){
    try{
      const native=await snapchatAdsCampaignDetails(sql,{accountId,campaignId,identityOnly:true});
      const nativeCatalog=catalogHierarchy([{accountId,id:campaignId,name:native.campaignName,objective:native.objective}],
        native.groups.map(g=>({...g,campaignId})),native.ads.map(a=>({...a,campaignId})));
      nativeCatalog.incomplete||=native.incomplete;
      add('Snapchat Ads API',nativeCatalog);
      if(native.incomplete)issues.push('بعض صفحات إعلانات Snapchat Ads لم تعد كاملة.');
    }catch{issues.push('القراءة المباشرة من Snapchat Ads غير متاحة لهذا الحساب؛ تحقق من صلاحية Ads API.');}
  }
  // A running campaign may already have a group while its ads are not exposed yet. The same read the
  // Direct Publish page uses returns that group, so the link wizard can show it instead of «no groups».
  if(windsorDirectEnabled()&&!before.groups.length&&!catalogs.some(c=>c.items.some(item=>item.groups.length))){
    try{
      const seen=await windsorDirectCampaignDetails({accountId,campaignId,datePreset:'last_90d',fresh:true,knownCampaign:before.campaignName?{name:before.campaignName}:undefined});
      if(seen.groups.length)await syncTrackingCatalog(sql,'snapchat',accountId,campaignId,seen,seen.campaignName||before.campaignName,seen.objective,true);
    }catch{issues.push('تعذر قراءة مجموعات الحملة من Windsor.ai.');}
  }
  const items=catalogs.flatMap(c=>c.items);
  if(items.length){
    const merged:AccountCatalog={items,incomplete:catalogs.some(c=>c.incomplete)};
    const known=await sql<{account_id:string;campaign_id:string;group_id:string;ad_id:string}[]>`select account_id,campaign_id,group_id,ad_id from marketing.ad_tracking_catalog where provider='snapchat' and group_id<>''`;
    const safe=excludeConflictingWideParents(merged,known);
    for(const item of safe.items)await syncTrackingCatalog(sql,'snapchat',accountId,campaignId,item,item.campaign.name||before.campaignName,item.campaign.objective,true);
    if(safe.incomplete)issues.push('بعض المعرفات لم تكتمل أو استُبعدت بسبب تعارض العلاقات.');
  }
  const details=await publishCatalogDetails(sql,'snapchat',accountId,campaignId);
  const warnings=[...details.warnings];
  if(sources.length&&details.ads.length)warnings.push(`مصدر المعرفات المتاحة: ${[...new Set(sources)].join(' · ')}.`);
  // A native access failure is not a failed link when Windsor provided IDs.
  const missing=details.groups.some(g=>!details.ads.some(a=>a.groupId===g.groupId));
  if(!details.ads.length||missing)warnings.push(...issues,'لم يرجع المصدر المتصل كل معرفات الإعلانات لهذه الحملة؛ لا يمكن استكمال ربط إعلان غير موثق.');
  return {...details,warnings:[...new Set(warnings)],refreshed:true};
}
