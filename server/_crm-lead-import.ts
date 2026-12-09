import { appendCrmSourceHistory as sourceHistory, clean, normalizePhone, resolveSourceName } from "./_crm-utils.js";
import { recordForwardAdEvent } from "./_forward-ad-tracking.js";
import { resolveSheetImportCampaign } from "./_crm-import-campaign.js";
import { getSql, withDatabaseAdvisoryLock } from "./_db.js";
import { publishBackgroundEvent } from "./_crm-background-jobs.js";
import {
  classifyConversationService,
  ensureContactIdentity,
  findOpenServiceRequest,
  findLatestServiceRequest,
  canStartNewServiceRequest,
  isRecoverableMarketingFormLead,
} from "./_crm-lifecycle.js";

function first(...values: unknown[]) {
  for (const value of values) {
    const text = clean(value);
    if (text) return text;
  }
  return "";
}

function bool(value: unknown) {
  return value === true || value === 1 || ["true", "1", "yes", "on"].includes(clean(value).toLowerCase());
}

function dateValue(payload: any) {
  const raw = payload?.occurredAt ?? payload?.occurred_at ?? payload?.createdAt ?? payload?.created_at ?? payload?.receivedAt ?? payload?.received_at ?? payload?.timestamp;
  if (raw == null || raw === "") return new Date().toISOString();
  if (typeof raw === "number") return new Date(raw < 1e12 ? raw * 1000 : raw).toISOString();
  const text = String(raw).trim();
  if (/^\d+$/.test(text)) {
    const value = Number(text);
    return new Date(value < 1e12 ? value * 1000 : value).toISOString();
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date().toISOString();
}

function sourceCodeForImport(routeSource: string, payload: any) {
  if (routeSource === "installment-calculator") return "installment_calculator";
  const declared = first(payload?.sourceCode, payload?.source_code, payload?.leadSourceCode, payload?.lead_source_code, payload?.source, payload?.platform, payload?.channel).toLowerCase();
  // The shared gateway receives Snapchat, TikTok and Meta sheet leads.
  // Preserve the actual row-level platform instead of mapping all non-Snapchat rows to TikTok.
  if (["facebook_lead", "facebook", "fb"].includes(declared)) return "facebook_lead";
  if (["instagram_lead", "instagram", "ig"].includes(declared)) return "instagram_lead";
  if (["snapchat_lead", "snapchat", "snap"].includes(declared)) return "snapchat_lead";
  if (["tiktok_lead", "tiktok", "tt"].includes(declared)) return "tiktok_lead";
  if (declared.includes("snap")) return "snapchat_lead";
  if (declared.includes("instagram")) return "instagram_lead";
  if (declared.includes("facebook")) return "facebook_lead";
  if (declared === "meta_lead") return "meta_lead";
  if (/^[a-z][a-z0-9_]{2,47}$/.test(declared)) return declared;
  if (declared) throw new Error("Invalid lead source code");
  return "tiktok_lead";
}

function importedData(payload: any) {
  const calculator = payload?.calculator && typeof payload.calculator === "object" ? payload.calculator : {};
  const raw = payload?.rawCalculatorRow && typeof payload.rawCalculatorRow === "object"
    ? payload.rawCalculatorRow
    : payload?.raw_calculator_row && typeof payload.raw_calculator_row === "object"
      ? payload.raw_calculator_row
      : payload?.raw && typeof payload.raw === "object"
        ? payload.raw
        : payload;

  const phone = first(
    payload?.phone,
    payload?.mobile,
    payload?.phoneNumber,
    payload?.phone_number,
    payload?.clientNumber,
    payload?.client_number,
    calculator?.phone,
    calculator?.mobile,
    calculator?.phoneNumber,
    calculator?.clientNumber,
    raw?.phone,
    raw?.mobile,
    raw?.clientNumber,
    raw?.["رقم الجوال"],
    raw?.["رقم العميل"],
  );
  const phoneNormalized = normalizePhone(first(payload?.phoneNormalized, payload?.phone_normalized, phone));
  const customerName = first(
    payload?.customerName,
    payload?.customer_name,
    payload?.fullName,
    payload?.full_name,
    payload?.displayName,
    payload?.display_name,
    payload?.name,
    calculator?.name,
    raw?.name,
    raw?.customerName,
    raw?.["الاسم"],
    raw?.["اسم العميل"],
    "عميل",
  );
  const carName = first(
    payload?.car,
    payload?.carName,
    payload?.car_name,
    payload?.vehicleName,
    payload?.vehicle_name,
    calculator?.carName,
    raw?.car,
    raw?.carName,
    raw?.["اسم السيارة"],
    raw?.["السيارة"],
    raw?.["نوع السيارة"],
  );
  const location = first(payload?.location, payload?.city, payload?.place, raw?.location, raw?.city, raw?.["المدينة"], raw?.["المكان"], raw?.["المنطقة"]);
  const salaryBank = first(payload?.salaryBank, payload?.salary_bank, payload?.bank, calculator?.salaryBank, calculator?.bank, raw?.salaryBank, raw?.bank, raw?.["بنك الراتب"], raw?.["البنك"]);
  const notes = first(payload?.notes, payload?.note, raw?.notes, raw?.note, raw?.["ملاحظات"]);
  const financeType = first(payload?.financeType, payload?.finance_type, raw?.financeType, raw?.["نوع التمويل"], "general");

  return {
    calculator,
    raw,
    phone,
    phoneNormalized,
    customerName,
    carName,
    location,
    salaryBank,
    notes,
    financeType,
    age: integerOrNull(first(payload?.age, calculator?.age, raw?.age, raw?.["العمر"])),
    salary: numberOrNull(first(payload?.salary, calculator?.salary, raw?.salary, raw?.["الراتب"])),
    obligation: numberOrNull(first(payload?.obligation, payload?.obligations, calculator?.obligations, raw?.obligation, raw?.obligations, raw?.["الالتزامات"])),
  };
}

function numberOrNull(value: unknown) {
  const text = clean(value).replace(/,/g, "");
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function integerOrNull(value: unknown) {
  const number = numberOrNull(value);
  return number == null ? null : Math.trunc(number);
}

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
type JsonObject = { [key: string]: JsonValue };

function toJsonValue(value: unknown): JsonValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(toJsonValue);
  if (typeof value === "object") {
    const result: JsonObject = {};
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) result[key] = toJsonValue(item);
    }
    return result;
  }
  return String(value);
}

