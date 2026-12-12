// Publishing uses the final files that exist (any size, no approved/complete gate); auto activation also covers late and manual-flagged posts.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const w = readFileSync(new URL("../server/marketing/workflow.ts", import.meta.url), "utf8");
const a = w.indexOf("export async function workflowScheduleFiles"), b = w.indexOf("async function publishTarget(");
const fn = w.slice(a, b);
assert.ok(!/i\.status='approved'/.test(fn), "file lookup must not require an approved product");
assert.ok(!/format_id=target\.post_type_id/.test(fn), "file lookup must not require an exact size");
assert.ok(/work_item_files/.test(fn), "falls back to the product's own final files");
assert.ok(/productVisible\(sql, user, visible\.product_id, false, true\)/.test(w), "preparation accepts any product status");
const auto = w.slice(w.indexOf("export async function runAutoActivation"), w.indexOf("export const STUCK_PROCESSING_MINUTES"));
assert.ok(!/and i\.status='approved'/.test(auto), "auto activation must not require an approved product");
assert.ok(/was_manual/.test(auto) && /21 \* 60/.test(auto), "manual-flagged posts re-prepared; late posts publish until 21:00");
assert.ok(!/hour \* 60 \+ minute \+ 60/.test(auto), "no one-hour lateness skip");
console.log("publish any size: passed");
