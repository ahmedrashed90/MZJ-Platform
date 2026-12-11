import { getSql } from "../_db.js";
import type { SessionUser } from "../_auth.js";
import { saveAgentLineCopy } from "../marketing/workflow.js";
import { agentConfig } from "./_agent-config.js";
import { writeAudit } from "./_agent-audit.js";
import { getKnowledge } from "./_agent-knowledge.js";
import { createProposal, ensureProposalSchema, normalizePayload } from "./_agent-proposals.js";
import { groupOfCode, GROUP_LABEL, type FitGroup } from "./_agent-platformfit.js";
import { CAPTION_RULES, GROUP_RULE_TEXT, captionSystemPrompt, parseCaptionReply, validateCaption, type CaptionDraft } from "./_agent-caption-rules.js";

/**
 * Phase: captions. For an agenda that came from an approved strategy draft, writes caption + hashtags for every upcoming post that has none,
 * and adds ONE «اقتراح كابشن» per agenda to the approvals inbox. Approving it saves them through the same «حفظ الكابشن والهاشتاج» path
 * the owner uses by hand (before files are delivered). It never touches dates, files, schedules or publishing, skips posts that already have
 * a caption, and every draft passes the code rules first (length, hashtags, contact line, no prices/claims).
 */
type Sql = ReturnType<typeof getSql>;
export type CaptionLine = { lineId: string; planId: string; planName: string; version: number; ideaName: string; brief: string; group: FitGroup; platform: string; postType: string; mediaKind: string };
export type CaptionPlanItem = { lineId: string; platform: string; postType: string; ideaName: string; caption: string; hashtags: string };

const WINDOW_DAYS = 14, MAX_LINES_PER_RUN = 60, IDEAS_PER_CALL = 6, RETRY_AFTER_HOURS = 6, REJECT_COOLDOWN_HOURS = 24;
export const captionRef = (planId: string) => `captions:${planId}`;

export async function linesNeedingCaptions(sql: Sql, today: string): Promise<CaptionLine[]> {
  const rows = await sql<any[]>`
    select l.id::text as line_id, p.id::text as plan_id, p.name as plan_name, l.version, i.idea_name, left(coalesce(i.idea,''),1500) as brief,
           pf.code as platform_code, pf.name as platform_name, pt.name as post_type, i.media_kind
    from marketing.work_plan_items l
    join marketing.work_plans p on p.id=l.plan_id
    join marketing.work_items i on i.id=l.product_id
    join marketing.platform_post_types pt on pt.id=l.post_type_id
    join marketing.platforms pf on pf.id=pt.platform_id
    where p.kind='agenda' and p.is_deleted=false and l.is_deleted=false
      and p.review_status='publishing'
      and exists (select 1 from marketing.strategy_plan_drafts d where d.work_plan_id=p.id)
      and btrim(coalesce(l.caption,''))='' and btrim(coalesce(l.hashtags,''))=''
      and l.scheduled_on >= ${today}::date and l.scheduled_on <= (${today}::date + ${WINDOW_DAYS})
      and not exists (select 1 from marketing.work_publish_targets target join marketing.publish_schedule s on s.id=target.schedule_id where target.line_id=l.id and s.status<>'cancelled')
    order by l.scheduled_on, i.idea_name limit ${MAX_LINES_PER_RUN}`;
  const out: CaptionLine[] = [];
  for (const r of rows) {
    const group = groupOfCode(r.platform_code);
    if (!group) continue;
    out.push({ lineId: r.line_id, planId: r.plan_id, planName: r.plan_name, version: Number(r.version), ideaName: r.idea_name, brief: r.brief, group, platform: r.platform_name, postType: r.post_type, mediaKind: r.media_kind });
  }
  return out;
}

async function askClaude(system: string, user: string): Promise<{ text: string; inputTokens: number; outputTokens: number }> {
  const cfg = agentConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": cfg.anthropicKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: cfg.model, max_tokens: 6000, system, messages: [{ role: "user", content: user }] }),
      signal: controller.signal,
    });
    const payload: any = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`Claude API ${response.status}: ${String(payload?.error?.message || "").slice(0, 200)}`);
    const text = (Array.isArray(payload?.content) ? payload.content : []).filter((b: any) => b.type === "text").map((b: any) => String(b.text || "")).join("\n");
    return { text, inputTokens: Number(payload?.usage?.input_tokens || 0), outputTokens: Number(payload?.usage?.output_tokens || 0) };
  } finally { clearTimeout(timer); }
}

