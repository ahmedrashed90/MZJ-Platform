import { getSql } from "../_db.js";
import { agentConfig } from "./_agent-config.js";
import { ensureKnowledgeSchema } from "./_agent-knowledge.js";
import { writeAudit } from "./_agent-audit.js";

/**
 * Experience guide builder. Reads old work items (idea text, category, status, revision count, review notes)
 * in small batches, asks Claude for pattern notes, then merges them into ONE draft guide.
 * The draft is text only: dates are stripped from input and output, names are not requested, and the draft
 * only becomes active (knowledge key "experience_guide") after the owner approves it.
 * Reads business tables with SELECT only; writes only to agent_* tables.
 */
export const BATCH_SIZE = 25;
const MAX_ITEMS = 750;
const DATE_ANY = /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4}/g;
const strip = (text: string) => text.replace(DATE_ANY, "").replace(/[ \t]{2,}/g, " ");

let ready: Promise<void> | null = null;
function ensureSchema() {
  if (!ready) {
    ready = (async () => {
      await ensureKnowledgeSchema();
      await getSql().unsafe(`
        create table if not exists marketing.agent_experience_batches (
          batch_no integer primary key, items integer not null, notes text not null,
          input_tokens integer not null default 0, output_tokens integer not null default 0, created_at timestamptz not null default now()
        );`);
    })().catch((error) => { ready = null; throw error; });
  }
  return ready;
}

export async function callClaude(system: string, user: string, maxTokens: number) {
  const cfg = agentConfig();
  if (!cfg.configured) throw new Error("مفتاح Claude API غير مضبوط");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": cfg.anthropicKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: cfg.model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }),
      signal: controller.signal,
    });
    const payload: any = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`Claude API ${response.status}: ${String(payload?.error?.message || "").slice(0, 200)}`);
    const text = (Array.isArray(payload.content) ? payload.content : []).filter((b: any) => b.type === "text").map((b: any) => String(b.text || "")).join("\n").trim();
    return { text, stopReason: String(payload?.stop_reason || ""), inputTokens: Number(payload?.usage?.input_tokens || 0), outputTokens: Number(payload?.usage?.output_tokens || 0) };
  } finally { clearTimeout(timer); }
}

export async function experiencePlan() {
  await ensureSchema();
  const sql = getSql();
  const [row] = await sql<{ n: string; notes: string }[]>`
    select count(distinct (i.task_id, i.idea_name))::text as n, count(distinct (i.task_id, i.idea_name)) filter (where exists(select 1 from marketing.work_item_review_notes x where x.item_id=i.id and x.deleted_at is null))::text as notes
    from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id where t.is_deleted=false`;
  const items = Math.min(MAX_ITEMS, Number(row?.n || 0));
  const batches = Math.ceil(items / BATCH_SIZE);
  const [done] = await sql<{ n: string }[]>`select count(*)::text as n from marketing.agent_experience_batches`;
  const draft = await sql<{ body: string; updated_at: string }[]>`select body,updated_at from marketing.agent_knowledge where key='experience_guide_draft'`;
  const active = await sql<{ updated_at: string }[]>`select updated_at from marketing.agent_knowledge where key='experience_guide'`;
  return {
    items, itemsWithReviewNotes: Number(row?.notes || 0), batches, batchSize: BATCH_SIZE, batchesDone: Number(done?.n || 0),
    // rough: ~8k input + ~0.7k output tokens per batch at $2 / $10 per million tokens, plus one merge call
    estimateUsd: Number((batches * 0.03 + 0.08).toFixed(2)),
    draft: draft[0] ? { body: draft[0].body, updated_at: draft[0].updated_at } : null,
    activeUpdatedAt: active[0]?.updated_at || null,
  };
}

