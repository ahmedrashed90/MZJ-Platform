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

/** The existing assignment tick gives fresh Mersal no-choice conversations
 * their own bounded slice, so repeatedly blocked items in the general queue
 * cannot starve them. Actual ownership remains in the canonical CRM lifecycle. */
async function runMersalNoSelectionAutoAssign(settings: any, delayMinutes: number) {
  const sql = getSql();
  const candidates = await sql<any[]>`
    select c.id::text,c.customer_name,c.channel_code,c.branch_code,c.last_customer_message_at,
      c.metadata->>'mersalNoSelectionPendingAt' as pending_at
    from crm.conversations c
    left join crm.service_requests r on r.id=c.service_request_id
    left join crm.leads l on l.id=c.lead_id and l.is_deleted=false
    where c.channel_code in ('whatsapp','mersal')
      and c.assigned_to is null and c.contact_id is not null
      and c.metadata->>'mersalNoSelectionPendingAt' is not null
      and (c.metadata->>'mersalNoSelectionPendingAt')::timestamptz >= ${settings.auto_classify_started_at}::timestamptz
      and (c.metadata->>'mersalNoSelectionPendingAt')::timestamptz <= now()- (${delayMinutes}||' minutes')::interval
      and c.last_customer_message_at >= ${settings.auto_classify_started_at}::timestamptz
      and coalesce(c.status,'open')<>'closed'
      and (c.metadata->>'inboxDismissedAt' is null
        or c.last_customer_message_at > (c.metadata->>'inboxDismissedAt')::timestamptz)
      and not exists(select 1 from crm.service_selection_state ss where ss.conversation_id=c.id)
      and not exists(select 1 from crm.automation_sessions a where a.conversation_id=c.id and a.selected_choice_id is not null)
      and (
        (c.service_request_id is null and c.lead_id is null and c.classification_state in ('new','awaiting_service')
          and not exists(select 1 from crm.leads x where x.contact_id=c.contact_id and x.is_deleted=false)
          and not exists(select 1 from crm.service_requests x where x.contact_id=c.contact_id))
        or (c.classification_state='classified' and r.request_state='open'
          and r.contact_id=c.contact_id and r.service_key='finance' and r.assigned_to is null
          and r.lead_id=l.id and l.assigned_to is null
          and r.classification_method in ('mersal_no_selection_default','mersal_no_selection_timeout')
          and r.opened_at >= (c.metadata->>'mersalNoSelectionPendingAt')::timestamptz)
      )
    order by coalesce(c.metadata->>'mersalNoSelectionAttemptAt','') asc,
      (c.metadata->>'mersalNoSelectionPendingAt')::timestamptz asc
    limit 12
  `;
  const counts={assigned:0,skipped:0,failed:0};
  const startedAt=Date.now();
  for (const candidate of candidates) {
    if (Date.now()-startedAt>30_000) break;
    try {
      // Rotate retries rather than repeatedly serving the same failed rows.
      // Never mark a conversation after an owner has already been assigned.
      const [attempt] = await sql<any[]>`
        update crm.conversations c
        set metadata=coalesce(c.metadata,'{}'::jsonb)||jsonb_build_object('mersalNoSelectionAttemptAt',now())
        where c.id=${candidate.id}::uuid and c.assigned_to is null
          and c.metadata->>'mersalNoSelectionPendingAt'=${candidate.pending_at}
          and not exists(select 1 from crm.service_selection_state ss where ss.conversation_id=c.id)
          and not exists(select 1 from crm.automation_sessions a where a.conversation_id=c.id and a.selected_choice_id is not null)
        returning c.id::text
      `;
      if (!attempt) { counts.skipped+=1; continue; }
      const result=await classifyConversationService({
        conversationId:candidate.id,
        serviceKey:'finance',
        sourceCode:'whatsapp',
        classificationMethod:'mersal_no_selection_timeout',
        eventKey:`mersal:no-selection-timeout:${candidate.id}:${candidate.pending_at}`,
        eventOccurredAt:candidate.last_customer_message_at,
        mersalNoSelectionTimeout:true,
        requirePrimaryAssignment:true,
        assignPrimary:true,
        assignCallCenter:true,
        skipAutomaticTemplate:true,
      });
      if (result.blocked) { counts.skipped+=1; continue; }
      if (!result.request?.assigned_to || clean(result.request?.service_key)!=='finance') {
        throw new Error('Mersal timeout did not confirm a finance salesperson');
      }
      counts.assigned+=1;
      // As on the second-message fallback, stop only an unanswered CRM menu.
      // Do not send another welcome message or alter the provider's automation.
      await sql`
        update crm.automation_sessions
        set status='completed',completed_at=now(),last_activity_at=now(),
          metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object('completionReason','mersal_no_selection_finance_fallback')
        where conversation_id=${candidate.id}::uuid and status='awaiting_choice' and selected_choice_id is null
      `.catch((error: any)=>console.error('Mersal timeout session completion failed',error));
      await addLog({conversationId:candidate.id,leadId:result.leadId,customerName:candidate.customer_name,
        branchCode:result.request.branch_code,assignedName:result.request.assigned_name || result.assignment?.assignedName,
        action:'unclassified_auto_classified',reason:'mersal_no_selection_timeout',
        metadata:{channel:'whatsapp',serviceKey:'finance',assigneeId:result.request.assigned_to}});
    } catch (error) {
      counts.failed+=1;
      const reason=error instanceof Error?error.message:String(error);
      console.error('Mersal no-selection timeout assignment failed',candidate.id,reason);
      // Preserve the dedicated unassigned alert on an actual routing failure,
      // rather than reporting a transient database error as a missing rep.
      if (reason === 'تعذر توزيع عميل واتساب على مندوب تمويل نشط حسب قواعد CRM') {
        const [unassigned]=await sql<any[]>`
          select c.id::text from crm.conversations c
          where c.id=${candidate.id}::uuid and c.assigned_to is null
            and not exists(select 1 from crm.inbox_agent_logs g where g.conversation_id=c.id
              and g.action='auto_assignment_unavailable' and g.created_at>now()-interval '15 minutes')
        `.catch(()=>[]);
        if (!unassigned) continue;
        const phone=normalizePhone(settings.unassigned_alert_phone);
        let alertSent=false;
        if (phone) {
          try {
            await sendAlert({settings,row:candidate,phone,stageLabel:'غير موزع — مطلوب متابعة',
              reason:'unclassified_auto_assignment_unavailable',
              idempotencyKey:`inbox-mersal-unassigned:${candidate.id}:${Math.floor(Date.now()/900_000)}`});
            alertSent=true;
          } catch (alertError) { console.error('Mersal unassigned alert failed',candidate.id,alertError); }
        }
        await addLog({conversationId:candidate.id,customerName:candidate.customer_name,
          action:'auto_assignment_unavailable',reason:'no_eligible_active_assignment_rule',
          metadata:{channel:'whatsapp',route:'mersal_no_selection_timeout',alertSent,hasDedicatedNumber:Boolean(phone)}});
      } else {
        await addLog({conversationId:candidate.id,customerName:candidate.customer_name,
          action:'auto_assignment_unavailable',reason:reason.slice(0,300),
          metadata:{channel:'whatsapp',route:'mersal_no_selection_timeout'}});
      }
    }
  }
  return counts;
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
  const mersal = await runMersalNoSelectionAutoAssign(settings,delayMinutes).catch((error) => {
    console.error('Mersal no-selection timeout queue failed',error);
    return {assigned:0,skipped:0,failed:1};
  });
  const candidates = await sql<any[]>`
    select c.id::text,c.contact_id::text,c.lead_id::text,c.channel_code,c.service_key,
      c.department_code,c.branch_code,c.customer_name,c.last_customer_message_at,
      c.service_selection_sent_at,c.created_at,c.closed_at,c.classification_state
    from crm.conversations c
    where c.service_request_id is null
      -- Fresh Mersal no-choice intake uses finance, never the generic cash-first queue.
      and c.metadata->>'mersalNoSelectionPendingAt' is null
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

  let {assigned,skipped,failed}=mersal;
  let handled=0;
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
        if (!current || current.metadata?.mersalNoSelectionPendingAt || current.service_request_id ||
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

async function addLog(data: { conversationId: string; leadId?: string | null; action: string; reason: string; messageText?: string; customerName?: string; customerPhone?: string; branchCode?: string; assignedName?: string; managerName?: string; metadata?: any }) {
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
  if (!settings.escalation_started_at) {
    await sql`update crm.inbox_agent_settings set escalation_started_at=now() where id='default'`;
    settings.escalation_started_at = new Date().toISOString();
  }
  if (!withinBusinessHours(settings)) return { ok: true, enabled: true, skipped: "outside_business_hours" };

  const idleMinutes = Math.max(1, Number(settings.idle_minutes || 60));
  const windowMinutes = Math.max(idleMinutes + 1, Number(settings.window_hours || 23) * 60);
  // TikTok has a 48-hour messaging window; trigger the "window" cycle at 47h so the alert goes out before the window closes.
  const tiktokWindowMinutes = Math.max(idleMinutes + 1, 47 * 60);
  const stepMs = Math.max(1, Number(settings.step_minutes || 10)) * 60_000;
  const platforms: string[] = (Array.isArray(settings.social_platforms) ? settings.social_platforms : []).map(clean).filter(Boolean);
  const channels = Array.from(new Set(platforms.flatMap((p) => p === "whatsapp" ? ["whatsapp", "mersal"] : [p])));
  if (!channels.length) return { ok: true, enabled: true, skipped: "no_platforms" };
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

  return { ok: true, enabled: true, ...counters };
}
