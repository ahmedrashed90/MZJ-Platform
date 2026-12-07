/** Independent Marketing SMS+ escalation queue. Never modifies Tracking SMS+ configuration. */
import { getSql } from './_db.js';
import { queueFirebaseSms } from './_firebase-sms.js';
import { normalizePhone } from './_phone-utils.js';

export type MarketingSmsStatus = 'inquiry' | 'submitted';
export type MarketingReminderChannel = 'whatsapp' | 'sms';
export type ReminderSetting = { status: MarketingSmsStatus; stage: 1 | 2; enabled: boolean; minutes: number; phones: string[]; channel: MarketingReminderChannel; templateId: string | null };

const statuses: MarketingSmsStatus[] = ['inquiry', 'submitted'];
const defaultSettings: ReminderSetting[] = statuses.flatMap(status => ([
  { status, stage: 1 as const, enabled: false, minutes: 10, phones: [], channel: 'sms' as const, templateId: null },
  { status, stage: 2 as const, enabled: false, minutes: 20, phones: [], channel: 'sms' as const, templateId: null },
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
  await sql`alter table marketing.sms_reminder_settings add column if not exists channel text not null default 'sms'`;
  await sql`alter table marketing.sms_reminder_settings add column if not exists template_id uuid`;
  await sql`create table if not exists marketing.sms_reminder_deliveries (
    id uuid primary key default gen_random_uuid(), item_id uuid not null references marketing.work_items(id) on delete cascade,
    cycle_key text not null, item_status text not null, stage smallint not null,
    phone text not null, state text not null default 'reserved' check(state in ('reserved','queued','failed')),
    firebase_document_id text, error text, reserved_at timestamptz not null default now(), queued_at timestamptz,
    unique(item_id,cycle_key,item_status,stage,phone)
  )`;
  await sql`alter table marketing.sms_reminder_deliveries add column if not exists channel text not null default 'sms'`;
  await sql`create table if not exists marketing.sms_reminder_runner_status (
    id smallint primary key default 1 check(id=1),
    last_started_at timestamptz,
    last_scheduled_at timestamptz,
    last_trigger text not null default 'scheduled' check(last_trigger in ('scheduled','manual')),
    last_finished_at timestamptz,
    last_state text not null default 'never' check(last_state in ('never','running','ok','error')),
    last_error text,
    evaluated integer not null default 0,
    queued integer not null default 0,
    failed integer not null default 0,
    active_rules integer not null default 0
  )`;
  await sql`alter table marketing.sms_reminder_runner_status add column if not exists lease_expires_at timestamptz`;
  await sql`insert into marketing.sms_reminder_runner_status(id) values(1) on conflict do nothing`;
  return sql;
}

export async function readMarketingSmsHealth() {
  const sql = getSql();
  const [row] = await sql<any[]>`select last_started_at,last_scheduled_at,last_trigger,last_finished_at,last_state,last_error,
    evaluated,queued,failed,active_rules from marketing.sms_reminder_runner_status where id=1`;
  return {
    cronConfigured: Boolean(String(process.env.CRON_SECRET || '').trim()),
    lastStartedAt: row?.last_started_at || null,
    lastScheduledAt: row?.last_scheduled_at || null,
    lastTrigger: row?.last_trigger || 'scheduled',
    lastFinishedAt: row?.last_finished_at || null,
    state: row?.last_state || 'never',
    error: row?.last_error || null,
    evaluated: Number(row?.evaluated || 0), queued: Number(row?.queued || 0),
    failed: Number(row?.failed || 0), activeRules: Number(row?.active_rules || 0),
  };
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

export async function readMarketingSmsSettings(db?: ReturnType<typeof getSql>): Promise<ReminderSetting[]> {
  const sql = db ?? await ensureMarketingSmsSchema();
  const rows = await sql<any[]>`select item_status as status,stage,enabled,delay_minutes as minutes,recipient_phones as phones,channel,template_id::text as "templateId" from marketing.sms_reminder_settings order by item_status,stage`;
  return defaultSettings.map(defaultRow => {
    const row = rows.find(r => r.status === defaultRow.status && Number(r.stage) === defaultRow.stage);
    return row ? { status: defaultRow.status, stage: defaultRow.stage, enabled: row.enabled === true, minutes: Number(row.minutes), phones: row.phones || [], channel: row.channel === 'whatsapp' ? 'whatsapp' : 'sms', templateId: row.templateId || null } : defaultRow;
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
      const rawPhones: string[] = (Array.isArray(entry.phones) ? entry.phones : [entry.phones || ''])
        .flatMap((value: unknown) => String(value || '').split(/[\s,;،]+/)).filter(Boolean);
      const phones = [...new Set(rawPhones.map(value => normalizePhone(String(value))).filter(phone => /^9665\d{8}$/.test(phone)))];
      const hasInvalidPhone = rawPhones.some(raw => String(raw).trim() && !/^9665\d{8}$/.test(normalizePhone(String(raw))));
      if (hasInvalidPhone || phones.length > 20) throw new Error('أرقام المستلمين يجب أن تكون أرقام جوال سعودية صحيحة (حتى 20 رقمًا)');
      if (entry.enabled && !phones.length) throw new Error('أضف رقمًا واحدًا على الأقل للتذكير المفعّل');
      const channel: MarketingReminderChannel = entry.channel === 'whatsapp' ? 'whatsapp' : 'sms';
      const templateId = channel === 'whatsapp' && /^[0-9a-f-]{36}$/i.test(String(entry.templateId || '')) ? String(entry.templateId) : null;
      if (entry.enabled && channel === 'whatsapp' && !templateId) throw new Error('اختر قالب واتساب للتذكير المفعّل');
      normalized.push({status,stage,enabled:entry.enabled === true,minutes,phones,channel,templateId});
    }
    const [first,second] = normalized.slice(-2);
    if (second.minutes <= first.minutes) throw new Error('مدة التذكير الثاني يجب أن تكون أكبر من الأول');
  }
  const sql = await ensureMarketingSmsSchema();
  for (const id of new Set(normalized.filter(r => r.templateId).map(r => r.templateId as string))) {
    const [template] = await sql<any[]>`select 1 from crm.message_templates where id=${id}::uuid and is_active=true limit 1`;
    if (!template) throw new Error('قالب واتساب المختار غير موجود أو غير مفعّل');
  }
  await sql.begin(async tx => {
    for (const row of normalized) await tx`
      insert into marketing.sms_reminder_settings(item_status,stage,enabled,delay_minutes,recipient_phones,channel,template_id,updated_by)
      values(${row.status},${row.stage},${row.enabled},${row.minutes},${row.phones},${row.channel},${row.templateId}::uuid,${actorId}::uuid)
      on conflict(item_status,stage) do update set enabled=excluded.enabled,delay_minutes=excluded.delay_minutes,
      recipient_phones=excluded.recipient_phones,channel=excluded.channel,template_id=excluded.template_id,updated_by=excluded.updated_by,updated_at=now()`;
  });
  return normalized;
}

type PendingRow = { item_id: string; cycle_key: string; item_status: MarketingSmsStatus; task_no: string; requirement_no: number; task_name: string; assignee_name: string; question: string; started_at: string; elapsed_minutes: number };

/** Compact on purpose: long multi-line Arabic SMS is split into several parts and
 * some carriers drop them. The requirement number finds the full task in the dashboard. */
function smsBody(row: PendingRow) {
  const clip = (value: string, max: number) => {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  };
  const head = row.item_status === 'inquiry' ? 'استفسار من التنفيذ' : 'مطلوب قيد المراجعة';
  const tail = row.item_status === 'inquiry'
    ? clip(row.question || 'يرجى مراجعة الاستفسار', 40)
    : `منذ ${Math.floor(row.elapsed_minutes)} دقيقة`;
  return `${head}\nرقم المطلوب: ${row.task_no} / ${row.requirement_no}\nالمنفذ: ${clip(row.assignee_name, 20)}\n${tail}`;
}

/** WhatsApp template parameters must be single-line and non-empty. */
function waValue(value: unknown, max = 200) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  return text || '-';
}

/** Variable order of the Mersal template: {{1}} requirement no, {{2}} task, {{3}} assignee, {{4}} inquiry text / elapsed. */
export function marketingWhatsappValues(row: PendingRow) {
  return [
    waValue(`${row.task_no} / ${row.requirement_no}`),
    waValue(row.task_name, 60),
    waValue(row.assignee_name),
    row.item_status === 'inquiry' ? waValue(row.question || 'يرجى مراجعة الاستفسار', 300) : waValue(`${Math.floor(row.elapsed_minutes)} دقيقة`),
  ];
}

export function renderMarketingTemplate(content: string, values: string[]) {
  return String(content || '').replace(/{{\s*(\d+)\s*}}/g, (_m, index) => values[Number(index) - 1] ?? '-');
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

async function loadTemplate(sql: ReturnType<typeof getSql>, id: string) {
  const [template] = await sql<any[]>`select *,id::text from crm.message_templates where id=${id}::uuid and is_active=true limit 1`;
  return template || null;
}

/** Database-time lease instead of a session advisory lock: a function killed by a
 * Vercel timeout can leave a session lock held on a pooled connection, which made
 * every later tick return busy:true and send nothing. A lease simply expires. */
async function withReminderLease<T>(work: () => Promise<T>): Promise<{ acquired: boolean; result?: T }> {
  const sql = await ensureMarketingSmsSchema();
  const [lease] = await sql<any[]>`update marketing.sms_reminder_runner_status
    set lease_expires_at=now()+interval '110 seconds'
    where id=1 and (lease_expires_at is null or lease_expires_at<=now()) returning id`;
  if (!lease) return { acquired: false };
  try {
    return { acquired: true, result: await work() };
  } finally {
    await sql`update marketing.sms_reminder_runner_status set lease_expires_at=null where id=1`.catch(() => undefined);
  }
}

/** Once a delivery is reserved, do not resend blindly after an ambiguous network outcome. */
export async function runMarketingSmsReminders(trigger: 'scheduled' | 'manual' = 'scheduled') {
  const lock = await withReminderLease(async () => {
    const sql = await ensureMarketingSmsSchema();
    await sql`update marketing.sms_reminder_runner_status set last_started_at=now(),
      last_scheduled_at=case when ${trigger}='scheduled' then now() else last_scheduled_at end,
      last_trigger=${trigger},last_state='running',last_error=null where id=1`;
    let evaluated=0,queued=0,failed=0,activeRules=0;
    const templates = new Map<string, any>();
    try {
      const settings = (await readMarketingSmsSettings(sql)).filter(s => s.enabled && s.phones.length);
      activeRules = settings.length;
      if (settings.length) {
        const pending = await openPendingRows();
        evaluated = pending.length;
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
                if (rule.channel === 'whatsapp') {
                  const template = rule.templateId ? templates.get(rule.templateId) ?? await loadTemplate(sql, rule.templateId) : null;
                  templates.set(rule.templateId || '', template);
                  if (!template) throw new Error('قالب واتساب غير موجود أو غير مفعّل');
                  const text = renderMarketingTemplate(String(template.content || ''), marketingWhatsappValues(row));
                  const { deliverDirectWhatsapp } = await import('./_crm-messaging.js');
                  await deliverDirectWhatsapp({ phone, text, template, idempotencyKey:`marketing-wa:${row.item_id}:${row.cycle_key}:${rule.stage}:${phone}`, reason:`marketing_${row.item_status}_stage_${rule.stage}` });
                  await sql`update marketing.sms_reminder_deliveries set state='queued',channel='whatsapp',queued_at=now() where id=${reservation.id}::uuid`;
                  queued++;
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
      }
      await sql`update marketing.sms_reminder_runner_status set last_finished_at=now(),
        last_state='ok',last_error=null,evaluated=${evaluated},queued=${queued},
        failed=${failed},active_rules=${activeRules} where id=1`;
      return { evaluated, queued, failed, activeRules };
    } catch (error) {
      const errorText = String(error instanceof Error ? error.message : error).slice(0,500);
      await sql`update marketing.sms_reminder_runner_status set last_finished_at=now(),
        last_state='error',last_error=${errorText},evaluated=${evaluated},queued=${queued},
        failed=${failed},active_rules=${activeRules} where id=1`.catch(() => undefined);
      throw error;
    }
  });
  return lock.acquired ? { busy:false, ...lock.result } : { busy:true, evaluated:0, queued:0, failed:0, activeRules:0 };
}
