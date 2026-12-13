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
writeFileSync(join(dir, "_agent-idea.js"), tr(read("server/agent/_agent-idea.ts")));
writeFileSync(join(dir, "_agent-platformfit.js"), tr(read("server/agent/_agent-platformfit.ts")).replace('"../../shared/', '"./shared/'));
writeFileSync(join(dir, "package.json"), '{"type":"module"}');
const { planPlatforms, DAILY_GROUPS, EXTRA_GROUPS, summarizeFit } = await import(pathToFileURL(join(dir, "_agent-platformfit.js")).href);

// the real shape: 36 ideas; each 9 = 3 video 9:16 + 1 video 16:9 + 4 vertical images (4:5 / 9:16) + 1 image 1:1
const OFFS = { sales: [0,1,2,3,4,5,6,7,8], brand: [9,10,11,12,13,14,15,15,15], specs: [16,17,18,19,20,21,22,23,24], website: [25,26,27,28,28,29,30,31,32] };
const cats = { sales: "بيعي - قسط", brand: "تعريفي - بالبراند", specs: "تعريفي - مواصفات السيارات", website: "تعريفي - بالويب سايت" };
const shape = [["video", ["9:16"]], ["image", ["4:5"]], ["video", ["9:16"]], ["image", ["9:16"]], ["video", ["16:9"]], ["image", ["4:5"]], ["video", ["9:16"]], ["image", ["1:1"]], ["image", ["4:5", "9:16"]]];
const add = (n) => { const t = new Date("2027-02-04T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const ideas = [];
for (const b of Object.keys(OFFS)) OFFS[b].forEach((o, i) => ideas.push({ entryId: `e-${b}-${i}`, code: `MZJ-${b}-${i}`, title: `${b} ${i}`, kind: shape[i][0], ratios: shape[i][1], category: cats[b], day: add(o) }));
const catalog = Object.fromEntries([...DAILY_GROUPS, ...EXTRA_GROUPS].map((g) => [g, { video: true, image: g !== "youtube" }]));
const plan = planPlatforms(ideas, catalog);
const by = new Map(ideas.map((i) => [i.code, i]));

assert.deepEqual(DAILY_GROUPS, ["facebook", "instagram", "tiktok", "snapchat", "x"], "X is on the daily group");
assert.deepEqual(EXTRA_GROUPS, ["linkedin", "youtube", "google"]);
assert.equal(plan.items.length, 36);
for (const it of plan.items) {
  const idea = by.get(it.code), r = idea.ratios;
  assert.equal(it.groups.includes("x"), (idea.kind === "video" && r.includes("9:16")) || (idea.kind === "image" && r.includes("4:5")), "X takes the same sizes as Facebook/Instagram: video 9:16, image 4:5");
  if (it.groups.includes("youtube")) { assert.equal(idea.kind, "video"); assert.ok(r.includes("9:16"), "YouTube Shorts only on vertical video"); }
  if (it.groups.includes("linkedin") || it.groups.includes("google")) assert.ok((idea.kind === "video" && r.includes("16:9")) || (idea.kind === "image" && r.includes("1:1")), "LinkedIn/Google only on 16:9 video or 1:1 image");
  if (idea.kind === "video" && r.includes("16:9")) for (const g of ["facebook", "instagram", "tiktok", "snapchat", "youtube"]) assert.ok(!it.groups.includes(g), `${g} never takes a horizontal video`);
  if (idea.kind === "image" && r.length === 1 && r[0] === "1:1") for (const g of ["facebook", "instagram", "tiktok", "snapchat", "youtube"]) assert.ok(!it.groups.includes(g), `${g} never takes a 1:1 image`);
  if (idea.kind === "image" && r.length === 1 && r[0] === "4:5") { assert.ok(it.groups.includes("facebook") && it.groups.includes("instagram")); assert.ok(!it.groups.includes("tiktok") && !it.groups.includes("snapchat")); }
  if (idea.kind === "image" && r.length === 1 && r[0] === "9:16") { assert.ok(it.groups.includes("tiktok") && it.groups.includes("snapchat")); assert.ok(!it.groups.includes("facebook")); }
}
assert.equal(plan.stats.perGroup.x, 24, "X = every idea whose size is 9:16 video or 4:5 image");
assert.ok(plan.stats.perGroup.youtube >= 8, `YouTube Shorts on vertical videos (${plan.stats.perGroup.youtube})`);
assert.equal(plan.stats.perGroup.linkedin, 8, "LinkedIn = the 4 horizontal videos + 4 square images");
assert.equal(plan.stats.perGroup.google, 8);
assert.ok(plan.issues.some((x) => x.includes("لا يناسب")), "size mismatches on daily platforms are reported");
assert.ok(!plan.items.some((i) => /\d{4}-\d{2}-\d{2}/.test(i.reason)), "no date in the reasons");

// an idea with no known size is reported and kept on the daily group only
const unknown = planPlatforms([{ ...ideas[0], ratios: [] }], catalog);
assert.deepEqual(unknown.items[0].groups.sort(), [...DAILY_GROUPS].sort());
assert.ok(unknown.issues.some((x) => x.includes("مقاس الفكرة غير محدد")));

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

// idea validator: platform + publish type + size per platform (ratio only)
const ideaMod = await import(pathToFileURL(join(dir, "_agent-idea.js")).href);
const videoBase = { type: "video", marketingCategory: "بيعي - قسط", title: "فكرة اختبار فيديو", scenes: [{ visual: "مشهد", voiceOver: "بدون", screenText: "بدون", camera: "ثابتة", sound: "هادئ", transition: "قطع" }] };
const okPlan = ideaMod.sanitizeIdea({ ...videoBase, publishPlan: [{ platform: "instagram", postType: "ريل", ratio: "9:16" }, { platform: "youtube", postType: "Shorts", ratio: "9:16" }, { platform: "x", postType: "فيديو", ratio: "9:16" }] });
assert.deepEqual(okPlan.sizes, ["9:16"]);
assert.deepEqual(okPlan.platforms, ["instagram"]);
assert.throws(() => ideaMod.sanitizeIdea({ ...videoBase, publishPlan: [{ platform: "linkedin", postType: "فيديو", ratio: "9:16" }] }), /لا يناسب/, "LinkedIn on vertical video is rejected");
assert.throws(() => ideaMod.sanitizeIdea({ ...videoBase, publishPlan: [{ platform: "instagram", postType: "ريل", ratio: "9:16" }, { platform: "linkedin", postType: "فيديو", ratio: "16:9" }] }), /مقاس واحد/, "a video has one size");
assert.throws(() => ideaMod.sanitizeIdea({ ...videoBase, publishPlan: [{ platform: "instagram", postType: "ريل", ratio: "1080x1920" }] }), /بالنسبة/, "no pixels");
const imgBase = { type: "image", marketingCategory: "بيعي - قسط", title: "فكرة اختبار صورة", imageSlides: [{ screenText: "نص", visualDescription: "وصف" }] };
assert.throws(() => ideaMod.sanitizeIdea({ ...imgBase, publishPlan: [{ platform: "youtube", postType: "Shorts", ratio: "4:5" }] }), /لا يناسب/, "YouTube has no images");
const okImg = ideaMod.sanitizeIdea({ ...imgBase, publishPlan: [{ platform: "facebook", postType: "بوست صور", ratio: "4:5" }, { platform: "tiktok", postType: "ستوري", ratio: "9:16" }] });
assert.deepEqual(okImg.sizes.sort(), ["4:5", "9:16"], "images may take several sizes");
assert.deepEqual(ideaMod.sanitizeIdea(okImg), okImg, "re-validation is stable");
assert.doesNotThrow(() => ideaMod.sanitizeIdea(imgBase), "older ideas without a plan still re-validate (the plan is required only for NEW proposals)");
const props = read("server/agent/_agent-proposals.ts");
assert.match(props, /idea\.publishPlan\?\.length/, "new idea proposals require the publish plan");
assert.match(read("server/agent/_agent-strategy-client.ts"), /publishPlan, sizes: _sizes/, "the strategy gateway never receives the new fields");
console.log("agent idea size OK");
