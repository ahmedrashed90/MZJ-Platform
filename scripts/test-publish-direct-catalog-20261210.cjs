'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const ts=require('typescript');
const {createLoader,scriptedSql}=require('./marketing-workflow-test-support.cjs');
const root=path.resolve(__dirname,'..');
const load=createLoader(root,{'./_marketing-workflow-schema.js':{marketingStrategyCampaignAdGroupLinksReady:async()=>true,marketingStrategyCampaignCreativeLinksReady:async()=>true}});
const {projectPublishCatalog,listPublishCatalog,publishCatalogDetails,verifyPublishCatalogAssignments,assertPublishCatalogLinePlatforms}=load('server/_publish-campaign-catalog.ts');
const {publishCatalogProvider}=load('shared/publish-campaign-catalog.ts');
const row=(group='',ad='',extra={})=>({campaign_name:'Official campaign',group_id:group,group_name:group&&`Group ${group}`,ad_id:ad,ad_name:ad&&`Ad ${ad}`,creative_id:ad&&`Creative ${ad}`,objective:'LEADS',group_conflict:false,ad_conflict:false,...extra});
const rows=[row(),row('G1'),row('G2'),row('G1','A1'),row('G1','A2'),row('G2','A3'),row('G2','BAD',{ad_conflict:true}),row('G3','A4',{group_conflict:true})];
const campaignDb=(provider='meta',data=rows)=>scriptedSql([{match:"to_regclass('marketing.ad_tracking_catalog')",rows:[{ready:true}]},{match:'from marketing.ad_tracking_catalog c where c.provider=',check:v=>assert.deepEqual(v,[provider,'account','campaign']),rows:data}]);
(async()=>{
 for(const [code,name,provider] of [['facebook','', 'meta'],['instagram','','meta'],['tiktok','','tiktok'],['snapchat','','snapchat'],['google_ads','','google'],['youtube','','google'],['custom','سناب شات','snapchat']])assert.equal(publishCatalogProvider(code,name),provider);
 assert.equal(publishCatalogProvider('whatsapp',''),'');
 const projected=projectPublishCatalog(rows);assert.deepEqual(projected.groups.map(x=>[x.groupId,x.adCount]),[['G1',2],['G2',1]]);assert.deepEqual(projected.ads.map(x=>x.adId),['A1','A2','A3']);assert(projected.warnings.length);assert(projected.ads.every(a=>a.spend===null&&a.leads===null));
 const listDb=scriptedSql([{match:"to_regclass('marketing.ad_tracking_catalog')",rows:[{ready:true}]},{match:'select distinct on (provider,account_id,campaign_id)',check:v=>assert.deepEqual(v,['meta','meta']),rows:[{provider:'meta',account_id:'account',campaign_id:'campaign',campaign_name:'Same Name',objective:'LEADS',refreshed_at:'2026-12-09T20:00:00Z'},{provider:'meta',account_id:'account2',campaign_id:'campaign2',campaign_name:'Same Name',objective:'LEADS',refreshed_at:'2026-12-09T20:00:00Z'}]},{match:"to_regclass('marketing.ad_tracking_sync_state')",rows:[{ready:true}]},{match:"overview->'accounts'",rows:[{provider:'meta',accounts:[{id:'account',name:'Account one'}],campaigns:[{id:'campaign',accountId:'act_account',startTime:'2026-11-01T12:00:00Z'},{id:'campaign2',accountId:'account2',startTime:'2026-10-31T12:00:00Z'}]}]}]);
 const list=await listPublishCatalog(listDb,'meta');listDb.assertDone();assert.equal(list.rows.length,2);assert.notEqual(list.rows[0].key,list.rows[1].key);assert.equal(list.rows[0].accountName,'Account one');assert.equal(list.rows[1].accountName,'account2');assert.equal(list.rows[0].startDate,'2026-11-01');assert.equal(list.rows[1].startDate,'2026-10-31');
 for(const provider of ['meta','tiktok','snapchat','google']){
   const db=campaignDb(provider);const detail=await publishCatalogDetails(db,provider,'account','campaign');db.assertDone();assert.equal(detail.ads.length,3);assert(detail.schemaReady&&detail.creativeSchemaReady);
   const verifyDb=campaignDb(provider);const verified=await verifyPublishCatalogAssignments(verifyDb,provider,'account','campaign',[{lineId:'line1',adGroupId:'G1',adId:'A1',adName:'FORGED',adGroupName:'FORGED'}]);verifyDb.assertDone();assert.deepEqual(verified,{campaignName:'Official campaign',assignments:[{lineId:'line1',adGroupId:'G1',adGroupName:'Group G1',adId:'A1',adName:'Ad A1',creativeId:'Creative A1'}]});
 }
 const assignment={lineId:'line1',adGroupId:'G1',adId:'A1'};
 await assert.rejects(verifyPublishCatalogAssignments(campaignDb(),'meta','account','campaign',[{...assignment,adGroupId:'G2'}]),/لا يتبع/);
 await assert.rejects(verifyPublishCatalogAssignments(campaignDb(),'meta','account','campaign',[{...assignment,adGroupId:'G2',adId:'BAD'}]),/لا يتبع/);
 await assert.rejects(verifyPublishCatalogAssignments(campaignDb(),'meta','account','campaign',[assignment,{...assignment,lineId:'line2'}]),/أكثر من منشور/);
 await assert.rejects(verifyPublishCatalogAssignments(campaignDb(),'meta','account','campaign',[assignment,{...assignment,adId:'A2'}]),/أكثر من منشور/);
 await assert.rejects(verifyPublishCatalogAssignments(campaignDb('google',[row('','',{objective:'PERFORMANCE_MAX'})]),'google','account','campaign',[assignment]),/لا يتبع/);
 await assert.rejects(publishCatalogDetails(campaignDb('meta',[]),'meta','account','campaign'),/غير موجودة/);
 assertPublishCatalogLinePlatforms('meta',[{platform_code:'facebook'},{platform_code:'instagram'}]);assertPublishCatalogLinePlatforms('google',[{platform_code:'youtube'},{platform_code:'google_ads'}]);
 assert.throws(()=>assertPublishCatalogLinePlatforms('meta',[{platform_code:'tiktok'}]),/مختلفة/);
 const read=f=>fs.readFileSync(path.join(root,f),'utf8');
 const modal=read('src/marketing/workflow/StrategyDrafts.tsx');assert(modal.includes("workGet<PublishCatalogList>('publish_campaign_catalog'"));assert(modal.includes("workGet<PublishCatalogDetails>('publish_campaign_catalog'"));assert(!modal.includes('/api/campaign-insights'));assert(!modal.includes("resource: 'campaign_report'"));assert(modal.includes('previewAds.find(item=>item.adId===ad.adId&&item.groupId===ad.groupId)'));
 for(const [file,fn] of [['server/marketing/workflow.ts','async function savePrepCampaignLink'],['server/marketing/strategy-drafts.ts','export async function linkStrategyCampaign']]){
  const source=read(file);const segment=source.slice(source.indexOf(fn),source.indexOf('\n}\n',source.indexOf(fn)));
  assert(segment.includes('verifyPublishCatalogAssignments'));assert(segment.includes('assertPublishCatalogLinePlatforms(platform,valid)'));assert(!segment.includes('_campaign-ad-choices'));assert(!segment.includes('body.campaignName'));assert(segment.includes('line_id<>all(${lineIds}::uuid[])'));assert(!segment.includes('linked_on=excluded.linked_on'));assert(segment.includes('on conflict(line_id) do update'));assert(segment.includes("['publishing', 'published']"));
 }
 assert(!/\b(?:insert into|update|delete from|alter table)\s+marketing\./i.test(read('server/_publish-campaign-catalog.ts')));
 for(const f of ['shared/publish-campaign-catalog.ts','server/_publish-campaign-catalog.ts','server/marketing/workflow.ts','server/marketing/strategy-drafts.ts','src/marketing/workflow/StrategyDrafts.tsx','src/marketing/pages/MarketingDashboardPage.tsx']){
 const res=ts.transpileModule(read(f),{fileName:f,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}});
 assert.equal((res.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,`${f} syntax`);
 }
 console.log('PASS Direct Publish catalog selection and save validation for all four providers; exact IDs, conflicts, no reporting range, historical identities, approval and original link date retained');
})().catch(e=>{console.error(e);process.exitCode=1});
