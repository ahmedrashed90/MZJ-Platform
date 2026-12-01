import { getSql, tryWithDatabaseAdvisoryLock } from "./_db.js";
import { chooseAssignment, clean, normalizePhone, sourceLabel } from "./_crm-utils.js";
import { deliverConversationMessage, deliverDirectWhatsapp } from "./_crm-messaging.js";

// ---------------------------------------------------------------------------
// The unclassified inbox is an intake queue, not a permanent worklist.
// Only conversations received AFTER this new workflow is enabled are classified
// automatically. Historical rows remain available for manual review or dismissal.
// ---------------------------------------------------------------------------
import { randomUUID } from "node:crypto";
import { classifyConversationService, findLatestServiceRequest, canStartNewServiceRequest } from "./_crm-lifecycle.js";

type InferredService = 'cash' | 'finance' | 'service';
type SelectedRep = { assignedTo: string; assignedName?: string; branchCode?: string; ruleId?: string | null };

function serviceFromKnownCode(value: unknown): InferredService | null {
  const raw = clean(value).toLowerCase();
  if (!raw) return null;
  if (['finance','finance_sales','call_center'].includes(raw) || raw.includes('تمويل')) return 'finance';
  if (['service','customer_service','cs'].includes(raw) || raw.includes('خدمة')) return 'service';
  if (['cash','cash_sales'].includes(raw) || raw.includes('كاش')) return 'cash';
  return null; // Wholesale / unrelated departments must never be guessed as cash.
}

async function serviceFromRepDepartments(sql: ReturnType<typeof getSql>, userId: string): Promise<InferredService | null> {
  const rows = await sql<any[]>`
    select distinct d.code from core.user_system_departments usd
    join core.departments d on d.id=usd.department_id and d.is_active=true
    where usd.user_id=${userId}::uuid and usd.system_code='crm'
  `;
  // Older users may only have the legacy department mapping.
  const legacy = rows.length ? [] : await sql<any[]>`
    select distinct d.code from core.user_departments ud
    join core.departments d on d.id=ud.department_id and d.is_active=true
    where ud.user_id=${userId}::uuid and d.system_code='crm'
  `;
  const services = new Set([...rows,...legacy].map((r) => serviceFromKnownCode(r.code)).filter(Boolean));
  // The same sales rep can belong to CASH and FINANCE. In that case, use the
  // route that selected them (below); never fabricate a customer preference.
  return services.size === 1 ? [...services][0] as InferredService : null;
}

/** A database-time lease expires even if Vercel terminates a process mid-work.
 * Session advisory locks used by the previous cron could outlive timed-out
 * invocations and keep returning `previous_tick_running` indefinitely. */
export async function acquireInboxAutoAssignLease(): Promise<{ acquired: boolean; release: () => Promise<void> }> {
  await ensureInboxAgentEngineSchema();
  const sql = getSql();
  const leaseOwner = randomUUID();
  const [entry] = await sql<any[]>`
    update crm.inbox_agent_settings
       set auto_assign_lease_owner=${leaseOwner}::text,
           auto_assign_lease_expires_at=now()+interval '90 seconds'
     where id='default'
       and (auto_assign_lease_expires_at is null or auto_assign_lease_expires_at<=now())
     returning id
  `;
  return {
    acquired: Boolean(entry),
    release: async () => {
      if (!entry) return;
      await sql`
        update crm.inbox_agent_settings
           set auto_assign_lease_owner=null,auto_assign_lease_expires_at=null
         where id='default' and auto_assign_lease_owner=${leaseOwner}::text
      `;
    },
  };
}

/** Assign and CLASSIFY fresh unanswered conversations after two minutes.
 * The real CRM classification workflow creates/reuses the lead and request,
 * preserves the responsible rep chosen by CRM rules and removes the conversation
 * from the unclassified queue. Historical items are never auto-accepted. */
