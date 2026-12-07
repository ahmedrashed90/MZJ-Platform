// Behavioral check: occasion ideas are used only when the occasion falls inside the agenda's publishing window.
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import ts from "typescript";

const dir = mkdtempSync(join(tmpdir(), "mzj-season-"));
for (const name of ["_agent-calendar", "_agent-occasions", "_agent-taskplan"]) {
  const src = readFileSync(new URL(`../server/agent/${name}.ts`, import.meta.url), "utf8");
  const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
  writeFileSync(join(dir, `${name}.js`), out);
}
writeFileSync(join(dir, "package.json"), '{"type":"module"}');
const { buildTaskPlan } = await import(pathToFileURL(join(dir, "_agent-taskplan.js")).href);
const { seasonVerdict, occasionWindows } = await import(pathToFileURL(join(dir, "_agent-occasions.js")).href);

const mk = (code, title, cat = "بيعي - قسط", kind = "video") => ({ code, title, kind, marketingCategory: cat, reviewStatus: "معتمد" });
const founding = mk("FOUND-007", "يوم بدينا… وأول سيارة لك تبدأ بقسط واضح");
const general = mk("MZJ-2001", "فك شفرة أسماء الفئات");
const eid = mk("MZJ-2002", "معايدة العيد من MZJ");
const ideas = [founding, general, eid];

// Windows: Founding Day belongs to February, Eid al-Fitr 2027 starts 9 March (Umm al-Qura)
assert.deepEqual(occasionWindows("founding", 2027), [{ start: "2027-02-15", end: "2027-02-22" }]);
assert.equal(occasionWindows("eid_fitr", 2027)[0].start, "2027-03-02");

const feb = { start: "2027-02-04", end: "2027-03-08" }, mar = { start: "2027-03-04", end: "2027-04-05" };
assert.equal(seasonVerdict(founding, feb).verdict, "fits");
assert.equal(seasonVerdict(founding, mar).verdict, "outside", "Founding Day idea must not be used in month 3");
assert.equal(seasonVerdict(general, mar).verdict, "neutral");
assert.equal(seasonVerdict(eid, mar).verdict, "fits");
assert.equal(seasonVerdict(eid, { start: "2027-04-06", end: "2027-05-08" }).verdict, "outside");

const sales = (plan) => plan.tasks.find((t) => t.block === "sales");
const m3 = sales(buildTaskPlan(ideas, 2027, 3));
assert.ok(!m3.rows.some((r) => r.code === "FOUND-007"), "month 3 plan must not contain the Founding Day idea");
assert.ok(m3.excluded.some((x) => x.code === "FOUND-007"), "the excluded idea is reported with a reason");
const m2 = sales(buildTaskPlan(ideas, 2027, 2));
assert.ok(m2.rows.some((r) => r.code === "FOUND-007"), "month 2 plan keeps the Founding Day idea");
assert.equal(m2.rows.find((r) => r.code)?.season !== undefined, true);
console.log("agent task plan season fit OK");
