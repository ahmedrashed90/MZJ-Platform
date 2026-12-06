'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createLoader } = require('./marketing-workflow-test-support.cjs');
const root = path.resolve(__dirname, '..');
const requests = [];
let simulateMissingMetrics = false;
const clean = (value) => String(value == null ? '' : value).trim();
const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const array = (value) => Array.isArray(value) ? value : [];
const fakeConnection = async () => ({ connected: true, access_token_encrypted: 'encrypted', refresh_token_encrypted: 'encrypted' });
const directStub = { clean, object, array, loadConnection: fakeConnection, decryptSecret: () => 'TEST_TOKEN' };
function reply(data) { return { ok: true, status: 200, payload: data }; }
function tt(data) { return reply({ code: 0, data }); }
function pagination(list) { return { list, page_info: { total_page: 1 } }; }
async function mockFetch(url, opts) {
  const uri = new URL(url);
  const api = uri.pathname;
  requests.push({ pathname: api, params: uri.searchParams, opts });
  if (api.includes('/open_api/')) {
    if (api.endsWith('/oauth2/advertiser/get/')) return tt({ list: [{ advertiser_id: '123456789', advertiser_name: 'Ads' }] });
    if (api.endsWith('/advertiser/info/')) return tt({ list: [{ advertiser_id: '123456789', currency: 'SAR', timezone: 'Asia/Riyadh', name: 'Test Ads' }] });
    if (api.endsWith('/campaign/get/')) return tt(pagination([{ campaign_id: '333333333', objective_type: 'LEAD_GENERATION', campaign_name: 'Campaign' }]));
    if (api.endsWith('/adgroup/get/')) return tt(pagination([{ campaign_id: '333333333', adgroup_id: '444444444', adgroup_name: 'Group Alpha', operation_status: 'ENABLE' }]));
    if (api.endsWith('/ad/get/')) return tt(pagination([
      { campaign_id: '333333333', adgroup_id: '444444444', ad_id: '555555555', ad_name: 'Video A', video_id: '777777777', ad_text: 'Message', operation_status: 'ENABLE' },
      { campaign_id: '333333333', adgroup_id: '444444444', ad_id: '666666666', ad_name: 'Carousel B', image_ids: ['888888888','999999999'], operation_status: 'ENABLE' },
    ]));
    if (api.endsWith('/report/integrated/get/')) {
      if (simulateMissingMetrics) throw new Error('TikTok reporting disabled');
      return tt(pagination([
      { dimensions: { ad_id: '555555555' }, metrics: { spend: '100', clicks: '12', impressions: '1000', result: '3', onsite_form: '3', video_play_actions: '80' } },
      { dimensions: { ad_id: '666666666' }, metrics: { spend: '25', clicks: '6', impressions: '400', result: '1', onsite_form: '1' } },
    ]));
    }
    if (api.endsWith('/file/video/ad/info/')) return tt({ list: [{ video_id: '777777777', video_cover_url: 'https://cdn.example/video.jpg', preview_url: 'https://cdn.example/video.mp4' }] });
    if (api.endsWith('/file/image/ad/info/')) return tt({ list: [
      { image_id: '888888888', image_url: 'https://cdn.example/one.jpg' }, { image_id: '999999999', image_url: 'https://cdn.example/two.jpg' },
    ] });
    throw new Error('Unexpected TikTok endpoint: ' + api);
  }
  if (api.endsWith('/me/adaccounts')) return reply({ data: [{ id: 'act_123456789', name: 'Meta', currency: 'SAR' }] });
  if (api.endsWith('/333333333')) return reply({ id: '333333333', account_id: '123456789', objective: 'OUTCOME_LEADS' });
  if (api.endsWith('/333333333/adsets')) return reply({ data: [{ id: '444444444', name: 'Ad Set Alpha', effective_status: 'ACTIVE' }] });
  if (api.endsWith('/333333333/ads')) return reply({ data: [
    { id: '555555555', name: 'Meta Carousel', effective_status: 'ACTIVE', adset: { id: '444444444', name: 'Ad Set Alpha' }, creative: { id: 'creative1', object_type: 'PHOTO', thumbnail_url: 'https://cdn.example/thumb.jpg', object_story_spec: { link_data: { message: 'Hello', child_attachments: [{ picture: 'https://cdn.example/card1.jpg' }, { picture: 'https://cdn.example/card2.jpg' }] } } } },
    { id: '666666666', name: 'Meta Video', effective_status: 'ACTIVE', adset: { id: '444444444', name: 'Ad Set Alpha' }, creative: { id: 'creative2', object_type: 'VIDEO', thumbnail_url: 'https://cdn.example/thumb2.jpg', object_story_spec: { video_data: { video_id: '777777777' } } } },
  ] });
  if (api.endsWith('/333333333/insights')) {
    if (simulateMissingMetrics) throw new Error('Meta reporting disabled');
    return reply({ data: [
    { ad_id: '555555555', spend: '30', impressions: '100', clicks: '3', actions: [{ action_type: 'lead', value: '2' }] },
    { ad_id: '666666666', spend: '70', impressions: '200', clicks: '5', actions: [{ action_type: 'lead', value: '4' }] },
  ] });
  }
  if (api.endsWith('/v25.0/')) return reply({ '777777777': { source: 'https://cdn.example/vid.mp4', picture: 'https://cdn.example/poster.jpg' } });
  throw new Error('Unexpected Meta endpoint: ' + api);
}
directStub.fetchJson = mockFetch;
const loadTikTok = createLoader(root, { './_direct-social.js': directStub });
const loadMeta = createLoader(root, { './_direct-social.js': directStub, 'node:crypto': { default: require('node:crypto') } });
(async () => {
  const tiktok = loadTikTok('server/_direct-tiktok-ads.ts').tiktokAdsCampaignDetails;
  const meta = loadMeta('server/_direct-meta.ts').metaAdsCampaignDetails;
  const query = { accountId: '123456789', campaignId: '333333333', datePreset: 'last_30d' };
  const tt = await tiktok({}, {}, query);
  assert.equal(tt.groups.length, 1);
  assert.equal(tt.groups[0].adCount, 2);
  assert.equal(tt.ads.length, 2);
  assert.equal(tt.ads[0].kind, 'video');
  assert.equal(tt.ads[0].videoUrl, 'https://cdn.example/video.mp4');
  assert.equal(tt.ads[1].kind, 'carousel');
  assert.equal(tt.ads[1].mediaUrls.length, 2);
  assert.equal(tt.ads[0].spend + tt.ads[1].spend, 125, 'carousel assets must not multiply spend');
  assert.equal(tt.ads[0].results, 3);
  await assert.rejects(() => tiktok({}, {}, { ...query, accountId: '999999999' }), /غير مصرح/);
  const mt = await meta({}, { ...query, accountId: 'act_123456789' });
  assert.equal(mt.groups.length, 1);
  assert.equal(mt.groups[0].adCount, 2);
  assert.equal(mt.ads[0].kind, 'carousel');
  assert.equal(mt.ads[0].mediaUrls.length >= 2, true);
  assert.equal(mt.ads[1].videoUrl, 'https://cdn.example/vid.mp4');
  assert.equal(mt.ads[1].results, 4);
  assert.equal(mt.ads[0].spend + mt.ads[1].spend, 100);
  await assert.rejects(() => meta({}, { ...query, accountId: 'act_999999999' }), /غير مصرح/);
  simulateMissingMetrics = true;
  const noTtMetrics = await tiktok({}, {}, query);
  const noMetaMetrics = await meta({}, { ...query, accountId: 'act_123456789' });
  assert.equal(noTtMetrics.ads[0].spend, null, 'TikTok missing insights must not render as zero');
  assert.equal(noMetaMetrics.ads[0].spend, null, 'Meta missing insights must not render as zero');
  assert(noTtMetrics.warnings.length && noMetaMetrics.warnings.length);
  simulateMissingMetrics = false;

  const handler = fs.readFileSync(path.join(root,'server/marketing/direct-publish.ts'), 'utf8');
  const page = fs.readFileSync(path.join(root,'src/marketing/pages/DirectPublishPage.tsx'), 'utf8');
  assert(handler.includes('action === "ads_details"') && handler.includes('metaAdsCampaignDetails') && handler.includes('tiktokAdsCampaignDetails'));
  assert(handler.includes('return "marketing.platforms.view";'));
  assert(page.includes('<DirectCampaignHierarchy') && page.includes('dp-campaign-open') && page.includes('ad.videoUrl'));
  assert(requests.every((r) => !r.opts?.method || r.opts.method === 'GET'), 'no mutating API calls');
  console.log('PASS direct TikTok / Meta hierarchy: account ownership, group/ad media, ad-level metrics, read-only, no double-counting');
})().catch((error) => { console.error(error); process.exitCode = 1; });
