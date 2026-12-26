import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';

const realRequire = createRequire(import.meta.url);
const code = ts.transpileModule(readFileSync('server/_db.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;

// Fake postgres client with a real connection limit: reserve() queues once `max` connections are in use.
let inUse = 0; let peak = 0; let reserves = 0;
const lockStates = new Map();
function fakePostgres(_url, options) {
  const max = options.max;
  const waiting = [];
  const free = () => { inUse -= 1; const next = waiting.shift(); if (next) { inUse += 1; peak = Math.max(peak, inUse); next(); } };
  const sql = (strings, ...values) => Promise.resolve([{ acquired: true }]);
  sql.unsafe = () => Promise.resolve([]);
  sql.reserve = () => new Promise((resolve) => {
    const grant = () => {
      reserves += 1;
      const reserved = (strings, ...values) => {
        const text = strings.join('?');
        if (text.includes('pg_advisory_lock') || text.includes('pg_try_advisory_lock')) {
          const key = values.join(':'); lockStates.set(key, (lockStates.get(key) || 0) + 1);
        } else if (text.includes('pg_advisory_unlock')) {
          const key = values.join(':'); lockStates.set(key, (lockStates.get(key) || 0) - 1);
        }
        return new Promise((r) => setTimeout(() => r([{ acquired: true }]), 1));
      };
      reserved.release = () => { free(); return Promise.resolve(); };
      resolve(reserved);
    };
    if (inUse < max) { inUse += 1; peak = Math.max(peak, inUse); grant(); } else waiting.push(grant);
  });
  return sql;
}
const postgresModule = { __esModule: true, default: fakePostgres };
const module = { exports: {} };
const sandboxRequire = (name) => (name === 'postgres' ? postgresModule : realRequire(name));
vm.runInNewContext(`(function(exports,module,require,process){${code}\n})`, { setTimeout, Promise, Buffer, URL, Error }, {})(module.exports, module, sandboxRequire, { env: { DATABASE_URL: 'postgres://fake' } });
const { withDatabaseAdvisoryLock, tryWithDatabaseAdvisoryLock } = module.exports;

// 12 concurrent requests, each nesting three different locks plus a re-entered one (the lead import → service classification shape).
const request = (i) => withDatabaseAdvisoryLock(`conversation:${i}`, () =>
  withDatabaseAdvisoryLock(`lead-import:${i}`, () =>
    withDatabaseAdvisoryLock(`service-classification:${i}`, async () => {
      await withDatabaseAdvisoryLock(`conversation:${i}`, async () => undefined);
      const nestedTry = await tryWithDatabaseAdvisoryLock(`try:${i}`, async () => i);
      assert.equal(nestedTry.acquired, true);
      return i;
    })));
const finished = await Promise.race([
  Promise.all(Array.from({ length: 12 }, (_, i) => request(i))),
  new Promise((_, reject) => setTimeout(() => reject(new Error('DEADLOCK: nested advisory locks starved the lock pool')), 4000)),
]);
assert.deepEqual(finished, Array.from({ length: 12 }, (_, i) => i));
assert.equal(reserves, 12, 'each request must reserve exactly one lock connection, however deep the nesting');
assert.ok(peak <= 4, 'lock pool limit respected');
assert.equal(inUse, 0, 'every lock connection released');
for (const [key, count] of lockStates) assert.equal(count, 0, `lock ${key} fully released`);

// A lock taken after the outer lock finished (detached work) must get its own connection, not the released one.
let detached;
await withDatabaseAdvisoryLock('outer', async () => { detached = () => withDatabaseAdvisoryLock('late', async () => 'ok'); });
assert.equal(await detached(), 'ok');
assert.equal(inUse, 0);
console.log('ok db advisory lock nesting: 12 concurrent nested requests, one connection each');
