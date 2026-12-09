/* Read-only provider mock tests; no live token, database or advertising spend. */
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createLoader}=require('./marketing-workflow-test-support.cjs');
const root=path.resolve(__dirname,'..');
const shared=createLoader(root)('shared/campaign-ad-details.ts');
assert.equal(shared.adMetric(null),null);
assert.equal(shared.adMetric(''),null);
assert.equal(shared.adMetric('3'),3);
assert.equal(shared.adMoneySar('12','USD'),45);
assert.equal(shared.adMoneySar('12','EUR'),null);
assert.equal(shared.adMediaUrl('javascript:alert(1)'),'');
assert.equal(shared.adMediaUrl('http://example.com/a.png'),'');
assert.equal(shared.adMediaUrl('https://cdn.example.com/a.png'),'https://cdn.example.com/a.png');
const load=createLoader(root,{
  './_db.js':{getSql(){throw Error('No database allowed in fixture');}},
  './_platform-connections.js':{decryptPlatformToken:v=>v,encryptPlatformToken:v=>v},
});
const meta=load('server/_marketing-meta-ads.ts');
const tiktok=load('server/_marketing-tiktok-ads.ts');
const snap=load('server/_marketing-windsor-snapchat.ts');
const oldEnv={...process.env};
const originalFetch=global.fetch;
const account='act_12345678',campaign='9876543210';
const tiktokAccount='7373575366947962897',tiktokCampaign='1879000000000000001';
const response=body=>({ok:true,status:200,headers:new Headers({'content-type':'application/json'}),json:async()=>body,text:async()=>JSON.stringify(body)});
let metaCalls=[],tiktokCalls=[],snapCalls=[];
const sql=async (strings,...values)=>{
  const text=strings.join('?');
  if(text.includes('to_regclass')&&text.includes('tiktok_ads_mcp_credentials'))return [{exists:true}];
  if(text.includes('from marketing.tiktok_ads_mcp_credentials'))return [{client_id:'public-client-id-123456',access_token_encrypted:'fake-test-token',refresh_token_encrypted:'fake-refresh',token_expires_at:new Date(Date.now()+36000000),updated_at:new Date()}];
  throw Error('Unexpected database read: '+text.slice(0,150));
};
(async()=>{
  try{
    process.env.META_ADS_ACCESS_TOKEN='mock-meta-token';
    process.env.META_AD_ACCOUNT_IDS=account;
    global.fetch=async (url,init={})=>{
      const u=new URL(url);assert.equal(u.hostname,'graph.facebook.com');
      assert.equal(init.headers.Authorization,'Bearer mock-meta-token');
      metaCalls.push(u.pathname);
      if(u.pathname.endsWith('/'+account))return response({id:account,name:'MZJ Meta',currency:'SAR',account_status:1});
      if(u.pathname.endsWith('/'+campaign))return response({id:campaign,account_id:account});
      if(u.pathname.endsWith('/'+campaign+'/adsets'))return response({data:[
        {id:'22',name:'Ad set 1',effective_status:'ACTIVE'},
      ]});
      if(u.pathname.endsWith('/'+campaign+'/ads'))return response({data:[
        {id:'111111111',name:'Carousel A',effective_status:'ACTIVE',adset:{id:'22',name:'Ad set 1'},creative:{id:'cr1',thumbnail_url:'https://cdn.example.com/a.png',object_story_spec:{link_data:{child_attachments:[{picture:'https://cdn.example.com/a.png'},{picture:'https://cdn.example.com/b.png'}]}}}},
        {id:'222222222',name:'Video B',effective_status:'ACTIVE',adset:{id:'22',name:'Ad set 1'},creative:{id:'cr2',thumbnail_url:'https://cdn.example.com/video-cover.jpg',object_story_spec:{video_data:{video_id:'333'}}}},
      ]});
      if(u.pathname.endsWith('/'+campaign+'/insights'))return response({data:[
        {ad_id:'111111111',spend:'10',impressions:'1000',clicks:'100',actions:[{action_type:'lead',value:'2'},{action_type:'post_engagement',value:'40'}]},
        {ad_id:'222222222',spend:'20',impressions:'2000',clicks:'300',actions:[{action_type:'lead',value:'4'},{action_type:'post_engagement',value:'70'}]},
      ]});
      throw Error('Unexpected Meta URL '+u.toString());
    };
    const metaGroups=await meta.metaStandaloneCampaignAdGroups(sql,account,campaign);
    assert.deepEqual(metaGroups,{
      groups:[{groupId:'22',groupName:'Ad set 1',status:'ACTIVE'}],
      incomplete:false,warnings:[],
    },'Meta ad groups must meet the shared groups/incomplete/warnings contract');
    const metaReport=await meta.metaStandaloneCampaignAds(sql,account,campaign,'2026-11-01','2026-12-05');
    assert.equal(metaReport.ads.length,2);
    assert.equal(metaReport.ads[0].kind,'carousel');
    assert.equal(metaReport.ads[0].mediaUrls.length,2);
    assert.equal(metaReport.ads[0].spend,10);
    assert.equal(metaReport.ads[1].kind,'video');
    assert.equal(metaReport.ads[1].leads,4);
    await assert.rejects(()=>meta.metaStandaloneCampaignAds(sql,'act_99999999',campaign,'2026-11-01','2026-12-05'));
    console.log('PASS Meta: ownership, two ad metrics, photo/video/carousel previews, and no other campaigns');

    global.fetch=async(url,init={})=>{
      const u=new URL(url);assert.equal(u.hostname,'business-api.tiktok.com');
      const req=JSON.parse(init.body);let {name,arguments:args}=req.params;
      if(name==='tool_execute'){name=args.tool_name;args=args.params;}
      tiktokCalls.push({name,args});
      let payload;
      if(name==='auth_advertiser_get')payload={data:{list:[{advertiser_id:tiktokAccount,advertiser_name:'MZJ TT'}]}};
      else if(name==='advertiser_info_get')payload={data:{list:[{advertiser_id:tiktokAccount,currency:'SAR'}]}};
      else if(name==='campaign_get')payload={data:{list:[{campaign_id:tiktokCampaign}],page_info:{total_page:1}}};
      else if(name==='ad_get')payload={data:{list:[
        {ad_id:'100000000000001',ad_name:'TT Video',campaign_id:tiktokCampaign,adgroup_id:'grp1',video_id:'video-1'},
        {ad_id:'100000000000002',ad_name:'TT Carousel',campaign_id:tiktokCampaign,adgroup_id:'grp1',image_ids:['image-1','image-2']},
      ],page_info:{total_page:1}}};
      else if(name==='adgroup_get')payload={data:{list:[{adgroup_id:'grp1',adgroup_name:'TT group',campaign_id:tiktokCampaign}],page_info:{total_page:1}}};
      else if(name==='tool_get')payload=[{inputSchema:{properties:{metrics:{items:{enum:['spend','impressions','clicks','onsite_form','likes','comments','shares','video_play_actions']}}}}}];
      else if(name==='report_integrated_get'){
        assert.equal(args.data_level,'AUCTION_AD');assert.deepEqual(args.dimensions,['ad_id']);
        payload={data:{list:[
          {dimensions:{ad_id:'100000000000001'},metrics:{spend:12,impressions:100,clicks:10,onsite_form:3,likes:4,comments:3,shares:2,video_play_actions:40}},
          {dimensions:{ad_id:'100000000000002'},metrics:{spend:18,impressions:200,clicks:20,onsite_form:4,likes:5,comments:3,shares:2}},
        ],page_info:{total_page:1}}};
      } else if(name==='file_video_ad_info')payload={data:{list:[{video_id:'video-1',preview_url:'https://cdn.example.com/video.mp4',video_cover_url:'https://cdn.example.com/poster.jpg'}]}};
      else if(name==='file_image_ad_info')payload={data:{list:[{image_id:'image-1',image_url:'https://cdn.example.com/img1.jpg'},{image_id:'image-2',image_url:'https://cdn.example.com/img2.jpg'}]}};
      else throw Error('Unexpected TikTok method '+name);
      return response({jsonrpc:'2.0',id:1,result:{structuredContent:{code:0,...payload}}});
    };
    const ttReport=await tiktok.tiktokStandaloneCampaignAds(sql,tiktokAccount,tiktokCampaign,'2026-11-01','2026-12-05');
    assert.equal(ttReport.ads.length,2);
    assert.equal(ttReport.ads[0].kind,'video');
    assert.equal(ttReport.ads[0].videoUrl,'https://cdn.example.com/video.mp4');
    assert.equal(ttReport.ads[0].spend,12);
    assert.equal(ttReport.ads[0].interactions,9);
    assert.equal(ttReport.ads[1].kind,'carousel');
    assert.equal(ttReport.ads[1].mediaUrls.length,2);
    assert.equal(ttReport.ads[1].leads,4);
    await assert.rejects(()=>tiktok.tiktokStandaloneCampaignAds(sql,'9999999999999999999',tiktokCampaign,'2026-11-01','2026-12-05'));
    assert(!tiktokCalls.some(c=>c.name==='ad_create'||c.name==='campaign_create'));
    console.log('PASS TikTok MCP: authorized campaign ad listing, ad-level metrics, video and carousel previews, no write operations');

    process.env.WINDSOR_SNAPCHAT_API_KEY='fixture-key';
    process.env.WINDSOR_SNAPCHAT_CURRENCY='SAR';
    const rows=[
      {date:'2026-11-01',source:'snapchat',account_name:'MZJ',account_id:'snap-account',campaign:'Campaign X',campaign_id:'snap-campaign',ad_id:'ad1',ad_name:'Snap Image',ad_squad_id:'sq',ad_squad_name:'Group',currency:'SAR',spend:10,clicks:2,native_leads:1,engagements:3,impressions:50,video_views:0},
      {date:'2026-11-02',source:'snapchat',account_name:'MZJ',account_id:'snap-account',campaign:'Campaign X',campaign_id:'snap-campaign',ad_id:'ad1',ad_name:'Snap Image',ad_squad_id:'sq',ad_squad_name:'Group',currency:'SAR',spend:20,clicks:3,native_leads:2,engagements:4,impressions:60,video_views:0},
      {date:'2026-11-01',source:'snapchat',account_name:'MZJ',account_id:'snap-account',campaign:'Campaign X',campaign_id:'snap-campaign',ad_id:'ad2',ad_name:'Snap Video',ad_squad_id:'sq',ad_squad_name:'Group',currency:'SAR',spend:30,clicks:5,native_leads:4,engagements:7,impressions:100,video_views:60},
      {date:'2026-11-01',source:'snapchat',account_name:'Foreign',account_id:'foreign',campaign:'Campaign X',campaign_id:'snap-campaign',ad_id:'foreignAd',ad_name:'Foreign',currency:'SAR',spend:900,native_leads:900},
    ];
    global.fetch=async url=>{
      const u=new URL(url);assert.equal(u.hostname,'connectors.windsor.ai');
      assert.equal(u.searchParams.get('api_key'),'fixture-key');
      snapCalls.push(u.searchParams.get('fields'));
      if(u.searchParams.get('fields').includes('creative_media_url'))return response({data:[
        {date:'2026-11-01',source:'snapchat',account_id:'snap-account',campaign_id:'snap-campaign',ad_id:'ad1',creative_id:'creative1',creative_media_url:'https://cdn.example.com/image.jpg',thumbnail_url:'https://cdn.example.com/image.jpg'},
        {date:'2026-11-01',source:'snapchat',account_id:'snap-account',campaign_id:'snap-campaign',ad_id:'ad2',creative_id:'creative2',creative_media_url:'https://cdn.example.com/video.mp4',thumbnail_url:'https://cdn.example.com/video.jpg'},
      ]});
      return response({data:[...rows,rows[0]]});
    };
    const snapReport=await snap.snapchatStandaloneCampaignAds('snap-account','snap-campaign','2026-11-01','2026-12-05');
    assert.equal(snapReport.ads.length,2);
    assert.equal(snapReport.ads[0].spend,30,'daily values sum once per ad');
    assert.equal(snapReport.ads[0].leads,3);
    assert.equal(snapReport.ads[1].spend,30);
    assert.equal(snapReport.ads[1].kind,'video');
    assert.equal(snapReport.ads[1].videoUrl,'https://cdn.example.com/video.mp4');
    assert(!snapCalls[0].includes('creative_media_url') && snapCalls[1].includes('creative_media_url'));
    assert(snapCalls.length===2,'media retrieved separately from additive paid metrics');
    console.log('PASS Snapchat Windsor: one campaign/account, daily ad aggregation, distinct media query, foreign account excluded');

    const page=fs.readFileSync(path.join(root,'src/marketing/reports/ReportContent.tsx'),'utf8');
    const insider=fs.readFileSync(path.join(root,'src/marketing/components/CampaignReportPage.tsx'),'utf8');
    const api=fs.readFileSync(path.join(root,'server/campaign-insights.ts'),'utf8');
    assert(page.includes('section.groups'));
    assert(page.includes('section.ads'));
    assert(!page.includes('CampaignAdsDetailsPanel'));
    assert(!insider.includes('CampaignAdsDetailsPanel'));
    assert(api.includes("mode === 'ad_details'")&&api.includes("view !== 'marketing'"));
    assert(!api.includes('insert into marketing.campaign_ad_details'));
    console.log('PASS scope: independent Marketing Campaign Reports only; engagement report untouched, no new tables/writes');
  }finally{
    global.fetch=originalFetch;
    for(const key of ['META_ADS_ACCESS_TOKEN','META_AD_ACCOUNT_IDS','WINDSOR_SNAPCHAT_API_KEY','WINDSOR_SNAPCHAT_CURRENCY']){
      if(oldEnv[key]===undefined)delete process.env[key];else process.env[key]=oldEnv[key];
    }
  }
})().catch(err=>{console.error(err);process.exitCode=1});
