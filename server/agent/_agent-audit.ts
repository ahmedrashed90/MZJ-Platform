import { getSql } from "../_db.js";

let ready: Promise<void> | null = null;

/** Small additive table. Created lazily; never touches existing tables. */
export function ensureAgentSchema() {
  if (!ready) {
    ready = (async () => {
      const sql = getSql();
      await sql.unsafe(`
        create table if not exists marketing.agent_audit_log (
          id uuid primary key default gen_random_uuid(),
          created_at timestamptz not null default now(),
          requested_by uuid,
          agent_user_id uuid,
          kind text not null check(kind in ('chat','tool','blocked','error')),
          tool text,
          mode text not null default 'readonly',
          input jsonb not null default '{}'::jsonb,
          result_summary text,
          input_tokens integer not null default 0,
          output_tokens integer not null default 0,
          ok boolean not null default true
        );
        create index if not exists agent_audit_log_created on marketing.agent_audit_log(created_at desc);
      `);
    })().catch((error) => { ready = null; throw error; });
  }
  return ready;
}

export type AuditEntry = {
  requestedBy: string | null;
  agentUserId: string | null;
  kind: "chat" | "tool" | "blocked" | "error";
  tool?: string | null;
  mode: string;
  input?: unknown;
  resultSummary?: string | null;
  inputTokens?: number;
  outputTokens?: number;
  ok?: boolean;
};

export async function writeAudit(entry: AuditEntry) {
  try {
    await ensureAgentSchema();
    const sql = getSql();
    const input = JSON.stringify(entry.input ?? {}).slice(0, 8000);
    await sql`
      insert into marketing.agent_audit_log(requested_by,agent_user_id,kind,tool,mode,input,result_summary,input_tokens,output_tokens,ok)
      values(${entry.requestedBy}::uuid,${entry.agentUserId}::uuid,${entry.kind},${entry.tool ?? null},${entry.mode},${input}::jsonb,
             ${String(entry.resultSummary ?? "").slice(0, 2000) || null},${entry.inputTokens ?? 0},${entry.outputTokens ?? 0},${entry.ok !== false})
    `;
  } catch (error) {
    console.error("Agent audit write failed", error instanceof Error ? error.message : error);
  }
}

/** Number of model calls recorded today (UTC day). Used as the cost brake. */
export async function chatCallsToday() {
  await ensureAgentSchema();
  const sql = getSql();
  const [row] = await sql<{ n: string }[]>`select count(*)::text as n from marketing.agent_audit_log where kind='chat' and created_at >= date_trunc('day', now())`;
  return Number(row?.n || 0);
}

export async function recentAudit(limit = 20) {
  await ensureAgentSchema();
  const sql = getSql();
  return sql<{ created_at: string; kind: string; tool: string | null; result_summary: string | null; ok: boolean }[]>`
    select created_at,kind,tool,result_summary,ok from marketing.agent_audit_log order by created_at desc limit ${Math.max(1, Math.min(100, limit))}
  `;
}

/** Token totals since the start of the UTC day / month (chat + experience analysis rows). */
export async function tokenTotals() {
  await ensureAgentSchema();
  const sql = getSql();
  const [row] = await sql<{ day_in: string; day_out: string; month_in: string; month_out: string }[]>`
    select coalesce(sum(input_tokens) filter (where created_at >= date_trunc('day', now())),0)::text as day_in,
           coalesce(sum(output_tokens) filter (where created_at >= date_trunc('day', now())),0)::text as day_out,
           coalesce(sum(input_tokens),0)::text as month_in, coalesce(sum(output_tokens),0)::text as month_out
    from marketing.agent_audit_log where created_at >= date_trunc('month', now())`;
  return { dayIn: Number(row?.day_in || 0), dayOut: Number(row?.day_out || 0), monthIn: Number(row?.month_in || 0), monthOut: Number(row?.month_out || 0) };
}