export async function runAutoAssign(): Promise<{ assigned: number; skipped: number; failed: number }> {
  await ensureInboxAgentEngineSchema();
  const sql = getSql();
  const [settings] = await sql<any[]>`select * from crm.inbox_agent_settings where id='default'`;
  if (!settings?.enabled || !settings.auto_classify_started_at) return { assigned: 0, skipped: 0, failed: 0 };
  const delayMinutes = Math.max(2, Number(settings.auto_assign_minutes) || 2);
  const candidates = await sql<any[]>`
    select c.id::text,c.contact_id::text,c.lead_id::text,c.channel_code,c.service_key,
      c.department_code,c.branch_code,c.customer_name,c.last_customer_message_at,
      c.service_selection_sent_at,c.created_at,c.closed_at,c.classification_state
    from crm.conversations c
    where c.service_request_id is null
      -- Historical backlog is untouched; an OLD contact who sends a NEW
      -- message after activation is a fresh inquiry and may be processed.
      and c.last_customer_message_at >= ${settings.auto_classify_started_at}::timestamptz
      and (c.metadata->>'inboxDismissedAt' is null
           or c.last_customer_message_at > (c.metadata->>'inboxDismissedAt')::timestamptz)
      and (c.classification_state in ('new','awaiting_service')
        or (c.classification_state='closed' and c.last_customer_message_at>coalesce(c.closed_at,'epoch'::timestamptz)))
      and (coalesce(c.status,'open') <> 'closed'
        or (c.classification_state='closed' and c.last_customer_message_at>coalesce(c.closed_at,'epoch'::timestamptz)))
      and c.last_customer_message_at is not null
      and (case when c.classification_state='closed' or c.created_at < ${settings.auto_classify_started_at}::timestamptz
          then c.last_customer_message_at
          else greatest(c.created_at,coalesce(c.service_selection_sent_at,c.created_at)) end)
        <= now() - (${delayMinutes}||' minutes')::interval
    order by (case when c.classification_state='closed' or c.created_at < ${settings.auto_classify_started_at}::timestamptz
      then c.last_customer_message_at
      else greatest(c.created_at,coalesce(c.service_selection_sent_at,c.created_at)) end) asc
    limit 50
  `;

  let assigned=0,skipped=0,failed=0,handled=0;
  const startedAt=Date.now();
  for (const candidate of candidates) {
    if (handled>=12 || Date.now()-startedAt>38_000) break;
    handled+=1;
    try {
      const lockKey=`mzj:crm:service-classification:${candidate.contact_id || candidate.id}`;
      // Do not hold this same contact lock while calling classifyConversationService:
      // that canonical function obtains it itself to serialize new requests.
      const selection = await tryWithDatabaseAdvisoryLock(lockKey,async () => {
        const [current] = await sql<any[]>`
          select c.id::text,c.contact_id::text,c.lead_id::text,c.service_request_id::text,
            c.assigned_to::text,c.classification_state,c.service_key,c.department_code,
            c.channel_code,c.customer_name,c.branch_code,c.status,c.closed_at,c.last_customer_message_at,c.metadata,
            l.assigned_to::text as lead_assigned_to,l.branch_code as lead_branch_code,
            l.service_key as lead_service_key,l.department_code as lead_department_code
          from crm.conversations c
          left join crm.leads l on l.id=c.lead_id and l.is_deleted=false
          where c.id=${candidate.id}::uuid limit 1
        `;
        const reopened=current?.classification_state==='closed' && current.last_customer_message_at
          && new Date(current.last_customer_message_at).getTime()>new Date(current.closed_at||0).getTime();
        if (!current || current.service_request_id ||
            (!['new','awaiting_service'].includes(clean(current.classification_state)) && !reopened) ||
            (clean(current.status)==='closed' && !reopened)) return null;

        const [openRequest] = await sql<any[]>`
          select assigned_to::text,branch_code,service_key,department_code from crm.service_requests
          where contact_id=${current.contact_id || null}::uuid and request_state='open'
          order by opened_at desc limit 1
        `;
        const previous = !openRequest && current.contact_id ? await findLatestServiceRequest(current.contact_id, sql) : null;
        const returning = Boolean(previous && canStartNewServiceRequest(previous, current.last_customer_message_at));
        if (previous && !returning) return null;
        const existingOwner=returning ? '' : clean(current.assigned_to || openRequest?.assigned_to || current.lead_assigned_to);
        let rep: SelectedRep | null=null;
        let routeSource: InferredService | null=null;
        if (existingOwner) {
          const [u] = await sql<any[]>`select id::text,full_name from core.users where id=${existingOwner}::uuid and is_active=true limit 1`;
          if (!u) return null;
          rep={assignedTo:existingOwner,assignedName:u.full_name,
            branchCode:clean(current.branch_code || openRequest?.branch_code || current.lead_branch_code)};
          routeSource=serviceFromKnownCode(current.service_key || current.department_code)
            || serviceFromKnownCode(openRequest?.service_key || openRequest?.department_code)
            || serviceFromKnownCode(current.lead_service_key || current.lead_department_code)
            || serviceFromKnownCode(current.metadata?.unclassifiedAutoAssignSource)
            || await serviceFromRepDepartments(sql,existingOwner);
        } else {
          const known=serviceFromKnownCode(current.service_key || current.department_code)
            || serviceFromKnownCode(current.lead_service_key || current.lead_department_code);
          const options: InferredService[] = known ? [known] : ['cash','finance'];
          const branch=clean(current.branch_code || current.lead_branch_code);
          const requestedBranch=returning || ['online','website'].includes(branch)?'':branch;
          for(const serviceKey of options) {
            const selected=await chooseAssignment(serviceKey,requestedBranch,clean(current.channel_code));
            if (selected.assignedTo) {
              rep={assignedTo:selected.assignedTo,assignedName:selected.assignedName,
                branchCode:selected.branchCode,ruleId:selected.ruleId};
              routeSource=serviceKey;break;
            }
          }
        }
        if (!rep || !routeSource) {
          skipped+=1;
          const reason=rep?'ambiguous_rep_department':'no_eligible_active_assignment_rule';
          const [alreadyReported] = await sql<any[]>`
            select 1 from crm.inbox_agent_logs
            where conversation_id=${current.id}::uuid and action='auto_assignment_unavailable'
              and created_at>now()-interval '15 minutes' limit 1
          `;
          if (!alreadyReported) {
            const unassignedPhone=normalizePhone(settings.unassigned_alert_phone);
            let alertSent=false;
            // Only an actually UNASSIGNED conversation may use the dedicated
            // one-number escalation. Ambiguous classification with an existing
            // rep stays under the normal four-number escalation policy.
            if (!rep && unassignedPhone) {
              try {
                await sendAlert({settings,row:current,phone:unassignedPhone,
                  stageLabel:'غير موزع — مطلوب متابعة',
                  idempotencyKey:`inbox-auto-unassigned:${current.id}:${new Date(candidate.created_at).toISOString()}`,
                  reason:'unclassified_auto_assignment_unavailable'});
                alertSent=true;
              } catch(error) {
                console.error('Unassigned inbox alert failed',current.id,error instanceof Error?error.message:error);
              }
            }
            await addLog({conversationId:current.id,leadId:current.lead_id,
              customerName:current.customer_name,branchCode:current.branch_code,
              action:'auto_assignment_unavailable',reason,
              metadata:{channel:current.channel_code,alertSent,hasDedicatedNumber:Boolean(unassignedPhone)}});
          }
          return null;
        }
        return {rep,serviceKey:routeSource,channel:clean(current.channel_code),
          ruleId:rep.ruleId||null,routeSource,customerName:current.customer_name,occurredAt:current.last_customer_message_at,
          branchCode:rep.branchCode||current.branch_code};
      });
      if(!selection.acquired){skipped+=1;continue;}
      if(!selection.result) continue;
      const chosen=selection.result;
      // Use the canonical CRM lifecycle: it keeps existing customer status,
      // reuses open requests and assigns the CHOSEN rep instead of rotating again.
      const result=await classifyConversationService({
        conversationId:candidate.id,
        serviceKey:chosen.serviceKey,
        sourceCode:chosen.channel,
        classificationMethod:'unclassified_auto_assignment',
        eventKey:`unclassified-auto:${candidate.id}:${new Date(chosen.occurredAt).toISOString()}`,
        eventOccurredAt:chosen.occurredAt,
        assignmentOverride:chosen.rep,
        requestedBranchCode:chosen.rep.branchCode,
        requirePrimaryAssignment:true,
        skipAutomaticTemplate:true,
      });
      if (result.blocked) { skipped+=1; continue; }
      assigned+=1;
      await addLog({conversationId:candidate.id,leadId:result?.leadId||candidate.lead_id,
        customerName:chosen.customerName,branchCode:chosen.branchCode,
        assignedName:chosen.rep.assignedName,action:'unclassified_auto_classified',
        reason:'unclassified_after_two_minutes',
        metadata:{assigneeId:chosen.rep.assignedTo,serviceKey:chosen.serviceKey,
          ruleId:chosen.ruleId,source:chosen.routeSource,channel:chosen.channel}});
    } catch(error) {
      failed+=1;
      console.error('Unclassified inbox auto assignment failed',candidate.id,error instanceof Error?error.message:error);
    }
  }
  return {assigned,skipped,failed};
}

/**
 * Inbox agent v2 — time based escalation.
 *
 * Condition A ("idle"):   the customer's last message is `idle_minutes` old (default 60) and no employee replied since.
 * Condition B ("window"): the customer's last message is `window_hours` old (default 23) and no employee replied since.
 * Each condition runs the same sequence, one step every `step_minutes` (default 10):
 *   step 1: notice to the customer + alert to the branch manager
 *   step 2: alert to the sales manager        (only if still no employee reply)
 *   step 3: alert to the system manager       (only if still no employee reply)
 * Alerts go out through Mersal (WhatsApp) using an approved template with variables.
 */

