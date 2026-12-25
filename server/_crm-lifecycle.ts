import crypto from "node:crypto";
import type { SessionUser } from "./_auth.js";
import {
  appendCrmSourceHistory,
  branchForDepartment,
  chooseAssignment,
  chooseSheetImportAssignment,
  chooseFinanceImportAssignment,
  chooseCallCenterAssignment,
  clean,
  departmentCodeFromKey,
  departmentKey,
  normalizePhone,
  resolveSourceName,
} from "./_crm-utils.js";
import { getSql, withDatabaseAdvisoryLock } from "./_db.js";
import { ensureCrmContactMergeSchema } from "./_crm-contact-merges.js";
import { dispatchAutomaticEntryTemplate } from "./_crm-auto-template.js";

export type ContactIdentityInput = {
  channelCode: string;
  externalId: string;
  participantId?: string;
  participantIdMode?: "default" | "explicit" | "none";
  pageId?: string;
  phone?: string;
  displayName?: string;
  aliases?: string[];
  metadata?: Record<string, unknown>;
};

function contactKey(phoneNormalized: string, channelCode: string, externalId: string) {
  if (phoneNormalized) return `phone:${phoneNormalized}`;
  return `identity:${channelCode}:${externalId || crypto.randomUUID()}`;
}

function uniqueIdentityValues(input: ContactIdentityInput) {
  return [...new Set([
    input.externalId,
    input.participantId,
    ...(Array.isArray(input.aliases) ? input.aliases : []),
  ].map(clean).filter(Boolean))];
}

export async function mergeDuplicateContacts(tx: any, targetId: string, duplicateIds: string[]) {
  const sources = [...new Set(duplicateIds.map(clean).filter((id) => id && id !== targetId))];
  if (!sources.length) return;
  const allIds = [targetId, ...sources];

  const openRequests = await tx<any[]>`
    select id::text,contact_id::text,lead_id::text,conversation_id::text,service_key,department_code,opened_at,updated_at
    from crm.service_requests
    where contact_id=any(${allIds}::uuid[]) and request_state='open'
    order by (contact_id=${targetId}::uuid) desc,opened_at asc,updated_at desc
  `;
  const keepOpen = openRequests[0] || null;
  const closeIds = openRequests.slice(1).map((row: any) => row.id);
  if (closeIds.length) {
    await tx`
      update crm.service_requests set request_state='closed',closed_at=coalesce(closed_at,now()),
        closure_reason=coalesce(nullif(closure_reason,''),'دمج جهة اتصال مكررة'),
        metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object('mergedIntoContactId',${targetId},'mergedAt',now()),updated_at=now()
      where id=any(${closeIds}::uuid[])
    `;
    await tx`update crm.leads set current_request_id=null,updated_at=now() where current_request_id=any(${closeIds}::uuid[])`;
  }

  for (const sourceId of sources) {
    await tx`update crm.contact_identities set contact_id=${targetId}::uuid,updated_at=now() where contact_id=${sourceId}::uuid`;
    await tx`update crm.leads set contact_id=${targetId}::uuid,updated_at=now() where contact_id=${sourceId}::uuid`;
    await tx`update crm.service_requests set contact_id=${targetId}::uuid,updated_at=now() where contact_id=${sourceId}::uuid`;
    await tx`update crm.conversations set contact_id=${targetId}::uuid,updated_at=now() where contact_id=${sourceId}::uuid`;
    await tx`update crm.ownership_events set contact_id=${targetId}::uuid where contact_id=${sourceId}::uuid`;
    await tx`update crm.background_events set contact_id=${targetId}::uuid where contact_id=${sourceId}::uuid`;
    await tx`update crm.background_jobs set contact_id=${targetId}::uuid,updated_at=now() where contact_id=${sourceId}::uuid`;
    await tx`update crm.automation_sessions set contact_id=${targetId}::uuid,last_activity_at=now() where contact_id=${sourceId}::uuid`;
    await tx`update crm.automation_inbound_events set contact_id=${targetId}::uuid where contact_id=${sourceId}::uuid`;
    await tx`update crm.automation_final_actions set contact_id=${targetId}::uuid where contact_id=${sourceId}::uuid`;
    await tx`delete from crm.contacts where id=${sourceId}::uuid`;
  }

  if (keepOpen) {
    await tx`update crm.service_requests set contact_id=${targetId}::uuid,updated_at=now() where id=${keepOpen.id}::uuid`;
    if (keepOpen.lead_id) await tx`update crm.leads set current_request_id=${keepOpen.id}::uuid,updated_at=now() where id=${keepOpen.lead_id}::uuid`;
  }
}

