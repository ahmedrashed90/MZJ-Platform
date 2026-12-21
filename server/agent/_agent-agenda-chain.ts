import { getSql } from "../_db.js";
import type { SessionUser } from "../_auth.js";
import { submitAgentAgendaDraft } from "../marketing/workflow.js";
import { ensureProposalSchema, normalizePayload } from "./_agent-proposals.js";
import { applyPlatformFit, fitRef, watchPlatformFit } from "./_agent-platformfit-run.js";
import { notifyAgent } from "./_agent-notify.js";
import type { TaskDraftSnapshot } from "./_agent-taskcreate.js";

/**
 * After the owner approved the month draft and the manager created the tasks, agenda and campaign, this finishes the mechanical part for the AGENDA:
 *   1) applies the platform suggestion (the rule-based one from the skill)   2) checks every publish date still equals the approved draft
 *   3) sends the agenda for review («إرسال للمراجعة»).
 * It never edits a date, never approves, never schedules. The campaign draft is left untouched. Any problem stops the chain and says why.
 * The owner's approval of the month draft is the authorization; the final agenda approval stays with the owner.
 */
type Sql = ReturnType<typeof getSql>;
export type ChainResult = { ok: boolean; steps: string[]; problems: string[]; planNo?: string };

/** Pure: the dates the owner approved (idea code -> publish day) against what the draft entries hold now. */
export function datesDrift(snapshot: TaskDraftSnapshot, entries: { idea_code: string; day: string }[]) {
  const approved = new Map<string, string>();
  for (const task of snapshot.tasks) for (const row of task.input.rows) approved.set(row.code, row.publishOn);
  const drift: string[] = [];
  for (const entry of entries) {
    const want = approved.get(entry.idea_code);
    if (want && want !== entry.day) drift.push(`${entry.idea_code}: المعتمد ${want} والمسودة ${entry.day}`);
  }
  const missing = [...approved.keys()].filter((code) => !entries.some((e) => e.idea_code === code));
  return { drift, missing };
}

export async function runAgendaChain(proposalId: string, user: SessionUser): Promise<ChainResult> {
  await ensureProposalSchema();
  const sql: Sql = getSql();
  const steps: string[] = [];
  const stop = (problem: string): ChainResult => ({ ok: false, steps, problems: [problem] });
  const [proposal] = await sql<{ status: string; payload: unknown }[]>`select status,payload from marketing.agent_proposals where id=${proposalId}::uuid`;
  const snapshot = (normalizePayload(proposal?.payload) as { taskDraft?: TaskDraftSnapshot } | null)?.taskDraft;
  if (!proposal || !snapshot) return stop("هذا الاقتراح ليس مسودة تكليفات");
  if (proposal.status !== "done" || snapshot.done.length !== snapshot.tasks.length) return stop("تاسكات الشهر لم تكتمل بعد");

  const agendaName = `أجندة شهر ${snapshot.month} ${snapshot.year}`;
  const [draft] = await sql<{ id: string; status: string; plan_no: string | null }[]>`select id::text,status,plan_no from marketing.strategy_plan_drafts where kind='agenda' and name=${agendaName} and status in ('draft','submitted') order by created_at desc limit 1`;
  if (!draft) return stop(`لم أجد مسودة «${agendaName}»`);
  if (draft.status === "submitted") return { ok: true, steps: ["الأجندة مرسلة للمراجعة بالفعل"], problems: [], planNo: draft.plan_no || undefined };

  const entriesOf = () => sql<{ idea_code: string; day: string; platforms: unknown }[]>`select idea_code,coalesce(scheduled_on,target_on)::text as day,platforms from marketing.strategy_plan_draft_entries where draft_id=${draft.id}::uuid`;
  const hasPlatforms = (e: { platforms: unknown }) => Array.isArray(e.platforms) && e.platforms.length > 0;

  let entries = await entriesOf();
  if (entries.some((e) => !hasPlatforms(e))) {
    await watchPlatformFit();
    const [fit] = await sql<{ id: string }[]>`select id::text from marketing.agent_proposals where kind='platform_suggestion' and target_ref=${fitRef(draft.id)} and status in ('pending','approved') order by created_at desc limit 1`;
    if (!fit) return stop("لا يوجد اقتراح منصات مفتوح لهذه الأجندة");
    const applied = await applyPlatformFit(fit.id, user);
    if (applied.failed.length) return stop(`تعذر تطبيق المنصات على ${applied.failed.length} فكرة: ${applied.failed.slice(0, 3).join(" · ")}`);
    steps.push(`طُبّقت المنصات على ${applied.applied} فكرة`);
    entries = await entriesOf();
  } else steps.push("المنصات مطبّقة من قبل");
  if (entries.some((e) => !hasPlatforms(e))) return stop("بقيت أفكار بدون منصات بعد التطبيق");

  const { drift, missing } = datesDrift(snapshot, entries);
  if (drift.length || missing.length) return stop(`توقفت قبل الإرسال لأن التواريخ لا تطابق المسودة المعتمدة: ${[...drift.slice(0, 3), ...missing.slice(0, 3).map((c) => `${c}: غير موجودة`)].join(" · ")}`);
  steps.push("تواريخ النشر مطابقة للمسودة المعتمدة");

  const sent = (await submitAgentAgendaDraft(sql, user, { draftId: draft.id })) as { planNo?: string; message?: string };
  steps.push(`أُرسلت الأجندة للمراجعة${sent.planNo ? ` (${sent.planNo})` : ""}`);
  await notifyAgent({
    eventType: "agent_agenda_submitted", title: `أجندة شهر ${snapshot.month} ${snapshot.year} بانتظار اعتمادك`,
    body: `أُرسلت للمراجعة${sent.planNo ? ` برقم ${sent.planNo}` : ""}. التواريخ كما اعتمدتها. الاعتماد النهائي لك.`,
    severity: "info", entityType: "agent_taskdraft", entityId: proposalId, dedupeScope: "agent-agenda-submit", dedupeId: draft.id, metadata: { year: snapshot.year, month: snapshot.month },
  });
  return { ok: true, steps, problems: [], planNo: sent.planNo };
}
