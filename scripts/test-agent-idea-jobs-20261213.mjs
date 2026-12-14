// Background idea generation: size mix, default year, wiring (chat only queues; per-minute tick writes one idea).
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import ts from "typescript";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const src = read("server/agent/_agent-idea-jobs.ts");
const dir = mkdtempSync(join(tmpdir(), "mzj-jobs-"));
const slotPart = src.slice(src.indexOf("export type Slot"), src.indexOf("let ready"));
const yearPart = src.slice(src.indexOf("/** Default year"), src.indexOf("export async function queueIdeaJob"));
const code = ts.transpileModule(`${slotPart}\n${yearPart}\nexport { slotFor, defaultYear };`, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
writeFileSync(join(dir, "m.mjs"), code);
const { slotFor, defaultYear } = await import(pathToFileURL(join(dir, "m.mjs")).href);

// size mix of 9: 3 x 9:16 video, 1 x 16:9 video, 4 vertical images, 1 square image
const nine = Array.from({ length: 9 }, (_, i) => slotFor(i));
const count = (k) => nine.filter((s) => s.kind === k).length;
assert.equal(count("v916"), 3); assert.equal(count("v169"), 1); assert.equal(count("imgV"), 4); assert.equal(count("img11"), 1);
assert.equal(nine.filter((s) => s.type === "video").length, 4); assert.equal(nine.filter((s) => s.type === "image").length, 5);
assert.ok(nine.every((s, i) => i === 0 || s.kind !== nine[i - 1].kind), "consecutive ideas differ");
assert.match(slotFor(6).rule, /16:9/); assert.match(slotFor(6).rule, /linkedin/);
assert.doesNotMatch(slotFor(6).rule, /[^لا ]facebook \(ريل\)/, "horizontal video never goes to Facebook/Instagram reels");
assert.match(slotFor(1).rule, /4:5/); assert.match(slotFor(1).rule, /9:16/);
assert.match(slotFor(8).rule, /1:1/);

// default year: the next time the month comes (Riyadh)
assert.equal(defaultYear(4, new Date("2026-12-13T16:00:00Z")), 2027);
assert.equal(defaultYear(12, new Date("2026-12-13T16:00:00Z")), 2026);
assert.equal(defaultYear(1, new Date("2026-12-31T22:00:00Z")), 2027, "Riyadh is already January 1st");

// wiring
assert.match(src, /for update skip locked/, "two ticks never take the same job");
assert.match(src, /lock_until/, "lock");
assert.doesNotMatch(src, /tool_choice/, "the current model rejects forced tool_choice (400): the single tool is requested in the prompt instead");
assert.match(src, /name: "submit_idea"/, "one idea per call through one structured tool");
assert.match(src, /find\(\(b: any\) => b\.type === "tool_use" && b\.name === "submit_idea"\)/, "reads the tool_use block");
assert.match(src, /createProposal\(\{\s*kind: "idea_suggestion"/, "goes through the normal inbox validation (date lock, publishPlan, sizes)");
assert.match(src, /FAIL_LIMIT/, "stops after repeated failures and tells the owner");
assert.match(src, /INBOX_LIMIT/, "waits when the inbox is almost full");
assert.doesNotMatch(src, /insert into marketing\.(work_|plan|agenda)|update marketing\.work_|delete from/i, "touches only its own job table and the inbox");
const tools = read("server/agent/_agent-tools.ts");
assert.match(tools, /name: "request_idea_batch",\s*mode: "propose"/);
assert.match(tools, /name: "idea_jobs_status",\s*mode: "read"/);
assert.match(read("server/internal/agent-idea-tick.ts"), /CRON_SECRET/, "cron-secret protected");
assert.match(read("api/index.ts"), /internal\/agent-idea-tick/);
assert.match(read("vercel.json"), /agent-idea-tick[\s\S]{0,60}\* \* \* \* \*/, "every minute");
const chat = read("server/agent/_agent-claude.ts");
assert.doesNotMatch(chat, /preloadedKnowledge/, "chat no longer preloads idea knowledge");
assert.match(chat, /request_idea_batch/);
assert.match(src, /withoutCaptions\(out\.idea\)/, "ideas carry no captions/hashtags: that is a separate phase after approval");
assert.match(src, /لا تكتب كابشن ولا هاشتاج/, "the job prompt forbids captions");
assert.match(src, /status='stopped' and done<total/, "a stopped job resumes with the same slot mix");
console.log("agent idea jobs OK");
