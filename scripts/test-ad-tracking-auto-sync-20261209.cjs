'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const ts=require('typescript');
const {createLoader}=require('./marketing-workflow-test-support.cjs');
const root=path.resolve(__dirname,'..');
const providerList=['meta','tiktok','google','snapchat'];
const calls=[],state=new Map(),writes=[];
let lockAvailable=true,ready=true,activated=true,connected=true,failOverview=false,failCatalog=false,failWide=false;
const day=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const sql=async(strings,...values)=>{
  const q=strings.join('?').replace(/\s+/g,' ').trim();
  assert(!/(?:update|insert into|delete from)\s+crm\./i.test(q));
  if(q.includes('to_regclass'))return [{ready}];
  if(q.startsWith('select wide_connection_key,')){const r=state.get('snapchat');return r&&r.connection_key===values[0]?[{...r}]:[];}
  if(q.startsWith('select account_id,campaign_id,group_id,ad_id from marketing.ad_tracking_catalog'))return [];
  if(q.startsWith('select overview,')){const r=state.get(values[0]);return r&&r.connection_key===values[1]?[{...r}]:[];}
  if(q.startsWith('insert into marketing.ad_tracking_sync_state')){
    const [p,key]=values,old=state.get(p),r=old?.connection_key===key?old:{provider:p,connection_key:key};
    if(q.includes('last_attempt_at,catalog_status')){r.last_attempt_at=new Date();r.catalog_status='running';}
    else{r.overview=values[2];r.overview_day=values[3];r.overview_at=new Date();}
    state.set(p,r);return [];
  }
  if(q.startsWith('update marketing.ad_tracking_sync_state set wide_catalog_at=')){
    const r=state.get('snapchat');
    if(q.includes('wide_last_attempt_at=now()')){if(r.wide_connection_key!==values[0])r.wide_catalog_at=null;r.wide_connection_key=values[1];r.wide_last_attempt_at=new Date();r.wide_catalog_status='running';}
    else{const [status,_,campaigns,groups,ads]=values;r.wide_catalog_status=status;if(status==='success')r.wide_catalog_at=new Date();Object.assign(r,{wide_campaign_count:campaigns,wide_group_count:groups,wide_ad_count:ads});}
    return [];
  }
  if(q.startsWith('update marketing.ad_tracking_sync_state')){
    const [status,_,campaigns,groups,ads,errors,p,key]=values,r=state.get(p);
    assert.equal(r.connection_key,key);Object.assign(r,{catalog_status:status,campaigns,groups,ads,errors});if(status==='success')r.catalog_at=new Date();return [];
  }
  throw Error('Unexpected SQL: '+q);
};sql.json=x=>x;
const catalog=p=>({items:[{campaign:{accountId:p+'-account',id:p+'-campaign',name:'Campaign '+p,objective:'LEADS'},groups:[{campaignId:p+'-campaign',groupId:'group-a',groupName:'Group'}],ads:[{campaignId:p+'-campaign',groupId:'group-a',groupName:'Group',adId:'ad-a',name:'Ad'}]}],incomplete:false});
const payload=p=>({ok:true,source:p==='snapchat'?'windsor':p,accounts:[{id:p+'-account'}],campaigns:[{id:p+'-campaign',accountId:p+'-account'}],accountErrors:[],warnings:[]});
const readOverview=p=>async()=>{calls.push('overview:'+p);if(failOverview)throw Error('provider down');return payload(p);};
const readCatalog=p=>async(_sql,consume,canStart)=>{calls.push('catalog:'+p);assert(canStart());if(failCatalog)throw Error('provider down');await consume(catalog(p));return {errors:0,incomplete:false};};
const stubs={
 'server/_db.ts':{tryWithDatabaseAdvisoryLock:async(_k,fn)=>lockAvailable?{acquired:true,result:await fn()}:{acquired:false},getSql:()=>sql},
 'server/_auth.ts':{safeSecretEquals:(a,b)=>a===b},
 'server/_direct-social.ts':{clean:v=>String(v??'').trim(),directProviderConfig:()=>({configured:true,missing:[],redirectUri:'https://example.test'}),loadConnection:async()=>connected?{connected:true,account_id:'account',connected_at:'2026-12-09T10:00:00Z',access_token_encrypted:'never-store-this-token'}:null},
 'server/_direct-meta.ts':{metaAdsOverview:readOverview('meta'),metaCatalogAccounts:readCatalog('meta')},
 'server/_direct-tiktok-ads.ts':{tiktokAdsOverview:readOverview('tiktok'),tiktokCatalogAccounts:readCatalog('tiktok')},
 'server/_direct-google-ads.ts':{googleAdsOverview:readOverview('google'),googleCatalogAccounts:readCatalog('google')},
 'server/_direct-snapchat.ts':{snapchatAdsOverview:readOverview('snapchat-native'),snapchatCatalogAccounts:readCatalog('snapchat-native')},
 'server/_direct-windsor-snapchat.ts':{windsorDirectEnabled:()=>connected,windsorDirectOverview:async()=>{calls.push('overview:snapchat');if(failOverview)throw Error('provider down');return {payload:payload('snapchat'),catalog:catalog('snapchat').items};},windsorDirectCatalog90:async()=>{calls.push('wide:snapchat');if(failWide)throw Error('wide down');return catalog('snapchat-wide');}},
 'server/_forward-ad-tracking.ts':{trackingStart:async()=>activated?'2026-12-09T14:00:52Z':null,syncTrackingCatalog:async(_sql,p,account,campaign,details,_name,_objective,discoveryOnly)=>writes.push({p,account,campaign,details,discoveryOnly})},
};
const load=createLoader(root,stubs),{adCampaignOverview,runAdTrackingSync,windsorWideDue,excludeConflictingWideParents}=load('server/_ad-tracking-auto-sync.ts');
const {catalogHierarchy,catalogId}=load('server/_ad-catalog-normalize.ts');
const {adTrackingCron}=load('server/internal/ad-tracking-sync.ts');
const {withAdSyncDeadline,adSyncTimeout}=load('server/_ad-sync-deadline.ts');
(async()=>{
 const env=process.env.AD_TRACKING_AUTO_SYNC_ENABLED;delete process.env.AD_TRACKING_AUTO_SYNC_ENABLED;
 try{
  const c={accountId:'act_2464725157220404',id:'120248266396520384',name:'Campaign',objective:'LEADS'},g={campaignId:c.id,groupId:'120248266396510384',groupName:'Group'},a={...g,adId:'120248266396500384',name:'Ad'};
  const hierarchy=catalogHierarchy([c],[g],[a,a]);assert.equal(hierarchy.items[0].ads.length,1);assert.equal(hierarchy.items[0].ads[0].adId,a.adId);
  const bad=catalogHierarchy([c,{...c,id:'other'}],[g,{...g,campaignId:'other'}],[a]);assert.equal(bad.items[0].ads.length,0);assert(bad.incomplete);assert.equal(catalogId(9007199254740992),'');assert.equal(catalogId('1e15'),'');
  const wideFixture=catalog('snapchat');
  const rejected=excludeConflictingWideParents(wideFixture,[{account_id:'snapchat-account',campaign_id:'different-campaign',group_id:'group-a',ad_id:'ad-a'}]);
  assert(rejected.incomplete);assert.equal(rejected.items[0].groups.length,0);assert.equal(rejected.items[0].ads.length,0);
  const rejectedAd=excludeConflictingWideParents(wideFixture,[{account_id:'snapchat-account',campaign_id:'snapchat-campaign',group_id:'different-group',ad_id:'ad-a'}]);
  assert(rejectedAd.incomplete);assert.equal(rejectedAd.items[0].groups.length,1);assert.equal(rejectedAd.items[0].ads.length,0);
  assert.equal(windsorWideDue({wide_connection_key:'key',wide_catalog_status:'success',wide_catalog_at:'2026-12-09T21:00:00Z',wide_last_attempt_at:'2026-12-09T21:00:00Z'},'key',new Date('2026-12-10T12:00:00Z')),false);
  assert.equal(windsorWideDue({wide_connection_key:'old',wide_catalog_status:'success'},'new'),true);
  const request={headers:{host:'example.test'},method:'GET'};
  assert.equal(adSyncTimeout(25_000),25_000);await withAdSyncDeadline(500,async()=>assert(adSyncTimeout(25_000)<=500));
  ready=false;assert.equal((await runAdTrackingSync(sql,request,'meta')).skipped,'schema_or_activation_missing');ready=true;
  activated=false;assert.equal((await runAdTrackingSync(sql,request,'meta')).skipped,'schema_or_activation_missing');activated=true;
  process.env.AD_TRACKING_AUTO_SYNC_ENABLED='false';assert.equal((await runAdTrackingSync(sql,request,'meta')).skipped,'disabled');delete process.env.AD_TRACKING_AUTO_SYNC_ENABLED;
  connected=false;assert.equal((await runAdTrackingSync(sql,request,'meta')).skipped,'not_connected');connected=true;
  lockAvailable=false;assert.equal((await runAdTrackingSync(sql,request,'meta')).skipped,'in_progress');lockAvailable=true;
  for(const p of providerList){const result=await runAdTrackingSync(sql,request,p);assert.equal(result.ok,true);assert.equal(result.ads,1);assert.equal(result.overviewSaved,true);assert.equal(state.get(p).catalog_status,'success');}
  assert.equal(writes.length,5);assert.equal(calls.filter(c=>c==='wide:snapchat').length,1);assert.equal(state.get('snapchat').wide_catalog_status,'success');assert.equal(state.get('snapchat').wide_ad_count,1);assert.equal(writes.filter(w=>w.discoveryOnly).length,1);assert.equal(calls.filter(c=>c==='overview:snapchat').length,1);assert(!calls.includes('catalog:snapchat-native'));
  const callsBefore=calls.length;
  const snap=await adCampaignOverview(sql,request,'snapchat',{datePreset:'last_30d',adAccountId:'all'});assert.equal(snap.autoSync.source,'cache');assert.equal(calls.length,callsBefore);assert.equal(snap.campaigns[0].id,'snapchat-campaign');const scoped=await adCampaignOverview(sql,request,'snapchat',{datePreset:'last_30d',adAccountId:'snapchat-account'});assert.equal(scoped.campaigns.length,1);assert.equal(calls.length,callsBefore);const empty=await adCampaignOverview(sql,request,'snapchat',{adAccountId:'not-an-account'});assert.equal(empty.campaigns.length,0);assert.equal(calls.length,callsBefore);
  const meta=await adCampaignOverview(sql,request,'meta',{});assert.equal(meta.autoSync.status,'success');assert.equal(calls.length,callsBefore);
  const google=await adCampaignOverview(sql,request,'youtube',{});assert.equal(google.connection.connected,true);assert.equal(calls.length,callsBefore);
  assert.equal((await runAdTrackingSync(sql,request,'meta')).skipped,'recent_attempt');
  lockAvailable=false;assert.equal((await adCampaignOverview(sql,request,'snapchat',{forceRefresh:true})).autoSync.source,'cache');lockAvailable=true;
  failOverview=true;const fallback=await adCampaignOverview(sql,request,'snapchat',{forceRefresh:true});assert.equal(fallback.autoSync.source,'cache');assert(fallback.warnings.length);failOverview=false;
  failCatalog=true;state.get('meta').last_attempt_at=new Date(Date.now()-31*60_000);const failed=await runAdTrackingSync(sql,request,'meta');assert.equal(failed.status,'partial');assert(state.get('meta').overview);assert(state.get('meta').catalog_at);failCatalog=false;
  const count=calls.length;await adCampaignOverview(sql,request,'snapchat',{since:'2026-11-01',until:'2026-11-02'});assert.equal(calls.length,count+1);
  state.get('snapchat').overview_day='2000-01-01';const fresh=await adCampaignOverview(sql,request,'snapchat',{});assert.equal(fresh.autoSync.source,'live');assert.equal(state.get('snapchat').overview_day,day());
  // Subsequent half-hour calls refresh the ordinary snapshot without replaying wide discovery.
  state.get('snapchat').last_attempt_at=new Date(Date.now()-31*60_000);const wideCalls=calls.filter(c=>c==='wide:snapchat').length;
  const again=await runAdTrackingSync(sql,request,'snapchat');assert.equal(again.wide.status,'skipped');assert.equal(calls.filter(c=>c==='wide:snapchat').length,wideCalls);assert.equal(again.overviewSaved,true);
  // A new day or connection starts discovery. Failure leaves normal metrics valid and has a cooldown.
  const snapState=state.get('snapchat');snapState.wide_catalog_at=new Date(Date.now()-25*3600_000);snapState.wide_last_attempt_at=new Date(Date.now()-25*3600_000);snapState.last_attempt_at=new Date(Date.now()-31*60_000);failWide=true;
  const failedWide=await runAdTrackingSync(sql,request,'snapchat');assert.equal(failedWide.ok,true);assert.equal(failedWide.wide.status,'partial');assert.equal(snapState.catalog_status,'success');assert(snapState.overview);assert(snapState.wide_catalog_at);failWide=false;
  snapState.last_attempt_at=new Date(Date.now()-31*60_000);assert.equal((await runAdTrackingSync(sql,request,'snapchat')).wide.status,'skipped');
  snapState.wide_last_attempt_at=new Date(Date.now()-121*60_000);snapState.last_attempt_at=new Date(Date.now()-31*60_000);assert.equal((await runAdTrackingSync(sql,request,'snapchat')).wide.status,'success');
  assert(!JSON.stringify([...state]).includes('never-store-this-token'));
  // Cron routes require a secret, not the normal user's session. Never execute on unauthorized input.
  const originalSecret=process.env.CRON_SECRET;process.env.CRON_SECRET='test-cron';
  try{const handler=adTrackingCron('meta');const res={code:0,setHeader(){},status(v){this.code=v;return this;},json(v){return v;}};const old=calls.length;await handler({method:'GET',headers:{}},res);assert.equal(res.code,401);assert.equal(calls.length,old);await handler({method:'POST',headers:{authorization:'Bearer test-cron'}},res);assert.equal(res.code,405);}
  finally{if(originalSecret===undefined)delete process.env.CRON_SECRET;else process.env.CRON_SECRET=originalSecret;}
  const config=JSON.parse(fs.readFileSync('vercel.json','utf8')),routes=fs.readFileSync('api/index.ts','utf8');
  assert.deepEqual(config.crons.filter(c=>c.path.startsWith('/api/internal/ad-tracking-sync/')).map(c=>c.schedule),['0,30 * * * *','5,35 * * * *','10,40 * * * *','15,45 * * * *']);
  for(const p of providerList)assert(routes.includes(`internal/ad-tracking-sync/${p}`));
  for(const file of ['server/_ad-tracking-auto-sync.ts','server/_ad-catalog-normalize.ts','server/_ad-sync-deadline.ts','server/internal/ad-tracking-sync.ts','server/_direct-meta.ts','server/_direct-tiktok-ads.ts','server/_direct-google-ads.ts','server/_direct-snapchat.ts','server/marketing/direct-publish.ts','src/marketing/pages/DirectPublishPage.tsx','api/index.ts']){
    const result=ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}});
    assert.equal(result.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,file);
  }
  console.log('PASS automatic ad tracking: four schedules, exact hierarchy, duplicate/ambiguous IDs, cron secret, non-overlap, date-scoped persistent cache, fresh refresh, failure fallback, activation and disconnect gates, no customer writes.');
 }finally{if(env===undefined)delete process.env.AD_TRACKING_AUTO_SYNC_ENABLED;else process.env.AD_TRACKING_AUTO_SYNC_ENABLED=env;}
})().catch(e=>{console.error(e);process.exitCode=1;});
