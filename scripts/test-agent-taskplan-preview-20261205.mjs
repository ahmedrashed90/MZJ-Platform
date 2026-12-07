import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const preview = read("server/agent/_agent-taskplan-preview.ts");
const index = read("server/agent/index.ts");
const page = read("src/marketing/agent/AgentPage.tsx");
const comp = read("src/marketing/agent/TaskPlanPreview.tsx");
const tools = read("server/agent/_agent-tools.ts");

// read-only: only the ideas_list read, no database or strategy write
assert.match(preview, /strategyRead\("ideas_list"/);
// the only database access is one SELECT of Naji's last delivery date (his real work items)
assert.match(preview, /select max\(i\.due_on\)/);
assert.equal((preview.match(/getSql\(\)/g) || []).length, 1, "exactly one database read");
assert.doesNotMatch(preview, /insert\s+into|delete\s+from|\bupdate\s+\w|insert|\s+into|update\s+marketing|push_idea|confirm_cars|mark_assignment_pending|link_idea_usage|fetch\(/i);
// no Claude call
assert.doesNotMatch(preview, /_agent-claude|anthropic/i);
// route is GET-only (inside the GET branch, before the POST handling)
const getBranch = index.slice(0, index.indexOf('if (request.method !== "POST")'));
assert.match(getBranch, /request\.query\.task_plan === "1"/);
// tab + component
assert.match(page, /TaskPlanPreview/);
assert.match(page, /aria-selected=\{tab === "plan"\}/);
assert.match(comp, /data-testid="task-plan"/);
assert.match(comp, /لا ينشئ تاسكًا/);
// nothing is created from the component: it only reads
// the only write is the owner-requested "send the draft to my approvals inbox" (inbox entry + bell, creates no task/agenda/campaign)
const posts = comp.match(/method:\s*"POST"/g) || [];
assert.equal(posts.length, 1);
assert.match(comp, /action: "submit_taskdraft"/);
assert.doesNotMatch(comp, /action: "(assign|confirm-cars|delete-draft)"/);
// agent write tools still never accept dates (date lock untouched)
assert.match(tools, /propose_task_plan[\s\S]{0,400}mode: "read"/);
console.log("agent task plan preview OK");
