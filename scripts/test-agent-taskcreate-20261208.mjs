import fs from "node:fs"; import assert from "node:assert/strict";
const read = (p) => fs.readFileSync(p, "utf8");
const tc = read("server/agent/_agent-taskcreate.ts");
const idx = read("server/agent/index.ts");
const ui = read("src/marketing/agent/AgentPage.tsx");
const gw = read("server/_api-permissions.ts");
// creation only after approval, pre-flight before any create, deterministic keys
assert(/status\s*!==?\s*["']approved["']/.test(tc), "createNextTask must require approved status");
assert(/createHash\(["']sha256["']\)/.test(tc), "requestKeyFor must be deterministic (sha256)");
assert(/problems/.test(tc) && /assignTask\(/.test(tc), "pre-flight problems then assignTask");
// agent never adjusts dates
assert(!/addDays|setDate|new Date\(/.test(tc.replace(/today[^\n]*/g, "")), "task creation must not compute/adjust dates");
// endpoint requires assignments.create
assert(/taskdraft_step/.test(idx) && /marketing\.assignments\.create/.test(idx), "taskdraft_step needs assignments.create");
assert(/taskdraft_step/.test(gw), "gateway maps taskdraft_step");
// UI: approve then loop steps, resume button, problems list
assert(/createFromDraft\(p\.id, true\)/.test(ui) && /createFromDraft\(p\.id, false\)/.test(ui), "UI approve+resume");
assert(/taskdraft_step/.test(ui) && /problems/.test(ui), "UI loops steps and shows problems");
console.log("agent taskcreate OK");
// A new approval of the same month must not replay deleted tasks: the request key includes the proposal id.
assert(/const ref = `\$\{row\.target_ref[^`]*`\}:\$\{row\.id\}`/.test(tc) || /:\$\{row\.id\}`;/.test(tc), "request keys are per approved proposal");
console.log("agent taskcreate per-proposal key OK");
