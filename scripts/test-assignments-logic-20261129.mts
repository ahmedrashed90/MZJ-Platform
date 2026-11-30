import assert from "node:assert/strict";
import { assignmentSizeMix, placementPayload, groupedName, dedupeFormats, validAssignmentDate, filterStockCars, defaultTypeId, ideaMissing, emptyCfg, emptyPlacement, validISODate } from "../src/marketing/assignments/assignmentsLogic.ts";
const today = "2026-11-29";
const idea = { code: "MZJ-2001", title: "فكرة", marketingCategory: "بيعي - كاش", kind: "video" };
assert.equal(placementPayload([], idea, { ...emptyPlacement(), kind: "none" }, today), null);
assert.throws(() => placementPayload([], idea, undefined, today));
assert.throws(() => placementPayload([], idea, { ...emptyPlacement(), kind: "agenda", name: "أجندة", date: "2026-11-01" }, today), /تاريخ النشر/);
assert.equal(placementPayload([], idea, { ...emptyPlacement(), kind: "agenda", draftId: "__new__", name: "أجندة ديسمبر", date: "2026-12-04" }, today)!.length, 1);
const shared = placementPayload([{ id: "d1", kind: "campaign", name: "ح" }], idea, { ...emptyPlacement(), kind: "shared", agendaDraftId: "__new__", agendaName: "ا", agendaDate: "2026-12-04", campaignDraftId: "d1", campaignDate: "2026-12-15" }, today)!;
assert.deepEqual(shared.map(r => r.kind), ["agenda", "campaign"]);
assert.throws(() => placementPayload([{ id: "d1", kind: "agenda", name: "ح" }], idea, { ...emptyPlacement(), kind: "campaign", draftId: "d1", date: "2026-12-15" }, today));
assert.ok(groupedName("بيعي", Array(60).fill("عنوان طويل جدا للفكرة")).length <= 250);
assert.equal(dedupeFormats([{ id: "a", name: "x", width: 1080, height: 1920, platform_name: "p", mediaKinds: ["video"] }, { id: "b", name: "y", width: 1080, height: 1920, platform_name: "q", mediaKinds: ["image"] }]).length, 2); // approved profiles are listed per id (type + ratio), never merged by pixels
const naji: any = { user_id: "u", full_name: "أحمد ناجي", department_id: "d", department_name: "تصوير" };
assert.ok(validAssignmentDate(naji, "", today)); assert.ok(!validAssignmentDate({ ...naji, full_name: "آخر" }, "", today)); assert.ok(!validAssignmentDate(naji, "2026-11-01", today));
assert.ok(!validISODate("2026-02-30"));
assert.equal(filterStockCars([{ car_name: "تويوتا كامري", statement: "", model_year: "2025", exterior_color: "", interior_color: "" }], "كامري ٢٠٢٥").length, 1);
assert.equal(defaultTypeId([{ id: "1", name: "تاسك بيعي" }, { id: "2", name: "تاسك تعريفي" }], "بيعي - كاش"), "1");
const miss = ideaMissing({ cfg: emptyCfg(today), idea, executors: [], formats: [], drafts: [], stock: [], today, confirmed: false });
assert.equal(miss.length, 4);
const mixFormats: any[] = [
  { id: "v1", name: "", width: null, height: null, platform_name: "", mediaKinds: ["video"], media_type: "video", aspect_ratio: "9:16" },
  { id: "v2", name: "", width: null, height: null, platform_name: "", mediaKinds: ["video"], media_type: "video", aspect_ratio: "16:9" },
  { id: "i1", name: "", width: null, height: null, platform_name: "", mediaKinds: ["image"], media_type: "image", aspect_ratio: "4:5" },
  { id: "i2", name: "", width: null, height: null, platform_name: "", mediaKinds: ["image"], media_type: "image", aspect_ratio: "1:1" },
];
const mixCodes = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
const mixKind = ["video", "video", "video", "video", "image", "image", "image", "image", "image"];
const mixIds = [["v1"], ["v1"], ["v1"], ["v2"], ["i1"], ["i1"], ["i1"], ["i1"], ["i2"]];
const mixIdeas = new Map(mixCodes.map((c, n) => [c, { kind: mixKind[n] }]));
const mixCfgs: any = Object.fromEntries(mixCodes.map((c, n) => [c, { ...emptyCfg(today), formatIds: mixIds[n] }]));
assert.deepEqual(assignmentSizeMix({ codes: mixCodes, cfgs: mixCfgs, ideas: mixIdeas, formats: mixFormats }).problems, []);
mixCfgs.i.formatIds = ["i1"];
assert.ok(assignmentSizeMix({ codes: mixCodes, cfgs: mixCfgs, ideas: mixIdeas, formats: mixFormats }).problems.length);
console.log("assignments logic ok");
