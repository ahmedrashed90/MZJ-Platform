/**
 * قرارات مدير النظام على أحكام مدير المبيعات الذكي. تُحفظ في جدول الوكيل فقط،
 * ولا تغير العميل ولا حالته. تُعرض بدل حكم الوكيل وتُمرر لـClaude في المراجعات التالية.
 */
import { getSql } from "../_db.js";
import { readOnly } from "./_sales-agent-data.js";
import { CATEGORIES, VERDICTS, type Category, type Verdict } from "./_sales-agent-classify.js";

let schemaPromise: Promise<void> | null = null;

export function ensureSalesAgentFeedback() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await getSql()`
        create table if not exists crm.sales_agent_feedback (
          event_id text primary key references crm.sales_agent_closure_reviews(event_id) on delete cascade,
          verdict text not null,
          note text not null default '',
          created_by uuid references core.users(id) on delete set null,
          updated_at timestamptz not null default now()
        )
      `;
    })().catch((error) => { schemaPromise = null; throw error; });
  }
  return schemaPromise;
}

export type FeedbackInput = { eventId: string; verdict: Verdict | null; note: string };

export function parseFeedback(body: any): FeedbackInput | null {
  const eventId = String(body?.eventId || "").trim();
  if (!eventId) return null;
  if (body.verdict === null) return { eventId, verdict: null, note: "" };
  const verdict = String(body.verdict) as Verdict;
  if (!Object.hasOwn(VERDICTS, verdict)) return null;
  return { eventId, verdict, note: String(body.note || "").trim().slice(0, 500) };
}

/** verdict = null يلغي القرار ويرجع حكم الوكيل. يرجع false لو الإقفال غير موجود في التقرير. */
export async function saveFeedback(userId: string, input: FeedbackInput) {
  await ensureSalesAgentFeedback();
  const sql = getSql();
  if (input.verdict === null) {
    await sql`delete from crm.sales_agent_feedback where event_id=${input.eventId}`;
    return true;
  }
  const result = await sql`
    insert into crm.sales_agent_feedback(event_id,verdict,note,created_by)
    select event_id,${input.verdict},${input.note},${userId}::uuid
    from crm.sales_agent_closure_reviews where event_id=${input.eventId}
    on conflict (event_id) do update set verdict=excluded.verdict,note=excluded.note,created_by=excluded.created_by,updated_at=now()
  `;
  return result.count > 0;
}

/** آخر قرارات المدير، بصيغة أمثلة يتعلم منها Claude. */
export async function feedbackLessons(limit = 30) {
  await ensureSalesAgentFeedback();
  const rows = await readOnly((sql) => sql<{ category: Category; agent_verdict: Verdict; summary: string; verdict: Verdict; note: string }[]>`
    select r.category,r.verdict as agent_verdict,r.summary,f.verdict,f.note
    from crm.sales_agent_feedback f
    join crm.sales_agent_closure_reviews r on r.event_id=f.event_id
    order by (f.verdict<>r.verdict or f.note<>'') desc,f.updated_at desc
    limit ${limit}
  `);
  return rows.map((row) => `- ${CATEGORIES[row.category] || row.category}: «${row.summary}» ← حكم الوكيل: ${VERDICTS[row.agent_verdict] || row.agent_verdict}، قرار المدير: ${VERDICTS[row.verdict] || row.verdict}${row.note ? `، السبب: ${row.note}` : ""}`).join("\n");
}
