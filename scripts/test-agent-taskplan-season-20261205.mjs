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
const mothers = mk("MZJ-2003", "هدية عيد الأم: سيارة لأمك بقسط واضح");
const mothersBrand = mk("MZJ-2005", "كلمة عيد الأم من فريق MZJ", "تعريفي - بالبراند");
const ideas = [founding, general, eid, mothers, mothersBrand];

// Windows: Founding Day belongs to February, Eid al-Fitr 2027 starts 9 March (Umm al-Qura)
assert.deepEqual(occasionWindows("founding", 2027), [{ start: "2027-02-15", end: "2027-02-22" }]);
assert.equal(occasionWindows("eid_fitr", 2027)[0].start, "2027-03-02");
assert.equal(occasionWindows("eid_fitr", 2027)[0].end, "2027-03-08", "Eid window ends the day before Eid");
assert.equal(occasionWindows("eid_adha", 2027)[0].end, "2027-05-15", "Adha window ends the day before Eid (16 May)");
assert.deepEqual(occasionWindows("mothers", 2027), [{ start: "2027-03-14", end: "2027-03-21" }]);

const feb = { start: "2027-02-04", end: "2027-03-08" }, mar = { start: "2027-03-04", end: "2027-04-05" };
assert.equal(seasonVerdict(founding, feb).verdict, "covered", "Founding Day agenda already exists");
assert.equal(seasonVerdict(founding, mar).verdict, "outside", "Founding Day idea must not be used in month 3");
assert.equal(seasonVerdict(general, mar).verdict, "neutral");
assert.equal(seasonVerdict(eid, mar).verdict, "covered", "Eid al-Fitr agenda already exists");
assert.equal(seasonVerdict(eid, { start: "2027-04-06", end: "2027-05-08" }).verdict, "outside");
assert.equal(seasonVerdict(mothers, mar).verdict, "fits");
assert.equal(seasonVerdict(mothers, { start: "2027-04-04", end: "2027-05-06" }).verdict, "outside");
const adha = mk("MZJ-2004", "تجهيز سيارتك قبل عيد الأضحى");
assert.equal(seasonVerdict(adha, { start: "2027-05-04", end: "2027-06-05" }).verdict, "fits");
assert.equal(seasonVerdict(adha, mar).verdict, "outside");

const sales = (plan) => plan.tasks.find((t) => t.block === "sales");
const m3 = sales(buildTaskPlan(ideas, 2027, 3));
assert.ok(!m3.rows.some((r) => r.code === "FOUND-007"), "month 3 plan must not contain the Founding Day idea");
assert.ok(m3.excluded.some((x) => x.code === "FOUND-007"), "the excluded idea is reported with a reason");
assert.ok(m3.excluded.some((x) => x.code === "MZJ-2002"), "Eid al-Fitr idea is covered, not used in month 3");
assert.ok(!m3.rows.some((r) => r.code === "MZJ-2002"));
const first = m3.rows.find((r) => r.code);
assert.equal(first.code, "MZJ-2003", "Mother's Day idea comes first in sales");
assert.equal(first.season, "عيد الأم");
const plan3 = buildTaskPlan(ideas, 2027, 3);
const brand3 = plan3.tasks.find((t) => t.block === "brand");
assert.ok(brand3.rows.some((r) => r.code === "MZJ-2005"), "Mother's Day idea is accepted in any category");
assert.equal(brand3.rows.find((r) => r.code === "MZJ-2005").season, "عيد الأم");
assert.ok(plan3.needs.occasions.some((o) => o.label === "عيد الأم" && o.end === "2027-03-21"));
assert.ok(!plan3.needs.occasions.some((o) => o.label === "عيد الفطر"), "covered occasions are not requested");
assert.equal(plan3.needs.perBlock.length, 4);
const m2 = sales(buildTaskPlan(ideas, 2027, 2));
assert.ok(m2.excluded.some((x) => x.code === "FOUND-007"), "month 2 is already built: Founding Day idea is covered");
// occasion from the idea CODE prefix (MOM- = Mother's Day, EID- = Eid, FOUND- = Founding Day)
const momCode = mk("MOM-104", "إخوان + قسط واحد = هدية أمكم السنة");
assert.equal(seasonVerdict(momCode, mar).verdict, "fits");
assert.equal(seasonVerdict(momCode, { start: "2027-05-04", end: "2027-06-05" }).verdict, "outside", "MOM ideas never used after Mother's Day");
const eidCode = mk("EID-003", "مسابقة محمد ذعار العجمي");
assert.equal(seasonVerdict(eidCode, mar).verdict, "covered", "EID- ideas follow Eid al-Fitr (already built)");
assert.equal(seasonVerdict(mk("NINSMWEID-001", "فكرة عامة"), mar).verdict, "neutral", "a prefix inside another code is not a match");
console.log("agent task plan season fit OK");
