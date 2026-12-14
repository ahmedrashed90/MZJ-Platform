// Regression: executor inquiry. Asking moves the item to «inquiry» and remembers the
// previous state; answering restores exactly that state. Also undated Naji drive_link rows.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createLoader } = require('./marketing-workflow-test-support.cjs');
const root = process.cwd();
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const reviewer = { id: uid(1), fullName: 'Reviewer', permissions: ['marketing.task.review'], systemAccess: { marketing: { enabled: true, dataScope: 'all' } } };
const executor = { id: uid(2), fullName: 'Executor', permissions: ['marketing.task.view_assigned'], systemAccess: { marketing: { enabled: true, dataScope: 'assigned' } } };
const other = { ...executor, id: uid(3), fullName: 'Other' };
const notifications = [];
const load = createLoader(root, {
 '../_db.js': { getSql: () => { throw Error('no production DB'); }, withDatabaseAdvisoryLock: async (_, fn) => fn() },
 '../_auth.js': { loadUserProfile: async () => null },
 '../_access-control.js': { getSystemAccess: user => user.systemAccess.marketing },
 '../_marketing-workflow-schema.js': { marketingStrategyDraftsReady: async () => false, assertMarketingWorkflowReady: async () => {}, ensureMarketingWorkflowSchema: async () => {}, marketingPlanScheduleSchemaStatus: async () => ({ ready: true }) },
 '../_notifications.js': { createNotification: async (msg) => { notifications.push(msg); } },
 '../_media-storage.js': { mediaStorageConfigured: () => false, buildMarketingStorageKey: () => '', headMediaObject: async () => ({ exists: true, size: 1 }) },
 '../_google-drive-storage.js': { createGoogleDriveResumableUpload: async () => ({ uploadUrl: 'https://unused.invalid' }) },
 './evaluations.js': { canGradeWorkItem: async () => false },
}, { 'server/marketing/workflow.ts': '\nexport { askItemInquiry, answerItemInquiry, reviewItem };' });
const { askItemInquiry, answerItemInquiry, reviewItem } = load('server/marketing/workflow.ts');

