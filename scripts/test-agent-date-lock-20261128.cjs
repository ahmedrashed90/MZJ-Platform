// Agent date lock: the AI agent must never be able to change a date.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const ts = require("typescript");

function load(file, requireModule = require) {
  const source = fs.readFileSync(path.resolve(file), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const module_ = { exports: {} };
  new Function("module", "exports", "require", outputText)(module_, module_.exports, requireModule);
  return module_.exports;
}

const guard = load("server/agent/_agent-date-guard.ts");

// 1. date-mutating actions are blocked
for (const action of ["work_reschedule_agenda_ideas", "work_update_plan_agenda_window", "work_save_plan_executor_dates", "save_publish_prep", "publish_now"]) {
  assert.throws(() => guard.assertWriteAllowed({ action }), (e) => e.code === "DATE_LOCK", action);
}
// 2. payloads with date keys or date values are blocked
assert.throws(() => guard.assertWriteAllowed({ action: "create_note", payload: { dueOn: "x" } }), (e) => e.code === "DATE_LOCK");
assert.throws(() => guard.assertWriteAllowed({ action: "create_note", payload: { items: [{ text: "ok", when: 1 }] } }), (e) => e.code === "DATE_LOCK");
assert.throws(() => guard.assertWriteAllowed({ action: "create_note", payload: { caption: "2026-12-01" } }), (e) => e.code === "DATE_LOCK");
assert.throws(() => guard.assertWriteAllowed({ action: "create_note", payload: { x: "2026-12-01T10:00:00Z" } }), (e) => e.code === "DATE_LOCK");
assert.throws(() => guard.assertWriteAllowed({ strategyOp: "reschedule" }), (e) => e.code === "DATE_LOCK");
// 3. a harmless payload passes
assert.doesNotThrow(() => guard.assertWriteAllowed({ action: "create_note", payload: { caption: "كابشن بدون تاريخ", hashtags: "#mzj" } }));
// 4. snapshot diff: any change / add / remove is a violation, identical snapshots are clean
const a = { "work_items:1:due_on": "2026-12-01", "plan_items:9:scheduled_on": "2026-12-03" };
assert.deepEqual(guard.diffDateSnapshots(a, { ...a }), []);
assert.equal(guard.diffDateSnapshots(a, { ...a, "work_items:1:due_on": "2026-12-02" }).length, 1);
assert.equal(guard.diffDateSnapshots(a, { "work_items:1:due_on": "2026-12-01" }).length, 1);
assert.equal(guard.diffDateSnapshots(a, { ...a, "new:1": "2026-12-05" }).length, 1);

// 5. static: Phase 1 agent code has no write SQL and exposes only read tools
const toolsSrc = fs.readFileSync("server/agent/_agent-tools.ts", "utf8");
assert.ok(!/\b(insert\s+into|update\s+marketing|delete\s+from|alter\s+table)\b/i.test(toolsSrc), "agent tools must not write");
assert.ok(!/mode:\s*"(write|supervised|auto)"/.test(toolsSrc), "no write-mode tool in Phase 1");
const cfgSrc = fs.readFileSync("server/agent/_agent-config.ts", "utf8");
assert.ok(/return "readonly";/.test(cfgSrc), "Phase 1 mode is locked to readonly");
// 5b. proposals inbox: writes only to its own table, never to business tables
const propSrc = fs.readFileSync("server/agent/_agent-proposals.ts", "utf8");
assert.ok(!/(update|insert\s+into|delete\s+from)\s+marketing\.(work_|publish_|platforms|platform_)/i.test(propSrc), "proposals must not touch business tables");
assert.ok(/assertWriteAllowed\(/.test(propSrc), "proposals pass through the date guard");
assert.ok(/mode:\s*"propose"/.test(toolsSrc) && !/mode:\s*"propose"[\s\S]*publish_date/.test(toolsSrc.split("AGENT_TOOLS.push")[1] || ""), "only propose tool is non-read");
// 5c. knowledge library: no assignment-creation or scheduling sections, and no write path to business data
const seedSrc = fs.readFileSync("server/agent/_agent-knowledge-seed.ts", "utf8");
assert.ok(!/"key": "(assignment|scheduling|auto_schedule)/.test(seedSrc), "no assignment/scheduling section");
for (const bad of ["auto-schedule", "work_save_prep", "work_save_plan_post_url", "native setter", "work_dashboard"]) assert.ok(!seedSrc.includes(bad), `seed must not contain ${bad}`);
const knowSrc = fs.readFileSync("server/agent/_agent-knowledge.ts", "utf8");
assert.ok(!/marketing\.(work_|publish_|platforms)/i.test(knowSrc), "knowledge touches only agent_knowledge");
// 5d. experience builder: SELECT-only on business tables, dates stripped, draft never offered to the agent
const expSrc = fs.readFileSync("server/agent/_agent-experience.ts", "utf8");
assert.ok(!/(update|insert\s+into|delete\s+from)\s+marketing\.(work_|publish_|platforms|platform_)/i.test(expSrc), "experience builder must not write business tables");
assert.ok(/const strip = /.test(expSrc) && /DATE_ANY/.test(expSrc), "dates are stripped");
assert.ok(!/i\.due_on|scheduled_on|publish_date/.test(expSrc), "experience queries must not select dates");
assert.ok(/endsWith\("_draft"\)/.test(knowSrc), "draft must not be readable by the agent");
// 5e. idea push: structured idea is validated, dates/executor/code are refused, only push_idea is ever sent
const idea = load("server/agent/_agent-idea.ts");
const okIdea = { type: "video", marketingCategory: "بيعي - كاش", title: "عنوان فكرة تجريبية", hook: "هوك", script: "سكربت", platforms: ["instagram", "tiktok"], scenes: [{ title: "الافتتاح", visual: "لقطة", voiceOver: "صوت", screenText: "نص", camera: "قريبة", sound: "موسيقى", transition: "cut", startSecond: 0, endSecond: 4 }], shootingAssets: "سيارة من المعرض", captionsByPlatform: { instagram: "كابشن" }, hashtagsByPlatform: { instagram: "#مثال" } };
const okImage = { type: "image", marketingCategory: "تعريفي - بالبراند", title: "عنوان صور تجريبي", imageSlides: [{ title: "الغلاف", screenText: "نص", visualDescription: "تصور" }, { screenText: "نص ٢", visualDescription: "تصور ٢", supportingText: "مساند", notes: "ملاحظة" }] };
assert.equal(idea.sanitizeIdea(okImage).imageCount, 2);
assert.equal(idea.sanitizeIdea(okIdea).scenes[0].number, 1);
// The approvals inbox persists sanitized JSON, then sanitizes it again before push_idea.
// That round-trip must accept the server-generated scene numbers and preserve the brief.
const videoWithScenes = { ...okIdea, scenes: [okIdea.scenes[0], { ...okIdea.scenes[0], title: "الختام", goal: "دعوة للتواصل", location: "المعرض", startSecond: 4, endSecond: 9 }] };
const savedIdea = JSON.parse(JSON.stringify(idea.sanitizeIdea(videoWithScenes)));
assert.deepEqual(savedIdea.scenes.map((scene) => scene.number), [1, 2]);
assert.deepEqual(idea.sanitizeIdea(savedIdea), savedIdea);
assert.deepEqual(idea.sanitizeIdea({ ...savedIdea, scenes: savedIdea.scenes.map((scene) => ({ ...scene, number: 99 })) }), savedIdea);
assert.deepEqual(idea.sanitizeIdea(idea.sanitizeIdea(okImage)), idea.sanitizeIdea(okImage));
assert.doesNotThrow(() => guard.assertWriteAllowed({ action: "create_proposal", payload: idea.sanitizeIdea(savedIdea) }));
for (const extra of [{ executor: "محمود" }, { publishAt: "2026-12-01" }, { code: "MZJ-1" }, { unexpected: "x" }, { startSecond: 601 }, { screenText: "" }]) {
  assert.throws(() => idea.sanitizeIdea({ ...savedIdea, scenes: [{ ...savedIdea.scenes[0], ...extra }] }));
}
assert.doesNotThrow(() => guard.assertWriteAllowed({ action: "create_proposal", payload: idea.sanitizeIdea(okImage) }));
assert.doesNotThrow(() => guard.assertWriteAllowed({ action: "create_proposal", payload: idea.sanitizeIdea(okIdea) }));
for (const bad of [{ ...okImage, imageSlides: undefined }, { ...okImage, imageSlides: [{ screenText: "x" }] }, { ...okImage, imageCount: 5 }, { ...okImage, imageSlides: [{ screenText: "x", visualDescription: "y", date: "z" }] }, { ...okImage, imageSlides: [{ screenText: "ينزل 2026-12-01", visualDescription: "y" }] }, { ...okIdea, scenes: undefined }, { ...okIdea, scenes: [{ visual: "x", publishAt: "y" }] }, { ...okIdea, scenes: [{ visual: "x" }] }, { ...okIdea, scenes: [{ visual: "x", startSecond: 9999 }] }, { ...okIdea, captionsByPlatform: { google: "x" } }]) {
  assert.throws(() => idea.sanitizeIdea(bad), undefined, JSON.stringify(bad));
}
assert.doesNotThrow(() => idea.sanitizeIdea(okIdea));
assert.doesNotThrow(() => guard.assertWriteAllowed({ action: "create_proposal", payload: idea.sanitizeIdea({ ...okIdea, audienceAndGoal: "ا", message: "ا", creativeTreatment: "ا", visualDescription: "ا", screenText: "ا", productionNotes: "ا", qualityNotes: "ا", executionMethod: "ا", category: "ا" }) }));
for (const bad of [{ ...okIdea, dueDate: "2026-12-01" }, { ...okIdea, executor: "محمود" }, { ...okIdea, code: "MZJ-1" }, { ...okIdea, hook: "ينزل 2026-12-01" }, { ...okIdea, marketingCategory: "تفاعلي" }, { ...okIdea, type: "carousel" }, { ...okIdea, title: "abc" }, { ...okIdea, platforms: ["google"] }, null, []]) {
  assert.throws(() => idea.sanitizeIdea(bad), undefined, JSON.stringify(bad));
}
const clientSrc = fs.readFileSync("server/agent/_agent-strategy-client.ts", "utf8");
assert.ok((clientSrc.match(/strategyRead\("[a-z_]+"/g) || []).length === 1 && /strategyRead\("push_idea"/.test(clientSrc), "only push_idea is a write sent from the client");
assert.ok(!/(reschedule|schedule"|update_post_date|set_due_date)/.test(clientSrc), "client never sends date operations");
const propSrc2 = fs.readFileSync("server/agent/_agent-proposals.ts", "utf8");
assert.ok(/status='pending' returning/.test(propSrc2) && /strategyPushIdea\(/.test(propSrc2), "approval claims the proposal before pushing");
// 6. route is permission-gated (owner passes everything; others need marketing.agent.*): reads need only «view», every write needs its own sensitive permission
const apiPermSrc = fs.readFileSync("server/_api-permissions.ts", "utf8");
const agentRoute = apiPermSrc.slice(apiPermSrc.indexOf('route === "agent"'), apiPermSrc.indexOf('route === "strategy-assignments"'));
assert.ok(/GET"\) return req\("marketing\.agent\.view"/.test(agentRoute), "agent reads need only the view permission");
assert.ok(/marketing\.agent\.decide/.test(agentRoute) && /marketing\.agent\.train/.test(agentRoute) && /marketing\.agent\.chat/.test(agentRoute), "agent writes need decide/train/chat");
const agentIndex = fs.readFileSync("server/agent/index.ts", "utf8");
assert.ok(/agentPermissionFor\(request\)/.test(agentIndex) && /hasPermission\(user, need\)/.test(agentIndex), "handler re-checks the exact permission itself");

// Integration regression: run the actual approval and HTTP client with a strict
// strategy receiver, matching Content-Strategy/api/_agent-push-idea.js. Unlike
// the marketing inbox, that input contract rejects scene.number and derives it.
async function testStrategyApprovalContract() {
  const originalFetch = globalThis.fetch;
  const calls = [];
  let rejectPush = false;
  let stored = JSON.parse(JSON.stringify(savedIdea));
  let row = { id: "proposal-1", kind: "idea_suggestion", payload: { idea: stored }, status: "pending" };
  const sql = async (parts, ...values) => {
    const query = parts.join("?");
    if (query.includes("status='approved'") && query.includes("status='pending' returning")) {
      if (row.status !== "pending") return [];
      row.status = "approved";
      return [{ id: row.id, kind: row.kind, payload: row.payload }];
    }
    if (query.includes("set status='done'")) { row.status = "done"; row.note = values[0]; return []; }
    if (query.includes("set status='pending'")) { row.status = "pending"; return []; }
    throw new Error(`Unexpected SQL in approval test: ${query}`);
  };
  sql.unsafe = async () => [];
  const config = { agentConfig: () => ({ strategyConfigured: true, strategyBase: "https://strategy.test", strategyKey: "test-only" }) };
  const client = load("server/agent/_agent-strategy-client.ts", (name) => {
    if (name === "./_agent-config.js") return config;
    throw new Error(`Unexpected client dependency: ${name}`);
  });
  const proposals = load("server/agent/_agent-proposals.ts", (name) => {
    if (name === "../_db.js") return { getSql: () => sql };
    if (name === "./_agent-date-guard.js") return guard;
    if (name === "./_agent-idea.js") return idea;
    if (name === "./_agent-strategy-client.js") return client;
    if (name === "./_agent-notify.js") return { notifyAgent: async () => null };
    if (name === "./_agent-experience.js") return { appendExperienceNote: async () => ({ added: true }) };
    throw new Error(`Unexpected proposal dependency: ${name}`);
  });
  const gatewaySceneKeys = new Set(["title", "goal", "location", "visual", "voiceOver", "screenText", "camera", "sound", "transition", "startSecond", "endSecond"]);
  function receive(input) {
    if (input.type === "video") {
      for (const scene of input.scenes) {
        for (const key of Object.keys(scene)) {
          if (!gatewaySceneKeys.has(key)) throw new Error(`الحقل ${key} غير مسموح داخل scenes`);
        }
      }
    }
    return idea.sanitizeIdea(input);
  }
  // Reproduce the exact old error with the stored representation sent as-is.
  assert.throws(() => receive(stored), /الحقل number غير مسموح داخل scenes/);
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "https://strategy.test/api/agent-gateway");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.authorization, "Bearer test-only");
    const request = JSON.parse(options.body);
    assert.equal(request.operation, "push_idea");
    assert.deepEqual(Object.keys(request.params), ["idea"]);
    calls.push(request);
    try {
      const accepted = receive(request.params.idea);
      assert.deepEqual(accepted, stored);
      if (rejectPush) return { ok: false, status: 503, json: async () => ({ error: "test gateway failure" }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, code: "MZJ-TEST", approved: true }) };
    } catch (error) {
      return { ok: false, status: 400, json: async () => ({ error: error.message }) };
    }
  };
  try {
    // Old persisted video proposals, including all scene details and numbering.
    const before = JSON.stringify(stored);
    const approved = await proposals.approveProposal(row.id, null);
    assert.equal(approved.status, "done");
    assert.equal(approved.code, "MZJ-TEST");
    assert.equal(row.status, "done");
    assert.equal(JSON.stringify(stored), before, "original proposal remains unchanged");
    assert.ok(calls[0].params.idea.scenes.every(scene => !("number" in scene)));
    assert.equal(calls[0].params.idea.scenes.length, 2);
    await assert.rejects(() => proposals.approveProposal(row.id, null));
    assert.equal(calls.length, 1, "an already approved proposal is not pushed again");
    // The receiving system's failure must return the proposal to pending.
    row.status = "pending";
    rejectPush = true;
    await assert.rejects(() => proposals.approveProposal(row.id, null), /test gateway failure/);
    assert.equal(row.status, "pending");
    rejectPush = false;
    assert.equal((await proposals.approveProposal(row.id, null)).status, "done");
    // Image ideas use the same gateway without changing their payload.
    stored = idea.sanitizeIdea(okImage);
    row = { ...row, status: "pending", payload: { idea: stored } };
    assert.equal((await proposals.approveProposal(row.id, null)).status, "done");
    assert.deepEqual(calls.at(-1).params.idea, stored);
    assert.equal(calls.length, 4);
  } finally {
    globalThis.fetch = originalFetch;
  }
}
testStrategyApprovalContract().then(() => {
  console.log("agent date lock and strategy approval contract tests passed");
}).catch(error => { console.error(error); process.exitCode = 1; });