let schemaPromise: Promise<void> | null = null;
export async function ensureInboxAgentEngineSchema() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      const sql = getSql();

      // Fast path for normal runtime requests. The previous implementation ran
      // dozens of ALTER TABLE / CREATE INDEX statements on every cold start.
      // In serverless production, concurrent inbox-agent ticks and page loads
      // could then contend on PostgreSQL DDL locks and make /api/crm/inbox-agent
      // time out. If the complete engine schema is already present, do not touch
      // DDL at all. Fresh/older databases still fall through to the original
      // idempotent migration block below.
      const [schemaState] = await sql<any[]>`
        select
          (select count(*)::int from information_schema.columns
             where table_schema='crm' and table_name='inbox_agent_settings'
               and column_name in (
                 'idle_minutes','window_hours','step_minutes','customer_message',
                 'disable_customer_message','excluded_statuses','system_manager_name',
                 'system_manager_phone','escalation_template_id','status_escalation_template_id',
                 'marketing_inquiry_enabled','marketing_inquiry_first_delay_minutes',
                 'marketing_inquiry_first_phone','marketing_inquiry_second_delay_minutes',
                 'marketing_inquiry_second_phone','marketing_inquiry_template_id',
                 'marketing_inquiry_started_at','marketing_review_enabled',
                 'marketing_review_first_delay_minutes','marketing_review_first_phone',
                 'marketing_review_second_delay_minutes','marketing_review_second_phone',
                 'marketing_review_template_id','marketing_review_started_at','escalate_to_system_manager',
                 'escalation_started_at','auto_assign_minutes','unassigned_alert_phone',
                 'auto_classify_started_at','auto_assign_lease_owner',
                 'auto_assign_lease_expires_at','engine_v2'
               )) as settings_columns,
          (select count(*)::int from information_schema.columns
             where table_schema='crm' and table_name='conversations'
               and column_name in ('agent_muted_at','agent_muted_by','phone_requested_at','status_changed_at','status_changed_label')) as conversation_columns,
          to_regclass('crm.inbox_agent_status_rules') is not null as has_status_rules,
          to_regclass('crm.inbox_agent_status_rule_stages') is not null as has_status_rule_stages,
          to_regclass('crm.inbox_agent_escalations') is not null as has_escalations,
          to_regclass('crm.inbox_agent_marketing_inquiry_alerts') is not null as has_inquiry_alerts,
          to_regclass('crm.inbox_agent_marketing_review_alerts') is not null as has_review_alerts,
          to_regclass('crm.crm_inbox_agent_status_rules_status_label_uq') is not null as has_status_rules_index,
          to_regclass('crm.crm_inbox_agent_status_rule_stages_rule_stage_uq') is not null as has_status_stages_index,
          to_regclass('crm.crm_inbox_agent_marketing_inquiry_alerts_status_idx') is not null as has_inquiry_index,
          to_regclass('crm.crm_inbox_agent_marketing_review_alerts_status_idx') is not null as has_review_index
      `;
      const schemaReady = Number(schemaState?.settings_columns || 0) === 32
        && Number(schemaState?.conversation_columns || 0) === 5
        && schemaState?.has_status_rules === true
        && schemaState?.has_status_rule_stages === true
        && schemaState?.has_escalations === true
        && schemaState?.has_inquiry_alerts === true
        && schemaState?.has_review_alerts === true
        && schemaState?.has_status_rules_index === true
        && schemaState?.has_status_stages_index === true
        && schemaState?.has_inquiry_index === true
        && schemaState?.has_review_index === true;
      if (schemaReady) return;

      await sql`alter table crm.inbox_agent_settings add column if not exists idle_minutes integer not null default 60`;
      await sql`alter table crm.inbox_agent_settings add column if not exists window_hours integer not null default 23`;
      await sql`alter table crm.inbox_agent_settings add column if not exists step_minutes integer not null default 10`;
      await sql`alter table crm.inbox_agent_settings add column if not exists customer_message text`;
      await sql`alter table crm.inbox_agent_settings add column if not exists disable_customer_message boolean not null default false`;
      await sql`alter table crm.inbox_agent_settings add column if not exists excluded_statuses text[] not null default '{}'`;
      await sql`alter table crm.inbox_agent_settings add column if not exists system_manager_name text`;
      await sql`alter table crm.inbox_agent_settings add column if not exists system_manager_phone text`;
      await sql`alter table crm.inbox_agent_settings add column if not exists escalation_template_id uuid`;
      await sql`alter table crm.inbox_agent_settings add column if not exists status_escalation_template_id uuid`;
      await sql`alter table crm.inbox_agent_settings add column if not exists marketing_inquiry_enabled boolean not null default false`;
      await sql`alter table crm.inbox_agent_settings add column if not exists marketing_inquiry_first_delay_minutes integer not null default 10`;
      await sql`alter table crm.inbox_agent_settings add column if not exists marketing_inquiry_first_phone text`;
      await sql`alter table crm.inbox_agent_settings add column if not exists marketing_inquiry_second_delay_minutes integer not null default 20`;
      await sql`alter table crm.inbox_agent_settings add column if not exists marketing_inquiry_second_phone text`;
      await sql`alter table crm.inbox_agent_settings add column if not exists marketing_inquiry_template_id uuid`;
      await sql`alter table crm.inbox_agent_settings add column if not exists marketing_inquiry_started_at timestamptz`;
      await sql`alter table crm.inbox_agent_settings add column if not exists marketing_review_enabled boolean not null default false`;
      await sql`alter table crm.inbox_agent_settings add column if not exists marketing_review_first_delay_minutes integer not null default 30`;
      await sql`alter table crm.inbox_agent_settings add column if not exists marketing_review_first_phone text`;
      await sql`alter table crm.inbox_agent_settings add column if not exists marketing_review_second_delay_minutes integer not null default 60`;
      await sql`alter table crm.inbox_agent_settings add column if not exists marketing_review_second_phone text`;
      await sql`alter table crm.inbox_agent_settings add column if not exists marketing_review_template_id uuid`;
      await sql`alter table crm.inbox_agent_settings add column if not exists marketing_review_started_at timestamptz`;
      await sql`alter table crm.inbox_agent_settings add column if not exists escalate_to_system_manager boolean not null default true`;
      await sql`alter table crm.inbox_agent_settings add column if not exists escalation_started_at timestamptz`;
      await sql`alter table crm.inbox_agent_settings add column if not exists auto_assign_minutes integer not null default 2`;
      await sql`alter table crm.inbox_agent_settings alter column auto_assign_minutes set default 2`;
      await sql`alter table crm.inbox_agent_settings add column if not exists unassigned_alert_phone text`;
      // Timestamp gated rollout: do not auto-classify the 23 historical messages.
      await sql`alter table crm.inbox_agent_settings add column if not exists auto_classify_started_at timestamptz`;
      await sql`alter table crm.inbox_agent_settings add column if not exists auto_assign_lease_owner text`;
      await sql`alter table crm.inbox_agent_settings add column if not exists auto_assign_lease_expires_at timestamptz`;
      await sql`update crm.inbox_agent_settings set auto_classify_started_at=now()
        where id='default' and auto_classify_started_at is null`;
      await sql`alter table crm.inbox_agent_settings add column if not exists engine_v2 boolean not null default false`;
      // Per-conversation mute: an employee can stop the agent for one conversation. A newer customer message re-arms it.
      await sql`alter table crm.conversations add column if not exists agent_muted_at timestamptz`;
      await sql`alter table crm.conversations add column if not exists agent_muted_by uuid`;
      // Phone-capture flag: set by the automation when it asks the customer for their number.
      // Cleared once a valid number is saved to the lead. While set (and lead has no phone), agent skips escalation.
      await sql`alter table crm.conversations add column if not exists phone_requested_at timestamptz`;
      // Status-change escalation: track when the rep last changed the lead status on this conversation's lead.
      await sql`alter table crm.conversations add column if not exists status_changed_at timestamptz`;
      await sql`alter table crm.conversations add column if not exists status_changed_label text`;
      // Per-status escalation rules: one rule per status_label, with up to 3 stages each having its own delay + target.
      await sql`
        create table if not exists crm.inbox_agent_status_rules (
          id uuid primary key default gen_random_uuid(),
          status_label text not null unique,
          is_active boolean not null default true,
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now(),
          updated_by uuid
        )
      `;
      // Ensure the unique constraint exists even on tables created before it was added.
      await sql`create unique index if not exists crm_inbox_agent_status_rules_status_label_uq on crm.inbox_agent_status_rules(status_label)`;
      await sql`
        create table if not exists crm.inbox_agent_status_rule_stages (
          id uuid primary key default gen_random_uuid(),
          rule_id uuid not null references crm.inbox_agent_status_rules(id) on delete cascade,
          stage integer not null,
          delay_minutes integer not null default 60,
          target text not null default 'branch_manager',
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now(),
          unique (rule_id, stage)
        )
      `;
      await sql`create unique index if not exists crm_inbox_agent_status_rule_stages_rule_stage_uq on crm.inbox_agent_status_rule_stages(rule_id, stage)`;
      await sql`
        create table if not exists crm.inbox_agent_escalations (
          id uuid primary key default gen_random_uuid(),
          conversation_id uuid not null,
          cycle text not null,
          anchor_at timestamptz not null,
          stage integer not null default 0,
          stage_at timestamptz,
          status text not null default 'active',
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now(),
          unique (conversation_id, cycle, anchor_at)
        )
      `;
      // Marketing execution inquiries use the same inbox-agent tick, but keep
      // their own idempotent delivery ledger because there is no CRM conversation.
      await sql`
        create table if not exists crm.inbox_agent_marketing_inquiry_alerts (
          id uuid primary key default gen_random_uuid(),
          inquiry_id uuid not null,
          stage integer not null check(stage in (1,2)),
          status text not null default 'sending' check(status in ('sending','sent','failed','cancelled')),
          attempts integer not null default 0,
          last_attempt_at timestamptz,
          sent_at timestamptz,
          error_message text,
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now(),
          unique(inquiry_id,stage)
        )
      `;
      await sql`create index if not exists crm_inbox_agent_marketing_inquiry_alerts_status_idx
        on crm.inbox_agent_marketing_inquiry_alerts(status,last_attempt_at)`;
      // Marketing requirements waiting for review use submitted_at as the cycle anchor.
      // Re-submission updates submitted_at, creating a fresh independent cycle.
      await sql`
        create table if not exists crm.inbox_agent_marketing_review_alerts (
          id uuid primary key default gen_random_uuid(),
          item_id uuid not null,
          review_started_at timestamptz not null,
          stage integer not null check(stage in (1,2)),
          status text not null default 'sending' check(status in ('sending','sent','failed','cancelled')),
          attempts integer not null default 0,
          last_attempt_at timestamptz,
          sent_at timestamptz,
          error_message text,
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now(),
          unique(item_id,review_started_at,stage)
        )
      `;
      await sql`create index if not exists crm_inbox_agent_marketing_review_alerts_status_idx
        on crm.inbox_agent_marketing_review_alerts(status,last_attempt_at)`;
      // One-time: Mersal (WhatsApp) becomes the fourth supported platform, and the 4 steps no longer depend on the old social switch.
      const [row] = await sql<any[]>`select engine_v2 from crm.inbox_agent_settings where id='default'`;
      if (row && !row.engine_v2) {
        await sql`update crm.inbox_agent_settings set social_platforms = case when 'whatsapp'=any(social_platforms) then social_platforms else array_append(social_platforms,'whatsapp') end, engine_v2=true where id='default'`;
      }
    })().catch((error) => { schemaPromise = null; throw error; });
  }
  return schemaPromise;
}

