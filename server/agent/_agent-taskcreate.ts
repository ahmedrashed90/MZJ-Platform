import { createHash } from "node:crypto";
import { getSql } from "../_db.js";
import { notifyAgent } from "./_agent-notify.js";
import { strategyRead } from "./_agent-strategy-client.js";
import { assignTask, callIntegration } from "../strategy-assignments.js";
import { ensureProposalSchema, normalizePayload } from "./_agent-proposals.js";
import { buildPrefill, type PrefillInput, type SizeSlot } from "../../shared/assignment-prefill.js";
import {
  assignmentSizeMix, clientKeyFor, deliveryModeFor, emptyCfg, groupedName, ideaBriefTexts, ideaMissing, nowInRiyadh, placementPayload, validAssignmentDate,
  type Car, type Executor, type Format, type IdeaAssignFields, type PlanDraft, type TaskType,
} from "../../shared/assignment-flow.js";

/**
 * Server-side creation of the month's 4 tasks (+ the agenda and the campaign) AFTER the owner approved the manager's draft.
 *
 * - The approved draft is frozen into the proposal at submit time («snapshot»): what is created is exactly what the owner approved.
 * - Dates are copied from the snapshot and never adjusted (the same rule as the pre-fill of «إنشاء التكليفات»).
 * - It uses the SAME pure rules and the SAME creation function as the «إنشاء التكليفات» screen (shared/assignment-flow, assignTask).
 * - One task per call (resumable). Before the first task, ALL four are checked; if anything is missing (executor, size, task type,
 *   unconfirmed cars...) nothing is created and the exact list is returned.
 * - The request key is deterministic per task, so a retry can never duplicate a task.
 */
export type SnapshotTask = { block: string; name: string; category: string; input: PrefillInput };
export type TaskDraftSnapshot = { year: number; month: number; tasks: SnapshotTask[]; done: { block: string; taskNo: string }[] };

type PreviewRow = { code: string | null; title: string | null; kind: string; executor: string; executorDelivery: string; naji: string; najiDate: string | null; missing: boolean };
type PreviewTask = { block: string; name: string; rows: PreviewRow[] };
type PreviewDraft = { perTask: { block: string; rows: { publishOn: string; fundOn: string | null; sizeSlot: string | null }[] }[]; report: { groups: { number: number; category: string }[] } };

/** Pure: the frozen form of the draft the owner is shown (same mapping as the «افتح في إنشاء التكليفات» button). */
export function buildSnapshot(preview: { tasks: PreviewTask[]; draft?: PreviewDraft }, year: number, month: number): TaskDraftSnapshot {
  const draft = preview.draft;
  if (!draft) throw new Error("لا توجد مسودة تواريخ لهذا الشهر");
  const tasks: SnapshotTask[] = preview.tasks.map((task, index) => {
    const perTask = draft.perTask.find((p) => p.block === task.block);
    const group = draft.report.groups.find((g) => g.number === index + 1);
    if (!perTask || !group) throw new Error(`مسودة ${task.name} ناقصة`);
    const rows = task.rows.map((row, i) => ({ row, d: perTask.rows[i] })).filter((x) => x.row.code && !x.row.missing && x.d);
    return {
      block: task.block, name: task.name, category: group.category,
      input: {
        year, month, block: task.block, category: group.category,
        rows: rows.map(({ row, d }) => ({ code: row.code as string, title: row.title || "", kind: row.kind, executor: row.executor, executorDelivery: row.executorDelivery, naji: row.naji, najiDate: row.najiDate, sizeSlot: d.sizeSlot as SizeSlot | null, publishOn: d.publishOn, fundOn: d.fundOn })),
      },
    };
  });
  return { year, month, tasks, done: [] };
}

