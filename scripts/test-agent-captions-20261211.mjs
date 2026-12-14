import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import ts from "typescript";

/** Tiny TS loader: transpiles real source files to CommonJS; database/network modules are replaced by stubs. */
function loader(stubs) {
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const module = { exports: {} };
    cache.set(file, module);
    const req = (id) => {
      const key = path.basename(id).replace(/\.(js|ts)$/, "");
      if (stubs[key]) return stubs[key];
      if (id.startsWith(".")) {
        const target = path.resolve(path.dirname(file), id).replace(/\.js$/, ".ts");
        return load(target);
      }
      throw new Error(`unexpected import ${id} from ${file}`);
    };
    new Function("require", "exports", "module", code)(req, module.exports, module);
    return module.exports;
  }
  return load;
}

const calls = { audit: [], proposals: [], saves: [] };
const stubs = {
  _db: { getSql: () => { throw new Error("no db in this test"); } },
  workflow: { saveAgentLineCopy: async (...a) => { calls.saves.push(a); } },
  _agent_config: {},
  _agent_audit: { writeAudit: async (e) => { calls.audit.push(e); } },
  "_agent-config": { agentConfig: () => ({ configured: true, anthropicKey: "x", model: "m", agentUserId: "", mode: "readonly" }) },
  "_agent-audit": { writeAudit: async (e) => { calls.audit.push(e); } },
  "_agent-knowledge": { getKnowledge: async () => ({ body: "قالب المالك" }) },
  "_agent-proposals": { createProposal: async (i) => { calls.proposals.push(i); return { id: "p1" }; }, ensureProposalSchema: async () => {}, normalizePayload: () => null },
};
const load = loader(stubs);
const rules = load("server/agent/_agent-caption-rules.ts");
const caps = load("server/agent/_agent-captions.ts");

const CONTACT = rules.CONTACT_LINE;
const good = (extra = "") => `🚗 سؤال يهمك قبل الشراء\nنشرح لك الفرق بين الفئات بوضوح${extra}\nتواصل معنا وقت ما تحب\n${CONTACT}`;