export const DEFAULT_CUSTOMER_MESSAGE = "هلا فيك 👋 لا نزال في خدمتك. سيتم التواصل معك قريباً من أحد ممثلي المبيعات.";

function withinBusinessHours(settings: any, date = new Date()) {
  if (!settings?.business_hours_only) return true;
  const shifted = new Date(date.getTime() + 180 * 60000);
  const now = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
  const parse = (v: any) => { const [h, m] = String(v || "00:00").split(":").map(Number); return h * 60 + m; };
  const start = parse(settings.business_start), end = parse(settings.business_end);
  return start === end ? true : start < end ? (now >= start && now < end) : (now >= start || now < end);
}

function normalizedText(value: unknown) {
  return clean(value).toLowerCase().replace(/[ً-ٟ]/g, "").replace(/[أإآ]/g, "ا").replace(/\s+/g, " ");
}

async function addLog(data: { conversationId?: string | null; leadId?: string | null; action: string; reason: string; messageText?: string; customerName?: string; customerPhone?: string; branchCode?: string; assignedName?: string; managerName?: string; metadata?: any }) {
  const sql = getSql();
  await sql`
    insert into crm.inbox_agent_logs(conversation_id,lead_id,action,reason,message_text,customer_name,customer_phone,branch_code,assigned_name,manager_name,metadata)
    values (${data.conversationId}::uuid,${data.leadId || null}::uuid,${data.action},${data.reason},${data.messageText || null},${data.customerName || null},${data.customerPhone || null},${data.branchCode || null},${data.assignedName || null},${data.managerName || null},${sql.json((data.metadata || {}) as any)})
  `.catch((error) => console.error("inbox agent log failed", error));
}

async function branchManagerFor(row: any, settings: any) {
  const sql = getSql();
  const keys = [row.request_branch_code, row.branch_code, row.request_department_code, row.department_code, row.service_key, "__unassigned__", "default"].map(clean).filter(Boolean);
  for (const key of keys) {
    const [manager] = await sql<any[]>`select * from crm.inbox_agent_managers where scope_code=${key} and is_active=true limit 1`;
    if (manager) return { name: clean(manager.manager_name) || "مدير الفرع", phone: normalizePhone(manager.whatsapp_phone) };
  }
  const fallback = normalizePhone(settings.fallback_phone);
  return fallback ? { name: "مسؤول صندوق الوارد", phone: fallback } : null;
}

function renderTemplateText(content: string, values: string[]) {
  return content.replace(/{{\s*(\d+)\s*}}/g, (match, index) => values[Number(index) - 1] ?? "-");
}

async function sendAlert(input: {
  settings: any; row: any; phone: string; stageLabel: string;
  idempotencyKey: string; reason: string;
  // Optional extra params for status-change escalation template (5-variable)
  statusLabel?: string; elapsedLabel?: string;
}) {
  const sql = getSql();
  const customerName = clean(row_name(input.row));
  const platform = sourceLabel(input.row.channel_code) || clean(input.row.channel_code);
  const assigned = clean(input.row.assigned_name) || "غير موزع";
  // If statusLabel + elapsedLabel provided → 5-variable template (inbox_agent_status_escalation)
  // Otherwise → 4-variable template (inbox_agent_escalation)
  const values = input.statusLabel
    ? [customerName, platform, assigned, input.statusLabel, input.elapsedLabel || "—"]
    : [customerName, platform, assigned, input.stageLabel];
  let template: any = null;
  // Status-change escalation uses its own template; idle escalation uses the general one.
  const templateId = input.statusLabel
    ? (input.settings.status_escalation_template_id || null)
    : (input.settings.escalation_template_id || null);
  if (templateId) {
    [template] = await sql<any[]>`select *,id::text from crm.message_templates where id=${templateId}::uuid and is_active=true`;
  }
  if (template) {
    const text = renderTemplateText(clean(template.content), values);
    await deliverDirectWhatsapp({ phone: input.phone, text, template, idempotencyKey: input.idempotencyKey, reason: input.reason });
    return text;
  }
  // No template selected: plain text (only deliverable inside the manager's 24h WhatsApp window).
  const text = input.statusLabel
    ? `تنبيه من وكيل صندوق الوارد — تغيير حالة\nالعميل: ${customerName}\nالمنصة: ${platform}\nالمندوب المسؤول: ${assigned}\nالحالة المغيّرة إلى: ${input.statusLabel}\nالوقت منذ التغيير: ${input.elapsedLabel || "—"}\nلم يتم التواصل مع العميل حتى الآن.`
    : `تنبيه من وكيل صندوق الوارد (${input.stageLabel})\nالعميل: ${customerName}\nالمنصة: ${platform}\nالمندوب المسؤول: ${assigned}\nلم يتم التواصل مع العميل حتى الآن.`;
  await deliverDirectWhatsapp({ phone: input.phone, text, idempotencyKey: input.idempotencyKey, reason: input.reason });
  return text;
}