function requestText(lines: CaptionLine[], problems: Map<string, string[]> = new Map()) {
  const ideas = new Map<string, CaptionLine[]>();
  for (const l of lines) ideas.set(`${l.planId}|${l.ideaName}`, [...(ideas.get(`${l.planId}|${l.ideaName}`) || []), l]);
  return JSON.stringify([...ideas.values()].map((group) => ({
    idea: group[0].ideaName, brief: group[0].brief,
    targets: group.map((l) => ({ id: l.lineId, platform: `${GROUP_LABEL[l.group]} · ${l.postType}`, rule: GROUP_RULE_TEXT[l.group], limit: CAPTION_RULES[l.group].max, ...(problems.has(l.lineId) ? { fix: problems.get(l.lineId) } : {}) })),
  })), null, 1);
}

export type GeneratedCaptions = { ok: CaptionPlanItem[]; invalid: { lineId: string; problems: string[] }[]; inputTokens: number; outputTokens: number };

/** Drafts captions for the given lines (batched by idea), validates every draft with the code rules, retries the invalid ones once with the problems listed. */
export async function generateCaptions(lines: CaptionLine[], ask: typeof askClaude = askClaude): Promise<GeneratedCaptions> {
  const byId = new Map(lines.map((l) => [l.lineId, l]));
  const knowledge = (await getKnowledge("captions").catch(() => null))?.body || "";
  const system = captionSystemPrompt(knowledge);
  const accepted = new Map<string, CaptionPlanItem>(), problemsOf = new Map<string, string[]>();
  let inputTokens = 0, outputTokens = 0;
  const batches: CaptionLine[][] = [];
  const ideaKeys = [...new Set(lines.map((l) => `${l.planId}|${l.ideaName}`))];
  for (let i = 0; i < ideaKeys.length; i += IDEAS_PER_CALL) {
    const keys = new Set(ideaKeys.slice(i, i + IDEAS_PER_CALL));
    batches.push(lines.filter((l) => keys.has(`${l.planId}|${l.ideaName}`)));
  }
  async function run(batch: CaptionLine[], retry: boolean) {
    const reply = await ask(system, `اكتب كابشن وهاشتاج لكل هدف (id) من الأفكار التالية:\n${requestText(batch, retry ? problemsOf : undefined)}`);
    inputTokens += reply.inputTokens; outputTokens += reply.outputTokens;
    const drafts = new Map<string, CaptionDraft>(parseCaptionReply(reply.text).map((d) => [d.id, d]));
    for (const line of batch) {
      const draft = drafts.get(line.lineId);
      if (!draft) { problemsOf.set(line.lineId, ["لم يُكتب كابشن لهذا الهدف"]); continue; }
      const problems = validateCaption(line.group, draft.caption, draft.hashtags);
      if (problems.length) { problemsOf.set(line.lineId, problems); continue; }
      problemsOf.delete(line.lineId);
      accepted.set(line.lineId, { lineId: line.lineId, platform: line.platform, postType: line.postType, ideaName: line.ideaName, caption: draft.caption, hashtags: draft.hashtags });
    }
  }
  for (const batch of batches) await run(batch, false);
  const retryLines = lines.filter((l) => problemsOf.has(l.lineId));
  for (let i = 0; i < retryLines.length; i += 12) await run(retryLines.slice(i, i + 12), true);
  const invalid = lines.filter((l) => !accepted.has(l.lineId)).map((l) => ({ lineId: l.lineId, problems: problemsOf.get(l.lineId) || ["لم يُكتب"] }));
  void byId;
  return { ok: lines.filter((l) => accepted.has(l.lineId)).map((l) => accepted.get(l.lineId)!), invalid, inputTokens, outputTokens };
}

/** One attempt per RETRY_AFTER_HOURS (a failed attempt, e.g. no API balance, is not repeated every minute). */
async function recentlyTried(sql: Sql) {
  const [row] = await sql<{ n: string }[]>`select count(*)::text as n from marketing.agent_audit_log where tool='caption_watch' and created_at > now() - make_interval(hours => ${RETRY_AFTER_HOURS})`;
  return Number(row?.n || 0) > 0;
}

