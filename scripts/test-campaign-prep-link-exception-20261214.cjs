'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {createLoader,scriptedSql}=require('./marketing-workflow-test-support.cjs');
const root=path.resolve(__dirname,'..');
const load=createLoader(root);
const {hasCompleteCampaignLink,campaignPreparationLines}=load('shared/marketing-campaign-link-order.ts');
const {campaignLinkExceptionReason,recordCampaignLinkExceptions,campaignLinkExceptions}=load('server/marketing/campaign-link-exception.ts');
const {summarizePublishingDays}=load('src/marketing/workflow/publishingDaySummary.ts');
const admin={id:'admin-id',fullName:'Admin',permissions:['platform.superadmin'],deniedPermissions:[]};
const member={id:'member-id',permissions:['marketing.publish_prep.manage'],deniedPermissions:[]};
const identity={platform:'snapchat',accountId:'account',campaignId:'campaign'};
const complete={...identity,adGroupId:'G1',adId:'A1',linkedOn:'2026-12-14'};
const line=(id,platform,scheduled_on,link=null)=>({id,platform_code:platform,platform_name:platform,scheduled_on,strategy_campaign_link:link});
async function main(){
  const lines=[line('complete','meta','2026-12-01',complete),line('later','snapchat','2026-12-16'),line('first','snapchat','2026-12-13'),line('partial','tiktok','2026-12-15',{...complete,adId:null}),line('snapDone','snapchat','2026-12-02',complete),line('metaDone','meta','2026-12-03',complete)];
  assert(!hasCompleteCampaignLink(lines[3]));assert(hasCompleteCampaignLink(lines[0]));
  assert.deepEqual(campaignPreparationLines(lines).map(l=>l.id),['first','later','partial','snapDone','complete','metaDone']);
  assert.equal(lines[0].id,'complete');
  assert.equal(campaignLinkExceptionReason(admin,undefined),'');
  assert.equal(campaignLinkExceptionReason(admin,'  delayed by sync  '),'delayed by sync');
  assert.throws(()=>campaignLinkExceptionReason(member,'delayed by sync'));
  assert.throws(()=>campaignLinkExceptionReason(admin,'   '));
  assert.throws(()=>campaignLinkExceptionReason(admin,'x'.repeat(501)));
  assert.throws(()=>campaignLinkExceptionReason({...admin,deniedPermissions:['platform.superadmin']},'delayed by sync'));
  const sql=scriptedSql([{match:'join marketing.strategy_campaign_links',rows:[{id:'late',scheduled_on:'2026-12-13',linked_on:'2026-12-14'},{id:'future',scheduled_on:'2026-12-15',linked_on:'2026-12-14'},{id:'same',scheduled_on:'2026-12-14',linked_on:'2026-12-14'}]},
    {match:'insert into audit.activity_log',check:values=>{const data=values.at(-1);assert.equal(values[0],admin.id);assert.equal(data.reason,'delayed by sync');assert.equal(data.plannedOn,'2026-12-13');assert.equal(data.linkedOn,'2026-12-14');assert.equal(data.campaignId,'campaign');assert.equal(data.actorName,'Admin');}}]);
  assert.deepEqual(await recordCampaignLinkExceptions(sql,admin,'delayed by sync','plan',identity,['late','future','same'],false),['late']);sql.assertDone();
  await assert.rejects(recordCampaignLinkExceptions(scriptedSql([]),member,'delayed by sync','plan',identity,['late'],false));
  const strategySql=scriptedSql([{match:'join marketing.strategy_campaign_links',rows:[{id:'late',scheduled_on:'2026-12-20',linked_on:'2026-12-14'}]},{match:'strategy_plan_line_meta',rows:[{line_id:'late',funding_on:'2026-12-13'}]},{match:'insert into audit.activity_log',check:values=>assert.equal(values.at(-1).plannedOn,'2026-12-13')}]);
  assert.deepEqual(await recordCampaignLinkExceptions(strategySql,admin,'delayed by sync','plan',identity,['late'],true),['late']);strategySql.assertDone();
  const noLate=scriptedSql([{match:'join marketing.strategy_campaign_links',rows:[{id:'future',scheduled_on:'2026-12-15',linked_on:'2026-12-14'}]}]);
  assert.deepEqual(await recordCampaignLinkExceptions(noLate,admin,'delayed by sync','plan',identity,['future'],false),[]);noLate.assertDone();
  const read=scriptedSql([{match:'select distinct on (l.line_id)',check:(_,query)=>{for(const key of ['platform','accountId','campaignId','linkedOn'])assert(query.includes(`after_data->>'${key}'`));},rows:[{line_id:'late',reason:'delayed by sync'}]}]);
  assert.equal((await campaignLinkExceptions(read,['late'])).get('late'),'delayed by sync');read.assertDone();
  const summary=summarizePublishingDays(['on_time','late','excused'].map((publication_timing,i)=>({...line(String(i),'snapchat','2026-12-13'),published_ready:true,publication_timing})))[0];
  assert.deepEqual([summary.onTimeCount,summary.lateCount,summary.undatedCount,summary.publishedCount],[2,1,0,3]);
  // Refresh with the selected campaign, zero delivery stats, conflicting identity
  // exclusion, and Windsor fallback. All provider and database calls are mocks.
  const nativeGroup={groupId:'G1',groupName:'Group'};
  const otherGroup={groupId:'G2',groupName:'Group two'};
  const wideItem={campaign:{accountId:'account',id:'campaign',name:'Campaign',objective:''},groups:[{...nativeGroup,campaignId:'campaign'},{...otherGroup,campaignId:'campaign'}],ads:[{...nativeGroup,campaignId:'campaign',adId:'A2',name:'Ad two'},{...otherGroup,campaignId:'campaign',adId:'BAD',name:'Conflict'}]};
  const saved=[];let mode='native',reads=0,nativeCalls=0,wideCalls=0,identityCalls=0;
  const refreshLoad=createLoader(root,{
    '../_publish-campaign-catalog.js':{publishCatalogIdentity:(platform,accountId,campaignId)=>({platform,accountId,campaignId}),publishCatalogDetails:async()=>({platform:'snapchat',accountId:'account',campaignId:'campaign',groups:[nativeGroup],ads:++reads%2===0?[{adId:'A1'}]:[],warnings:[]})},
    '../_direct-snapchat.js':{snapchatAdsCampaignDetails:async(_sql,query)=>{nativeCalls++;assert.deepEqual(query,{accountId:'account',campaignId:'campaign',identityOnly:true});if(mode==='fallback')throw Error('not connected');return {campaignName:'Campaign',objective:'',groups:[nativeGroup],ads:[{...nativeGroup,adId:'A1',name:'Ad one'}],incomplete:false};}},
    '../_direct-windsor-snapchat.js':{windsorDirectEnabled:()=>true,windsorCampaignLinkCatalog:async(account,campaign,fresh)=>{identityCalls++;assert.deepEqual([account,campaign,fresh],['account','campaign',true]);return {items:mode==='fallback'?[wideItem,{...wideItem,campaign:{...wideItem.campaign,id:'other'}}]:[],incomplete:false};},windsorDirectCatalog90:async fresh=>{wideCalls++;assert.equal(fresh,true);return {items:[],incomplete:false};}},
    '../_ad-tracking-auto-sync.js':{excludeConflictingWideParents:(catalog,known)=>{assert(known.some(k=>k.ad_id==='BAD'));return {items:catalog.items.map(i=>({...i,ads:i.ads.filter(a=>a.adId!=='BAD')})),incomplete:true};}},
    '../_forward-ad-tracking.js':{syncTrackingCatalog:async(_sql,provider,account,campaign,item,_name,_objective,discoveryOnly)=>{assert.deepEqual([provider,account,campaign,discoveryOnly],['snapchat','account','campaign',true]);saved.push(item);}}
  });
  const {refreshSnapchatLinkCatalog}=refreshLoad('server/marketing/refresh-snapchat-link-catalog.ts');
  const db=()=>scriptedSql([{match:'from marketing.ad_tracking_catalog',rows:[{account_id:'other',campaign_id:'other',group_id:'other',ad_id:'BAD'}]}]);
  const first=await refreshSnapchatLinkCatalog(db(),'account','campaign');assert(first.refreshed);assert.equal(nativeCalls,1);assert.equal(wideCalls,1);assert.equal(identityCalls,1);assert.equal(saved[0].ads[0].adId,'A1');
  mode='fallback';await refreshSnapchatLinkCatalog(db(),'account','campaign');assert.equal(wideCalls,1);assert.equal(identityCalls,2);assert.equal(nativeCalls,1);assert.equal(saved.length,2);assert.deepEqual(saved[1].ads.map(a=>a.adId),['A2']);
  const ts=require('typescript');
  for(const file of ['shared/marketing-campaign-link-order.ts','server/marketing/campaign-link-exception.ts','server/marketing/refresh-snapchat-link-catalog.ts','server/marketing/workflow.ts','server/marketing/strategy-drafts.ts','src/marketing/workflow/StrategyDrafts.tsx','src/marketing/pages/MarketingDashboardPage.tsx','src/marketing/workflow/PlanDetail.tsx','src/marketing/workflow/publishingDaySummary.ts']){
    const result=ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{fileName:file,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}});assert.equal((result.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,file);
  }
  console.log('PASS campaign preparation: pending-first, partial links, future dates, admin-only audited waiver, preserved dates, approved exceptions included in on-time counts, Snapchat identity-only refresh + Windsor fallback, scoped additive catalog, syntax.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