export async function ensureContactIdentity(input: ContactIdentityInput) {
  await ensureCrmContactMergeSchema();
  const sql = getSql();
  const channelCode = clean(input.channelCode).toLowerCase() || "unknown";
  const externalId = clean(input.externalId);
  if (!externalId) throw new Error("معرف العميل الخارجي مطلوب");
  const phoneNormalized = normalizePhone(input.phone);
  const aliases = uniqueIdentityValues(input);
  const pageId = clean(input.pageId);
  const participantIdMode = input.participantIdMode || "default";
  const explicitParticipantId = clean(input.participantId);

  return sql.begin(async (tx) => {
    const identityContacts = aliases.length ? await tx<any[]>`
      select distinct c.*,c.id::text,
        exists(select 1 from crm.service_requests r where r.contact_id=c.id and r.request_state='open') as has_open_request,
        exists(select 1 from crm.leads l where l.contact_id=c.id and l.is_deleted=false) as has_active_lead,
        exists(select 1 from crm.conversations cv where cv.contact_id=c.id) as has_conversation
      from crm.contact_identities i
      join crm.contacts c on c.id=i.contact_id
      where i.channel_code=${channelCode}
        and (i.external_id=any(${aliases}::text[]) or coalesce(i.participant_id,'')=any(${aliases}::text[]))
        and (${pageId || null}::text is null or i.page_id is null or i.page_id=${pageId || null})
      order by has_open_request desc,has_active_lead desc,has_conversation desc,c.updated_at desc
    ` : [];

    let phoneContact: any = null;
    if (phoneNormalized) {
      [phoneContact] = await tx<any[]>`select c.*,c.id::text from crm.contacts c
        where c.id=coalesce((select a.contact_id from crm.contact_phone_aliases a where a.phone_normalized=${phoneNormalized}),
          (select cc.id from crm.contacts cc where cc.primary_phone_normalized=${phoneNormalized}))
        limit 1 for update`;
    }

    const candidateMap = new Map<string, any>();
    for (const row of identityContacts) candidateMap.set(String(row.id), row);
    if (phoneContact) candidateMap.set(String(phoneContact.id), phoneContact);
    const candidates = [...candidateMap.values()];
    let contact: any = phoneContact || candidates[0] || null;

    if (!contact) {
      [contact] = await tx<any[]>`
        insert into crm.contacts(contact_key,display_name,primary_phone,primary_phone_normalized,metadata)
        values (${contactKey(phoneNormalized,channelCode,externalId)},${clean(input.displayName)||"عميل"},${clean(input.phone)||null},${phoneNormalized||null},${tx.json((input.metadata || {}) as any)})
        returning *,id::text
      `;
    } else {
      const duplicateIds = candidates.map((row: any) => String(row.id)).filter((id: string) => id !== String(contact.id));
      const manuallyLinked = duplicateIds.length ? await tx<any[]>`select 1 from crm.contact_merge_links where merged_contact_id=any(${duplicateIds}::uuid[]) and canonical_contact_id=${contact.id}::uuid limit 1` : [];
      if (!manuallyLinked.length) await mergeDuplicateContacts(tx, String(contact.id), duplicateIds);
      [contact] = await tx<any[]>`
        update crm.contacts set display_name=coalesce(nullif(${clean(input.displayName)},''),display_name),
          primary_phone=case when exists(select 1 from crm.contact_phone_aliases a where a.contact_id=crm.contacts.id and a.phone_normalized=${phoneNormalized})
            then primary_phone else coalesce(nullif(${clean(input.phone)},''),primary_phone) end,
          primary_phone_normalized=case when exists(select 1 from crm.contact_phone_aliases a where a.contact_id=crm.contacts.id and a.phone_normalized=${phoneNormalized})
            then primary_phone_normalized else coalesce(nullif(${phoneNormalized},''),primary_phone_normalized) end,
          metadata=coalesce(metadata,'{}'::jsonb)||${tx.json((input.metadata || {}) as any)}::jsonb,updated_at=now()
        where id=${contact.id}::uuid returning *,id::text
      `;
    }

    let savedIdentity: any = null;
    for (const alias of aliases) {
      const participantId = participantIdMode === "none"
        ? null
        : participantIdMode === "explicit"
          ? (explicitParticipantId || null)
          : (explicitParticipantId || alias);
      const [row] = await tx<any[]>`
        insert into crm.contact_identities(contact_id,channel_code,external_id,participant_id,page_id,display_name,metadata)
        values (${contact.id}::uuid,${channelCode},${alias},${participantId},${pageId||null},${clean(input.displayName)||null},${tx.json((input.metadata || {}) as any)})
        on conflict(channel_code,external_id) do update set
          contact_id=excluded.contact_id,
          participant_id=case when ${participantIdMode === "none"}::boolean then null else coalesce(nullif(excluded.participant_id,''),crm.contact_identities.participant_id) end,
          page_id=coalesce(nullif(excluded.page_id,''),crm.contact_identities.page_id),display_name=coalesce(nullif(excluded.display_name,''),crm.contact_identities.display_name),
          metadata=coalesce(crm.contact_identities.metadata,'{}'::jsonb)||excluded.metadata,updated_at=now()
        returning *,id::text,contact_id::text
      `;
      if (alias === externalId || !savedIdentity) savedIdentity = row;
    }

    return { contact, identity: savedIdentity };
  });
}

export async function findOpenServiceRequest(contactId: string) {
  const sql = getSql();
  const [row] = await sql<any[]>`
    select r.*,r.id::text,r.contact_id::text,r.lead_id::text,r.conversation_id::text,r.assigned_to::text,r.call_center_assigned_to::text,
      sales.full_name as assigned_name,cc.full_name as call_center_name
    from crm.service_requests r
    join crm.leads l on l.id=r.lead_id and l.is_deleted=false
    left join core.users sales on sales.id=r.assigned_to
    left join core.users cc on cc.id=r.call_center_assigned_to
    where r.contact_id=${contactId}::uuid and r.request_state='open'
    order by r.opened_at desc limit 1
  `;
  return row || null;
}

/** Request state, not the customer's historical/display status, is the authority.
 * Never let an incoming choice close a request or make an old event a new inquiry. */
export function canStartNewServiceRequest(previous: any, eventOccurredAt?: string | Date) {
  if (!previous || previous.request_state !== "closed" || !previous.closed_at) return false;
  if (!["تم البيع", "غير مؤهل"].includes(clean(previous.status_label))) return false;
  const closedAt = new Date(previous.closed_at).getTime();
  if (!Number.isFinite(closedAt)) return false;
  if (eventOccurredAt == null) return true;
  const eventAt = eventOccurredAt instanceof Date ? eventOccurredAt.getTime() : new Date(eventOccurredAt).getTime();
  return Number.isFinite(eventAt) && eventAt > closedAt;
}

export async function findLatestServiceRequest(contactId: string, sql: any = getSql()) {
  const [row] = await sql`
    select r.*,r.id::text,r.contact_id::text,r.lead_id::text,r.conversation_id::text,
      r.assigned_to::text,r.call_center_assigned_to::text,
      sales.full_name as assigned_name,cc.full_name as call_center_name
    from crm.service_requests r
    join crm.leads l on l.id=r.lead_id and l.is_deleted=false
    left join core.users sales on sales.id=r.assigned_to
    left join core.users cc on cc.id=r.call_center_assigned_to
    where r.contact_id=${contactId}::uuid
    order by (r.request_state='open') desc,r.opened_at desc,r.created_at desc,r.id desc limit 1
  `;
  return row || null;
}

/** A legacy partial form import is not a returning customer. Require durable
 * evidence of the exact submission and no service, ownership, sales or manual
 * history. Never repair a genuine pre-existing customer's operational fields. */
