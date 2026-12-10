/** Offline checks: BulkPublish multi-platform publishing (TikTok, LinkedIn, Snapchat, Google Business, X). No live calls. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const compile = file => ts.transpileModule(fs.readFileSync(path.resolve(file), 'utf8'), { fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const m = await import(`data:text/javascript;base64,${Buffer.from(compile('server/_marketing-bulkpublish.ts')).toString('base64')}`);

// Upload responses: BulkPublish returns the item under `file`; every known shape must yield the id, and garbage must yield 0.
assert.equal(m.uploadedMediaId({ file: { id: 77 } }), 77);
assert.equal(m.uploadedMediaId({ id: 5 }), 5);
assert.equal(m.uploadedMediaId({ files: [{ id: 9 }] }), 9);
assert.equal(m.uploadedMediaId({ data: { file: { id: '12' } } }), 12);
assert.equal(m.uploadedMediaId({ success: true }), 0);

const day = n => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const video = Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0]);
const photo = Buffer.from([255, 216, 255, 224, 0, 16]);
const base = 'https://internal.mzj.test/approved';
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const channels = [
  { id: 501, platform: 'tiktok', isActive: true, needsReconnect: false, capabilities: { canPublishPosts: true } },
  { id: 502, platform: 'linkedin', isActive: true, needsReconnect: false, capabilities: { canPublishPosts: true } },
  { id: 503, platform: 'snapchat', isActive: true, needsReconnect: false, capabilities: { canPublishPosts: true } },
  { id: 504, platform: 'instagram', isActive: true, needsReconnect: false, capabilities: { canPublishPosts: true } },
];
const calls = [];
let postCounter = 900;
const originalFetch = globalThis.fetch, originalKey = process.env.BULKPUBLISH_API_KEY;
process.env.BULKPUBLISH_API_KEY = 'bp_TEST_ONLY_NOT_REAL';
for (const name of Object.keys(process.env)) if (/^BULKPUBLISH_PUBLISH_/.test(name)) delete process.env[name];
globalThis.fetch = async (uri, options = {}) => {
  const url = String(uri); calls.push({ url, method: options.method || 'GET', body: options.body });
  if (url.endsWith('.mp4')) return new Response(video, { status: 200, headers: { 'content-type': 'video/mp4' } });
  if (url.endsWith('.jpg')) return new Response(photo, { status: 200, headers: { 'content-type': 'image/jpeg' } });
  if (url.endsWith('/api/channels')) return json({ channels });
  if (url.endsWith('/api/media')) return json({ id: 7000 + calls.length });
  if (url.endsWith('/api/posts') && options.method === 'POST') return json({ post: { id: postCounter++, status: 'scheduled' } });
  if (/\/api\/posts\/\d+$/.test(url) && (options.method || 'GET') === 'GET') return json({ post: { id: 900, status: 'published', publishedAt: '2026-12-10T10:00:00Z', postPlatforms: [{ platform: 'linkedin', status: 'published', platformUrl: 'https://www.linkedin.com/feed/update/urn:li:activity:1' }] } });
  throw new Error(`Unexpected request ${options.method || 'GET'} ${url}`);
};
const media = (name, mime) => ({ fileName: name, mimeType: mime, fileUrl: `${base}/${name}` });
const lastPost = () => JSON.parse([...calls].reverse().find(c => c.url.endsWith('/api/posts') && c.method === 'POST').body);
try {
  // Platform code mapping (adapter ↔ shared stay identical).
  for (const [code, key] of [['tiktok', 'tiktok'], ['linkedin', 'linkedin'], ['snapchat', 'snapchat'], ['snap', 'snapchat'], ['google', 'google_my_business'], ['gmb', 'google_my_business'], ['x', 'x'], ['twitter', 'x']]) assert.equal(m.bulkPublishPlatform(code), key, code);
  for (const code of ['facebook', 'instagram', 'youtube', '', null]) assert.throws(() => m.bulkPublishPlatform(code), /BulkPublish/);
  const sharedSource = fs.readFileSync('shared/marketing-workflow.ts', 'utf8');
  const adapterSource = fs.readFileSync('server/_marketing-bulkpublish.ts', 'utf8');
  for (const [key, list] of Object.entries({ tiktok: ['tiktok'], linkedin: ['linkedin'], snapchat: ['snapchat', 'snap'], google_my_business: ['google', 'google-ads', 'google_business', 'google_my_business', 'gmb', 'googlebusiness'], x: ['x', 'twitter'] })) {
    const quoted = list.map(a => `'${a}'`).join(', ');
    assert.ok(sharedSource.includes(`${key}: [${quoted}]`), `shared aliases for ${key}`);
    assert.ok(adapterSource.includes(`${key}: [${quoted}]`), `adapter aliases for ${key}`);
  }

  // Channel discovery: no hard-coded IDs.
  assert.deepEqual(await m.resolveBulkPublishChannel('linkedin'), { channelId: 502, platform: 'linkedin' });
  await assert.rejects(() => m.resolveBulkPublishChannel('x'), /لا توجد قناة X/);
  await assert.rejects(() => m.resolveBulkPublishChannel('google_my_business'), /Google Business/);
  channels.push({ id: 505, platform: 'linkedin', isActive: true, needsReconnect: false, capabilities: { canPublishPosts: true } });
  await assert.rejects(() => m.resolveBulkPublishChannel('linkedin'), /أكثر من قناة LinkedIn/);
  process.env.BULKPUBLISH_PUBLISH_LINKEDIN_CHANNEL_ID = '505';
  assert.equal((await m.resolveBulkPublishChannel('linkedin')).channelId, 505);
  process.env.BULKPUBLISH_PUBLISH_LINKEDIN_CHANNEL_ID = '999';
  await assert.rejects(() => m.resolveBulkPublishChannel('linkedin'), /غير موجودة/);
  delete process.env.BULKPUBLISH_PUBLISH_LINKEDIN_CHANNEL_ID; channels.pop();
  channels[2].needsReconnect = true;
  await assert.rejects(() => m.resolveBulkPublishChannel('snapchat'), /إعادة ربط/);
  channels[2].needsReconnect = false;

  // LinkedIn: one image → post, 3 images → multi_image, video → post; 3000 chars.
  let r = await m.scheduleBulkPublish({ platform: 'linkedin', date: day(5), time: '10:00', caption: 'نص', hashtags: '#MZJ', files: [media('a.jpg', 'image/jpeg')], format: 'photo_post' });
  assert.equal(lastPost().postTypeOverrides.linkedin, 'post'); assert.equal(r.bulkPlatform, 'linkedin'); assert.equal(r.status, 'scheduled');
  channels.splice(4, 1);
  await m.scheduleBulkPublish({ platform: 'linkedin', date: day(5), time: '10:00', caption: 'نص', hashtags: '#MZJ', files: ['a', 'b', 'c'].map(n => media(`${n}.jpg`, 'image/jpeg')), format: 'carousel' });
  assert.equal(lastPost().postTypeOverrides.linkedin, 'multi_image'); assert.equal(lastPost().mediaFiles.length, 3);
  await m.scheduleBulkPublish({ platform: 'linkedin', date: day(5), time: '10:00', caption: 'نص', hashtags: '#MZJ', files: [media('v.mp4', 'video/mp4')], format: 'video' });
  assert.equal(lastPost().postTypeOverrides.linkedin, 'post');
  await assert.rejects(() => m.scheduleBulkPublish({ platform: 'linkedin', date: day(5), time: '10:00', caption: 'x'.repeat(3001), hashtags: '', files: [media('a.jpg', 'image/jpeg')] }), /3000/);
  await assert.rejects(() => m.scheduleBulkPublish({ platform: 'linkedin', date: day(5), time: '10:00', caption: 'ن', hashtags: '', files: [media('v.mp4', 'video/mp4'), media('a.jpg', 'image/jpeg')] }), /دون خلط/);
  assert.equal(JSON.stringify(lastPost()).includes('platformSpecific'), false, 'LinkedIn sends no TikTok settings');

  // Snapchat: story (image) sends no caption; spotlight (video reel) caps description at 160; exactly one media.
  await m.scheduleBulkPublish({ platform: 'snapchat', date: day(5), time: '17:45', caption: 'نص طويل', hashtags: '#MZJ', files: [media('a.jpg', 'image/jpeg')], format: 'story' });
  assert.equal(lastPost().postTypeOverrides.snapchat, 'story'); assert.equal('content' in lastPost(), false);
  r = await m.scheduleBulkPublish({ platform: 'snapchat', date: day(5), time: '19:30', caption: 'ك'.repeat(120) + ' ' + 'ل'.repeat(120), hashtags: '#MZJ', files: [media('v.mp4', 'video/mp4')], format: 'reel', postTypeName: 'Spotlight' });
  assert.equal(lastPost().postTypeOverrides.snapchat, 'spotlight'); assert.ok(Array.from(lastPost().content).length <= 160); assert.equal(r.captionTruncated, true);
  await m.scheduleBulkPublish({ platform: 'snapchat', date: day(5), time: '17:45', caption: 'نص', hashtags: '', files: [media('v.mp4', 'video/mp4')], format: 'story', postTypeName: 'Story' });
  assert.equal(lastPost().postTypeOverrides.snapchat, 'story');
  // A Snapchat image carousel is one Story per image (details in test-marketing-snapchat-story-per-image); Google Business still takes a single file.
  r = await m.scheduleBulkPublish({ platform: 'snapchat', date: day(5), time: '17:45', caption: 'ن', hashtags: '', files: [media('a.jpg', 'image/jpeg'), media('b.jpg', 'image/jpeg')], format: 'story' });
  assert.equal(r.postIds.length, 2);
  assert.throws(() => m.bulkPublishMediaKind('google_my_business', [media('a.jpg', 'image/jpeg'), media('b.jpg', 'image/jpeg')]), /ملفًا واحدًا/);

  // TikTok keeps its own settings and the legacy wrapper.
  await m.scheduleBulkPublishTikTok({ date: day(5), time: '20:00', caption: 'نص', hashtags: '#MZJ', files: [media('v.mp4', 'video/mp4')], format: 'reel' });
  assert.equal(lastPost().platformSpecific.tiktok.privacyLevel, 'PUBLIC_TO_EVERYONE'); assert.equal(lastPost().postTypeOverrides.tiktok, 'video');

  // Google Business / X are prepared and fail clearly while the channel is not connected; images only for Google.
  await assert.rejects(() => m.scheduleBulkPublish({ platform: 'google', date: day(5), time: '10:00', caption: 'ن', hashtags: '', files: [media('a.jpg', 'image/jpeg')] }), /Google Business/);
  await assert.rejects(() => m.scheduleBulkPublish({ platform: 'google', date: day(5), time: '10:00', caption: 'ن', hashtags: '', files: [media('v.mp4', 'video/mp4')] }), /لا يدعم الفيديو/);
  await assert.rejects(() => m.scheduleBulkPublish({ platform: 'x', date: day(5), time: '10:00', caption: 'ن'.repeat(281), hashtags: '', files: [media('a.jpg', 'image/jpeg')] }), /280/);
  channels.push({ id: 601, platform: 'google_my_business', isActive: true, needsReconnect: false }, { id: 602, platform: 'x', isActive: true });
  await m.scheduleBulkPublish({ platform: 'google', date: day(5), time: '10:00', caption: 'نص', hashtags: '#MZJ', files: [media('a.jpg', 'image/jpeg')] });
  assert.deepEqual(lastPost().channels, [{ channelId: 601, platform: 'google_my_business' }]); assert.equal(lastPost().postTypeOverrides.google_my_business, 'standard');
  await m.scheduleBulkPublish({ platform: 'x', date: day(5), time: '10:00', caption: 'نص', hashtags: '#MZJ', files: [media('a.jpg', 'image/jpeg')] });
  assert.equal('postTypeOverrides' in lastPost(), false);

  // Never an immediate publish; status read finds the right platform entry and URL.
  assert.equal(calls.some(c => /\/publish$|\/retry$/.test(c.url)), false);
  const status = await m.bulkPublishStatus('linkedin', 900);
  assert.equal(status.status, 'published'); assert.match(status.url, /linkedin\.com/);
  await assert.rejects(() => m.bulkPublishStatus('facebook', 900), /BulkPublish/);
  // Past times are refused.
  await assert.rejects(() => m.scheduleBulkPublish({ platform: 'linkedin', date: '2020-01-01', time: '10:00', caption: 'ن', hashtags: '', files: [media('a.jpg', 'image/jpeg')] }), /دقيقتين/);

  // Wiring: workflow/index/UI route BulkPublish platforms and keep Meta/YouTube direct.
  const workflow = fs.readFileSync('server/marketing/workflow.ts', 'utf8');
  const index = fs.readFileSync('server/marketing/index.ts', 'utf8');
  const ui = fs.readFileSync('src/marketing/workflow/PublishPage.tsx', 'utf8');
  assert.match(workflow, /checkScheduledBulkPublish/); assert.match(workflow, /work_bulk_status/); assert.match(workflow, /work_bulk_reschedule/);
  assert.match(workflow, /WORK_BULKPUBLISH_PLATFORM_CODES/); assert.doesNotMatch(workflow, /platform_code !== 'tiktok'/);
  assert.match(index, /workPlatformUsesBulkPublish\(schedule\.platform_code\)/); assert.match(index, /scheduleBulkPublish\(\{platform:bulkPlatform/);
  assert.match(index, /publishOptions\.publishNow===true/);
  assert.match(ui, /workPlatformUsesBulkPublish/); assert.doesNotMatch(ui, /platform_code === 'tiktok'/);
  // Task-format sizes (work_items.formats) are honoured at publish time; size fallback covers every publishable platform.
  assert.match(workflow, /jsonb_array_elements\(i\.formats\) e where e->>'id'=jf\.format_id/);
  assert.match(workflow, /coalesce\(source_format\.width,item_format\.width\)=destination_format\.width/);
  assert.match(workflow, /const sizeFallback = !files\.length && workPlatformPublishable\(format\.platform_code\)/);
  // «نشر الآن» shows on every publishable post even before the prep was saved: save_prep then publish_line_now.
  assert.match(ui, /savePrepAndPublishNow/); assert.match(ui, /line-publish-now-unsaved/);
  const fn = ui.slice(ui.indexOf('async function savePrepAndPublishNow'), ui.indexOf('async function saveLink'));
  assert.ok(fn.indexOf("'save_prep'") > -1 && fn.indexOf("'save_prep'") < fn.indexOf("'publish_line_now'"), 'prep is saved before publishing');
  assert.doesNotMatch(fn, /window\.confirm/, '«نشر الآن» has no approval popup');
  console.log('PASS: BulkPublish multi-platform (TikTok, LinkedIn, Snapchat, Google Business, X): discovery, post types, limits, status, wiring');
} finally {
  globalThis.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.BULKPUBLISH_API_KEY; else process.env.BULKPUBLISH_API_KEY = originalKey;
}

// The agenda stores Google under the platform code «google-ads»; it must route to Google Business via BulkPublish.
assert.equal(m.bulkPublishPlatform('google-ads'), 'google_my_business');
console.log('PASS: google-ads platform code routes to Google Business');
