/** Independent Marketing SMS+ escalation queue. Never modifies Tracking SMS+ configuration. */
import { getSql, tryWithDatabaseAdvisoryLock } from './_db.js';
import { queueFirebaseSms } from './_firebase-sms.js';
import { normalizePhone } from './_phone-utils.js';

export type MarketingSmsStatus = 'inquiry' | 'submitted';
export type ReminderSetting = { status: MarketingSmsStatus; stage: 1 | 2; enabled: boolean; minutes: number; phones: string[] };

const statuses: MarketingSmsStatus[] = ['inquiry', 'submitted'];
const defaultSettings: ReminderSetting[] = statuses.flatMap(status => ([
  { status, stage: 1 as const, enabled: false, minutes: 10, phones: [] },
  { status, stage: 2 as const, enabled: false, minutes: 20, phones: [] },
]));

/** DDL is isolated from Tracking's tables and from the Marketing workflow bootstrap. */
export async function ensureMarketingSmsSchema() {
  const sql = getSql();
  await sql`create table if not exists marketing.sms_reminder_settings (
    item_status text not null check(item_status in ('inquiry','submitted')),
    stage smallint not null check(stage in (1,2)),
    enabled boolean not null default false,
    delay_minutes integer not null check(delay_minutes between 1 and 10080),
    recipient_phones text[] not null default '{}',
    updated_by uuid references core.users(id), updated_at timestamptz not null default now(),
    primary key(item_status,stage)
  )`;
  await sql`create table if not exists marketing.sms_reminder_deliveries (
    id uuid primary key default gen_random_uuid(), item_id uuid not null references marketing.work_items(id) on delete cascade,
    cycle_key text not null, item_status text not null, stage smallint not null,
    phone text not null, state text not null default 'reserved' check(state in ('reserved','queued','failed')),
    firebase_document_id text, error text, reserved_at timestamptz not null default now(), queued_at timestamptz,
    unique(item_id,cycle_key,item_status,stage,phone)
  )`;
  return sql;
}

export class MarketingSmsTestInputError extends Error {
  constructor() { super('أدخل رقم جوال سعودي صحيح للاختبار'); }
}

export class MarketingSmsTestRateLimitError extends Error {
  constructor() { super('تم إرسال اختبار خلال الدقيقة الحالية. انتظر دقيقة قبل تجربة إرسال رسالة أخرى.'); }
}

/** Manual diagnostic from Marketing Settings; no Tracking SMS+ state is touched.
 * A successful queue response confirms Firestore acceptance, not delivery to the handset. */
export async function sendMarketingSmsTest(phoneInput: unknown, actorId: string) {
  const phone = normalizePhone(phoneInput);
  if (!/^9665\d{8}$/.test(phone)) throw new MarketingSmsTestInputError();
  // Independent from the recurring reminders: creating a test log never changes
  // their bootstrap, schedule, or Tracking's SMS+ tables.
  const sql = getSql();
  await sql`create table if not exists marketing.sms_test_deliveries (
    id uuid primary key default gen_random_uuid(),
    actor_id uuid not null references core.users(id),
    phone text not null,
    minute_bucket timestamptz not null,
    state text not null default 'reserved' check(state in ('reserved','queued','failed')),
    firebase_document_id text,
    error text,
    created_at timestamptz not null default now(),
    unique(actor_id, minute_bucket)
  )`;
  const [reservation] = await sql<{id: string}[]>`
    insert into marketing.sms_test_deliveries(actor_id,phone,minute_bucket)
    values(${actorId}::uuid,${phone},date_trunc('minute',now()))
    on conflict(actor_id,minute_bucket) do nothing returning id::text
  `;
  if (!reservation) throw new MarketingSmsTestRateLimitError();
  try {
    const queued = await queueFirebaseSms({
      byUid: actorId,
      createdAt: new Date(),
      message: 'رسالة اختبار SMS+ من نظام التسويق MZJ. إذا وصلتك هذه الرسالة، فإن استقبال الرسائل على هذا الجوال يعمل.',
      meta: { test: true, system: 'marketing', initiatedFrom: 'marketing-sms-settings' },
      phone, to: phone, source: 'marketing', status: 'queued',
    });
    await sql`
      update marketing.sms_test_deliveries set state='queued',firebase_document_id=${queued.documentId}
      where id=${reservation.id}::uuid
    `;
    return { status: 'queued' as const, phone, documentId: queued.documentId };
  } catch (error) {
    await sql`
      update marketing.sms_test_deliveries set state='failed',error=${String(error instanceof Error ? error.message : error).slice(0,500)}
      where id=${reservation.id}::uuid
    `.catch(() => undefined);
    throw error;
  }
}

