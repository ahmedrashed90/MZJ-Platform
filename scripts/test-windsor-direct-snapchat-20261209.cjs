'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createLoader}=require('./marketing-workflow-test-support.cjs');
const {WINDSOR_DIRECT_FIELDS,windsorDirectEnabled,windsorDirectPeriod,windsorDirectOverview,windsorDirectCatalog90,windsorDirectCampaignDetails,windsorUnifiedReportMetrics,buildWindsorSnapshot,buildWindsorDetails,verifiedWindsorHierarchy}=createLoader(path.resolve(__dirname,'..'))('server/_direct-windsor-snapchat.ts');
const env=process.env,old={...env},oldFetch=global.fetch;
const identity={account_id:'snap-account',campaign_id:'snap-campaign',campaign:'Lead generation',ad_squad_id:'snap-group',ad_squad_name:'Group',ad_id:'snap-ad',ad_name:'Ad R2'};
const second={...identity,ad_id:'other-ad',ad_name:'Ad 2'};
const total={account_id:identity.account_id,campaign_id:identity.campaign_id,campaign:identity.campaign,account_name:'Snap MZJ',currency:'SAR',spend:50,native_leads:7,clicks:20,impressions:1000};
const meta={...total,campaign_status:'ACTIVE',objective:'LEAD_GENERATION',campaign_start_date:'2026-11-01',video_views:40};
const rows=[{...identity,spend:30,native_leads:5},{...second,spend:20,native_leads:2},{...identity,spend:30,native_leads:5}];
const stats=[{...identity,clicks:12,impressions:600,video_views:30},{...second,clicks:8,impressions:400,video_views:10}];
const media=[{...identity,creative_id:'creative-a',creative_media_url:'https://cdn.example.test/a.mp4',thumbnail_url:'https://cdn.example.test/a.jpg'}];
(async()=>{try{
  env.WINDSOR_SNAPCHAT_API_KEY='fake-snap-direct-key';env.WINDSOR_SNAPCHAT_DIRECT_ENABLED='true';env.WINDSOR_SNAPCHAT_CURRENCY='SAR';
  assert(windsorDirectEnabled());env.WINDSOR_SNAPCHAT_DIRECT_ENABLED='false';assert(!windsorDirectEnabled());env.WINDSOR_SNAPCHAT_DIRECT_ENABLED='true';
  assert(Object.values(WINDSOR_DIRECT_FIELDS).every(f=>f.length<=9));assert.equal(WINDSOR_DIRECT_FIELDS.hierarchy.length,9);
  const period=windsorDirectPeriod({datePreset:'maximum'},new Date('2026-12-09T12:00:00Z'));assert.equal(period.since,'2025-12-10');assert.equal(period.until,'2026-12-09');assert(!period.lifetime);
  const calls=[],ranges=[];
  global.fetch=async(url,options)=>{const u=new URL(url),fields=u.searchParams.get('fields').split(',');calls.push(fields);ranges.push([u.searchParams.get('date_from'),u.searchParams.get('date_to')]);assert(fields.length<=9);assert.equal(u.hostname,'connectors.windsor.ai');assert.equal(u.pathname,'/snapchat');assert(!options?.method||options.method==='GET');
    let data;if(fields.includes('swipes')){if(fields.includes('ad_id'))data=[{...identity,swipes:12},{...second,swipes:8},{...identity,swipes:12}];else if(fields.includes('ad_squad_id'))data=[{...identity,swipes:20}];else data=[{...total,swipes:20},{...total,account_id:'another-account',swipes:999}];}
    else if(fields.includes('ad_squad_name')&&!fields.includes('ad_id')&&fields.includes('spend'))data=[{...identity,spend:50}];
    else if(fields.includes('creative_media_url')){assert(!fields.includes('spend')&&!fields.includes('native_leads'));data=media;}
    else if(fields.includes('ad_squad_status'))data=[{...identity,ad_squad_status:'ACTIVE'}];
    else if(fields.includes('ad_name'))data=[...rows,{...identity,account_id:'another-account',campaign_id:'another-campaign',spend:999,native_leads:99}];
    else if(fields.includes('ad_id'))data=stats;else if(fields.includes('objective'))data=[meta];else data=[total];
    return {ok:true,status:200,headers:new Headers(),json:async()=>({data})};};
  const query={accountId:identity.account_id,since:'2026-12-01',until:'2026-12-09'};
  const overview=await windsorDirectOverview(query);assert.equal(overview.payload.campaigns.length,1);assert.equal(overview.payload.campaigns[0].leads,7);assert.equal(overview.payload.campaigns[0].costPerResult,50/7);assert.equal(overview.catalog[0].ads.length,2);assert.equal(overview.catalog[0].ads[0].adId,identity.ad_id);assert.equal(overview.catalog[0].ads[0].groupId,identity.ad_squad_id);assert.equal(overview.payload.campaigns[0].reach,null);
  const details=await windsorDirectCampaignDetails({...query,campaignId:identity.campaign_id});assert.equal(details.ads.length,2);assert.equal(details.ads[0].leads,5);assert.equal(details.ads[0].spend,30);assert.equal(details.ads[0].results,5);assert.equal(details.ads[0].kind,'video');assert.equal(details.ads[0].clicks,12);assert.equal(details.groups[0].adCount,2);assert.equal(details.groups[0].status,'ACTIVE');assert.equal(details.campaignMetrics.leads,7);assert.equal(details.period.since,'2026-12-01');assert.equal(calls.length,6);
  const wide=await windsorDirectCatalog90();assert.equal(calls.length,7);assert.equal(calls[6].length,9);assert.equal((Date.parse(ranges[6][1])-Date.parse(ranges[6][0]))/86400000,89);assert.equal(wide.items.length,2);assert.equal(wide.items[0].ads.length,2);assert(!('spend' in wide.items[0].ads[0]));assert(!('native_leads' in wide.items[0].ads[0]));assert.equal(wide.items[0].campaign.objective,'');
  await assert.rejects(()=>windsorDirectCampaignDetails({...query,campaignId:'foreign-campaign'}),/غير متاحة/);
  const inconsistent=verifiedWindsorHierarchy([...rows,{...identity,ad_squad_id:'wrong-group'}]);assert(!inconsistent.rows.some(r=>r.ad_id===identity.ad_id));assert(inconsistent.omitted>0);
  const warnings=[];const fallback=buildWindsorSnapshot(rows,[],[],warnings);assert.equal(fallback.campaigns[0].leads,7);assert.equal(fallback.campaigns[0].spend,50);assert(warnings.length);assert.equal(fallback.campaigns[0].clicks,null);
  const conflict=buildWindsorDetails([...rows,{...identity,spend:999,native_leads:100}],[],[],[],overview.payload.campaigns[0],[]);assert.equal(conflict.ads[0].spend,null);assert.equal(conflict.ads[0].leads,null);
  const report=await windsorUnifiedReportMetrics(identity.account_id,identity.campaign_id,query.since,query.until);assert.equal(report.total.interactions,20);assert.equal(report.rows.find(r=>!r.adId).interactions,20);assert.deepEqual(report.rows.filter(r=>r.adId).map(r=>r.interactions),[12,8]);assert(!calls.some(f=>f.includes('engagements')));assert.equal(calls.filter(f=>f.includes('swipes')).length,3);
  const page=fs.readFileSync('src/marketing/pages/DirectPublishPage.tsx','utf8'),handler=fs.readFileSync('server/marketing/direct-publish.ts','utf8');assert(page.includes('connected || windsorAds'));assert(page.includes('tab === "snapchat" && !windsorAds ? <SnapchatAdsPanel /> : <CampaignsPanel key={tab} provider={tab} />'));assert(page.includes('disabled={!connected && item.key !== "ads"}'));assert(fs.readFileSync('server/_ad-tracking-auto-sync.ts','utf8').includes("syncTrackingCatalog(sql,'snapchat',item.campaign.accountId,item.campaign.id"));assert(!fs.readFileSync('server/_direct-windsor-snapchat.ts','utf8').match(/(?:insert into|update|delete from) crm\./i));
  console.log('PASS Windsor direct: <=9 fields, read-only, exact IDs, deduplication, scope, cache, null metrics, separate media, 365-day period, catalog sync, native publishing isolation.');
}finally{global.fetch=oldFetch;for(const k of ['WINDSOR_SNAPCHAT_API_KEY','WINDSOR_SNAPCHAT_DIRECT_ENABLED','WINDSOR_SNAPCHAT_CURRENCY']){if(old[k]===undefined)delete env[k];else env[k]=old[k];}}})().catch(e=>{console.error(e);process.exitCode=1;});
