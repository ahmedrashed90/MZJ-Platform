import { notifyAgent } from "./_agent-notify.js";
import { getSql } from "../_db.js";
import { assertWriteAllowed } from "./_agent-date-guard.js";
import { sanitizeIdea } from "./_agent-idea.js";
import { strategyPushIdea } from "./_agent-strategy-client.js";
import { appendExperienceNote } from "./_agent-experience.js";

/**
 * Approvals inbox. The agent can only ADD a suggestion here; the owner approves / rejects / marks it done.
 * Nothing in this file touches any marketing business table, and no suggestion carries a date field.
 */
export const PROPOSAL_KINDS = ["review_note", "caption_suggestion", "overdue_alert", "platform_suggestion", "idea_suggestion", "stock_alert", "publish_fix", "experience_suggestion", "other"] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];
export type ProposalStatus = "pending" | "approved" | "rejected" | "done";

let ready: Promise<void> | null = null;
export function ensureProposalSchema() {
  if (!ready) {
    ready = (async () => {
      const sql = getSql();
      await sql.unsafe(`
        create table if not exists marketing.agent_proposals (
          id uuid primary key default gen_random_uuid(),
          created_at timestamptz not null default now(),
          kind text not null default 'other',
          title text not null,
          body text not null default '',
          target_ref text,
          status text not null default 'pending' check(status in ('pending','approved','rejected','done')),
          decided_by uuid,
          decided_at timestamptz,
          decision_note text
        );
        alter table marketing.agent_proposals add column if not exists payload jsonb;
        create index if not exists agent_proposals_status_created on marketing.agent_proposals(status, created_at desc);
      `);
    })().catch((error) => { ready = null; throw error; });
  }
  return ready;
}