export async function readMarketingSmsSettings(): Promise<ReminderSetting[]> {
  const sql = await ensureMarketingSmsSchema();
  const rows = await sql<any[]>`select item_status as status,stage,enabled,delay_minutes as minutes,recipient_phones as phones from marketing.sms_reminder_settings order by item_status,stage`;
  return defaultSettings.map(defaultRow => {
    const row = rows.find(r => r.status === defaultRow.status && Number(r.stage) === defaultRow.stage);
    return row ? { status: defaultRow.status, stage: defaultRow.stage, enabled: row.enabled === true, minutes: Number(row.minutes), phones: row.phones || [] } : defaultRow;
  });
}

export async function saveMarketingSmsSettings(input: unknown, actorId: string) {
  if (!Array.isArray(input) || input.length !== 4) throw new Error('أدخل إعدادين لكل حالة');
  const normalized: ReminderSetting[] = [];
  for (const status of statuses) {
    for (const stage of [1, 2] as const) {
      const entry = input.find(x => x?.status === status && Number(x.stage) === stage);
      if (!entry) throw new Error('إعدادات التذكيرات غير مكتملة');
      const minutes = Number(entry.minutes);
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) throw new Error('المدة من دقيقة إلى 10080 دقيقة');
      const rawPhones: string[] = Array.isArray(entry.phones) ? entry.phones : String(entry.phones || '').split(/[\s,;،]+/);
      const phones = [...new Set(rawPhones.map(value => normalizePhone(String(value))).filter(phone => /^9665\d{8}$/.test(phone)))];
      const hasInvalidPhone = rawPhones.some(raw => String(raw).trim() && !/^9665\d{8}$/.test(normalizePhone(String(raw))));
      if (hasInvalidPhone || phones.length > 20) throw new Error('أرقام المستلمين يجب أن تكون أرقام جوال سعودية صحيحة (حتى 20 رقمًا)');
      if (entry.enabled && !phones.length) throw new Error('أضف رقمًا واحدًا على الأقل للتذكير المفعّل');
      normalized.push({status,stage,enabled:entry.enabled === true,minutes,phones});
    }
    const [first,second] = normalized.slice(-2);
    if (second.minutes <= first.minutes) throw new Error('مدة التذكير الثاني يجب أن تكون أكبر من الأول');
  }
  const sql = await ensureMarketingSmsSchema();
  await sql.begin(async tx => {
    for (const row of normalized) await tx`
      insert into marketing.sms_reminder_settings(item_status,stage,enabled,delay_minutes,recipient_phones,updated_by)
      values(${row.status},${row.stage},${row.enabled},${row.minutes},${row.phones},${actorId}::uuid)
      on conflict(item_status,stage) do update set enabled=excluded.enabled,delay_minutes=excluded.delay_minutes,
      recipient_phones=excluded.recipient_phones,updated_by=excluded.updated_by,updated_at=now()`;
  });
  return normalized;
}

type PendingRow = { item_id: string; cycle_key: string; item_status: MarketingSmsStatus; task_no: string; requirement_no: number; task_name: string; assignee_name: string; question: string; started_at: string; elapsed_minutes: number };

function smsBody(row: PendingRow) {
  const prefix = row.item_status === 'inquiry' ? 'تنبيه استفسار من قسم التنفيذ' : 'تنبيه تأخر مطلوب قيد المراجعة';
  const details = row.item_status === 'inquiry'
    ? `الاستفسار: ${row.question || 'يرجى مراجعة الاستفسار'}`
    : `قيد المراجعة منذ: ${Math.floor(row.elapsed_minutes)} دقيقة`;
  return `${prefix}\n\nرقم المطلوب: ${row.task_no} / ${row.requirement_no}\nرقم التكليف: ${row.task_no}\nاسم التاسك: ${row.task_name}\nالمنفذ: ${row.assignee_name}\n${details}\n\nيرجى مراجعة ${row.item_status === 'inquiry' ? 'الاستفسار والرد عليه' : 'المطلوب'} من خلال النظام`;
}

