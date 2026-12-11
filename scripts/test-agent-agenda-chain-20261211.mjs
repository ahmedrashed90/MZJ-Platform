import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";

const src = fs.readFileSync("server/agent/_agent-agenda-chain.ts", "utf8");
// Pure part: dates drift check.
const fn = src.match(/export function datesDrift[\s\S]*?\n}\n/)[0];
const js = ts.transpileModule(fn, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/^export /gm, "");
const { datesDrift } = new Function(`${js}; return { datesDrift };`)();
const snapshot = { year: 2027, month: 3, done: [], tasks: [{ input: { rows: [{ code: "A", publishOn: "2027-03-04" }, { code: "B", publishOn: "2027-03-05" }] } }, { input: { rows: [{ code: "C", publishOn: "2027-03-06" }] } }] };
assert.deepEqual(datesDrift(snapshot, [{ idea_code: "A", day: "2027-03-04" }, { idea_code: "B", day: "2027-03-05" }, { idea_code: "C", day: "2027-03-06" }]), { drift: [], missing: [] });
const bad = datesDrift(snapshot, [{ idea_code: "A", day: "2027-03-04" }, { idea_code: "B", day: "2027-03-07" }]);
assert.equal(bad.drift.length, 1);
assert.deepEqual(bad.missing, ["C"]);

// Static guards: the chain applies platforms, checks dates, then sends for review; it never edits dates, approves or schedules.
assert.ok(src.indexOf("applyPlatformFit(") < src.indexOf("datesDrift(snapshot, entries)") && src.indexOf("datesDrift(snapshot, entries)") < src.indexOf("submitAgentAgendaDraft(sql"), "order: platforms, date check, submit");
const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
assert.doesNotMatch(code, /scheduled_on\s*=|update marketing\.strategy_plan_draft_entries|changePlanReview|decision:\s*["'](approve|submitted)|work_save_prep|auto_publish|saveStrategyDraftEntry/i, "no date edits, approval or scheduling in the chain");
assert.match(src, /proposal\.status !== "done"/, "only after the tasks were created");
assert.match(src, /submitted/, "idempotent when already sent");
const idx = fs.readFileSync("server/agent/index.ts", "utf8");
assert.match(idx, /a === "agenda_chain"\) return "marketing\.agent\.decide"/);
const page = fs.readFileSync("src/marketing/agent/AgentPage.tsx", "utf8");
assert.ok(page.indexOf('action: "taskdraft_step"') < page.indexOf('action: "agenda_chain"'));
assert.match(fs.readFileSync("server/marketing/workflow.ts", "utf8"), /export async function submitAgentAgendaDraft/);
console.log("agent agenda chain test passed");