export async function isRecoverableMarketingFormLead(sql: any, leadId: string, eventId: string, sourceCode: string, lock = false) {
  const [row] = await sql`
    select l.id::text from crm.leads l
    join integrations.inbound_events e on e.source='marketing-form' and e.event_key=${eventId}
    where l.id=${leadId}::uuid and l.is_deleted=false
      and e.event_type='lead_import' and e.payload->>'provider'='marketing_lead_form'
      and e.event_key='marketing-form:'||(e.payload->'raw'->>'formLeadId')
      and l.created_at>=e.received_at
      and right(regexp_replace(coalesce(l.phone_normalized,l.phone,''),'\\D','','g'),9)
        =right(regexp_replace(coalesce(e.payload->>'phone',''),'\\D','','g'),9)
      and l.extra_data->>'contactModel'='true'
      and coalesce(l.extra_data->>'lastImportEventId',${eventId})=${eventId}
      and coalesce(l.extra_data->>'lastImportRouteSource','marketing-form')='marketing-form'
      and l.source_code=${sourceCode} and l.service_key='cash' and l.department_code='cash_sales'
      and l.payment_type='كاش' and l.status_label='عميل جديد'
      and coalesce(l.status_code,'')='' and l.current_request_id is null
      and l.assigned_to is null and l.call_center_assigned_to is null
      and coalesce(l.branch_code,'')='' and l.sold_at is null
      and not exists(select 1 from crm.service_requests r where r.lead_id=l.id)
      and not exists(select 1 from crm.ownership_events o where o.lead_id=l.id)
      and not exists(select 1 from crm.sales_transactions st where st.lead_id=l.id)
      and not exists(select 1 from crm.status_history sh where sh.lead_id=l.id)
      and not exists(select 1 from crm.lead_events ev where ev.lead_id=l.id and not (
        ev.event_type='lead_import_received' and coalesce(ev.details->>'eventId','')=${eventId}
        and coalesce(ev.details->>'routeSource','')='marketing-form' and coalesce(ev.details->>'existedBefore','')='true'))
      and exists(select 1 from crm.conversations c where c.contact_id=l.contact_id
        and c.provider='marketing-form' and c.metadata->>'lastEventId'=${eventId}
        and c.metadata->>'importOnly'='true' and c.last_message_at is null
        and not exists(select 1 from crm.messages m where m.conversation_id=c.id))
      and not exists(select 1 from crm.conversations c join crm.messages m on m.conversation_id=c.id where c.lead_id=l.id)
    ${lock ? sql`for update of l` : sql``}
  `;
  return Boolean(row);
}

/** Old soft-deletes could leave an open request behind. Only requests whose
 * linked lead is actually deleted may be closed. Keep all history and indexes. */
export async function closeDeletedLeadRequests(tx: any, contactId: string) {
  await tx`
    update crm.service_requests r set request_state='closed',closed_at=coalesce(r.closed_at,now()),
      closure_reason='إغلاق طلب عميل محذوف',updated_at=now()
    where r.contact_id=${contactId}::uuid and r.request_state='open'
      and exists(select 1 from crm.leads l where l.id=r.lead_id and l.is_deleted=true)
  `;
}

async function ensureLeadForContact(sql: any, input: {
  contactId: string; displayName: string; phone: string; phoneNormalized: string;
  sourceCode: string; sourceName: string; platformCode: string; serviceKey: string; departmentCode: string;
  newMarketingForm?: boolean; recoverLeadId?: string; returningLeadId?: string;
}) {
  const [existing] = await sql`
    select *,id::text,assigned_to::text,call_center_assigned_to::text from crm.leads
    where contact_id=${input.contactId}::uuid and is_deleted=false
    order by (id=${input.returningLeadId || null}::uuid) desc,created_at limit 1 for update
  `;
  if (existing) {
    if (input.newMarketingForm && String(existing.id) !== input.recoverLeadId && String(existing.id) !== input.returningLeadId) {
      throw new Error("ظهر عميل آخر أثناء استيراد الفورم؛ يرجى إعادة المحاولة دون تغيير العميل الموجود");
    }
    return existing;
  }
  if (input.recoverLeadId || input.returningLeadId) throw new Error("لم يعد سجل العميل السابق متاحًا للمراجعة");
  const [lead] = await sql`
    insert into crm.leads(
      contact_id,customer_name,phone,phone_normalized,source_code,source_name,platform_code,source_history,service_key,department_code,
      status_label,payment_type,registered_at,extra_data,completion_percent
    ) values (
      ${input.contactId}::uuid,${input.displayName||"عميل"},${input.phone||input.phoneNormalized},${input.phoneNormalized||null},
      ${input.sourceCode},${input.sourceName},${input.platformCode},${sql.json([{ source: input.sourceCode, at: new Date().toISOString() }])},
      ${input.serviceKey},${input.departmentCode},'عميل جديد',
      ${input.serviceKey === "finance" ? "تمويل" : input.serviceKey === "service" ? "خدمة عملاء" : "كاش"},now(),jsonb_build_object('contactModel',true),0
    ) returning *,id::text
  `;
  return lead;
}

export async function recordOwnershipEvent(input: {
  contactId?: string | null; requestId?: string | null; leadId?: string | null;
  previousAssignedTo?: string | null; previousAssignedName?: string | null;
  newAssignedTo?: string | null; newAssignedName?: string | null;
  previousDepartmentCode?: string | null; newDepartmentCode?: string | null;
  previousBranchCode?: string | null; newBranchCode?: string | null;
  actor?: SessionUser | null; actorType?: string; reason?: string; metadata?: Record<string,unknown>;
}, sql: any = getSql()) {
  await sql`
    insert into crm.ownership_events(
      contact_id,service_request_id,lead_id,previous_assigned_to,previous_assigned_name,new_assigned_to,new_assigned_name,
      previous_department_code,new_department_code,previous_branch_code,new_branch_code,actor_id,actor_name,actor_type,reason,metadata
    ) values (
      ${input.contactId||null}::uuid,${input.requestId||null}::uuid,${input.leadId||null}::uuid,
      ${input.previousAssignedTo||null}::uuid,${input.previousAssignedName||null},${input.newAssignedTo||null}::uuid,${input.newAssignedName||null},
      ${input.previousDepartmentCode||null},${input.newDepartmentCode||null},${input.previousBranchCode||null},${input.newBranchCode||null},
      ${input.actor?.id||null}::uuid,${input.actor?.fullName||"Automation Engine"},${input.actorType||"automation"},${input.reason||null},${sql.json((input.metadata || {}) as any)}
    )
  `;
}

