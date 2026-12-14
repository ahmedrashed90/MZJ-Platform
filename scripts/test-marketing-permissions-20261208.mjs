import fs from "node:fs";
const read = (p) => fs.readFileSync(p, "utf8");
const catalog = read("shared/access-control.ts");
const schema = read("server/_access-control-schema.ts");
const codes = ["marketing.agent.view","marketing.agent.chat","marketing.agent.decide","marketing.agent.train","marketing.assignments.view","marketing.assignments.create","marketing.ideas.view","marketing.ideas.review","marketing.campaign_reports.view","marketing.direct_publish.view","marketing.ratings.view"];
let bad = 0; const fail = (m) => { console.error("FAIL", m); bad++; };
for (const c of codes) {
  if (!catalog.includes(`p("${c}"`)) fail(`catalog missing ${c}`);
  if (!schema.includes(`('${c}'`)) fail(`schema SQL missing ${c}`);
}
for (const page of ["agent","assignments","ideas","campaign_reports","direct_publish","ratings"]) {
  if (!catalog.includes(`code: "${page}"`)) fail(`catalog page ${page}`);
  if (!schema.includes(`('marketing','${page}'`)) fail(`schema page ${page}`);
}
// nothing in the marketing nav/routes/APIs for these pages may still depend on the owner-only permission
for (const f of ["src/marketing/MarketingLayout.tsx","src/App.tsx","src/components/Sidebar.tsx","server/agent/index.ts","server/strategy-assignments.ts","server/strategy-ideas.ts"]) {
  const t = read(f);
  const lines = t.split("\n").filter((l) => /superadmin/.test(l) && /(agent|assignments|ideas|AgentStrip|requireAdmin)/.test(l) && !/attendance|Attendance/.test(l));
  if (lines.length) fail(`${f} still owner-only: ${lines[0].trim().slice(0,100)}`);
}
const apiPerm = read("server/_api-permissions.ts");
for (const r of ['route === "agent"','route === "strategy-assignments"','route === "strategy-ideas"']) {
  const i = apiPerm.indexOf(r); const seg = apiPerm.slice(i, i + 700);
  if (i < 0 || /req\("platform\.superadmin"[^)]*"(agent|strategy)/.test(seg)) fail(`api permission ${r}`);
}
// view/sensitive split: GET never needs the write permissions
if (!/GET"\) return req\("marketing\.agent\.view"/.test(apiPerm)) fail("agent GET must need only view");
if (!/marketing\.assignments\.view[\s\S]{0,120}marketing\.assignments\.create/.test(apiPerm)) fail("assignments split");
if (!/marketing\.ideas\.view[\s\S]{0,120}marketing\.ideas\.review/.test(apiPerm)) fail("ideas split");
// readiness check forces the catalog to be re-applied when the new permissions are missing
if (!/code in \('marketing\.agent\.view'/.test(schema)) fail("readiness check");
if (bad) process.exit(1);
console.log("marketing permissions OK:", codes.length, "permissions");
