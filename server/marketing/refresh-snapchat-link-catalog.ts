import type { getSql } from '../_db.js';
import { publishCatalogDetails, publishCatalogIdentity } from '../_publish-campaign-catalog.js';
import { snapchatAdsCampaignDetails } from '../_direct-snapchat.js';
import { windsorDirectCatalog90, windsorDirectEnabled } from '../_direct-windsor-snapchat.js';
import { catalogHierarchy, type AccountCatalog } from '../_ad-catalog-normalize.js';
import { excludeConflictingWideParents } from '../_ad-tracking-auto-sync.js';
import { syncTrackingCatalog } from '../_forward-ad-tracking.js';

type Sql=ReturnType<typeof getSql>;
/** Explicit POST, separate from the read-only GET and the CRM. Fetch verified
 * identities for only the chosen campaign, even before it has delivery stats. */
export async function refreshSnapchatLinkCatalog(sql:Sql,accountInput:unknown,campaignInput:unknown){
  const {accountId,campaignId}=publishCatalogIdentity('snapchat',accountInput,campaignInput);
  // Require an existing catalog campaign before making any provider request.
  const before=await publishCatalogDetails(sql,'snapchat',accountId,campaignId);
  const catalogs:AccountCatalog[]=[];
  const warnings:string[]=[];
  try{
    const native=await snapchatAdsCampaignDetails(sql,{accountId,campaignId,identityOnly:true});
    catalogs.push(catalogHierarchy([{accountId,id:campaignId,name:native.campaignName,objective:native.objective}],
      native.groups.map(g=>({...g,campaignId})),native.ads.map(a=>({...a,campaignId}))));
    if(native.incomplete)catalogs[0].incomplete=true;
    if(native.incomplete)warnings.push('سناب شات لم يرجع جميع صفحات الإعلانات.');
  }catch{warnings.push('تعذر جلب المعرفات من Snapchat Ads مباشرة؛ تحقق من ربط الحساب الإعلاني.');}
  // Windsor is an additional source when the native connector is unavailable,
  // incomplete, or has not covered a previously empty group.
  const nativeCatalog=catalogs[0];
  const needsFallback=!nativeCatalog||nativeCatalog.incomplete||!nativeCatalog.items.some(item=>item.ads.length)||
    before.groups.some(g=>!nativeCatalog.items.some(item=>item.ads.some(a=>a.groupId===g.groupId)));
  if(needsFallback&&windsorDirectEnabled()){
    try{
      const wide=await windsorDirectCatalog90(true);
      catalogs.push({...wide,items:wide.items.filter(item=>item.campaign.accountId===accountId&&item.campaign.id===campaignId)});
    }catch{warnings.push('تعذر تحديث معرفات Windsor.ai في آخر 90 يومًا.');}
  }
  const items=catalogs.flatMap(c=>c.items);
  if(!items.length)throw new Error(warnings.join(' ')||'لم يرجع المصدر أي معرفات موثقة للحملة المحددة.');
  const merged:AccountCatalog={items,incomplete:catalogs.some(c=>c.incomplete)};
  const known=await sql<{account_id:string;campaign_id:string;group_id:string;ad_id:string}[]>`select account_id,campaign_id,group_id,ad_id from marketing.ad_tracking_catalog where provider='snapchat' and group_id<>''`;
  const safe=excludeConflictingWideParents(merged,known);
  // Never delete/replace historical identities or change a tracking binding.
  for(const item of safe.items)await syncTrackingCatalog(sql,'snapchat',accountId,campaignId,item,item.campaign.name,item.campaign.objective,true);
  const details=await publishCatalogDetails(sql,'snapchat',accountId,campaignId);
  if(safe.incomplete)warnings.push('تم استبعاد المعرفات غير المكتملة أو ذات العلاقات المتعارضة.');
  if(!details.ads.length)warnings.push('لم يتوفر إعلان فعلي موثق بعد. لا يمكن الربط باسم الإعلان فقط.');
  return {...details,warnings:[...new Set([...details.warnings,...warnings])],refreshed:true};
}