export async function classifyConversationService(input: {
  conversationId: string; serviceKey: string; sourceCode?: string; classificationMethod: string;
  actor?: SessionUser | null; eventKey?: string; eventOccurredAt?: string | Date; skipAutomaticTemplate?: boolean;
  assignPrimary?: boolean; assignCallCenter?: boolean; requestedBranchCode?: string;
  financeImportRouting?: boolean;
  marketingFormImportRouting?: boolean;
  recoverMarketingFormLeadId?: string;
  requirePrimaryAssignment?: boolean;
  // Only the dedicated, fresh Mersal no-choice timeout may use this gate.
  mersalNoSelectionTimeout?: boolean;
  // Internal automation only: the rep was already chosen using CRM rules.
  // Never rotate the assignment again when creating the matching request.
  assignmentOverride?: { assignedTo: string; assignedName?: string; branchCode?: string };
}) {
  const sql = getSql();
  const serviceKey = departmentKey(input.serviceKey);
  const [conversation] = await sql<any[]>`
    select c.*,c.id::text,c.contact_id::text,c.lead_id::text,c.service_request_id::text,
      ct.display_name,ct.primary_phone,ct.primary_phone_normalized
    from crm.conversations c join crm.contacts ct on ct.id=c.contact_id
    where c.id=${input.conversationId}::uuid limit 1
  `;
  if (!conversation) throw new Error("المحادثة غير موجودة");

  // Service selections for the same contact must not race to close/create
  // requests, or overwrite each other's customer/request links.
  return withDatabaseAdvisoryLock(`mzj:crm:service-classification:${conversation.contact_id}`, async () => {
    const existing = await findOpenServiceRequest(conversation.contact_id);
    const existingServiceKey = existing ? departmentKey(existing.service_key || existing.department_code) : "";

    if (input.mersalNoSelectionTimeout) {
      // Recheck under the same contact lock used by explicit selections. A late
      // choice, existing owner, historical lead/request, or different service
      // must never be replaced by the timeout. A fresh, unowned finance request
      // made by this fallback may be completed in place, not duplicated.
      const [pending] = await sql<any[]>`
        select c.id::text,c.lead_id::text,c.service_request_id::text,c.classification_state,
          c.assigned_to::text,c.metadata->>'mersalNoSelectionPendingAt' as pending_at,
          l.assigned_to::text as lead_assigned_to,
          exists(select 1 from crm.service_selection_state ss where ss.conversation_id=c.id) as explicit_choice,
          exists(select 1 from crm.automation_sessions s where s.conversation_id=c.id and s.selected_choice_id is not null) as automation_choice,
          exists(select 1 from crm.leads x where x.contact_id=c.contact_id and x.is_deleted=false) as has_lead,
          exists(select 1 from crm.service_requests r where r.contact_id=c.contact_id) as has_request
        from crm.conversations c
        left join crm.leads l on l.id=c.lead_id and l.is_deleted=false
        where c.id=${input.conversationId}::uuid and c.contact_id=${conversation.contact_id}::uuid
          and c.channel_code in ('whatsapp','mersal')
          and coalesce(c.status,'open')<>'closed'
          and (c.metadata->>'inboxDismissedAt' is null
            or c.last_customer_message_at > (c.metadata->>'inboxDismissedAt')::timestamptz)
        limit 1
      `;
      const safeFreshIntake = pending && !existing && !pending.lead_id && !pending.service_request_id
        && !pending.has_lead && !pending.has_request && ['new','awaiting_service'].includes(clean(pending.classification_state));
      const safeFinanceCompletion = pending && existing && existingServiceKey === 'finance'
        && !existing.assigned_to && !pending.lead_assigned_to
        && Boolean(existing.lead_id) && pending.lead_id === existing.lead_id
        && pending.service_request_id === existing.id
        && ['mersal_no_selection_default','mersal_no_selection_timeout'].includes(clean(existing.classification_method))
        && new Date(existing.opened_at).getTime() >= new Date(pending.pending_at).getTime()
        && pending.classification_state === 'classified';
      if (serviceKey !== 'finance' || !pending?.pending_at || pending.assigned_to ||
          pending.explicit_choice || pending.automation_choice || (!safeFreshIntake && !safeFinanceCompletion)) {
        return { request: null, leadId: pending?.lead_id || null, reused: true, reclassified: false,
          blocked: true, reason: "mersal_no_selection_no_longer_eligible" };
      }
    }

    // All intake paths, including trusted/forced selections, retain an open request.
    // A customer cannot close their own sales request by selecting another department.
    if (existing && (input.marketingFormImportRouting || existingServiceKey !== serviceKey)) {
      await sql`
        update crm.conversations set service_request_id=${existing.id}::uuid,lead_id=${existing.lead_id||null}::uuid,
          service_key=${existing.service_key},department_code=${existing.department_code},branch_code=${existing.branch_code},
          assigned_to=${existing.assigned_to||null}::uuid,call_center_assigned_to=${existing.call_center_assigned_to||null}::uuid,
          classification_state='classified',closed_at=null,updated_at=now()
        where id=${conversation.id}::uuid
      `;
      return { request: existing, leadId: existing.lead_id, reused: true, reclassified: false };
    }

    // Selecting the same service must not create another request. It only completes a
    // missing assignment, then keeps the current request, lead and conversation linked.
    if (existing && existingServiceKey === serviceKey) {
      let activeRequest = existing;
      const needsPrimaryAssignment = input.assignPrimary !== false && !existing.assigned_to;
      const needsCallCenterAssignment = existingServiceKey === "finance" && input.assignCallCenter !== false && !existing.call_center_assigned_to;
      if (needsPrimaryAssignment || needsCallCenterAssignment) {
        const requestedBranchCode = clean(input.requestedBranchCode) || existing.branch_code || branchForDepartment(existingServiceKey);
        const assignment = needsPrimaryAssignment
          ? (input.assignmentOverride || (input.marketingFormImportRouting && (existingServiceKey === 'cash' || existingServiceKey === 'finance')
            ? await chooseSheetImportAssignment(existingServiceKey, input.sourceCode || existing.source_code || conversation.channel_code || 'website')
            : input.financeImportRouting && existingServiceKey === "finance"
              ? await chooseFinanceImportAssignment(input.sourceCode || existing.source_code || conversation.channel_code || "whatsapp")
              : await chooseAssignment(existingServiceKey, requestedBranchCode, existing.source_code || conversation.channel_code || "whatsapp")))
          : { assignedTo: existing.assigned_to || null, assignedName: existing.assigned_name || "", branchCode: existing.branch_code || branchForDepartment(existingServiceKey) || "" };
        if (input.marketingFormImportRouting && needsPrimaryAssignment && !assignment.assignedTo) {
          throw new Error('تعذر توزيع ليد الفورم على مندوب نشط حسب قواعد CRM');
        }
        if (input.requirePrimaryAssignment && needsPrimaryAssignment && !assignment.assignedTo) {
          throw new Error('تعذر توزيع عميل واتساب على مندوب تمويل نشط حسب قواعد CRM');
        }
        const callCenter = needsCallCenterAssignment
          ? await chooseCallCenterAssignment(existing.source_code || conversation.channel_code || "whatsapp", existing.branch_code || "online")
          : { assignedTo: existing.call_center_assigned_to || null, assignedName: existing.call_center_name || "" };
        const branchCode = assignment.branchCode || existing.branch_code || branchForDepartment(existingServiceKey) || null;
        const [updatedRequest] = await sql<any[]>`
          update crm.service_requests set assigned_to=${assignment.assignedTo}::uuid,call_center_assigned_to=${callCenter.assignedTo}::uuid,
            branch_code=${branchCode},updated_at=now()
          where id=${existing.id}::uuid and request_state='open'
          returning *,id::text,contact_id::text,lead_id::text,conversation_id::text,assigned_to::text,call_center_assigned_to::text
        `;
        activeRequest = { ...existing, ...updatedRequest, assigned_name: assignment.assignedName, call_center_name: callCenter.assignedName };
        if (existing.lead_id) {
          await sql`
            update crm.leads set assigned_to=${assignment.assignedTo}::uuid,call_center_assigned_to=${callCenter.assignedTo}::uuid,
              branch_code=${branchCode},responsible_name_snapshot=${assignment.assignedName||null},call_center_name_snapshot=${callCenter.assignedName||null},updated_at=now()
            where id=${existing.lead_id}::uuid and is_deleted=false
          `;
        }
        await recordOwnershipEvent({
          contactId: conversation.contact_id, requestId: existing.id, leadId: existing.lead_id,
          previousAssignedTo: null, previousAssignedName: "غير موزع",
          newAssignedTo: assignment.assignedTo, newAssignedName: assignment.assignedName,
          previousDepartmentCode: existing.department_code, newDepartmentCode: existing.department_code,
          previousBranchCode: existing.branch_code, newBranchCode: branchCode,
          actor: input.actor, actorType: input.actor ? "user" : "automation", reason: "استكمال توزيع طلب خدمة مفتوح غير موزع",
          metadata: { reusedRequest: true, callCenterAssignedTo: callCenter.assignedTo, callCenterName: callCenter.assignedName },
        });
      }
      await sql`
        update crm.conversations set service_request_id=${activeRequest.id}::uuid,lead_id=${activeRequest.lead_id||null}::uuid,
          service_key=${activeRequest.service_key},department_code=${activeRequest.department_code},branch_code=${activeRequest.branch_code},
          assigned_to=${activeRequest.assigned_to||null}::uuid,call_center_assigned_to=${activeRequest.call_center_assigned_to||null}::uuid,
          classification_state='classified',closed_at=null,updated_at=now() where id=${conversation.id}::uuid
      `;
      return { request: activeRequest, leadId: activeRequest.lead_id, reused: true, reclassified: false };
    }

    const previous = await findLatestServiceRequest(conversation.contact_id, sql);
    // A delayed/replayed intake must never start another request after closure.
    const replayed = Boolean(previous && input.eventKey && previous.metadata?.eventKey === input.eventKey);
    const returning = Boolean(previous && !replayed && canStartNewServiceRequest(previous, input.eventOccurredAt));
    if (previous && !returning) {
      // Historical non-final closure is not permission to redistribute. Keep the
      // current customer routing and the historical request closed/unchanged.
      await sql`
        update crm.conversations c set lead_id=l.id,service_request_id=null,
          service_key=l.service_key,department_code=l.department_code,branch_code=l.branch_code,
          assigned_to=l.assigned_to,call_center_assigned_to=l.call_center_assigned_to,
          classification_state='classified',updated_at=now()
        from crm.leads l where l.id=${previous.lead_id}::uuid and c.id=${conversation.id}::uuid
      `;
      return { request: null, leadId: previous.lead_id, reused: true, reclassified: false, blocked: true, reason: "previous_request_not_eligible" };
    }

    if (!previous && !input.recoverMarketingFormLeadId) {
      const [legacy] = await sql<any[]>`
        select id::text,service_key,department_code,branch_code,assigned_to::text,call_center_assigned_to::text
        from crm.leads where contact_id=${conversation.contact_id}::uuid and is_deleted=false
        order by created_at limit 1
      `;
      if (legacy) {
        await sql`
          update crm.conversations set lead_id=${legacy.id}::uuid,service_request_id=null,
            service_key=${legacy.service_key},department_code=${legacy.department_code},branch_code=${legacy.branch_code},
            assigned_to=${legacy.assigned_to||null}::uuid,call_center_assigned_to=${legacy.call_center_assigned_to||null}::uuid,
            classification_state='classified',updated_at=now()
          where id=${conversation.id}::uuid
        `;
        return { request: null, leadId: legacy.id, reused: true, reclassified: false, blocked: true, reason: "legacy_customer_without_request" };
      }
    }

    const sourceCode = clean(input.sourceCode || conversation.channel_code || "whatsapp");
    const sourceName = await resolveSourceName(sourceCode);
    const requestedBranchCode = clean(input.requestedBranchCode || input.assignmentOverride?.branchCode) || branchForDepartment(serviceKey);
    const departmentCode = departmentCodeFromKey(serviceKey);
    const selectRouting = async (tx?: import("postgres").TransactionSql) => {
      const assignment = input.assignPrimary === false
        ? { assignedTo: null, assignedName: "", branchCode: requestedBranchCode }
        : (input.assignmentOverride || (input.marketingFormImportRouting && (serviceKey === 'cash' || serviceKey === 'finance')
          ? await chooseSheetImportAssignment(serviceKey, sourceCode, tx)
          : input.financeImportRouting && serviceKey === "finance"
            ? await chooseFinanceImportAssignment(sourceCode)
            : await chooseAssignment(serviceKey, requestedBranchCode, sourceCode)));
      if (input.marketingFormImportRouting && !assignment.assignedTo) {
        throw new Error('تعذر توزيع ليد الفورم على مندوب تمويل نشط حسب قواعد CRM');
      }
      if (input.marketingFormImportRouting && (!assignment.branchCode || ['online','website'].includes(assignment.branchCode))) {
        throw new Error('تعذر تحديد فرع فعلي لمندوب تمويل ليد الفورم');
      }
      if (input.requirePrimaryAssignment && !assignment.assignedTo) {
        throw new Error('تعذر توزيع عميل واتساب على مندوب تمويل نشط حسب قواعد CRM');
      }
      const callCenter = serviceKey === "finance" && input.assignCallCenter !== false
        ? await chooseCallCenterAssignment(sourceCode, "online", tx)
        : { assignedTo: null, assignedName: "" };
      return { assignment, callCenter, branchCode: assignment.branchCode || requestedBranchCode || null };
    };
    const preselected = input.marketingFormImportRouting ? null : await selectRouting();

    // Create the lead, service request, ownership and conversation links atomically.
    // Failed form classification also rolls back the allocation counters/logs.
    const { request, lead, assignment, callCenter } = await sql.begin(async (tx) => {
      if (input.marketingFormImportRouting && input.recoverMarketingFormLeadId) {
        const recoverable = await isRecoverableMarketingFormLead(tx, input.recoverMarketingFormLeadId, input.eventKey || "", sourceCode, true);
        if (!recoverable) throw new Error("سجل العميل تغيّر ولا يجوز إعادة تصنيفه تلقائيًا");
      }
      // فورم المنصة والشيتات (تيك توك/سناب وحاسبة التقسيط): طلب ليد محذوف ما يمنعش إنشاء طلب جديد.
      if (!existing && (input.marketingFormImportRouting || input.classificationMethod === "lead_import")) await closeDeletedLeadRequests(tx, conversation.contact_id);
      const { assignment, callCenter, branchCode } = preselected || await selectRouting(tx);
      const lead = await ensureLeadForContact(tx, {
        contactId: conversation.contact_id, displayName: conversation.display_name || conversation.customer_name || "عميل",
        phone: conversation.primary_phone || "", phoneNormalized: conversation.primary_phone_normalized || "",
        sourceCode, sourceName, platformCode: conversation.channel_code || sourceCode,
        serviceKey, departmentCode, newMarketingForm: input.marketingFormImportRouting,
        recoverLeadId: input.recoverMarketingFormLeadId, returningLeadId: returning ? previous.lead_id : undefined,
      });
      if (returning && String(lead.id) !== String(previous.lead_id)) throw new Error("تغير سجل العميل السابق أثناء الاستقبال");
      const [lockedLead] = await tx<any[]>`
        select status_label,source_code,source_name,source_history,registered_at,created_at from crm.leads
        where id=${lead.id}::uuid and is_deleted=false for update
      `;
      if (!lockedLead) throw new Error("العميل غير موجود أثناء تصنيف طلب الخدمة");
      const customerStatus = clean(lockedLead.status_label) || "عميل جديد";
      const originalSource = clean(lockedLead.source_code);
      const originalSourceAt = lockedLead.registered_at || lockedLead.created_at || new Date();
      const originalSourceTimestamp = originalSourceAt instanceof Date ? originalSourceAt.toISOString() : clean(originalSourceAt);
      const previousSources = originalSource
        ? appendCrmSourceHistory(lockedLead.source_history, originalSource, clean(lockedLead.source_name) || originalSource, originalSourceTimestamp)
        : (Array.isArray(lockedLead.source_history) ? lockedLead.source_history : []);
      const nextSourceHistory = appendCrmSourceHistory(previousSources, sourceCode, sourceName, new Date().toISOString());

      // Verify the latest request again while the lead is locked. No intake path
      // is permitted to close an open request in order to manufacture eligibility.
      if (returning) {
        const latest = await findLatestServiceRequest(conversation.contact_id, tx);
        if (!latest || latest.id !== previous.id || !canStartNewServiceRequest(latest, input.eventOccurredAt)) {
          throw new Error("تغيّر الطلب السابق أثناء استقبال العميل؛ يرجى إعادة المحاولة");
        }
      }

      const [createdRequest] = await tx<any[]>`
        insert into crm.service_requests(
          contact_id,lead_id,conversation_id,service_key,department_code,branch_code,status_label,request_state,source_code,
          classification_method,assigned_to,call_center_assigned_to,metadata
        ) values (
          ${conversation.contact_id}::uuid,${lead.id}::uuid,${conversation.id}::uuid,${serviceKey},${departmentCode},${branchCode},'عميل جديد','open',
          ${sourceCode},${input.classificationMethod},${assignment.assignedTo}::uuid,${callCenter.assignedTo}::uuid,${tx.json({
            eventKey: input.eventKey || null,
            previousRequestId: previous?.id || null,
            previousRequestStatus: previous?.status_label || null,
            reclassifiedFrom: previous ? departmentKey(previous.service_key || previous.department_code) : null,
          })}
        ) returning *,id::text,contact_id::text,lead_id::text,conversation_id::text,assigned_to::text,call_center_assigned_to::text
      `;
      await tx`
        update crm.leads set contact_id=${conversation.contact_id}::uuid,current_request_id=${createdRequest.id}::uuid,service_key=${serviceKey},
          department_code=${departmentCode},branch_code=${branchCode},
          payment_type=${serviceKey === "finance" ? "تمويل" : serviceKey === "service" ? "خدمة عملاء" : "كاش"},
          source_code=coalesce(nullif(source_code,''),${sourceCode}),
          source_name=coalesce(nullif(source_name,''),${originalSource ? clean(lockedLead.source_name) || originalSource : sourceName}),
          platform_code=coalesce(nullif(platform_code,''),${originalSource ? null : conversation.channel_code || sourceCode}),
          source_history=${tx.json(nextSourceHistory)},
          assigned_to=${assignment.assignedTo}::uuid,call_center_assigned_to=${callCenter.assignedTo}::uuid,
          unread_count=greatest(coalesce(unread_count,0),${Number(conversation.unread_count||0)}),
          dashboard_unread=${Number(conversation.unread_count||0)>0},has_unread_message=${Number(conversation.unread_count||0)>0},has_unread_messages=${Number(conversation.unread_count||0)>0},
          last_incoming_message_at=coalesce(${conversation.last_customer_message_at||null}::timestamptz,last_incoming_message_at),last_message_at=greatest(coalesce(last_message_at,'epoch'),coalesce(${conversation.last_message_at||null}::timestamptz,'epoch')),
          responsible_name_snapshot=${assignment.assignedName||null},call_center_name_snapshot=${callCenter.assignedName||null},updated_at=now()
        where id=${lead.id}::uuid and is_deleted=false
      `;
      await tx`
        update crm.conversations set lead_id=${lead.id}::uuid,service_request_id=${createdRequest.id}::uuid,service_key=${serviceKey},
          department_code=${departmentCode},branch_code=${branchCode},assigned_to=${assignment.assignedTo}::uuid,
          call_center_assigned_to=${callCenter.assignedTo}::uuid,classification_state='classified',closed_at=null,updated_at=now()
        where id=${conversation.id}::uuid
      `;
      // Only an actually completed previous request allows the active lead view
      // to begin a new lifecycle. Its old state is preserved on the closed request
      // and in the audit event; never change the original source or sales ledger.
      if (returning) {
        await tx`
          update crm.leads set status_label='عميل جديد',status_code=null,follow_up_at=null,updated_at=now()
          where id=${lead.id}::uuid and current_request_id=${createdRequest.id}::uuid
        `;
      }
      await tx`
        insert into crm.lead_events(lead_id,event_type,old_status,new_status,new_department,new_branch,actor_id,actor_name,note,details)
        values (${lead.id}::uuid,'service_request_created',${returning ? customerStatus : null},${returning ? 'عميل جديد' : customerStatus},${departmentCode},${branchCode},${input.actor?.id||null}::uuid,
          ${input.actor?.fullName||"Automation Engine"},${returning ? 'تم إنشاء طلب جديد بعد انتهاء الطلب السابق وعودة العميل' : 'تم إنشاء طلب خدمة وتصنيف المحادثة'},
          ${tx.json({ requestId: createdRequest.id, requestStatus: "عميل جديد", previousRequestStatus: previous?.status_label || null, classificationMethod: input.classificationMethod, eventKey: input.eventKey || null, previousRequestId: previous?.id || null, recoveredPartialFormLead: Boolean(input.recoverMarketingFormLeadId) })})
      `;
      await recordOwnershipEvent({
        contactId: conversation.contact_id, requestId: createdRequest.id, leadId: lead.id,
        previousAssignedTo: previous?.assigned_to || null, previousAssignedName: previous?.assigned_name || null,
        newAssignedTo: assignment.assignedTo, newAssignedName: assignment.assignedName,
        previousDepartmentCode: previous?.department_code || null, newDepartmentCode: departmentCode,
        previousBranchCode: previous?.branch_code || null, newBranchCode: branchCode,
        actor: input.actor, actorType: input.actor ? "user" : "automation",
        reason: returning ? "توزيع طلب جديد بعد انتهاء الطلب السابق" : "توزيع طلب خدمة جديد",
        metadata: {
          classificationMethod: input.classificationMethod,
          previousRequestId: previous?.id || null,
          previousServiceKey: previous?.service_key || null,
          callCenterAssignedTo: callCenter.assignedTo,
          callCenterName: callCenter.assignedName,
        },
      }, tx);
      return { request: createdRequest, lead, assignment, callCenter };
    });
    const automaticTemplate = input.skipAutomaticTemplate
      ? { skipped: true, reason: "automation_flow_owns_customer_messages" }
      : await dispatchAutomaticEntryTemplate({
          contactId: conversation.contact_id,
          conversationId: conversation.id,
          serviceRequestId: request.id,
          leadId: lead.id,
          serviceKey,
          callCenterAssignedTo: request.call_center_assigned_to || callCenter.assignedTo || null,
        });
    return { request, leadId: lead.id, reused: false, reclassified: Boolean(returning && departmentKey(previous.service_key || previous.department_code) !== serviceKey), returning, assignment, callCenter, automaticTemplate };
  });
}

