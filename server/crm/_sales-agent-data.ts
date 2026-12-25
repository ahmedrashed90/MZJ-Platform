/**
 * مدير المبيعات الذكي — طبقة القراءة.
 * كل استعلام هنا يعمل داخل معاملة READ ONLY: الوكيل لا يغير عميلاً ولا حالة ولا تقييماً.
 */
import { getSql } from "../_db.js";
import { userScope, type Scope } from "../_crm-utils.js";
import { hasPermission } from "../_access-control.js";
import { loadCrmReportDataset } from "./reports.js";
import { readKpiEvaluationData } from "./kpi.js";
import { readSalesAgentSettings } from "./_sales-agent-settings.js";
import { loadClosuresReport } from "./_sales-agent-closures.js";
import { loadWorkCalendars, workingMinutes, type WorkCalendars } from "./_sales-agent-hours.js";
import { leadCallCounts, noCalls, repCallStats, type RepCalls } from "./_pbx-stats.js";
import { buildSalesInsights, previousPeriod, type SalesGroup } from "./_sales-agent-insights.js";

export const CLOSED_STATUS = "غير مؤهل";
const TERMINAL_STATUSES = ["تم البيع", "غير مؤهل"];
const SALES_DEPARTMENTS = ["cash_sales", "finance_sales"];

/** رسالة شكر أو موافقة قصيرة لا تنتظر رداً: كلمات مجاملة وإيموجي فقط، بلا سؤال. */
const ACK_WORDS = "تما+م|شكرا|مشكورين|مشكور|تسلمون|تسلم|يسلمو|يعطيكم|يعطيك|العافية|العافيه|الله|يعافيكم|يعافيك|جزاكم|جزاك|خيرا|خير|[اأ]وكي|[اأ]وك|okay|ok|thanks|thank|you|طيب|ماشي|حبيبي|[اأ]خوي|الغالي|[اإ]نشاءالله|[اإ]نشالله|[اإ]ن|شاء";
const ACK_EMOJI = "\\U0001F300-\\U0001FAFF\\u2600-\\u27BF";
const ACK_FULL = `^(${ACK_WORDS}|[\\s.,!،؛\\u200D\\uFE0F${ACK_EMOJI}])+$`;
const ACK_SOME = `(${ACK_WORDS}|[${ACK_EMOJI}])`;
export const QUICK_CLOSE_HOURS = 48;
export const BULK_CLOSE_MIN = 15;

type Sql = ReturnType<typeof getSql>;
type ScopeFilter = Pick<Scope, "all" | "includeAssigned" | "departmentCodes" | "branchCodes" | "branchRestricted" | "userId">;

export const SYSTEM_SCOPE: ScopeFilter = {
  all: true, includeAssigned: false, departmentCodes: [], branchCodes: [], branchRestricted: false,
  userId: "00000000-0000-4000-8000-000000000000",
};

export function riyadhToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function periodFrom(query: Record<string, unknown>) {
  const today = riyadhToday();
  const valid = (value: unknown) => {
    const text = String(value || "").trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text)) ? text : "";
  };
  let from = valid(query.from) || `${today.slice(0, 7)}-01`;
  let to = valid(query.to) || today;
  if (to < from) [from, to] = [to, from];
  return { from, to };
}

export function readOnly<T>(work: (sql: Sql) => Promise<T>): Promise<T> {
  return getSql().begin("read only", (tx) => work(tx as unknown as Sql)) as Promise<T>;
}

/** العملاء الداخلون في نطاق المستخدم، مع فرع المندوب الحالي. */
function scopedLeads(sql: Sql, scope: ScopeFilter) {
  return sql`
    select * from (
      select l.id,l.customer_name,l.status_label,l.department_code,l.assigned_to,l.follow_up_at,
        coalesce(l.registered_at,l.created_at) as registered_at,
        case when l.assigned_to is null then nullif(l.branch_code,'')
        else coalesce(
          (select b.code from core.user_system_branches usb join core.branches b on b.id=usb.branch_id and b.is_active=true
           where usb.user_id=l.assigned_to and usb.system_code='crm' order by usb.is_primary desc,b.sort_order,b.name limit 1),
          nullif(l.branch_code,'')
        ) end as branch_code
      from crm.leads l
      where coalesce(l.is_deleted,false)=false and l.department_code=any(${SALES_DEPARTMENTS}::text[])
    ) x
    where ${scope.all}::boolean
      or (${scope.includeAssigned}::boolean and x.assigned_to=${scope.userId}::uuid)
      or (x.department_code=any(${scope.departmentCodes}::text[])
          and (not ${scope.branchRestricted}::boolean or x.branch_code=any(${scope.branchCodes}::text[])))
  `;
}

