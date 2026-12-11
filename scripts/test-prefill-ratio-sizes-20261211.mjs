import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";

// The size catalog now lists approved aspect ratios without width/height. The manager's draft must still resolve every size slot.
const src = fs.readFileSync("shared/assignment-prefill.ts", "utf8").replace(/^import .*$/m, "");
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/^export /gm, "");
const stub = { NEW_DRAFT: "new", defaultTypeId: () => "t", emptyCfg: () => ({ rows: [], formatIds: [], placement: {} }), emptyPlacement: () => ({}), planNameKey: (v) => String(v).trim() };
const { buildPrefill } = new Function(...Object.keys(stub), `${js}; return { buildPrefill };`)(...Object.values(stub));

const f = (id, media_type, aspect_ratio, w = null, h = null) => ({ id, width: w, height: h, media_type, aspect_ratio, mediaKinds: [media_type], name: id, platform_name: "" });
const ratioCatalog = [f("i11", "image", "1:1"), f("i45", "image", "4:5"), f("i916", "image", "9:16"), f("v169", "video", "16:9"), f("v916", "video", "9:16")];
const sizeCatalog = [f("a", "video", "9:16", 1080, 1920), f("b", "video", "16:9", 1920, 1080), f("c", "image", "4:5", 1440, 1800), f("d", "image", "9:16", 1080, 1920), f("e", "image", "1:1", 1200, 1200), f("g", "image", "1:1", 720, 720)];
const ex = [{ user_id: "u1", department_id: "d1", full_name: "محمود فؤاد", department_name: "فيديو" }, { user_id: "u2", department_id: "d2", full_name: "احمد ناجي", department_name: "تصوير" }];
const run = (formats, slot) => buildPrefill({ year: 2027, month: 3, block: "b", category: "c", rows: [{ code: "X", title: "t", kind: "video", executor: "محمود فؤاد", executorDelivery: "2027-03-01", naji: "احمد ناجي", najiDate: null, sizeSlot: slot, publishOn: "2027-03-04", fundOn: null }] }, { executors: ex, formats, drafts: [], types: [], today: "2026-12-11" });

for (const [slot, expected] of [["videoVertical", ["v916"]], ["videoHorizontal", ["v169"]], ["imageVertical", ["i45", "i916"]], ["imageSquare", ["i11"]]]) {
  const r = run(ratioCatalog, slot);
  assert.deepEqual(r.cfgs.X.formatIds, expected, slot);
  assert.ok(!r.warnings.some((w) => w.includes("مقاسات")), `no size warning for ${slot}`);
}
// A catalog with exact sizes still matches exactly (and the two square sizes do not duplicate one id).
assert.deepEqual(run(sizeCatalog, "videoVertical").cfgs.X.formatIds, ["a"]);
assert.deepEqual(run(sizeCatalog, "imageVertical").cfgs.X.formatIds, ["c", "d"]);
assert.deepEqual(run(sizeCatalog, "imageSquare").cfgs.X.formatIds, ["e", "g"]);
// A real gap is still reported, never guessed.
const gap = run(ratioCatalog.filter((x) => x.id !== "v916"), "videoVertical");
assert.deepEqual(gap.cfgs.X.formatIds, []);
assert.ok(gap.warnings.some((w) => w.includes("videoVertical")));
// Video must never match an image ratio.
assert.deepEqual(run([f("i916", "image", "9:16")], "videoVertical").cfgs.X.formatIds, []);
console.log("prefill ratio sizes test passed");
