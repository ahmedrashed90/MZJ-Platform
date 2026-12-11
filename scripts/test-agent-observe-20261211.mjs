import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";

const src = fs.readFileSync("server/agent/_agent-observe-tools.ts", "utf8");
const js = ts.transpileModule(src.replace(/^import .*$/gm, ""), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/^export /gm, "");
const mod = new Function("getSql", `${js}; return { activitySummary, OBSERVE_TOOLS };`)(() => { throw new Error("no db"); });

// Only short safe fields; secrets and long text never leave.
const out = mod.activitySummary({ name: "x", access_token: "SECRET", refresh_token: "SECRET2", caption: "نص طويل", status: "published", url: "https://www.instagram.com/p/abc/?token=zzz", nested: { a: 1 } });
assert.deepEqual(Object.keys(out).sort(), ["name", "status", "url"]);
assert.equal(out.url, "https://www.instagram.com/p/abc/");
assert.ok(!JSON.stringify(out).includes("SECRET"));
assert.deepEqual(mod.activitySummary(null), {});

// Read-only: every tool is a read tool, SQL has no write verbs, and no token column is selected.
assert.deepEqual(mod.OBSERVE_TOOLS.map((t) => t.name), ["activity_feed", "connections_status"]);
assert.ok(mod.OBSERVE_TOOLS.every((t) => t.mode === "read"));
assert.doesNotMatch(src, /\b(insert|update|delete)\b\s+(into|marketing|audit|core)/i);
assert.doesNotMatch(src, /access_token_encrypted|refresh_token_encrypted/);

const tools = fs.readFileSync("server/agent/_agent-tools.ts", "utf8");
assert.match(tools, /AGENT_TOOLS\.push\(\.\.\.OBSERVE_TOOLS\)/);
const claude = fs.readFileSync("server/agent/_agent-claude.ts", "utf8");
assert.match(claude, /activity_feed/);
assert.match(claude, /ولا تتخذ أي قرار/);
console.log("agent observe test passed");
