import type { VercelRequest, VercelResponse } from "@vercel/node";
import { requireAdmin, requireUser, type SessionUser } from "./_auth.js";
import { getSql } from "./_db.js";
import { ensureAttendanceSchema } from "./_attendance-schema.js";
import { AttendanceError, ATTENDANCE_TIME_ZONE, checkInCurrentAttendance, formatMinutes, getSelfAttendanceState, isAttendanceEnforcementEnabled } from "./_attendance.js";
import { adminDeviceSnapshot, approveUserDevice, getUserDeviceAttendanceRole, revokeUserDevice, setPrimaryUserDevice, setUserDevicePolicy } from "./_device-agent.js";

function clean(value: unknown) {
  return String(value ?? "").trim();
}

function bodyObject(request: VercelRequest) {
  if (request.body && typeof request.body === "object") return request.body as Record<string, any>;
  if (typeof request.body === "string") {
    try { return JSON.parse(request.body || "{}"); } catch { return {}; }
  }
  return {};
}

function asArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(clean).filter(Boolean) : [];
}

function validUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function validDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function validTime(value: string) {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function normalizePeriodOverrides(value: unknown): Record<string, { startTime: string; endTime: string }> {
  let source = value;
  if (typeof source === "string") {
    try { source = JSON.parse(source); } catch { return {}; }
  }
  if (!source || typeof source !== "object" || Array.isArray(source)) return {};
  const result: Record<string, { startTime: string; endTime: string }> = {};
  for (const [periodId, raw] of Object.entries(source as Record<string, unknown>)) {
    if (!validUuid(periodId) || !raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const startTime = clean(item.startTime ?? item.start_time).slice(0, 5);
    const endTime = clean(item.endTime ?? item.end_time).slice(0, 5);
    if (validTime(startTime) && validTime(endTime)) result[periodId] = { startTime, endTime };
  }
  return result;
}

function periodOverridesEqual(left: unknown, right: unknown) {
  const normalize = (value: unknown) => Object.fromEntries(
    Object.entries(normalizePeriodOverrides(value)).sort(([a], [b]) => a.localeCompare(b)),
  );
  return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right));
}

export function resolveAssignedPeriodTimes(period: any, override?: { startTime: string; endTime: string } | null) {
  const baseStartTime = clean(period?.start_time ?? period?.startTime).slice(0, 5);
  const baseEndTime = clean(period?.end_time ?? period?.endTime).slice(0, 5);
  if (!validTime(baseStartTime) || !validTime(baseEndTime)) {
    return { startTime: baseStartTime, endTime: baseEndTime };
  }

  const requestedStart = validTime(clean(override?.startTime).slice(0, 5)) ? clean(override?.startTime).slice(0, 5) : baseStartTime;
  const requestedEnd = validTime(clean(override?.endTime).slice(0, 5)) ? clean(override?.endTime).slice(0, 5) : baseEndTime;
  const periodName = clean(period?.name);

  // "فترة واحدة" هي فترة مرنة لكل يوزر؛ الوقت المحفوظ في التعيين هو المصدر الفعلي للدوام.
  if (periodName.includes("فترة واحدة")) {
    return { startTime: requestedStart, endTime: requestedEnd };
  }

  // الصباحية والمسائية الرسمية تظلان على مواعيد جدول العمل الأساسية.
  if (baseEndTime === "12:00" || baseEndTime === "21:00") {
    return { startTime: baseStartTime, endTime: baseEndTime };
  }

  return { startTime: requestedStart, endTime: requestedEnd };
}

function buildSelectedPeriodOverrides(periods: any[], requested: unknown) {
  const input = normalizePeriodOverrides(requested);
  const overrides: Record<string, { startTime: string; endTime: string }> = {};
  for (const period of periods) {
    const periodId = clean(period.id);
    const resolved = resolveAssignedPeriodTimes(period, input[periodId]);
    const startTime = resolved.startTime;
    const endTime = resolved.endTime;
    if (!validTime(startTime) || !validTime(endTime)) throw new AttendanceError("INVALID_PERIOD_TIME", `تأكد من مدة الفترة: ${clean(period.name) || "فترة العمل"}`);
    const startMinutes = timeMinutes(startTime);
    const endMinutes = timeMinutes(endTime);
    if (startMinutes >= endMinutes) {
      throw new AttendanceError("INVALID_ASSIGNMENT_PERIOD_TIME", `مدة ${clean(period.name) || "فترة العمل"} يجب أن تنتهي بعد بدايتها`);
    }
    overrides[periodId] = { startTime, endTime };
  }
  const intervals = Object.entries(overrides).map(([periodId, value]) => ({
    periodId, start: timeMinutes(value.startTime), end: timeMinutes(value.endTime),
  }));
  for (let i = 0; i < intervals.length; i += 1) {
    for (let j = i + 1; j < intervals.length; j += 1) {
      if (Math.max(intervals[i].start, intervals[j].start) < Math.min(intervals[i].end, intervals[j].end)) {
        const left = periods.find((item) => clean(item.id) === intervals[i].periodId);
        const right = periods.find((item) => clean(item.id) === intervals[j].periodId);
        throw new AttendanceError("OVERLAPPING_USER_PERIODS", `لا يمكن تعيين ${clean(left?.name) || "الفترة الأولى"} و ${clean(right?.name) || "الفترة الثانية"} لهذا اليوزر لأن المدد متداخلة`);
      }
    }
  }
  return overrides;
}

function parseWeeklyOffDay(value: unknown) {
  if (value === null || value === undefined || value === "") return null;
  const day = Number(value);
  return Number.isInteger(day) && day >= 0 && day <= 6 ? day : null;
}

function timeMinutes(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

function validatePeriods(periods: any[]) {
  if (!periods.length) throw new AttendanceError("SCHEDULE_PERIODS_REQUIRED", "أضف فترة عمل واحدة على الأقل");
  return periods.map((period, index) => {
    const startTime = clean(period.startTime).slice(0, 5);
    const endTime = clean(period.endTime).slice(0, 5);
    if (!validTime(startTime) || !validTime(endTime)) throw new AttendanceError("INVALID_PERIOD_TIME", "تأكد من وقت بداية ونهاية كل فترة");
    if (startTime === endTime) throw new AttendanceError("INVALID_PERIOD_TIME", "وقت بداية الفترة لا يمكن أن يساوي وقت نهايتها");
    const startMinutes = timeMinutes(startTime);
    const endMinutes = timeMinutes(endTime);
    if (endMinutes <= startMinutes) throw new AttendanceError("INVALID_PERIOD_TIME", "فترات الدوام يجب أن تبدأ وتنتهي في نفس يوم العمل");
    const graceMinutes = Math.max(0, Math.min(360, Math.floor(Number(period.graceMinutes) || 0)));
    return {
      id: validUuid(clean(period.id)) ? clean(period.id) : "",
      name: clean(period.name) || `الفترة ${index + 1}`,
      startTime,
      endTime,
      graceMinutes,
      sortOrder: index + 1,
    };
  });
}

function normalizedIdList(value: unknown) {
  return Array.from(new Set(asArray(value).filter(validUuid))).sort();
}

function sameIdList(a: unknown, b: unknown) {
  const left = normalizedIdList(a);
  const right = normalizedIdList(b);
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function assertSelectedPeriodsDoNotOverlap(periods: any[]) {
  const intervals = periods.map((period) => {
    const startTime = clean(period.start_time).slice(0, 5);
    const endTime = clean(period.end_time).slice(0, 5);
    const start = timeMinutes(startTime);
    let end = timeMinutes(endTime);
    if (end <= start) end += 1440;
    return { start, end, name: clean(period.name) || "فترة العمل" };
  });
  for (let i = 0; i < intervals.length; i += 1) {
    for (let j = i + 1; j < intervals.length; j += 1) {
      for (const offset of [-1440, 0, 1440]) {
        const bStart = intervals[j].start + offset;
        const bEnd = intervals[j].end + offset;
        if (Math.max(intervals[i].start, bStart) < Math.min(intervals[i].end, bEnd)) {
          throw new AttendanceError(
            "OVERLAPPING_USER_PERIODS",
            `لا يمكن تعيين ${intervals[i].name} و ${intervals[j].name} لنفس الموظف لأن مواعيدهما متداخلة`,
          );
        }
      }
    }
  }
}

function dateRange(from: string, to: string) {
  const result: string[] = [];
  let cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (cursor <= end && result.length < 367) {
    result.push(cursor.toISOString().slice(0, 10));
    cursor = new Date(cursor.getTime() + 86400000);
  }
  if (cursor <= end) throw new AttendanceError("REPORT_RANGE_TOO_LARGE", "الحد الأقصى للتقرير 366 يومًا");
  return result;
}

function currentRiyadhDate() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: ATTENDANCE_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function currentRiyadhTimeMinutes() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: ATTENDANCE_TIME_ZONE, hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date());
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value || 0);
  return part("hour") * 60 + part("minute");
}

function liveWorkMinutes(record: any) {
  if (!record?.check_in) return 0;
  if (record?.check_out) return Math.max(0, Number(record.work_minutes || 0));
  const checkInMs = new Date(record.check_in).getTime();
  const scheduledEndMs = record.scheduled_end_at ? new Date(record.scheduled_end_at).getTime() : Date.now();
  if (!Number.isFinite(checkInMs)) return Math.max(0, Number(record.work_minutes || 0));
  const endMs = Math.min(Date.now(), Number.isFinite(scheduledEndMs) ? scheduledEndMs : Date.now());
  return Math.max(0, Math.floor((endMs - checkInMs) / 60000));
}

