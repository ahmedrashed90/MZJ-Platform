/**
 * مكالمات السنترال: استيراد سجل CDR وعرضه لكل مندوب مربوط برقم تحويلة.
 * المكالمة بتتسجل باسم صاحب التحويلة وقت الاستيراد، فتغيير التحويلة بعدين ما ينقلش القديم.
 */
import { getSql } from "../_db.js";
import { crmLeadScopeSql, userScope } from "../_crm-utils.js";
import { classifyCdr, OTHER_EXTENSION, PBX_TEST_START, pbxTestMode, pbxVisibleFrom, type CdrRow, type PbxCall } from "../../shared/pbx-cdr.js";

export const PBX_MAX_ROWS = 6000;

export class CallsError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

let schemaPromise: Promise<void> | null = null;

export function ensurePbxCallsSchema() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      const sql = getSql();
      await sql.begin(async (tx: any) => {
        await tx`select pg_advisory_xact_lock(hashtext('mzj:crm-pbx-calls:v1'))`;
        await tx`alter table core.users add column if not exists pbx_extension text`;
        await tx`
          create table if not exists crm.pbx_calls (
            id uuid primary key default gen_random_uuid(),
            call_key text not null,
            extension text not null default '',
            user_id uuid references core.users(id) on delete set null,
            direction text not null check (direction in ('in','out','missed')),
            answered boolean not null,
            started_at timestamptz not null,
            talk_seconds integer not null default 0,
            customer_phone text not null,
            imported_by uuid references core.users(id) on delete set null,
            imported_at timestamptz not null default now(),
            unique (call_key, extension)
          )
        `;
        await tx`create index if not exists crm_pbx_calls_time_idx on crm.pbx_calls(started_at desc)`;
        await tx`create index if not exists crm_pbx_calls_phone_idx on crm.pbx_calls(customer_phone, started_at desc)`;
        await tx`create table if not exists crm.pbx_agent_state (id text primary key, last_seen_at timestamptz not null)`;
        await tx`alter table crm.pbx_calls add column if not exists lead_checked_at timestamptz`;
        // أطراف المكالمات اللي بتوصل لحظياً: السنترال ممكن يبعت كل طرف لوحده، والتصنيف محتاجهم مجمعين.
        await tx`create table if not exists crm.pbx_legs (session text not null, leg text not null, data jsonb not null, received_at timestamptz not null default now(), primary key (session, leg))`;
        await tx`create table if not exists crm.pbx_push_state (id text primary key, at timestamptz not null, info jsonb not null)`;
      });
    })().catch((error) => { schemaPromise = null; throw error; });
  }
  return schemaPromise;
}

async function linkedUsers() {
  const rows = await getSql()<any[]>`
    select id::text,full_name,pbx_extension from core.users
    where pbx_extension is not null and pbx_extension<>'' order by full_name
  `;
  return rows.map((row) => ({ id: String(row.id), name: String(row.full_name || ""), extension: String(row.pbx_extension) }));
}

function cleanRows(value: unknown): CdrRow[] {
  if (!Array.isArray(value) || !value.length) throw new CallsError("الملف فاضي");
  if (value.length > PBX_MAX_ROWS) throw new CallsError("الدفعة أكبر من المسموح");
  return value.map((row) => {
    if (!Array.isArray(row)) throw new CallsError("صيغة الملف غير صحيحة");
    return row.slice(0, 9).map((cell) => String(cell ?? "").slice(0, 80));
  });
}

function summarize(all: PbxCall[], users: Array<{ name: string; extension: string }>) {
  const calls = all.filter((call) => call.extension !== OTHER_EXTENSION);
  return {
    total: calls.length,
    missed: calls.filter((call) => call.direction === "missed").length,
    reps: users.map((user) => {
      const mine = calls.filter((call) => call.extension === user.extension);
      return {
        name: user.name, extension: user.extension,
        inAnswered: mine.filter((call) => call.direction === "in").length,
        outTotal: mine.filter((call) => call.direction === "out").length,
        outAnswered: mine.filter((call) => call.direction === "out" && call.answered).length,
        talkSeconds: mine.reduce((sum, call) => sum + call.talkSeconds, 0),
      };
    }),
  };
}