export async function syncLeadConversationContext(sql: any, leadId: string) {
  const [lead] = await sql`
    select l.id::text,l.contact_id::text,l.current_request_id::text,l.service_key,l.department_code,l.branch_code,
      l.assigned_to::text,l.call_center_assigned_to::text,l.customer_name
    from crm.leads l
    where l.id=${leadId}::uuid and l.is_deleted=false
    limit 1
  `;
  if (!lead) return null;

  await sql`
    update crm.conversations set
      contact_id=coalesce(${lead.contact_id || null}::uuid,contact_id),
      service_request_id=case when ${lead.current_request_id || null}::uuid is not null then ${lead.current_request_id || null}::uuid else service_request_id end,
      customer_name=coalesce(nullif(${lead.customer_name || ""},''),customer_name),
      service_key=${lead.service_key || null},
      department_code=${lead.department_code || null},
      branch_code=${lead.branch_code || null},
      assigned_to=${lead.assigned_to || null}::uuid,
      call_center_assigned_to=${lead.call_center_assigned_to || null}::uuid,
      updated_at=now()
    where lead_id=${lead.id}::uuid
  `;

  if (lead.current_request_id) {
    await sql`
      update crm.service_requests set
        lead_id=${lead.id}::uuid,
        service_key=${lead.service_key || null},
        department_code=${lead.department_code || null},
        branch_code=${lead.branch_code || null},
        assigned_to=${lead.assigned_to || null}::uuid,
        call_center_assigned_to=${lead.call_center_assigned_to || null}::uuid,
        updated_at=now()
      where id=${lead.current_request_id}::uuid and request_state='open'
    `;
  }

  return lead;
}