function reportClock(value: unknown) {
  if (!value) return "";
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("ar-SA-u-ca-gregory-nu-latn", {
    timeZone: ATTENDANCE_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

function reportDateFromTimestamp(value: unknown) {
  if (!value) return "";
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: ATTENDANCE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value || "";
  const result = `${part("year")}-${part("month")}-${part("day")}`;
  return validDate(result) ? result : "";
}

function reportTimeMinutesFromTimestamp(value: unknown) {
  if (!value) return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: ATTENDANCE_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value || 0);
  return part("hour") * 60 + part("minute");
}

function report24HourTime(value: unknown) {
  const minutes = reportTimeMinutesFromTimestamp(value);
  if (minutes === null) return "";
  return `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function reportDelayMinutes(checkIn: unknown, workDate: string, periodStartTime: string, graceMinutes: number, fallback = 0) {
  if (!checkIn || !validDate(workDate) || !validTime(periodStartTime)) return Math.max(0, Math.floor(Number(fallback) || 0));
  const checkInDate = reportDateFromTimestamp(checkIn);
  const checkInMinutes = reportTimeMinutesFromTimestamp(checkIn);
  if (!checkInDate || checkInMinutes === null) return Math.max(0, Math.floor(Number(fallback) || 0));
  const workDay = new Date(`${workDate}T00:00:00Z`).getTime();
  const checkInDay = new Date(`${checkInDate}T00:00:00Z`).getTime();
  if (!Number.isFinite(workDay) || !Number.isFinite(checkInDay)) return Math.max(0, Math.floor(Number(fallback) || 0));
  const dayOffsetMinutes = Math.round((checkInDay - workDay) / 86400000) * 1440;
  const scheduledMinutes = timeMinutes(periodStartTime) + Math.max(0, Math.floor(Number(graceMinutes) || 0));
  return Math.max(0, dayOffsetMinutes + checkInMinutes - scheduledMinutes);
}


function permissionForReportShift(dayPermissions: any[], periodId: string, isFridayShift: boolean) {
  // Prefer the exact shift permission; the empty period ID belongs only to
  // legacy day-wide permissions created before shift-scoped authorizations.
  return dayPermissions.find((permission) => clean(permission.period_id) === periodId)
    || (isFridayShift ? dayPermissions.find((permission) => clean(permission.period_id) === 'friday') : null)
    || dayPermissions.find((permission) => !clean(permission.period_id))
    || null;
}

// The nominal daily duty is configured separately for each employee and can
// change across historical assignments. The report must use that duty target,
// not assume that everyone assigned to the same clock periods owes identical
// hours. Friday's special shortened shift never requires extra hours beyond
// its explicitly configured start/end time.
function attendanceReportExpectedMinutes(
  slots: Array<{ startTime: string; endTime: string }>,
  dailyWorkHours: unknown,
  isDayOff: boolean,
  isFridaySpecialShift: boolean,
): number {
  if (isDayOff) return 0;
  const scheduled = slots.reduce((sum, slot) => {
    if (!validTime(slot.startTime) || !validTime(slot.endTime)) return sum;
    const start = timeMinutes(slot.startTime);
    const end = timeMinutes(slot.endTime);
    return sum + (end > start ? end - start : end + 1440 - start);
  }, 0);
  if (scheduled === 0) return 0;
  if (dailyWorkHours === null || dailyWorkHours === undefined || dailyWorkHours === '') return scheduled;
  const assignedHours = Number(dailyWorkHours);
  if (!Number.isFinite(assignedHours) || assignedHours <= 0 || assignedHours > 24) return scheduled;
  const assignedMinutes = Math.round(assignedHours * 60);
  return isFridaySpecialShift ? Math.min(assignedMinutes, scheduled) : assignedMinutes;
}

// An approved absence is credited only against hours the employee was due
// to work. When the employee's daily target is shorter than the clock periods,
// the authorization must not create fictitious overtime. Real clocked overtime
// stays intact because it is not an authorization credit.
function attendanceReportCapAuthorizedCredits(
  shifts: Array<{ period: { creditedMinutes: number }; attendedMinutes: number }>,
  requiredMinutes: number,
) {
  const attended = shifts.reduce((sum, shift) => sum + shift.attendedMinutes, 0);
  let remaining = Math.max(0, requiredMinutes - attended);
  for (const shift of shifts) {
    const authorized = Math.max(0, shift.period.creditedMinutes - shift.attendedMinutes);
    const allowed = Math.min(authorized, remaining);
    shift.period.creditedMinutes = shift.attendedMinutes + allowed;
    remaining -= allowed;
  }
}

// Attendance reports credit scheduled shift minutes, with the configured grace
// already reflected in delayMinutes. Raw work_minutes remains untouched in the
// database for audit/history and must not be mistaken for the report total.
// A departure authorization credits only the approved interval in its shift.
function attendanceReportTimelineMinute(value: unknown, workDate: string): number | null {
  const date = reportDateFromTimestamp(value);
  const minute = reportTimeMinutesFromTimestamp(value);
  if (!date || minute === null || !validDate(workDate)) return null;
  const offset = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${workDate}T00:00:00Z`)) / 86400000);
  return offset * 1440 + minute;
}

function attendanceReportCreditedMinutes(
  record: any, workDate: string, startTime: string, endTime: string,
  delayMinutes: number, permission: any | null,
): number {
  if (!validTime(startTime) || !validTime(endTime) || !validDate(workDate)) return Math.max(0, liveWorkMinutes(record));
  const start = timeMinutes(startTime);
  let end = timeMinutes(endTime);
  if (end <= start) end += 1440;
  const current = attendanceReportTimelineMinute(new Date(), workDate);
  const availableEnd = Math.max(start, Math.min(end, current ?? start));
  const checkout = record?.check_out ? attendanceReportTimelineMinute(record.check_out, workDate) : null;
  const recordedEnd = record?.check_in
    ? Math.max(start, Math.min(availableEnd, checkout ?? availableEnd))
    : start;
  const elapsed = Math.max(0, recordedEnd - start);
  const delay = Math.max(0, Math.round(Number(delayMinutes) || 0));
  const attendedStart = Math.min(recordedEnd, start + delay);
  const worked = Math.max(0, elapsed - Math.min(elapsed, delay));

  // All three authorization types credit precisely the admin-selected
  // [from_at, to_at] interval within this shift. The authorization is effective
  // on its selected work date, independently of when the admin created it;
  // only live clocked attendance is limited to the current time.
  // Subtract overlap with real attendance to avoid crediting a minute twice.
  let permitted = 0;
  if (permission && ['departure', 'vacation', 'exceptional'].includes(permission.permission_type)) {
    const from = attendanceReportTimelineMinute(permission.from_at, workDate);
    const to = attendanceReportTimelineMinute(permission.to_at, workDate);
    if (from !== null && to !== null && to > from) {
      const permissionStart = Math.max(start, from);
      const permissionEnd = Math.min(end, to);
      const interval = Math.max(0, permissionEnd - permissionStart);
      const overlap = Math.max(0, Math.min(permissionEnd, recordedEnd) - Math.max(permissionStart, attendedStart));
      permitted = Math.max(0, interval - overlap);
    }
  }

  // Keep explicitly recorded post-shift overtime only when an employee
  // actually clocked out. Auto/authorized check-outs cannot produce overtime.
  const actualOut = checkout === null || !record?.check_in || ['auto', 'authorized'].includes(String(record.checkout_source || ''))
    ? 0 : Math.max(0, Math.min(checkout - end, 1440));
  return Math.max(0, worked + permitted + actualOut);
}

async function adminBootstrap() {
  const sql = getSql();
  const [settings] = await sql<{ enforcement_enabled: boolean; official_day_end: string; friday_start_time: string | null; friday_end_time: string | null }[]>`
    select enforcement_enabled,official_day_end::text as official_day_end,
      friday_start_time::text as friday_start_time,friday_end_time::text as friday_end_time
    from core.attendance_settings where id=1 limit 1
  `;
  const [schedules, periods, users, branches, attendanceBranchRows] = await Promise.all([
    sql<any[]>`
      select id::text,name,is_active
      from core.attendance_schedules
      where is_active=true
      order by name
    `,
    sql<any[]>`
      select id::text,schedule_id::text,name,start_time::text,end_time::text,grace_minutes,sort_order,is_active
      from core.attendance_periods
      where is_active=true
      order by schedule_id,sort_order,start_time
    `,
    sql<any[]>`
      select
        u.id::text,u.employee_no,u.full_name,u.email,u.mobile,
        case when a.id is not null then a.branch_id::text else coalesce(crm_branch.id,global_branch.id) end as branch_id,
        a.attendance_branch_name,
        coalesce(nullif(btrim(a.attendance_branch_name),''),ab.name,crm_branch.name,global_branch.name,'—') as branch_name,
        a.id::text as assignment_id,a.schedule_id::text,a.weekly_off_day,a.daily_work_hours,
        coalesce(a.period_overrides,'{}'::jsonb) as period_overrides,
        coalesce(a.period_ids,'{}'::uuid[]) as period_ids,
        s.name as schedule_name
      from core.users u
      left join lateral (
        select ax.*
        from core.attendance_user_schedules ax
        where ax.user_id=u.id
          and ax.effective_from <= (now() at time zone ${ATTENDANCE_TIME_ZONE})::date
          and (ax.effective_to is null or ax.effective_to >= (now() at time zone ${ATTENDANCE_TIME_ZONE})::date)
        order by ax.effective_from desc,ax.created_at desc limit 1
      ) a on true
      left join core.attendance_schedules s on s.id=a.schedule_id
      left join core.branches ab on ab.id=a.branch_id and ab.is_active=true
      left join lateral (
        select b.id::text,b.name
        from core.user_system_branches usb
        join core.branches b on b.id=usb.branch_id and b.is_active=true
        where usb.user_id=u.id and usb.system_code='crm'
        order by usb.is_primary desc,b.sort_order,b.name
        limit 1
      ) crm_branch on true
      left join lateral (
        select b.id::text,b.name
        from core.user_branches ub
        join core.branches b on b.id=ub.branch_id and b.is_active=true
        where ub.user_id=u.id
        order by ub.is_primary desc,b.sort_order,b.name
        limit 1
      ) global_branch on true
      where u.is_active=true and coalesce(u.is_archived,false)=false
      order by u.full_name
    `,
    sql<any[]>`select id::text,code,name from core.branches where is_active=true order by sort_order,name`,
    sql<any[]>`
      select distinct btrim(attendance_branch_name) as name
      from core.attendance_user_schedules
      where nullif(btrim(attendance_branch_name),'') is not null
        and effective_from <= (now() at time zone ${ATTENDANCE_TIME_ZONE})::date
        and (effective_to is null or effective_to >= (now() at time zone ${ATTENDANCE_TIME_ZONE})::date)
      order by name
    `,
  ]);

  const periodMap = new Map<string, any[]>();
  for (const period of periods) {
    const key = String(period.schedule_id);
    if (!periodMap.has(key)) periodMap.set(key, []);
    periodMap.get(key)!.push({
      id: period.id,
      name: period.name,
      startTime: String(period.start_time).slice(0, 5),
      endTime: String(period.end_time).slice(0, 5),
      graceMinutes: Number(period.grace_minutes || 0),
      sortOrder: Number(period.sort_order || 0),
    });
  }

  const deviceSnapshot = await adminDeviceSnapshot();
  return {
    ok: true,
    settings: {
      enforcementEnabled: Boolean(settings?.enforcement_enabled),
      officialDayEnd: String(settings?.official_day_end || "21:00").slice(0, 5),
      fridayStartTime: settings?.friday_start_time ? String(settings.friday_start_time).slice(0, 5) : null,
      fridayEndTime: settings?.friday_end_time ? String(settings.friday_end_time).slice(0, 5) : null,
    },
    schedules: schedules.map((schedule) => ({ ...schedule, periods: periodMap.get(String(schedule.id)) || [] })),
    users: users.map((user) => {
      const rawOverrides = normalizePeriodOverrides(user.period_overrides);
      const selectedIds = normalizedIdList(user.period_ids);
      const assignedPeriods = (periodMap.get(String(user.schedule_id)) || [])
        .filter((period) => !selectedIds.length || selectedIds.includes(clean(period.id)));
      const periodOverrides = Object.fromEntries(assignedPeriods.map((period) => [
        clean(period.id),
        resolveAssignedPeriodTimes(period, rawOverrides[clean(period.id)]),
      ]));
      return {
        ...user,
        period_overrides: periodOverrides,
        device_verification_required: deviceSnapshot.policyMap.get(String(user.id)) === true,
        devices: deviceSnapshot.deviceMap.get(String(user.id)) || [],
      };
    }),
    branches: [
      ...branches,
      ...attendanceBranchRows.map((row) => ({ id: `attendance:${encodeURIComponent(clean(row.name))}`, code: "attendance_custom", name: clean(row.name) })),
    ],
  };
}

