/**
 * تحليل العملاء القدام مرة واحدة: فحص ببلاش، وبعده موافقة مدير النظام، وبعدين دفعات في الخلفية.
 *
 * - الفحص قراءة فقط ومن غير أي طلب لـ Claude.
 * - الصرف له حد أقصى: قبل كل طلب بنتأكد إن المصروف + أسوأ تكلفة للطلبات الشغالة مش هيعدي الحد.
 * - الكتابة في جداول الوكيل فقط.
 * - العملاء الجداد (آخر يومين وما بعدها) شغل التحليل التلقائي، مش هنا، علشان محدش يتدفع عليه مرتين.
 */
import { getSql } from "../_db.js";
import { readOnly } from "./_sales-agent-data.js";
import { readSalesAgentSettings } from "./_sales-agent-settings.js";
import { analyzeLead, candidatesQuery, ensureIdeas, hasEnoughTalk, ideasModel, readMessages, recordSkipped, type Candidate, type Message } from "./_sales-agent-ideas.js";

export const BACKFILL_BUDGET_USD = 5;
export const BACKFILL_MODEL = "claude-haiku-5-5";
/** دولار لكل مليون توكن (Haiku 5.5، الطلبات اللي أقل من 100 ألف توكن). */
export const PRICE_INPUT = 0.1;
export const PRICE_OUTPUT = 0.5;
/** أسوأ تكلفة لطلب واحد: 30 ألف توكن دخل و1500 خرج (الحد الأقصى للرد). */
export const MAX_CALL_USD = (30_000 * PRICE_INPUT + 1500 * PRICE_OUTPUT) / 1_000_000;
const DAY = 86_400_000;
const EPOCH = new Date("2000-01-01T00:00:00Z");
const RECENT_DAYS = 2;
const CHUNK = 300;
const PARALLEL = 4;
const TIME_BUDGET_MS = 45_000;
const MAX_FAILED_RUNS = 10;

export class BackfillError extends Error { constructor(message: string, readonly status = 400) { super(message); } }

export const tokensUsd = (input: number, output: number) => (input * PRICE_INPUT + output * PRICE_OUTPUT) / 1_000_000;
export const canAfford = (spent: number, inFlight: number, budget: number) => spent + (inFlight + 1) * MAX_CALL_USD <= budget;

type State = {
  status: "idle" | "checked" | "running" | "done" | "stopped"; cutoff: Date | null; total: number; eligible: number; estimate_usd: number; checked_at: Date | null;
  analyzed: number; skipped: number; spent_usd: number; budget_usd: number; failed_runs: number; last_error: string;
};

let schemaPromise: Promise<void> | null = null;
export function ensureBackfill() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await ensureIdeas();
      const sql = getSql();
      await sql`
        create table if not exists crm.sales_agent_idea_backfill (
          id text primary key,
          status text not null default 'idle',
          cutoff timestamptz,
          total integer not null default 0,
          eligible integer not null default 0,
          estimate_usd double precision not null default 0,
          checked_at timestamptz,
          analyzed integer not null default 0,
          skipped integer not null default 0,
          spent_usd double precision not null default 0,
          budget_usd double precision not null default 0,
          failed_runs integer not null default 0,
          last_error text not null default '',
          lease_until timestamptz,
          started_by uuid,
          started_at timestamptz,
          updated_at timestamptz not null default now()
        )
      `;
      await sql`insert into crm.sales_agent_idea_backfill(id) values ('default') on conflict do nothing`;
    })().catch((error) => { schemaPromise = null; throw error; });
  }
  return schemaPromise;
}

async function readState() {
  const [row] = await getSql()<State[]>`select * from crm.sales_agent_idea_backfill where id='default'`;
  return row!;
}