export async function createProposal(input: Record<string, unknown>) {
  // An experience note is built only by the weekly rules code (never typed by the model): without that flag it is just a plain suggestion.
  const experienceNote = input.kind === "experience_suggestion" && input.__rulesBuilt === true && typeof input.experienceNote === "string" && input.experienceNote.trim() ? { text: input.experienceNote.trim().slice(0, 400) } : null;
  const kind = String(input.kind) === "experience_suggestion" && !experienceNote ? "other" : (PROPOSAL_KINDS as readonly string[]).includes(String(input.kind)) ? String(input.kind) : "other";
  const title = String(input.title ?? "").trim().slice(0, 160);
  const body = String(input.body ?? "").trim().slice(0, 2000);
  const targetRef = String(input.target_ref ?? "").trim().slice(0, 80) || null;
  if (!title) throw new Error("عنوان الاقتراح مطلوب");
  // Idea suggestions carry a structured idea so that approving it can add it to the strategy idea bank.
  const idea = kind === "idea_suggestion" ? sanitizeIdea(input.idea) : null;
  // A NEW idea must say which platform, publish type and size it is built for (older saved proposals are re-validated without this).
  if (idea && !idea.publishPlan?.length) throw new Error("الفكرة تحتاج publishPlan: المنصة ونوع النشر والمقاس (بالنسبة) لكل منصة بُنيت لها");
  if (idea) assertWriteAllowed({ action: "create_proposal", payload: idea });
  // Platform suggestions carry the rule-based plan (entry ids, codes and platform groups only: never a date).
  const platformPlan = kind === "platform_suggestion" && input.platformPlan && typeof input.platformPlan === "object" ? input.platformPlan : null;
  // A task-draft proposal carries the frozen draft (built by the rules code, never typed by the model) so approving it creates exactly that.
  const taskDraft = input.taskDraft && typeof input.taskDraft === "object" && input.__rulesBuilt === true ? input.taskDraft : null;
  // Caption suggestions carry the validated drafts (line ids and text only: never a date).
  const captionPlan = kind === "caption_suggestion" && input.captionPlan && typeof input.captionPlan === "object" ? input.captionPlan : null;
  // Publish fixes carry the found links / stuck posts (line and schedule ids, urls and labels only: never a date).
  const fixPlan = kind === "publish_fix" && input.fixPlan && typeof input.fixPlan === "object" ? input.fixPlan : null;
  if (fixPlan) assertWriteAllowed({ action: "create_proposal", payload: fixPlan });
  if (platformPlan) assertWriteAllowed({ action: "create_proposal", payload: platformPlan });
  if (captionPlan) assertWriteAllowed({ action: "create_proposal", payload: captionPlan });
  // Date lock: a suggestion may describe a problem in prose but can never carry a date field/value.
  assertWriteAllowed({ action: "create_proposal", payload: { kind, title, body, target_ref: targetRef } });
  await ensureProposalSchema();
  const sql = getSql();
  const [{ n }] = await sql<{ n: string }[]>`select count(*)::text as n from marketing.agent_proposals where status='pending'`;
  if (Number(n) >= 50) throw new Error("صندوق الموافقات ممتلئ (50 اقتراح معلّق). على المالك المراجعة أولًا");
  const [row] = await sql<{ id: string }[]>`
    insert into marketing.agent_proposals(kind,title,body,target_ref,payload) values(${kind},${title},${body},${targetRef},${idea ? JSON.stringify({ idea }) : experienceNote ? JSON.stringify({ experienceNote }) : platformPlan ? JSON.stringify({ platformPlan }) : captionPlan ? JSON.stringify({ captionPlan }) : fixPlan ? JSON.stringify({ fixPlan }) : taskDraft ? JSON.stringify({ taskDraft }) : null}::text::jsonb) returning id`;
  if (!taskDraft) {
    const label = kind === "idea_suggestion" ? "اقتراح فكرة جديدة" : kind === "platform_suggestion" ? "اقتراح منصات" : kind === "caption_suggestion" ? "اقتراح كابشن" : kind === "publish_fix" ? "إصلاح نشر" : kind === "experience_suggestion" ? "اقتراح خبرة جديدة" : "اقتراح جديد";
    await notifyAgent({ eventType: "agent_proposal_created", title: `${label}: ${title}`, body: "في صندوق الموافقات بانتظار قرارك.", severity: "info", entityType: "agent_proposal", entityId: row.id, dedupeScope: "agent-proposal", dedupeId: row.id, metadata: { kind } });
  }
  return { id: row.id, status: "pending" as const };
}

export async function pendingCount() {
  await ensureProposalSchema();
  const sql = getSql();
  const [row] = await sql<{ n: string }[]>`select count(*)::text as n from marketing.agent_proposals where status='pending'`;
  return Number(row?.n || 0);
}