export type OpenLeadRow = {
  id: string; customer_name: string | null; status_label: string | null; department_code: string;
  assigned_to: string | null; agent_name: string | null; branch_code: string | null; branch_name: string | null;
  follow_up_at: Date | null; last_in: Date | null; last_human_out: Date | null;
};

export async function readOpenLeads(sql: Sql, scope: ScopeFilter) {
  return sql<OpenLeadRow[]>`
    with open_leads as (
      select * from (${scopedLeads(sql, scope)}) s
      where coalesce(s.status_label,'') <> all(${TERMINAL_STATUSES}::text[])
    ), traffic as (
      select c.lead_id,
        -- «تمام» و«شكراً» بعد رد الموظف لا تُعد انتظاراً، إلا لو كانت جواباً على سؤال منه.
        max(m.created_at) filter (where m.direction='in' and not (
          regexp_replace(lower(coalesce(m.body,'')),'[\\u064B-\\u065F\\u0640]','','g') ~ ${ACK_FULL}
          and lower(coalesce(m.body,'')) ~ ${ACK_SOME}
          and coalesce((
            select p.body !~ '[?؟]' from crm.messages p
            where p.conversation_id=m.conversation_id and p.direction='out' and p.created_at < m.created_at
              and coalesce(p.sender_type,'') not in ('bot','system')
              and coalesce(p.provider_status,'') not in ('failed','error','cancelled')
            order by p.created_at desc limit 1
          ),false)
        )) as last_in,
        max(m.created_at) filter (where m.direction='out' and coalesce(m.sender_type,'') not in ('bot','system')
          and coalesce(m.provider_status,'') not in ('failed','error','cancelled')) as last_human_out
      from crm.messages m
      join crm.conversations c on c.id=m.conversation_id
      where c.lead_id in (select id from open_leads)
      group by c.lead_id
    )
    select o.id::text,o.customer_name,o.status_label,o.department_code,o.assigned_to::text,
      u.full_name as agent_name,o.branch_code,b.name as branch_name,o.follow_up_at,t.last_in,t.last_human_out
    from open_leads o
    left join traffic t on t.lead_id=o.id
    left join core.users u on u.id=o.assigned_to
    left join core.branches b on b.code=o.branch_code
  `;
}

export type ClosureRow = {
  event_id: string; lead_id: string; customer_name: string | null; closed_at: Date; registered_at: Date | null;
  actor_id: string | null; actor_name: string | null; assigned_to: string | null; agent_name: string | null;
  branch_code: string | null; branch_name: string | null; note: string | null; human_messages_before: number;
};

export async function readClosures(sql: Sql, scope: ScopeFilter, from: string, to: string) {
  return sql<ClosureRow[]>`
    with scoped as (${scopedLeads(sql, scope)}),
    closed as (
      -- إقفال واحد لكل عميل: آخر انتقال له إلى «غير مؤهل» داخل الفترة.
      select distinct on (e.lead_id) e.id::text as event_id,e.lead_id,e.created_at as closed_at,e.actor_id,e.actor_name,e.note
      from crm.lead_events e
      join scoped s on s.id=e.lead_id
      where e.new_status=${CLOSED_STATUS} and e.old_status is distinct from ${CLOSED_STATUS}
        and e.created_at >= (${from}::date::timestamp at time zone 'Asia/Riyadh')
        and e.created_at < ((${to}::date + 1)::timestamp at time zone 'Asia/Riyadh')
      order by e.lead_id,e.created_at desc
    )
    select c.event_id,c.lead_id::text,s.customer_name,c.closed_at,s.registered_at,c.actor_id::text,
      coalesce(actor.full_name,c.actor_name) as actor_name,s.assigned_to::text,u.full_name as agent_name,
      s.branch_code,b.name as branch_name,c.note,
      (select count(*)::int from crm.messages m join crm.conversations cv on cv.id=m.conversation_id
        where cv.lead_id=c.lead_id and m.direction='out' and coalesce(m.sender_type,'') not in ('bot','system')
          and m.created_at <= c.closed_at) as human_messages_before
    from closed c
    join scoped s on s.id=c.lead_id
    left join core.users u on u.id=s.assigned_to
    left join core.users actor on actor.id=c.actor_id
    left join core.branches b on b.code=s.branch_code
    order by c.closed_at desc
  `;
}

