/** Direct Publish reads the same permanent identity catalog used by preparation
 * and reports. Period responses provide metrics only; never copy metrics from
 * wider discovery or a previous reporting period. */
import type {getSql} from './_db.js';
import {listPublishCatalog,readPublishCampaign} from './_publish-campaign-catalog.js';
import {trackingId,trackingProvider,syncTrackingCatalog} from './_forward-ad-tracking.js';
import {windsorDirectEnabled} from './_direct-windsor-snapchat.js';
import {refreshWindsorCatalogForDirect} from './_ad-tracking-auto-sync.js';
import type {PublishCatalogCampaign} from '../shared/publish-campaign-catalog.js';
type Sql=ReturnType<typeof getSql>;
type Row=Record<string,any>;
const clean=(v:unknown)=>typeof v==='string'?v.trim():'';
export const directCatalogProvider=(p:string)=>trackingProvider(p==='youtube'?'google':p);
const accountKey=(p:string,v:unknown)=>trackingId(v,'account',p);
const campaignKey=(p:string,a:unknown,c:unknown)=>JSON.stringify([accountKey(p,a),trackingId(c,'campaign',p)]);
const campaignMetrics=['impressions','reach','frequency','clicks','linkClicks','spend','ctr','cpm','cpc','leads','messages','videoViews','engagement','purchases','conversions','results','costPerResult'];
const adMetrics=['spend','impressions','clicks','reach','leads','results','videoViews','interactions','ctr','costPerResult'];
const absent=(fields:string[])=>Object.fromEntries(fields.map(k=>[k,null]));
export function mergeDirectCampaignOverview(provider:string,payload:Row,rows:PublishCatalogCampaign[],requested='all'){
  if(payload.connection?.connected===false)return payload;
  const p=directCatalogProvider(provider),scope=accountKey(p,requested),all=scope===''||scope==='all';
  const accounts=new Map<string,Row>((payload.accounts||[]).map((a:Row)=>[accountKey(p,a.id||a.accountId),{...a}]));
  const campaigns=new Map<string,Row>();
  for(const c of payload.campaigns||[]){const a=accountKey(p,c.accountId),id=trackingId(c.id,'campaign',p);if(a&&id&&(all||a===scope))campaigns.set(campaignKey(p,a,id),c);}
  let missing=0;
  for(const c of rows){
    if(c.platform!==p||(!all&&c.accountId!==scope))continue;
    let a=accounts.get(c.accountId);
    // Native APIs enumerate connected accounts even without period activity.
    // Windsor's account list is itself period-based; its verified catalog is the fallback.
    if(!a&&payload.source==='windsor'){a={id:c.accountId,accountId:c.accountId,name:c.accountName||c.accountId,currency:'',statusLabel:'',active:false};accounts.set(c.accountId,a);}
    if(!a)continue;
    const k=campaignKey(p,c.accountId,c.campaignId);
    if(campaigns.has(k))continue;
    missing++;
    campaigns.set(k,{id:c.campaignId,name:c.campaignName,accountId:p==='meta'?`act_${c.accountId}`:c.accountId,accountName:a.name||c.accountName,currency:a.currency||'',status:'UNKNOWN',objective:c.objective,dailyBudget:null,lifetimeBudget:null,startTime:c.startDate||'',stopTime:c.endDate||'',updatedTime:'',...absent(campaignMetrics),resultLabel:'',hasDelivery:false,catalogOnly:true});
  }
  for(const [id,a] of accounts){if(all||id===scope)a.campaignCount=[...campaigns.values()].filter(c=>accountKey(p,c.accountId)===id).length;}
  return {...payload,accounts:[...accounts.values()],campaigns:[...campaigns.values()],warnings:[...new Set([...(payload.warnings||[]),...(missing?['تظهر الحملات المحفوظة دون نتائج متاحة للفترة؛ علامة — لا تعني صفرًا.']:[])])]};
}
export function mergeDirectCampaignDetails(details:Row,saved:{groups:Row[];ads:Row[];warnings?:string[]}){
  const groups=new Map<string,Row>(),ads=new Map<string,Row>();
  for(const g of saved.groups)groups.set(g.groupId,{...g});
  for(const g of details.groups||[])groups.set(g.groupId,{...groups.get(g.groupId),...g});
  let missing=0;
  for(const a of saved.ads){if(!groups.has(a.groupId))continue;ads.set(a.adId,{...a,...absent(adMetrics),resultLabel:'',catalogOnly:true});}
  for(const a of details.ads||[]){
    const previous=ads.get(a.adId);
    // The catalog will not accept a different parent for a known ID. Do not
    // merge any period metrics into a different group.
    if(previous&&previous.groupId!==a.groupId){ads.delete(a.adId);continue;}
    if(!groups.has(a.groupId))groups.set(a.groupId,{groupId:a.groupId,groupName:a.groupName||a.groupId,status:'',adCount:0});
    ads.set(a.adId,{...previous,...a,catalogOnly:false});
  }
  for(const a of ads.values())if(a.catalogOnly)missing++;
  for(const g of groups.values())g.adCount=0;
  for(const a of ads.values())groups.get(a.groupId)!.adCount++;
  return {...details,groups:[...groups.values()],ads:[...ads.values()],warnings:[...new Set([...(details.warnings||[]),...(missing?['بعض الإعلانات من المرجع المحفوظ؛ لا تتوفر نتائجها في الفترة المحددة.']:[]),...(saved.warnings||[]).filter(w=>!w.includes('لا توجد إعلانات موثقة')||!ads.size)])]};
}
export async function includeDirectCatalog(sql:Sql,provider:string,payload:Row,query:Row){
  const p=directCatalogProvider(provider);if(!p||payload.connection?.connected===false)return payload;
  try{
    // Save new campaign IDs from the actual provider response before adding
    // catalog-only rows. Existing group/ad associations are never replaced.
    let catalog=await listPublishCatalog(sql,p);
    const existing=new Set(catalog.rows.map(c=>campaignKey(p,c.accountId,c.campaignId)));
    const discovered=(payload.campaigns||[]).filter((c:Row)=>trackingId(c.id,'campaign',p)&&accountKey(p,c.accountId)&&!existing.has(campaignKey(p,c.accountId,c.id)));
    for(let i=0;i<discovered.length;i+=5)await Promise.all(discovered.slice(i,i+5).map((c:Row)=>syncTrackingCatalog(sql,p,c.accountId,c.id,{groups:[],ads:[]},c.name,c.objective,true)));
    if(discovered.length)catalog=await listPublishCatalog(sql,p);
    if(p==='snapchat'&&windsorDirectEnabled()){
      try{
        const result=await refreshWindsorCatalogForDirect(sql,query.forceRefresh===true);
        if(result?.status==='success'||result?.status==='partial')catalog=await listPublishCatalog(sql,p);
        if(result?.status==='partial'||result?.status==='unavailable')payload={...payload,warnings:[...(payload.warnings||[]),'لم يكتمل تحديث مرجع Windsor المستقل؛ تظهر المعرفات المحفوظة.']};
      }catch{payload={...payload,warnings:[...(payload.warnings||[]),'تعذر تحديث مرجع Windsor المستقل؛ تظهر المعرفات المحفوظة.']};}
    }
    return mergeDirectCampaignOverview(provider,payload,catalog.rows,clean(query.adAccountId)||'all');
  }catch{return {...payload,warnings:[...(payload.warnings||[]),'تعذر قراءة المرجع الإعلاني المحفوظ؛ نتائج الفترة المعروضة لا تمثل كل المعرفات.']};}
}
export async function readDirectCatalogDetails(sql:Sql,provider:string,accountId:string,campaignId:string){
  const p=directCatalogProvider(provider);
  return readPublishCampaign(sql,p,accountKey(p,accountId),trackingId(campaignId,'campaign',p));
}
export async function includeDirectCatalogDetails(sql:Sql,provider:string,accountId:string,campaignId:string,details:Row){
  try{return mergeDirectCampaignDetails(details,await readDirectCatalogDetails(sql,provider,accountId,campaignId));}
  catch{return {...details,warnings:[...(details.warnings||[]),'تعذر قراءة المعرفات المحفوظة لهذه الحملة.']};}
}
/** X / LinkedIn reads are period based; saved campaigns stay listed without figures for the chosen period. */
export async function includeAdsCatalogCampaigns(sql:Sql,platform:string,payload:Row,requested:string){
  if(payload.configured===false)return payload;
  try{
    const rows=(await listPublishCatalog(sql,platform)).rows;
    const accounts=new Map<string,Row>((payload.accounts||[]).map((a:Row)=>[String(a.id),a]));
    for(const c of rows)if(!accounts.has(c.accountId))accounts.set(c.accountId,{id:c.accountId,name:c.accountName||c.accountId,currency:''});
    const selected=accounts.has(requested)?requested:(payload.selectedAccountId||[...accounts.keys()][0]||'');
    const campaigns=(payload.campaigns||[]).filter((c:Row)=>String(c.accountId)===selected);
    const listed=new Set(campaigns.map((c:Row)=>String(c.id)));
    for(const c of rows)if(c.accountId===selected&&!listed.has(c.campaignId))campaigns.push({id:c.campaignId,name:c.campaignName,accountId:c.accountId,accountName:c.accountName,currency:'',status:'UNKNOWN',objective:c.objective,impressions:null,clicks:null,engagements:null,leads:null,spend:null,spendSar:null,catalogOnly:true});
    return {...payload,accounts:[...accounts.values()],selectedAccountId:selected,campaigns,note:campaigns.length?'':payload.note};
  }catch{return payload;}
}