function inquiryWaitLabel(minutes: number) {
  if (minutes >= 1440 && minutes % 1440 === 0) return `${minutes / 1440} يوم`;
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60} ساعة`;
  return `${minutes} دقيقة`;
}

function compactInquiryTaskName(value: unknown) {
  const name = clean(value).replace(/\s+/g, " ");
  if (!name) return "-";
  const arabicQuestion = name.indexOf("؟");
  const latinQuestion = name.indexOf("?");
  const questionIndexes = [arabicQuestion, latinQuestion].filter((index) => index >= 0);
  let compact = questionIndexes.length ? name.slice(0, Math.min(...questionIndexes) + 1) : name.split(/\s+\+\s+/)[0];
  compact = compact.trim();
  return compact.length > 120 ? `${compact.slice(0, 117).trimEnd()}…` : compact;
}

function maxNumberedTemplateParam(content: string) {
  const matches = [...String(content || "").matchAll(/{{\s*(\d+)\s*}}/g)];
  return matches.reduce((max, match) => Math.max(max, Number(match[1]) || 0), 0);
}

function rawWhatsappMessageIdFromWorkerResponse(response: any) {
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
    const id = clean(candidate);
    if (id) return id;
  }
  return "";
}

/**
 * Marketing execution inquiry escalation.
 *
 * An executor inquiry is internal work, not a CRM conversation, so it reuses
 * the existing minute-by-minute inbox-agent engine and Mersal sender while
 * keeping an independent idempotency ledger. Stage 1 is due from asked_at
 * (default 10m) and stage 2 is also due from asked_at (default 20m). Any answer
 * before a stage is claimed cancels that pending alert.
 */
export async function runMarketingInquiryEscalations(settings: any) {
  const sql = getSql();
  const counters = { inquiryScanned: 0, inquiryEscalations: 0, inquiryFailures: 0, inquiryLastError: '' };
  if (!settings?.marketing_inquiry_enabled) return counters;

  if (!settings.marketing_inquiry_started_at) {
    await sql`update crm.inbox_agent_settings set marketing_inquiry_started_at=now(),updated_at=now()
      where id='default' and marketing_inquiry_started_at is null`;
    return counters;
  }

  const [schema] = await sql<any[]>`
    select to_regclass('marketing.work_item_inquiries') is not null as inquiries_ready,
      to_regclass('marketing.work_items') is not null as items_ready,
      to_regclass('marketing.work_tasks') is not null as tasks_ready
  `;
  if (!schema?.inquiries_ready || !schema?.items_ready || !schema?.tasks_ready) return counters;

  const templateId = clean(settings.marketing_inquiry_template_id);
  if (!templateId) return counters;
  const [template] = await sql<any[]>`select *,id::text from crm.message_templates
    where id=${templateId}::uuid and provider='mersal' and is_active=true limit 1`;
  if (!template) return counters;

  const firstDelay = Math.max(1, Number(settings.marketing_inquiry_first_delay_minutes) || 10);
  const secondDelay = Math.max(firstDelay + 1, Number(settings.marketing_inquiry_second_delay_minutes) || 20);
  const firstPhone = normalizePhone(settings.marketing_inquiry_first_phone);
  const secondPhone = normalizePhone(settings.marketing_inquiry_second_phone);
  if (!firstPhone && !secondPhone) return counters;

  // Repair false-positive 'sent' rows created by the first rollout, which queued
  // the provider request in the background and marked the inquiry sent before
  // Mersal had actually accepted it. Only rows whose old outbound job is proven
  // failed are reopened; real successful history remains untouched.
  await sql`
    update crm.inbox_agent_marketing_inquiry_alerts a
       set status='failed',
           error_message=coalesce(nullif(j.error_message,''),'legacy_background_delivery_failed'),
           updated_at=now()
      from integrations.outbound_jobs j
     where a.status='sent'
       and j.status='failed'
       and j.idempotency_key=('marketing-inquiry:'||a.inquiry_id::text||':stage:'||a.stage::text)
  `;

  // Cancel only in-flight/failed rows after a reviewer answers. Sent history is retained.
  await sql`
    update crm.inbox_agent_marketing_inquiry_alerts a
       set status='cancelled',updated_at=now()
      from marketing.work_item_inquiries q
     where q.id=a.inquiry_id and q.answered_at is not null
       and a.status in ('sending','failed')
  `;

  const inquiries = await sql<any[]>`
    select q.id::text as inquiry_id,q.item_id::text,q.question,q.asked_at,
      i.task_id::text,i.idea_name,i.media_kind,
      t.task_no,t.name as task_name,
      asker.full_name as asked_by_name,assignee.full_name as executor_name,
      d.name as department_name
    from marketing.work_item_inquiries q
    join marketing.work_items i on i.id=q.item_id
    join marketing.work_tasks t on t.id=i.task_id and t.is_deleted=false
    left join core.users asker on asker.id=q.asked_by
    left join core.users assignee on assignee.id=i.assigned_to
    left join marketing.departments d on d.id=i.department_id
    where q.answered_at is null
      and q.asked_at >= ${settings.marketing_inquiry_started_at}::timestamptz
      and q.asked_at <= now()-(${firstDelay}||' minutes')::interval
    order by q.asked_at asc
    limit 200
  `;
  counters.inquiryScanned = inquiries.length;
  const now = Date.now();

  async function claim(inquiryId: string, stage: number) {
    const [created] = await sql<any[]>`
      insert into crm.inbox_agent_marketing_inquiry_alerts(inquiry_id,stage,status,attempts,last_attempt_at)
      values(${inquiryId}::uuid,${stage},'sending',1,now())
      on conflict(inquiry_id,stage) do nothing
      returning id::text,attempts
    `;
    if (created) return created;
    const [retried] = await sql<any[]>`
      update crm.inbox_agent_marketing_inquiry_alerts
         set status='sending',attempts=attempts+1,last_attempt_at=now(),error_message=null,updated_at=now()
       where inquiry_id=${inquiryId}::uuid and stage=${stage} and status='failed'
         and attempts<3 and coalesce(last_attempt_at,'epoch'::timestamptz)<=now()-interval '2 minutes'
       returning id::text,attempts
    `;
    return retried || null;
  }

  for (const inquiry of inquiries) {
    const askedAt = new Date(inquiry.asked_at);
    const ageMinutes = (now - askedAt.getTime()) / 60_000;
    const stages = [
      { stage: 1, delay: firstDelay, phone: firstPhone, label: 'التنبيه الأول' },
      { stage: 2, delay: secondDelay, phone: secondPhone, label: 'التنبيه الثاني' },
    ];

    for (const stage of stages) {
      if (!stage.phone || ageMinutes < stage.delay) continue;
      const ledger = await claim(inquiry.inquiry_id, stage.stage);
      if (!ledger) continue;

      // Recheck after the idempotent claim so an answer racing the cron wins.
      const [open] = await sql<any[]>`select id::text from marketing.work_item_inquiries
        where id=${inquiry.inquiry_id}::uuid and answered_at is null limit 1`;
      if (!open) {
        await sql`update crm.inbox_agent_marketing_inquiry_alerts set status='cancelled',updated_at=now()
          where id=${ledger.id}::uuid and status='sending'`;
        continue;
      }

      const itemName = clean(inquiry.idea_name) || (clean(inquiry.media_kind) === 'video' ? 'فيديو' : 'صورة');
      const executorName = clean(inquiry.asked_by_name || inquiry.executor_name) || 'المنفذ';
      const question = clean(inquiry.question).slice(0, 900);
      const shortTaskName = compactInquiryTaskName(inquiry.task_name);
      const waitLabel = inquiryWaitLabel(stage.delay);
      const templateParamCount = maxNumberedTemplateParam(clean(template.content));
      // Compact inquiry template (recommended):
      // {{1}} task name, {{2}} executor, {{3}} inquiry, {{4}} wait time.
      // Keep the legacy six-variable mapping working until the Mersal template is replaced.
      const values = templateParamCount > 4
        ? [clean(inquiry.task_no) || '-', shortTaskName, itemName, executorName, question || '-', waitLabel]
        : [shortTaskName, executorName, question || '-', waitLabel];
      const alertText = renderTemplateText(clean(template.content), values);
      const reason = `marketing_inquiry_stage${stage.stage}`;
      try {
        const delivery = await deliverDirectWhatsapp({
          phone: stage.phone,
          text: alertText,
          template,
          templateParams: values,
          idempotencyKey: `marketing-inquiry:${inquiry.inquiry_id}:stage:${stage.stage}:attempt:${ledger.attempts}`,
          reason,
          waitForProvider: true,
        });
        if (!delivery?.ok || delivery.status !== 'sent') {
          const raw = (() => { try { return JSON.stringify(delivery?.response ?? {}).slice(0, 420); } catch { return ''; } })();
          throw new Error(clean(delivery?.errorMessage) || `mersal_${clean(delivery?.status) || 'send_failed'}${raw ? `:${raw}` : ''}`);
        }
        // The worker normalizes Mersal's internal message_id into provider_message_id.
        // That internal database id is NOT proof that WhatsApp accepted the template.
        // For inquiry alerts we require a real WhatsApp id from the untouched raw
        // Mersal response (message_wamid / wamid / fb_message_id / Meta messages[0].id).
        const whatsappMessageId = rawWhatsappMessageIdFromWorkerResponse(delivery?.response);
        if (!whatsappMessageId) {
          const raw = (() => { try { return JSON.stringify(delivery?.response ?? {}).slice(0, 700); } catch { return ''; } })();
          throw new Error(`mersal_template_missing_whatsapp_wamid${raw ? `:${raw}` : ''}`);
        }
        await sql`update crm.inbox_agent_marketing_inquiry_alerts
          set status='sent',sent_at=now(),error_message=null,updated_at=now()
          where id=${ledger.id}::uuid and status='sending'`;
        counters.inquiryEscalations += 1;
        await addLog({
          conversationId: null,
          action: `marketing_inquiry_alert_stage${stage.stage}`,
          reason: `${reason}_after_${stage.delay}m`,
          messageText: alertText,
          customerName: `${clean(inquiry.task_no)} — ${shortTaskName}`,
          assignedName: executorName,
          managerName: stage.label,
          metadata: {
            source: 'marketing_execution_inquiry', inquiryId: inquiry.inquiry_id, itemId: inquiry.item_id,
            taskId: inquiry.task_id, taskNo: inquiry.task_no, taskName: inquiry.task_name,
            departmentName: inquiry.department_name || '', question: inquiry.question,
            askedAt: inquiry.asked_at, waitMinutes: stage.delay, stage: stage.stage,
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message.slice(0, 500) : 'send_failed';
        await sql`update crm.inbox_agent_marketing_inquiry_alerts
          set status='failed',error_message=${message},updated_at=now()
          where id=${ledger.id}::uuid and status='sending'`;
        counters.inquiryFailures += 1;
        counters.inquiryLastError = message;
        await addLog({
          conversationId: null,
          action: 'marketing_inquiry_alert_failed',
          reason: `${reason}:${message}`,
          customerName: `${clean(inquiry.task_no)} — ${shortTaskName}`,
          assignedName: executorName,
          managerName: stage.label,
          metadata: { source: 'marketing_execution_inquiry', inquiryId: inquiry.inquiry_id, itemId: inquiry.item_id, taskId: inquiry.task_id, stage: stage.stage },
        });
      }
    }
  }

  return counters;
}

/**
 * Marketing requirements waiting for review.
 *
 * The existing work_items.submitted_at is the review-cycle anchor; no marketing
 * workflow state is changed here. A requirement is eligible only while its
 * CURRENT status is submitted. Re-submitting after a revision writes a fresh
 * submitted_at, so the unique ledger key starts a new 1/2 alert cycle.
 */
export async function runMarketingReviewEscalations(settings: any) {
  const sql = getSql();
  const counters = { reviewScanned: 0, reviewEscalations: 0, reviewFailures: 0, reviewLastError: '' };
  if (!settings?.marketing_review_enabled) return counters;

  if (!settings.marketing_review_started_at) {
    await sql`update crm.inbox_agent_settings set marketing_review_started_at=now(),updated_at=now()
      where id='default' and marketing_review_started_at is null`;
    return counters;
  }

  const [schema] = await sql<any[]>`
    select to_regclass('marketing.work_items') is not null as items_ready,
      to_regclass('marketing.work_tasks') is not null as tasks_ready
  `;
  if (!schema?.items_ready || !schema?.tasks_ready) return counters;

  const templateId = clean(settings.marketing_review_template_id);
  if (!templateId) return counters;
  const [template] = await sql<any[]>`select *,id::text from crm.message_templates
    where id=${templateId}::uuid and provider='mersal' and is_active=true limit 1`;
  if (!template) return counters;

  const firstDelay = Math.max(1, Number(settings.marketing_review_first_delay_minutes) || 30);
  const secondDelay = Math.max(firstDelay + 1, Number(settings.marketing_review_second_delay_minutes) || 60);
  const firstPhone = normalizePhone(settings.marketing_review_first_phone);
  const secondPhone = normalizePhone(settings.marketing_review_second_phone);
  if (!firstPhone && !secondPhone) return counters;

  // A requirement that left review (or started a newer review cycle) must never
  // receive another alert from the old cycle. Sent history is retained.
  await sql`
    update crm.inbox_agent_marketing_review_alerts a
       set status='cancelled',updated_at=now()
      from marketing.work_items i
     where i.id=a.item_id and a.status in ('sending','failed')
       and (i.status<>'submitted' or i.submitted_at is null or i.submitted_at<>a.review_started_at)
  `;

  const items = await sql<any[]>`
    select i.id::text as item_id,i.task_id::text,i.submitted_at,i.idea_name,i.media_kind,
      t.task_no,t.name as task_name,
      assignee.full_name as executor_name,d.name as department_name
    from marketing.work_items i
    join marketing.work_tasks t on t.id=i.task_id and t.is_deleted=false
    left join core.users assignee on assignee.id=i.assigned_to
    left join marketing.departments d on d.id=i.department_id
    where i.status='submitted' and i.submitted_at is not null
      and i.submitted_at >= ${settings.marketing_review_started_at}::timestamptz
      and i.submitted_at <= now()-(${firstDelay}||' minutes')::interval
    order by i.submitted_at asc
    limit 200
  `;
  counters.reviewScanned = items.length;
  const now = Date.now();

  async function claim(itemId: string, reviewStartedAt: any, stage: number) {
    const [created] = await sql<any[]>`
      insert into crm.inbox_agent_marketing_review_alerts(item_id,review_started_at,stage,status,attempts,last_attempt_at)
      values(${itemId}::uuid,${reviewStartedAt}::timestamptz,${stage},'sending',1,now())
      on conflict(item_id,review_started_at,stage) do nothing
      returning id::text,attempts
    `;
    if (created) return created;
    const [retried] = await sql<any[]>`
      update crm.inbox_agent_marketing_review_alerts
         set status='sending',attempts=attempts+1,last_attempt_at=now(),error_message=null,updated_at=now()
       where item_id=${itemId}::uuid and review_started_at=${reviewStartedAt}::timestamptz
         and stage=${stage} and status='failed' and attempts<3
         and coalesce(last_attempt_at,'epoch'::timestamptz)<=now()-interval '2 minutes'
       returning id::text,attempts
    `;
    return retried || null;
  }

  for (const item of items) {
    const submittedAt = new Date(item.submitted_at);
    const ageMinutes = (now - submittedAt.getTime()) / 60_000;
    const stages = [
      { stage: 1, delay: firstDelay, phone: firstPhone, label: 'التنبيه الأول' },
      { stage: 2, delay: secondDelay, phone: secondPhone, label: 'التنبيه الثاني' },
    ];

    for (const stage of stages) {
      if (!stage.phone || ageMinutes < stage.delay) continue;
      const ledger = await claim(item.item_id, item.submitted_at, stage.stage);
      if (!ledger) continue;

      // Recheck current state and exact cycle after claiming to close race windows.
      const [open] = await sql<any[]>`
        select id::text from marketing.work_items
        where id=${item.item_id}::uuid and status='submitted'
          and submitted_at=${item.submitted_at}::timestamptz limit 1
      `;
      if (!open) {
        await sql`update crm.inbox_agent_marketing_review_alerts set status='cancelled',updated_at=now()
          where id=${ledger.id}::uuid and status='sending'`;
        continue;
      }

      const shortTaskName = compactInquiryTaskName(item.task_name);
      const executorName = clean(item.executor_name) || 'المنفذ';
      const waitLabel = inquiryWaitLabel(stage.delay);
      const values = [shortTaskName, executorName, waitLabel];
      const alertText = renderTemplateText(clean(template.content), values);
      const reason = `marketing_review_stage${stage.stage}`;
      try {
        const delivery = await deliverDirectWhatsapp({
          phone: stage.phone,
          text: alertText,
          template,
          templateParams: values,
          idempotencyKey: `marketing-review:${item.item_id}:${submittedAt.toISOString()}:stage:${stage.stage}:attempt:${ledger.attempts}`,
          reason,
          waitForProvider: true,
        });
        if (!delivery?.ok || delivery.status !== 'sent') {
          const raw = (() => { try { return JSON.stringify(delivery?.response ?? {}).slice(0, 420); } catch { return ''; } })();
          throw new Error(clean(delivery?.errorMessage) || `mersal_${clean(delivery?.status) || 'send_failed'}${raw ? `:${raw}` : ''}`);
        }
        const whatsappMessageId = rawWhatsappMessageIdFromWorkerResponse(delivery?.response);
        if (!whatsappMessageId) {
          const raw = (() => { try { return JSON.stringify(delivery?.response ?? {}).slice(0, 700); } catch { return ''; } })();
          throw new Error(`mersal_template_missing_whatsapp_wamid${raw ? `:${raw}` : ''}`);
        }
        await sql`update crm.inbox_agent_marketing_review_alerts
          set status='sent',sent_at=now(),error_message=null,updated_at=now()
          where id=${ledger.id}::uuid and status='sending'`;
        counters.reviewEscalations += 1;
        await addLog({
          conversationId: null,
          action: `marketing_review_alert_stage${stage.stage}`,
          reason: `${reason}_after_${stage.delay}m`,
          messageText: alertText,
          customerName: `${clean(item.task_no)} — ${shortTaskName}`,
          assignedName: executorName,
          managerName: stage.label,
          metadata: {
            source: 'marketing_execution_review', itemId: item.item_id, taskId: item.task_id,
            taskNo: item.task_no, taskName: item.task_name, departmentName: item.department_name || '',
            submittedAt: item.submitted_at, waitMinutes: stage.delay, stage: stage.stage,
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message.slice(0, 500) : 'send_failed';
        await sql`update crm.inbox_agent_marketing_review_alerts
          set status='failed',error_message=${message},updated_at=now()
          where id=${ledger.id}::uuid and status='sending'`;
        counters.reviewFailures += 1;
        counters.reviewLastError = message;
        await addLog({
          conversationId: null,
          action: 'marketing_review_alert_failed',
          reason: `${reason}:${message}`,
          customerName: `${clean(item.task_no)} — ${shortTaskName}`,
          assignedName: executorName,
          managerName: stage.label,
          metadata: { source: 'marketing_execution_review', itemId: item.item_id, taskId: item.task_id, submittedAt: item.submitted_at, stage: stage.stage },
        });
      }
    }
  }

  return counters;
}

function row_name(row: any) {
  return row.lead_customer_name || row.customer_name || row.contact_name || "عميل";
}

const STAGES = [
  { stage: 1, key: "branch_manager", label: "مدير الفرع", action: "branch_manager_escalation" },
  { stage: 2, key: "sales_manager", label: "مدير المبيعات", action: "sales_manager_escalation" },
  { stage: 3, key: "system_manager", label: "مدير النظام", action: "system_manager_escalation" },
] as const;

export async function runInboxAgentTick() {
  await ensureInboxAgentEngineSchema();
  const sql = getSql();
  const [settings] = await sql<any[]>`select * from crm.inbox_agent_settings where id='default'`;
  if (!settings?.enabled) return { ok: true, enabled: false };
  // Marketing execution inquiries are internal SLA alerts; they keep the exact
  // 10/20-minute timing even when customer-facing escalations are limited to business hours.
  const inquiryCounters = await runMarketingInquiryEscalations(settings);
  const reviewCounters = await runMarketingReviewEscalations(settings);
  if (!settings.escalation_started_at) {
    await sql`update crm.inbox_agent_settings set escalation_started_at=now() where id='default'`;
    settings.escalation_started_at = new Date().toISOString();
  }
  if (!withinBusinessHours(settings)) return { ok: true, enabled: true, skipped: "outside_business_hours", ...inquiryCounters, ...reviewCounters };

  const idleMinutes = Math.max(1, Number(settings.idle_minutes || 60));
  const windowMinutes = Math.max(idleMinutes + 1, Number(settings.window_hours || 23) * 60);
  // TikTok has a 48-hour messaging window; trigger the "window" cycle at 47h so the alert goes out before the window closes.
  const tiktokWindowMinutes = Math.max(idleMinutes + 1, 47 * 60);
  const stepMs = Math.max(1, Number(settings.step_minutes || 10)) * 60_000;
  const platforms: string[] = (Array.isArray(settings.social_platforms) ? settings.social_platforms : []).map(clean).filter(Boolean);
  const channels = Array.from(new Set(platforms.flatMap((p) => p === "whatsapp" ? ["whatsapp", "mersal"] : [p])));
  if (!channels.length) return { ok: true, enabled: true, skipped: "no_platforms", ...inquiryCounters, ...reviewCounters };
  const excluded: string[] = (Array.isArray(settings.excluded_statuses) ? settings.excluded_statuses : []).map(clean).filter(Boolean);

  // Housekeeping: an employee replied, customer wrote again, or agent was muted => cancel open escalations.
  await sql`
    update crm.inbox_agent_escalations e set status='cancelled',updated_at=now()
    from crm.conversations c
    where e.status='active' and c.id=e.conversation_id
      and (c.last_customer_message_at>e.anchor_at
        or (c.last_human_reply_at is not null and c.last_human_reply_at>=e.anchor_at)
        or (c.agent_muted_at is not null and c.agent_muted_at>=c.last_customer_message_at))
  `;

  const candidates = await sql<any[]>`
    select c.id::text,c.lead_id::text,c.channel_code,c.customer_name,c.preview_text,c.last_customer_message_at,c.branch_code,c.department_code,c.service_key,
      c.phone_requested_at,c.assigned_to::text as assigned_to_id,
      l.customer_name as lead_customer_name,l.phone,l.phone_normalized,l.status_label,
      u.full_name as assigned_name,r.branch_code as request_branch_code,r.department_code as request_department_code
    from crm.conversations c
    left join crm.leads l on l.id=c.lead_id
    left join core.users u on u.id=c.assigned_to
    left join crm.service_requests r on r.id=c.service_request_id
    where c.last_customer_message_at is not null
      and c.last_customer_message_at >= greatest(now()-interval '50 hours', ${settings.escalation_started_at}::timestamptz)
      and c.last_customer_message_at <= now()-(${idleMinutes}||' minutes')::interval
      and c.channel_code = any(${channels}::text[])
      and coalesce(c.status,'open')<>'closed'
      and c.classification_state<>'closed'
      and (c.agent_muted_at is null or c.agent_muted_at < c.last_customer_message_at)
      and (c.last_human_reply_at is null or c.last_human_reply_at < c.last_customer_message_at)
      and (l.id is null or l.is_deleted=false)
      and (cardinality(${excluded}::text[])=0 or coalesce(l.status_label,'')<>all(${excluded}::text[]))
    order by c.last_customer_message_at asc
    limit 500
  `;

  const now = Date.now();
  const stopWords: string[] = (Array.isArray(settings.stop_keywords) ? settings.stop_keywords : []).map(normalizedText).filter(Boolean);
  const counters = { scanned: candidates.length, notices: 0, escalations: 0, failures: 0 };

  for (const row of candidates) {
    const anchor = new Date(row.last_customer_message_at);
    const ageMinutes = (now - anchor.getTime()) / 60_000;
    const lastText = normalizedText(row.preview_text);
    if (stopWords.some((word) => lastText.includes(word))) continue;

    // Skip entirely if the phone automation is waiting for the customer to provide their number.
    // Once a valid number is saved, phone_requested_at is cleared and escalation resumes normally.
    if (row.phone_requested_at && !row.phone_normalized) continue;

    // TikTok has a 48h window, so the "window" cycle starts at 47h instead of the standard window_hours.
    const effectiveWindowMinutes = clean(row.channel_code) === "tiktok" ? tiktokWindowMinutes : windowMinutes;

    const cycles: string[] = [];
    if (ageMinutes >= idleMinutes && ageMinutes < effectiveWindowMinutes) cycles.push("idle");
    if (ageMinutes >= effectiveWindowMinutes) cycles.push("window");
    // An "idle" cycle that already started keeps going even after the window mark.
    const [activeIdle] = await sql<any[]>`select id from crm.inbox_agent_escalations where conversation_id=${row.id}::uuid and cycle='idle' and anchor_at=${anchor.toISOString()}::timestamptz and status='active'`;
    if (activeIdle && !cycles.includes("idle")) cycles.push("idle");

    for (const cycle of cycles) {
      await sql`
        insert into crm.inbox_agent_escalations(conversation_id,cycle,anchor_at) values (${row.id}::uuid,${cycle},${anchor.toISOString()}::timestamptz)
        on conflict (conversation_id,cycle,anchor_at) do nothing
      `;
      const [state] = await sql<any[]>`select * from crm.inbox_agent_escalations where conversation_id=${row.id}::uuid and cycle=${cycle} and anchor_at=${anchor.toISOString()}::timestamptz`;
      if (!state || state.status !== "active" || state.stage >= 3) continue;
      if (state.stage > 0 && now - new Date(state.stage_at).getTime() < stepMs) continue;

      const nextStage = STAGES[state.stage];
      // Optimistic claim: only one worker advances a given stage.
      const [claimed] = await sql<any[]>`
        update crm.inbox_agent_escalations set stage=${nextStage.stage},stage_at=now(),updated_at=now(),status=${nextStage.stage >= 3 ? "done" : "active"}
        where id=${state.id}::uuid and stage=${state.stage} and status='active' returning id::text
      `;
      if (!claimed) continue;

      const customerName = row_name(row);
      const common = { conversationId: row.id, leadId: row.lead_id, customerName, customerPhone: row.phone || row.phone_normalized || "", branchCode: row.request_branch_code || row.branch_code || "", assignedName: row.assigned_name || "", metadata: { cycle, stage: nextStage.stage, anchor: anchor.toISOString() } };

      if (nextStage.stage === 1 && !settings.disable_customer_message) {
        const text = clean(settings.customer_message) || DEFAULT_CUSTOMER_MESSAGE;
        try {
          await deliverConversationMessage({ conversationId: row.id, text, senderType: "bot", reason: "inbox_agent_customer_notice", idempotencyKey: `inbox-agent-notice:${state.id}` });
          counters.notices += 1;
          await addLog({ ...common, action: "customer_notice", reason: cycle === "idle" ? "no_reply_after_idle_minutes" : "no_reply_near_window_end", messageText: text });
        } catch (error) {
          await addLog({ ...common, action: "customer_notice_failed", reason: error instanceof Error ? error.message.slice(0, 300) : "send_failed", messageText: text });
        }
      }

      const unassigned = !clean(row.assigned_to_id);
      const enabledFlag = nextStage.key === "branch_manager" ? settings.escalate_to_branch_manager !== false
        : nextStage.key === "sales_manager" ? settings.escalate_to_sales_manager !== false
        : settings.escalate_to_system_manager !== false;
      if (!unassigned && !enabledFlag) continue;

      let recipient: { name: string; phone: string } | null = null;
      if (unassigned) recipient = { name: "مسؤول تنبيهات غير الموزعين", phone: normalizePhone(settings.unassigned_alert_phone) };
      else if (nextStage.key === "branch_manager") recipient = await branchManagerFor(row, settings);
      else if (nextStage.key === "sales_manager") recipient = { name: clean(settings.sales_manager_name) || "مدير المبيعات", phone: normalizePhone(settings.sales_manager_phone) };
      else recipient = { name: clean(settings.system_manager_name) || "مدير النظام", phone: normalizePhone(settings.system_manager_phone) };

      if (!recipient?.phone) {
        await addLog({ ...common, action: "escalation_skipped", reason: unassigned ? "unassigned_alert_phone_missing" : `${nextStage.key}_phone_missing` });
        continue;
      }
      try {
        const text = await sendAlert({ settings, row, phone: recipient.phone, stageLabel: nextStage.label, idempotencyKey: `inbox-agent:${state.id}:${nextStage.stage}`, reason: `inbox_agent_${nextStage.key}` });
        counters.escalations += 1;
        await addLog({ ...common, action: nextStage.action, reason: cycle === "idle" ? "no_reply_after_idle_minutes" : "no_reply_near_window_end", messageText: text, managerName: recipient.name });
      } catch (error) {
        counters.failures += 1;
        await addLog({ ...common, action: "escalation_failed", reason: error instanceof Error ? error.message.slice(0, 300) : "send_failed", managerName: recipient.name });
      }
    }
  }
  // ── Status-change escalation (multi-stage) ───────────────────────────────
  // Each rule (one per status_label) can have up to 3 stages, each with its own delay_minutes + target.
  // The agent runs every minute; for each conversation whose status changed, it checks which stage is due next.
  const statusRulesWithStages = await sql<any[]>`
    select r.id::text as rule_id, r.status_label, r.is_active, r.created_at,
      json_agg(s order by s.stage) as stages
    from crm.inbox_agent_status_rules r
    left join crm.inbox_agent_status_rule_stages s on s.rule_id=r.id
    where r.is_active=true
    group by r.id, r.status_label, r.is_active, r.created_at
  `.catch(() => [] as any[]);

  if (statusRulesWithStages.length > 0) {
    const statusCounters = { scanned: 0, escalations: 0, failures: 0 };
    const cyclePfx = "status_rule";

    // Gather all status labels covered by active rules
    const activeLabels = statusRulesWithStages.map((r: any) => r.status_label);

    // Find all open conversations whose status_changed_at is set and status matches a rule
    const statusCandidates = await sql<any[]>`
      select c.id::text,c.lead_id::text,c.channel_code,c.customer_name,c.branch_code,c.department_code,c.service_key,
        c.status_changed_at,c.status_changed_label,c.assigned_to::text as assigned_to_id,
        l.customer_name as lead_customer_name,l.phone,l.phone_normalized,l.status_label,
        u.full_name as assigned_name,r2.branch_code as request_branch_code,r2.department_code as request_department_code
      from crm.conversations c
      left join crm.leads l on l.id=c.lead_id
      left join core.users u on u.id=c.assigned_to
      left join crm.service_requests r2 on r2.id=c.service_request_id
      where c.status_changed_at is not null
        and c.status_changed_label = any(${activeLabels}::text[])
        and coalesce(c.status,'open')<>'closed'
        and c.classification_state<>'closed'
        and (c.agent_muted_at is null or c.agent_muted_at < c.status_changed_at)
        and (c.last_human_reply_at is null or c.last_human_reply_at < c.status_changed_at)
        and (l.id is null or l.is_deleted=false)
        and (cardinality(${excluded}::text[])=0 or coalesce(l.status_label,'')<>all(${excluded}::text[]))
      limit 500
    `;

    statusCounters.scanned = statusCandidates.length;

    for (const conv of statusCandidates) {
      const rule = statusRulesWithStages.find((r: any) => r.status_label === conv.status_changed_label);
      if (!rule) continue;
      const stages: any[] = Array.isArray(rule.stages) ? rule.stages.filter(Boolean) : [];
      if (!stages.length) continue;

      // Only escalate status changes that happened AFTER the rule was created. This stops a
      // newly-created (or re-saved) rule from dumping a backlog of older status changes all at
      // once with huge elapsed times; every escalation then fires at its configured delay.
      if (rule.created_at && new Date(conv.status_changed_at).getTime() < new Date(rule.created_at).getTime()) continue;

      const anchor = new Date(conv.status_changed_at);
      const cycleName = `${cyclePfx}:${rule.status_label}`;

      // Upsert escalation tracker for this conversation+cycle+anchor
      await sql`
        insert into crm.inbox_agent_escalations(conversation_id,cycle,anchor_at,stage,status)
        values (${conv.id}::uuid,${cycleName},${anchor.toISOString()}::timestamptz,0,'active')
        on conflict (conversation_id,cycle,anchor_at) do nothing
      `;
      const [state] = await sql<any[]>`
        select * from crm.inbox_agent_escalations
        where conversation_id=${conv.id}::uuid and cycle=${cycleName} and anchor_at=${anchor.toISOString()}::timestamptz
      `;
      if (!state || state.status === "done") continue;

      // Find which stage is next
      const currentStage = Number(state.stage || 0);
      const nextStageData = stages.find((s: any) => Number(s.stage) > currentStage);
      if (!nextStageData) {
        // All stages done — mark done
        await sql`update crm.inbox_agent_escalations set status='done',updated_at=now() where id=${state.id}::uuid and status='active'`;
        continue;
      }

      const delayMs = Math.max(1, Number(nextStageData.delay_minutes)) * 60_000;
      if (now - anchor.getTime() < delayMs) continue; // not yet time

      // Optimistic claim
      const [claimed] = await sql<any[]>`
        update crm.inbox_agent_escalations
        set stage=${nextStageData.stage},stage_at=now(),updated_at=now(),
            status=${nextStageData.stage >= stages.length ? "done" : "active"}
        where id=${state.id}::uuid and stage=${currentStage} and status='active'
        returning id::text
      `;
      if (!claimed) continue;

      const targetKey = clean(nextStageData.target);
      const targetLabel = targetKey === "branch_manager" ? "مدير الفرع" : targetKey === "sales_manager" ? "مدير المبيعات" : "مدير النظام";

      const unassigned = !clean(conv.assigned_to_id);
      let recipient: { name: string; phone: string } | null = null;
      if (unassigned) recipient = { name: "مسؤول تنبيهات غير الموزعين", phone: normalizePhone(settings.unassigned_alert_phone) };
      else if (targetKey === "branch_manager") recipient = await branchManagerFor(conv, settings);
      else if (targetKey === "sales_manager") recipient = { name: clean(settings.sales_manager_name) || "مدير المبيعات", phone: normalizePhone(settings.sales_manager_phone) };
      else recipient = { name: clean(settings.system_manager_name) || "مدير النظام", phone: normalizePhone(settings.system_manager_phone) };

      const common = { conversationId: conv.id, leadId: conv.lead_id, customerName: row_name(conv), customerPhone: conv.phone || conv.phone_normalized || "", branchCode: conv.request_branch_code || conv.branch_code || "", assignedName: conv.assigned_name || "", metadata: { cycle: cycleName, statusLabel: rule.status_label, stage: nextStageData.stage, target: targetKey, anchor: anchor.toISOString() } };

      if (!recipient?.phone) {
        await addLog({ ...common, action: "escalation_skipped", reason: unassigned ? "unassigned_alert_phone_missing" : `status_rule_stage${nextStageData.stage}_${targetKey}_phone_missing` });
        continue;
      }
      try {
        const elapsed = Math.round((now - anchor.getTime()) / 60_000);
        const elapsedLabel = elapsed >= 1440 ? `${Math.round(elapsed / 1440)} يوم` : elapsed >= 60 ? `${Math.round(elapsed / 60)} ساعة` : `${elapsed} دقيقة`;
        const alertText = await sendAlert({
          settings,
          row: conv,
          phone: recipient.phone,
          stageLabel: targetLabel,
          statusLabel: rule.status_label,
          elapsedLabel,
          idempotencyKey: `inbox-agent-status:${state.id}:${nextStageData.stage}`,
          reason: `status_change_escalation_stage${nextStageData.stage}`,
        });
        statusCounters.escalations += 1;
        await addLog({ ...common, action: `status_stage${nextStageData.stage}_${targetKey}_escalation`, reason: `status_changed_to_${rule.status_label}_stage${nextStageData.stage}_after_${nextStageData.delay_minutes}m`, messageText: alertText, managerName: recipient.name });
      } catch (error) {
        statusCounters.failures += 1;
        await addLog({ ...common, action: "escalation_failed", reason: error instanceof Error ? error.message.slice(0, 300) : "send_failed", managerName: recipient.name });
      }
    }

    counters.scanned += statusCounters.scanned;
    counters.escalations += statusCounters.escalations;
    counters.failures += statusCounters.failures;
  }

  return { ok: true, enabled: true, ...counters, ...inquiryCounters, ...reviewCounters };
}