export async function importCalls(actorId: string | null, rawRows: unknown, dryRun: boolean) {
  await ensurePbxCallsSchema();
  const users = await linkedUsers();
  if (!users.length) throw new CallsError("مفيش أي مستخدم مربوط برقم تحويلة. ضيف الرقم من «المستخدمون والصلاحيات» الأول.", 409);
  let calls: PbxCall[];
  try {
    calls = classifyCdr(cleanRows(rawRows), users.map((user) => user.extension));
  } catch (error) {
    if (error instanceof CallsError) throw error;
    throw new CallsError("تعذر قراءة سجل المكالمات");
  }
  // الأقدم من بداية وضع التجربة للفحص فقط.
  const start = Date.parse(PBX_TEST_START);
  const current = calls.filter((call) => Date.parse(call.startedAt) >= start);
  const beforeStart = calls.filter((call) => call.extension !== OTHER_EXTENSION && Date.parse(call.startedAt) < start).length;
  // الفحص بيعرض كل اللي في الملف، ومن غير ما يتحفظ أي حاجة.
  if (dryRun) return { saved: 0, duplicates: 0, beforeStart, ...summarize(calls, users) };

  let saved = 0;
  if (current.length) {
    const userByExtension = new Map(users.map((user) => [user.extension, user.id]));
    const payload = current.map((call) => ({ ...call, userId: userByExtension.get(call.extension) || null }));
    const rows = await getSql()<any[]>`
      insert into crm.pbx_calls(call_key,extension,user_id,direction,answered,started_at,talk_seconds,customer_phone,imported_by)
      select x."callKey",x.extension,x."userId",x.direction,x.answered,x."startedAt",x."talkSeconds",x.phone,${actorId}::uuid
      from jsonb_to_recordset(${getSql().json(payload as any)}::jsonb)
        as x("callKey" text,extension text,"userId" uuid,direction text,answered boolean,"startedAt" timestamptz,"talkSeconds" integer,phone text)
      -- نفس المكالمة ممكن تيجي من الملف ومن البرنامج؛ ما تتسجلش مرتين حتى لو المعرف اختلف.
      where not exists(select 1 from crm.pbx_calls p where p.extension=x.extension and p.customer_phone=x.phone and p.started_at=x."startedAt")
      on conflict (call_key,extension) do nothing
      returning extension
    `;
    saved = rows.filter((row: any) => row.extension !== OTHER_EXTENSION).length;
    await dropSupersededMissed(getSql(), current.map((call) => call.callKey));
  }
  const summary = summarize(current, users);
  return { saved, duplicates: summary.total - saved, beforeStart, ...summary };
}

/** «ماردش عليها حد» اتسجلت من طرف وصل بدري، وبعدين وصل طرف الموظف اللي رد: تتشال. */
async function dropSupersededMissed(sql: any, keys: string[]) {
  await sql`
    delete from crm.pbx_calls m where m.direction='missed' and m.call_key=any(${keys}::text[])
      and exists(select 1 from crm.pbx_calls a where a.call_key=m.call_key and a.direction='in')
  `;
}

async function savePushState(id: "last" | "denied", info: Record<string, unknown>) {
  await ensurePbxCallsSchema();
  const sql = getSql();
  await sql`
    insert into crm.pbx_push_state(id,at,info) values (${id},now(),${sql.json(info as any)}::jsonb)
    on conflict (id) do update set at=excluded.at,info=excluded.info
  `;
}

export const notePushDenied = (scheme: string) => savePushState("denied", { scheme });