export async function watchCaptions(today: string, ask?: typeof askClaude) {
  const cfg = agentConfig();
  if (!cfg.configured) return { created: [] as string[], skipped: "no-api-key" };
  await ensureProposalSchema();
  const sql = getSql();
  const all = await linesNeedingCaptions(sql, today);
  const plans = [...new Set(all.map((l) => l.planId))];
  const eligible: string[] = [];
  for (const planId of plans) {
    const [busy] = await sql<{ n: string }[]>`select count(*)::text as n from marketing.agent_proposals where target_ref=${captionRef(planId)}
      and (status='pending' or (status='rejected' and decided_at > now() - make_interval(hours => ${REJECT_COOLDOWN_HOURS})))`;
    if (Number(busy.n) === 0) eligible.push(planId);
  }
  if (!eligible.length) return { created: [], skipped: "nothing-to-do" };
  if (await recentlyTried(sql)) return { created: [], skipped: "throttled" };
  const created: string[] = [];
  for (const planId of eligible) {
    const lines = all.filter((l) => l.planId === planId);
    try {
      const result = await generateCaptions(lines, ask);
      await writeAudit({ requestedBy: null, agentUserId: cfg.agentUserId || null, kind: "tool", tool: "caption_watch", mode: cfg.mode, input: { planId, lines: lines.length }, resultSummary: `ok ${result.ok.length}, invalid ${result.invalid.length}`, inputTokens: result.inputTokens, outputTokens: result.outputTokens });
      if (!result.ok.length) continue;
      const skippedNote = result.invalid.length ? ` (${result.invalid.length} لم يجتز القواعد فتُرك لك يدويًا)` : "";
      await createProposal({
        kind: "caption_suggestion", target_ref: captionRef(planId), title: `كابشنات «${lines[0].planName}» — ${result.ok.length} منشور`,
        body: `كتب المدير كابشن وهاشتاج لـ ${result.ok.length} منشور قادم بلا كابشن، وكلها اجتازت قواعد الطول والهاشتاج والتواصل وخلوّها من الأسعار والادعاءات${skippedNote}. الموافقة تحفظها في «تجهيز النشر» ولا تغيّر أي تاريخ ولا ملف.`,
        captionPlan: { planId, items: result.ok },
      });
      created.push(lines[0].planName);
    } catch (error) {
      await writeAudit({ requestedBy: null, agentUserId: cfg.agentUserId || null, kind: "error", tool: "caption_watch", mode: cfg.mode, input: { planId }, resultSummary: (error instanceof Error ? error.message : "فشل").slice(0, 300), ok: false });
      break; // an API failure (e.g. no balance) stops this run; the 6-hour throttle prevents a retry loop
    }
  }
  return { created, skipped: null as string | null };
}

export async function applyCaptions(proposalId: string, user: SessionUser) {
  await ensureProposalSchema();
  const sql = getSql();
  const [proposal] = await sql<{ id: string; status: string; kind: string; payload: unknown }[]>`select id::text,status,kind,payload from marketing.agent_proposals where id=${proposalId}::uuid`;
  if (!proposal || proposal.kind !== "caption_suggestion") throw new Error("الاقتراح غير موجود");
  if (!["pending", "approved"].includes(proposal.status)) throw new Error("تم البت في هذا الاقتراح");
  const plan = normalizePayload(proposal.payload)?.captionPlan as { planId: string; items: CaptionPlanItem[] } | undefined;
  if (!plan?.planId || !Array.isArray(plan.items)) throw new Error("الاقتراح لا يحمل كابشنات");
  const applied: string[] = [], skipped: string[] = [], failed: string[] = [];
  for (const item of plan.items) {
    const [line] = await sql<{ version: number; caption: string; hashtags: string; plan_id: string }[]>`select version,coalesce(caption,'') as caption,coalesce(hashtags,'') as hashtags,plan_id::text from marketing.work_plan_items where id=${item.lineId}::uuid and is_deleted=false`;
    if (!line || line.plan_id !== plan.planId) { failed.push(`${item.ideaName} · ${item.platform}: المنشور لم يعد موجودًا`); continue; }
    // Never overwrite what the owner already wrote by hand.
    if (line.caption.trim() || line.hashtags.trim()) { skipped.push(`${item.ideaName} · ${item.platform}`); continue; }
    try {
      await saveAgentLineCopy(sql, user, { lineId: item.lineId, caption: item.caption, hashtags: item.hashtags, version: line.version });
      applied.push(item.lineId);
    } catch (error) { failed.push(`${item.ideaName} · ${item.platform}: ${error instanceof Error ? error.message : "تعذر الحفظ"}`); }
  }
  const note = `حُفظ كابشن ${applied.length} منشور${skipped.length ? `، وتُرك ${skipped.length} لأن له كابشن` : ""}${failed.length ? `، وتعذر ${failed.length}` : ""}. لم يتغير أي تاريخ.`;
  if (!failed.length) await sql`update marketing.agent_proposals set status='done', decided_by=${user.id}::uuid, decided_at=now(), decision_note=${note} where id=${proposalId}::uuid`;
  return { applied: applied.length, skipped: skipped.length, failed, note };
}
