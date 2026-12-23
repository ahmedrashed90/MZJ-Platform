/**
 * التقرير الأسبوعي لكل مندوب (السبت إلى الجمعة، بتوقيت الرياض). حساب بالكود بدون API، وقراءة فقط.
 */
import { userScope } from "../_crm-utils.js";
import { loadPeople, readClosures, readOnly, riyadhToday } from "./_sales-agent-data.js";
import { loadWorkCalendars, workingMinutes, type WorkCalendars } from "./_sales-agent-hours.js";
import { ensureSalesAgentFeedback } from "./_sales-agent-feedback.js";
import { ensureClosureReviews } from "./_sales-agent-closures.js";
import type { Verdict } from "./_sales-agent-classify.js";

const DAY = 86_400_000;

function shiftDate(date: string, days: number) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

/** offset=0 الأسبوع الجاري لحد النهارده، 1 آخر أسبوع كامل، وهكذا. */
export function weekRange(offset: number, today = riyadhToday()) {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  const start = shiftDate(today, -((weekday + 1) % 7) - 7 * offset);
  const end = shiftDate(start, 6);
  return { from: start, to: end > today ? today : end };
}

export function median(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

/** وسيط أول رد بشري (بدقائق دوام المندوب) على العملاء الذين أرسلوا أول رسالة لهم داخل الفترة. */
export async function firstResponses(user: any, from: string, to: string, calendars: WorkCalendars) {
  const scope = userScope(user);
  const rows = await readOnly((sql) => sql<{ assigned_to: string; first_in: Date; first_out: Date }[]>`
    with firsts as (
      select c.lead_id,min(m.created_at) as first_in
      from crm.messages m join crm.conversations c on c.id=m.conversation_id
      where m.direction='in' and c.lead_id is not null
      group by c.lead_id
      having min(m.created_at) >= (${from}::date::timestamp at time zone 'Asia/Riyadh')
        and min(m.created_at) < ((${to}::date + 1)::timestamp at time zone 'Asia/Riyadh')
    )
    select l.assigned_to::text,f.first_in,o.first_out
    from firsts f
    join crm.leads l on l.id=f.lead_id and coalesce(l.is_deleted,false)=false and l.assigned_to is not null
    join lateral (
      select min(m.created_at) as first_out
      from crm.messages m join crm.conversations c on c.id=m.conversation_id
      where c.lead_id=f.lead_id and m.direction='out' and m.created_at > f.first_in
        and coalesce(m.sender_type,'') not in ('bot','system')
        and coalesce(m.provider_status,'') not in ('failed','error','cancelled')
    ) o on o.first_out is not null
    where (${scope.all}::boolean or l.assigned_to=${scope.userId}::uuid or l.department_code=any(${scope.departmentCodes}::text[]))
  `);
  const byUser = new Map<string, number[]>();
  for (const row of rows) {
    const list = byUser.get(row.assigned_to) || [];
    list.push(workingMinutes(new Date(row.first_in).getTime(), new Date(row.first_out).getTime(), calendars, row.assigned_to));
    byUser.set(row.assigned_to, list);
  }
  return byUser;
}

export type CoachCase = { customer: string; summary: string; verdict: Verdict };

export async function verdictsByRep(user: any, from: string, to: string) {
  await ensureClosureReviews();
  await ensureSalesAgentFeedback();
  const rows = await readOnly(async (sql) => {
    const closures = await readClosures(sql, userScope(user), from, to);
    if (!closures.length) return [];
    const reviews = await sql<{ event_id: string; verdict: Verdict; summary: string }[]>`
      select r.event_id,coalesce(f.verdict,r.verdict) as verdict,coalesce(nullif(f.note,''),r.summary) as summary
      from crm.sales_agent_closure_reviews r
      left join crm.sales_agent_feedback f on f.event_id=r.event_id
      where r.event_id=any(${closures.map((row) => row.event_id)}::text[])
    `;
    const byEvent = new Map(reviews.map((row) => [row.event_id, row]));
    return closures.flatMap((row) => {
      const review = byEvent.get(row.event_id);
      return review && row.assigned_to ? [{ userId: row.assigned_to, customer: row.customer_name || "بدون اسم", ...review }] : [];
    });
  });
  const byUser = new Map<string, { review: number; alternative: number; praise: number; cases: CoachCase[] }>();
  for (const row of rows) {
    const item = byUser.get(row.userId) || { review: 0, alternative: 0, praise: 0, cases: [] };
    if (row.verdict === "review" || row.verdict === "alternative" || row.verdict === "praise") {
      item[row.verdict] += 1;
      item.cases.push({ customer: row.customer, summary: row.summary, verdict: row.verdict });
    }
    byUser.set(row.userId, item);
  }
  return byUser;
}

/** مدة بدقائق الدوام بصيغة مفهومة. يوم الشغل 9 ساعات. */
export function workDuration(minutes: number) {
  if (minutes < 60) return minutes <= 1 ? "دقيقة" : minutes === 2 ? "دقيقتين" : `${minutes} ${minutes <= 10 ? "دقايق" : "دقيقة"}`;
  if (minutes < 540) {
    const hours = Math.round(minutes / 60);
    return hours === 1 ? "ساعة شغل" : hours === 2 ? "ساعتين شغل" : `${hours} ساعات شغل`;
  }
  const days = Math.round(minutes / 540);
  return days === 1 ? "يوم شغل كامل" : days === 2 ? "يومين شغل" : `${days} ${days <= 10 ? "أيام" : "يوم"} شغل`;
}

export type WeeklyNumbers = {
  registered: number; sales: number; closures: number; quickClosures: number; silentClosures: number;
  review: number; alternative: number; praise: number; responseMinutes: number | null; responses: number;
};

export function weeklyNotes(now: WeeklyNumbers, before: WeeklyNumbers) {
  const good: string[] = [];
  const focus: string[] = [];
  if (now.sales > before.sales) good.push(`مبيعاته طلعت من ${before.sales} لـ${now.sales}.`);
  if (now.sales < before.sales) focus.push(`مبيعاته نزلت من ${before.sales} لـ${now.sales}. راجع معاه العملاء المفتوحين واحد واحد.`);
  if (!now.sales && !before.sales && now.registered >= 10) focus.push(`${now.registered} عميل جديد ومفيش بيع أسبوعين ورا بعض. اقعد معاه في مكالمة أو اتنين مع عميل حقيقي.`);
  if (now.praise) good.push(now.praise === 1 ? "عنده حالة شغل ممتاز تتعرض على زمايله." : `عنده ${now.praise} حالات شغل ممتاز تتعرض على زمايله.`);
  if (now.review) focus.push(now.review === 1 ? "إقفال واحد محتاج مراجعة معاه." : `${now.review} إقفالات محتاجة مراجعة معاه.`);
  if (now.alternative) focus.push(now.alternative === 1 ? "عميل اتقفل وكان ممكن يتعرض عليه بديل. دربه على عرض سيارة أو قسط تاني قبل الإقفال." : `${now.alternative} عملاء اتقفلوا وكان ممكن يتعرض عليهم بديل. دربه على عرض سيارة أو قسط تاني قبل الإقفال.`);
  if (now.closures >= 5 && now.silentClosures * 2 >= now.closures) focus.push(`${now.silentClosures} من ${now.closures} إقفال من غير أي رسالة منه في الشات. لو بيكلمهم تليفون، لازم يكتب نتيجة المكالمة.`);
  if (now.responses >= 3 && now.responseMinutes !== null) {
    if (now.responseMinutes <= 30) good.push(`سريع في الرد: أغلب عملاءه بيرد عليهم أول مرة في ${workDuration(Math.max(1, now.responseMinutes))} أو أقل.`);
    else if (now.responseMinutes >= 120) focus.push(`بيتأخر في الرد: نص عملاءه أو أكتر بيبعتوا ويستنوا ${workDuration(now.responseMinutes)} لحد ما يرد عليهم أول مرة (من غير الراحة والإجازة). المفروض يرد في أقل من ساعة.`);
  }
  return { good, focus };
}

export async function loadWeekly(user: any, offset: number) {
  const week = weekRange(offset);
  const previous = weekRange(offset + 1);
  const calendars = await loadWorkCalendars();
  const [current, past, responses, pastResponses, verdicts, pastVerdicts] = await Promise.all([
    loadPeople(user, week.from, week.to), loadPeople(user, previous.from, previous.to),
    firstResponses(user, week.from, week.to, calendars), firstResponses(user, previous.from, previous.to, calendars),
    verdictsByRep(user, week.from, week.to), verdictsByRep(user, previous.from, previous.to),
  ]);
  const numbers = (id: string, people: typeof current, times: typeof responses, reviews: typeof verdicts): WeeklyNumbers => {
    const person = people.rows.find((row) => row.id === id);
    const review = reviews.get(id);
    const list = times.get(id) || [];
    return {
      registered: person?.registered || 0, sales: person?.sales || 0, closures: person?.closures || 0,
      quickClosures: person?.quickClosures || 0, silentClosures: person?.silentClosures || 0,
      review: review?.review || 0, alternative: review?.alternative || 0, praise: review?.praise || 0,
      responseMinutes: median(list), responses: list.length,
    };
  };
  const rows = current.rows.filter((row) => !row.isManager).map((person) => {
    const now = numbers(person.id, current, responses, verdicts);
    const before = numbers(person.id, past, pastResponses, pastVerdicts);
    const order: Verdict[] = ["review", "alternative", "praise"];
    const cases = [...(verdicts.get(person.id)?.cases || [])].sort((a, b) => order.indexOf(a.verdict) - order.indexOf(b.verdict)).slice(0, 3);
    return {
      id: person.id, name: person.name, branch: person.branch, now, before, cases, ...weeklyNotes(now, before),
      calls: person.calls, callsBefore: past.rows.find((row) => row.id === person.id)?.calls || null,
    };
  }).sort((a, b) => b.now.sales - a.now.sales || b.focus.length - a.focus.length || a.name.localeCompare(b.name, "ar"));
  return { offset, ...week, previous, rows };
}
