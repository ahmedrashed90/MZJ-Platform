/**
 * دوام كل مندوب من سيستم الحضور نفسه: فتراته، يوم إجازته، دوام الجمعة، والإجازات والاستئذانات المسجلة.
 * قراءة فقط. التوقيت الرياض (UTC+3 بدون توقيت صيفي).
 */
import { getSql } from "../_db.js";
import { resolveAssignedPeriodTimes } from "../attendance.js";

const MINUTE = 60_000;
const DAY = 86_400_000;
const RIYADH_OFFSET = 3 * 3_600_000;
const MAX_DAYS = 120;

type Interval = [number, number];
type Assignment = { from: string; to: string | null; offDay: number | null; periods: Interval[] };
type WorkCalendar = { assignments: Assignment[]; absences: Interval[] };
export type WorkCalendars = { byUser: Map<string, WorkCalendar>; friday: Interval | null };

/** لمن ليس له جدول في الحضور: دوام المعارض الأساسي. */
const DEFAULT_PERIODS: Interval[] = [[9 * 60, 12 * 60], [15 * 60, 21 * 60]];
const DAY_NAMES = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];

export function minutesOfDay(value: unknown) {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(value || ""));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function assignmentFor(calendar: WorkCalendar | undefined, date: string) {
  return calendar?.assignments.find((item) => item.from <= date && (!item.to || item.to >= date));
}

/** الدقائق الواقعة داخل دوام المندوب بين لحظتين. */
export function workingMinutes(fromMs: number, toMs: number, calendars: WorkCalendars, userId: string | null) {
  if (!(toMs > fromMs)) return 0;
  const calendar = userId ? calendars.byUser.get(userId) : undefined;
  const end = toMs + RIYADH_OFFSET;
  const start = Math.max(fromMs + RIYADH_OFFSET, end - MAX_DAYS * DAY);
  let total = 0;
  for (let day = Math.floor(start / DAY) * DAY; day < end; day += DAY) {
    const assignment = assignmentFor(calendar, new Date(day).toISOString().slice(0, 10));
    const weekday = new Date(day).getUTCDay();
    if (assignment && assignment.offDay === weekday) continue;
    const periods = weekday === 5 && calendars.friday ? [calendars.friday] : assignment?.periods.length ? assignment.periods : DEFAULT_PERIODS;
    for (const [open, close] of periods) {
      const low = Math.max(start, day + open * MINUTE);
      const high = Math.min(end, day + close * MINUTE);
      if (high <= low) continue;
      let worked = high - low;
      // الغيابات مدمجة مسبقاً فلا تُخصم مرتين.
      for (const [away, back] of calendar?.absences || []) {
        worked -= Math.max(0, Math.min(high, back + RIYADH_OFFSET) - Math.max(low, away + RIYADH_OFFSET));
      }
      total += worked;
    }
  }
  return Math.floor(total / MINUTE);
}

export function mergeIntervals(items: Interval[]) {
  const merged: Interval[] = [];
  for (const [from, to] of [...items].sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

export async function loadWorkCalendars(): Promise<WorkCalendars> {
  const calendars: WorkCalendars = { byUser: new Map(), friday: null };
  await getSql().begin("read only", async (tx) => {
    const sql = tx as unknown as ReturnType<typeof getSql>;
    const [ready] = await sql<{ ok: boolean }[]>`
      select to_regclass('core.attendance_user_schedules') is not null
        and to_regclass('core.attendance_early_departure_permissions') is not null as ok
    `;
    if (!ready?.ok) return;
    const [settings] = await sql<{ start: string | null; end: string | null }[]>`
      select friday_start_time::text as start,friday_end_time::text as "end" from core.attendance_settings where id=1
    `;
    const fridayStart = minutesOfDay(settings?.start);
    const fridayEnd = minutesOfDay(settings?.end);
    if (fridayStart !== null && fridayEnd !== null && fridayEnd > fridayStart) calendars.friday = [fridayStart, fridayEnd];

    const at = (userId: string) => {
      let calendar = calendars.byUser.get(userId);
      if (!calendar) calendars.byUser.set(userId, calendar = { assignments: [], absences: [] });
      return calendar;
    };
    const assignments = await sql<any[]>`
      select a.user_id::text,a.effective_from::text,a.effective_to::text,a.weekly_off_day,
        coalesce(a.period_overrides,'{}'::jsonb) as period_overrides,
        coalesce((
          select jsonb_agg(jsonb_build_object('id',p.id::text,'name',p.name,'start_time',p.start_time::text,'end_time',p.end_time::text) order by p.sort_order,p.start_time)
          from core.attendance_periods p
          where p.schedule_id=a.schedule_id and p.is_active=true
            and (a.period_ids is null or cardinality(a.period_ids)=0 or p.id=any(a.period_ids))
        ),'[]'::jsonb) as periods
      from core.attendance_user_schedules a
      join core.attendance_schedules s on s.id=a.schedule_id and s.is_active=true
      order by a.effective_from desc,a.created_at desc
    `;
    for (const row of assignments) {
      const periods: Interval[] = [];
      for (const period of row.periods as any[]) {
        const times = resolveAssignedPeriodTimes(period, row.period_overrides?.[period.id]);
        const open = minutesOfDay(times.startTime);
        const close = minutesOfDay(times.endTime);
        if (open !== null && close !== null && close > open) periods.push([open, close]);
      }
      at(row.user_id).assignments.push({
        from: row.effective_from, to: row.effective_to || null,
        offDay: row.weekly_off_day === null ? null : Number(row.weekly_off_day), periods,
      });
    }
    const absences = await sql<{ user_id: string; from_at: Date; to_at: Date }[]>`
      select user_id::text,from_at,to_at from core.attendance_early_departure_permissions
      where to_at >= now() - ${MAX_DAYS} * interval '1 day'
    `;
    for (const row of absences) at(row.user_id).absences.push([new Date(row.from_at).getTime(), new Date(row.to_at).getTime()]);
    for (const calendar of calendars.byUser.values()) calendar.absences = mergeIntervals(calendar.absences);
  });
  return calendars;
}

function clockLabel(minutes: number) {
  const hour = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `${hour % 12 || 12}${rest ? `:${String(rest).padStart(2, "0")}` : ""}`;
}

/** وصف دوام المندوب اليوم للعرض في الإعدادات. */
export function describeSchedule(calendars: WorkCalendars, userId: string, today: string) {
  const assignment = assignmentFor(calendars.byUser.get(userId), today);
  if (!assignment || !assignment.periods.length) return null;
  const periods = assignment.periods.map(([open, close]) => `من ${clockLabel(open)} لـ${clockLabel(close)}`).join(" ومن ").replace(/ ومن من /g, " ومن ");
  return `${periods}${assignment.offDay === null ? " · بدون إجازة أسبوعية" : ` · إجازة ${DAY_NAMES[assignment.offDay]}`}`;
}
