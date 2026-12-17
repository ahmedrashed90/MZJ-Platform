import { getSql } from "../_db.js";
import { KNOWLEDGE_SEED } from "./_agent-knowledge-seed.js";

/**
 * Knowledge library: editable instruction sections the agent reads on demand (brand, ideas, review, captions…).
 * Text only. Editing it can never change a date or any business data.
 */
let ready: Promise<void> | null = null;
export function ensureKnowledgeSchema() {
  if (!ready) {
    ready = (async () => {
      const sql = getSql();
      await sql.unsafe(`
        create table if not exists marketing.agent_knowledge (
          key text primary key,
          title text not null,
          body text not null,
          updated_at timestamptz not null default now(),
          updated_by uuid
        );
      `);
      for (const item of KNOWLEDGE_SEED) {
        await sql`insert into marketing.agent_knowledge(key,title,body) values(${item.key},${item.title},${item.body}) on conflict (key) do nothing`;
      }
    })().catch((error) => { ready = null; throw error; });
  }
  return ready;
}

/** Agent-facing list: drafts are never offered to the agent. */
export async function listKnowledge() {
  await ensureKnowledgeSchema();
  const sql = getSql();
  return sql<{ key: string; title: string; chars: number; updated_at: string }[]>`select key,title,length(body)::int as chars,updated_at from marketing.agent_knowledge where key not like '%draft' order by key`;
}

export async function listKnowledgeAdmin() {
  await ensureKnowledgeSchema();
  const sql = getSql();
  return sql<{ key: string; title: string; chars: number; updated_at: string }[]>`select key,title,length(body)::int as chars,updated_at from marketing.agent_knowledge order by key`;
}

export async function getKnowledge(key: string) {
  if (key.endsWith("_draft")) return null;
  await ensureKnowledgeSchema();
  const sql = getSql();
  const [row] = await sql<{ key: string; title: string; body: string }[]>`select key,title,body from marketing.agent_knowledge where key=${key}`;
  return row || null;
}

export async function getKnowledgeFull(key: string) {
  await ensureKnowledgeSchema();
  const sql = getSql();
  const [row] = await sql<{ key: string; title: string; body: string; updated_at: string }[]>`select key,title,body,updated_at from marketing.agent_knowledge where key=${key}`;
  return row || null;
}

export async function saveKnowledge(key: string, body: string, userId: string | null) {
  await ensureKnowledgeSchema();
  const text = body.trim().slice(0, 30000);
  if (!text) throw new Error("النص فارغ");
  const sql = getSql();
  const rows = await sql<{ key: string }[]>`update marketing.agent_knowledge set body=${text}, updated_at=now(), updated_by=${userId}::uuid where key=${key} returning key`;
  if (!rows.length) throw new Error("القسم غير موجود");
}

export async function resetKnowledge(key: string, userId: string | null) {
  const item = KNOWLEDGE_SEED.find((s) => s.key === key);
  if (!item) throw new Error("القسم غير موجود");
  await ensureKnowledgeSchema();
  const sql = getSql();
  await sql`update marketing.agent_knowledge set body=${item.body}, updated_at=now(), updated_by=${userId}::uuid where key=${key}`;
}