// --- rules ---
assert.deepEqual(rules.validateCaption("instagram", good(), "#MZJ #تاريخ_تثق_به #سيارات_السعودية #مواصفات"), []);
assert.ok(rules.validateCaption("instagram", good(), "#تاريخ_تثق_به #سيارات_السعودية #مواصفات").some((p) => /#MZJ/.test(p)));
assert.ok(rules.validateCaption("instagram", "🚗 بدون تواصل", "#MZJ #أ #ب").some((p) => /التواصل/.test(p)));
assert.ok(rules.validateCaption("instagram", good(" بسعر 85,000 ريال"), "#MZJ #أ #ب").some((p) => /سعرًا/.test(p)));
assert.ok(rules.validateCaption("instagram", good(" وهي أرخص سيارة"), "#MZJ #أ #ب").some((p) => /ادعاء/.test(p)));
assert.ok(rules.validateCaption("linkedin", good(), "#MZJ #أ #ب").some((p) => /إيموجي/.test(p)), "LinkedIn has no emoji");
assert.ok(rules.validateCaption("linkedin", `نشرح الفرق بين الفئات بوضوح\n${CONTACT}`, "#MZJ #تاريخ_تثق_به #سيارات_السعودية").some((p) => /إيموجي/.test(p)), "the phone emoji is not allowed on LinkedIn either");
assert.deepEqual(rules.validateCaption("linkedin", `نشرح الفرق بين الفئات بوضوح\n920014635 | mzjcars.com`, "#MZJ #تاريخ_تثق_به #سيارات_السعودية"), []);
assert.ok(rules.validateCaption("tiktok", good(), "#MZJ #أ").some((p) => /3/.test(p)), "TikTok needs exactly three hashtags");
assert.deepEqual(rules.validateCaption("tiktok", good(), "#MZJ #ترند #سيارات"), []);
assert.deepEqual(rules.validateCaption("google", `سطر أول\nسطر ثان\n${CONTACT}`, "#MZJ #سيارات_السعودية"), []);
assert.ok(rules.validateCaption("google", `سطر\n${CONTACT}`, "#MZJ #آخر").length > 0);
// Snapchat: 160 in total, no website.
assert.ok(rules.validateCaption("snapchat", good(), "#MZJ #أ").some((p) => /الموقع/.test(p)));
assert.deepEqual(rules.validateCaption("snapchat", "🚗 اعرف الفرق بين الفئات قبل ما تختار", "#MZJ #سيارات_السعودية"), []);
assert.ok(rules.validateCaption("snapchat", "ن".repeat(150), "#MZJ #سيارات_السعودية").some((p) => /160/.test(p)));
// X: the site counts as 23 characters.
assert.equal(rules.countedLength("x", `ا${rules.CONTACT_SITE}`, ""), 1 + 23);
const longX = "ك".repeat(235) + `\n${CONTACT}`;
assert.ok(rules.validateCaption("x", longX, "#MZJ #أ").some((p) => /280/.test(p)));
assert.deepEqual(rules.validateCaption("x", `🚗 فرق الفئات\n${CONTACT}`, "#MZJ #سيارات_السعودية"), []);
assert.ok(rules.validateCaption("instagram", good(), "MZJ #أ #ب").some((p) => /صيغة/.test(p)));
// reply parsing tolerates a code fence and prose
assert.equal(rules.parseCaptionReply('هذه النتيجة:\n```json\n[{"id":"a","caption":"x","hashtags":"#MZJ  #a"}]\n```').length, 1);
assert.equal(rules.parseCaptionReply("لا يوجد").length, 0);
assert.equal(rules.parseCaptionReply('[{"id":"a","caption":"x","hashtags":"#MZJ  #a"}]')[0].hashtags, "#MZJ #a");

// --- generation flow with a fake model ---
const line = (id, group, idea = "فكرة 1") => ({ lineId: id, planId: "plan1", planName: "أجندة 3", version: 1, ideaName: idea, brief: "شرح الفئات", group, platform: group, postType: "ريل", mediaKind: "video" });
const lines = [line("l1", "instagram"), line("l2", "tiktok"), line("l3", "x"), line("l4", "linkedin")];
let asked = 0;
const fake = async (_system, user) => {
  asked += 1;
  // First call: l1 good, l2 has only two hashtags (invalid), l3 too long (invalid), l4 uses an emoji (invalid); second call fixes l2 and l3 but not l4.
  const retry = /"fix"/.test(user);
  const rows = retry
    ? [{ id: "l2", caption: good(), hashtags: "#MZJ #ترند #سيارات" }, { id: "l3", caption: `🚗 فرق الفئات\n${CONTACT}`, hashtags: "#MZJ #سيارات_السعودية" }, { id: "l4", caption: good(), hashtags: "#MZJ #أ #ب" }]
    : [{ id: "l1", caption: good(), hashtags: "#MZJ #تاريخ_تثق_به #سيارات_السعودية" }, { id: "l2", caption: good(), hashtags: "#MZJ #أ" }, { id: "l3", caption: "ك".repeat(300), hashtags: "#MZJ #أ" }, { id: "l4", caption: good(), hashtags: "#MZJ #أ #ب" }];
  return { text: JSON.stringify(rows), inputTokens: 100, outputTokens: 50 };
};
const result = await caps.generateCaptions(lines, fake);
assert.equal(asked, 2, "one batch call plus one retry call");
assert.deepEqual(result.ok.map((i) => i.lineId).sort(), ["l1", "l2", "l3"]);
assert.deepEqual(result.invalid.map((i) => i.lineId), ["l4"], "a draft that still breaks a rule never reaches the inbox");
assert.match(result.invalid[0].problems.join(" "), /إيموجي/);
assert.equal(result.inputTokens, 200);

// --- static guards ---
const src = fs.readFileSync("server/agent/_agent-captions.ts", "utf8");
assert.match(src, /btrim\(coalesce\(l\.caption,''\)\)=''/, "only posts without a caption");
assert.match(src, /strategy_plan_drafts d where d\.work_plan_id=p\.id/, "only agendas that came from an approved strategy draft");
assert.match(src, /not exists \(select 1 from marketing\.work_publish_targets/, "never posts that are already prepared");
assert.match(src, /Never overwrite what the owner already wrote/);
assert.doesNotMatch(src, /scheduled_on\s*=|update marketing\.work_plan_items|publish_date\s*=/, "never changes dates or writes lines itself");
assert.match(src, /saveAgentLineCopy/, "saves through the same path as the manual save button");
const idx = fs.readFileSync("server/agent/index.ts", "utf8");
assert.match(idx, /captions_apply/);
assert.match(idx, /a === "captions_apply"/, "approving captions needs the decide permission");
assert.match(fs.readFileSync("server/agent/_agent-alerts.ts", "utf8"), /watchCaptions\(day\)/);
assert.match(fs.readFileSync("server/marketing/workflow.ts", "utf8"), /export async function saveAgentLineCopy/);
assert.match(fs.readFileSync("src/marketing/agent/AgentPage.tsx", "utf8"), /captions_apply/);
console.log("agent captions test passed");
