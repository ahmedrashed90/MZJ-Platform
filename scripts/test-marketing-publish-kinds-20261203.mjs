/** Offline checks: every publish type is shown as «فيديو» or «صورة», and each platform offers ONE type per kind. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mzj-kinds-'));
for (const name of ['marketing-publishing', 'marketing-publish-kinds']) {
  const out = ts.transpileModule(fs.readFileSync(`shared/${name}.ts`, 'utf8'), { fileName: `${name}.ts`, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText.replaceAll('.js"', '.mjs"');
  fs.writeFileSync(path.join(dir, `${name}.mjs`), out);
}
const k = await import(path.join(dir, 'marketing-publish-kinds.mjs'));
const wf = fs.readFileSync('shared/marketing-workflow.ts', 'utf8');
const supports = (kind, name) => {
  const t = name.toLowerCase();
  const v = /video|فيديو|reel|ريل|short|spotlight/.test(t), i = /photo|image|صور/.test(t);
  if (v && !i) return kind === 'video';
  if (i && !v) return kind === 'image';
  return true; // generic story / post serve either medium
};

// Labels: only two names exist.
for (const [name, label] of [['ريل', 'فيديو'], ['Reel', 'فيديو'], ['Shorts', 'فيديو'], ['Spotlight', 'فيديو'], ['فيديو', 'فيديو'], ['ستوري', 'صورة'], ['Story', 'صورة'], ['بوست صور', 'صورة'], ['منشور', 'صورة'], ['Carousel', 'صورة']])
  assert.equal(k.publishTypeLabel(name), label, name);
assert.equal(k.publishTypeLabel('ستوري', 'video'), 'فيديو', 'the work item media kind wins');
assert.equal(k.publishTargetLabel('تيك توك', 'ستوري'), 'تيك توك · صورة');

// One publish type per kind on every platform (Ahmed's mapping).
const pick = (code, kind, names) => {
  const id = k.canonicalPostTypeId(code, kind, names.map(n => ({ id: n, name: n })), supports);
  return id;
};
assert.equal(pick('instagram', 'video', ['ريل', 'ستوري', 'بوست صور']), 'ريل');
assert.equal(pick('instagram', 'image', ['ريل', 'ستوري', 'بوست صور']), 'بوست صور');
assert.equal(pick('facebook', 'video', ['ريل', 'ستوري', 'بوست صور']), 'ريل');
assert.equal(pick('facebook', 'image', ['ريل', 'ستوري', 'بوست صور']), 'بوست صور');
assert.equal(pick('tiktok', 'video', ['فيديو', 'ستوري']), 'فيديو');
assert.equal(pick('tiktok', 'image', ['فيديو', 'ستوري']), 'ستوري');
assert.equal(pick('snap', 'video', ['Story', 'Spotlight']), 'Spotlight');
assert.equal(pick('snapchat', 'image', ['Story', 'Spotlight']), 'Story');
assert.equal(pick('linkedin', 'video', ['فيديو', 'بوست']), 'فيديو');
assert.equal(pick('linkedin', 'image', ['فيديو', 'بوست']), 'بوست');
assert.equal(pick('youtube', 'video', ['Shorts', 'فيديو']), 'Shorts');
assert.equal(pick('youtube', 'image', ['Shorts', 'فيديو']), null, 'YouTube has no images');
assert.equal(pick('google-ads', 'video', ['فيديو', 'بوست صور']), 'فيديو');
assert.equal(pick('google-ads', 'image', ['فيديو', 'بوست صور']), 'بوست صور');

// Wiring: catalog filter, labels, no approval popup, settings panel names.
const drafts = fs.readFileSync('server/marketing/strategy-drafts.ts', 'utf8');
assert.match(drafts, /canonicalPostTypeId\(/);
const panel = fs.readFileSync('src/marketing/components/BulkPublishSettingsPanel.tsx', 'utf8');
assert.match(panel, /label: "فيديو"/); assert.match(panel, /label: "صورة"/);
assert.doesNotMatch(panel, /ستوري|ريل|بوست/);
const prep = fs.readFileSync('src/marketing/workflow/PublishPage.tsx', 'utf8');
assert.doesNotMatch(prep, /window\.confirm\('(حفظ تجهيز النشر ثم )?نشر هذا المنشور الآن/);
assert.match(prep, /data\.bulkSchedule/);
assert.match(fs.readFileSync('server/marketing/workflow.ts', 'utf8'), /bulkSchedule:/);
for (const f of ['PlanReport', 'PlanDetail', 'StrategyDrafts', 'publishingDaySummary']) assert.match(fs.readFileSync(`src/marketing/workflow/${f}.ts${f === 'publishingDaySummary' ? '' : 'x'}`, 'utf8'), /publishTypeFullLabel/, f);
const st = fs.readFileSync('server/_marketing-bulkpublish-settings.ts', 'utf8');
assert.match(st, /syncWaitingPublishTimes\(sql, settings\)/, 'saving settings moves waiting posts to the new hour');
assert.match(fs.readFileSync('server/marketing/workflow.ts', 'utf8'), /const settingsNow = await getBulkPublishSettings\(sql\)/, 'the prep page re-reads the hour from settings');
void wf;
console.log('PASS: unified publish type names (فيديو / صورة), one type per kind per platform, no popup, settings-driven schedule');

// Read-only places show the kind AND the specific type, so a photo post and a Story of the same platform never read alike.
assert.equal(k.publishTypeFullLabel('ستوري', 'image'), 'صورة · ستوري');
assert.equal(k.publishTypeFullLabel('بوست صور', 'image'), 'صورة · بوست صور');
assert.equal(k.publishTypeFullLabel('ريل', 'video'), 'فيديو · ريل');
assert.equal(k.publishTypeFullLabel('ريل / فيديو', 'video'), 'فيديو · ريل');
assert.equal(k.publishTypeFullLabel('Spotlight', 'video'), 'فيديو · Spotlight');
assert.equal(k.publishTypeFullLabel('Story', 'image'), 'صورة · ستوري');
assert.equal(k.publishTypeFullLabel('Shorts', 'video'), 'فيديو · Shorts');
assert.equal(k.publishTypeFullLabel('فيديو', 'video'), 'فيديو', 'no «فيديو · فيديو»');
assert.equal(k.publishTargetFullLabel('انستجرام', 'ستوري', 'image'), 'انستجرام · صورة · ستوري');
assert.notEqual(k.publishTypeFullLabel('ستوري', 'image'), k.publishTypeFullLabel('بوست صور', 'image'));
const prepFull = fs.readFileSync('src/marketing/workflow/PublishPage.tsx', 'utf8');
assert.match(prepFull, /const typeLabel = publishTypeFullLabel\(data\.line\.post_type_name, data\.product\.media_kind\)/, 'prep header shows kind and type');
assert.doesNotMatch(prepFull, /publishTargetLabel\(|publishTypeLabel\(/, 'no kind-only label left in the prep page');
console.log('publish type full label checks passed');