/** Deterministic request key (UUID-shaped) for one task of one approved draft. */
export function requestKeyFor(ref: string, block: string) {
  const h = createHash("sha256").update(`taskdraft:${ref}:${block}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

type Env = { executors: Executor[]; formats: Format[]; types: TaskType[]; drafts: PlanDraft[] };

async function loadEnv(): Promise<Env> {
  const [ex, cat, pd] = await Promise.all([
    callIntegration("executors", "GET", "read", {}), callIntegration("catalog", "GET", "read", {}), callIntegration("plan-drafts", "GET", "read", {}),
  ]);
  for (const r of [ex, cat, pd]) if (r.status >= 300) throw new Error(r.body?.error || "تعذر قراءة بيانات الربط مع الاستراتيجية");
  return { executors: ex.body.executors || [], types: cat.body.taskTypes || [], formats: cat.body.formats || [], drafts: pd.body.drafts || [] };
}

async function loadIdea(code: string): Promise<IdeaAssignFields> {
  const r = (await strategyRead("idea_detail", { code })) as { ok?: boolean; idea?: IdeaAssignFields; error?: string };
  if (!r.idea) throw new Error(`تعذر فتح الفكرة ${code}: ${r.error || ""}`);
  return r.idea;
}

export type TaskPlanBuilt = {
  problems: string[];
  body?: Record<string, unknown>;
  names?: { task: string };
};

/** Pure given its inputs: builds (and validates) the `assign` payload of one task. Never changes a date. */
export async function buildAssignment(args: { ref: string; task: SnapshotTask; env: Env; ideas: Map<string, IdeaAssignFields>; today: string }): Promise<TaskPlanBuilt> {
  const { ref, task, env, ideas, today } = args;
  const problems: string[] = [];
  const pre = buildPrefill(task.input, { executors: env.executors, formats: env.formats, drafts: env.drafts, types: env.types, today });
  problems.push(...pre.warnings);
  const codes = pre.codes;
  const typeOk = env.types.some((t) => t.id === pre.typeId);
  if (!typeOk) problems.push(`${task.name}: نوع التاسك غير محدد تلقائيًا (لا يوجد نوع واحد مطابق للتصنيف)`);
  const byCode = new Map(codes.map((c) => [c, ideas.get(c)]));
  for (const code of codes) {
    const d = byCode.get(code);
    if (!d) { problems.push(`الفكرة ${code} غير متاحة`); continue; }
    const missing = ideaMissing({ cfg: pre.cfgs[code] || emptyCfg(today), idea: { code, title: d.title, kind: d.kind, marketingCategory: d.marketingCategory }, executors: env.executors, formats: env.formats, drafts: env.drafts, stock: [], today, confirmed: Boolean(d.creativeApprovedAt) });
    for (const m of missing) problems.push(`${d.title}: ${m}`);
  }
  const mix = assignmentSizeMix({ codes, cfgs: pre.cfgs, ideas: byCode as Map<string, { kind?: string }>, formats: env.formats });
  problems.push(...mix.problems.map((m) => `${task.name}: توزيع المقاسات: ${m}`));
  if (problems.length) return { problems };

  const requestKey = requestKeyFor(ref, task.block);
  const items: Record<string, unknown>[] = [];
  const placements: unknown[] = [];
  const links: Record<string, unknown>[] = [];
  for (const code of codes) {
    const d = byCode.get(code)!; const c = pre.cfgs[code];
    const cars = (d.approvedVehicles || []) as Car[];
    const texts = ideaBriefTexts(d, cars);
    const rows = c.rows.map((r) => {
      const [userId, departmentId] = r.assignee.split("|");
      const person = env.executors.find((x) => x.user_id === userId && x.department_id === departmentId);
      if (!person || !validAssignmentDate(person, r.dueOn, today)) throw new Error(`منفذ أو تاريخ تسليم غير صحيح في الفكرة: ${d.title}`);
      return { person, dueOn: r.dueOn, assignee: r.assignee };
    });
    const made: { clientKey: string; mode: string; dueOn: string }[] = [];
    for (const r of rows) {
      const clientKey = await clientKeyFor(requestKey, code, r.assignee);
      const mode = deliveryModeFor(r.person);
      made.push({ clientKey, mode, dueOn: r.dueOn });
      items.push({ clientKey, ideaCode: code, departmentId: r.person.department_id, assigneeId: r.person.user_id, deliveryMode: mode, mediaKind: d.kind === "video" ? "video" : "image", ideaName: d.title,
        idea: texts.idea, explanation: texts.explanation, creativeTreatment: texts.creativeTreatment, dueOn: r.dueOn, formatIds: c.formatIds });
    }
    const primary = made.find((m) => m.mode === "files") || made[0];
    links.push({ code, clientKey: primary.clientKey, executorName: rows.map((r) => r.person.full_name).join("، "),
      newDueDate: made.find((m) => m.mode === "files" && m.dueOn)?.dueOn || made.find((m) => m.dueOn)?.dueOn || "" });
    const pl = placementPayload(env.drafts, { code, title: d.title, marketingCategory: d.marketingCategory }, c.placement, today);
    if (pl) placements.push(...pl);
  }
  if (items.length > 100) return { problems: [`${task.name}: التاسك الواحد يدعم 100 مطلوب كحد أقصى`] };
  const category = String(byCode.get(codes[0])?.marketingCategory || task.category);
  const name = groupedName(category, codes.map((c) => byCode.get(c)?.title || c));
  return {
    problems: [], names: { task: name },
    body: { action: "assign", requestKey, typeId: pre.typeId, name, source: { planId: "mzj-2026-launch-cycle-01", ideaCodes: codes }, items, ...(placements.length ? { placements } : {}), links },
  };
}

type Row = { id: string; status: string; target_ref: string | null; payload: unknown };

async function loadProposal(id: string) {
  await ensureProposalSchema();
  const sql = getSql();
  const [row] = await sql<Row[]>`select id::text, status, target_ref, payload from marketing.agent_proposals where id=${id}::uuid`;
  if (!row) throw new Error("الاقتراح غير موجود");
  const payload = normalizePayload(row.payload) as { taskDraft?: TaskDraftSnapshot } | null;
  if (!payload?.taskDraft) throw new Error("هذا الاقتراح ليس مسودة تكليفات");
  return { row, snapshot: payload.taskDraft };
}

export type StepResult =
  | { ok: true; finished: boolean; created?: { block: string; name: string; taskNo: string }; done: number; total: number; note: string }
  | { ok: false; problems: string[]; done: number; total: number };

/** Creates the next task of an APPROVED draft. Safe to call again after a failure or a lost connection. */
export async function createNextTask(proposalId: string): Promise<StepResult> {
  const { row, snapshot } = await loadProposal(proposalId);
  if (row.status !== "approved") throw new Error("لازم توافق على المسودة أولًا");
  const total = snapshot.tasks.length;
  // The request keys are per APPROVED PROPOSAL (not per month): a retry of this approval stays idempotent, but approving a NEW draft for a month
  // whose tasks were deleted must create new tasks. A month-only key made the marketing system replay the deleted tasks' used reservations
  // («existed») and report «created» while creating nothing.
  const ref = `${row.target_ref || `taskdraft:${snapshot.year}-${snapshot.month}`}:${row.id}`;
  const pending = snapshot.tasks.filter((t) => !snapshot.done.some((d) => d.block === t.block));
  if (!pending.length) return finish(proposalId, snapshot);
  const today = nowInRiyadh();
  const env = await loadEnv();
  // Pre-flight: on the first call every pending task is checked before anything is created, so nothing is left half-done.
  const toCheck = snapshot.done.length ? [pending[0]] : pending;
  const ideas = new Map<string, IdeaAssignFields>();
  const problems: string[] = [];
  for (const task of toCheck) {
    for (const r of task.input.rows) if (!ideas.has(r.code)) { try { ideas.set(r.code, await loadIdea(r.code)); } catch (e) { problems.push(e instanceof Error ? e.message : String(e)); } }
  }
  for (const task of toCheck) {
    const built = await buildAssignment({ ref, task, env, ideas, today });
    problems.push(...built.problems);
  }
  if (problems.length) return { ok: false, problems: [...new Set(problems)], done: snapshot.done.length, total };

  const task = pending[0];
  const built = await buildAssignment({ ref, task, env, ideas, today });
  if (built.problems.length || !built.body) return { ok: false, problems: built.problems, done: snapshot.done.length, total };
  const result = await assignTask(built.body);
  if (result.status >= 300 || result.body?.ok === false) return { ok: false, problems: [String(result.body?.error || "تعذر إنشاء التاسك")], done: snapshot.done.length, total };
  if (result.body?.linkWarning) return { ok: false, problems: [String(result.body.linkWarning)], done: snapshot.done.length, total };
  const taskNo = String(result.body?.taskNo ?? "");
  const next: TaskDraftSnapshot = { ...snapshot, done: [...snapshot.done, { block: task.block, taskNo }] };
  const sql = getSql();
  await sql`update marketing.agent_proposals set payload=${JSON.stringify({ taskDraft: next })}::text::jsonb where id=${proposalId}::uuid`;
  if (next.done.length === total) return { ...(await finish(proposalId, next)), created: { block: task.block, name: built.names?.task || task.name, taskNo } } as StepResult;
  return { ok: true, finished: false, created: { block: task.block, name: built.names?.task || task.name, taskNo }, done: next.done.length, total, note: `تم إنشاء ${built.names?.task || task.name}` };
}

async function finish(proposalId: string, snapshot: TaskDraftSnapshot): Promise<StepResult> {
  const sql = getSql();
  const note = `تم إنشاء ${snapshot.done.length} تاسكات (${snapshot.done.map((d) => d.taskNo).filter(Boolean).join("، ")}) مع الأجندة والحملة`;
  await sql`update marketing.agent_proposals set status='done', decision_note=${note.slice(0, 500)} where id=${proposalId}::uuid and status='approved'`;
  // Best-effort: tell the owner the agenda draft is ready and queue the platform-fit proposal (applied by his click).
  await notifyAgent({
    eventType: "agent_taskcreate_done", title: `تم إنشاء تاسكات شهر ${snapshot.month} ${snapshot.year}`,
    body: "تم إنشاء التاسكات والأجندة والحملة. المدير يختار المنصات وأنواع النشر ويرسل الأجندة للمراجعة تلقائيًا؛ لو وقف في خطوة يظهر اقتراح المنصات في صندوق الموافقات لتطبقه.",
    severity: "info", entityType: "agent_taskdraft", entityId: proposalId, dedupeScope: "agent-taskcreate", dedupeId: proposalId, metadata: { year: snapshot.year, month: snapshot.month },
  });
  try { const { watchPlatformFit } = await import("./_agent-platformfit-run.js"); await watchPlatformFit(); } catch (error) { console.warn("Platform fit after create failed", error instanceof Error ? error.message : error); }
  return { ok: true, finished: true, done: snapshot.done.length, total: snapshot.tasks.length, note };
}
