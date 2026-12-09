import { withAdSyncDeadline } from './_ad-sync-deadline.js';
import { createHash } from 'node:crypto';
import type { VercelRequest } from '@vercel/node';
import { tryWithDatabaseAdvisoryLock } from './_db.js';
import { clean, directProviderConfig, loadConnection, type DirectProvider, type DirectStoreKey, type Sql } from './_direct-social.js';
import { metaAdsOverview, metaCatalogAccounts } from './_direct-meta.js';
import { tiktokAdsOverview, tiktokCatalogAccounts } from './_direct-tiktok-ads.js';
import { googleAdsOverview, googleCatalogAccounts } from './_direct-google-ads.js';
import { snapchatAdsOverview, snapchatCatalogAccounts } from './_direct-snapchat.js';
import { windsorDirectEnabled, windsorDirectOverview } from './_direct-windsor-snapchat.js';
import { syncTrackingCatalog, trackingStart } from './_forward-ad-tracking.js';
import { rotateCatalogWork, type AccountCatalog } from './_ad-catalog-normalize.js';

type Provider='meta'|'tiktok'|'snapchat'|'google';
type Query={adAccountId?:string;datePreset?:string;since?:string;until?:string;forceRefresh?:boolean};
type Snapshot=Record<string,any>;
const canonical=(p:DirectProvider):Provider=>p==='youtube'?'google':p;
const store=(p:Provider):DirectStoreKey=>p==='google'?'google_ads':p==='tiktok'?'tiktok_ads':p;
const lockKey=(p:Provider)=>`marketing:ad-tracking-auto-sync:${p}`;
const day=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const toIso=(v:unknown)=>v instanceof Date?v.toISOString():typeof v==='string'?v:'';
const defaultPeriod=(q:Query)=>!q.since&&!q.until&&(!q.datePreset||q.datePreset==='last_30d');
const defaultQuery=(q:Query)=>defaultPeriod(q)&&(!q.adAccountId||q.adAccountId==='all');
const MAX_AGE=2*60*60*1000;
export async function autoSyncReady(sql:Sql){const [r]=await sql<{ready:boolean}[]>`select to_regclass('marketing.ad_tracking_sync_state') is not null as ready`;return Boolean(r?.ready);}
async function connectionKey(sql:Sql,p:Provider){
  if(p==='snapchat'&&windsorDirectEnabled())return createHash('sha256').update(JSON.stringify(['windsor',process.env.WINDSOR_SNAPCHAT_API_KEY,process.env.WINDSOR_SNAPCHAT_CURRENCY])).digest('hex');
  const row=await loadConnection(sql,store(p));
  if(!row?.connected||!row.access_token_encrypted)return '';
  return createHash('sha256').update(JSON.stringify([p,row.account_id,toIso(row.connected_at)])).digest('hex');
}
async function getState(sql:Sql,p:Provider,key:string){
  if(!key)return null;
  const [r]=await sql<any[]>`select overview,overview_day::text,overview_at,catalog_at,catalog_status,last_attempt_at from marketing.ad_tracking_sync_state where provider=${p} and connection_key=${key}`;
  return r||null;
}
function usable(state:any){return Boolean(state?.overview&&state.overview_day===day()&&Date.now()-Date.parse(toIso(state.overview_at))<=MAX_AGE);}
function withInfo(payload:Snapshot,state:any,source:'cache'|'live',warning=''){
  return {...payload,warnings:[...(Array.isArray(payload.warnings)?payload.warnings:[]),...(warning?[warning]:[])],
    autoSync:{source,overviewAt:toIso(state?.overview_at),catalogAt:toIso(state?.catalog_at),status:state?.catalog_status||'pending',intervalMinutes:30}};
}
async function saveOverview(sql:Sql,p:Provider,key:string,payload:Snapshot,expectedDay:string):Promise<boolean>{
  // Only public campaign results are stored. Never retain raw responses, secrets or media URLs.
  if(!key||key!==await connectionKey(sql,p)||expectedDay!==day()||payload.connection?.connected===false)return false;
  const publicPayload={...payload};delete publicPayload.connection;delete publicPayload.autoSync;
  await sql`insert into marketing.ad_tracking_sync_state(provider,connection_key,overview,overview_day,overview_at)
    values(${p},${key},${sql.json(publicPayload)},${expectedDay}::date,now()) on conflict(provider) do update set
    overview=excluded.overview,overview_day=excluded.overview_day,overview_at=excluded.overview_at,
    catalog_at=case when marketing.ad_tracking_sync_state.connection_key=excluded.connection_key then marketing.ad_tracking_sync_state.catalog_at else null end,
    catalog_status=case when marketing.ad_tracking_sync_state.connection_key=excluded.connection_key then marketing.ad_tracking_sync_state.catalog_status else 'pending' end,
    connection_key=excluded.connection_key`;
  return true;
}
async function attachConnection(sql:Sql,request:VercelRequest,p:Provider,payload:Snapshot){
  if(p!=='google'&&p!=='tiktok')return payload;
  const row=await loadConnection(sql,store(p)),config=directProviderConfig(store(p),request);
  return {...payload,connection:{configured:config.configured,missing:config.missing,redirectUri:config.redirectUri,
    connected:Boolean(row?.connected&&row.access_token_encrypted),accountName:clean(row?.account_name),lastError:clean(row?.last_error)}};
}
export async function syncWindsorCatalog(sql:Sql,result:Awaited<ReturnType<typeof windsorDirectOverview>>){
  // Keep exact provider-verified IDs. No CRM customer/request/event changes.
  for(let i=0;i<result.catalog.length;i+=5)await Promise.all(result.catalog.slice(i,i+5).map(item=>
    syncTrackingCatalog(sql,'snapchat',item.campaign.accountId,item.campaign.id,item,item.campaign.name,item.campaign.objective)));
}
async function liveOverview(sql:Sql,request:VercelRequest,p:Provider,q:Query):Promise<Snapshot>{
  const opts={adAccountId:clean(q.adAccountId),datePreset:clean(q.datePreset),since:clean(q.since),until:clean(q.until)};
  if(p==='google')return googleAdsOverview(sql,request,opts);
  if(p==='meta')return metaAdsOverview(sql,opts);
  if(p==='tiktok')return tiktokAdsOverview(sql,request,opts);
  if(!windsorDirectEnabled())return snapchatAdsOverview(sql,opts.adAccountId);
  const result=await windsorDirectOverview({accountId:opts.adAccountId,datePreset:opts.datePreset,since:opts.since,until:opts.until,fresh:q.forceRefresh===true});
  try{await syncWindsorCatalog(sql,result);}catch{result.payload.warnings.push('تعذر تحديث مرجع التتبع الإعلاني؛ أعد التحديث أو افتح تفاصيل الحملة.');}
  return result.payload;
}
/** Default landing view is served from the shared DB snapshot, across serverless instances.
 * Custom dates and other account views retain the original exact live-query semantics. */