export async function closeCurrentServiceRequest(input: { leadId: string; statusLabel: string; actor?: SessionUser | null; reason?: string; expectedRequestId?: string | null }) {
  const sql = getSql();
  const [owner] = await sql<any[]>`select contact_id::text from crm.leads where id=${input.leadId}::uuid`;
  if (!owner?.contact_id) return { closed: false, reason: "no_contact" };
  return withDatabaseAdvisoryLock(`mzj:crm:service-classification:${owner.contact_id}`, () => sql.begin(async (tx) => {
    const [settings] = await tx<any[]>`select closed_statuses from crm.crm_runtime_settings where id='default'`;
    const [lead] = await tx<any[]>`select *,id::text,current_request_id::text from crm.leads where id=${input.leadId}::uuid and is_deleted=false for update`;
    if (!lead?.current_request_id) return { closed: false, reason: "no_open_request" };
    if (input.expectedRequestId && lead.current_request_id !== input.expectedRequestId) return { closed: false, reason: "request_changed" };
    const [current] = await tx<any[]>`select *,id::text from crm.service_requests where id=${lead.current_request_id}::uuid and lead_id=${lead.id}::uuid and request_state='open' for update`;
    if (!current) return { closed: false, reason: "already_closed" };
    const key = departmentKey(current.service_key || current.department_code);
    const closedStatuses = key === "cash" || key === "finance"
      ? ["تم البيع", "غير مؤهل"]
      : Array.isArray(settings?.closed_statuses?.[key]) ? settings.closed_statuses[key].map(clean) : [];
    if (!closedStatuses.includes(clean(input.statusLabel))) return { closed: false, reason: "status_not_final" };
    // Status must have been saved by the normal status workflow, not a selection.
    if (clean(lead.status_label) !== clean(input.statusLabel) || clean(current.status_label) !== clean(input.statusLabel)) return { closed: false, reason: "status_changed" };
    const [request] = await tx<any[]>`
      update crm.service_requests set request_state='closed',status_label=${input.statusLabel},closed_at=now(),closed_by=${input.actor?.id||null}::uuid,
        closure_reason=${input.reason||input.statusLabel},metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object('finalFollowUpAt',${lead.follow_up_at || null}::timestamptz),updated_at=now()
      where id=${current.id}::uuid and request_state='open' returning *,id::text,contact_id::text,lead_id::text
    `;
    if (!request) return { closed: false, reason: "already_closed" };
    await tx`update crm.leads set current_request_id=null,updated_at=now() where id=${lead.id}::uuid and current_request_id=${request.id}::uuid`;
    await tx`
      update crm.conversations set service_request_id=null,classification_state='closed',service_selection_sent_at=null,closed_at=now(),updated_at=now()
      where service_request_id=${request.id}::uuid
    `;
    return { closed: true, request };
  }));
}