async function saveSettings(body: Record<string, any>, adminId: string) {
  const sql = getSql();
  const [current] = await sql<{ enforcement_enabled: boolean; official_day_end: string; friday_start_time: string | null; friday_end_time: string | null }[]>`
    select enforcement_enabled,official_day_end::text as official_day_end,
      friday_start_time::text as friday_start_time,friday_end_time::text as friday_end_time
    from core.attendance_settings where id=1 limit 1
  `;
  const enforcementEnabled = typeof body.enforcementEnabled === "boolean"
    ? body.enforcementEnabled
    : Boolean(current?.enforcement_enabled);
  const requestedOfficialDayEnd = clean(body.officialDayEnd).slice(0, 5);
  const officialDayEnd = validTime(requestedOfficialDayEnd)
    ? requestedOfficialDayEnd
    : String(current?.official_day_end || "21:00").slice(0, 5);

  const hasFridayFields = Object.prototype.hasOwnProperty.call(body, "fridayStartTime")
    || Object.prototype.hasOwnProperty.call(body, "fridayEndTime");
  let fridayStartTime = current?.friday_start_time ? String(current.friday_start_time).slice(0, 5) : null;
  let fridayEndTime = current?.friday_end_time ? String(current.friday_end_time).slice(0, 5) : null;
  if (hasFridayFields) {
    const requestedFridayStart = clean(body.fridayStartTime).slice(0, 5);
    const requestedFridayEnd = clean(body.fridayEndTime).slice(0, 5);
    if (!requestedFridayStart && !requestedFridayEnd) {
      fridayStartTime = null;
      fridayEndTime = null;
    } else {
      if (!validTime(requestedFridayStart) || !validTime(requestedFridayEnd)) {
        throw new AttendanceError("INVALID_FRIDAY_HOURS", "حدد بداية ونهاية دوام الجمعة بشكل صحيح");
      }
      if (requestedFridayStart === requestedFridayEnd) {
        throw new AttendanceError("INVALID_FRIDAY_HOURS", "بداية ونهاية دوام الجمعة لا يمكن أن تكونا نفس الوقت");
      }
      fridayStartTime = requestedFridayStart;
      fridayEndTime = requestedFridayEnd;
    }
  }

  await sql`
    insert into core.attendance_settings(id,enforcement_enabled,official_day_end,friday_start_time,friday_end_time,updated_by,updated_at)
    values(1,${enforcementEnabled},${officialDayEnd}::time,${fridayStartTime}::time,${fridayEndTime}::time,${adminId}::uuid,now())
    on conflict(id) do update
    set enforcement_enabled=excluded.enforcement_enabled,official_day_end=excluded.official_day_end,
        friday_start_time=excluded.friday_start_time,friday_end_time=excluded.friday_end_time,
        updated_by=excluded.updated_by,updated_at=now()
  `;

  let forcedLogoutUsers = 0;
  if (enforcementEnabled && !Boolean(current?.enforcement_enabled)) {
    const expired = await sql<{ user_id: string }[]>`
      delete from core.sessions s
      using core.attendance_user_schedules a
      where s.user_id=a.user_id
        and a.effective_from <= (now() at time zone ${ATTENDANCE_TIME_ZONE})::date
        and (a.effective_to is null or a.effective_to >= (now() at time zone ${ATTENDANCE_TIME_ZONE})::date)
      returning s.user_id::text
    `;
    forcedLogoutUsers = new Set(expired.map((row) => row.user_id)).size;
  }

  return { ok: true, enforcementEnabled, officialDayEnd, fridayStartTime, fridayEndTime, forcedLogoutUsers };
}

async function saveSchedule(body: Record<string, any>, adminId: string) {
  const sql = getSql();
  const id = clean(body.id);
  const name = clean(body.name);
  if (!name) throw new AttendanceError("SCHEDULE_NAME_REQUIRED", "اكتب اسم جدول العمل");
  const periods = validatePeriods(Array.isArray(body.periods) ? body.periods : []);

  return sql.begin(async (tx) => {
    let scheduleId = id;
    if (scheduleId && validUuid(scheduleId)) {
      const [updated] = await tx<any[]>`
        update core.attendance_schedules
        set name=${name},is_active=true,updated_by=${adminId}::uuid,updated_at=now()
        where id=${scheduleId}::uuid
        returning id::text
      `;
      if (!updated) throw new AttendanceError("SCHEDULE_NOT_FOUND", "جدول العمل غير موجود", 404);
    } else {
      const [created] = await tx<any[]>`
        insert into core.attendance_schedules(name,created_by,updated_by)
        values(${name},${adminId}::uuid,${adminId}::uuid)
        returning id::text
      `;
      scheduleId = created.id;
    }

    const keepIds: string[] = [];
    for (const period of periods) {
      if (period.id) {
        const [updated] = await tx<any[]>`
          update core.attendance_periods
          set name=${period.name},start_time=${period.startTime}::time,end_time=${period.endTime}::time,
              grace_minutes=${period.graceMinutes},sort_order=${period.sortOrder},is_active=true,updated_at=now()
          where id=${period.id}::uuid and schedule_id=${scheduleId}::uuid
          returning id::text
        `;
        if (updated) keepIds.push(updated.id);
      }
      if (!period.id || !keepIds.includes(period.id)) {
        const [created] = await tx<any[]>`
          insert into core.attendance_periods(schedule_id,name,start_time,end_time,grace_minutes,sort_order)
          values(${scheduleId}::uuid,${period.name},${period.startTime}::time,${period.endTime}::time,${period.graceMinutes},${period.sortOrder})
          returning id::text
        `;
        keepIds.push(created.id);
      }
    }

    if (keepIds.length) {
      await tx`
        update core.attendance_periods
        set is_active=false,updated_at=now()
        where schedule_id=${scheduleId}::uuid and id::text not in ${tx(keepIds)}
      `;
    }
    return { ok: true, id: scheduleId };
  });
}

async function deleteSchedule(body: Record<string, any>, adminId: string) {
  const sql = getSql();
  const id = clean(body.id);
  if (!validUuid(id)) throw new AttendanceError("SCHEDULE_NOT_FOUND", "جدول العمل غير موجود", 404);
  const [inUse] = await sql<any[]>`
    select 1 from core.attendance_user_schedules
    where schedule_id=${id}::uuid and effective_to is null limit 1
  `;
  if (inUse) throw new AttendanceError("SCHEDULE_IN_USE", "لا يمكن حذف الجدول لأنه معين حاليًا لموظفين");
  await sql`update core.attendance_schedules set is_active=false,updated_by=${adminId}::uuid,updated_at=now() where id=${id}::uuid`;
  await sql`update core.attendance_periods set is_active=false,updated_at=now() where schedule_id=${id}::uuid`;
  return { ok: true };
}

async function assignUsers(body: Record<string, any>, adminId: string) {
  const sql = getSql();
  const userIds = asArray(body.userIds).filter(validUuid);
  const scheduleId = validUuid(clean(body.scheduleId)) ? clean(body.scheduleId) : "";
  const periodIds = normalizedIdList(body.periodIds);
  const requestedBranchId = validUuid(clean(body.branchId)) ? clean(body.branchId) : null;
  const requestedBranchName = clean(body.branchName).slice(0, 120) || null;
  const dailyWorkHoursRaw = clean(body.dailyWorkHours);
  const dailyWorkHours = dailyWorkHoursRaw ? Number(dailyWorkHoursRaw) : null;
  if (dailyWorkHours !== null && (!Number.isFinite(dailyWorkHours) || dailyWorkHours <= 0 || dailyWorkHours > 24)) {
    throw new AttendanceError("INVALID_DAILY_WORK_HOURS", "إجمالي ساعات العمل اليومية يجب أن يكون أكبر من صفر وحتى 24 ساعة");
  }
  const weeklyOffDay = parseWeeklyOffDay(body.weeklyOffDay);
  const requestedPeriodOverrides = normalizePeriodOverrides(body.periodOverrides);
  const enforcementEnabled = await isAttendanceEnforcementEnabled();
  if (!userIds.length) throw new AttendanceError("USERS_REQUIRED", "اختر موظفًا واحدًا على الأقل");

  if (scheduleId) {
    const [schedule] = await sql<any[]>`
      select id::text from core.attendance_schedules
      where id=${scheduleId}::uuid and is_active=true
    `;
    if (!schedule) throw new AttendanceError("INVALID_SCHEDULE", "جدول العمل غير متاح");
    if (!periodIds.length) throw new AttendanceError("PERIODS_REQUIRED", "اختر فترة عمل واحدة على الأقل للموظف");
    const selectedPeriods = await sql<any[]>`
      select id::text,name,start_time::text,end_time::text,sort_order
      from core.attendance_periods
      where schedule_id=${scheduleId}::uuid and is_active=true and id::text in ${sql(periodIds)}
      order by sort_order,start_time
    `;
    if (selectedPeriods.length !== periodIds.length) throw new AttendanceError("INVALID_PERIOD_SELECTION", "بعض فترات العمل المختارة لا تتبع جدول العمل الحالي");
    const assignmentPeriodOverrides = buildSelectedPeriodOverrides(selectedPeriods, requestedPeriodOverrides);
    body.__assignmentPeriodOverrides = assignmentPeriodOverrides;
  }
  if (requestedBranchId) {
    const [branch] = await sql<any[]>`select id::text from core.branches where id=${requestedBranchId}::uuid and is_active=true`;
    if (!branch) throw new AttendanceError("INVALID_BRANCH", "الفرع المختار غير متاح");
  }

  await sql.begin(async (tx) => {
    for (const userId of userIds) {
      const [user] = await tx<any[]>`select id::text from core.users where id=${userId}::uuid and is_active=true and coalesce(is_archived,false)=false`;
      if (!user) continue;
      const [current] = await tx<any[]>`
        select id::text,schedule_id::text,branch_id::text,attendance_branch_name,daily_work_hours,period_ids,period_overrides,weekly_off_day,effective_from::text
        from core.attendance_user_schedules
        where user_id=${userId}::uuid and effective_to is null
        order by effective_from desc,created_at desc limit 1
      `;

      if (!scheduleId) {
        if (!current) continue;
        if (dateOnlyValue(current.effective_from) === currentRiyadhDate()) {
          await tx`delete from core.attendance_user_schedules where id=${current.id}::uuid`;
        } else {
          await tx`
            update core.attendance_user_schedules
            set effective_to=((now() at time zone ${ATTENDANCE_TIME_ZONE})::date - 1)
            where id=${current.id}::uuid
          `;
        }
        if (enforcementEnabled) await tx`delete from core.sessions where user_id=${userId}::uuid`;
        continue;
      }

      let effectiveBranchId: string | null = null;
      let effectiveBranchName: string | null = null;
      if (requestedBranchName) {
        effectiveBranchName = requestedBranchName;
      } else if (requestedBranchId) {
        effectiveBranchId = requestedBranchId;
      } else if (clean(current?.attendance_branch_name)) {
        effectiveBranchName = clean(current.attendance_branch_name).slice(0, 120);
      } else if (validUuid(clean(current?.branch_id))) {
        effectiveBranchId = clean(current.branch_id);
      } else {
        const [preferredBranch] = await tx<any[]>`
          select coalesce(
            (
              select b.id::text
              from core.user_system_branches usb
              join core.branches b on b.id=usb.branch_id and b.is_active=true
              where usb.user_id=${userId}::uuid and usb.system_code='crm'
              order by usb.is_primary desc,b.sort_order,b.name limit 1
            ),
            (
              select b.id::text
              from core.user_branches ub
              join core.branches b on b.id=ub.branch_id and b.is_active=true
              where ub.user_id=${userId}::uuid
              order by ub.is_primary desc,b.sort_order,b.name limit 1
            )
          ) as branch_id
        `;
        effectiveBranchId = validUuid(clean(preferredBranch?.branch_id)) ? clean(preferredBranch.branch_id) : null;
      }

      const currentDailyHours = current?.daily_work_hours === null || current?.daily_work_hours === undefined ? null : Number(current.daily_work_hours);
      const same = current
        && clean(current.schedule_id) === scheduleId
        && clean(current.branch_id) === clean(effectiveBranchId)
        && clean(current.attendance_branch_name) === clean(effectiveBranchName)
        && (currentDailyHours === null ? dailyWorkHours === null : dailyWorkHours !== null && Math.abs(currentDailyHours - dailyWorkHours) < 0.001)
        && sameIdList(current.period_ids, periodIds)
        && periodOverridesEqual(current.period_overrides, body.__assignmentPeriodOverrides)
        && parseWeeklyOffDay(current.weekly_off_day) === weeklyOffDay;
      if (same) continue;

      if (current && dateOnlyValue(current.effective_from) === currentRiyadhDate()) {
        await tx`
          update core.attendance_user_schedules
          set schedule_id=${scheduleId}::uuid,branch_id=${effectiveBranchId}::uuid,attendance_branch_name=${effectiveBranchName},daily_work_hours=${dailyWorkHours},
              period_ids=${periodIds}::uuid[],period_overrides=${JSON.stringify(body.__assignmentPeriodOverrides || {})}::jsonb,weekly_off_day=${weeklyOffDay}
          where id=${current.id}::uuid
        `;
      } else {
        if (current) {
          await tx`
            update core.attendance_user_schedules
            set effective_to=((now() at time zone ${ATTENDANCE_TIME_ZONE})::date - 1)
            where id=${current.id}::uuid
          `;
        }
        await tx`
          insert into core.attendance_user_schedules(user_id,schedule_id,branch_id,attendance_branch_name,daily_work_hours,period_ids,period_overrides,weekly_off_day,effective_from,created_by)
          values(${userId}::uuid,${scheduleId}::uuid,${effectiveBranchId}::uuid,${effectiveBranchName},${dailyWorkHours},${periodIds}::uuid[],${JSON.stringify(body.__assignmentPeriodOverrides || {})}::jsonb,${weeklyOffDay},(now() at time zone ${ATTENDANCE_TIME_ZONE})::date,${adminId}::uuid)
        `;
      }
      if (enforcementEnabled) await tx`delete from core.sessions where user_id=${userId}::uuid`;
    }
  });
  return { ok: true, count: userIds.length };
}