/** رسالة لحظية من السنترال: نضيف أطرافها، ونعيد تصنيف المكالمة من كل أطرافها اللي وصلت. */
export async function receivePushedLegs(rawRows: CdrRow[], info: Record<string, unknown>) {
  await savePushState("last", { ...info, legs: rawRows.length });
  if (!rawRows.length) return 0;
  const rows = cleanRows(rawRows).filter((row) => row[0] || row[1]);
  const keys = [...new Set(rows.map((row) => row[0] || row[1]))].sort();
  const users = await linkedUsers();
  const userByExtension = new Map(users.map((user) => [user.extension, user.id]));
  return getSql().begin(async (tx: any) => {
    for (const key of keys) await tx`select pg_advisory_xact_lock(hashtext(${`pbx:${key}`}))`;
    for (const row of rows) {
      // الطرف بيتعرف بمعرفه ورقم الطرف التاني؛ إعادة إرساله ما تكررهوش.
      await tx`
        insert into crm.pbx_legs(session,leg,data) values (${row[0] || row[1]},${[row[1], row[2], row[3], row[4], row[7], row[8]].join("|")},${tx.json(row)}::jsonb)
        on conflict (session,leg) do update set data=excluded.data
      `;
    }
    const legs = await tx`select data from crm.pbx_legs where session=any(${keys}::text[])`;
    const start = Date.parse(PBX_TEST_START);
    const calls = classifyCdr(legs.map((leg: any) => leg.data as CdrRow), userByExtension.keys()).filter((call) => Date.parse(call.startedAt) >= start);
    if (!calls.length) return 0;
    const payload = calls.map((call) => ({ ...call, userId: userByExtension.get(call.extension) || null }));
    const saved = await tx`
      insert into crm.pbx_calls(call_key,extension,user_id,direction,answered,started_at,talk_seconds,customer_phone)
      select x."callKey",x.extension,x."userId",x.direction,x.answered,x."startedAt",x."talkSeconds",x.phone
      from jsonb_to_recordset(${tx.json(payload as any)}::jsonb)
        as x("callKey" text,extension text,"userId" uuid,direction text,answered boolean,"startedAt" timestamptz,"talkSeconds" integer,phone text)
      on conflict (call_key,extension) do update set
        answered=crm.pbx_calls.answered or excluded.answered,
        talk_seconds=greatest(crm.pbx_calls.talk_seconds,excluded.talk_seconds),
        started_at=least(crm.pbx_calls.started_at,excluded.started_at)
      returning extension
    `;
    await dropSupersededMissed(tx, keys);
    return saved.filter((row: any) => row.extension !== OTHER_EXTENSION).length;
  });
}

/** نبضة السحب التلقائي (office = برنامج المكتب، email = سجل بالإيميل): تتسجل حتى لو مفيش مكالمات جديدة علشان الشاشة تبين لو وقف. */
export async function markAgentSeen(source: "office" | "email" | "push") {
  await ensurePbxCallsSchema();
  await getSql()`
    insert into crm.pbx_agent_state(id,last_seen_at) values (${source},now())
    on conflict (id) do update set last_seen_at=excluded.last_seen_at
  `;
}