const HOUR = 3_600_000;

export function isUnanswered(row: Pick<OpenLeadRow, "last_in" | "last_human_out">) {
  if (!row.last_in) return false;
  return !row.last_human_out || new Date(row.last_in).getTime() > new Date(row.last_human_out).getTime();
}

/** دقائق الانتظار المحسوبة على المندوب؛ صفر لو الرسالة وصلت بره دوامه ولسه دوامه ما بدأش. */
export function waitingMinutes(row: Pick<OpenLeadRow, "last_in" | "last_human_out" | "assigned_to">, now: number, calendars: WorkCalendars) {
  if (!isUnanswered(row)) return 0;
  return workingMinutes(new Date(row.last_in as Date).getTime(), now, calendars, row.assigned_to);
}

export function isOverdue(row: Pick<OpenLeadRow, "follow_up_at">, now: number) {
  return Boolean(row.follow_up_at) && new Date(row.follow_up_at as Date).getTime() < now;
}

export function isQuickClose(row: Pick<ClosureRow, "closed_at" | "registered_at">) {
  if (!row.registered_at) return false;
  const age = new Date(row.closed_at).getTime() - new Date(row.registered_at).getTime();
  return age >= 0 && age <= QUICK_CLOSE_HOURS * HOUR;
}

/** أيام أقفل فيها نفس المستخدم عدداً كبيراً من العملاء. */
export function bulkCloseDays(rows: Array<Pick<ClosureRow, "closed_at" | "actor_id" | "actor_name">>) {
  const groups = new Map<string, { day: string; actorId: string; actorName: string; count: number }>();
  for (const row of rows) {
    if (!row.actor_id) continue;
    const day = riyadhToday(new Date(row.closed_at));
    const key = `${row.actor_id}|${day}`;
    const item = groups.get(key) || { day, actorId: row.actor_id, actorName: row.actor_name || "غير محدد", count: 0 };
    item.count += 1;
    groups.set(key, item);
  }
  return [...groups.values()].filter((item) => item.count >= BULK_CLOSE_MIN).sort((a, b) => b.day.localeCompare(a.day) || b.count - a.count);
}

export async function loadLive(scope: ScopeFilter, now = new Date()) {
  const today = riyadhToday(now);
  const weekAgo = riyadhToday(new Date(now.getTime() - 6 * 24 * HOUR));
  const calendars = await loadWorkCalendars();
  const { open, closures, salesToday } = await readOnly(async (sql) => {
    const open = await readOpenLeads(sql, scope);
    const closures = await readClosures(sql, scope, weekAgo, today);
    const [sales] = await sql<{ total: number }[]>`
      select coalesce(sum(greatest(st.quantity,1)),0)::int as total
      from crm.sales_transactions st
      join (${scopedLeads(sql, scope)}) s on s.id=st.lead_id
      where coalesce(st.is_cancelled,false)=false
        and (st.sale_at at time zone 'Asia/Riyadh')::date=${today}::date
    `;
    return { open, closures, salesToday: Number(sales?.total || 0) };
  });

  const nowMs = now.getTime();
  const card = (row: OpenLeadRow, since: Date | null) => ({
    id: row.id, customer: row.customer_name || "بدون اسم", status: row.status_label || "—",
    agent: row.agent_name || "غير موزع", branch: row.branch_name || row.branch_code || "—",
    hours: since ? Math.max(0, Math.floor((nowMs - new Date(since).getTime()) / HOUR)) : 0,
  });
  const byWait = (a: { hours: number }, b: { hours: number }) => b.hours - a.hours;
  const silent = open.filter(isUnanswered);
  // الانتظار على المندوب بساعات دوامه فقط. نافذة واتساب تفضل بالساعة الفعلية.
  const unanswered = silent
    .map((row) => ({ row, minutes: waitingMinutes(row, nowMs, calendars) }))
    .filter((item) => item.minutes > 0)
    .sort((a, b) => b.minutes - a.minutes)
    .map((item) => ({ ...card(item.row, item.row.last_in), hours: Math.floor(item.minutes / 60), days: Math.floor((nowMs - new Date(item.row.last_in as Date).getTime()) / (24 * HOUR)) }));
  const overdue = open.filter((row) => isOverdue(row, nowMs)).map((row) => card(row, row.follow_up_at)).sort(byWait);
  const closing = silent.map((row) => card(row, row.last_in)).sort(byWait).filter((row) => row.hours >= 18 && row.hours < 24);
  const closuresToday = closures.filter((row) => riyadhToday(new Date(row.closed_at)) === today);
  const quick = closures.filter(isQuickClose);

  return {
    generatedAt: now.toISOString(),
    totals: {
      open: open.length, unanswered: unanswered.length, offHours: silent.length - unanswered.length, overdue: overdue.length, windowClosing: closing.length,
      closuresToday: closuresToday.length, salesToday, quickClosures7d: quick.length,
    },
    unanswered: unanswered.slice(0, 200),
    overdue: overdue.slice(0, 200),
    windowClosing: closing.slice(0, 200),
    quickClosures: quick.slice(0, 200).map((row) => ({
      id: row.lead_id, eventId: row.event_id, customer: row.customer_name || "بدون اسم", agent: row.agent_name || "غير موزع",
      closedBy: row.actor_name || "—", branch: row.branch_name || row.branch_code || "—",
      hours: Math.floor((new Date(row.closed_at).getTime() - new Date(row.registered_at as Date).getTime()) / HOUR),
      humanMessages: row.human_messages_before,
    })),
    bulkClosures: bulkCloseDays(closures),
  };
}

