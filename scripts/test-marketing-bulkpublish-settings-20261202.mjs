/** Offline checks: per-platform BulkPublish scheduling settings (mode + default hours). */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('typescript');
let out = ts.transpileModule(fs.readFileSync('server/_marketing-bulkpublish-settings.ts', 'utf8'), { fileName: 'x.ts', compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
// Standalone: stub the two shared imports with the same contract.
out = out.replace(/import \{[^}]*\} from "\.\.\/shared\/marketing-workflow\.js";/, `
const WORK_BULKPUBLISH_PLATFORM_ALIASES = { tiktok: ['tiktok'], linkedin: ['linkedin'], snapchat: ['snapchat','snap'], google_my_business: ['google','google-ads','google_business','google_my_business','gmb','googlebusiness'], x: ['x','twitter'] };
const workBulkPublishKey = c => Object.entries(WORK_BULKPUBLISH_PLATFORM_ALIASES).find(([, a]) => a.includes(c))?.[0] ?? null;
const defaultWorkPublishTime = () => '20:00';`).replace(/import \{[^}]*\} from "\.\.\/shared\/marketing-publishing\.js";/, `const normalizeMarketingPublishFormat = n => /story|ستوري/i.test(n) ? 'story' : /صور|photo|post|بوست/i.test(n) ? 'photo_post' : 'reel';`);
const m = await import(`data:text/javascript;base64,${Buffer.from(out).toString('base64')}`);

const d = m.defaultBulkPublishSettings();
assert.deepEqual(Object.keys(d).sort(), ['facebook', 'google_my_business', 'instagram', 'linkedin', 'snapchat', 'tiktok', 'x', 'youtube']);
assert.equal(d.tiktok.mode, 'queued');
assert.equal(m.defaultPublishTimeFor(d, 'tiktok', 'ريل / فيديو'), '20:00');
assert.equal(m.defaultPublishTimeFor(d, 'tiktok', 'ستوري'), '11:30');
assert.equal(m.defaultPublishTimeFor(d, 'snap', 'ستوري'), '17:45');
assert.equal(m.defaultPublishTimeFor(d, 'google-ads', 'منشور'), '10:00');
assert.equal(m.defaultPublishTimeFor(d, 'instagram', 'ريل'), '19:00');
assert.equal(m.defaultPublishTimeFor(d, 'instagram', 'بوست صور'), '12:00');
assert.equal(m.defaultPublishTimeFor(d, 'facebook', 'ريل'), '17:00');
assert.equal(m.defaultPublishTimeFor(d, 'facebook', 'بوست صور'), '12:30');
assert.equal(m.defaultPublishTimeFor(d, 'youtube', 'Shorts'), '18:00');
assert.equal(m.defaultPublishTimeFor(d, 'pinterest', 'ريل'), '20:00', 'platforms without settings keep the code default');
const direct = m.normalizeBulkPublishSettings({ instagram: { mode: 'queued', times: { video: '21:00' } } });
assert.equal(direct.instagram.times.video, '21:00');
assert.equal(direct.instagram.mode, 'at_time', 'direct platforms have no scheduling mode');
assert.deepEqual(m.bulkPublishAtTimeCodes(direct), [], 'direct platforms are never held for BulkPublish');

const custom = m.normalizeBulkPublishSettings({ tiktok: { mode: 'at_time', times: { video: '21:15' } }, linkedin: { mode: 'bogus', times: { video: '25:99' } } });
assert.equal(custom.tiktok.mode, 'at_time');
assert.equal(custom.tiktok.times.video, '21:15');
assert.equal(custom.tiktok.times.image, '11:30', 'unset slots keep defaults');
assert.deepEqual(Object.keys(custom.tiktok.times).sort(), ['image', 'video'], 'only the two kinds exist');
// Settings saved with the old three slots keep their image hour (story for TikTok/Snapchat, post for the others).
const legacy = m.normalizeBulkPublishSettings({ tiktok: { times: { story: '12:10', post: '09:00' } }, linkedin: { times: { story: '08:00', post: '09:30' } } });
assert.equal(legacy.tiktok.times.image, '12:10');
assert.equal(legacy.linkedin.times.image, '09:30');
assert.equal(m.defaultPublishTimeFor(d, 'snap', 'Spotlight'), '19:30', 'Spotlight is a video');
assert.equal(custom.linkedin.mode, 'queued', 'invalid values fall back when reading');
assert.equal(custom.linkedin.times.video, '10:00');
assert.throws(() => m.normalizeBulkPublishSettings({ tiktok: { mode: 'bogus' } }, true), /طريقة الجدولة/);
assert.throws(() => m.normalizeBulkPublishSettings({ tiktok: { times: { video: '25:99' } } }, true), /وقت النشر/);
assert.deepEqual(m.bulkPublishAtTimeCodes(custom), ['tiktok']);
assert.equal(m.bulkPublishSettingFor(custom, 'snap').mode, 'queued');
assert.equal(m.bulkPublishSettingFor(custom, 'facebook'), null);

// A missing table must never break publishing: reads fall back to defaults.
const broken = async () => { throw new Error('relation does not exist'); };
broken.json = v => v;
assert.deepEqual(await m.getBulkPublishSettings(broken), d);

// Wiring.
const wf = fs.readFileSync('server/marketing/workflow.ts', 'utf8');
assert.match(wf, /defaultPublishTimeFor\(await getBulkPublishSettings\(sql\)/);
assert.match(wf, /publish_platform\.code not in \$\{sql\(heldCodes\)\}/);
assert.match(wf, /mode === 'at_time'/);
const idx = fs.readFileSync('server/marketing/index.ts', 'utf8');
assert.match(idx, /holdUntilTime/);
const api = fs.readFileSync('server/marketing/platform-connections.ts', 'utf8');
assert.match(api, /save_bulkpublish_settings/);
assert.match(fs.readFileSync('src/marketing/pages/PlatformConnectionsPage.tsx', 'utf8'), /BulkPublishSettingsPanel/);
console.log('PASS: BulkPublish scheduling settings (mode, default hours, fallback, wiring)');

// Re-publish after deleting a wrongly published BulkPublish post; Google Business never offers publishing for video.
{
  const wf = fs.readFileSync('server/marketing/workflow.ts', 'utf8');
  const fn = wf.slice(wf.indexOf('async function resetPublishedBulkForRepost'), wf.indexOf('/** Read provider status only when'));
  assert.match(fn, /confirmedDeletedFromPlatform !== true/);
  assert.match(fn, /target\.status !== 'published'/);
  assert.match(fn, /-'autoPublish'-'activatedBy'-'activatedAt'-'publishNow'/, 'activation flags are cleared so nothing republishes by itself');
  assert.match(wf, /work_reset_published_repost/);
  const ui = fs.readFileSync('src/marketing/workflow/PublishPage.tsx', 'utf8');
  assert.match(ui, /reset_published_repost/);
  assert.match(ui, /manualReason/);
  assert.match(ui, /manual-publish-files/);
  assert.match(fs.readFileSync('shared/marketing-workflow.ts', 'utf8'), /export function workManualOnlyPublish/);
  assert.ok(ui.slice(ui.indexOf('async function publishNow'), ui.indexOf('async function savePrepAndPublishNow')).includes("'save_prep'"), 'publish now re-saves the prep first');
  console.log('PASS: re-publish after delete and Google video guard');
}