function objectValue(value: unknown): JsonObject {
  const normalized = toJsonValue(value);
  return normalized && typeof normalized === "object" && !Array.isArray(normalized) ? normalized : {};
}

export function isLeadImportEvent(routeSource: string, payload: any) {
  if (["installment-calculator", "tiktok-snapchat"].includes(routeSource)) return true;
  const eventType = first(payload?.type, payload?.eventType, payload?.event_type, payload?.event, payload?.action).toLowerCase();
  return eventType === "lead_import" && (bool(payload?.importOnly) || bool(payload?.import_only) || payload?.saveMessage === false || payload?.save_message === false);
}

/**
 * All inbound lead sources share the same phone lock (including the marketing
 * form bridge). Lock on the local nine digits because CRM also matches existing
 * phone records by those digits, even when their stored prefix differs.
 *
 * The lock covers contact creation, existing-lead lookup and classification.
 * It complements the existing unique index on active normalized phone numbers;
 * no schema migration or production data repair is needed.
 */
export async function processLeadImportEvent(routeSource: string, eventId: string, payload: any) {
  const data = importedData(payload);
  if (!data.phoneNormalized) throw new Error("رقم جوال ليد الاستيراد غير صالح");
  const phoneKey = data.phoneNormalized.slice(-9);
  return withDatabaseAdvisoryLock(`mzj:crm:lead-import:${phoneKey}`, () =>
    processLeadImportEventForPhone(routeSource, eventId, payload, data),
  );
}

