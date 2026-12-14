// Behavioral + wiring check for the assignment draft (publish/funding dates, rule violations), the PDF port and the watcher.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import ts from "typescript";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const dir = mkdtempSync(join(tmpdir(), "mzj-draft-"));
for (const name of ["_agent-calendar", "_agent-occasions", "_agent-taskplan", "_agent-taskdraft"]) {
  writeFileSync(join(dir, `${name}.js`), ts.transpileModule(read(`server/agent/${name}.ts`), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText);
}
writeFileSync(join(dir, "package.json"), '{"type":"module"}');
const { buildTaskPlan } = await import(pathToFileURL(join(dir, "_agent-taskplan.js")).href);
const { buildAssignmentDraft, PUBLISH_OFFSETS } = await import(pathToFileURL(join(dir, "_agent-taskdraft.js")).href);

// 36 approved general ideas
const cats = { sales: "بيعي - قسط", brand: "تعريفي - بالبراند", specs: "تعريفي - مواصفات السيارات", website: "تعريفي - بالويب سايت" };
const ideas = [];
let n = 1;
for (const [b, c] of Object.entries(cats)) for (let i = 0; i < 9; i++) ideas.push({ code: `MZJ-${3000 + n++}`, title: `فكرة ${b} ${i + 1}`, kind: i % 2 ? "video" : "image", marketingCategory: c, reviewStatus: "معتمد" });
const plan = buildTaskPlan(ideas, 2027, 2, "2027-01-10");
const draft = buildAssignmentDraft(plan.tasks, 2027, 2);

// publish dates reproduce the real month-2 agenda (AGD-000039)
const publishOf = (block) => draft.perTask.find((t) => t.block === block).rows.map((r) => r.publishOn);
assert.deepEqual(publishOf("sales"), ["2027-02-04", "2027-02-05", "2027-02-06", "2027-02-07", "2027-02-08", "2027-02-09", "2027-02-10", "2027-02-11", "2027-02-12"]);
assert.deepEqual(publishOf("brand").slice(5), ["2027-02-18", "2027-02-19", "2027-02-19", "2027-02-19"]);
assert.equal(publishOf("specs")[0], "2027-02-20");
assert.deepEqual(publishOf("website").slice(2, 5), ["2027-03-03", "2027-03-04", "2027-03-04"]);
assert.equal(publishOf("website")[8], "2027-03-08");
assert.equal(PUBLISH_OFFSETS.website.length, 9);

// funding: an idea published up to and including the funding day is funded; after it = agenda only
const fundedOf = (block) => draft.perTask.find((t) => t.block === block).funded;
assert.equal(fundedOf("sales"), 9);
assert.equal(fundedOf("brand"), 9);
assert.equal(fundedOf("specs"), 6, "published 20..25: the funding day itself counts");
assert.equal(fundedOf("website"), 6, "published 1..5 March: the funding day itself counts");
assert.ok(!draft.violations.some((v) => v.rule === "funded_min"), "every task has at least 6 funded in the real template");
assert.ok(!draft.violations.some((v) => v.rule === "naji_before_executor"), "Naji delivers before every other executor in the template");
assert.ok(!draft.violations.some((v) => v.rule === "delivery_before_publish"));

// every funded idea is published on or before its funding date
const funding = { sales: "2027-02-15", brand: "2027-02-20", specs: "2027-02-25", website: "2027-03-05" };
for (const t of draft.perTask) for (const r of t.rows) if (r.fundOn) assert.ok(r.publishOn <= r.fundOn && r.fundOn === funding[t.block]);

// size mix: 3 vertical video + 1 horizontal video + 4 vertical image + 1 square image in every task
for (const t of draft.perTask) assert.deepEqual(t.sizeMix, { videoVertical: 3, videoHorizontal: 1, imageVertical: 4, imageSquare: 1 });
assert.ok(!draft.violations.some((v) => v.rule === "size_mix"));
const salesRows = draft.perTask[0].rows;
assert.equal(salesRows.filter((r) => r.sizeSlot === "imageSquare").length, 1);
assert.equal(salesRows.filter((r) => r.sizeSlot === "videoHorizontal").length, 1);

// PDF report: same columns/data as the strategy export (Naji row = تصوير, production row carries publish + funding)
const sales = draft.report.groups[0];
assert.equal(sales.category, "بيعي - الموسم");
assert.deepEqual(sales.ideas[0].rows.map((r) => r.requirement), ["تصوير", "فيديو"]);
assert.equal(sales.ideas[0].rows[0].publishOn, "");
assert.equal(sales.ideas[0].rows[1].publishOn, "2027-02-04");
const brandIdea = draft.report.groups[1].ideas[0];
assert.equal(brandIdea.rows.length, 1, "brand idea without photography has one row");
assert.equal(draft.report.groups.length, 4);
assert.equal(draft.report.campaignEnd, "2027-03-20");

// the owner's rule is checked, never repaired: a Naji date on/after the executor delivery is reported and kept
const broken = JSON.parse(JSON.stringify(plan.tasks));
broken[0].rows[0].najiDate = broken[0].rows[0].executorDelivery;
const bad = buildAssignmentDraft(broken, 2027, 2);
assert.ok(bad.violations.some((v) => v.rule === "naji_before_executor"));
assert.equal(bad.report.groups[0].ideas[0].rows[0].dueOn, broken[0].rows[0].executorDelivery, "date kept as is");

// the day before the executor delivery is fine (no flag); the flag never moves a date
const dayBefore = (d) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() - 1); return t.toISOString().slice(0, 10); };
const ok1 = JSON.parse(JSON.stringify(plan.tasks));
ok1[0].rows[0].najiDate = dayBefore(ok1[0].rows[0].executorDelivery);
const fewDays = buildAssignmentDraft(ok1, 2027, 2);
assert.ok(fewDays.violations.some((v) => v.rule === "naji_before_executor" && v.code === ok1[0].rows[0].code), "Naji only a day before: flagged (too close)");
ok1[0].rows[0].najiDate = (() => { const t = new Date(ok1[0].rows[0].executorDelivery + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() - 16); return t.toISOString().slice(0, 10); })();
const okDraft = buildAssignmentDraft(ok1, 2027, 2);
assert.ok(!okDraft.violations.some((v) => v.rule === "naji_before_executor" && v.code === ok1[0].rows[0].code), "Naji 16 days before the executor: no flag");
assert.equal(okDraft.report.groups[0].ideas[0].rows[0].dueOn, ok1[0].rows[0].najiDate, "Naji date kept as is");

