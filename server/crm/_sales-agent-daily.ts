/**
 * التقرير اليومي لكل مندوب ولكل فرع (بتوقيت الرياض). حساب بالكود بدون API، وقراءة فقط، ولمدير النظام فقط.
 * المحتوى بيتبني من اللي المدير الذكي لقاه فعلاً: اللي مفيش عنده حاجة لافتة ما بيتكتبله حاجة.
 */
import { userScope } from "../_crm-utils.js";
import { isOverdue, loadPeople, readOnly, readOpenLeads, riyadhToday, waitingMinutes } from "./_sales-agent-data.js";
import { loadWorkCalendars, workingMinutes } from "./_sales-agent-hours.js";
import { firstResponses, median, verdictsByRep, workDuration, type CoachCase } from "./_sales-agent-weekly.js";
import { callsLine, type RepCalls } from "./_pbx-stats.js";
import type { Verdict } from "./_sales-agent-classify.js";

const DAY = 86_400_000;

export function dailyRange(raw: unknown, today = riyadhToday()) {
  const text = String(raw || "").trim();
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text));
  const day = valid && text <= today ? text : today;
  return { day, isToday: day === today, previous: new Date(Date.parse(`${day}T00:00:00Z`) - DAY).toISOString().slice(0, 10) };
}

type Waiting = { customer: string; minutes: number; days: number };
type Late = { customer: string; days: number };

export type DailyNumbers = {
  works: boolean; open: number; registered: number; sales: number; closures: number; quickClosures: number; silentClosures: number;
  review: number; alternative: number; praise: number; messagesSent: number; responseMinutes: number | null; responses: number;
  waiting: Waiting[]; late: Late[]; snapshot: boolean; calls?: RepCalls | null;
};

const names = (items: string[]) => items.slice(0, 3).map((name) => `«${name}»`).join("، ");
const customers = (n: number) => (n === 1 ? "عميل واحد" : n === 2 ? "عميلين" : n <= 10 ? `${n} عملاء` : `${n} عميل`);
const days = (n: number) => (n <= 0 ? "أقل من يوم" : n === 1 ? "يوم" : n === 2 ? "يومين" : `${n} ${n <= 10 ? "أيام" : "يوم"}`);

/** ملاحظات المندوب: كل سطر بيقول اللي لقيناه وبعده اللي يتعمل. */
export function dailyNotes(n: DailyNumbers) {
  const good: string[] = [];
  const focus: string[] = [];
  if (n.sales) good.push(n.sales === 1 ? "باع سيارة النهارده." : `باع ${n.sales} سيارات النهارده.`);
  if (n.praise) good.push(n.praise === 1 ? "عنده حالة إقفال شغلها ممتاز النهارده، تتعرض على زمايله." : `عنده ${n.praise} حالات إقفال شغلها ممتاز النهارده، تتعرض على زمايله.`);
  if (n.responses >= 2 && n.responseMinutes !== null && n.responseMinutes <= 30) good.push(`رد على العملاء الجداد بسرعة: أول رد في ${workDuration(Math.max(1, n.responseMinutes))} أو أقل.`);
  if (n.works && n.open > 0 && n.messagesSent === 0 && !n.calls?.outTotal && !n.calls?.inAnswered) focus.push(`ما بعتش ولا رسالة لعملاءه في الشات النهارده وعنده ${n.open === 1 ? "عميل واحد مفتوح" : `${customers(n.open)} مفتوحين`}. اسأله هل كان بيكلمهم تليفون، ولو آه يسجل النتيجة.`);
  if (n.calls?.needsCallback) focus.push(n.calls.needsCallback === 1 ? "عميل اتصل وماحدش رد ولسه ما اتكلمش معاه. يتصل بيه." : `${n.calls.needsCallback} أرقام اتصلت وماحدش رد ولسه ما اتكلمش معاها. يتصل بيها.`);
  if (n.snapshot && n.waiting.length) {
    const oldest = n.waiting[0];
    focus.push(`${n.waiting.length === 1 ? "عميل مستني رد" : `${customers(n.waiting.length)} مستنيين رد`}، أقدمهم «${oldest.customer}» مستني ${oldest.days >= 1 ? days(oldest.days) : workDuration(oldest.minutes)}. يرد عليهم أول حاجة بكرة.`);
  }
  if (n.snapshot && n.late.length) {
    const oldest = n.late[0];
    focus.push(`${n.late.length === 1 ? "متابعة فات ميعادها" : `${n.late.length} متابعات فات ميعادها`}، أقدمها «${oldest.customer}» من ${days(oldest.days)}. يكلمهم أو يحدد ميعاد جديد.`);
  }
  if (n.quickClosures) focus.push(`${n.quickClosures === 1 ? "قفل عميل" : `قفل ${n.quickClosures} عملاء`} في أول يومين من تسجيلهم. اسأله عن السبب قبل ما يتقفلوا نهائي.`);
  if (n.silentClosures) focus.push(`${n.silentClosures === 1 ? "قفل عميل" : `قفل ${n.silentClosures} عملاء`} من غير أي رسالة منه في الشات. لازم يكتب سبب الإقفال في الملاحظات.`);
  if (n.review) focus.push(n.review === 1 ? "إقفال واحد محتاج مراجعة معاه." : `${n.review} إقفالات محتاجة مراجعة معاه.`);
  if (n.alternative) focus.push(n.alternative === 1 ? "عميل اتقفل وكان ممكن يتعرض عليه بديل (سيارة أو قسط تاني)." : `${n.alternative} عملاء اتقفلوا وكان ممكن يتعرض عليهم بديل (سيارة أو قسط تاني).`);
  if (n.responses >= 3 && n.responseMinutes !== null && n.responseMinutes >= 120) focus.push(`العملاء الجداد استنوا ${workDuration(n.responseMinutes)} لحد أول رد. المفروض أقل من ساعة.`);
  return { good, focus };
}