/** Query unaddressed states from the database on every tick; status alone is not sufficient. */
async function openPendingRows(): Promise<PendingRow[]> {
  const sql = getSql();
  return sql<PendingRow[]>`
    select i.id::text as item_id, i.status as item_status, t.task_no, (select count(*)::integer from marketing.work_items w2 where w2.task_id=i.task_id and (w2.sort_order,w2.created_at,w2.id)<=(i.sort_order,i.created_at,i.id)) as requirement_no, t.name as task_name,
      coalesce(u.full_name,'—') as assignee_name,
      coalesce(q.question,'') as question,
      (case when i.status='inquiry' then q.asked_at else i.submitted_at end) as started_at,
      (case when i.status='inquiry' then q.id::text else to_char(i.submitted_at at time zone 'UTC','YYYYMMDDHH24MISS.US') end) as cycle_key,
      extract(epoch from (now()-(case when i.status='inquiry' then q.asked_at else i.submitted_at end)))/60 as elapsed_minutes
    from marketing.work_items i join marketing.work_tasks t on t.id=i.task_id and not t.is_deleted
      join core.users u on u.id=i.assigned_to
      left join lateral (select id,question,asked_at from marketing.work_item_inquiries
        where item_id=i.id and answered_at is null order by asked_at desc limit 1) q on true
    where (i.status='inquiry' and q.id is not null)
      or (i.status='submitted' and i.submitted_at is not null
        and exists(select 1 from marketing.work_format_reviews f where f.item_id=i.id and f.status='submitted'))
  `;
}

async function isStillPending(row: PendingRow) {
  const sql = getSql();
  const [found] = await sql<any[]>`
    select 1 from marketing.work_items i
    where i.id=${row.item_id}::uuid and i.status=${row.item_status}
    and ((${row.item_status}='inquiry' and exists (
        select 1 from marketing.work_item_inquiries q where q.item_id=i.id and q.id::text=${row.cycle_key} and q.answered_at is null))
      or (${row.item_status}='submitted' and i.submitted_at is not null
        and to_char(i.submitted_at at time zone 'UTC','YYYYMMDDHH24MISS.US')=${row.cycle_key}
        and exists(select 1 from marketing.work_format_reviews f where f.item_id=i.id and f.status='submitted')))
    limit 1`;
  return Boolean(found);
}

/** Once a delivery is reserved, do not resend blindly after an ambiguous network outcome. */
export async function runMarketingSmsReminders() {
  const lock = await tryWithDatabaseAdvisoryLock('marketing-sms-reminders',async () => {
    const sql = await ensureMarketingSmsSchema();
    const settings = (await readMarketingSmsSettings()).filter(s => s.enabled && s.phones.length);
    if (!settings.length) return { evaluated: 0, queued: 0, failed: 0 };
    const pending = await openPendingRows();
    let queued=0,failed=0;
    for (const row of pending.slice(0, 300)) {
      for (const rule of settings.filter(s => s.status === row.item_status && row.elapsed_minutes >= s.minutes)) {
        for (const phone of rule.phones) {
          if (!await isStillPending(row)) continue;
          const [reservation] = await sql<any[]>`
            insert into marketing.sms_reminder_deliveries(item_id,cycle_key,item_status,stage,phone)
            values(${row.item_id}::uuid,${row.cycle_key},${row.item_status},${rule.stage},${phone})
            on conflict do nothing returning id::text`;
          if (!reservation) continue;
          try {
            if (!await isStillPending(row)) {
              await sql`update marketing.sms_reminder_deliveries set state='failed',error='تم الرد أو إتمام المراجعة' where id=${reservation.id}::uuid`;
              continue;
            }
            const sent = await queueFirebaseSms({
              byUid:'marketing-sms-scheduler', createdAt:new Date(), message:smsBody(row),
              meta:{ itemId:row.item_id, cycleKey:row.cycle_key, taskNo:row.task_no, status:row.item_status, reminderStage:rule.stage },
              phone, to:phone, source:'marketing', status:'queued',
            });
            await sql`update marketing.sms_reminder_deliveries set state='queued',firebase_document_id=${sent.documentId},queued_at=now() where id=${reservation.id}::uuid`;
            queued++;
          } catch (error) {
            await sql`update marketing.sms_reminder_deliveries set state='failed',error=${String(error instanceof Error ? error.message : error).slice(0,500)} where id=${reservation.id}::uuid`;
            failed++;
          }
        }
      }
    }
    return { evaluated:pending.length, queued, failed };
  });
  return lock.acquired ? { busy:false, ...lock.result } : { busy:true, evaluated:0, queued:0, failed:0 };
}
