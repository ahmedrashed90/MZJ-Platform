const assert = require('node:assert/strict');
const path = require('node:path');
const { createLoader, scriptedSql } = require('./marketing-workflow-test-support.cjs');
const root = path.resolve(__dirname, '..');
const uid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const load = createLoader(root, {
  '../_db.js': { getSql() { throw Error('Test must not reach a database'); }, withDatabaseAdvisoryLock: async (_, fn) => fn() },
  '../_auth.js': { loadUserProfile: async () => null },
  '../_access-control.js': { getSystemAccess: user => user.systemAccess.marketing },
  '../_marketing-workflow-schema.js': { ensureMarketingWorkflowSchema: async () => {}, marketingStrategyDraftsReady: async () => false },
  '../_notifications.js': { createNotification: async () => {} },
  '../_media-storage.js': { mediaStorageConfigured: () => false },
  '../_google-drive-storage.js': { createGoogleDriveResumableUpload: async () => ({}) },
  './evaluations.js': { canGradeWorkItem: async () => false },
});
const { sizeMixSlot, sizeMixProblems } = load('shared/marketing-size-mix.ts');
const workflow = load('server/marketing/workflow.ts');
const F = [
  { id: uid(1), media_type: 'video', aspect_ratio: '9:16' },
  { id: uid(2), media_type: 'video', aspect_ratio: '16:9' },
  { id: uid(3), media_type: 'image', aspect_ratio: '4:5' },
  { id: uid(4), media_type: 'image', aspect_ratio: '9:16' },
  { id: uid(5), media_type: 'image', aspect_ratio: '1:1' },
  { id: uid(6), media_type: null, aspect_ratio: null },
];
const [V916, V169, I45, I916, I11, LEGACY] = F.map(f => f.id);
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
test('slots follow type, ratio and the one-size-per-video rule', () => {
  assert.equal(sizeMixSlot('video', [V916], F), 'videoVertical');
  assert.equal(sizeMixSlot('video', [V169], F), 'videoHorizontal');
  assert.equal(sizeMixSlot('video', [V916, V169], F), null);
  assert.equal(sizeMixSlot('image', [I45, I916], F), 'imageVertical');
  assert.equal(sizeMixSlot('image', [I11], F), 'imageSquare');
  assert.equal(sizeMixSlot('image', [I11, I45], F), null);
  assert.equal(sizeMixSlot('image', [V916], F), null);
  assert.equal(sizeMixSlot('image', [LEGACY], F), null);
  assert.equal(sizeMixSlot('image', [], F), null);
});
const nine = ['videoVertical', 'videoVertical', 'videoVertical', 'videoHorizontal', 'imageVertical', 'imageVertical', 'imageVertical', 'imageVertical', 'imageSquare'];
test('exact nine-idea mix is allowed and any deviation is reported', () => {
  assert.deepEqual(sizeMixProblems(nine), []);
  assert.ok(sizeMixProblems([...nine.slice(0, 8), 'imageVertical']).length);
  assert.ok(sizeMixProblems([...nine.slice(0, 3), 'videoVertical', ...nine.slice(4)]).length);
  assert.ok(sizeMixProblems([...nine.slice(0, 8), null]).length);
  assert.ok(sizeMixProblems([...nine, 'imageVertical']).length);
});
test('a partial assignment only has to stay inside the quotas', () => {
  assert.deepEqual(sizeMixProblems(['videoVertical', 'imageSquare']), []);
  assert.ok(sizeMixProblems(['imageSquare', 'imageSquare']).length);
});
const item = (code, kind, formatIds, n) => ({ clientKey: uid(100 + n), ideaCode: code, departmentId: uid(200), assigneeId: uid(300 + n), deliveryMode: 'files', mediaKind: kind, ideaName: code, idea: 'x', explanation: '', creativeTreatment: '', dueOn: '2027-03-01', formatIds });
const request = items => ({ requestKey: uid(900), typeId: uid(901), name: 'تاسك', source: { planId: 'p', ideaCodes: items.map(i => i.ideaCode) }, items });
test('server rejects a task whose size mix is wrong before reserving anything', async () => {
  const items = nine.map((slot, n) => item('MZJ-' + (2001 + n), slot.startsWith('video') ? 'video' : 'image', [{ videoVertical: V916, videoHorizontal: V169, imageVertical: I45, imageSquare: I11 }[slot]], n));
  items[8] = item('MZJ-2009', 'image', [I45], 8); // no square image
  const sql = scriptedSql([{ match: 'from marketing.production_dimensions', rows: F.filter(f => f.media_type) }]);
  await assert.rejects(() => workflow.createStrategyWorkflowTask(sql, request(items), { id: uid(1) }), /Invalid size mix/);
  sql.assertDone();
  assert.equal(sql.calls.length, 1);
});
test('server lets a correct mix pass the size check (the next step is the normal reservation)', async () => {
  const items = nine.map((slot, n) => item('MZJ-' + (2001 + n), slot.startsWith('video') ? 'video' : 'image', [{ videoVertical: V916, videoHorizontal: V169, imageVertical: n % 2 ? I45 : I916, imageSquare: I11 }[slot]], n));
  const sql = scriptedSql([{ match: 'from marketing.production_dimensions', rows: F.filter(f => f.media_type) }]);
  await assert.rejects(() => workflow.createStrategyWorkflowTask(sql, request(items), { id: uid(1) }), error => !/Invalid size mix/.test(error.message));
  assert.match(sql.calls[0].query, /production_dimensions/);
});
(async () => {
  for (const [name, fn] of tests) { await fn(); console.log('ok - ' + name); }
  console.log(tests.length + '/' + tests.length + ' size mix tests passed');
})().catch(error => { console.error(error); process.exit(1); });
