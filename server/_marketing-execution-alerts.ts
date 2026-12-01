import { clean, normalizePhone } from "./_crm-utils.js";
import { getSql } from "./_db.js";
import { deliverDirectWhatsapp } from "./_crm-messaging.js";

let schemaPromise: Promise<void> | null = null;

export async function ensureMarketingExecutionAlertsSchema() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      const sql = getSql();
      await sql`
        create table if not exists crm.marketing_execution_alert_settings (
          id text primary key default 'default',
          inquiry_enabled boolean not null default false,
          inquiry_first_minutes integer not null default 10,
          inquiry_first_phone text,
          inquiry_second_minutes integer not null default 20,
          inquiry_second_phone text,
          inquiry_template_id uuid,
          inquiry_started_at timestamptz,
          review_enabled boolean not null default false,
          review_first_minutes integer not null default 30,
          review_first_phone text,
          review_second_minutes integer not null default 60,
          review_second_phone text,
          review_template_id uuid,
          review_started_at timestamptz,
          updated_by uuid references core.users(id),
          updated_at timestamptz not null default now()
        )
      `;
      await sql`insert into crm.marketing_execution_alert_settings(id) values('default') on conflict(id) do nothing`;
      await sql`
        create table if not exists crm.marketing_execution_alerts (
          id uuid primary key default gen_random_uuid(),
          alert_kind text not null check(alert_kind in ('inquiry','review')),
          source_id uuid not null,
          item_id uuid not null,
          anchor_at timestamptz not null,
          stage integer not null check(stage in (1,2)),
          phone text,
          task_label text,
          executor_name text,
          message_text text,
          outbound_job_id uuid,
          status text not null default 'queued' check(status in ('queued','sent','failed')),
          error_message text,
          metadata jsonb not null default '{}'::jsonb,
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now(),
          processed_at timestamptz,
          unique(alert_kind,source_id,anchor_at,stage)
        )
      `;
      await sql`create index if not exists crm_marketing_execution_alerts_status_idx on crm.marketing_execution_alerts(status,created_at)`;
    })().catch((error) => { schemaPromise = null; throw error; });
  }
  return schemaPromise;
}

function numberedTemplateSlots(content: unknown) {
  const slots = new Set<number>();
  const text = clean(content);
  const pattern = /{{\s*(\d+)\s*}}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    const value = Number(match[1]);
    if (Number.isFinite(value) && value > 0) slots.add(value);
  }
  return Array.from(slots).sort((a, b) => a - b);
}

export function hasExactlyThreeTemplateVariables(content: unknown) {
  const slots = numberedTemplateSlots(content);
  return slots.length === 3 && slots.every((value, index) => value === index + 1);
}

function renderNumberedTemplate(content: unknown, params: string[]) {
  let text = clean(content);
  params.forEach((value, index) => {
    text = text.replace(new RegExp(`{{\\s*${index + 1}\\s*}}`, "g"), clean(value));
  });
  return text;
}

function compactTaskName(value: unknown) {
  const full = clean(value).replace(/\s+/g, " ");
  if (!full) return "تاسك";
  const questionMark = full.search(/[؟?]/);
  if (questionMark >= 0) return full.slice(0, Math.min(questionMark + 1, 180)).trim();
  return full.slice(0, 180).trim();
}

function elapsedLabel(minutes: number) {
  const value = Math.max(1, Math.floor(minutes));
  if (value >= 1440) return `${Math.floor(value / 1440)} يوم`;
  if (value >= 60) return `${Math.floor(value / 60)} ساعة`;
  return `${value} دقيقة`;
}

async function addMarketingLog(data: { action: string; reason: string; messageText: string; taskLabel: string; executorName: string; phone: string; metadata?: any }) {
  const sql = getSql();
  await sql`
    insert into crm.inbox_agent_logs(action,reason,message_text,customer_name,assigned_name,manager_name,metadata)
    values (${data.action},${data.reason},${data.messageText},${data.taskLabel},${data.executorName},${data.phone || null},${sql.json((data.metadata || {}) as any)})
  `.catch((error) => console.error("marketing alert log failed", error));
}

async function templateById(templateId: string) {
  if (!templateId) return null;
  const sql = getSql();
  const [template] = await sql<any[]>`
    select id::text,name,external_id,display_name,content,language_code,status
    from crm.message_templates
    where id=${templateId}::uuid and provider='mersal' and is_active=true
    limit 1
  `;
  if (!template || !hasExactlyThreeTemplateVariables(template.content)) return null;
  return template;
}

