import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

const cars = read("server/agent/_agent-cars.ts");
assert.match(cars, /export function parseCarSuggestions/);
assert.match(cars, /مفتاح Claude API غير مضبوط/, "clear failure when no key");
const idx = read("server/agent/index.ts");
assert.match(idx, /action === "suggest_cars"/);

const page = read("src/marketing/assignments/AssignmentsPage.tsx");
assert.match(page, /params\.get\("prefill"\) !== "1"/);
assert.match(page, /buildPrefill\(input/);
assert.match(page, /action: "suggest_cars"/);
assert.match(page, /غير محفوظ/, "suggestion is not saved until the owner confirms");
assert.doesNotMatch(page.slice(page.indexOf("buildPrefill(input"), page.indexOf("async function suggestCars")), /void submit\(|action: "assign"/, "prefill never creates");

const tp = read("src/marketing/agent/TaskPlanPreview.tsx");
assert.match(tp, /openInAssignments/);
assert.match(tp, /\/marketing\/assignments\?prefill=1/);

const pre = read("src/marketing/agent/draftPrefill.ts");
assert.match(pre, /najiDate/);
assert.doesNotMatch(pre, /setDate|getDate|addDays/, "dates are copied, never adjusted");

// parse behaviour (strip TS types by evaluating the pure function body)
const m = cars.match(/export function parseCarSuggestions[\s\S]*?\n}\n/)[0]
  .replace("export function", "function").replace(/\(text: string, ideas: CarIdeaInput\[\], stockSize: number\): CarSuggestion\[\]/, "(text, ideas, stockSize)")
  .replace(/const raw = JSON.parse\(match\[0\]\) as unknown;/, "const raw = JSON.parse(match[0]);")
  .replace(/const out: CarSuggestion\[\] = \[\];/, "const out = [];")
  .replace(/ as Record<string, unknown>\[\]/, "").replace(/ as CarSuggestion\["mode"\]/, "").replace(/\(Array\.isArray\(row\.indexes\)/, "(Array.isArray(row.indexes)");
const parse = new Function(m + "; return parseCarSuggestions;")();
const ideas = [{ code: "A" }, { code: "B" }, { code: "C" }];
const out = parse('x [{"code":"A","mode":"single","indexes":[1],"note":"n"},{"code":"B","mode":"compare","indexes":[0],"note":""},{"code":"Z","mode":"none","indexes":[]},{"code":"C","mode":"single","indexes":[99]}]', ideas, 5);
assert.deepEqual(out.map((o) => [o.code, o.mode]), [["A", "single"], ["B", "none"], ["C", "none"]], "invalid suggestions fall back to none; unknown codes dropped");
console.log("agent prefill + cars OK");