/** Older rows were stored as a JSON string inside jsonb; unwrap them so payload.idea is always an object. */
export function normalizePayload(raw: unknown): { idea?: Record<string, unknown>; experienceNote?: { text: string }; platformPlan?: Record<string, unknown>; captionPlan?: Record<string, unknown>; fixPlan?: Record<string, unknown>; taskDraft?: unknown } | null {
  let value: unknown = raw;
  for (let i = 0; i < 2 && typeof value === "string"; i++) {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? (value as { idea?: Record<string, unknown>; experienceNote?: { text: string }; platformPlan?: Record<string, unknown>; captionPlan?: Record<string, unknown>; fixPlan?: Record<string, unknown>; taskDraft?: unknown }) : null;
}

export async function listProposals(status: string, limit = 60) {
  await ensureProposalSchema();
  const sql = getSql();
  const filter = ["pending", "approved", "rejected", "done"].includes(status) ? status : null;
  const rows = await sql<{ id: string; created_at: string; kind: string; title: string; body: string; target_ref: string | null; payload: unknown; status: ProposalStatus; decided_at: string | null; decision_note: string | null }[]>`
    select id,created_at,kind,title,body,target_ref,payload,status,decided_at,decision_note from marketing.agent_proposals
    where (${filter}::text is null or status=${filter}) order by (status='pending') desc, created_at desc limit ${Math.max(1, Math.min(200, limit))}`;
  return rows.map((row) => ({ ...row, payload: normalizePayload(row.payload) }));
}

const ALLOWED_DECISIONS: Record<string, { from: string[]; to: ProposalStatus }> = {
  approve: { from: ["pending"], to: "approved" },
  reject: { from: ["pending"], to: "rejected" },
  // "request changes": stored as rejected with the owner's note (no new status, so no schema change)
  changes: { from: ["pending"], to: "rejected" },
  done: { from: ["approved"], to: "done" },
  reopen: { from: ["rejected", "approved"], to: "pending" },
};

export async function decideProposal(id: string, decision: string, userId: string | null, note: string) {
  const rule = ALLOWED_DECISIONS[decision];
  if (!rule) throw new Error("قرار غير معروف");
  if (decision === "changes" && !note.trim()) throw new Error("اكتب التعديل المطلوب");
  const savedNote = decision === "changes" ? `طلب تعديل: ${note.trim()}` : note;
  await ensureProposalSchema();
  const sql = getSql();
  const rows = await sql<{ id: string; status: string }[]>`
    update marketing.agent_proposals set status=${rule.to}, decided_by=${userId}::uuid, decided_at=now(), decision_note=${savedNote.slice(0, 500) || null}
    where id=${id}::uuid and status = any(${rule.from}::text[]) returning id,status`;
  if (!rows.length) throw new Error("الاقتراح غير موجود أو حالته لا تسمح بهذا القرار");
  return rows[0];
}

/**
 * Approve one proposal. For an idea suggestion the approval ADDS the idea to the strategy idea bank first
 * (claim -> push -> done); if the push fails the proposal returns to "pending" and nothing changes.
 */
export async function approveProposal(id: string, userId: string | null) {
  await ensureProposalSchema();
  const sql = getSql();
  const claimed = await sql<{ id: string; kind: string; payload: { idea?: Record<string, unknown> } | null }[]>`
    update marketing.agent_proposals set status='approved', decided_by=${userId}::uuid, decided_at=now()
    where id=${id}::uuid and status='pending' returning id,kind,payload`;
  if (!claimed.length) throw new Error("الاقتراح غير موجود أو تم البت فيه");
  const row = claimed[0];
  if (row.kind === "experience_suggestion") {
    const text = normalizePayload(row.payload)?.experienceNote?.text;
    if (!text) return { status: "approved" as const, note: null as string | null, code: null as string | null };
    try {
      const out = await appendExperienceNote(text, userId);
      const note = out.added ? "أُضيفت الملاحظة إلى دليل الخبرة" : "الملاحظة موجودة في دليل الخبرة";
      await sql`update marketing.agent_proposals set status='done', decision_note=${note} where id=${id}::uuid`;
      return { status: "done" as const, note, code: null as string | null };
    } catch (error) {
      await sql`update marketing.agent_proposals set status='pending', decided_by=null, decided_at=null where id=${id}::uuid`;
      throw error;
    }
  }
  const idea = row.kind === "idea_suggestion" ? normalizePayload(row.payload)?.idea : null;
  if (!idea) return { status: "approved" as const, note: null as string | null, code: null as string | null };
  try {
    const clean = sanitizeIdea(idea);
    const result = await strategyPushIdea(clean);
    if (!result.ok || !result.code) throw new Error(String(result.error || "تعذر رفع الفكرة للاستراتيجية"));
    const note = result.approved ? `رُفعت للاستراتيجية (${result.code}) ومعتمدة وجاهزة للتكليف` : `رُفعت للاستراتيجية (${result.code}) لكن بانتظار المراجعة هناك`;
    await sql`update marketing.agent_proposals set status='done', decision_note=${note} where id=${id}::uuid`;
    return { status: "done" as const, note, code: result.code };
  } catch (error) {
    await sql`update marketing.agent_proposals set status='pending', decided_by=null, decided_at=null where id=${id}::uuid`;
    throw error;
  }
}