export type BranchNumbers = {
  reps: number; registered: number; sales: number; closures: number; quickClosures: number; waiting: number; late: number;
  silentReps: string[]; waitingByRep: Array<{ name: string; count: number }>; lateByRep: Array<{ name: string; count: number }>; snapshot: boolean;
};

/** ملاحظات مدير الفرع: اللي يتصرف فيه بنفسه ومع مين. */
export function branchNotes(n: BranchNumbers) {
  const good: string[] = [];
  const focus: string[] = [];
  if (n.sales) good.push(n.sales === 1 ? "الفرع باع سيارة النهارده." : `الفرع باع ${n.sales} سيارات النهارده.`);
  if (n.snapshot && n.waiting) focus.push(`${customers(n.waiting)} مستنيين رد في الفرع، أكترهم عند ${names(n.waitingByRep.map((item) => `${item.name} (${item.count})`))}. تابع معاهم قبل ما العملاء يبردوا.`);
  if (n.snapshot && n.late) focus.push(`${n.late} متابعات فات ميعادها في الفرع، أكترها عند ${names(n.lateByRep.map((item) => `${item.name} (${item.count})`))}.`);
  if (n.silentReps.length) focus.push(`${names(n.silentReps)} ما بعتوش رسايل لعملاءهم النهارده وهما في دوامهم. اسألهم.`);
  if (n.quickClosures) focus.push(`${n.quickClosures} ${n.quickClosures === 1 ? "إقفال" : "إقفالات"} في أول يومين من التسجيل في الفرع. راجع أسبابها.`);
  if (!n.sales && n.registered >= 5) focus.push(`${customers(n.registered)} جداد النهارده ومفيش بيع. راجع جودة العملاء الجداد وسرعة الرد عليهم.`);
  return { good, focus };
}