export async function loadBackfill() {
  await ensureBackfill();
  const state = await readState();
  return {
    status: state.status, total: state.total, eligible: state.eligible, estimateUsd: Number(state.estimate_usd),
    analyzed: state.analyzed, skipped: state.skipped, spentUsd: Number(state.spent_usd), budgetUsd: BACKFILL_BUDGET_USD,
    lastError: state.last_error, checkedAt: state.checked_at ? new Date(state.checked_at).toISOString() : null,
  };
}

const remaining = (cutoff: Date, take: number) => readOnly(async (sql) => await candidatesQuery(sql, EPOCH, take, cutoff));

async function chats(rows: Candidate[]) {
  const byLead = new Map<string, Message[]>();
  if (!rows.length) return byLead;
  for (const message of await readMessages(rows.map((row) => row.lead_id))) byLead.set(message.lead_id, [...(byLead.get(message.lead_id) || []), message]);
  return byLead;
}

/** فحص ببلاش: كام عميل قديم باقي، وكام منهم هيتبعت لـ Claude، والتكلفة المتوقعة. */
export async function checkBackfill(now = new Date()) {
  await ensureBackfill();
  if ((await readState()).status === "running") throw new BackfillError("التحليل شغال دلوقتي", 409);
  if (ideasModel() !== BACKFILL_MODEL) throw new BackfillError(`الموديل الحالي ${ideasModel()} وسعره مش متسجل هنا، فمش هينفع أحسب التكلفة`, 409);
  const cutoff = new Date(now.getTime() - RECENT_DAYS * DAY);
  const rows = await remaining(cutoff, 100_000);
  let eligible = 0;
  let chars = 0;
  for (let from = 0; from < rows.length; from += CHUNK) {
    const part = rows.slice(from, from + CHUNK);
    const byLead = await chats(part);
    for (const row of part) {
      const chat = byLead.get(row.lead_id) || [];
      if (!hasEnoughTalk(chat)) continue;
      eligible += 1;
      chars += chat.reduce((sum, m) => sum + Math.min(500, String(m.body || "").length) + 8, 0) + String(row.notes || "").slice(-2000).length;
    }
  }
  const sql = getSql();
  // متوسط الطلبات الفعلية السابقة أدق من أي تقدير؛ ولو مفيش، تقدير من طول المحادثات.
  const [avg] = await sql<{ calls: number; input: number | null; output: number | null }[]>`
    select count(*)::int as calls, avg(input_tokens)::float as input, avg(output_tokens)::float as output
    from crm.sales_agent_ideas where status<>'skipped' and input_tokens>0
  `;
  const known = Number(avg?.calls || 0) >= 20;
  const input = Math.max(known ? Number(avg!.input) : 0, eligible ? 700 + chars / eligible / 2 : 0);
  const output = known ? Number(avg!.output) : 900;
  const estimate = eligible * tokensUsd(input, output);
  await sql`
    update crm.sales_agent_idea_backfill set status='checked', cutoff=${cutoff}, total=${rows.length}, eligible=${eligible}, estimate_usd=${estimate},
      checked_at=now(), analyzed=0, skipped=0, failed_runs=0, last_error='', updated_at=now() where id='default'
  `;
  return loadBackfill();
}

/** بيبدأ بعد ما مدير النظام شاف الفحص ووافق. المصروف بيتجمع على أي تشغيل سابق، فالحد الأقصى للمرات كلها. */
export async function startBackfill(userId: string) {
  await ensureBackfill();
  const settings = await readSalesAgentSettings();
  if (!settings.apiEnabled || !settings.ideasEnabled) throw new BackfillError("شغّل «تحليل Claude» و«جمع تفكير العملاء» من الإعدادات الأول", 409);
  const rows = await getSql()`
    update crm.sales_agent_idea_backfill set status='running', budget_usd=${BACKFILL_BUDGET_USD}, started_by=${userId}::uuid, started_at=now(), failed_runs=0, last_error='', updated_at=now()
    where id='default' and status in ('checked','stopped') and checked_at is not null returning id
  `;
  if (!rows.length) throw new BackfillError("اعمل الفحص الأول", 409);
  return loadBackfill();
}