export async function adCampaignOverview(sql:Sql,request:VercelRequest,provider:DirectProvider,q:Query):Promise<Snapshot>{
  const p=canonical(provider);
  const windsorAccount=p==='snapchat'&&windsorDirectEnabled()&&defaultPeriod(q)&&!defaultQuery(q)&&!q.forceRefresh;
  if((!defaultQuery(q)&&!windsorAccount)||(p==='snapchat'&&!windsorDirectEnabled()))return liveOverview(sql,request,p,q);
  let ready=false,key='',state:any=null;
  try{ready=await autoSyncReady(sql);if(ready){key=await connectionKey(sql,p);state=await getState(sql,p,key);}}catch{ready=false;}
  if(!ready||!key)return liveOverview(sql,request,p,q);
  // The Windsor all-account snapshot already contains this exact period for each account.
  if(windsorAccount){
    if(!usable(state))return liveOverview(sql,request,p,q);
    const accountId=clean(q.adAccountId),payload=state.overview;
    const accounts=[...(payload.accounts||[])];
    if(!accounts.some(a=>a.id===accountId))accounts.push({id:accountId,accountId,name:accountId,currency:'',statusLabel:'',active:false,campaignCount:0});
    return withInfo({...payload,accounts,selectedAccountId:accountId,campaigns:(payload.campaigns||[]).filter(c=>c.accountId===accountId)},state,'cache');
  }
  if(!q.forceRefresh&&usable(state))return attachConnection(sql,request,p,withInfo(state.overview,state,'cache',Date.now()-Date.parse(toIso(state.overview_at))>35*60_000?'تعرض آخر نسخة محفوظة؛ قد تكون البيانات متأخرة.':''));
  const expectedDay=day();
  const lock=await tryWithDatabaseAdvisoryLock(lockKey(p),async()=>{
    // A different tab may have populated the cache before acquiring the lock.
    const current=await getState(sql,p,key);
    if(!q.forceRefresh&&usable(current))return attachConnection(sql,request,p,withInfo(current.overview,current,'cache'));
    try{
      const payload=await liveOverview(sql,request,p,q);
      if(payload.connection?.connected!==false&&!(payload.accountErrors?.length)){
        try{await saveOverview(sql,p,key,payload,expectedDay);}catch{/* read view remains available even if cache write fails */}
      }
      return withInfo(payload,{...current,overview_at:new Date()},'live');
    }catch(error){if(usable(current))return attachConnection(sql,request,p,withInfo(current.overview,current,'cache','تعذر تحديث البيانات؛ يتم عرض آخر نسخة محفوظة.'));throw error;}
  });
  if(lock.acquired&&lock.result)return lock.result;
  const latest=await getState(sql,p,key);
  if(usable(latest))return attachConnection(sql,request,p,withInfo(latest.overview,latest,'cache','توجد مزامنة جارية؛ يتم عرض آخر نسخة محفوظة.'));
  // No concurrent live request against the same provider on a cold cache.
  throw new Error('المزامنة الأولى للحملات جارية؛ أعد فتح الحملات بعد اكتمالها.');
}
async function recordAttempt(sql:Sql,p:Provider,key:string){
  await sql`insert into marketing.ad_tracking_sync_state(provider,connection_key,last_attempt_at,catalog_status) values(${p},${key},now(),'running')
    on conflict(provider) do update set last_attempt_at=now(),catalog_status='running',
    overview=case when marketing.ad_tracking_sync_state.connection_key=excluded.connection_key then marketing.ad_tracking_sync_state.overview else null end,
    overview_day=case when marketing.ad_tracking_sync_state.connection_key=excluded.connection_key then marketing.ad_tracking_sync_state.overview_day else null end,
    overview_at=case when marketing.ad_tracking_sync_state.connection_key=excluded.connection_key then marketing.ad_tracking_sync_state.overview_at else null end,
    catalog_at=case when marketing.ad_tracking_sync_state.connection_key=excluded.connection_key then marketing.ad_tracking_sync_state.catalog_at else null end,
    connection_key=excluded.connection_key`;
}
export async function runAdTrackingSync(sql:Sql,request:VercelRequest,p:Provider){
  if(process.env.AD_TRACKING_AUTO_SYNC_ENABLED==='false')return {ok:true,provider:p,skipped:'disabled'};
  if(!await autoSyncReady(sql)||!await trackingStart(sql))return {ok:false,provider:p,skipped:'schema_or_activation_missing'};
  const key=await connectionKey(sql,p);if(!key)return {ok:true,provider:p,skipped:'not_connected'};
  const lock=await tryWithDatabaseAdvisoryLock(lockKey(p),()=>withAdSyncDeadline(95_000,async()=>{
    const prior=await getState(sql,p,key);
    if(prior?.last_attempt_at&&Date.now()-Date.parse(toIso(prior.last_attempt_at))<20*60_000)return {ok:true,provider:p,skipped:'recent_attempt'};
    await recordAttempt(sql,p,key);
    const start=Date.now(),expectedDay=day(),counts={campaigns:0,groups:0,ads:0};
    let errors=0,incomplete=false,overviewSaved=false;
    // Stop starting new accounts well before the existing 120s Vercel function limit.
    const canStart=()=>Date.now()-start<65_000;
    const consume=async(catalog:AccountCatalog)=>{
      if(key!==await connectionKey(sql,p))throw new Error('connection changed');
      for(const item of rotateCatalogWork(catalog.items,i=>i.campaign.id)){
        if(Date.now()-start>90_000){incomplete=true;break;}
        await syncTrackingCatalog(sql,p,item.campaign.accountId,item.campaign.id,item,item.campaign.name,item.campaign.objective);
        counts.campaigns++;counts.groups+=item.groups.length;counts.ads+=item.ads.length;
      }
      incomplete||=catalog.incomplete;
    };
    try{
      if(p==='snapchat'&&windsorDirectEnabled()){
        // Three <=9-field requests, not ad-by-ad or per-campaign. Reuse for the landing view.
        const result=await windsorDirectOverview({accountId:'all',datePreset:'last_30d'});
        if(key!==await connectionKey(sql,p))throw new Error('connection changed');
        await syncWindsorCatalog(sql,result);
        for(const item of result.catalog){counts.campaigns++;counts.groups+=item.groups.length;counts.ads+=item.ads.length;}
        incomplete=Boolean(result.payload.warnings.some(w=>w.includes('استبعاد سجلات')));
        overviewSaved=await saveOverview(sql,p,key,result.payload,expectedDay);
      }else{
        const fn=p==='meta'?metaCatalogAccounts:p==='tiktok'?tiktokCatalogAccounts:p==='google'?googleCatalogAccounts:snapchatCatalogAccounts;
        const result=await fn(sql,consume,canStart);errors+=result.errors;incomplete||=result.incomplete;
        // Refresh display metrics only when time permits; they are not required to match CRM.
        if(p!=='snapchat'&&errors===0&&Date.now()-start<20_000){
          try{const payload=await liveOverview(sql,request,p,{adAccountId:'all',datePreset:'last_30d'});
            if(payload.connection?.connected!==false&&!payload.accountErrors?.length){overviewSaved=await saveOverview(sql,p,key,payload,expectedDay);}
          }catch{/* last good display cache remains valid */}
        }
      }
    }catch{errors++;}
    const status=errors||incomplete?'partial':'success';
    // No customer data is read or changed here. The existing resolved VIEW sees new IDs automatically.
    await sql`update marketing.ad_tracking_sync_state set catalog_at=case when ${status}='success' then now() else catalog_at end,
      catalog_status=${status},campaign_count=${counts.campaigns},group_count=${counts.groups},ad_count=${counts.ads},error_count=${errors}
      where provider=${p} and connection_key=${key}`;
    return {ok:errors===0&&!incomplete,provider:p,status,...counts,errors,incomplete,overviewSaved,elapsedMs:Date.now()-start};
  }));
  return lock.acquired?lock.result:{ok:true,provider:p,skipped:'in_progress'};
}