export async function attachLeadToContactAndOpenRequest(input: { leadId: string; actor?: SessionUser | null; classificationMethod?: string }) {
  const sql = getSql();
  const [lead] = await sql<any[]>`
    select l.*,l.id::text,l.contact_id::text,l.current_request_id::text,l.assigned_to::text,l.call_center_assigned_to::text,
      sales.full_name as assigned_name,cc.full_name as call_center_name
    from crm.leads l
    left join core.users sales on sales.id=l.assigned_to
    left join core.users cc on cc.id=l.call_center_assigned_to
    where l.id=${input.leadId}::uuid and l.is_deleted=false limit 1
  `;
  if (!lead) throw new Error("العميل غير موجود");
  const { contact } = await ensureContactIdentity({
    channelCode: "crm_manual",
    externalId: `lead:${lead.id}`,
    participantId: lead.phone_normalized || lead.phone || lead.id,
    phone: lead.phone || lead.phone_normalized || "",
    displayName: lead.customer_name || "عميل",
    metadata: { leadId: lead.id, origin: "crm" },
  });
  let request = await findOpenServiceRequest(contact.id);
  const serviceKey = departmentKey(lead.service_key || lead.department_code);
  const departmentCode = departmentCodeFromKey(serviceKey);
  const branchCode = lead.branch_code || branchForDepartment(serviceKey) || null;
  let [conversation] = await sql<any[]>`select *,id::text from crm.conversations where legacy_id=${`crm-manual:${lead.id}`} limit 1`;
  if (!conversation) {
    [conversation] = await sql<any[]>`
      insert into crm.conversations(legacy_id,lead_id,contact_id,service_request_id,channel_code,customer_name,assigned_to,call_center_assigned_to,
        service_key,department_code,branch_code,classification_state,metadata)
      values(${`crm-manual:${lead.id}`},${lead.id}::uuid,${contact.id}::uuid,${request?.id||null}::uuid,'whatsapp',${lead.customer_name||"عميل"},
        ${lead.assigned_to||null}::uuid,${lead.call_center_assigned_to||null}::uuid,${serviceKey},${departmentCode},${branchCode},'classified',${sql.json({manualEntry:true,sourceCode:lead.source_code||"branch"})})
      returning *,id::text
    `;
  }
  if (!request) {
    [request] = await sql<any[]>`
      insert into crm.service_requests(contact_id,lead_id,conversation_id,service_key,department_code,branch_code,status_label,request_state,source_code,
        classification_method,assigned_to,call_center_assigned_to,metadata)
      values(${contact.id}::uuid,${lead.id}::uuid,${conversation.id}::uuid,${serviceKey},${departmentCode},${branchCode},${lead.status_label||"عميل جديد"},'open',
        ${lead.source_code||"branch"},${input.classificationMethod||"manual"},${lead.assigned_to||null}::uuid,${lead.call_center_assigned_to||null}::uuid,${sql.json({createdFromLead:true})})
      returning *,id::text,contact_id::text,lead_id::text,conversation_id::text,assigned_to::text,call_center_assigned_to::text
    `;
    await recordOwnershipEvent({
      contactId: contact.id, requestId: request.id, leadId: lead.id,
      newAssignedTo: lead.assigned_to, newAssignedName: lead.assigned_name,
      newDepartmentCode: departmentCode, newBranchCode: branchCode,
      actor: input.actor, actorType: input.actor ? "user" : "automation", reason: "إنشاء طلب عميل من داخل CRM",
      metadata: { classificationMethod: input.classificationMethod || "manual" },
    });
  }
  await sql`update crm.leads set contact_id=${contact.id}::uuid,current_request_id=${request.id}::uuid,updated_at=now() where id=${lead.id}::uuid`;
  await sql`update crm.conversations set lead_id=${lead.id}::uuid,contact_id=${contact.id}::uuid,service_request_id=${request.id}::uuid,
    service_key=${serviceKey},department_code=${departmentCode},branch_code=${branchCode},assigned_to=${lead.assigned_to||null}::uuid,
    call_center_assigned_to=${lead.call_center_assigned_to||null}::uuid,classification_state='classified',updated_at=now() where id=${conversation.id}::uuid`;
  await sql`update crm.service_requests set conversation_id=coalesce(conversation_id,${conversation.id}::uuid),lead_id=${lead.id}::uuid,updated_at=now() where id=${request.id}::uuid`;
  return { contact, request, conversation };
}