export async function stopBackfill() {
  await ensureBackfill();
  await getSql()`update crm.sales_agent_idea_backfill set status='stopped', updated_at=now() where id='default' and status='running'`;
  return loadBackfill();
}

/** دفعة واحدة من الجدولة (كل دقيقة). ما بتعملش حاجة لو مفيش تشغيل معتمد. */
export async function runBackfillStep() {
  await ensureBackfill();
  const sql = getSql();
  const [state] = await sql<State[]>`
    update crm.sales_agent_idea_backfill set lease_until=now() + interval '150 seconds', updated_at=now()
    where id='default' and status='running' and (lease_until is null or lease_until < now()) returning *
  `;
  if (!state) return { ran: false, analyzed: 0, skipped: 0 };
  let analyzed = 0;
  let skipped = 0;
  let lastError = "";
  let finished = "" as "" | "done" | "stopped";
  try {
    const key = String(process.env.ANTHROPIC_API_KEY || "").trim();
    const settings = await readSalesAgentSettings();
    if (!key || !settings.apiEnabled || !settings.ideasEnabled) { lastError = "تحليل Claude أو جمع تفكير العملاء مقفول"; return { ran: false, analyzed, skipped }; }
    const model = ideasModel();
    if (model !== BACKFILL_MODEL) { finished = "stopped"; lastError = "الموديل اتغير، فالتشغيل وقف"; return { ran: false, analyzed, skipped }; }
    const budget = Number(state.budget_usd);
    let spent = Number(state.spent_usd);
    let inFlight = 0;
    const started = Date.now();
    while (!finished && !lastError && Date.now() - started < TIME_BUDGET_MS) {
      const rows = await remaining(new Date(state.cutoff!), CHUNK);
      if (!rows.length) { finished = "done"; break; }
      const byLead = await chats(rows);
      const paid: Candidate[] = [];
      for (const row of rows) {
        if (hasEnoughTalk(byLead.get(row.lead_id) || [])) { paid.push(row); continue; }
        await recordSkipped(row, true);
        skipped += 1;
      }
      let next = 0;
      const worker = async () => {
        while (next < paid.length && !finished && !lastError && Date.now() - started < TIME_BUDGET_MS) {
          if (!canAfford(spent, inFlight, budget)) { finished = "stopped"; lastError = `وصلنا للحد الأقصى ${budget} دولار`; return; }
          const row = paid[next++]!;
          inFlight += 1;
          const result = await analyzeLead(row, byLead.get(row.lead_id) || [], key, model, true);
          inFlight -= 1;
          // الطلب المقطوع ممكن يكون اتحسب، فبنحسبه بأسوأ تكلفة.
          const cost = result.uncertain ? MAX_CALL_USD : tokensUsd(result.input, result.output);
          spent += cost;
          if (cost) await sql`update crm.sales_agent_idea_backfill set spent_usd=spent_usd+${cost} where id='default'`;
          if (result.apiError) { lastError = result.apiError; return; }
          analyzed += 1;
          const [live] = await sql<{ status: string }[]>`select status from crm.sales_agent_idea_backfill where id='default'`;
          if (live?.status !== "running") lastError = "اتوقف";
        }
      };
      await Promise.all(Array.from({ length: PARALLEL }, worker));
    }
    return { ran: true, analyzed, skipped };
  } finally {
    const failed = Boolean(lastError) && !analyzed && !skipped;
    await sql`
      update crm.sales_agent_idea_backfill set
        analyzed=analyzed+${analyzed}, skipped=skipped+${skipped}, lease_until=null, updated_at=now(),
        last_error=${lastError === "اتوقف" ? "" : lastError},
        failed_runs=case when ${failed} then failed_runs+1 else 0 end,
        status=case
          when status<>'running' then status
          when ${finished}<>'' then ${finished}
          when ${failed} and failed_runs+1 >= ${MAX_FAILED_RUNS} then 'stopped'
          else status end
      where id='default'
    `;
  }
}