const BATCH_SYSTEM = `أنت محلل محتوى لمجموعة MZJ (معارض سيارات في السعودية). أمامك دفعة من الأفكار التسويقية التي نفذها الفريق (الفكرة الواحدة تظهر مرة واحدة حتى لو أُسندت لأكثر من منفذ)، لكل فكرة: نوع التاسك، نوع الوسائط، اسم الفكرة ونصها، حالتها الحالية، عدد مرات طلب التعديل، وملاحظات المراجعة إن وُجدت.
المطلوب: استخرج أنماطًا قصيرة فقط تفيد في توليد أفكار جديدة بنفس أسلوب الشغل ومراجعتها:
- أنواع الأفكار وزواياها المتكررة، وأسلوب الهوك والصياغة.
- مواضيع أو صيغ اتكررت حتى صارت مستهلكة.
- ما تكرر عليه طلب التعديل، وإزاي كُتبت ملاحظات المراجعة (النبرة والتفصيل والتصنيف).
القواعد: نقاط عربية مختصرة (10 نقاط كحد أقصى). اذكر عدد البنود التقريبي لكل نمط. لا تحكم بنجاح أو فشل فكرة. لا تذكر أي تاريخ ولا أسماء أشخاص. لا تخترع نمطًا غير موجود في البيانات؛ ولو العينة صغيرة قل ذلك.`;

export async function runExperienceBatch(offset: number, requestedBy: string | null) {
  await ensureSchema();
  const sql = getSql();
  const off = Math.max(0, Math.min(MAX_ITEMS - 1, Math.floor(offset) || 0));
  if (off === 0) await sql`delete from marketing.agent_experience_batches`;
  // One idea can be assigned to two executors (two work_items rows). Merge them so each idea counts once.
  const rows = await sql<{ category: string; media_kind: string; idea_name: string; idea: string; status: string; revisions: number; notes: string }[]>`
    with per as (
      select i.id, t.id as task_id, t.name as category, i.media_kind, i.idea_name, left(i.idea, 350) as idea, i.status, i.created_at,
             (select count(*)::int from marketing.work_history h where h.item_id=i.id and h.action='revision') as revisions,
             coalesce((select string_agg(coalesce(c.name,'بدون تصنيف')||': '||left(n.note,220), ' | ' order by n.created_at)
                       from marketing.work_item_review_notes n left join marketing.work_review_categories c on c.id=n.category_id
                       where n.item_id=i.id and n.deleted_at is null), '') as notes
      from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id where t.is_deleted=false
    )
    select category, string_agg(distinct media_kind, '+') as media_kind, idea_name, max(idea) as idea, string_agg(distinct status, '+') as status,
           sum(revisions)::int as revisions, coalesce(string_agg(distinct nullif(notes,''), ' || '), '') as notes
    from per group by task_id, category, idea_name
    order by min(created_at), task_id, idea_name limit ${BATCH_SIZE} offset ${off}`;
  if (!rows.length) return { done: true, nextOffset: off };
  const lines = rows.map((r, n) => strip(`${n + 1}. [${r.category} | ${r.media_kind} | ${r.status} | تعديلات:${r.revisions}] ${r.idea_name} — ${r.idea.replace(/\s+/g, " ")}${r.notes ? ` || ملاحظات المراجعة: ${r.notes.replace(/\s+/g, " ")}` : ""}`));
  const result = await callClaude(BATCH_SYSTEM, lines.join("\n"), 8000);
  // Never store an empty or cut-off batch: it would silently poison the guide.
  if (strip(result.text).length < 40) throw new Error(`الدفعة رجعت فارغة (stop_reason=${result.stopReason || "?"}). لم يُحفظ شيء، أعد المحاولة`);
  const batchNo = Math.floor(off / BATCH_SIZE);
  await sql`insert into marketing.agent_experience_batches(batch_no,items,notes,input_tokens,output_tokens) values(${batchNo},${rows.length},${strip(result.text)},${result.inputTokens},${result.outputTokens})
            on conflict (batch_no) do update set items=excluded.items, notes=excluded.notes, input_tokens=excluded.input_tokens, output_tokens=excluded.output_tokens, created_at=now()`;
  await writeAudit({ requestedBy, agentUserId: agentConfig().agentUserId || null, kind: "tool", tool: "experience_batch", mode: "readonly", input: { offset: off }, resultSummary: `${rows.length} items`, inputTokens: result.inputTokens, outputTokens: result.outputTokens });
  return { done: rows.length < BATCH_SIZE, nextOffset: off + rows.length };
}