export async function loadCalls(from: string, to: string) {
  await ensurePbxCallsSchema();
  const sql = getSql();
  const users = await linkedUsers();
  const rows = await sql<any[]>`
    select c.id::text,c.extension,c.user_id::text,u.full_name,c.direction,c.answered,c.started_at,c.talk_seconds,c.customer_phone,
      -- المكالمة اللي ماردش عليها حد أو العميل ماردش فيها تعتبر مقفولة لو حصل بعدها كلام مع نفس الرقم.
      exists(select 1 from crm.pbx_calls later where later.customer_phone=c.customer_phone and later.answered and later.started_at>c.started_at) as followed_up,
      exists(select 1 from crm.pbx_calls newer where newer.customer_phone=c.customer_phone and newer.started_at>c.started_at) as has_newer
    from crm.pbx_calls c left join core.users u on u.id=c.user_id
    where c.extension<>${OTHER_EXTENSION} and c.started_at>=${pbxVisibleFrom()}::timestamptz and (c.started_at at time zone 'Asia/Riyadh')::date between ${from}::date and ${to}::date
    order by c.started_at desc
    limit 5000
  `;
  const tails = [...new Set(rows.map((row) => String(row.customer_phone).slice(-9)))];
  const leads = tails.length ? await sql<any[]>`
    select distinct on (tail) right(regexp_replace(coalesce(l.phone_normalized,l.phone,''),'\\D','','g'),9) as tail,
      l.customer_name, coalesce(rep.full_name,'') as rep_name, l.status_label, l.updated_at
    from crm.leads l left join core.users rep on rep.id=l.assigned_to
    where not l.is_deleted and right(regexp_replace(coalesce(l.phone_normalized,l.phone,''),'\\D','','g'),9)=any(${tails}::text[])
    order by tail, l.updated_at desc
  ` : [];
  const customers = new Map(leads.map((row) => [String(row.tail), row]));
  const calls = rows.map((row) => {
    const tail = String(row.customer_phone).slice(-9);
    return {
      id: String(row.id), userId: row.user_id ? String(row.user_id) : "", agent: String(row.full_name || ""), extension: String(row.extension),
      direction: row.direction as PbxCall["direction"], answered: row.answered === true, startedAt: new Date(row.started_at).toISOString(),
      talkSeconds: Number(row.talk_seconds), phone: String(row.customer_phone), customer: String(customers.get(tail)?.customer_name || ""), inCrm: customers.has(tail),
      // من ملف العميل في CRM (أحدث سجل بنفس الرقم). الحالة الفاضية = «عميل جديد» زي باقي التقارير.
      crm: customers.has(tail) ? {
        rep: String(customers.get(tail).rep_name || ""), status: String(customers.get(tail).status_label || "").trim() || "عميل جديد",
        updatedAt: customers.get(tail).updated_at ? new Date(customers.get(tail).updated_at).toISOString() : "",
      } : null,
      needsCallback: !row.answered && !row.followed_up && !row.has_newer,
    };
  });
  const reps = users.map((user) => {
    const mine = calls.filter((call) => call.userId === user.id);
    return {
      id: user.id, name: user.name, extension: user.extension,
      inAnswered: mine.filter((call) => call.direction === "in").length,
      outTotal: mine.filter((call) => call.direction === "out").length,
      outAnswered: mine.filter((call) => call.direction === "out" && call.answered).length,
      talkSeconds: mine.reduce((sum, call) => sum + call.talkSeconds, 0),
      needsCallback: new Set(mine.filter((call) => call.needsCallback).map((call) => call.phone)).size,
    };
  });
  const [last] = await sql<any[]>`select max(started_at) as last_call, max(imported_at) as last_import from crm.pbx_calls where started_at>=${pbxVisibleFrom()}::timestamptz`;
  const [agentState] = await sql<any[]>`select id,last_seen_at from crm.pbx_agent_state order by last_seen_at desc limit 1`;
  return {
    agentSeenAt: agentState?.last_seen_at ? new Date(agentState.last_seen_at).toISOString() : null,
    agentSource: agentState?.id === "email" || agentState?.id === "push" ? agentState.id : "office",
    push: Object.fromEntries((await sql<any[]>`select id,at,info from crm.pbx_push_state`).map((row) => [row.id, { ...row.info, at: new Date(row.at).toISOString() }])),
    startDate: pbxVisibleFrom().slice(0, 10), testMode: pbxTestMode(), reps, calls,
    missedToCall: new Set(calls.filter((call) => call.direction === "missed" && call.needsCallback).map((call) => call.phone)).size,
    lastCallAt: last?.last_call ? new Date(last.last_call).toISOString() : null,
    lastImportAt: last?.last_import ? new Date(last.last_import).toISOString() : null,
  };
}

/** مكالمات عميل واحد لملفه، بنفس صلاحية رؤية العميل. المطابقة بآخر 9 أرقام من الجوال. */
export async function loadLeadCalls(user: Parameters<typeof userScope>[0], leadId: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(leadId)) return [];
  await ensurePbxCallsSchema();
  const sql = getSql();
  const scope = crmLeadScopeSql(sql, userScope(user));
  const rows = await sql<any[]>`
    select c.id::text,c.extension,u.full_name,c.direction,c.answered,c.started_at,c.talk_seconds
    from crm.leads l
    join crm.pbx_calls c on right(c.customer_phone,9)=right(regexp_replace(coalesce(l.phone_normalized,l.phone,''),'\\D','','g'),9)
    left join core.users u on u.id=c.user_id
    where l.id=${leadId}::uuid and not l.is_deleted and ${scope}
      and c.started_at>=${pbxVisibleFrom()}::timestamptz
      and length(regexp_replace(coalesce(l.phone_normalized,l.phone,''),'\\D','','g'))>=9
    order by c.started_at desc
    limit 50
  `;
  return rows.map((row) => ({
    id: String(row.id),
    agent: row.extension === OTHER_EXTENSION ? "" : String(row.full_name || ""),
    extension: row.extension === OTHER_EXTENSION ? "" : String(row.extension),
    direction: row.direction as PbxCall["direction"],
    answered: row.answered === true,
    startedAt: new Date(row.started_at).toISOString(),
    talkSeconds: Number(row.talk_seconds),
  }));
}
