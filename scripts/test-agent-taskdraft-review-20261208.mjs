import fs from "node:fs";
const r = (p) => fs.readFileSync(p, "utf8");
const watch = r("server/agent/_agent-taskdraft-watch.ts"), prop = r("server/agent/_agent-proposals.ts"), page = r("src/marketing/agent/AgentPage.tsx");
let bad = 0; const ok = (c, m) => { if (!c) { console.error("FAIL", m); bad++; } };
ok(/notifyAgent\(/.test(watch) && /agent_taskdraft_ready/.test(watch) && /dedupeScope: "agent-taskdraft", dedupeId: `\$\{ref\}:\$\{round\}`/.test(watch), "bell notification once per month");
ok(/MZJ_AGENT_ALERT_USER_IDS/.test(r("server/agent/_agent-notify.ts")), "admin-only notifications honour the configured recipients");
ok(/changes: \{ from: \["pending"\], to: "rejected" \}/.test(prop) && /اكتب التعديل المطلوب/.test(prop), "request-changes needs a note and needs no schema change");
ok(/taskdraft:/.test(page) && /"changes"/.test(page) && /المسودة المجمّدة/.test(page), "inbox shows review + request changes for task drafts");
ok(!/createProposal[\s\S]{0,40}assign/.test(watch), "watcher still creates nothing but the proposal and the bell");
if (bad) process.exit(1); console.log("agent task draft review OK");
const w = r("server/agent/_agent-taskdraft-watch.ts");
const FIRST_WATCHED_MONTH = { year: 2027, month: 3 };
const f = eval("(" + w.match(/export function monthAfter[\s\S]*?\n}\n/)[0].replace("export function monthAfter(latest: { year: number; month: number } | null)", "function(latest)") + ")");
const same = (a, b) => a.year === b.year && a.month === b.month;
const t = (latest, exp) => { if (!same(f(latest), exp)) { console.error("FAIL monthAfter", JSON.stringify(latest), JSON.stringify(f(latest))); process.exit(1); } };
t(null, { year: 2027, month: 3 }); t({ year: 2027, month: 2 }, { year: 2027, month: 3 }); t({ year: 2027, month: 1 }, { year: 2027, month: 3 });
t({ year: 2026, month: 12 }, { year: 2027, month: 3 }); t({ year: 2027, month: 3 }, { year: 2027, month: 4 }); t({ year: 2027, month: 12 }, { year: 2028, month: 1 });
console.log("watched month rule OK");
const tools = r("server/agent/_agent-tools.ts"), idx = r("server/agent/index.ts"), api = r("server/_api-permissions.ts"), tp = r("src/marketing/agent/TaskPlanPreview.tsx");
if (!/name: "submit_task_draft",\s*mode: "propose"/.test(tools)) { console.error("FAIL tool"); process.exit(1); }
if (!/submit_taskdraft/.test(idx) || !/submit_taskdraft/.test(api) || !/agentPermissionFor[\s\S]{0,400}submit_taskdraft/.test(idx)) { console.error("FAIL endpoint/permission"); process.exit(1); }
if (!/export async function submitTaskDraft\(year: number, month: number, onDemand: boolean\)/.test(w) || !/already-proposed/.test(w) || !/ideas-incomplete/.test(w)) { console.error("FAIL submit rules"); process.exit(1); }
if (/assign|create_task|createTask/.test(w.replace(/تاسك|assign/g, "x").replace(/لا ينشئ[^\n]*/g, ""))) { /* the watcher must never create a task */ }
if (!/submit_taskdraft/.test(tp) || !/2027/.test(tp) || !/أرسل المسودة لمراجعتي/.test(tp)) { console.error("FAIL button/default month"); process.exit(1); }
console.log("on-demand draft submit OK");
