// Phase 4: rule-based platform selection for an agenda draft (no Claude, no dates changed) + inbox/apply wiring.
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import ts from "typescript";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const dir = mkdtempSync(join(tmpdir(), "mzj-fit-"));
mkdirSync(join(dir, "shared"));
const tr = (src) => ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
for (const f of ["marketing-publish-kinds", "marketing-publishing"]) writeFileSync(join(dir, "shared", `${f}.js`), tr(read(`shared/${f}.ts`)).replace(/from "\.\/([\w-]+)\.js"/g, 'from "./$1.js"'));
writeFileSync(join(dir, "_agent-platformfit.js"), tr(read("server/agent/_agent-platformfit.ts")).replace('"../../shared/', '"./shared/'));
writeFileSync(join(dir, "package.json"), '{"type":"module"}');
const { planPlatforms, DAILY_GROUPS, EXTRA_GROUPS, extraTarget, summarizeFit } = await import(pathToFileURL(join(dir, "_agent-platformfit.js")).href);

// the real month-2 shape: 36 ideas, publish days from the draft offsets, size mix per task
const OFFS = { sales: [0,1,2,3,4,5,6,7,8], brand: [9,10,11,12,13,14,15,15,15], specs: [16,17,18,19,20,21,22,23,24], website: [25,26,27,28,28,29,30,31,32] };
const cats = { sales: "بيعي - قسط", brand: "تعريفي - بالبراند", specs: "تعريفي - مواصفات السيارات", website: "تعريفي - بالويب سايت" };
const kinds = ["video", "image", "video", "image", "video", "image", "image", "video", "image"];
const add = (n) => { const t = new Date("2027-02-04T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const ideas = [];
for (const b of Object.keys(OFFS)) OFFS[b].forEach((o, i) => ideas.push({ entryId: `e-${b}-${i}`, code: `MZJ-${b}-${i}`, title: `${b} ${i}`, kind: kinds[i], category: cats[b], day: add(o) }));
const catalog = Object.fromEntries([...DAILY_GROUPS, ...EXTRA_GROUPS].map((g) => [g, { video: true, image: !["youtube"].includes(g) }]));
const plan = planPlatforms(ideas, catalog);

assert.equal(plan.items.length, 36);
for (const it of plan.items) for (const g of DAILY_GROUPS) assert.ok(it.groups.includes(g), `${it.code} is on all four daily platforms`);
const byCode = new Map(ideas.map((i) => [i.code, i]));
for (const it of plan.items) {
  if (it.groups.includes("youtube")) assert.equal(byCode.get(it.code).kind, "video", "YouTube is video only, never images");
}
assert.ok(plan.items.some((it) => it.groups.includes("google") && byCode.get(it.code).kind === "image"), "Google also takes images");
assert.ok(plan.items.some((it) => it.groups.includes("linkedin") && byCode.get(it.code).kind === "image"), "LinkedIn also takes images");
assert.equal(plan.stats.perGroup.facebook, 36);
for (const g of EXTRA_GROUPS) {
  assert.ok(plan.stats.perGroup[g] >= 10 && plan.stats.perGroup[g] <= 12, `${g} gets 10-12 posts, got ${plan.stats.perGroup[g]}`);
  assert.ok(plan.stats.minPerWeek[g] >= 2, `${g} has at least 2 posts every week (min ${plan.stats.minPerWeek[g]})`);
}
assert.equal(extraTarget(36), 12);
assert.ok(plan.stats.maxGapDays.facebook <= 1, "daily platforms have no gap");
assert.ok(!plan.items.some((i) => /\d{4}-\d{2}-\d{2}/.test(i.reason)), "no date in the reasons");

// a platform that cannot take a kind is reported, never silently skipped
const noStory = planPlatforms(ideas.slice(0, 9), { ...catalog, tiktok: { video: true, image: false } });
assert.ok(noStory.issues.some((x) => x.includes("تيك توك")));

// the inbox text carries no date and the plan never moves one
const body = summarizeFit("أجندة شهر 2 2027", plan);
assert.ok(!/\d{4}-\d{2}-\d{2}/.test(body));

// wiring
const run = read("server/agent/_agent-platformfit-run.ts");
assert.match(run, /scheduledOn: entry\.day/, "apply sends each idea's own current day back");
assert.match(run, /تغيّر تاريخ/, "apply verifies no day moved");
assert.match(run, /hasPlatforms\(entry\.platforms\)\) \{ skipped/, "ideas that already have platforms are left alone");
assert.match(read("server/agent/_agent-alerts.ts"), /watchPlatformFit\(\)/);
assert.match(read("server/agent/index.ts"), /action === "platformfit_apply"/);
assert.match(read("src/marketing/agent/AgentPage.tsx"), /platformfit_apply/);
assert.doesNotMatch(read("server/agent/_agent-platformfit.ts"), /anthropic|fetch\(/i, "no Claude call");
console.log("agent platform fit OK");