const MERGE_SYSTEM = `أنت تكتب "دليل خبرة" لمدير تسويق ذكي في MZJ (معارض سيارات في السعودية)، من ملاحظات أنماط استخرجتها دفعات من تحليل أفكار الفريق السابقة.
اكتب دليلًا واحدًا مختصرًا بعربية واضحة، بهذه العناوين بالترتيب:
1) أنواع الأفكار والزوايا المتكررة
2) أسلوب الهوك والصياغة
3) مواضيع مستهلكة يُفضّل تجنب تكرارها
4) ما تكرر عليه طلب التعديل
5) كيف تُكتب ملاحظات المراجعة عندنا
6) كيف تُستخدم هذه الخبرة عند توليد أفكار جديدة (قواعد عملية قصيرة)
القواعد: ادمج المكرر وأبقِ الأعداد التقريبية. لا تحكم بنجاح أو فشل. لا تذكر تواريخ ولا أسماء أشخاص. لا تضف شيئًا غير مدعوم بالملاحظات، وانبّه صراحة لأي نمط مبني على عينة صغيرة. في أول سطر اكتب: "مسودة دليل الخبرة، مبنية على N فكرة" (N = مجموع البنود).`;

export async function synthesizeExperience(requestedBy: string | null) {
  await ensureSchema();
  const sql = getSql();
  const batches = await sql<{ batch_no: number; items: number; notes: string }[]>`select batch_no,items,notes from marketing.agent_experience_batches order by batch_no`;
  if (!batches.length) throw new Error("لا توجد دفعات تحليل. شغّل التحليل أولًا");
  if (batches.some((b) => b.notes.trim().length < 40)) throw new Error("فيه دفعة فارغة. أعد التحليل من الأول");
  const total = batches.reduce((a, b) => a + b.items, 0);
  const input = `عدد البنود الكلي: ${total}\n\n` + batches.map((b) => `--- دفعة ${b.batch_no + 1} (${b.items} بند) ---\n${b.notes}`).join("\n\n");
  const result = await callClaude(MERGE_SYSTEM, input.slice(0, 60000), 8000);
  if (result.stopReason === "max_tokens") throw new Error("الدليل انقطع قبل اكتماله (حد الرد). أعد المحاولة");
  const body = strip(result.text).slice(0, 20000);
  if (!body) throw new Error("لم يخرج الدليل بنص");
  await sql`insert into marketing.agent_knowledge(key,title,body,updated_by) values('experience_guide_draft','دليل الخبرة (مسودة)',${body},${requestedBy}::uuid)
            on conflict (key) do update set body=excluded.body, updated_at=now(), updated_by=excluded.updated_by`;
  await writeAudit({ requestedBy, agentUserId: agentConfig().agentUserId || null, kind: "tool", tool: "experience_synthesize", mode: "readonly", input: { batches: batches.length }, resultSummary: `${total} items`, inputTokens: result.inputTokens, outputTokens: result.outputTokens });
  return { items: total };
}

export async function approveExperience(userId: string | null) {
  await ensureSchema();
  const sql = getSql();
  const [draft] = await sql<{ body: string }[]>`select body from marketing.agent_knowledge where key='experience_guide_draft'`;
  if (!draft) throw new Error("لا توجد مسودة للاعتماد");
  await sql`insert into marketing.agent_knowledge(key,title,body,updated_by) values('experience_guide','دليل الخبرة',${draft.body},${userId}::uuid)
            on conflict (key) do update set body=excluded.body, updated_at=now(), updated_by=excluded.updated_by`;
}

const NOTES_HEADER = "7) ملاحظات أسبوعية معتمدة من المالك";
/** Adds ONE approved weekly note to the active experience guide (text only, dates stripped). Nothing else changes. */
export async function appendExperienceNote(text: string, userId: string | null) {
  await ensureSchema();
  const sql = getSql();
  const note = strip(text).replace(/\s+/g, " ").trim().slice(0, 400);
  if (note.length < 10) throw new Error("نص الملاحظة قصير جدًا");
  const [row] = await sql<{ body: string }[]>`select body from marketing.agent_knowledge where key='experience_guide'`;
  const body = row?.body || "";
  if (body.includes(note)) return { added: false };
  const next = body.includes(NOTES_HEADER) ? `${body.trimEnd()}\n- ${note}` : `${body.trimEnd()}${body.trim() ? "\n\n" : ""}${NOTES_HEADER}\n- ${note}`;
  if (next.length > 29000) throw new Error("دليل الخبرة وصل للحد الأقصى: لخّصه من صفحة المكتبة أولًا");
  await sql`insert into marketing.agent_knowledge(key,title,body,updated_by) values('experience_guide','دليل الخبرة',${next},${userId}::uuid)
            on conflict (key) do update set body=excluded.body, updated_at=now(), updated_by=excluded.updated_by`;
  return { added: true };
}
