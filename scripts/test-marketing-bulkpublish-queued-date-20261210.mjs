/** Offline: «إرسال مسبق» (queued) reads the schedule date from the DATE column, which the database driver returns as a Date object. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const bulk = ts.transpileModule(fs.readFileSync(path.resolve('server/_marketing-bulkpublish.ts'), 'utf8'), { fileName: 'y.ts', compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
// shared/marketing-workflow.ts imports sibling modules, so take just the workDate function from its source.
const sharedSource = fs.readFileSync(path.resolve('shared/marketing-workflow.ts'), 'utf8');
const workDate = new Function(`${ts.transpileModule(sharedSource.slice(sharedSource.indexOf('export function workDate'), sharedSource.indexOf('export function workRatingLevel')).replace('export ', ''), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}; return workDate;`)();
const { riyadhPublishIso } = await import(`data:text/javascript;base64,${Buffer.from(bulk).toString('base64')}`);

const src = fs.readFileSync(path.resolve('server/marketing/index.ts'), 'utf8');
assert.match(src, /let publishDay=workDate\(schedule\.publish_date\)/, 'the schedule date goes through workDate');
assert.doesNotMatch(src, /isoDate\(schedule\.publish_date\)/, 'isoDate returns null for a Date object and made every queued post fail');

if (workDate) {
  const future = new Date(Date.now() + 3 * 86400_000); future.setUTCHours(0, 0, 0, 0);
  const day = workDate(future);
  assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(riyadhPublishIso(day, '17:45'), 'a Date value from the database becomes a valid Saudi publish instant');
}
assert.ok(workDate, 'workDate module loaded');
console.log('queued bulkpublish date OK');