function dateOnlyValue(value: unknown) {
  return clean(value).slice(0, 10);
}

/**
 * A user can have records from previous schedule assignments on the same day.
 * Two periods with the same display name collapse to one report column; never
 * let an older/legacy record silently replace the current assignment's punch.
 * This also keeps credited hours aligned with the one row actually displayed.
 */
function attendanceReportPeriodKey(name: unknown) {
  return clean(name)
    .normalize("NFKC")
    .replace(/[\u200B-\u200F\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("ar-SA") || "فترة العمل";
}

function attendanceReportSlotPriority(slot: any, workDate: string, assignmentId: string) {
  const record = slot.record;
  if (!record?.check_in) return slot.isAssigned ? 1 : 0;
  const sameDay = dateOnlyValue(record.work_date) === workDate;
  const onAssignment = Boolean(assignmentId) && clean(record.assignment_id) === assignmentId;
  const samePeriod = clean(record.period_id) === clean(slot.id);
  // Exact current-assignment punches outrank historical punches and any
  // timestamp-derived fallback that happens to share the displayed date.
  return (onAssignment ? 32 : 0) + (sameDay ? 16 : 0)
    + (slot.isAssigned ? 8 : 0) + (samePeriod ? 4 : 0)
    + (record.check_in ? 2 : 0);
}

function selectAttendanceReportSlots(slots: any[], workDate: string, assignmentId: string) {
  const selected = new Map<string, { slot: any; priority: number }>();
  for (const slot of slots) {
    const key = attendanceReportPeriodKey(slot.name);
    const priority = attendanceReportSlotPriority(slot, workDate, assignmentId);
    const existing = selected.get(key);
    // Preserve first scheduled slot for a tie (a later legacy row must not
    // overwrite the same displayed shift by iteration order).
    if (!existing || priority > existing.priority) selected.set(key, { slot, priority });
  }
  return [...selected.values()].map(({ slot }) => slot)
    .sort((a, b) => Number(a.sortOrder || 0) - Number(b.sortOrder || 0));
}

function weekdayForDate(value: string) {
  return new Date(`${value}T00:00:00Z`).getUTCDay();
}

async function reportData(request: VercelRequest) {
  const sql = getSql();
  const today = currentRiyadhDate();
  const nowMinutes = currentRiyadhTimeMinutes();
  const [attendanceSettings] = await sql<{ official_day_end: string; friday_start_time: string | null; friday_end_time: string | null }[]>`
    select official_day_end::text as official_day_end,
      friday_start_time::text as friday_start_time,friday_end_time::text as friday_end_time
    from core.attendance_settings where id=1 limit 1
  `;
  const officialDayEnd = String(attendanceSettings?.official_day_end || "21:00").slice(0, 5);
  const officialDayEndMinutes = timeMinutes(officialDayEnd);
  const fridayStartTime = attendanceSettings?.friday_start_time ? String(attendanceSettings.friday_start_time).slice(0, 5) : "";
  const fridayEndTime = attendanceSettings?.friday_end_time ? String(attendanceSettings.friday_end_time).slice(0, 5) : "";
  const fridayScheduleEnabled = validTime(fridayStartTime) && validTime(fridayEndTime) && fridayStartTime !== fridayEndTime;
  const rawFrom = clean(request.query.from);
  const rawTo = clean(request.query.to);
  let from = validDate(rawFrom) ? rawFrom : "";
  let to = validDate(rawTo) ? rawTo : "";
  if (!from && !to) from = to = today;
  else if (from && !to) to = from;
  else if (!from && to) from = to;
  if (from > to) [from, to] = [to, from];
  const days = dateRange(from, to);
  const rawEmployeeValues = Array.isArray(request.query.employeeIds)
    ? request.query.employeeIds
    : [request.query.employeeIds];
  const employeeIds = Array.from(new Set(
    rawEmployeeValues
      .flatMap((value) => String(value ?? "").split(","))
      .map(clean)
      .filter(validUuid),
  ));
  const legacyEmployeeId = validUuid(clean(request.query.employeeId)) ? clean(request.query.employeeId) : "";
  if (!employeeIds.length && legacyEmployeeId) employeeIds.push(legacyEmployeeId);
  const rawBranchKey = clean(request.query.branchId);
  const branchId = validUuid(rawBranchKey) ? rawBranchKey : "";
  const attendanceBranchName = rawBranchKey.startsWith("attendance:")
    ? decodeURIComponent(rawBranchKey.slice("attendance:".length)).trim()
    : "";

  const users = employeeIds.length
    ? await sql<any[]>`
        select
          u.id::text,u.full_name,u.employee_no,
          coalesce(
            (
              select b.name
              from core.user_system_branches usb
              join core.branches b on b.id=usb.branch_id and b.is_active=true
              where usb.user_id=u.id and usb.system_code='crm'
              order by usb.is_primary desc,b.sort_order,b.name limit 1
            ),
            (
              select b.name
              from core.user_branches ub
              join core.branches b on b.id=ub.branch_id and b.is_active=true
              where ub.user_id=u.id
              order by ub.is_primary desc,b.sort_order,b.name limit 1
            ),
            '—'
          ) as branch_name,
          coalesce(
            (
              select b.id::text
              from core.user_system_branches usb
              join core.branches b on b.id=usb.branch_id and b.is_active=true
              where usb.user_id=u.id and usb.system_code='crm'
              order by usb.is_primary desc,b.sort_order,b.name limit 1
            ),
            (
              select b.id::text
              from core.user_branches ub
              join core.branches b on b.id=ub.branch_id and b.is_active=true
              where ub.user_id=u.id
              order by ub.is_primary desc,b.sort_order,b.name limit 1
            )
          ) as branch_id
        from core.users u
        where u.is_active=true and coalesce(u.is_archived,false)=false
          and u.id::text in ${sql(employeeIds)}
        order by u.full_name
      `
    : await sql<any[]>`
        select
          u.id::text,u.full_name,u.employee_no,
          coalesce(
            (
              select b.name
              from core.user_system_branches usb
              join core.branches b on b.id=usb.branch_id and b.is_active=true
              where usb.user_id=u.id and usb.system_code='crm'
              order by usb.is_primary desc,b.sort_order,b.name limit 1
            ),
            (
              select b.name
              from core.user_branches ub
              join core.branches b on b.id=ub.branch_id and b.is_active=true
              where ub.user_id=u.id
              order by ub.is_primary desc,b.sort_order,b.name limit 1
            ),
            '—'
          ) as branch_name,
          coalesce(
            (
              select b.id::text
              from core.user_system_branches usb
              join core.branches b on b.id=usb.branch_id and b.is_active=true
              where usb.user_id=u.id and usb.system_code='crm'
              order by usb.is_primary desc,b.sort_order,b.name limit 1
            ),
            (
              select b.id::text
              from core.user_branches ub
              join core.branches b on b.id=ub.branch_id and b.is_active=true
              where ub.user_id=u.id
              order by ub.is_primary desc,b.sort_order,b.name limit 1
            )
          ) as branch_id
        from core.users u
        where u.is_active=true and coalesce(u.is_archived,false)=false
        order by u.full_name
      `;
  const userIds = users.map((user) => String(user.id));
  if (!userIds.length) return { ok: true, from, to, today, officialDayEnd, rows: [], periodHeaders: [] };

  const [assignments, periods, records, earlyPermissions] = await Promise.all([
    sql<any[]>`
      select
        a.id::text,a.user_id::text,a.schedule_id::text,a.branch_id::text,a.attendance_branch_name,a.daily_work_hours,
        coalesce(a.period_ids,'{}'::uuid[]) as period_ids,coalesce(a.period_overrides,'{}'::jsonb) as period_overrides,a.weekly_off_day,
        a.effective_from::text,a.effective_to::text,a.created_at::text,s.name as schedule_name,coalesce(nullif(btrim(a.attendance_branch_name),''),b.name) as branch_name
      from core.attendance_user_schedules a
      join core.attendance_schedules s on s.id=a.schedule_id
      left join core.branches b on b.id=a.branch_id
      where a.user_id::text in ${sql(userIds)}
        and a.effective_from <= ${to}::date
        and (a.effective_to is null or a.effective_to >= ${from}::date)
      order by a.user_id,a.effective_from desc,a.created_at desc
    `,
    sql<any[]>`
      select id::text,schedule_id::text,name,start_time::text,end_time::text,grace_minutes,sort_order,is_active
      from core.attendance_periods
      order by schedule_id,sort_order,start_time
    `,
    sql<any[]>`
      select
        id::text,user_id::text,assignment_id::text,schedule_id::text,period_id::text,
        work_date::text as work_date,period_name,period_sort_order,grace_minutes,
        scheduled_start_at,scheduled_end_at,check_in,check_out,checkout_source,
        early_departure_from_at,early_departure_to_at,
        delay_minutes,work_minutes,status,legacy_source_key
      from core.attendance_records
      where user_id::text in ${sql(userIds)}
        and (
          work_date between ${from}::date and ${to}::date
          or (check_in is not null and (check_in at time zone ${ATTENDANCE_TIME_ZONE})::date between ${from}::date and ${to}::date)
          or (check_out is not null and (check_out at time zone ${ATTENDANCE_TIME_ZONE})::date between ${from}::date and ${to}::date)
        )
      order by coalesce(check_in,scheduled_start_at),user_id,period_sort_order nulls last
    `,
    sql<any[]>`
      select id::text,user_id::text,work_date::text as work_date,from_at,to_at,permission_type,reason,period_id,authorized_at,authorized_by::text as authorized_by
      from core.attendance_early_departure_permissions
      where user_id::text in ${sql(userIds)}
        and work_date between ${from}::date and ${to}::date
      order by work_date,user_id
    `,
  ]);

  const assignmentMap = new Map<string, any[]>();
  for (const assignment of assignments) {
    const key = String(assignment.user_id);
    if (!assignmentMap.has(key)) assignmentMap.set(key, []);
    assignmentMap.get(key)!.push({
      ...assignment,
      period_overrides: normalizePeriodOverrides(assignment.period_overrides),
    });
  }
  for (const userAssignments of assignmentMap.values()) {
    userAssignments.sort((left, right) => {
      const effectiveFromDiff = dateOnlyValue(right.effective_from).localeCompare(dateOnlyValue(left.effective_from));
      if (effectiveFromDiff) return effectiveFromDiff;
      return clean(right.created_at).localeCompare(clean(left.created_at));
    });
  }

  const periodMap = new Map<string, any[]>();
  for (const period of periods) {
    const key = String(period.schedule_id);
    if (!periodMap.has(key)) periodMap.set(key, []);
    periodMap.get(key)!.push(period);
  }
  const reportDays = new Set(days);
  const recordMap = new Map<string, any[]>();
  for (const record of records) {
    const storedWorkDate = dateOnlyValue(record.work_date);
    const checkInDate = reportDateFromTimestamp(record.check_in);
    const checkOutDate = reportDateFromTimestamp(record.check_out);
    // work_date is the business-day source of truth. The timestamp fallbacks keep
    // records visible if an older deployment saved a malformed/out-of-range work_date.
    const reportDate = reportDays.has(storedWorkDate)
      ? storedWorkDate
      : reportDays.has(checkInDate)
        ? checkInDate
        : reportDays.has(checkOutDate)
          ? checkOutDate
          : storedWorkDate || checkInDate || checkOutDate;
    if (!reportDate || !reportDays.has(reportDate)) continue;
    const key = `${record.user_id}:${reportDate}`;
    if (!recordMap.has(key)) recordMap.set(key, []);
    recordMap.get(key)!.push(record);
  }

  const permissionMap = new Map<string, any[]>();
  for (const permission of earlyPermissions) {
    const key = `${permission.user_id}:${dateOnlyValue(permission.work_date)}`;
    if (!permissionMap.has(key)) permissionMap.set(key, []);
    permissionMap.get(key)!.push(permission);
  }

  const rawRows: any[] = [];
  const headerMeta = new Map<string, { key: string; label: string; sortOrder: number; firstSeen: number }>();
  let headerSequence = 0;
  const periodKey = attendanceReportPeriodKey;

  for (const day of days) {
    for (const user of users) {
      const userAssignments = assignmentMap.get(String(user.id)) || [];
      const assignment = userAssignments.find((item) => dateOnlyValue(item.effective_from) <= day && (!item.effective_to || dateOnlyValue(item.effective_to) >= day)) || null;
      const assignmentBranchName = clean(assignment?.attendance_branch_name);
      const effectiveBranchId = assignmentBranchName ? "" : clean(assignment?.branch_id || user.branch_id);
      if (branchId && effectiveBranchId !== branchId) continue;
      if (attendanceBranchName && assignmentBranchName !== attendanceBranchName) continue;
      const dayRecords = recordMap.get(`${user.id}:${day}`) || [];
      const dayPermissions = permissionMap.get(`${user.id}:${day}`) || [];
      const visibleDayRecords = dayRecords.filter((record) => {
        const legacySourceKey = clean(record.legacy_source_key);
        const periodName = clean(record.period_name);
        return !legacySourceKey.startsWith("marketing:") && periodName !== "سجل التسويق السابق";
      });
      const assignedPeriodIds = normalizedIdList(assignment?.period_ids);
      const assignmentOverrides = normalizePeriodOverrides(assignment?.period_overrides);
      let schedulePeriods = assignment
        ? (periodMap.get(String(assignment.schedule_id)) || []).filter((period) => Boolean(period.is_active) && (!assignedPeriodIds.length || assignedPeriodIds.includes(clean(period.id))))
        : [];
      const isFriday = weekdayForDate(day) === 5;
      // Friday is one evening shift, even for users assigned a morning/evening split.
      // Keep each employee's Friday start/end settings; do not invent a morning shift.
      if (isFriday && fridayScheduleEnabled && schedulePeriods.length > 1) schedulePeriods = [schedulePeriods[0]];
      const isDayOff = Boolean(assignment)
        && parseWeeklyOffDay(assignment.weekly_off_day) !== null
        && weekdayForDate(day) === parseWeeklyOffDay(assignment.weekly_off_day);

      const slots: any[] = schedulePeriods.map((period) => {
        // Always prefer the punch belonging to the actual work date. Legacy
        // timestamp-derived rows may share a display date; they must not hide
        // the exact record that the administrator edits.
        const matchingRecords = visibleDayRecords.filter((item) => clean(item.period_id) === clean(period.id));
        const record = matchingRecords.find((item) => dateOnlyValue(item.work_date) === day)
          || matchingRecords[0]
          || (isFriday && fridayScheduleEnabled
            ? visibleDayRecords.find((item) => dateOnlyValue(item.work_date) === day) || visibleDayRecords[0]
            : null);
        const override = assignmentOverrides[clean(period.id)];
        const resolvedTimes = resolveAssignedPeriodTimes(period, override);
        const recordStartTime = report24HourTime(record?.scheduled_start_at);
        const recordEndTime = report24HourTime(record?.scheduled_end_at);
        const startTime = isFriday && fridayScheduleEnabled
          ? fridayStartTime
          : resolvedTimes.startTime || recordStartTime || clean(period.start_time).slice(0, 5);
        const configuredEndTime = isFriday && fridayScheduleEnabled
          ? fridayEndTime
          : resolvedTimes.endTime || recordEndTime || clean(period.end_time).slice(0, 5);
        return {
          id: period.id,
          name: isFriday && fridayScheduleEnabled ? "الفترة المسائية" : (clean(period.name) || "فترة العمل"),
          startTime,
          endTime: configuredEndTime,
          graceMinutes: Number(period.grace_minutes || 0),
          sortOrder: isFriday && fridayScheduleEnabled ? 2 : Number(period.sort_order || 0),
          record,
          isAssigned: true,
        };
      });

      for (const record of visibleDayRecords) {
        if (slots.some((slot) => slot.record?.id === record.id)) continue;
        // Historical Friday morning/evening records are not a second Friday shift.
        if (isFriday && fridayScheduleEnabled && slots.length) continue;
        slots.push({
          id: record.period_id || `record:${record.id}`,
          name: clean(record.period_name) || `فترة العمل ${slots.length + 1}`,
          startTime: report24HourTime(record.scheduled_start_at),
          endTime: report24HourTime(record.scheduled_end_at),
          graceMinutes: Number(record.grace_minutes || 0),
          sortOrder: Number(record.period_sort_order || slots.length + 1),
          record,
          isAssigned: false,
        });
      }
      // A historical record may have the same period *name* as the current
      // schedule, but a different period ID. The report previously counted
      // both and let the last legacy slot overwrite the corrected punch.
      const displaySlots = selectAttendanceReportSlots(slots, day, clean(assignment?.id));
      const expectedMinutes = attendanceReportExpectedMinutes(
        displaySlots, assignment?.daily_work_hours, isDayOff, isFriday && fridayScheduleEnabled,
      );

      const periodsByKey = new Map<string, any>();
      const creditedShifts: Array<{ period: { creditedMinutes: number }; attendedMinutes: number }> = [];
      for (const slot of displaySlots) {
        const record = slot.record;
        const delayMinutes = reportDelayMinutes(record?.check_in, day, slot.startTime, slot.graceMinutes, Number(record?.delay_minutes || 0));
        const permissionForShift = permissionForReportShift(
          dayPermissions, clean(slot.id), isFriday && fridayScheduleEnabled,
        );
        let result = "—";
        if (isDayOff || permissionForShift?.permission_type === 'vacation') {
          result = "إجازة";
        } else if (record?.check_in) {
          const statusText = delayMinutes > 0 ? "متأخر" : "حاضر";
          const workText = record.check_out ? `العمل ${formatMinutes(Number(record.work_minutes || 0))}` : "الفترة مفتوحة";
          const delayText = delayMinutes > 0 ? `تأخير ${formatMinutes(delayMinutes)}` : "بدون تأخير";
          const departureText = record.checkout_source === "authorized" ? " • إذن انصراف مبكر" : "";
          const exceptionalText = permissionForShift?.permission_type === 'exceptional' ? ' • إذن استثنائي' : '';
          result = `${statusText} • ${workText} • ${delayText}${departureText}${exceptionalText}`;
        } else if (permissionForShift) {
          result = permissionForShift.permission_type === 'exceptional' ? 'إذن استثنائي' : 'إذن انصراف';
        } else if (day < today) {
          result = "غائب";
        } else if (day === today) {
          const effectiveEnd = validTime(slot.endTime) ? timeMinutes(slot.endTime) : officialDayEndMinutes;
          result = nowMinutes >= effectiveEnd ? "غائب" : "لم يسجل";
        }
        const key = periodKey(slot.name);
        if (!headerMeta.has(key)) {
          headerMeta.set(key, { key, label: slot.name, sortOrder: slot.sortOrder, firstSeen: headerSequence++ });
        } else {
          const meta = headerMeta.get(key)!;
          meta.sortOrder = Math.min(meta.sortOrder, slot.sortOrder);
        }
        const periodForReport = {
          id: clean(slot.id),
          recordId: clean(record?.id) || null,
          name: slot.name,
          startTime: slot.startTime,
          endTime: slot.endTime,
          checkIn: record?.check_in || null,
          checkOut: record?.check_out || null,
          checkInText: reportClock(record?.check_in),
          checkOutText: reportClock(record?.check_out),
          checkoutSource: record?.check_out ? (record.checkout_source || null) : null,
          earlyDepartureFrom: record?.early_departure_from_at || null,
          earlyDepartureTo: record?.early_departure_to_at || null,
          earlyDepartureFromText: reportClock(record?.early_departure_from_at),
          earlyDepartureToText: reportClock(record?.early_departure_to_at),
          result,
          permission: permissionForShift ? {
            id: permissionForShift.id,
            permissionType: permissionForShift.permission_type,
            reason: permissionForShift.reason || '',
          } : null,
          delayMinutes,
          workMinutes: liveWorkMinutes(record),
          creditedMinutes: attendanceReportCreditedMinutes(record, day, slot.startTime, slot.endTime, delayMinutes, permissionForShift),
        };
        periodsByKey.set(key, periodForReport);
        creditedShifts.push({
          period: periodForReport,
          attendedMinutes: permissionForShift
            ? attendanceReportCreditedMinutes(record, day, slot.startTime, slot.endTime, delayMinutes, null)
            : periodForReport.creditedMinutes,
        });
      }
      // Keep credited vacation and exceptional hours within this employee's
      // configured target; a fully authorized day cannot generate overtime.
      const scheduledTotal = attendanceReportExpectedMinutes(displaySlots, null, false, false);
      if (assignment?.daily_work_hours != null && !isDayOff && expectedMinutes < scheduledTotal) {
        attendanceReportCapAuthorizedCredits(creditedShifts, expectedMinutes);
      }

      const mappedPermissions = dayPermissions.map((permission) => ({
        id: permission.id,
        fromAt: permission.from_at,
        toAt: permission.to_at,
        fromText: reportClock(permission.from_at),
        toText: reportClock(permission.to_at),
        authorizedAt: permission.authorized_at,
        permissionType: permission.permission_type || 'vacation',
        reason: permission.reason || '',
        periodId: permission.period_id || '',
        periodName: displaySlots.find((slot) => slot.id === permission.period_id ||
          (isFriday && fridayScheduleEnabled && permission.period_id === 'friday'))?.name || 'جميع الفترات',
      }));
      rawRows.push({
        date: day,
        branch: assignmentBranchName || assignment?.branch_name || user.branch_name || "—",
        userId: user.id,
        employeeNo: user.employee_no,
        name: user.full_name,
        scheduleName: assignment?.schedule_name || null,
        isDayOff,
        expectedMinutes,
        earlyDeparturePermissions: mappedPermissions,
        earlyDeparturePermission: mappedPermissions[0] || null,
        periodsByKey,
      });
    }
  }

  const orderedHeaders = Array.from(headerMeta.values()).sort((a, b) => a.sortOrder - b.sortOrder || a.firstSeen - b.firstSeen || a.label.localeCompare(b.label, "ar"));
  const periodHeaders = orderedHeaders.map((header) => header.label);
  const rows = rawRows.map((row) => ({
    ...row,
    periods: orderedHeaders.map((header) => row.periodsByKey.get(header.key) || null),
    periodsByKey: undefined,
  }));

  return {
    ok: true, from, to, today, officialDayEnd, branchId: rawBranchKey || null, rows, periodHeaders,
    users: users.map((user) => ({ id: user.id, fullName: user.full_name })),
  };
}

// Attendance correction is an explicitly assigned sensitive CORE permission.
// Superadmin alone does NOT grant it; a direct per-user allow is required.
const ATTENDANCE_CORRECTION_PERMISSION = 'attendance.records.correct';
function attendanceCorrectionAccount(user: Pick<SessionUser, 'permissions' | 'directPermissions' | 'deniedPermissions'>) {
  return user.permissions.includes('platform.superadmin')
    && user.directPermissions.includes(ATTENDANCE_CORRECTION_PERMISSION)
    && !user.deniedPermissions.includes(ATTENDANCE_CORRECTION_PERMISSION);
}

function riyadhClockInstant(workDate: string, clock: string): Date {
  // Saudi Arabia has a fixed UTC+03:00 offset; never use the browser's zone.
  return new Date(`${workDate}T${clock}:00+03:00`);
}

async function correctAttendanceRecord(body: Record<string, any>, actor: SessionUser) {
  if (!attendanceCorrectionAccount(actor)) throw new AttendanceError('CORRECTION_FORBIDDEN', 'لا توجد صلاحية لتصحيح بيانات الحضور', 403);
  const userId = clean(body.userId), periodId = clean(body.periodId), workDate = clean(body.workDate);
  const recordId = clean(body.recordId);
  const checkInTime = clean(body.checkInTime), checkOutTime = clean(body.checkOutTime);
  const reason = clean(body.reason);
  if (!validUuid(userId) || !validUuid(periodId) || !validDate(workDate) ||
      !Number.isFinite(Date.parse(`${workDate}T00:00:00Z`)) ||
      new Date(`${workDate}T00:00:00Z`).toISOString().slice(0, 10) !== workDate) {
    throw new AttendanceError('CORRECTION_INVALID_TARGET', 'حدد الموظف واليوم وفترة الدوام بشكل صحيح');
  }
  if (workDate > currentRiyadhDate() ||
      (Date.parse(`${currentRiyadhDate()}T00:00:00Z`) - Date.parse(`${workDate}T00:00:00Z`)) > 366 * 86400000) {
    throw new AttendanceError('CORRECTION_DATE_RANGE', 'التصحيح متاح للأيام الحالية والسابقة خلال سنة فقط');
  }
  if (recordId && !validUuid(recordId)) {
    throw new AttendanceError('CORRECTION_INVALID_RECORD', 'السجل المطلوب تصحيحه غير صحيح؛ حدّث التقرير وأعد فتح التصحيح');
  }
  if (!validTime(checkInTime) || (checkOutTime && !validTime(checkOutTime))) {
    throw new AttendanceError('CORRECTION_INVALID_TIME', 'حدد وقت الحضور والانصراف بصيغة صحيحة');
  }
  if (reason.length < 5 || reason.length > 1000) throw new AttendanceError('CORRECTION_REASON_REQUIRED', 'اكتب سبب التصحيح (5 أحرف على الأقل)');
  const checkIn = riyadhClockInstant(workDate, checkInTime);
  const checkOut = checkOutTime ? riyadhClockInstant(workDate, checkOutTime) : null;
  if (!Number.isFinite(checkIn.getTime()) || (checkOut && !Number.isFinite(checkOut.getTime()))) {
    throw new AttendanceError('CORRECTION_INVALID_TIME', 'وقت التصحيح غير صحيح');
  }
  if (checkIn.getTime() > Date.now() + 60000 || (checkOut && checkOut.getTime() > Date.now() + 60000)) {
    throw new AttendanceError('CORRECTION_FUTURE_TIME', 'لا يمكن تسجيل بصمة بتاريخ أو وقت مستقبلي');
  }
  if (checkOut && checkOut.getTime() <= checkIn.getTime()) {
    throw new AttendanceError('CORRECTION_CHECKOUT_BEFORE_CHECKIN', 'وقت الانصراف يجب أن يكون بعد وقت الحضور');
  }

  const sql = getSql();
  return sql.begin(async (tx) => {
    // Re-check the LIVE central permission override in this transaction.
    // A revoked grant cannot be bypassed by a stale browser/session flag.
    const [editor] = await tx<{ allowed: boolean }[]>`
      select exists(
        select 1 from core.users u
        join core.user_permission_overrides o on o.user_id=u.id and o.effect='allow'
        join core.permissions p on p.id=o.permission_id and p.is_active=true
        where u.id=${actor.id}::uuid and u.is_active=true
          and p.code=${ATTENDANCE_CORRECTION_PERMISSION}
          and not exists(
            select 1 from core.user_permission_overrides denied
            where denied.user_id=u.id and denied.permission_id=p.id and denied.effect='deny'
          )
      ) as allowed
    `;
    if (editor?.allowed !== true) {
      throw new AttendanceError('CORRECTION_FORBIDDEN', 'صلاحية تصحيح الحضور غير متاحة لهذا الحساب', 403);
    }
    const [employee] = await tx<{ id: string }[]>`
      select id::text from core.users where id=${userId}::uuid and is_active=true limit 1
    `;
    if (!employee) throw new AttendanceError('EMPLOYEE_NOT_FOUND', 'الموظف المطلوب غير موجود', 404);

    const [previous] = await tx<any[]>`
      select id::text,user_id::text,period_id::text,assignment_id::text,schedule_id::text,
        work_date::text,period_name,period_sort_order,scheduled_start_at,scheduled_end_at,
        grace_minutes,check_in,check_out,checkout_source,delay_minutes,work_minutes,status
      from core.attendance_records
      where user_id=${userId}::uuid and period_id=${periodId}::uuid and work_date=${workDate}::date
      for update
    `;
    if (recordId && (!previous || clean(previous.id) !== recordId)) {
      // Never silently correct a different punch than the one shown in the UI.
      throw new AttendanceError('CORRECTION_STALE_RECORD', 'تغيّر سجل البصمة منذ فتح التقرير. أعد تحميل التقرير وافتح التصحيح مرة أخرى.', 409,
        { currentRecordId: clean(previous?.id) || null,
          currentCheckIn: previous?.check_in ? new Date(previous.check_in).toISOString() : null,
          currentCheckOut: previous?.check_out ? new Date(previous.check_out).toISOString() : null });
    }
    if (previous?.check_out && !checkOutTime) {
      throw new AttendanceError('CORRECTION_CHECKOUT_REQUIRED', 'السجل له انصراف سابق، لا يمكن حذف وقت الانصراف أثناء التصحيح');
    }

    let assignmentId = clean(previous?.assignment_id), scheduleId = clean(previous?.schedule_id);
    let periodName = clean(previous?.period_name), sortOrder = Number(previous?.period_sort_order || 1);
    let scheduledStart = previous?.scheduled_start_at ? new Date(previous.scheduled_start_at) : null;
    let scheduledEnd = previous?.scheduled_end_at ? new Date(previous.scheduled_end_at) : null;
    let grace = Math.max(0, Number(previous?.grace_minutes || 0));

    if (!previous) {
      const [assignment] = await tx<any[]>`
        select id::text,user_id::text,schedule_id::text,period_ids,period_overrides,weekly_off_day
        from core.attendance_user_schedules
        where user_id=${userId}::uuid and effective_from <= ${workDate}::date
          and (effective_to is null or effective_to >= ${workDate}::date)
        order by effective_from desc,created_at desc limit 1
      `;
      const weekday = weekdayForDate(workDate);
      if (!assignment || parseWeeklyOffDay(assignment.weekly_off_day) === weekday) {
        throw new AttendanceError('CORRECTION_NO_SHIFT', 'الموظف ليس لديه فترة دوام لهذا اليوم');
      }
      const periodIds = normalizedIdList(assignment.period_ids);
      const configured = await tx<any[]>`
        select id::text,name,start_time::text,end_time::text,grace_minutes,sort_order
        from core.attendance_periods
        where schedule_id=${assignment.schedule_id}::uuid and is_active=true
        order by sort_order,start_time,id
      `;
      const assignedPeriods = configured.filter((period) => !periodIds.length || periodIds.includes(clean(period.id)));
      const period = assignedPeriods.find((item) => clean(item.id) === periodId);
      if (!period) throw new AttendanceError('CORRECTION_NO_SHIFT', 'الفترة المختارة غير مرتبطة بدوام الموظف لهذا اليوم');
      const [settings] = await tx<any[]>`
        select friday_start_time::text,friday_end_time::text from core.attendance_settings where id=1
      `;
      const fridayStart = clean(settings?.friday_start_time).slice(0, 5), fridayEnd = clean(settings?.friday_end_time).slice(0, 5);
      const fridayConfigured = weekday === 5 && validTime(fridayStart) && validTime(fridayEnd);
      if (fridayConfigured && assignedPeriods.length > 1 && clean(assignedPeriods[0]?.id) !== periodId) {
        throw new AttendanceError('CORRECTION_FRIDAY_SHIFT', 'يوم الجمعة يحتوي على الفترة المسائية المعتمدة فقط');
      }
      const override = normalizePeriodOverrides(assignment.period_overrides)[periodId];
      const times = resolveAssignedPeriodTimes(period, override);
      const fromTime = fridayConfigured ? fridayStart : times.startTime;
      const toTime = fridayConfigured ? fridayEnd : times.endTime;
      if (!validTime(fromTime) || !validTime(toTime)) throw new AttendanceError('CORRECTION_NO_SHIFT', 'مواعيد الفترة غير مكتملة');
      assignmentId = clean(assignment.id); scheduleId = clean(assignment.schedule_id);
      periodName = fridayConfigured ? 'الفترة المسائية' : clean(period.name);
      sortOrder = fridayConfigured ? 2 : Number(period.sort_order || 1);
      scheduledStart = riyadhClockInstant(workDate, fromTime);
      scheduledEnd = riyadhClockInstant(workDate, toTime);
      if (scheduledEnd.getTime() <= scheduledStart.getTime()) scheduledEnd = new Date(scheduledEnd.getTime() + 86400000);
      grace = Math.max(0, Number(period.grace_minutes || 0));
    }
    if (!scheduledStart || !scheduledEnd || !Number.isFinite(scheduledStart.getTime()) || !Number.isFinite(scheduledEnd.getTime())) {
      throw new AttendanceError('CORRECTION_INVALID_SCHEDULE', 'بيانات الفترة غير كافية لتعديل سجل الحضور');
    }
    if (previous?.check_in && Math.abs(new Date(previous.check_in).getTime() - checkIn.getTime()) < 60000 &&
        (!previous.check_out && !checkOut || (previous.check_out && checkOut &&
          Math.abs(new Date(previous.check_out).getTime() - checkOut.getTime()) < 60000))) {
      throw new AttendanceError('CORRECTION_NO_CHANGES', 'الوقت المطلوب مسجل بالفعل في قاعدة البيانات؛ راجع وقت الحضور الحالي في التقرير.', 409,
        { currentRecordId: clean(previous.id),
          currentCheckIn: new Date(previous.check_in).toISOString(),
          currentCheckOut: previous.check_out ? new Date(previous.check_out).toISOString() : null });
    }
    const delayMinutes = Math.max(0, Math.floor((checkIn.getTime() - scheduledStart.getTime() - grace * 60000) / 60000));
    const workMinutes = checkOut ? Math.max(0, Math.floor((checkOut.getTime() - checkIn.getTime()) / 60000)) : 0;
    const status = delayMinutes ? 'late' : 'present';
    let row: any;
    if (previous) {
      [row] = await tx<any[]>`
        update core.attendance_records set
          check_in=${checkIn.toISOString()}::timestamptz,
          check_out=${checkOut?.toISOString() || null}::timestamptz,
          checkout_source=${checkOut ? 'corrected' : null},
          delay_minutes=${delayMinutes},work_minutes=${workMinutes},status=${status},updated_at=now()
        where id=${previous.id}::uuid
        returning id::text,check_in,check_out,delay_minutes,work_minutes
      `;
    } else {
      [row] = await tx<any[]>`
        insert into core.attendance_records(
          user_id,assignment_id,schedule_id,period_id,work_date,period_name,period_sort_order,
          scheduled_start_at,scheduled_end_at,grace_minutes,check_in,check_out,checkout_source,
          delay_minutes,work_minutes,status,created_at,updated_at
        ) values (
          ${userId}::uuid,${assignmentId}::uuid,${scheduleId}::uuid,${periodId}::uuid,${workDate}::date,
          ${periodName},${sortOrder},${scheduledStart.toISOString()}::timestamptz,${scheduledEnd.toISOString()}::timestamptz,
          ${grace},${checkIn.toISOString()}::timestamptz,${checkOut?.toISOString() || null}::timestamptz,
          ${checkOut ? 'corrected' : null},${delayMinutes},${workMinutes},${status},now(),now()
        ) on conflict(user_id,period_id,work_date) where period_id is not null do nothing
        returning id::text,check_in,check_out,delay_minutes,work_minutes
      `;
      if (!row) throw new AttendanceError('CORRECTION_CONFLICT', 'تم تسجيل حضور للفترة أثناء التصحيح؛ حدّث التقرير وحاول مجددًا', 409);
    }
    // Confirm the exact persisted timestamps before recording a successful correction.
    const actualCheckIn = row?.check_in ? new Date(row.check_in).getTime() : NaN;
    const actualCheckOut = row?.check_out ? new Date(row.check_out).getTime() : null;
    if (actualCheckIn !== checkIn.getTime() || actualCheckOut !== (checkOut ? checkOut.getTime() : null)) {
      throw new AttendanceError('CORRECTION_NOT_PERSISTED', 'قاعدة البيانات لم تحفظ وقت التصحيح الجديد؛ لم يُعتمد التعديل', 409);
    }
    await tx`
      insert into core.attendance_record_corrections (
        record_id,user_id,period_id,work_date,old_check_in,old_check_out,new_check_in,new_check_out,
        old_delay_minutes,new_delay_minutes,old_work_minutes,new_work_minutes,reason,corrected_by
      ) values (
        ${row.id}::uuid,${userId}::uuid,${periodId}::uuid,${workDate}::date,
        ${previous?.check_in || null}::timestamptz,${previous?.check_out || null}::timestamptz,
        ${checkIn.toISOString()}::timestamptz,${checkOut?.toISOString() || null}::timestamptz,
        ${previous?.delay_minutes ?? null},${delayMinutes},${previous?.work_minutes ?? null},${workMinutes},
        ${reason},${actor.id}::uuid
      )
    `;
    return {
      ok: true, recordId: row.id, periodId, workDate,
      checkIn: new Date(row.check_in).toISOString(),
      checkOut: row.check_out ? new Date(row.check_out).toISOString() : null,
      message: 'تم تصحيح الحضور والانصراف وإعادة حساب التأخير والساعات، مع حفظ سجل التعديل',
    };
  });
}

async function authorizeEarlyDeparture(body: Record<string, any>, adminId: string) {
  const workDate = clean(body.workDate);
  if (!validDate(workDate)) throw new AttendanceError("WORK_DATE_REQUIRED", "تاريخ إذن الانصراف غير صحيح");

  const rawItems = Array.isArray(body.items) && body.items.length ? body.items : [body];
  const itemMap = new Map<string, { userId: string; periodId: string; fromTime: string; toTime: string; permissionType: 'departure' | 'vacation' | 'exceptional'; reason: string }>();
  for (const raw of rawItems) {
    const source = raw && typeof raw === "object" ? raw as Record<string, any> : {};
    const userId = clean(source.userId);
    const periodId = clean(source.periodId);
    const fromTime = clean(source.fromTime).slice(0, 5);
    const toTime = clean(source.toTime).slice(0, 5);
    if (!validUuid(userId)) throw new AttendanceError("USER_REQUIRED", "اختر مستخدمًا صحيحًا");
    if (periodId !== "friday" && !validUuid(periodId)) throw new AttendanceError("EARLY_DEPARTURE_PERIOD_REQUIRED", "اختر فترة الدوام التي يخصها إذن الانصراف");
    if (!validTime(fromTime) || !validTime(toTime)) throw new AttendanceError("EARLY_DEPARTURE_TIME_REQUIRED", "حدد وقت بداية ونهاية إذن الانصراف لكل مستخدم");
    if (timeMinutes(toTime) <= timeMinutes(fromTime)) throw new AttendanceError("EARLY_DEPARTURE_TIME_INVALID", "نهاية الإذن يجب أن تكون بعد بدايته");
    const permissionType = clean(source.permissionType);
    if (permissionType !== 'departure' && permissionType !== 'vacation' && permissionType !== 'exceptional') throw new AttendanceError('PERMISSION_TYPE_REQUIRED','حدد نوع الإذن: إذن انصراف أو إجازة أو إذن استثنائي');
    const reason = clean(source.reason).slice(0, 1000);
    if (!reason) throw new AttendanceError('PERMISSION_REASON_REQUIRED','اكتب سبب الإذن أو الإجازة');
    itemMap.set(`${userId}:${periodId}`, { userId, periodId, fromTime, toTime, permissionType: permissionType as 'departure' | 'vacation' | 'exceptional', reason });
  }
  const items = [...itemMap.values()];
  if (!items.length) throw new AttendanceError("USERS_REQUIRED", "اختر مستخدمًا واحدًا على الأقل");

  const sql = getSql();
  return sql.begin(async (tx) => {
    const userIds = [...new Set(items.map((item) => item.userId))];
    const users = await tx<any[]>`
      select id::text,full_name
      from core.users
      where id::text in ${tx(userIds)}
    `;
    const userMap = new Map<string, string>(users.map((user) => [String(user.id), clean(user.full_name) || "المستخدم"] as [string, string]));
    if (userMap.size !== userIds.length) throw new AttendanceError("USER_NOT_FOUND", "يوجد مستخدم غير موجود ضمن الاختيارات", 404);

    const [settings] = await tx<any[]>`
      select friday_start_time::text as friday_start_time,friday_end_time::text as friday_end_time
      from core.attendance_settings where id=1 limit 1
    `;
    const fridayFrom = clean(settings?.friday_start_time).slice(0,5);
    const fridayTo = clean(settings?.friday_end_time).slice(0,5);
    const isFriday = weekdayForDate(workDate) === 5;
    const saved: Array<{ userId: string; name: string; periodName: string; fromTime: string; toTime: string }> = [];
    for (const item of items) {
      // An authorization belongs to one of the employee's scheduled shifts,
      // independent of whether the employee has recorded attendance yet.
      const [assignment] = await tx<any[]>`
        select schedule_id::text,coalesce(period_ids,'{}'::uuid[]) as period_ids,
          coalesce(period_overrides,'{}'::jsonb) as period_overrides
        from core.attendance_user_schedules
        where user_id=${item.userId}::uuid and effective_from<=${workDate}::date
          and (effective_to is null or effective_to>=${workDate}::date)
        order by effective_from desc,created_at desc limit 1
      `;
      if (!assignment) throw new AttendanceError("USER_SCHEDULE_REQUIRED", `حدد مواعيد العمل للمستخدم ${userMap.get(item.userId)} قبل تسجيل إذن الانصراف`);
      const periods = await tx<any[]>`
        select id::text,name,start_time::text,end_time::text,sort_order
        from core.attendance_periods where schedule_id=${assignment.schedule_id}::uuid and is_active=true
        order by sort_order,start_time
      `;
      const assignedIds = normalizedIdList(assignment.period_ids);
      const selectedPeriods = periods.filter(period => !assignedIds.length || assignedIds.includes(clean(period.id)));
      const overrides = normalizePeriodOverrides(assignment.period_overrides);
      const fridayShift = isFriday && validTime(fridayFrom) && validTime(fridayTo) && fridayFrom !== fridayTo;
      // Friday has exactly one evening shift. Otherwise a period must belong to
      // this employee's effective schedule on the selected date.
      if (fridayShift && item.periodId !== "friday") throw new AttendanceError("EARLY_DEPARTURE_PERIOD_REQUIRED", "الجمعة فترة مسائية واحدة فقط");
      if (!fridayShift && item.periodId === "friday") throw new AttendanceError("EARLY_DEPARTURE_PERIOD_REQUIRED", "اختر إحدى فترات دوام الموظف");
      const selectedShift = fridayShift
        ? (selectedPeriods.length ? { name: "الفترة المسائية", startTime: fridayFrom, endTime: fridayTo } : null)
        : (() => {
          const period = selectedPeriods.find(period => clean(period.id) === item.periodId);
          return period ? { name: clean(period.name) || "فترة العمل", ...resolveAssignedPeriodTimes(period, overrides[clean(period.id)]) } : null;
        })();
      if (!selectedShift) throw new AttendanceError("EARLY_DEPARTURE_PERIOD_REQUIRED", `فترة الإذن غير موجودة في جدول ${userMap.get(item.userId)} لهذا التاريخ`);
      const permissionFitsShift = validTime(selectedShift.startTime) && validTime(selectedShift.endTime)
        && timeMinutes(item.fromTime) >= timeMinutes(selectedShift.startTime)
        && timeMinutes(item.toTime) <= timeMinutes(selectedShift.endTime);
      if (!permissionFitsShift) throw new AttendanceError("EARLY_DEPARTURE_OUTSIDE_SHIFT", `وقت إذن ${userMap.get(item.userId)} خارج ${selectedShift.name} (${selectedShift.startTime} - ${selectedShift.endTime})`);
      // Vacation always covers the exact assigned shift, never editable hours.
      if (item.permissionType === 'vacation' && (item.fromTime !== selectedShift.startTime || item.toTime !== selectedShift.endTime)) {
        throw new AttendanceError('VACATION_SHIFT_TIMES_REQUIRED', `الإجازة يجب أن تغطي ${selectedShift.name} كاملة من ${selectedShift.startTime} إلى ${selectedShift.endTime}`);
      }
      const [permissionClock] = await tx<any[]>`
        select
          ((${workDate}::date + ${item.fromTime}::time) at time zone ${ATTENDANCE_TIME_ZONE}) as from_at,
          ((${workDate}::date + ${item.toTime}::time) at time zone ${ATTENDANCE_TIME_ZONE}) as to_at
      `;
      const fromAt = permissionClock?.from_at;
      const toAt = permissionClock?.to_at;
      if (!fromAt || !toAt) throw new AttendanceError("EARLY_DEPARTURE_TIME_INVALID", "تعذر تحديد مدة إذن الانصراف");

      await tx`
        insert into core.attendance_early_departure_permissions(
          user_id,work_date,from_at,to_at,authorized_by,permission_type,reason,period_id,authorized_at,created_at,updated_at
        ) values (
          ${item.userId}::uuid,${workDate}::date,${fromAt}::timestamptz,${toAt}::timestamptz,${adminId}::uuid,${item.permissionType},${item.reason},${item.periodId},now(),now(),now()
        )
        on conflict(user_id,work_date,period_id) do update set
          from_at=excluded.from_at,
          to_at=excluded.to_at,
          authorized_by=excluded.authorized_by,
          permission_type=excluded.permission_type,
          reason=excluded.reason,
          period_id=excluded.period_id,
          authorized_at=now(),
          updated_at=now()
      `;

      saved.push({ userId: item.userId, name: userMap.get(item.userId) || "المستخدم", periodName: selectedShift.name, fromTime: item.fromTime, toTime: item.toTime });
    }

    return {
      ok: true,
      count: saved.length,
      items: saved,
      message: saved.length === 1
        ? `تم حفظ الإذن لـ ${saved[0].name} (${saved[0].periodName}) من ${saved[0].fromTime} إلى ${saved[0].toTime}`
        : `تم حفظ ${saved.length} إذن بنجاح`,
    };
  });
}

async function deleteEarlyDeparturePermission(body: Record<string, any>) {
  const permissionId = clean(body.permissionId);
  if (!validUuid(permissionId)) throw new AttendanceError('PERMISSION_REQUIRED','حدد الإذن المطلوب حذفه');
  const sql = getSql();
  return sql.begin(async (tx) => {
    const [permission] = await tx<any[]>`
      select id::text
      from core.attendance_early_departure_permissions
      where id=${permissionId}::uuid for update
    `;
    if (!permission) throw new AttendanceError('PERMISSION_NOT_FOUND','الإذن غير موجود أو سبق حذفه',404);
    await tx`delete from core.attendance_early_departure_permissions where id=${permissionId}::uuid`;
    return { ok:true, message:'تم حذف الإذن من الساعات المحتسبة دون تغيير بصمات الحضور والانصراف' };
  });
}

async function selfAttendanceStateForSession(user: { id: string; verifiedDeviceId?: string | null }) {
  const state: any = await getSelfAttendanceState(user.id);
  const deviceAttendanceRole = await getUserDeviceAttendanceRole(user.id, user.verifiedDeviceId || null);
  state.deviceAttendanceRole = deviceAttendanceRole;
  if (deviceAttendanceRole === "secondary" || deviceAttendanceRole === "unverified") {
    state.canCheckIn = false;
  }
  return state;
}

export default async function handler(request: VercelRequest, response: VercelResponse) {
  try {
    await ensureAttendanceSchema();
    const user = await requireUser(request, response);
    if (!user) return;

    if (request.method === "GET") {
      const view = clean(request.query.view);
      if (view === "self") {
        return response.status(200).json({ ok: true, state: await selfAttendanceStateForSession(user) });
      }
      if (view === "admin") {
        const admin = await requireAdmin(request, response);
        if (!admin) return;
        return response.status(200).json(await adminBootstrap());
      }
      if (view === "report") {
        const admin = await requireAdmin(request, response);
        if (!admin) return;
        const data = await reportData(request);
        return response.status(200).json({ ...data, canCorrectAttendance: attendanceCorrectionAccount(admin) });
      }
      return response.status(404).json({ ok: false, error: "العرض المطلوب غير موجود" });
    }

    if (request.method !== "POST") return response.status(405).json({ ok: false, error: "Method not allowed" });
    const body = bodyObject(request);
    const action = clean(body.action);

    if (action === "self_check_in") {
      const deviceRole = await getUserDeviceAttendanceRole(user.id, user.verifiedDeviceId || null);
      if (deviceRole === "secondary" || deviceRole === "unverified") throw new AttendanceError("PRIMARY_DEVICE_REQUIRED", "تسجيل الحضور متاح من الجهاز الأساسي فقط", 403);
      await checkInCurrentAttendance(user.id);
      return response.status(200).json({ ok: true, state: await selfAttendanceStateForSession(user) });
    }
    if (action === "self_check_out") {
      throw new AttendanceError("AUTO_CHECKOUT_ONLY", "تسجيل الانصراف يتم تلقائيًا حسب نهاية الدوام المحددة لليوزر", 400);
    }

    const admin = await requireAdmin(request, response);
    if (!admin) return;
    let result: any;
    if (action === "correct_attendance_record") result = await correctAttendanceRecord(body, admin);
    else if (action === "authorize_early_departure") result = await authorizeEarlyDeparture(body, admin.id);
    else if (action === "delete_early_departure_permission") result = await deleteEarlyDeparturePermission(body);
    else if (action === "save_settings") result = await saveSettings(body, admin.id);
    else if (action === "save_schedule") result = await saveSchedule(body, admin.id);
    else if (action === "delete_schedule") result = await deleteSchedule(body, admin.id);
    else if (action === "assign_users") result = await assignUsers(body, admin.id);
    else if (action === "set_device_policy") {
      const userIds = asArray(body.userIds).filter(validUuid);
      if (!userIds.length) throw new AttendanceError("USERS_REQUIRED", "اختر موظفًا واحدًا على الأقل");
      result = await setUserDevicePolicy(userIds, body.required === true, admin.id);
    } else if (action === "approve_device") {
      const deviceRecordId = clean(body.deviceRecordId);
      if (!validUuid(deviceRecordId)) throw new AttendanceError("DEVICE_NOT_FOUND", "الجهاز غير موجود", 404);
      result = await approveUserDevice(deviceRecordId, admin.id);
    } else if (action === "set_primary_device") {
      const deviceRecordId = clean(body.deviceRecordId);
      if (!validUuid(deviceRecordId)) throw new AttendanceError("DEVICE_NOT_FOUND", "الجهاز غير موجود", 404);
      result = await setPrimaryUserDevice(deviceRecordId, admin.id);
    } else if (action === "revoke_device") {
      const deviceRecordId = clean(body.deviceRecordId);
      if (!validUuid(deviceRecordId)) throw new AttendanceError("DEVICE_NOT_FOUND", "الجهاز غير موجود", 404);
      result = await revokeUserDevice(deviceRecordId, admin.id);
    } else throw new AttendanceError("UNSUPPORTED_ACTION", "الإجراء غير مدعوم", 400);
    return response.status(200).json(result);
  } catch (error: any) {
    console.error("Attendance API failed", error);
    const status = error instanceof AttendanceError ? error.status : 400;
    return response.status(status).json({
      ok: false,
      code: error?.code || "ATTENDANCE_ERROR",
      error: clean(error?.message) || "تعذر تنفيذ عملية الحضور والانصراف",
      ...(error?.details || {}),
    });
  }
}
