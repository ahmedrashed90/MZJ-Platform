// Regression: publishing goes through the platform for Meta + YouTube only, activated per post
// inside «تجهيز النشر», with typed size profiles (type + aspect ratio + platform) and approved hours.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createLoader } = require('./marketing-workflow-test-support.cjs');
const root = process.cwd();
const load = createLoader(root, {});
const d = load('shared/marketing-workflow.ts');
const read = f => fs.readFileSync(f, 'utf8');
const tests = [];
const test = (n, f) => tests.push([n, f]);
const fmt = (id, extra = {}) => ({ id, platform_id: '', platform_name: '', platform_code: '', name: id, ...extra });
const file = (id, format_id, name = 'a.jpg', mime = 'image/jpeg') => ({ id, name, mime_type: mime, file_size: 1, category: 'final', format_id, status: 'ready' });
const target = (code, name, extra = {}) => ({ id: 't-' + code + name, platform_id: 'p', platform_name: code, platform_code: code, name, ...extra });

test('Only Meta and YouTube publish directly; TikTok/Snapchat/LinkedIn/Google/X go through BulkPublish', () => {
  for (const c of ['facebook', 'instagram', 'youtube']) assert.equal(d.workPlatformSupportsAutoPublish(c), true);
  for (const c of ['tiktok', 'snapchat', 'linkedin', 'google', 'x', '', null]) assert.equal(d.workPlatformSupportsAutoPublish(c), false);
  for (const c of ['tiktok', 'snapchat', 'linkedin', 'google', 'x']) { assert.equal(d.workPlatformUsesBulkPublish(c), true, c); assert.equal(d.workPlatformPublishable(c), true, c); }
  for (const c of ['facebook', 'instagram', 'youtube']) { assert.equal(d.workPlatformUsesBulkPublish(c), false, c); assert.equal(d.workPlatformPublishable(c), true, c); }
  for (const c of ['pinterest', '', null, 'TIKTOK']) assert.equal(d.workPlatformPublishable(c), false, String(c));
  assert.equal(d.workBulkPublishKey('google'), 'google_my_business');
});
test('Approved publishing hours per platform and format', () => {
  assert.equal(d.defaultWorkPublishTime('instagram', 'Story'), '11:00');
  assert.equal(d.defaultWorkPublishTime('instagram', 'Reel'), '19:00');
  assert.equal(d.defaultWorkPublishTime('facebook', 'Reel'), '17:00');
  assert.equal(d.defaultWorkPublishTime('facebook', 'Story'), '17:45');
  assert.equal(d.defaultWorkPublishTime('youtube', 'Shorts'), '18:00');
});
test('A typed 9:16 video profile serves reels/stories/shorts of its platforms, never a 4:5 photo post', () => {
  const profile = fmt('d916', { media_type: 'video', aspect_ratio: '9:16', platform_codes: ['instagram', 'facebook', 'youtube'] });
  const files = [file('f1', 'd916', 'v.mp4', 'video/mp4')];
  for (const [code, name] of [['instagram', 'Reel'], ['instagram', 'Story'], ['facebook', 'Reel'], ['youtube', 'Shorts']])
    assert.deepEqual(d.matchingWorkflowPublishFiles(files, [profile], target(code, name), 'video').map(f => f.id), ['f1'], code + name);
  assert.deepEqual(d.matchingWorkflowPublishFiles(files, [profile], target('tiktok', 'Reel'), 'video'), []);
});
test('A 9:16 image is accepted as a story but not as an Instagram photo post', () => {
  const profile = fmt('i916', { media_type: 'image', aspect_ratio: '9:16', platform_codes: ['instagram'] });
  const files = [file('f2', 'i916')];
  assert.equal(d.matchingWorkflowPublishFiles(files, [profile], target('instagram', 'Story'), 'image').length, 1);
  assert.equal(d.matchingWorkflowPublishFiles(files, [profile], target('instagram', 'Photo post'), 'image').length, 0);
});
test('A 4:5 image profile serves photo posts; 16:9 video serves regular video', () => {
  const p45 = fmt('i45', { media_type: 'image', aspect_ratio: '4:5', platform_codes: [] });
  assert.equal(d.matchingWorkflowPublishFiles([file('f3', 'i45')], [p45], target('facebook', 'Photo post'), 'image').length, 1);
  const p169 = fmt('v169', { media_type: 'video', aspect_ratio: '16:9', platform_codes: ['youtube'] });
  assert.equal(d.matchingWorkflowPublishFiles([file('f4', 'v169', 'v.mp4', 'video/mp4')], [p169], target('youtube', 'Video'), 'video').length, 1);
});
test('Legacy pixel formats keep exact pixel matching (November tasks untouched)', () => {
  const legacy = fmt('l1', { width: 1080, height: 1920, aspect_ratio: '9:16' });
  const t = target('instagram', 'Story', { width: 1080, height: 1350 });
  assert.equal(d.matchingWorkflowPublishFiles([file('f5', 'l1')], [legacy], t, 'image').length, 0);
  assert.equal(d.matchingWorkflowPublishFiles([file('f5', 'l1')], [legacy], target('instagram', 'Story', { width: 1080, height: 1920 }), 'image').length, 1);
});
test('Older/other-size approved files are still accepted for Meta/YouTube using the closest ratio', () => {
  const a = fmt('a', { width: 1080, height: 1350 }), b = fmt('b', { width: 1080, height: 1920 });
  const files = [file('fa', 'a'), file('fb', 'b')];
  assert.deepEqual(d.fallbackWorkPublishFiles(files, [a, b], target('instagram', 'Story'), 'image').map(f => f.id), ['fb']);
  assert.deepEqual(d.fallbackWorkPublishFiles(files, [a, b], target('instagram', 'Photo post'), 'image').map(f => f.id), ['fa']);
  assert.deepEqual(d.fallbackWorkPublishFiles([file('v', 'a', 'v.mp4', 'video/mp4')], [a], target('youtube', 'Shorts'), 'video').map(f => f.id), ['v']);
  assert.deepEqual(d.fallbackWorkPublishFiles(files, [a, b], target('instagram', 'Story'), 'video'), []);
});
const server = read('server/marketing/workflow.ts'), ui = read('src/marketing/workflow/PublishPage.tsx'), dash = read('src/marketing/pages/MarketingDashboardPage.tsx');
test('Per-post activation actions exist and are gated by the publish setting and permission', () => {
  assert.match(server, /action === 'work_activate_line'/);
  assert.match(server, /action === 'work_deactivate_line'/);
  const body = server.slice(server.indexOf('async function setLineAutoPublish'), server.indexOf('async function activateWorkflowPlan'));
  assert.match(body, /marketing\.publish\.now/);
  assert.match(body, /settings\.enabled/);
  assert.match(body, /workPlatformPublishable/);
  assert.match(body, /manualOnly/);
});
test('«نشر الآن»: same gates as activation, skips only the hour check, rolls back if never sent', () => {
  assert.match(server, /action === 'work_publish_line_now'/);
  const now = server.slice(server.indexOf('async function publishLineNow'), server.indexOf('async function activateWorkflowPlan'));
  assert.match(now, /setLineAutoPublish\(sql, user, body, true, true\)/);
  assert.match(now, /publishTarget\(sql, user, \{ scheduleId: activated\.scheduleId \}, services, true\)/);
  assert.match(now, /-'autoPublish'/);
  const target = server.slice(server.indexOf('async function publishTarget'), server.indexOf('async function resetPublicationAfterCheck'));
  assert.match(target, /!immediate && publishDate && due > riyadhNow/);
  // the immediate flag is a function argument only: never taken from the request body, never passed by the cron
  assert.doesNotMatch(target, /body\.immediate|body\.publishNow/);
  const cron = server.slice(server.indexOf('export async function runDueWorkflowPublications'), server.indexOf('export async function assertLegacyMarketingTarget'));
  assert.doesNotMatch(cron, /publishTarget\([^)]*true\)/);
});
test('UI: «نشر الآن» publishes directly (no confirmation popup) and calls publish_line_now', () => {
  assert.match(ui, /publish_line_now/);
  assert.doesNotMatch(ui, /window\.confirm\('(حفظ تجهيز النشر ثم )?نشر هذا المنشور الآن/);
  assert.match(ui, /نشر الآن<\/button>/);
});
test('workflowScheduleFiles SQL is syntactically balanced (mocked SQL cannot catch a missing parenthesis)', () => {
  const start = server.indexOf('export async function workflowScheduleFiles');
  const q = server.slice(server.indexOf('select f.*', start), server.indexOf('order by link.sort_order', start))
    .replace(/\$\{[^}]*\}/g, 'X').replace(/'[^']*'/g, '');
  assert.equal((q.match(/\(/g) || []).length, (q.match(/\)/g) || []).length);
});
test('publishTarget and reset hold no session advisory lock (a killed invocation leaks it and blocks every retry)', () => {
  const target = server.slice(server.indexOf('async function publishTarget'), server.indexOf('/** Read provider status only'));
  assert.doesNotMatch(target, /AdvisoryLock/);
  assert.match(target, /for update of s/);
  assert.match(target, /status='processing'/);
  assert.match(target, /status='verification_required' or \(status='processing' and updated_at<now\(\)-interval '15 minutes'\)/);
});
test('Meta publish stores the real permalink in publish_result.url (best effort, never fails a published post)', async () => {
  const index = read('server/marketing/index.ts');
  assert.match(index, /resolveMetaPostUrl\(schedule\.platform_code,result,/);
  assert.match(index, /\.catch\(\(\)=>''\)/);
  assert.ok(index.indexOf('resolveMetaPostUrl(schedule.platform_code') < index.indexOf("update marketing.publish_schedule set status='published'"));
  const mod = load('server/_meta-post-url.ts');
  const wait = async () => {};
  const calls = [];
  const fb = await mod.resolveMetaPostUrl('facebook', { id: '1', post_id: '9_8', publishFormat: 'photo_post' },
    async (path, params) => { calls.push([path, params.fields]); if (params.fields === 'permalink_url') return { permalink_url: '/9/posts/8' }; throw new Error('x'); }, wait);
  assert.equal(fb, 'https://www.facebook.com/9/posts/8');
  assert.equal(calls[0][0], '/9_8');
  const ig = await mod.resolveMetaPostUrl('instagram', { publish: { id: '17' } },
    async (path, params) => { assert.equal(path, '/17'); assert.equal(params.fields, 'permalink'); return { permalink: 'https://www.instagram.com/p/AbC/' }; }, wait);
  assert.equal(ig, 'https://www.instagram.com/p/AbC/');
  const none = await mod.resolveMetaPostUrl('instagram', { publish: { id: '17' } }, async () => { throw new Error('down'); }, wait);
  assert.equal(none, '');
  assert.equal(await mod.resolveMetaPostUrl('facebook', {}, async () => ({ permalink_url: 'https://x' }), wait), '');
  assert.equal(await mod.resolveMetaPostUrl('youtube', { id: 'a' }, async () => ({}), wait), '');
});
test('Cron honours per-post activation; Meta/YouTube wait for the approved hour, BulkPublish queues ahead', () => {
  const body = server.slice(server.indexOf('export async function runDueWorkflowPublications'), server.indexOf('export async function assertLegacyMarketingTarget'));
  assert.match(body, /'facebook','instagram','youtube',\.\.\.WORK_BULKPUBLISH_PLATFORM_CODES/);
  assert.match(body, /bulkConfirmed/);
  assert.match(body, /publish_options->>'autoPublish'='true'/);
  assert.match(body, /publishTime/);
});
test('Server marks and honours the size fallback', () => { assert.match(server, /sizeFallback/); assert.match(server, /fallbackWorkPublishFiles\(product\.files/); });
test('Server matches typed profiles when scheduling files', () => {
  assert.match(server, /profile\.aspect_ratio=\$\{aspect\}/);
  assert.match(server, /withDimensionProfiles/);
});
test('UI: activation lives in the preparation editor; outer card button is gone', () => {
  assert.match(ui, /activate_line/);
  assert.match(ui, /deactivate_line/);
  assert.doesNotMatch(dash, /activate_plan/);
});
(async () => {
  let failed = 0;
  for (const [n, f] of tests) { try { await f(); console.log('PASS ' + n); } catch (e) { failed++; console.error('FAIL ' + n, e.message); } }
  console.log(`${tests.length - failed}/${tests.length} line-publish checks passed`);
  process.exitCode = failed ? 1 : 0;
})();