async function nextStage(kind: "inquiry" | "review", sourceId: string, anchorAt: string, ageMinutes: number, firstMinutes: number, secondMinutes: number) {
  const sql = getSql();
  const rows = await sql<any[]>`
    select stage from crm.marketing_execution_alerts
    where alert_kind=${kind} and source_id=${sourceId}::uuid and anchor_at=${anchorAt}::timestamptz
  `;
  const seen = new Set(rows.map((row) => Number(row.stage)));
  if (!seen.has(1) && ageMinutes >= firstMinutes) return 1 as const;
  if (seen.has(1) && !seen.has(2) && ageMinutes >= secondMinutes) return 2 as const;
  return null;
}

async function queueAlert(input: {
  kind: "inquiry" | "review"; sourceId: string; itemId: string; anchorAt: string; stage: 1 | 2;
  phone: string; templateId: string; taskLabel: string; executorName: string; params: string[];
  reason: string; metadata?: any;
}) {
  const sql = getSql();
  const phone = normalizePhone(input.phone);
  if (!phone) throw new Error("marketing_alert_phone_invalid");
  const template = await templateById(input.templateId);
  if (!template) throw new Error("marketing_alert_template_invalid_or_not_three_variables");
  const messageText = renderNumberedTemplate(template.content, input.params);
  const rows = await sql<any[]>`
    insert into crm.marketing_execution_alerts(alert_kind,source_id,item_id,anchor_at,stage,phone,task_label,executor_name,message_text,metadata)
    values(${input.kind},${input.sourceId}::uuid,${input.itemId}::uuid,${input.anchorAt}::timestamptz,${input.stage},${phone},${input.taskLabel},${input.executorName},${messageText},${sql.json((input.metadata || {}) as any)})
    on conflict(alert_kind,source_id,anchor_at,stage) do nothing
    returning id::text
  `;
  const claim = rows[0];
  if (!claim) return { queued: false, duplicate: true };
  try {
    const idempotencyKey = `marketing-execution:${input.kind}:${input.sourceId}:${input.anchorAt}:${input.stage}`;
    await deliverDirectWhatsapp({
      phone,
      text: messageText,
      template,
      idempotencyKey,
      reason: input.reason,
    });
    const [job] = await sql<any[]>`select id::text from integrations.outbound_jobs where idempotency_key=${idempotencyKey} limit 1`;
    const jobId = clean(job?.id);
    if (!jobId) throw new Error("marketing_alert_outbound_job_missing");
    await sql`update crm.marketing_execution_alerts set outbound_job_id=${jobId}::uuid,updated_at=now() where id=${claim.id}::uuid`;
    return { queued: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || "send_failed");
    await sql`update crm.marketing_execution_alerts set status='failed',error_message=${message.slice(0,700)},processed_at=now(),updated_at=now() where id=${claim.id}::uuid`;
    await addMarketingLog({ action: input.kind === "inquiry" ? "marketing_inquiry_alert_failed" : "marketing_review_alert_failed", reason: `${input.reason}:${message}`, messageText, taskLabel: input.taskLabel, executorName: input.executorName, phone, metadata: { sourceId: input.sourceId, itemId: input.itemId, stage: input.stage, anchorAt: input.anchorAt, ...(input.metadata || {}) } });
    return { queued: false, error: message };
  }
}

function rawWhatsappWamidFromWorkerResponse(response: any) {
  const raw = response?.raw;
  if (!raw || typeof raw !== "object") return "";
  const candidates = [
    raw?.message_wamid, raw?.messageWamid, raw?.wamid, raw?.fb_message_id, raw?.fbMessageId,
    raw?.message?.message_wamid, raw?.message?.messageWamid, raw?.message?.wamid, raw?.message?.fb_message_id, raw?.message?.fbMessageId,
    raw?.data?.message_wamid, raw?.data?.messageWamid, raw?.data?.wamid, raw?.data?.fb_message_id, raw?.data?.fbMessageId,
    raw?.result?.message_wamid, raw?.result?.messageWamid, raw?.result?.wamid, raw?.result?.fb_message_id, raw?.result?.fbMessageId,
    raw?.response?.message_wamid, raw?.response?.messageWamid, raw?.response?.wamid, raw?.response?.fb_message_id, raw?.response?.fbMessageId,
    raw?.messages?.[0]?.id, raw?.data?.messages?.[0]?.id,
  ];
  for (const candidate of candidates) {
    const value = clean(candidate);
    if (!value) continue;
    if (value.toLowerCase().startsWith("wamid.") || value.length >= 40) return value;
  }
  return "";
}