type Person = {
  id: string; name: string; branch: string; branchCode: string; isManager: boolean;
  open: number; unanswered: number; overdue: number; late: number; closures: number; quickClosures: number; silentClosures: number;
  sales: number; registered: number; buyers: number; conversion: number;
  kpi: null | { rate: number; rating: string; from: string; to: string };
  calls: RepCalls | null;
};

function dateText(value: unknown) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value || "").slice(0, 10);
}

export async function branchManagerIds() {
  const rows = await readOnly((sql) => sql<{ id: string }[]>`
    select u.id::text from core.users u
    where u.is_active=true and coalesce(u.is_archived,false)=false
      and (
        exists (select 1 from core.user_systems us join core.roles r on r.id=us.role_id
          where us.user_id=u.id and us.system_code='crm' and us.is_enabled=true and r.code='branch_manager')
        or exists (select 1 from core.user_roles ur join core.roles r on r.id=ur.role_id
          where ur.user_id=u.id and r.code='branch_manager')
      )
  `);
  return new Set(rows.map((row) => row.id));
}

/** أداء كل من يستقبل عملاء في النطاق، ما عدا المستبعدين من المتابعة. مديرو الفروع معلَّمون بـ isManager. */
export async function loadPeople(user: any, from: string, to: string) {
  const scope = userScope(user);
  const dataset = await loadCrmReportDataset(user, { from, to });
  const { open, closures } = await readOnly(async (sql) => ({
    open: await readOpenLeads(sql, scope),
    closures: await readClosures(sql, scope, from, to),
  }));
  const showKpi = hasPermission(user, "crm.kpi.view");
  const kpiData = await readKpiEvaluationData(getSql(), user, from, to, "", "");

  const [{ excludedUserIds }, managerIds, calendars] = await Promise.all([readSalesAgentSettings(), branchManagerIds(), loadWorkCalendars()]);
  const excluded = new Set(excludedUserIds);
  const people = new Map<string, Person>();
  for (const agent of kpiData.agents) {
    if (excluded.has(String(agent.id))) continue;
    people.set(String(agent.id), {
      id: String(agent.id), name: agent.full_name, branch: agent.branch_name || agent.branch_code || "—", branchCode: agent.branch_code || "", isManager: managerIds.has(String(agent.id)),
      open: 0, unanswered: 0, overdue: 0, late: 0, closures: 0, quickClosures: 0, silentClosures: 0,
      sales: 0, registered: 0, buyers: 0, conversion: 0, kpi: null, calls: null,
    });
  }
  const now = Date.now();
  for (const row of open) {
    const person = row.assigned_to ? people.get(row.assigned_to) : null;
    if (!person) continue;
    person.open += 1;
    const waiting = waitingMinutes(row, now, calendars) > 0, overdue = isOverdue(row, now);
    if (waiting) person.unanswered += 1;
    if (overdue) person.overdue += 1;
    // التقييم بيعدّ العميل مرة واحدة حتى لو منتظر رد ومتابعته متأخرة معًا؛ التنبيهين فوق منفصلين.
    if (waiting || overdue) person.late += 1;
  }
  // calls تفضل null للي مالوش تحويلة: «مش مربوط» مش «صفر مكالمات».
  const [repCalls, closureCalls] = await Promise.all([repCallStats(from, to), leadCallCounts(closures.map((row) => row.lead_id))]);
  for (const person of people.values()) person.calls = repCalls.get(person.id) || null;
  for (const row of closures) {
    const person = row.assigned_to ? people.get(row.assigned_to) : null;
    if (!person) continue;
    person.closures += 1;
    if (isQuickClose(row)) person.quickClosures += 1;
    if (!row.human_messages_before && !closureCalls.get(row.lead_id)?.answered) person.silentClosures += 1;
  }
  for (const fact of dataset.reportFacts) {
    const person = fact.assigned_to ? people.get(String(fact.assigned_to)) : null;
    if (person) person.sales += Math.max(1, Number(fact.quantity || 1));
  }
  for (const row of dataset.reportRows) {
    const person = row.current_assigned_to ? people.get(String(row.current_assigned_to)) : null;
    if (person) {
      person.registered += 1;
      if (row.bought) person.buyers += 1;
    }
  }
  if (showKpi) {
    // الصفوف مرتبة من الأحدث؛ أول تقييم لكل مندوب هو آخر تقييم داخل الفترة.
    for (const row of kpiData.rows) {
      const person = people.get(String(row.user_id));
      if (person && !person.kpi) person.kpi = { rate: Math.round(Number(row.total_score || 0)), rating: row.rating || "—", from: dateText(row.period_start), to: dateText(row.period_end) };
    }
  }
  const rows = [...people.values()].map((person) => ({
    ...person, conversion: person.registered ? Math.round((person.buyers / person.registered) * 1000) / 10 : 0,
  })).sort((a, b) => b.sales - a.sales || a.name.localeCompare(b.name, "ar"));
  return { from, to, showKpi, rows, evaluatedIds: [...new Set(kpiData.rows.map((row: any) => String(row.user_id)))] };
}

