import { readFileSync } from 'node:fs';
const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const fail = m => { console.error('FAIL', m); process.exit(1); };
const sql = read('database/migrations/20261215_plan_lifecycle_events.sql');
for (const e of ['draft_created','ideas_added','draft_reopened','draft_archived','plan_deleted'])
  if (!sql.includes(`'${e}'`)) fail(`migration lacks event ${e}`);
if (/references\s+marketing\./i.test(sql)) fail('log table must have no foreign keys (survives hard delete)');
if (!/create table if not exists marketing\.plan_lifecycle_events/.test(sql)) fail('table is not idempotent');
const life = read('server/marketing/plan-lifecycle.ts');
if (!/to_regclass\('marketing\.plan_lifecycle_events'\)/.test(life)) fail('logging must probe the table, never fail without it');
if (!/work_plan_reviews/.test(life) || !/plan_created/.test(life)) fail('timeline must merge reviews and legacy rows');
const drafts = read('server/marketing/strategy-drafts.ts');
for (const e of ['draft_created','ideas_added','draft_reopened','draft_archived'])
  if (!drafts.includes(`event: '${e}'`)) fail(`strategy-drafts does not log ${e}`);
if (!/timeline/.test(drafts)) fail('draft detail lacks timeline');
const wf = read('server/marketing/workflow.ts');
if (!wf.includes("event: 'plan_deleted'")) fail('plan deletion not logged');
if (!/timeline: await planLifecycleTimeline/.test(wf)) fail('plan details lack timeline');
// the plan_deleted log must be written BEFORE the hard delete statements
const del = wf.slice(wf.indexOf('async function deleteWorkflowPlan'));
if (del.indexOf("event: 'plan_deleted'") > del.indexOf('delete from marketing.work_plan_reviews')) fail('delete logged after the rows are gone');
if (!read('src/marketing/workflow/PlanDetail.tsx').includes('<LifecycleTimeline')) fail('plan UI missing');
if (!read('src/marketing/workflow/StrategyDrafts.tsx').includes('<LifecycleTimeline')) fail('draft UI missing');
console.log('plan lifecycle log checks passed');