// PDF module is a verbatim port of the strategy file
const strategy = "/home/claude/strat10/Content-Strategy-main/site/assignment-pdf.js";
const port = read("src/marketing/agent/assignment-pdf.ts");
assert.match(port, /export async function downloadAssignmentPdf/);
assert.match(port, /const headings=\['المنفذ','المطلوب','الفكرة','تاريخ التسليم','تاريخ النشر','تاريخ التمويل'\]/);
try { const orig = readFileSync(strategy, "utf8"); assert.ok(port.endsWith(orig), "port must equal the strategy module"); } catch (e) { if (e.code !== "ENOENT") throw e; }

// watcher: inside the existing hourly tick, once per month, no Claude, no dates in the inbox entry
const watch = read("server/agent/_agent-taskdraft-watch.ts");
assert.match(read("server/agent/_agent-alerts.ts"), /watchTaskDraft\(now\)/);
assert.match(watch, /target_ref=\$\{ref\}/);
assert.match(watch, /createProposal\(/);
assert.doesNotMatch(watch, /_agent-claude|anthropic|insert\s+into|update\s+marketing/i);
// UI: PDF per task + for all, violations shown
const ui = read("src/marketing/agent/TaskPlanPreview.tsx");
assert.match(ui, /downloadAssignmentPdf/);
assert.match(ui, /data-testid="task-draft"/);
assert.equal((ui.match(/method:\s*"POST"/g) || []).length, 1); // only «أرسل المسودة لمراجعتي» (inbox + bell), never a task/agenda/campaign
assert.match(ui, /action: "submit_taskdraft"/);
console.log("agent task draft + pdf OK");