export async function loadDaily(user: any, rawDay: unknown, now = new Date()) {
  const { day, isToday, previous } = dailyRange(rawDay, riyadhToday(now));
  const scope = userScope(user);
  const calendars = await loadWorkCalendars();
  const dayStart = Date.parse(`${day}T00:00:00+03:00`);
  const dayEnd = dayStart + DAY - 1;
  const [people, before, responses, verdicts] = await Promise.all([
    loadPeople(user, day, day), loadPeople(user, previous, previous),
    firstResponses(user, day, day, calendars), verdictsByRep(user, day, day),
  ]);
  const { open, sent } = await readOnly(async (sql) => ({
    open: isToday ? await readOpenLeads(sql, scope) : [],
    sent: await sql<{ assigned_to: string; total: number }[]>`
      select l.assigned_to::text,count(*)::int as total
      from crm.messages m
      join crm.conversations c on c.id=m.conversation_id
      join crm.leads l on l.id=c.lead_id and coalesce(l.is_deleted,false)=false and l.assigned_to is not null
      where m.direction='out' and coalesce(m.sender_type,'') not in ('bot','system')
        and coalesce(m.provider_status,'') not in ('failed','error','cancelled')
        and m.created_at >= (${day}::date::timestamp at time zone 'Asia/Riyadh')
        and m.created_at < ((${day}::date + 1)::timestamp at time zone 'Asia/Riyadh')
        and (${scope.all}::boolean or l.assigned_to=${scope.userId}::uuid or l.department_code=any(${scope.departmentCodes}::text[]))
      group by l.assigned_to
    `,
  }));
  const messages = new Map(sent.map((row) => [row.assigned_to, Number(row.total)]));
  const nowMs = now.getTime();
  const waitingBy = new Map<string, Waiting[]>();
  const lateBy = new Map<string, Late[]>();
  for (const row of open) {
    if (!row.assigned_to) continue;
    const minutes = waitingMinutes(row, nowMs, calendars);
    if (minutes > 0) {
      const list = waitingBy.get(row.assigned_to) || [];
      list.push({ customer: row.customer_name || "بدون اسم", minutes, days: Math.floor((nowMs - new Date(row.last_in as Date).getTime()) / DAY) });
      waitingBy.set(row.assigned_to, list);
    }
    if (isOverdue(row, nowMs)) {
      const list = lateBy.get(row.assigned_to) || [];
      list.push({ customer: row.customer_name || "بدون اسم", days: Math.floor((nowMs - new Date(row.follow_up_at as Date).getTime()) / DAY) });
      lateBy.set(row.assigned_to, list);
    }
  }
  for (const list of waitingBy.values()) list.sort((a, b) => b.minutes - a.minutes);
  for (const list of lateBy.values()) list.sort((a, b) => b.days - a.days);

  const prior = new Map(before.rows.map((row) => [row.id, row]));
  const persons = people.rows.map((person) => {
    const review = verdicts.get(person.id);
    const times = responses.get(person.id) || [];
    const numbers: DailyNumbers = {
      works: workingMinutes(dayStart, dayEnd, calendars, person.id) > 0,
      open: person.open, registered: person.registered, sales: person.sales, closures: person.closures,
      quickClosures: person.quickClosures, silentClosures: person.silentClosures,
      review: review?.review || 0, alternative: review?.alternative || 0, praise: review?.praise || 0,
      messagesSent: messages.get(person.id) || 0, responseMinutes: median(times), responses: times.length,
      waiting: waitingBy.get(person.id) || [], late: lateBy.get(person.id) || [], snapshot: isToday, calls: person.calls,
    };
    const order: Verdict[] = ["review", "alternative", "praise"];
    const cases: CoachCase[] = [...(review?.cases || [])].sort((a, b) => order.indexOf(a.verdict) - order.indexOf(b.verdict)).slice(0, 3);
    return {
      id: person.id, name: person.name, branch: person.branch, branchCode: person.branchCode, isManager: person.isManager,
      numbers, salesYesterday: prior.get(person.id)?.sales ?? 0, cases, ...dailyNotes(numbers), callsLine: person.calls ? callsLine(person.calls) : "المكالمات: مش مربوط بتحويلة.",
    };
  });

  const reps = persons.filter((person) => !person.isManager)
    .sort((a, b) => b.focus.length - a.focus.length || b.numbers.sales - a.numbers.sales || a.name.localeCompare(b.name, "ar"));

  const codes = [...new Set(persons.map((person) => person.branchCode).filter(Boolean))];
  const branches = codes.map((code) => {
    const team = persons.filter((person) => person.branchCode === code);
    const members = team.filter((person) => !person.isManager);
    const sum = (pick: (item: typeof team[number]) => number) => team.reduce((total, item) => total + pick(item), 0);
    const ranked = (pick: (item: typeof team[number]) => number) => team.map((item) => ({ name: item.name, count: pick(item) })).filter((item) => item.count > 0).sort((a, b) => b.count - a.count);
    const numbers: BranchNumbers = {
      reps: members.length, registered: sum((item) => item.numbers.registered), sales: sum((item) => item.numbers.sales),
      closures: sum((item) => item.numbers.closures), quickClosures: sum((item) => item.numbers.quickClosures),
      waiting: sum((item) => item.numbers.waiting.length), late: sum((item) => item.numbers.late.length),
      waitingByRep: ranked((item) => item.numbers.waiting.length), lateByRep: ranked((item) => item.numbers.late.length),
      silentReps: members.filter((item) => item.numbers.works && item.numbers.open > 0 && item.numbers.messagesSent === 0 && !item.numbers.calls?.outTotal && !item.numbers.calls?.inAnswered).map((item) => item.name),
      snapshot: isToday,
    };
    const own = team.filter((person) => person.isManager);
    return {
      branchCode: code, branch: team[0]?.branch || code, managers: own.map((person) => person.name),
      numbers, salesYesterday: team.reduce((total, item) => total + item.salesYesterday, 0),
      ...branchNotes(numbers),
      // لو مدير الفرع بيستقبل عملاء بنفسه: ملاحظاته الشخصية.
      managerOwn: own.filter((person) => person.good.length || person.focus.length).map((person) => ({ name: person.name, good: person.good, focus: person.focus })),
    };
  }).sort((a, b) => b.focus.length - a.focus.length || b.numbers.sales - a.numbers.sales);

  const needFollowUp = reps.filter((row) => row.focus.length).length;
  return {
    day, previous, isToday, generatedAt: now.toISOString(),
    summary: {
      reps: reps.length, needFollowUp, sales: persons.reduce((total, item) => total + item.numbers.sales, 0),
      registered: persons.reduce((total, item) => total + item.numbers.registered, 0),
      waiting: persons.reduce((total, item) => total + item.numbers.waiting.length, 0),
      late: persons.reduce((total, item) => total + item.numbers.late.length, 0),
      top: reps.filter((row) => row.focus.length).slice(0, 3).map((row) => ({ name: row.name, branch: row.branch, line: row.focus[0] })),
    },
    branches, reps,
  };
}
