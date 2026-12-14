'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createLoader}=require('./marketing-workflow-test-support.cjs');
const root=path.resolve(__dirname,'..');
const ad=(adId,groupId,creativeId)=>({adId,name:`Ad ${adId}`,groupId,groupName:'Main',status:'ACTIVE',creativeId,
  kind:'video',thumbnailUrl:'',mediaUrls:[],videoUrl:'',spend:10,impressions:100,clicks:1,leads:1,interactions:1,videoViews:10});
let incomplete=false;
const result=()=>({ads:[ad('A1','G1','C1'),ad('A2','G1','C2'),ad('A3','G2','C3')],adGroups:[{groupId:'G1',groupName:'Main',status:'ACTIVE'}, {groupId:'G2',groupName:'Other',status:'ACTIVE'}],sourceCurrency:'SAR',incomplete,warnings:[]});
const load=createLoader(root,{
  './_marketing-meta-ads.js':{metaStandaloneCampaignAds:async()=>result(),metaStandaloneCampaignAdGroups:async()=>({groups:result().adGroups,incomplete:false,warnings:[]})},
  './_marketing-tiktok-ads.js':{tiktokStandaloneCampaignAds:async()=>result(),tiktokStandaloneCampaignAdGroups:async()=>({groups:result().adGroups,incomplete:false,warnings:[]})},
  './_marketing-windsor-snapchat.js':{snapchatStandaloneCampaignAds:async()=>result(),snapchatStandaloneCampaignAdGroups:async()=>({groups:result().adGroups,incomplete:false,warnings:[]})},
  '../shared/campaign-report.js':{validateCampaignReportRange:(from,to)=>({from,to})},
});
const verify=load('server/_campaign-ad-choices.ts').verifyCampaignCreativeAssignments;
const clean={lineId:'line-1',adGroupId:'G1',adId:'A1'};
(async()=>{
 const valid=await verify({},'snapchat','acc','campaign',[clean],'2026-12-01','2026-12-06');
 assert.deepEqual(valid,[{lineId:'line-1',adGroupId:'G1',adId:'A1',adName:'Ad A1',creativeId:'C1'}]);
 await assert.rejects(verify({},'meta','acc','mismatch',[{...clean,adGroupId:'G2'}],'2026-12-01','2026-12-06'),/لا تتبع المجموعة/);
 await assert.rejects(verify({},'tiktok','acc','duplicate',[clean,{...clean,lineId:'line-2'}],'2026-12-01','2026-12-06'),/أكثر من منشور/);
 await assert.rejects(verify({},'meta','acc','missing',[{...clean,adId:'BAD'}],'2026-12-01','2026-12-06'),/لا تتبع المجموعة/);
 incomplete=true;
 await assert.rejects(verify({},'snapchat','acc','partial',[clean],'2026-12-01','2026-12-06'),/غير مكتملة/);
 const prep=fs.readFileSync(path.join(root,'src/marketing/workflow/StrategyDrafts.tsx'),'utf8');
 const report=fs.readFileSync(path.join(root,'src/marketing/reporting/CampaignAdsDetailsPanel.tsx'),'utf8');
 const shared=fs.readFileSync(path.join(root,'server/_marketing-workflow-schema.ts'),'utf8');
 const engagement=fs.readFileSync(path.join(root,'src/marketing/components/CampaignReportPage.tsx'),'utf8');
 assert(prep.includes('selectedGroupCreatives.map(ad=>')&&prep.includes('الكرييتيف للبوست')&&prep.includes('creativeByLine'));
 assert(report.includes('postsByAd')&&report.includes('بوست MZJ المرتبط'));
 assert(shared.includes("values('schema-26')")&&shared.includes('strategy_campaign_links_one_post_per_ad_idx'));
 assert(!engagement.includes('CampaignAdsDetailsPanel'));
 console.log('PASS provider ad ownership, duplicate prevention, partial-read refusal, post-specific picker, report scope, additive schema-26');
})().catch(e=>{console.error(e);process.exitCode=1});
