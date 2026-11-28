import { getSql } from "../_db.js";
import { assertWriteAllowed } from "./_agent-date-guard.js";

/**
 * Approvals inbox. The agent can only ADD a suggestion here; the owner approves / rejects / marks it done.
 * Nothing in this file touches any marketing business table, and no suggestion carries a date field.
 */
export const PROPOSAL_KINDS = ["review_note", "caption_suggestion", "overdue_alert", "platform_suggestion", "idea_suggestion", "stock_alert", "other"] as const;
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
        create index if not exists agent_proposals_status_created on marketing.agent_proposals(status, created_at desc);
      `);
    })().catch((error) => { ready = null; throw error; });
  }
  return ready;
}

export async function createProposal(input: Record<string, unknown>) {
  const kind = (PROPOSAL_KINDS as readonly string[]).includes(String(input.kind)) ? String(input.kind) : "other";
  const title = String(input.title ?? "").trim().slice(0, 160);
  const body = String(input.body ?? "").trim().slice(0, 2000);
  const targetRef = String(input.target_ref ?? "").trim().slice(0, 80) || null;
  if (!title) throw new Error("عنوان الاقتراح مطلوب");
  // Date lock: a suggestion may describe a problem in prose but can never carry a date field/value.
  assertWriteAllowed({ action: "create_proposal", payload: { kind, title, body, target_ref: targetRef } });
  await ensureProposalSchema();
  const sql = getSql();
  const [{ n }] = await sql<{ n: string }[]>`select count(*)::text as n from marketing.agent_proposals where status='pending'`;
  if (Number(n) >= 50) throw new Error("صندوق الموافقات ممتلئ (50 اقتراح معلّق). على المالك المراجعة أولًا");
  const [row] = await sql<{ id: string }[]>`
    insert into marketing.agent_proposals(kind,title,body,target_ref) values(${kind},${title},${body},${targetRef}) returning id`;
  return { id: row.id, status: "pending" as const };
}

export async function pendingCount() {
  await ensureProposalSchema();
  const sql = getSql();
  const [row] = await sql<{ n: string }[]>`select count(*)::text as n from marketing.agent_proposals where status='pending'`;
  return Number(row?.n || 0);
}

export async function listProposals(status: string, limit = 60) {
  await ensureProposalSchema();
  const sql = getSql();
  const filter = ["pending", "approved", "rejected", "done"].includes(status) ? status : null;
  return sql<{ id: string; created_at: string; kind: string; title: string; body: string; target_ref: string | null; status: ProposalStatus; decided_at: string | null; decision_note: string | null }[]>`
    select id,created_at,kind,title,body,target_ref,status,decided_at,decision_note from marketing.agent_proposals
    where (${filter}::text is null or status=${filter}) order by (status='pending') desc, created_at desc limit ${Math.max(1, Math.min(200, limit))}`;
}

const ALLOWED_DECISIONS: Record<string, { from: string[]; to: ProposalStatus }> = {
  approve: { from: ["pending"], to: "approved" },
  reject: { from: ["pending"], to: "rejected" },
  done: { from: ["approved"], to: "done" },
  reopen: { from: ["rejected", "approved"], to: "pending" },
};

export async function decideProposal(id: string, decision: string, userId: string | null, note: string) {
  const rule = ALLOWED_DECISIONS[decision];
  if (!rule) throw new Error("قرار غير معروف");
  await ensureProposalSchema();
  const sql = getSql();
  const rows = await sql<{ id: string; status: string }[]>`
    update marketing.agent_proposals set status=${rule.to}, decided_by=${userId}::uuid, decided_at=now(), decision_note=${note.slice(0, 500) || null}
    where id=${id}::uuid and status = any(${rule.from}::text[]) returning id,status`;
  if (!rows.length) throw new Error("الاقتراح غير موجود أو حالته لا تسمح بهذا القرار");
  return rows[0];
}