function mersalInternalMessageIdFromWorkerResponse(response: any) {
  return clean(
    response?.raw?.message_id || response?.raw?.messageId ||
    response?.raw?.data?.message_id || response?.raw?.data?.messageId ||
    response?.message_id || response?.messageId || response?.provider_message_id || response?.providerMessageId,
  );
}

async function reconcileQueued(counters: any) {
  const sql = getSql();
  const rows = await sql<any[]>`
    select a.*,j.status as job_status,j.response_payload,j.error_message as job_error
    from crm.marketing_execution_alerts a
    join integrations.outbound_jobs j on j.id=a.outbound_job_id
    where a.status='queued' and j.processed_at is not null
    order by a.created_at asc limit 100
  `;
  for (const row of rows) {
    const kind = row.alert_kind === "review" ? "review" : "inquiry";
    const response = row.response_payload || {};
    const wamid = rawWhatsappWamidFromWorkerResponse(response);
    const internalMessageId = mersalInternalMessageIdFromWorkerResponse(response);
    const rawProviderDetail = clean(response?.raw?.errMsg || response?.raw?.error || response?.raw?.message || response?.raw?.data?.message);
    const rawProviderStatus = clean(response?.raw?.status || response?.raw?.data?.status);
    const providerAccepted = row.job_status === "sent";
    const success = providerAccepted && Boolean(wamid);
    if (success) {
      await sql`update crm.marketing_execution_alerts set status='sent',processed_at=now(),updated_at=now(),metadata=coalesce(metadata,'{}'::jsonb)||${sql.json({ whatsappWamid: wamid })}::jsonb where id=${row.id}::uuid`;
      await addMarketingLog({ action: kind === "inquiry" ? "marketing_inquiry_alert_sent" : "marketing_review_alert_sent", reason: `${kind === "inquiry" ? `marketing_inquiry_stage${row.stage}` : `marketing_review_stage${row.stage}`}:wamid:${wamid}`, messageText: clean(row.message_text), taskLabel: clean(row.task_label), executorName: clean(row.executor_name), phone: clean(row.phone), metadata: { sourceId: row.source_id, itemId: row.item_id, stage: row.stage, anchorAt: row.anchor_at, wamid } });
      if (kind === "inquiry") counters.inquirySent++; else counters.reviewSent++;
    } else {
      const error = providerAccepted
        ? `mersal_template_missing_whatsapp_wamid${internalMessageId ? `:${internalMessageId}` : ""}${rawProviderDetail ? `:${rawProviderDetail}` : ""}`
        : (clean(row.job_error || response?.error || response?.message || rawProviderDetail) || "worker_failed");
      await sql`update crm.marketing_execution_alerts set status='failed',error_message=${error.slice(0,700)},processed_at=now(),updated_at=now(),metadata=coalesce(metadata,'{}'::jsonb)||${sql.json({ mersalInternalMessageId: internalMessageId || null, mersalRawStatus: rawProviderStatus || null, mersalRawDetail: rawProviderDetail || null })}::jsonb where id=${row.id}::uuid`;
      await addMarketingLog({ action: kind === "inquiry" ? "marketing_inquiry_alert_failed" : "marketing_review_alert_failed", reason: `${kind === "inquiry" ? `marketing_inquiry_stage${row.stage}` : `marketing_review_stage${row.stage}`}:${error}`, messageText: clean(row.message_text), taskLabel: clean(row.task_label), executorName: clean(row.executor_name), phone: clean(row.phone), metadata: { sourceId: row.source_id, itemId: row.item_id, stage: row.stage, anchorAt: row.anchor_at, mersalInternalMessageId: internalMessageId || null, mersalRawStatus: rawProviderStatus || null, mersalRawDetail: rawProviderDetail || null } });
      if (kind === "inquiry") counters.inquiryFailures++; else counters.reviewFailures++;
      counters.lastError = error;
    }
  }
}