function fixture(status) {
 const item = { id: uid(60), task_id: uid(61), task_name: 'Test', created_by: reviewer.id, assigned_to: executor.id,
   department_id: uid(62), status, version: 4, delivery_mode: 'files' };
 const inquiries = [], history = [];
 const db = async (parts, ...vals) => {
  const q = parts.join('?').replace(/\s+/g, ' ').trim();
  if (q.startsWith('set local')) return [];
  if (q.includes('coalesce(d.name') && q.includes('from marketing.work_items')) return [{ ...item, files: [], formats: [], format_reviews: [], review_notes: [], inquiries: [], formatReviews: [], notes: [], media_kind: 'image' }];
  if (q.includes('select i.*,t.name as task_name')) return [{ ...item }];
  if (q.startsWith('select id from marketing.work_tasks')) return [{ id: item.task_id }];
  if (q.startsWith('select * from marketing.work_items where id=')) return [{ ...item }];
  if (q.startsWith('insert into marketing.work_item_inquiries')) {
   inquiries.push({ id: uid(90 + inquiries.length), question: vals[1], status_before: vals[3], answered_at: null }); return [{ id: inquiries.at(-1).id }];
  }
  if (q.includes('from marketing.work_item_inquiries') && q.startsWith('select')) {
   const open = inquiries.find(x => !x.answered_at); return open ? [open] : [];
  }
  if (q.startsWith('update marketing.work_item_inquiries')) {
   const open = inquiries.find(x => !x.answered_at); open.answer = vals[0]; open.answered_at = 'now'; return [];
  }
  if (q.startsWith('update marketing.work_items set status=')) {
   if (q.includes("status='inquiry'")) item.status = 'inquiry'; else item.status = vals[0];
   item.version++; return [];
  }
  if (q.startsWith('insert into marketing.work_history')) { history.push(q + JSON.stringify(vals)); return []; }
  if (q.startsWith('select u.id::text from core.users')) return [];
  return [];
 };
 db.begin = async fn => fn(db); db.json = x => x;
 return { db, item, inquiries, history };
}
(async () => {
 let total = 0;
 const check = (ok, d) => { assert.ok(ok, d); console.log('PASS:', d); total++; };
 for (const before of ['in_progress', 'editing', 'revision', 'submitted']) {
  const f = fixture(before);
  const asked = await askItemInquiry(f.db, { itemId: f.item.id, version: 4, question: 'هل المقاس 1080؟' }, executor);
  check(f.item.status === 'inquiry' && f.inquiries[0].status_before === before && asked.ok, `ask from ${before} => inquiry, remembers state`);
  await assert.rejects(askItemInquiry(f.db, { itemId: f.item.id, version: f.item.version, question: 'تاني' }, executor));
  check(true, `second open inquiry on ${before} rejected`);
  await assert.rejects(answerItemInquiry(f.db, { itemId: f.item.id, version: f.item.version, answer: 'x' }, executor));
  check(true, 'executor without review permission cannot answer');
  const ans = await answerItemInquiry(f.db, { itemId: f.item.id, version: f.item.version, answer: 'نعم' }, reviewer);
  check(f.item.status === before && ans.statusAfter === before && f.inquiries[0].answer === 'نعم', `answer restores ${before}`);
  await assert.rejects(answerItemInquiry(f.db, { itemId: f.item.id, version: f.item.version, answer: 'x' }, reviewer));
  check(true, 'answering with no open inquiry rejected');
 }
 for (const st of ['approved', 'rejected']) {
  const f = fixture(st);
  await assert.rejects(askItemInquiry(f.db, { itemId: f.item.id, version: 4, question: 'q' }, executor));
  check(true, `ask on ${st} rejected`);
 }
 { const f = fixture('in_progress');
  await assert.rejects(askItemInquiry(f.db, { itemId: f.item.id, version: 4, question: 'q' }, other)); check(true, 'non-assignee cannot ask');
  await assert.rejects(askItemInquiry(f.db, { itemId: f.item.id, version: 4, question: '  ' }, executor)); check(true, 'empty question rejected');
  await assert.rejects(askItemInquiry(f.db, { itemId: f.item.id, version: 1, question: 'q' }, executor)); check(true, 'stale version rejected'); }
 { const f = fixture('inquiry');
  await assert.rejects(reviewItem(f.db, { itemId: f.item.id, version: 4, decision: 'approve' }, reviewer));
  check(true, 'review blocked while inquiry open'); }
 check(notifications.some(n => n.action === 'inquiry_asked' || /inquiry/.test(JSON.stringify(n))), 'notifications emitted');

 const wf = fs.readFileSync('server/marketing/workflow.ts', 'utf8');
 const sch = fs.readFileSync('server/_marketing-workflow-schema.ts', 'utf8');
 const ui = fs.readFileSync('src/marketing/workflow/TaskDetail.tsx', 'utf8');
 const cmp = fs.readFileSync('src/marketing/workflow/ItemInquiry.tsx', 'utf8');
 check(wf.includes("action === 'work_ask_inquiry'") && wf.includes("action === 'work_answer_inquiry'"), 'routes registered');
 check(wf.includes("const undated = deliveryMode === 'drive_link' && dueOn === ''") && wf.includes('${undated ? null : dueOn}::date'), 'undated drive_link stored as null date');
 check(sch.includes("'schema-24'") && sch.includes('work_item_inquiries_one_open') && sch.includes("'inquiry'"), 'schema-24 defines inquiry status and one-open index');
 check(fs.existsSync('database/migrations/20261201_marketing_item_inquiries.sql'), 'SQL migration file exists');
 check(ui.includes('ItemInquiry') && cmp.includes("send('ask_inquiry')") && cmp.includes("send('answer_inquiry')") && cmp.includes('workPost(action') && cmp.includes('استفسار'), 'UI wired to inquiry actions');
 console.log(`\n${total} checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
