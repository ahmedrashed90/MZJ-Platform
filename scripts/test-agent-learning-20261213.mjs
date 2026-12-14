// Weekly learning loop + results tool + short-command prompt: contract tests (pure parts executed, wiring checked in source).
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import ts from "typescript";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const dir = mkdtempSync(join(tmpdir(), "mzj-learn-"));
// parseSuggestions + weekKey are pure: extract them without the module's imports
const src = read("server/agent/_agent-learning.ts");
const pure = src.slice(src.indexOf("const DATE_ANY"), src.indexOf("const SYSTEM"));
const code = ts.transpileModule(`${pure.replace(/const riyadhParts[\s\S]*?\n};\n/, "")}\nexport { parseSuggestions, weekKey, strip };`, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
writeFileSync(join(dir, "m.mjs"), code);
const { parseSuggestions, weekKey, strip } = await import(pathToFileURL(join(dir, "m.mjs")).href);

assert.deepEqual(parseSuggestions("لا شيء"), []);
assert.deepEqual(parseSuggestions("[]"), []);
const out = parseSuggestions('نص قبل [{"title":"ركّز على الفيديو الرأسي","text":"الفيديو الرأسي 9:16 أعلى تفاعلًا على إنستجرام هذا الأسبوع، قدّمه في ترتيب الأفكار."},{"title":"x","text":"قصير"}] نص بعد');
assert.equal(out.length, 1, "short or empty suggestions are dropped");
assert.ok(!/\d{4}-\d{2}-\d{2}/.test(strip("تمت في 2027-02-04 بنجاح")), "dates are stripped");
assert.equal(parseSuggestions(JSON.stringify(Array.from({ length: 6 }, (_, i) => ({ title: `عنوان رقم ${i}`, text: "ملاحظة طويلة كفاية لتجاوز حد العشرين حرفًا" })))).length, 3, "at most 3 per week");
assert.match(weekKey("2026-12-13"), /^weekly:2026w\d\d$/);
assert.ok(!/\d{4}-\d{2}-\d{2}/.test(weekKey("2026-12-13")), "the week key never contains an ISO date");
assert.equal(weekKey("2026-12-13"), weekKey("2026-12-13"));

// wiring
assert.match(src, /weekday !== "Sat"/, "runs once a week, Saturday");
assert.match(src, /riyadhHour\(now\) < 16/, "from 16:00 Riyadh");
assert.match(src, /agendaMonths: \[11, 12\]/, "reads the month 11 and 12 agendas");
assert.match(src, /سناب شات بلا نتائج/, "snapchat counted, not judged");
assert.match(src, /already-ran/, "never twice in one week");
assert.match(src, /status='rejected'/, "rejected suggestions are read back so they are not repeated");
assert.match(src, /kind: "experience_suggestion", __rulesBuilt: true/, "built by rules code only");
assert.match(read("server/agent/_agent-alerts.ts"), /runWeeklyLearning\(now\)/, "rides the existing hourly tick: no new cron");
const proposals = read("server/agent/_agent-proposals.ts");
assert.match(proposals, /appendExperienceNote\(text, userId\)/, "approval appends one line to the experience guide");
assert.match(proposals, /__rulesBuilt === true/, "the model cannot create an experience note");
assert.match(read("server/agent/_agent-tools.ts"), /filter\(\(k\) => k !== "experience_suggestion"\)/, "not offered to the chat model");
const exp = read("server/agent/_agent-experience.ts");
assert.match(exp, /ملاحظات أسبوعية معتمدة/);
// results tool is read-only and says when data is missing
const res = read("server/agent/_agent-results.ts");
assert.match(res, /engagementResultsData/, "same data as the results tab");
assert.match(res, /notAvailable/);
assert.match(res, /NO_RESULTS_PLATFORMS/, "snapchat never carries performance numbers");
assert.match(res, /postsPublished/, "snapchat posts are still counted");
assert.doesNotMatch(res, /insert into|update marketing|delete from/i, "read only");
assert.match(read("server/agent/_agent-tools.ts"), /name: "platform_results",\s*mode: "read"/);
// short command prompt
const prompt = read("server/agent/_agent-claude.ts");
for (const needle of ["36 فكرة لشهر 4 2027", "request_idea_batch", "idea_jobs_status", "لا تكتب أفكارًا في الشات"]) assert.ok(prompt.includes(needle), needle);
console.log("agent learning OK");
