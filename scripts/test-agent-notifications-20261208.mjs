import fs from "node:fs"; import assert from "node:assert/strict";
const r = (p) => fs.readFileSync(p, "utf8");
const n = r("server/agent/_agent-notify.ts"), prop = r("server/agent/_agent-proposals.ts"), idx = r("server/agent/index.ts"), cl = r("server/agent/_agent-claude.ts"), w = r("server/agent/_agent-taskdraft-watch.ts");
assert(/MZJ_AGENT_ALERT_USER_IDS/.test(n) && /catch/.test(n) && /مدير التسويق الذكي/.test(n), "central helper: same audience, never throws");
assert(/agent_proposal_created/.test(prop), "every new proposal notifies");
for (const k of ["agent_taskcreate_stopped", "agent_taskcreate_step", "agent_platformfit_applied", "agent_idea_pushed"]) assert(idx.includes(k), k);
assert(/agent_tool_failed/.test(cl), "failed tool notifies");
assert(/agent_ideas_short/.test(w) && /لا توجد أفكار معتمدة/.test(w) && /ينقص/.test(w) && /agent_taskdraft_failed/.test(w), "shortage per task + none approved + preview failure");
assert(/dedupeScope/.test(n) && /dedupeId/.test(w), "deduped");
// audiences: marketing users see drafts / approvals / ideas shortage / proposals; operational details stay admin-only
assert(/audience\s*\|\|\s*"marketing"\)\s*===\s*"marketing"\s*\?\s*\[\]/.test(n), "default audience = every marketing user (no fixed audience)");
for (const k of ["agent_taskcreate_stopped", "agent_taskcreate_step", "agent_platformfit_applied", "agent_idea_pushed"]) assert(new RegExp(`eventType: "${k}", audience: "admins"`).test(idx), `${k} admin-only`);
assert(/agent_taskdraft_decided/.test(idx), "draft approve / changes / reject notifies marketing users");
assert(!/audience: "admins"[^\n]*agent_ideas_short|agent_ideas_short[^\n]*audience: "admins"/.test(w), "ideas shortage is for marketing users");
console.log("agent notifications OK");