export async function runMarketingExecutionAlertsTick() {
  await ensureMarketingExecutionAlertsSchema();
  const sql = getSql();
  const [settings] = await sql<any[]>`select * from crm.marketing_execution_alert_settings where id='default'`;
  const counters = { ok: true, inquiryScanned: 0, inquiryQueued: 0, inquirySent: 0, inquiryFailures: 0, reviewScanned: 0, reviewQueued: 0, reviewSent: 0, reviewFailures: 0, lastError: "" };
  if (!settings) return counters;
  await reconcileQueued(counters);
  const now = Date.now();

  if (settings.inquiry_enabled && settings.inquiry_started_at) {
    const firstMinutes = Math.max(1, Number(settings.inquiry_first_minutes) || 10);
    const secondMinutes = Math.max(firstMinutes + 1, Number(settings.inquiry_second_minutes) || 20);
    const candidates = await sql<any[]>`
      select q.id::text as inquiry_id,q.item_id::text,q.question,q.asked_at,t.task_no,t.name as task_name,u.full_name as executor_name
      from marketing.work_item_inquiries q
      join marketing.work_items i on i.id=q.item_id
      join marketing.work_tasks t on t.id=i.task_id and t.is_deleted=false
      left join core.users u on u.id=i.assigned_to
      where q.answered_at is null and i.status='inquiry'
        and q.asked_at>=${settings.inquiry_started_at}::timestamptz
        and q.asked_at<=now()-(${firstMinutes}||' minutes')::interval
      order by q.asked_at asc limit 100
    `;
    counters.inquiryScanned = candidates.length;
    for (const row of candidates) {
      const anchorAt = new Date(row.asked_at).toISOString();
      const ageMinutes = Math.max(0, (now - new Date(row.asked_at).getTime()) / 60_000);
      const stage = await nextStage("inquiry", row.inquiry_id, anchorAt, ageMinutes, firstMinutes, secondMinutes);
      if (!stage) continue;
      const taskLabel = compactTaskName(row.task_name);
      const executorName = clean(row.executor_name) || "غير محدد";
      const question = clean(row.question);
      try {
        const result = await queueAlert({ kind: "inquiry", sourceId: row.inquiry_id, itemId: row.item_id, anchorAt, stage, phone: stage === 1 ? settings.inquiry_first_phone : settings.inquiry_second_phone, templateId: clean(settings.inquiry_template_id), taskLabel, executorName, params: [taskLabel, executorName, question], reason: `marketing_inquiry_stage${stage}`, metadata: { taskNo: clean(row.task_no), question, waitedMinutes: Math.floor(ageMinutes) } });
        if (result.queued) counters.inquiryQueued++;
      } catch (error) {
        counters.inquiryFailures++;
        counters.lastError = error instanceof Error ? error.message : String(error);
      }
    }
  }

  if (settings.review_enabled && settings.review_started_at) {
    const firstMinutes = Math.max(1, Number(settings.review_first_minutes) || 30);
    const secondMinutes = Math.max(firstMinutes + 1, Number(settings.review_second_minutes) || 60);
    const candidates = await sql<any[]>`
      select i.id::text as item_id,t.task_no,t.name as task_name,u.full_name as executor_name,
        greatest(i.submitted_at,coalesce(fr.latest_submitted_at,i.submitted_at)) as review_started_at
      from marketing.work_items i
      join marketing.work_tasks t on t.id=i.task_id and t.is_deleted=false
      left join core.users u on u.id=i.assigned_to
      left join lateral (
        select max(r.submitted_at) as latest_submitted_at from marketing.work_format_reviews r where r.item_id=i.id and r.status='submitted'
      ) fr on true
      where i.status='submitted' and i.submitted_at is not null
        and greatest(i.submitted_at,coalesce(fr.latest_submitted_at,i.submitted_at))>=${settings.review_started_at}::timestamptz
        and greatest(i.submitted_at,coalesce(fr.latest_submitted_at,i.submitted_at))<=now()-(${firstMinutes}||' minutes')::interval
      order by review_started_at asc limit 100
    `;
    counters.reviewScanned = candidates.length;
    for (const row of candidates) {
      const anchorAt = new Date(row.review_started_at).toISOString();
      const ageMinutes = Math.max(0, (now - new Date(row.review_started_at).getTime()) / 60_000);
      const stage = await nextStage("review", row.item_id, anchorAt, ageMinutes, firstMinutes, secondMinutes);
      if (!stage) continue;
      const taskLabel = compactTaskName(row.task_name);
      const executorName = clean(row.executor_name) || "غير محدد";
      const elapsed = elapsedLabel(ageMinutes);
      try {
        const result = await queueAlert({ kind: "review", sourceId: row.item_id, itemId: row.item_id, anchorAt, stage, phone: stage === 1 ? settings.review_first_phone : settings.review_second_phone, templateId: clean(settings.review_template_id), taskLabel, executorName, params: [taskLabel, executorName, elapsed], reason: `marketing_review_stage${stage}`, metadata: { taskNo: clean(row.task_no), elapsed, waitedMinutes: Math.floor(ageMinutes) } });
        if (result.queued) counters.reviewQueued++;
      } catch (error) {
        counters.reviewFailures++;
        counters.lastError = error instanceof Error ? error.message : String(error);
      }
    }
  }

  return counters;
}