type People = Awaited<ReturnType<typeof loadPeople>>;

export async function loadReps(user: any, from: string, to: string, people?: People) {
  const data = people || await loadPeople(user, from, to);
  return { from: data.from, to: data.to, showKpi: data.showKpi, rows: data.rows.filter((row) => !row.isManager) };
}

export async function loadManagers(user: any, from: string, to: string, people?: People) {
  const reps = people || await loadPeople(user, from, to);
  const branchCodes = [...new Set(reps.rows.map((row) => row.branchCode).filter(Boolean))];
  const managers = branchCodes.length ? await readOnly((sql) => sql<{ id: string; full_name: string; branch_code: string }[]>`
    select distinct u.id::text,u.full_name,b.code as branch_code
    from core.users u
    join lateral (
      select b.code from core.user_system_branches usb join core.branches b on b.id=usb.branch_id and b.is_active=true
      where usb.user_id=u.id and usb.system_code='crm' order by usb.is_primary desc,b.sort_order,b.name limit 1
    ) b on true
    where u.is_active=true and coalesce(u.is_archived,false)=false and b.code=any(${branchCodes}::text[])
      and (
        exists (select 1 from core.user_systems us join core.roles r on r.id=us.role_id
          where us.user_id=u.id and us.system_code='crm' and us.is_enabled=true and r.code='branch_manager')
        or exists (select 1 from core.user_roles ur join core.roles r on r.id=ur.role_id
          where ur.user_id=u.id and r.code='branch_manager')
      )
  `) : [];
  const evaluated = new Set(reps.evaluatedIds);
  const rows = branchCodes.map((code) => {
    // الفريق كله (بالمدير) للأرقام المجمعة، والمناديب وحدهم للعدد والتقييم.
    const team = reps.rows.filter((row) => row.branchCode === code);
    const members = team.filter((row) => !row.isManager);
    const sum = (pick: (row: Person) => number) => team.reduce((total, row) => total + pick(row), 0);
    const bosses = managers.filter((row) => row.branch_code === code);
    return {
      branchCode: code, branch: team[0]?.branch || code,
      managers: bosses.map((row) => row.full_name),
      reps: members.length,
      repNames: members.map((row) => row.name),
      managerSales: team.filter((row) => row.isManager).reduce((total, row) => total + row.sales, 0),
      open: sum((row) => row.open), unanswered: sum((row) => row.unanswered), overdue: sum((row) => row.overdue),
      closures: sum((row) => row.closures), quickClosures: sum((row) => row.quickClosures), silentClosures: sum((row) => row.silentClosures),
      sales: sum((row) => row.sales),
      evaluated: members.filter((row) => evaluated.has(row.id)).map((row) => row.name),
      notEvaluated: members.filter((row) => !evaluated.has(row.id)).map((row) => row.name),
      stuck: team.filter((row) => row.unanswered || row.overdue)
        .map((row) => ({ name: row.name, unanswered: row.unanswered, overdue: row.overdue }))
        .sort((a, b) => (b.unanswered + b.overdue) - (a.unanswered + a.overdue)),
    };
  }).sort((a, b) => b.sales - a.sales);
  return { from, to, showKpi: reps.showKpi, rows };
}