async function processLeadImportEventForPhone(
  routeSource: string,
  eventId: string,
  payload: any,
  data: ReturnType<typeof importedData>,
) {
  const sql = getSql();
  const sourceCode = sourceCodeForImport(routeSource, payload);
  const isMarketingForm = routeSource === 'marketing-form' && payload?.provider === 'marketing_lead_form';
  const serviceKey = 'finance' as const;
  const departmentCode = 'finance_sales';
  if (sourceCode === "meta_lead") {
    await sql`insert into core.sources(code,name,sort_order,is_active,system_codes,delivery_route,allow_free_text,report_group)
      values('meta_lead','ميتا ليد',65,true,array['crm'],'whatsapp',false,'digital') on conflict(code) do nothing`;
    await sql`insert into crm.sources(code,name,sort_order,is_active)
      values('meta_lead','ميتا ليد',65,true) on conflict(code) do nothing`;
  }
  // Verify custom sources against the real CRM catalog before saving a lead.
  // Preserve historical built-in imports without changing their existing assignment logic.
  const builtIn = new Set(["installment_calculator","facebook_lead","instagram_lead","snapchat_lead","tiktok_lead"]);
  if (!builtIn.has(sourceCode)) {
    const [registered] = await sql<{code:string}[]>`select code from core.sources where code=${sourceCode} and is_active=true and 'crm'=any(system_codes) limit 1`;
    if (!registered) throw new Error("Lead source is not registered in CRM: " + sourceCode);
  }
  const sourceName = await resolveSourceName(sourceCode);
  const occurredAt = dateValue(payload);
  const campaign = resolveSheetImportCampaign(payload, sourceCode);

  const preferredContactChannel = first(payload?.preferredContactChannel, payload?.preferred_contact_channel, payload?.outboundChannel, payload?.outbound_channel, "whatsapp").toLowerCase();
  const externalId = `lead-import:${sourceCode}:${data.phoneNormalized}`;
  const { contact } = await ensureContactIdentity({
    channelCode: sourceCode,
    externalId,
    participantId: data.phoneNormalized,
    phone: data.phone || data.phoneNormalized,
    displayName: data.customerName,
    aliases: [data.phoneNormalized, data.phone, first(payload?.waId, payload?.wa_id)].filter(Boolean),
    metadata: { routeSource, sourceCode, importOnly: true, preferredContactChannel, lastEventId: eventId },
  });

  let [lead] = await sql<any[]>`
    select l.*,l.id::text,l.contact_id::text,l.current_request_id::text,l.assigned_to::text,l.call_center_assigned_to::text,
      sales.full_name as assigned_name,cc.full_name as call_center_name
    from crm.leads l
    left join core.users sales on sales.id=l.assigned_to
    left join core.users cc on cc.id=l.call_center_assigned_to
    where l.is_deleted=false and (
      l.contact_id=${contact.id}::uuid
      or right(regexp_replace(coalesce(l.phone_normalized,l.phone,''),'\\D','','g'),9)=right(${data.phoneNormalized},9)
    )
    order by (l.current_request_id is not null) desc,l.updated_at desc,l.created_at desc
    limit 1
  `;
  let request = await findOpenServiceRequest(contact.id);
  if (request?.lead_id && (!lead || String(lead.id) !== String(request.lead_id))) {
    [lead] = await sql<any[]>`
      select l.*,l.id::text,l.contact_id::text,l.current_request_id::text,l.assigned_to::text,l.call_center_assigned_to::text,
        sales.full_name as assigned_name,cc.full_name as call_center_name
      from crm.leads l
      left join core.users sales on sales.id=l.assigned_to
      left join core.users cc on cc.id=l.call_center_assigned_to
      where l.id=${request.lead_id}::uuid and l.is_deleted=false limit 1
    `;
  }
  const recoverLeadId = isMarketingForm && lead?.extra_data?.contactModel === true && !request
    && await isRecoverableMarketingFormLead(sql, String(lead.id), eventId, sourceCode) ? String(lead.id) : undefined;
  let existedBefore = Boolean(lead) && !recoverLeadId;

  let [conversation] = request?.conversation_id ? await sql<any[]>`
    select *,id::text,lead_id::text,contact_id::text,service_request_id::text
    from crm.conversations where id=${request.conversation_id}::uuid limit 1
  ` : [];

  if (!conversation && lead?.id) {
    [conversation] = await sql<any[]>`
      select *,id::text,lead_id::text,contact_id::text,service_request_id::text
      from crm.conversations
      where lead_id=${lead.id}::uuid
      order by (service_request_id is not null) desc,last_message_at desc nulls last,updated_at desc
      limit 1
    `;
  }

  if (!conversation) {
    [conversation] = await sql<any[]>`
      insert into crm.conversations(
        legacy_id,lead_id,contact_id,service_request_id,channel_code,customer_name,participant_id,status,
        unread_count,last_message_at,service_key,department_code,branch_code,assigned_to,call_center_assigned_to,
        provider,classification_state,metadata
      ) values(
        ${externalId},${lead?.id || null}::uuid,${contact.id}::uuid,${request?.id || null}::uuid,${sourceCode},${data.customerName},${data.phoneNormalized},'open',
        0,null,${request?.service_key || lead?.service_key || serviceKey},${request?.department_code || lead?.department_code || departmentCode},
        ${request?.branch_code || lead?.branch_code || "online"},${request?.assigned_to || lead?.assigned_to || null}::uuid,
        ${request?.call_center_assigned_to || lead?.call_center_assigned_to || null}::uuid,${routeSource},${request || lead ? "classified" : "new"},
        ${sql.json({ routeSource, sourceCode, importOnly: true, preferredContactChannel, lastEventId: eventId })}
      )
      on conflict(legacy_id) do update set
        contact_id=coalesce(crm.conversations.contact_id,excluded.contact_id),
        lead_id=coalesce(crm.conversations.lead_id,excluded.lead_id),
        service_request_id=coalesce(crm.conversations.service_request_id,excluded.service_request_id),
        customer_name=coalesce(nullif(crm.conversations.customer_name,''),excluded.customer_name),
        participant_id=coalesce(nullif(crm.conversations.participant_id,''),excluded.participant_id),
        metadata=coalesce(crm.conversations.metadata,'{}'::jsonb)||excluded.metadata,
        updated_at=now()
      returning *,id::text,lead_id::text,contact_id::text,service_request_id::text
    `;
  }

  let createdLead = false;
  // New contacts, proven partial imports, and genuine arrivals after a final
  // closed request may enter distribution. All active requests are preserved.
  const previous = lead && !request && !recoverLeadId ? await findLatestServiceRequest(contact.id) : null;
  const returning = Boolean(previous && canStartNewServiceRequest(previous, occurredAt) && previous.metadata?.eventKey !== eventId);
  const shouldClassifyForDistribution = !lead || Boolean(recoverLeadId) || returning;

  if (shouldClassifyForDistribution) {
    const classified = await classifyConversationService({
      conversationId: conversation.id,
      serviceKey,
      sourceCode,
      classificationMethod: "lead_import",
      eventKey: eventId,
      eventOccurredAt: occurredAt,
      skipAutomaticTemplate: true,
      financeImportRouting: true,
      marketingFormImportRouting: isMarketingForm,
      recoverMarketingFormLeadId: recoverLeadId,
    });
    if (classified.reused) existedBefore = true;
    createdLead = (!existedBefore || classified.returning === true) && classified.reused !== true;
    request = classified.request;
    [lead] = await sql<any[]>`
      select l.*,l.id::text,l.contact_id::text,l.current_request_id::text,l.assigned_to::text,l.call_center_assigned_to::text,
        sales.full_name as assigned_name,cc.full_name as call_center_name
      from crm.leads l
      left join core.users sales on sales.id=l.assigned_to
      left join core.users cc on cc.id=l.call_center_assigned_to
      where l.id=${classified.leadId}::uuid limit 1
    `;
    [conversation] = await sql<any[]>`
      select *,id::text,lead_id::text,contact_id::text,service_request_id::text
      from crm.conversations where id=${conversation.id}::uuid limit 1
    `;
  } else {
    // Existing conversations retain their customer/request links, routing and
    // ownership. Only fill genuinely missing links and record the new arrival.
    await sql`
      update crm.conversations set
        lead_id=coalesce(lead_id,${lead.id}::uuid),
        contact_id=coalesce(contact_id,${contact.id}::uuid),
        service_request_id=coalesce(service_request_id,${request?.id || null}::uuid),
        metadata=coalesce(metadata,'{}'::jsonb)||${sql.json({ routeSource, sourceCode, importOnly: true, preferredContactChannel, lastEventId: eventId })}::jsonb,
        updated_at=now()
      where id=${conversation.id}::uuid
    `;
  }

  // Capture the original ad campaign on first arrival. Later source events
  // must not replace the campaign/rep attributed to the acquired customer.
  const rawCampaign = payload?.raw && typeof payload.raw === 'object' ? payload.raw : {};
  const campaignIdentity = first(payload?.campaignId, payload?.campaign_id, payload?.utm_campaign_id,
    rawCampaign?.campaignId, rawCampaign?.campaign_id, rawCampaign?.utm_campaign_id);
  const originalAdIdentity = first(payload?.adId,payload?.ad_id,rawCampaign?.adId,rawCampaign?.ad_id);
  const existingExtraData = objectValue(lead.extra_data);
  const nextExtraData: JsonObject = {
    ...existingExtraData,
    // Provenance is recorded separately; repeat imports never reset customer
    // preferences, the original source or any operational CRM field.
    ...(!existedBefore ? {
      importOnly: true, preferredContactChannel, outboundChannel: preferredContactChannel,
      ...(campaignIdentity ? { originalCampaignId: campaignIdentity } : {}),
      ...(originalAdIdentity ? { originalAdId: originalAdIdentity } : {}),
      ...(lead.assigned_to ? { originalCampaignAgentId: String(lead.assigned_to) } : {}),
    } : {}),
    latestSource: sourceName,
    latestSourceCode: sourceCode,
    latestSourceAt: occurredAt,
    lastImportEventId: eventId,
    lastImportRouteSource: routeSource,
    lastImportPayload: toJsonValue(data.raw),
    ...(campaign.sheetCampaignName ? { lastSheetCampaignName: campaign.sheetCampaignName } : {}),
    ...(campaign.metaPlatform ? { lastMetaPlatform: campaign.metaPlatform } : {}),
    ...(!existedBefore && isMarketingForm ? { marketingFormPurchasePreference: first(payload?.purchasePreference, 'undecided') } : {}),
  };
  if (!existedBefore && sourceCode === "installment_calculator") {
    nextExtraData.calculator = toJsonValue(data.calculator);
    nextExtraData.rawCalculatorRow = toJsonValue(data.raw);
    nextExtraData.calculatorLastEventAt = occurredAt;
  }
  const originalSource = first(lead.source_code, lead.platform_code);
  const originalSourceAt = lead.registered_at || lead.created_at || occurredAt;
  const recordedHistory = existedBefore && originalSource
    ? sourceHistory(lead.source_history, originalSource, first(lead.source_name, originalSource),
        originalSourceAt instanceof Date ? originalSourceAt.toISOString() : first(originalSourceAt, occurredAt))
    : lead.source_history;
  const nextSourceHistory = sourceHistory(recordedHistory, sourceCode, sourceName, occurredAt);

  if (existedBefore) {
    // A repeated lead is provenance-only. It must never mutate the source,
    // status, contact ownership, request, representative or customer details.
    [lead] = await sql<any[]>`
      update crm.leads set
        source_history=${sql.json(nextSourceHistory)},
        extra_data=${sql.json(nextExtraData)},
        updated_at=now()
      where id=${lead.id}::uuid and is_deleted=false
      returning *,id::text,contact_id::text,current_request_id::text,assigned_to::text,call_center_assigned_to::text
    `;
  } else {
    // Only a genuinely new customer receives the imported source and details.
    [lead] = await sql<any[]>`
      update crm.leads set
        contact_id=${contact.id}::uuid,
        customer_name=${data.customerName},
        phone=${data.phone || data.phoneNormalized},
        phone_normalized=coalesce(nullif(phone_normalized,''),${data.phoneNormalized}),
        source_code=${sourceCode},
        source_name=${sourceName},
        platform_code=${sourceCode},
        service_key=${lead.service_key || serviceKey},
        department_code=${lead.department_code || departmentCode},
        branch_code=${lead.branch_code || 'online'},
        payment_type=${'تمويل'},
        car_name=${data.carName || null},
        car_type=${data.carName || null},
        campaign_name=${campaign.campaignName || null},
        location=${data.location || null},
        age=${data.age},
        salary=${data.salary},
        obligation=${data.obligation},
        salary_bank=${data.salaryBank || null},
        finance_type=${data.financeType || null},
        notes=${data.notes || null},
        registered_at=coalesce(registered_at,${occurredAt}::timestamptz),
        source_history=${sql.json(nextSourceHistory)},
        extra_data=${sql.json(nextExtraData)},
        updated_at=now()
      where id=${lead.id}::uuid and is_deleted=false
      returning *,id::text,contact_id::text,current_request_id::text,assigned_to::text,call_center_assigned_to::text
    `;
  }
  if (!lead) throw new Error("تعذر حفظ الليد بعد التحقق من حالته");

  await sql`
    insert into crm.lead_events(lead_id,event_type,new_status,new_department,new_branch,actor_name,note,details,created_at)
    select ${lead.id}::uuid,'lead_import_received',${lead.status_label || "عميل جديد"},${lead.department_code || "finance_sales"},${lead.branch_code || "online"},
      'Integration Gateway',${existedBefore ? "تم إرفاق بيانات مصدر جديد بالعميل الموجود" : "تم استيراد العميل وتوزيعه من المصدر الخارجي"},
      ${sql.json({ eventId, routeSource, sourceCode, sourceName, preferredContactChannel, existedBefore, campaignName: campaign.campaignName, metaPlatform: campaign.metaPlatform })},${occurredAt}::timestamptz
    where not exists(
      select 1 from crm.lead_events
      where lead_id=${lead.id}::uuid and event_type='lead_import_received'
        and details->>'eventId'=${eventId} and details->>'routeSource'=${routeSource} and details->>'sourceCode'=${sourceCode}
    )
  `;

  let backgroundError = "";
  try {
    await recordForwardAdEvent(sql, routeSource, eventId, payload, sourceCode, lead, request, createdLead);
  } catch (error: any) {
    // CRM acceptance is not rolled back or replayed on a tracking-only error.
    backgroundError = `ad_tracking: ${error?.message || String(error)}`;
    console.error("Forward ad tracking failed", { eventId, error: backgroundError });
  }
  try {
    await publishBackgroundEvent({
      eventKey: `${sourceCode}:${eventId}:lead-import`,
      eventType: "lead.imported",
      source: sourceCode,
      contactId: contact.id,
      conversationId: conversation.id,
      serviceRequestId: request?.id || conversation.service_request_id || null,
      leadId: lead.id,
      payload: { eventId, sourceCode, sourceName, preferredContactChannel, existedBefore, createdLead },
      actor: null,
    });
  } catch (error: any) {
    backgroundError = [backgroundError, error?.message || String(error)].filter(Boolean).join("; ");
    console.error("Lead import persisted; background side effect failed", { routeSource, eventId, leadId: lead.id, error: backgroundError });
  }

  await sql`
    update integrations.inbound_events
    set status='processed',processed_at=now(),error_message=${backgroundError ? `background: ${backgroundError}` : null}
    where source=${routeSource} and event_key=${eventId}
  `;

  return {
    lead,
    conversation,
    message: null,
    createLead: createdLead,
    contact,
    automation: null,
    automationError: backgroundError || null,
    automaticTemplate: null,
    serviceSelectionAccepted: null,
    importOnly: true,
    existedBefore,
  };
}
