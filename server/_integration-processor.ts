import crypto from "node:crypto";
import { clean, departmentKey, normalizePhone } from "./_crm-utils.js";
import { getSql } from "./_db.js";
import { ensureContactIdentity, findOpenServiceRequest, classifyConversationService, findLatestServiceRequest, canStartNewServiceRequest } from "./_crm-lifecycle.js";
import { publishBackgroundEvent } from "./_crm-background-jobs.js";
import { handleAutomationInbound } from "./_crm-flow-engine.js";
import { markCrmLeadUnread } from "./_crm-unread-state.js";
import { isLeadImportEvent, processLeadImportEvent } from "./_crm-lead-import.js";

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

function isoTimestamp(value: unknown) {
  if (!value) return "";
  const parsed = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? clean(value) : parsed.toISOString();
}

function inboundMessageFingerprint(input: {
  source: string;
  rawProviderMessageId: string;
  occurredAt: unknown;
  direction: string;
  body: unknown;
  messageType: unknown;
  attachmentType: unknown;
  fileName: unknown;
  storageKey: unknown;
}) {
  const canonical = JSON.stringify({
    source: clean(input.source).toLowerCase(),
    rawProviderMessageId: clean(input.rawProviderMessageId),
    occurredAt: isoTimestamp(input.occurredAt),
    direction: clean(input.direction).toLowerCase(),
    body: clean(input.body),
    messageType: clean(input.messageType).toLowerCase(),
    attachmentType: clean(input.attachmentType).toLowerCase(),
    fileName: clean(input.fileName),
    storageKey: clean(input.storageKey),
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function nestedWhatsapp(payload: any) {
  return payload?.entry?.[0]?.changes?.[0]?.value || {};
}

function whatsappMessage(payload: any) {
  return nestedWhatsapp(payload)?.messages?.[0] || {};
}

function routeSourceCode(routeSource: string, payload: any) {
  if (routeSource === "installment-calculator") return "installment_calculator";
  if (routeSource !== "tiktok-snapchat") return routeSource.replace(/-/g, "_");
  const source = first(payload.sourceCode, payload.source_code, payload.source, payload.platform, payload.channel).toLowerCase();
  return source.includes("snap") ? "snapchat_lead" : "tiktok_lead";
}

function dateValue(payload: any) {
  const raw = payload.createdAt ?? payload.created_at ?? payload.receivedAt ?? payload.received_at ?? payload.timestamp ?? whatsappMessage(payload)?.timestamp;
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

function mediaData(payload: any) {
  const msg = whatsappMessage(payload);
  const rawType = first(payload.mediaType, payload.media_type, payload.attachmentType, payload.attachment_type, payload.messageType, payload.message_type, msg?.type).toLowerCase();
  const type = rawType === "file" ? "document" : rawType === "voice" || rawType === "ptt" ? "audio" : rawType;
  const nested = msg?.[rawType] || msg?.[type];
  const storageKey = first(payload.storageKey, payload.storage_key);
  const url = first(payload.mediaUrl, payload.media_url, payload.attachmentUrl, payload.attachment_url, payload.fileUrl, payload.file_url, nested?.url, nested?.link);
  const fileName = first(payload.fileName, payload.file_name, nested?.filename);
  const mimeType = first(payload.mimeType, payload.mime_type, nested?.mime_type);
  const fileSize = Number(payload.fileSize ?? payload.file_size ?? 0) || null;
  const hasAttachment = bool(payload.hasAttachment) || Boolean(storageKey || url || nested?.id || ["image", "audio", "video", "document", "sticker"].includes(type));
  return {
    hasAttachment,
    type: type || (hasAttachment ? "document" : ""),
    storageKey,
    url,
    fileName,
    mimeType,
    fileSize,
    caption: first(payload.caption, nested?.caption),
    isSensitive: bool(payload.isSensitive || payload.is_sensitive),
    mediaId: first(payload.mediaId, payload.media_id, nested?.id),
  };
}

function messageBody(payload: any, media: ReturnType<typeof mediaData>) {
  const msg = whatsappMessage(payload);
  return first(
    payload.customer_message,
    payload.last_input_text,
    payload.lastTextInput,
    payload.text,
    payload.message,
    payload.body,
    payload.previewText,
    msg?.text?.body,
    msg?.button?.text,
    msg?.interactive?.button_reply?.title,
    msg?.interactive?.list_reply?.title,
    media.caption,
    media.hasAttachment ? media.fileName || ({ image: "صورة", audio: "رسالة صوتية", video: "فيديو", document: "ملف", sticker: "ملصق" } as Record<string, string>)[media.type] || "مرفق" : "",
  );
}

function listValues(value: unknown) {
  if (Array.isArray(value)) return value.map(clean).filter(Boolean);
  if (value && typeof value === "object") return Object.values(value as Record<string, unknown>).map(clean).filter(Boolean);
  const text = clean(value);
  return text ? [text] : [];
}

function identityData(source: string, payload: any) {
  const wa = nestedWhatsapp(payload);
  const msg = wa?.messages?.[0] || {};
  const contact = wa?.contacts?.[0] || {};
  const pageId = source === "instagram"
    ? first(payload.instagramAccountId, payload.instagram_account_id, payload.pageId, payload.page_id)
    : first(payload.pageId, payload.page_id);
  const requestedConversationId = first(payload.conversationId, payload.conversation_id, payload.convId);
  const parsedFacebookPsid = source === "facebook" && requestedConversationId.startsWith("facebook:")
    ? requestedConversationId.split(":").slice(2).join(":")
    : "";
  const parsedInstagramScopedId = source === "instagram" && requestedConversationId.startsWith("instagram:")
    ? requestedConversationId.split(":").slice(2).join(":")
    : "";
  const facebookPsid = first(
    payload.facebookPsid, payload.facebook_psid, payload.fbPsid, payload.fb_psid,
    payload.metaSenderId, payload.meta_sender_id, parsedFacebookPsid,
  );
  const instagramScopedId = first(
    payload.instagramScopedId, payload.instagram_scoped_id, payload.igsid, payload.igSid, payload.ig_sid, payload.igId, payload.ig_id,
    payload.metaSenderId, payload.meta_sender_id,
    source === "instagram" ? payload.participantId : "", source === "instagram" ? payload.participant_id : "",
    parsedInstagramScopedId,
  );
  const manychatContactId = first(
    payload.manychatContactId, payload.manychat_contact_id,
    payload.subscriberId, payload.subscriber_id,
  );
  const participant = source === "facebook"
    ? facebookPsid
    : source === "instagram"
      ? instagramScopedId
      : first(
          payload.participantId, payload.participant_id,
          payload.user_id, payload.userId, payload.tiktokId,
          payload.subscriber_id, payload.subscriberId, payload.contact_id, payload.contactId,
          payload.waId, msg?.from, contact?.wa_id,
        );
  const aliases = [...new Set((source === "facebook" ? [
    facebookPsid,
    manychatContactId,
    ...listValues(payload.identityAliases),
    ...listValues(payload.identity_aliases),
  ] : source === "instagram" ? [
    instagramScopedId,
    manychatContactId,
    ...listValues(payload.identityAliases),
    ...listValues(payload.identity_aliases),
  ] : [
    participant,
    payload.participantId, payload.participant_id,
    payload.subscriber_id, payload.subscriberId,
    payload.contact_id, payload.contactId,
    payload.user_id, payload.userId,
    ...listValues(payload.identityAliases),
    ...listValues(payload.identity_aliases),
    msg?.from, contact?.wa_id,
  ]).map(clean).filter(Boolean))];
  const externalId = participant || first(payload.externalCustomerId, payload.external_customer_id, requestedConversationId) || crypto.randomUUID();
  const conversationExternalId = source === "facebook"
    ? (pageId && facebookPsid ? `facebook:${pageId}:${facebookPsid}` : "")
    : source === "instagram"
      ? (pageId && instagramScopedId ? `instagram:${pageId}:${instagramScopedId}` : "")
      : (requestedConversationId || (source === "whatsapp" ? externalId : `${source}:${pageId || "default"}:${externalId}`));
  const phone = first(payload.phone, payload.mobile, payload.phoneNumber, payload.phone_number, payload.clientNumber, payload.leadPhone, payload.lead_phone, msg?.from, contact?.wa_id);
  const displayName = first(payload.leadName, payload.lead_name, payload.customerName, payload.customer_name, payload.displayName, payload.display_name, payload.full_name, payload.fullName, payload.name, contact?.profile?.name, "عميل");
  return { participant, pageId, externalId, conversationExternalId, phone, phoneNormalized: normalizePhone(phone), displayName, aliases, facebookPsid, instagramScopedId, manychatContactId };
}

function socialReferenceData(payload: any) {
  const replyTo = payload?.replyTo || payload?.reply_to || payload?.message?.reply_to || {};
  return {
    commentId: first(
      payload.commentId, payload.comment_id, payload.facebookCommentId, payload.facebook_comment_id,
      payload.instagramCommentId, payload.instagram_comment_id, payload.socialCommentId, payload.social_comment_id,
      payload?.referral?.comment_id, payload?.referral?.commentId,
    ),
    socialActorId: first(payload.socialActorId, payload.social_actor_id),
    replyToProviderMessageId: first(
      payload.replyToProviderMessageId, payload.reply_to_provider_message_id,
      replyTo?.mid, replyTo?.message_id, replyTo?.messageId,
    ),
  };
}

function capturedLeadData(payload: any, identity: ReturnType<typeof identityData>) {
  const name = first(payload.leadName, payload.lead_name, payload.customerName, payload.customer_name, payload.fullName, payload.full_name, payload.name, identity.displayName);
  const car = first(payload.leadCar, payload.lead_car, payload.car, payload.carName, payload.car_name, payload.vehicle);
  const phone = first(payload.leadPhone, payload.lead_phone, payload.phone, payload.mobile, payload.phoneNumber, payload.phone_number, identity.phone);
  return { name, car, phone, phoneNormalized: normalizePhone(phone) };
}

async function syncCapturedLeadData(sql: any, contactId: string, payload: any, identity: ReturnType<typeof identityData>) {
  const captured = capturedLeadData(payload, identity);
  const meaningfulName = ["عميل", "facebook user"].includes(clean(captured.name).toLowerCase()) ? "" : clean(captured.name);
  if (!meaningfulName && !captured.car && !captured.phoneNormalized) return null;
  const [lead] = await sql<any[]>`
    update crm.leads set
      customer_name=case when coalesce(extra_data->>'automationCustomerNameLocked','false')='true' then customer_name else coalesce(nullif(${meaningfulName},''),customer_name) end,
      phone=coalesce(nullif(${captured.phone},''),phone),
      phone_normalized=coalesce(nullif(${captured.phoneNormalized},''),phone_normalized),
      car_name=coalesce(nullif(${captured.car},''),car_name),
      car_type=coalesce(nullif(${captured.car},''),car_type),
      updated_at=now()
    where contact_id=${contactId}::uuid and is_deleted=false
    returning *,id::text,contact_id::text,current_request_id::text
  `;
  return lead || null;
}

function trustedKnownService(routeSource: string, payload: any) {
  if (["installment-calculator", "tiktok-snapchat"].includes(routeSource)) return "finance";
  if (!bool(payload.trustedServiceClassification || payload.trusted_service_classification)) return "";

  const declaredService = first(
    payload.serviceSelectionKey,
    payload.service_selection_key,
    payload.serviceKey,
    payload.service_key,
    payload.serviceSelectionLabel,
    payload.service_selection_label,
  );
  const serviceKey = declaredService ? departmentKey(declaredService) : "";
  if (serviceKey === "finance") {
    const phone = first(
      payload.leadPhone,
      payload.lead_phone,
      payload.phone,
      payload.mobile,
      payload.phoneNumber,
      payload.phone_number,
    );
    if (!normalizePhone(phone)) return "";
  }
  return serviceKey;
}

function isExplicitServiceSelection(payload: any) {
  return bool(payload.forceServiceReclassification) ||
    bool(payload.force_service_reclassification) ||
    [payload.flowAction, payload.flow_action].some((value) => clean(value).toLowerCase() === "service_selection");
}

/**
 * Mersal owns the visible entry menu. If a customer sends a SECOND inbound
 * message without choosing a service, request the finance department using
 * the real CRM assignment rules. This is never an explicit service change:
 * existing classified contacts, owners and open requests are protected.
 * The worker only transports messages; PostgreSQL owns this decision.
 */
async function applyMersalNoSelectionFinanceFallback(input: {
  routeSource: string;
  source: string;
  direction: string;
  payload: any;
  knownService: string;
  explicitServiceSelection: boolean;
  conversationId: string;
  messageId: string;
  existingLeadAssignedTo?: string | null;
  eventId: string;
  occurredAt?: string;
}) {
  if (input.routeSource !== "whatsapp" || input.source !== "whatsapp" || input.direction !== "in") return null;
  if (!bool(input.payload.providerEntryFlowHandled ?? input.payload.provider_entry_flow_handled)) return null;
  if (clean(first(input.payload.entryFlowProvider, input.payload.entry_flow_provider)).toLowerCase() !== "mersal") return null;
  if (clean(first(input.payload.crmNoSelectionFallbackPolicy, input.payload.crm_no_selection_fallback_policy)) !== "finance_after_second_inbound") return null;
  if (input.knownService || input.explicitServiceSelection) return null;

  const sql = getSql();
  const [pending] = await sql<any[]>`
    select c.id::text,c.contact_id::text,c.classification_state,c.service_request_id::text,
      c.assigned_to::text as conversation_assigned_to,
      l.assigned_to::text as lead_assigned_to,
      exists(
        select 1 from crm.service_requests r
        where r.contact_id=c.contact_id and r.request_state='open'
      ) as has_open_request,
      exists(
        select 1 from crm.messages m
        where m.conversation_id=c.id and m.direction='in' and m.sender_type='customer'
          and m.id<>${input.messageId}::uuid
          and m.created_at>coalesce(c.closed_at,'epoch'::timestamptz)
      ) as has_previous_customer_message,
      exists(
        select 1 from crm.automation_sessions s
        where s.conversation_id=c.id and s.selected_choice_id is not null
          and s.started_at>coalesce(c.closed_at,'epoch'::timestamptz)
      ) as has_automation_selected_choice
    from crm.conversations c
    left join crm.leads l on l.id=c.lead_id and l.is_deleted=false
    where c.id=${input.conversationId}::uuid limit 1
  `;
  if (!pending || !["new", "awaiting_service"].includes(clean(pending.classification_state))) return null;
  if (!pending.has_previous_customer_message || pending.has_open_request || pending.service_request_id || pending.has_automation_selected_choice) return null;
  const previous = pending.contact_id ? await findLatestServiceRequest(pending.contact_id, sql) : null;
  const returning = Boolean(previous && canStartNewServiceRequest(previous, input.occurredAt));
  if (previous && !returning) return null;
  if (!returning && (pending.conversation_assigned_to || pending.lead_assigned_to || input.existingLeadAssignedTo)) return null;

  const classified = await classifyConversationService({
    conversationId: input.conversationId,
    serviceKey: "finance",
    sourceCode: "whatsapp",
    classificationMethod: "mersal_no_selection_default",
    eventKey: `mersal:no-selection:${input.eventId}`,
    eventOccurredAt: input.occurredAt,
    skipAutomaticTemplate: true,
    assignPrimary: true,
    assignCallCenter: true,
    requirePrimaryAssignment: true,
  });
  // Concurrent explicit choices always take priority; the lifecycle preserves
  // an existing service because our method is deliberately non-explicit.
  if (clean(classified.request?.service_key) !== "finance") return null;
  if (!classified.request?.assigned_to) {
    throw new Error("Mersal finance fallback could not assign an eligible CRM salesperson");
  }
  // The unanswered entry-menu session must not keep asking for a department
  // after the CRM has already assigned the customer to a finance agent.
  await sql`
    update crm.automation_sessions
    set status='completed',completed_at=now(),last_activity_at=now(),
      metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object('completionReason','mersal_no_selection_finance_fallback')
    where conversation_id=${input.conversationId}::uuid
      and status='awaiting_choice' and selected_choice_id is null
  `.catch((error: any) => console.error("Unable to close Mersal unanswered automation session", error));
  return classified;
}

async function claimLatestServiceSelection(input: {
  conversationId: string;
  eventKey: string;
  occurredAt: string;
  serviceKey: string;
}) {
  const sql = getSql();
  const rows = await sql<any[]>`
    insert into crm.service_selection_state(conversation_id,last_event_key,last_event_at,service_key)
    values(${input.conversationId}::uuid,${input.eventKey},${input.occurredAt}::timestamptz,${input.serviceKey})
    on conflict(conversation_id) do update set
      last_event_key=excluded.last_event_key,last_event_at=excluded.last_event_at,
      service_key=excluded.service_key,updated_at=now()
    where excluded.last_event_at > crm.service_selection_state.last_event_at
       or (excluded.last_event_at = crm.service_selection_state.last_event_at
           and excluded.last_event_key = crm.service_selection_state.last_event_key)
    returning conversation_id::text,last_event_key,last_event_at,service_key
  `;
  return Boolean(rows[0]);
}

export async function processIntegrationEvent(routeSource: string, eventId: string, payload: any) {
  if (isLeadImportEvent(routeSource, payload)) {
    // All integration results share the same routing-diagnostics contract.
    // Imported leads never use the Mersal second-message fallback, so report null
    // without changing the lead-import pipeline or its assignment behavior.
    const imported = await processLeadImportEvent(routeSource, eventId, payload);
    return { ...imported, defaultFinanceFallback: null };
  }

  const sql = getSql();
  const source = routeSourceCode(routeSource, payload);
  const identity = identityData(source, payload);
  if (source === "facebook") {
    if (!identity.pageId) throw new Error("Facebook Page ID is required");
    if (!identity.facebookPsid) throw new Error("Facebook PSID is required; ManyChat Contact ID cannot be used as PSID");
    if (!identity.conversationExternalId) throw new Error("Canonical Facebook conversation ID could not be created");
    if (isExplicitServiceSelection(payload) && !identity.manychatContactId) {
      throw new Error("ManyChat Contact ID is required as an alias for Facebook service selection");
    }
  }
  const media = mediaData(payload);
  const text = messageBody(payload, media);
  const waMessage = whatsappMessage(payload);
  const isWhatsappCustomerMessage = source === "whatsapp" && Boolean(waMessage?.from) && Boolean(waMessage?.id || text || media.hasAttachment);
  const declaredDirection = first(payload.direction, payload.messageDirection, payload.message_direction, "in").toLowerCase();
  const direction = isWhatsappCustomerMessage ? "in" : (declaredDirection === "out" ? "out" : "in");
  const senderType = direction === "in" ? "customer" : first(payload.senderType, payload.sender_type, "system");
  const rawProviderMessageId = first(
    payload.providerOriginalMessageId, payload.provider_original_message_id,
    payload.providerMessageId, payload.provider_message_id,
    payload.messageId, payload.message_id, payload.mid, whatsappMessage(payload)?.id, eventId,
  );
  let providerMessageId = first(payload.providerMessageId, payload.provider_message_id, payload.messageId, payload.message_id, payload.mid, whatsappMessage(payload)?.id, eventId);
  const socialReference = socialReferenceData(payload);
  const occurredAt = dateValue(payload);
  const inboundFingerprint = inboundMessageFingerprint({
    source,
    rawProviderMessageId,
    occurredAt,
    direction,
    body: text,
    messageType: media.hasAttachment ? media.type : first(payload.messageType, payload.message_type, "text"),
    attachmentType: media.type,
    fileName: media.fileName,
    storageKey: media.storageKey,
  });

  let linkedSocialConversation: any = null;
  if (["facebook", "instagram"].includes(source)) {
    const correlationIds = [...new Set([
      socialReference.replyToProviderMessageId,
      direction === "out" ? providerMessageId : "",
    ].map(clean).filter(Boolean))];

    if (correlationIds.length) {
      [linkedSocialConversation] = await sql<any[]>`
        select c.*,c.id::text,c.lead_id::text,c.contact_id::text,c.service_request_id::text
        from crm.messages m
        join crm.conversations c on c.id=m.conversation_id
        where c.channel_code=${source}
          and m.provider_message_id=any(${correlationIds}::text[])
        order by m.created_at desc
        limit 1
      `;
    }

    if (!linkedSocialConversation && socialReference.commentId) {
      [linkedSocialConversation] = await sql<any[]>`
        select c.*,c.id::text,c.lead_id::text,c.contact_id::text,c.service_request_id::text
        from crm.conversations c
        where c.channel_code=${source}
          and c.metadata->>'origin'='post_engagement'
          and c.metadata->>'commentId'=${socialReference.commentId}
          and (${identity.pageId || null}::text is null or c.page_id is null or c.page_id=${identity.pageId || null})
        order by c.updated_at desc
        limit 1
      `;
    }

    if (!linkedSocialConversation) {
      const socialAliases = [...new Set([socialReference.socialActorId, ...identity.aliases].map(clean).filter(Boolean))];
      if (socialAliases.length) {
        [linkedSocialConversation] = await sql<any[]>`
          select c.*,c.id::text,c.lead_id::text,c.contact_id::text,c.service_request_id::text
          from crm.conversations c
          where c.channel_code=${source}
            and c.metadata->>'origin'='post_engagement'
            and coalesce(c.metadata->>'socialActorId','')=any(${socialAliases}::text[])
            and (${identity.pageId || null}::text is null or c.page_id is null or c.page_id=${identity.pageId || null})
          order by c.updated_at desc
          limit 1
        `;
      }
    }
  }

  let linkedAliases: string[] = identity.aliases.map((value: unknown) => clean(value)).filter((value: string) => Boolean(value));
  if (linkedSocialConversation?.contact_id) {
    const rows = await sql<any[]>`
      select external_id,participant_id from crm.contact_identities
      where contact_id=${linkedSocialConversation.contact_id}::uuid and channel_code=${source}
    `;
    linkedAliases = Array.from(new Set<string>([
      ...linkedAliases,
      socialReference.socialActorId,
      clean(linkedSocialConversation?.metadata?.socialActorId),
      ...rows.flatMap((row: any) => [row.external_id, row.participant_id]),
    ].map((value: unknown) => clean(value)).filter((value: string) => Boolean(value))));
  }

  const messagingIdentityMetadata = {
    routeSource,
    lastEventId: eventId,
    identityAliases: linkedAliases,
    facebookPsid: identity.facebookPsid || null,
    instagramScopedId: identity.instagramScopedId || null,
    manychatContactId: identity.manychatContactId || null,
    messagingParticipantId: identity.participant || null,
    messagingReady: Boolean(identity.participant),
    messagingStatus: identity.participant ? "ready" : "identity_pending",
    linkedFromSocialEngagement: Boolean(linkedSocialConversation),
  };

  const { contact } = await ensureContactIdentity({
    channelCode: source,
    externalId: identity.externalId,
    participantId: identity.participant,
    participantIdMode: ["facebook", "instagram"].includes(source) ? "explicit" : "default",
    pageId: identity.pageId,
    phone: identity.phone,
    displayName: identity.displayName,
    aliases: linkedAliases,
    metadata: messagingIdentityMetadata,
  });
  let openRequest = await findOpenServiceRequest(contact.id);
  let matchedLead: any = await syncCapturedLeadData(sql, contact.id, payload, identity);
  if (["facebook", "instagram"].includes(source) && identity.participant) {
    await sql`
      update crm.leads set
        extra_data=coalesce(extra_data,'{}'::jsonb)||${sql.json({
          messagingParticipantId: identity.participant,
          facebookPsid: identity.facebookPsid || null,
          instagramScopedId: identity.instagramScopedId || null,
          manychatContactId: identity.manychatContactId || null,
          messagingReady: true,
          messagingStatus: "ready",
        })}::jsonb,
        updated_at=now()
      where contact_id=${contact.id}::uuid and is_deleted=false
    `;
  }

  // Mersal currently sends the WhatsApp phone number in conversationId. That value
  // identifies the provider contact, not necessarily the PostgreSQL conversation UUID.
  // Resolve the CRM lead and its existing conversation first so inbound replies stay in
  // the same dashboard chat. The provider conversationId remains a final fallback only.
  if (source === "whatsapp" && identity.phoneNormalized) {
    [matchedLead] = await sql<any[]>`
      select l.*,l.id::text,l.contact_id::text,l.current_request_id::text
      from crm.leads l
      where l.is_deleted=false
        and right(regexp_replace(coalesce(l.phone_normalized,l.phone,''),'\\D','','g'),9)=right(${identity.phoneNormalized},9)
      order by
        (l.current_request_id is not null) desc,
        exists(
          select 1 from crm.conversations c
          where c.lead_id=l.id and c.channel_code in ('whatsapp','mersal')
        ) desc,
        l.updated_at desc,
        l.created_at desc
      limit 1
    `;

    if (matchedLead && (!openRequest || openRequest.lead_id !== matchedLead.id)) {
      const [leadRequest] = await sql<any[]>`
        select r.*,r.id::text,r.contact_id::text,r.lead_id::text,r.conversation_id::text,
          r.assigned_to::text,r.call_center_assigned_to::text,
          sales.full_name as assigned_name,cc.full_name as call_center_name
        from crm.service_requests r
        left join core.users sales on sales.id=r.assigned_to
        left join core.users cc on cc.id=r.call_center_assigned_to
        where r.lead_id=${matchedLead.id}::uuid and r.request_state='open'
        order by r.opened_at desc limit 1
      `;
      openRequest = leadRequest || null;
    }
  }

  let conversation: any = null;

  if (linkedSocialConversation?.id && source !== "whatsapp") {
    [conversation] = await sql<any[]>`
      select *,id::text,lead_id::text,contact_id::text,service_request_id::text
      from crm.conversations where id=${linkedSocialConversation.id}::uuid limit 1
    `;
  }

  if (source === "whatsapp" && openRequest?.conversation_id) {
    [conversation] = await sql<any[]>`
      select *,id::text,lead_id::text,contact_id::text,service_request_id::text
      from crm.conversations
      where id=${openRequest.conversation_id}::uuid and channel_code in ('whatsapp','mersal')
      limit 1
    `;
  }

  if (!conversation && source === "whatsapp" && (matchedLead?.id || openRequest?.lead_id)) {
    const resolvedLeadId = matchedLead?.id || openRequest?.lead_id;
    [conversation] = await sql<any[]>`
      select *,id::text,lead_id::text,contact_id::text,service_request_id::text
      from crm.conversations
      where lead_id=${resolvedLeadId}::uuid and channel_code in ('whatsapp','mersal')
      order by last_message_at desc nulls last,updated_at desc limit 1
    `;
  }

  if (!conversation && source === "whatsapp" && identity.phoneNormalized) {
    [conversation] = await sql<any[]>`
      select c.*,c.id::text,c.lead_id::text,c.contact_id::text,c.service_request_id::text
      from crm.conversations c
      join crm.leads l on l.id=c.lead_id
      where c.channel_code in ('whatsapp','mersal')
        and right(regexp_replace(coalesce(l.phone_normalized,l.phone,''),'\\D','','g'),9)=right(${identity.phoneNormalized},9)
      order by c.last_message_at desc nulls last,c.updated_at desc limit 1
    `;
  }

  if (!conversation && source === "whatsapp") {
    [conversation] = await sql<any[]>`
      select *,id::text,lead_id::text,contact_id::text,service_request_id::text
      from crm.conversations
      where contact_id=${contact.id}::uuid and channel_code in ('whatsapp','mersal')
      order by last_message_at desc nulls last,updated_at desc limit 1
    `;
  }

  if (!conversation && source !== "whatsapp") {
    [conversation] = await sql<any[]>`
      select *,id::text,lead_id::text,contact_id::text,service_request_id::text
      from crm.conversations
      where contact_id=${contact.id}::uuid and channel_code=${source}
        and (${identity.pageId || null}::text is null or page_id is null or page_id=${identity.pageId || null})
      order by
        (service_request_id is not null) desc,
        (lead_id is not null) desc,
        (legacy_id=${identity.conversationExternalId}) desc,
        last_message_at desc nulls last,updated_at desc
      limit 1
    `;
  }

  if (!conversation) {
    [conversation] = await sql<any[]>`
      select *,id::text,lead_id::text,contact_id::text,service_request_id::text
      from crm.conversations where legacy_id=${identity.conversationExternalId} limit 1
    `;
  }

  let existingMessage: any = null;
  if (conversation) {
    [existingMessage] = await sql<any[]>`
      select *,id::text,conversation_id::text from crm.messages
      where conversation_id=${conversation.id}::uuid
        and (provider_message_id=${providerMessageId} or coalesce(metadata->>'inboundFingerprint','')=${inboundFingerprint})
      limit 1
    `;

    if (existingMessage) {
      const existingFingerprint = clean(existingMessage.metadata?.inboundFingerprint) || inboundMessageFingerprint({
        source: existingMessage.metadata?.source || source,
        rawProviderMessageId: existingMessage.metadata?.rawProviderMessageId || existingMessage.provider_message_id || rawProviderMessageId,
        occurredAt: existingMessage.created_at,
        direction: existingMessage.direction,
        body: existingMessage.body,
        messageType: existingMessage.message_type,
        attachmentType: existingMessage.attachment_type,
        fileName: existingMessage.file_name,
        storageKey: existingMessage.storage_key,
      });

      if (existingFingerprint !== inboundFingerprint) {
        providerMessageId = `${providerMessageId}:${inboundFingerprint.slice(0, 16)}`;
        [existingMessage] = await sql<any[]>`
          select *,id::text,conversation_id::text from crm.messages
          where conversation_id=${conversation.id}::uuid
            and (provider_message_id=${providerMessageId} or coalesce(metadata->>'inboundFingerprint','')=${inboundFingerprint})
          limit 1
        `;
      }
    }
  }

  if (!conversation) {
    [conversation] = await sql<any[]>`
      insert into crm.conversations(
        legacy_id,lead_id,contact_id,service_request_id,channel_code,customer_name,participant_id,status,preview_text,unread_count,last_message_at,
        service_key,department_code,branch_code,assigned_to,call_center_assigned_to,provider,page_id,classification_state,last_customer_message_at,metadata
      ) values(
        ${identity.conversationExternalId},${openRequest?.lead_id || matchedLead?.id || null}::uuid,${contact.id}::uuid,${openRequest?.id || null}::uuid,${source},${identity.displayName},${identity.participant || identity.externalId},'open',
        ${text || null},0,${occurredAt}::timestamptz,${openRequest?.service_key || null},${openRequest?.department_code || null},${openRequest?.branch_code || null},
        ${openRequest?.assigned_to || null}::uuid,${openRequest?.call_center_assigned_to || null}::uuid,${first(payload.provider, routeSource)},${identity.pageId || null},
        ${openRequest ? 'classified' : 'new'},${direction === "in" ? occurredAt : null}::timestamptz,${sql.json({ ...messagingIdentityMetadata, providerConversationId: identity.conversationExternalId, commentId: socialReference.commentId || undefined, replyToProviderMessageId: socialReference.replyToProviderMessageId || undefined })}
      ) returning *,id::text,lead_id::text,contact_id::text,service_request_id::text
    `;
  } else if (!existingMessage) {
    [conversation] = await sql<any[]>`
      update crm.conversations set
        contact_id=${contact.id}::uuid,
        lead_id=coalesce(${openRequest?.lead_id || matchedLead?.id || null}::uuid,lead_id),
        service_request_id=coalesce(${openRequest?.id || null}::uuid,service_request_id),
        customer_name=case when coalesce(metadata->>'automationCustomerNameLocked','false')='true' then customer_name else coalesce(nullif(${identity.displayName},''),customer_name) end,
        participant_id=case
          when lower(coalesce(${first(payload.provider, payload.providerName, payload.provider_name, routeSource)},'')) in ('meta','facebook_graph') then coalesce(nullif(${identity.participant || identity.externalId},''),participant_id)
          else coalesce(nullif(participant_id,''),nullif(${identity.participant || identity.externalId},''))
        end,
        preview_text=coalesce(nullif(${text},''),preview_text),
        unread_count=unread_count,
        last_message_at=greatest(coalesce(last_message_at,'epoch'),${occurredAt}::timestamptz),
        service_key=coalesce(${openRequest?.service_key || null},service_key),
        department_code=coalesce(${openRequest?.department_code || null},department_code),
        branch_code=coalesce(${openRequest?.branch_code || null},branch_code),
        assigned_to=coalesce(${openRequest?.assigned_to || null}::uuid,assigned_to),
        call_center_assigned_to=coalesce(${openRequest?.call_center_assigned_to || null}::uuid,call_center_assigned_to),
        provider=coalesce(nullif(${first(payload.provider, routeSource)},''),provider),
        classification_state=case when ${Boolean(openRequest)} then 'classified' when classification_state='closed' and ${direction === "in"} and ${occurredAt}::timestamptz>coalesce(closed_at,'epoch'::timestamptz) then 'new' else classification_state end,
        last_customer_message_at=case when ${direction === "in"} then ${occurredAt}::timestamptz else last_customer_message_at end,
        last_human_reply_at=case when ${direction === "out" && senderType === "human"} then ${occurredAt}::timestamptz else last_human_reply_at end,
        metadata=coalesce(metadata,'{}'::jsonb)||${sql.json({ ...messagingIdentityMetadata, providerConversationId: identity.conversationExternalId, commentId: socialReference.commentId || undefined, replyToProviderMessageId: socialReference.replyToProviderMessageId || undefined })}::jsonb,
        updated_at=now()
      where id=${conversation.id}::uuid
      returning *,id::text,lead_id::text,contact_id::text,service_request_id::text
    `;
  }

  let message: any = existingMessage;
  if (existingMessage) {
    if (direction === "in") {
      [message] = await sql<any[]>`
        update crm.messages
        set direction='in',provider_status='received',sender_type='customer',
            metadata=coalesce(metadata,'{}'::jsonb)||${sql.json({ inboundFingerprint, rawProviderMessageId, replyToProviderMessageId: socialReference.replyToProviderMessageId || null })}::jsonb
        where id=${existingMessage.id}::uuid
        returning *,id::text,conversation_id::text
      `;
    }
  } else {
    [message] = await sql<any[]>`
      insert into crm.messages(
        conversation_id,legacy_id,direction,message_type,body,attachment_url,attachment_type,file_name,mime_type,file_size,storage_key,media_status,is_sensitive,
        provider_status,provider_message_id,sender_type,caption,created_at,metadata
      ) values(
        ${conversation.id}::uuid,${providerMessageId},${direction},${media.hasAttachment ? media.type : first(payload.messageType, payload.message_type, "text")},${text || null},
        ${media.storageKey ? null : media.url || null},${media.type || null},${media.fileName || null},${media.mimeType || null},${media.fileSize},${media.storageKey || null},${media.hasAttachment ? 'ready' : null},${media.isSensitive},
        ${direction === "in" ? 'received' : 'sent'},${providerMessageId},${senderType},${media.caption || null},${occurredAt}::timestamptz,${sql.json({ source, routeSource, eventId, mediaId: media.mediaId || null, inboundFingerprint, rawProviderMessageId, replyToProviderMessageId: socialReference.replyToProviderMessageId || null, commentId: socialReference.commentId || null })}
      ) returning *,id::text,conversation_id::text
    `;

    if (media.storageKey) {
      await sql`
        insert into crm.media_assets(conversation_id,message_id,storage_key,original_name,media_type,mime_type,file_size,is_sensitive,status,metadata)
        values(${conversation.id}::uuid,${message.id}::uuid,${media.storageKey},${media.fileName || null},${media.type || 'document'},${media.mimeType || null},${media.fileSize},${media.isSensitive},'ready',${sql.json({ source, eventId })})
        on conflict(storage_key) do update set
          conversation_id=excluded.conversation_id,message_id=excluded.message_id,original_name=coalesce(excluded.original_name,crm.media_assets.original_name),
          media_type=excluded.media_type,mime_type=coalesce(excluded.mime_type,crm.media_assets.mime_type),file_size=coalesce(excluded.file_size,crm.media_assets.file_size),
          is_sensitive=excluded.is_sensitive,status='ready',updated_at=now()
      `;
    }
  }

  const knownService = trustedKnownService(routeSource, payload);
  const explicitServiceSelection = isExplicitServiceSelection(payload);

  // Start the timeout only on a genuinely new Mersal customer message without
  // a service choice, and only for an intake that has no CRM customer/request.
  // The persisted marker lets the existing inbox assignment cron handle silence
  // even if the customer never sends a second message. No historical backfill.
  if (!existingMessage && direction === "in" && routeSource === "whatsapp" && source === "whatsapp"
    && clean(first(payload.entryFlowProvider, payload.entry_flow_provider)).toLowerCase() === "mersal"
    && bool(payload.providerEntryFlowHandled ?? payload.provider_entry_flow_handled)
    && !knownService && !explicitServiceSelection && !matchedLead && !openRequest) {
    await sql`
      update crm.conversations c
      set metadata=coalesce(c.metadata,'{}'::jsonb)||jsonb_build_object('mersalNoSelectionPendingAt',now())
      where c.id=${conversation.id}::uuid
        and c.assigned_to is null and c.lead_id is null and c.service_request_id is null
        and c.classification_state in ('new','awaiting_service') and coalesce(c.status,'open')<>'closed'
        and c.metadata->>'mersalNoSelectionPendingAt' is null
        and not exists(select 1 from crm.leads l where l.contact_id=c.contact_id and l.is_deleted=false)
        and not exists(select 1 from crm.service_requests r where r.contact_id=c.contact_id)
        and not exists(select 1 from crm.service_selection_state ss where ss.conversation_id=c.id)
    `;
  }

  const serviceSelectionOccurredAt = dateValue({
    timestamp: payload.eventOccurredAt ?? payload.event_occurred_at ?? payload.selectionOccurredAt ?? payload.selection_occurred_at ?? occurredAt,
  });
  let createdByKnownSource = false;
  let automaticTemplate: any = null;
  const selectionAccepted = knownService && explicitServiceSelection
    ? await claimLatestServiceSelection({ conversationId: conversation.id, eventKey: eventId, occurredAt: serviceSelectionOccurredAt, serviceKey: knownService })
    : true;
  if (direction === "in" && knownService && selectionAccepted && (!openRequest || explicitServiceSelection)) {
    const classified = await classifyConversationService({
      conversationId: conversation.id,
      serviceKey: knownService,
      sourceCode: source,
      classificationMethod: explicitServiceSelection ? "customer_service_selection" : "source_mapping",
      eventKey: eventId,
      eventOccurredAt: serviceSelectionOccurredAt,
    });
    openRequest = classified.request;
    createdByKnownSource = classified.reused !== true;
    [conversation] = await sql<any[]>`select *,id::text,lead_id::text,contact_id::text,service_request_id::text from crm.conversations where id=${conversation.id}::uuid`;
    matchedLead = await syncCapturedLeadData(sql, contact.id, payload, identity) || matchedLead;
    automaticTemplate = classified.automaticTemplate || null;
  }

  if (direction === "in") {
    const unreadLeadId = conversation.lead_id || matchedLead?.id || openRequest?.lead_id || null;
    if (unreadLeadId) {
      await markCrmLeadUnread(sql, {
        leadId: unreadLeadId,
        conversationId: conversation.id,
        createdAt: occurredAt,
        messageId: providerMessageId,
        messageKey: inboundFingerprint,
        messagePath: "",
      });
    } else {
      await sql`
        update crm.conversations set
          unread_count=case when coalesce(metadata->>'lastUnreadMessageKey','')=${inboundFingerprint} then greatest(1,unread_count) else unread_count+1 end,
          metadata=jsonb_set(coalesce(metadata,'{}'::jsonb),'{lastUnreadMessageKey}',to_jsonb(${inboundFingerprint}::text),true),
          updated_at=now()
        where id=${conversation.id}::uuid
      `;
    }
  }

  // The inbound message is already persisted at this point. Customer-flow automation
  // and unrelated delayed background jobs are independent secondary effects.
  let automation: any = null;
  const automationErrors: string[] = [];
  if (direction === "in") {
    try {
      automation = await handleAutomationInbound({
        eventKey: `${source}:${eventId}:customer-flow`,
        providerMessageId,
        conversationId: conversation.id,
        contactId: contact.id,
        platformCode: source,
        workerCode: first(payload.workerCode, payload.worker_code, payload.providerName, payload.provider_name, payload.provider),
        messageText: text,
        payloadValue: first(
          payload.payload,
          payload.buttonPayload,
          payload.button_payload,
          payload.quickReplyPayload,
          payload.quick_reply_payload,
          whatsappMessage(payload)?.interactive?.button_reply?.id,
          whatsappMessage(payload)?.interactive?.list_reply?.id,
        ),
        messageType: media.hasAttachment ? media.type : first(payload.messageType, payload.message_type, "text"),
        occurredAt,
      });
    } catch (error: any) {
      const errorMessage = error?.message || String(error);
      automationErrors.push(`customer-flow: ${errorMessage}`);
      console.error("Inbound message persisted; customer automation failed", { routeSource, eventId, conversationId: conversation.id, messageId: message.id, error: errorMessage });
    }
  }
  // Do not let a second free-form Mersal message remain in Unclassified.
  // This runs after customer automation so genuine CRM choice replies win.
  const defaultFinanceFallback = direction === "in"
    ? await applyMersalNoSelectionFinanceFallback({
        routeSource,
        source,
        direction,
        payload,
        knownService,
        explicitServiceSelection,
        conversationId: conversation.id,
        messageId: message.id,
        existingLeadAssignedTo: matchedLead?.assigned_to || null,
        eventId,
        occurredAt,
      })
    : null;
  if (defaultFinanceFallback) {
    openRequest = defaultFinanceFallback.request;
    createdByKnownSource = createdByKnownSource || defaultFinanceFallback.reused !== true;
    [conversation] = await sql<any[]>`
      select *,id::text,lead_id::text,contact_id::text,service_request_id::text,
        assigned_to::text,call_center_assigned_to::text
      from crm.conversations where id=${conversation.id}::uuid
    `;
  }

  try {
    await publishBackgroundEvent({
      eventKey: `${source}:${eventId}:background`,
      eventType: direction === "in" ? "message.received" : "message.sent",
      source,
      contactId: contact.id,
      conversationId: conversation.id,
      serviceRequestId: conversation.service_request_id || openRequest?.id || null,
      leadId: conversation.lead_id || openRequest?.lead_id || null,
      payload: { ...payload, direction, senderType, text, messageId: message.id, providerMessageId, createdAt: occurredAt, hasAttachment: media.hasAttachment, mediaType: media.type },
      actor: null,
    });
  } catch (error: any) {
    const errorMessage = error?.message || String(error);
    automationErrors.push(`background: ${errorMessage}`);
    console.error("Inbound message persisted; background job side effect failed", { routeSource, eventId, conversationId: conversation.id, messageId: message.id, error: errorMessage });
  }
  const automationError = automationErrors.join(" | ");

  await sql`
    update integrations.inbound_events
    set status='processed',processed_at=now(),error_message=${automationError ? `automation: ${automationError}` : null}
    where source=${routeSource} and event_key=${eventId}
  `;
  return {
    lead: (conversation.lead_id || matchedLead?.id || openRequest?.lead_id) ? { id: conversation.lead_id || matchedLead?.id || openRequest?.lead_id } : null,
    conversation,
    message,
    createLead: createdByKnownSource,
    contact,
    automation,
    automationError: automationError || null,
    automaticTemplate,
    serviceSelectionAccepted: explicitServiceSelection ? selectionAccepted : null,
    defaultFinanceFallback: defaultFinanceFallback
      ? { applied: true, serviceKey: "finance", assignedTo: defaultFinanceFallback.request.assigned_to, branchCode: defaultFinanceFallback.request.branch_code }
      : null,
  };
}
