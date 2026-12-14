'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const {createLoader}=require('./marketing-workflow-test-support.cjs');
const root=path.resolve(__dirname,'..');
const identity=(platform,accountId,campaignId)=>({platform,accountId,campaignId,campaignName:`Campaign ${campaignId}`,accountName:`Account ${accountId}`,objective:'',startDate:'2026-11-01'});
let catalog=[],wideCalls=0,writes=[];
const load=createLoader(root,{
  'server/_db.ts':{}, 'server/_crm-utils.ts':{},
  'server/_publish-campaign-catalog.ts':{listPublishCatalog:async()=>({rows:catalog}),readPublishCampaign:async()=>({groups:[],ads:[]})},
  'server/_direct-windsor-snapchat.ts':{windsorDirectEnabled:()=>true},
  'server/_ad-tracking-auto-sync.ts':{refreshWindsorCatalogForDirect:async()=>{wideCalls++;catalog.push(identity('snapchat','a','wide'));return {status:'success'};}},
});
const {mergeDirectCampaignOverview,mergeDirectCampaignDetails,includeDirectCatalog}=load('server/_direct-campaign-catalog.ts');
(async()=>{
  for(const provider of ['meta','tiktok','snapchat','google']){
    const accountId=provider==='meta'?'act_a':'a';
    const rows=[identity(provider,'a','present'),identity(provider,'a','older'),identity(provider,'b','other-account'),identity('different','a','other-provider')];
    const payload={source:provider==='snapchat'?'windsor':provider,accounts:[{id:accountId,name:'A',currency:'SAR'}],campaigns:[{id:'present',accountId,spend:12,impressions:100,hasDelivery:true}],period:{since:'2026-12-08',until:'2026-12-14'}};
    const merged=mergeDirectCampaignOverview(provider,payload,rows,accountId);
    assert.deepEqual(merged.campaigns.map(c=>c.id),['present','older']);
    assert.equal(merged.campaigns[0].spend,12);assert.equal(merged.campaigns[1].spend,null);assert.equal(merged.campaigns[1].impressions,null);assert(merged.campaigns[1].catalogOnly);assert.equal(merged.campaigns[1].accountId,accountId);
    assert.equal(merged.accounts[0].campaignCount,2);assert.deepEqual(merged.period,payload.period);assert.equal(payload.campaigns.length,1);
    const olderOnly=mergeDirectCampaignOverview(provider,{...payload,campaigns:[]},rows,accountId);assert.equal(olderOnly.campaigns.length,2);assert(olderOnly.campaigns.every(c=>c.spend===null));
  }
  const saved={groups:[{groupId:'g1',groupName:'Group 1',adCount:2},{groupId:'g2',groupName:'Group 2',adCount:1}],ads:[{adId:'one',groupId:'g1',name:'One',spend:999},{adId:'two',groupId:'g1',name:'Two',spend:999},{adId:'three',groupId:'g2',name:'Three',spend:999}]};
  const details={groups:[{groupId:'g1',adCount:1}],ads:[{adId:'one',groupId:'g1',spend:0,impressions:0,clicks:0},{adId:'one',groupId:'g1',spend:0,impressions:0,clicks:0}],period:{since:'2026-12-08',until:'2026-12-14'}};
  const merged=mergeDirectCampaignDetails(details,saved);assert.equal(merged.ads.length,3);assert.equal(merged.ads.find(a=>a.adId==='one').spend,0);assert.equal(merged.ads.find(a=>a.adId==='two').spend,null);assert.equal(merged.ads.find(a=>a.adId==='three').spend,null);assert.deepEqual(merged.groups.map(g=>g.adCount),[2,1]);assert.deepEqual(merged.period,details.period);
  assert.equal(mergeDirectCampaignDetails({groups:[],ads:[]},saved).ads.length,3);
  const wide=await includeDirectCatalog({},'snapchat',{source:'windsor',accounts:[],campaigns:[],warnings:[]},{adAccountId:'all'});assert.equal(wideCalls,1);assert.equal(wide.campaigns[0].id,'wide');assert.equal(wide.campaigns[0].spend,null);
  const google=fs.readFileSync(path.join(root,'server/_direct-google-ads.ts'),'utf8');assert(google.includes('FROM campaign WHERE campaign.status != \'REMOVED\'`,account.loginId'));assert(google.includes('metricRead?.rows'));assert(google.includes('adQuery(true)'));assert(google.includes('periodQuery'));
  const handler=fs.readFileSync(path.join(root,'server/marketing/direct-publish.ts'),'utf8');assert(handler.includes('includeDirectCatalog(sql,provider,payload,body)'));assert(handler.includes('includeDirectCatalogDetails(sql,provider,query.accountId,query.campaignId,details)'));
  for(const f of ['server/_direct-campaign-catalog.ts','server/_direct-google-ads.ts','server/_direct-windsor-snapchat.ts','server/_ad-tracking-auto-sync.ts','server/marketing/direct-publish.ts','server/_publish-campaign-catalog.ts']){const result=ts.transpileModule(fs.readFileSync(path.join(root,f),'utf8'),{fileName:f,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}});assert.equal((result.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,f);}
  console.log('PASS direct campaign catalog: all four providers, account isolation, retained campaign/ad identities, zero and unknown metrics, no cross-period numbers, exact group counts, independent Windsor discovery, syntax.');
})().catch(error=>{console.error(error);process.exitCode=1;});