export async function loadSales(user: any, from: string, to: string) {
  const before = previousPeriod(from, to);
  const [dataset, previous] = await Promise.all([
    loadCrmReportDataset(user, { from, to }), loadCrmReportDataset(user, { from: before.from, to: before.to }),
  ]);
  const { makeMetrics } = dataset;
  // التحويل = عملاء اشتروا ÷ عملاء. عدد السيارات يُعرض منفصلاً، فعميل جملة قد يشتري أكثر من سيارة.
  const measure = (name: string, rows: any[], facts: any[]): SalesGroup => {
    const metrics = makeMetrics(rows, facts);
    return { name, customers: metrics.total, buyers: metrics.buyers, sold: metrics.sold, notQualified: metrics.notQualified,
      conversion: metrics.total ? Math.round((metrics.buyers / metrics.total) * 1000) / 10 : 0 };
  };
  const group = (rowKey: (row: any) => string, factKey: (fact: any) => string) => {
    const map = new Map<string, { rows: any[]; facts: any[] }>();
    const at = (key: string) => {
      const name = String(key || "").trim() || "غير محدد";
      if (!map.has(name)) map.set(name, { rows: [], facts: [] });
      return map.get(name)!;
    };
    for (const row of dataset.reportRows) at(rowKey(row)).rows.push(row);
    for (const fact of dataset.reportFacts) at(factKey(fact)).facts.push(fact);
    return [...map.entries()].map(([name, item]) => measure(name, item.rows, item.facts))
      .sort((a, b) => b.buyers - a.buyers || b.customers - a.customers);
  };
  const statuses = new Map<string, number>();
  for (const row of dataset.reportRows) {
    const label = row.bought ? "تم البيع" : String(row.status_label || "").trim() || "بدون حالة";
    statuses.set(label, (statuses.get(label) || 0) + 1);
  }
  const department = (code: unknown) => {
    const value = String(code || "");
    if (value === "finance_sales" || value === "call_center") return "تمويل";
    if (value === "cash_sales") return "كاش";
    if (value.startsWith("wholesale")) return "جملة";
    if (value === "customer_service") return "خدمة العملاء";
    return value;
  };
  // القسم من ملف العميل نفسه: البيعة تُسجل على قسم المندوب، فبيع عميل التمويل كان يظهر «كاش».
  const ids = [...new Set([...dataset.reportRows.map((row: any) => String(row.id)), ...dataset.reportFacts.map((fact: any) => String(fact.lead_id || ""))].filter(Boolean))];
  const leadDepartments = new Map(ids.length ? (await readOnly((sql) => sql<{ id: string; department_code: string | null }[]>`
    select id::text,department_code from crm.leads where id=any(${ids}::uuid[])
  `)).map((row) => [row.id, row.department_code]) : []);
  const totals = measure("الكل", dataset.reportRows, dataset.reportFacts);
  const branches = group((row) => row.branch_name || row.branch_code, (fact) => fact.branch_name || fact.branch_code);
  const sources = group((row) => row.source_name, (fact) => fact.source_name);
  const statusRows = [...statuses.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
  const closures = hasPermission(user, "crm.sales_agent.closures") ? (await loadClosuresReport(user, from, to)).cases : null;
  return {
    from, to,
    totals: { ...totals, earlierBuyers: makeMetrics(dataset.reportRows, dataset.reportFacts).earlierBuyers },
    insights: buildSalesInsights({
      totals, branches, sources, statuses: statusRows, closures,
      previous: { sold: previous.makeMetrics(previous.reportRows, previous.reportFacts).sold, ...before },
    }),
    branches,
    departments: group((row) => department(leadDepartments.get(String(row.id)) || row.department_code), (fact) => department(leadDepartments.get(String(fact.lead_id || "")) || fact.department_code)),
    sources,
    statuses: statusRows,
  };
}
