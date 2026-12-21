import type { VercelRequest, VercelResponse } from "@vercel/node";
import { audit, clean, parseBody, requireCrmUser, userScope, currentCrmLeadBranchSql } from "../_crm-utils.js";
import { deliverCrmMessage, renderCrmTemplate } from "../_crm-messaging.js";
import { publishBackgroundEvent } from "../_crm-background-jobs.js";
import { getSql } from "../_db.js";
import { markCrmLeadRead } from "../_crm-unread-state.js";
import { withMessagingWindow, manychatLiveChatUrl } from "../_crm-window.js";

function preferredChannelForLead(lead: any) {
  const value = [lead?.source_code, lead?.source_name, lead?.platform_code].map((item) => clean(item).toLowerCase()).filter(Boolean).join(" ");
  if (value.includes("instagram") || value.includes("انستجرام") || value.includes("انستغرام")) return "instagram";
  if (value.includes("facebook") || value.includes("فيسبوك") || value === "fb") return "facebook";
  if (value.includes("tiktok") || value.includes("تيك توك")) return "tiktok";
  if (value.includes("whatsapp") || value.includes("mersal") || value.includes("واتساب") || value === "wa") return "whatsapp";
  return lead?.phone_normalized || lead?.phone ? "whatsapp" : "";
}

async function ensureSocialEngagementChatMessageForLead(sql: any, lead: any, conversation: any) {
  const extra = lead?.extra_data && typeof lead.extra_data === "object" ? lead.extra_data : {};
  const metadata = conversation?.metadata && typeof conversation.metadata === "object" ? conversation.metadata : {};
  const socialEngagement = extra.socialEngagement === true || metadata.origin === "post_engagement";
  const channel = clean(conversation?.channel_code || lead?.platform_code).toLowerCase();
  if (!socialEngagement || !["facebook", "instagram"].includes(channel) || !conversation?.id) return;

  const engagementType = clean(extra.engagementType || metadata.engagementType).toLowerCase();
  const eventId = clean(extra.latestEngagementId || metadata.commentId);
  if (!eventId || !["comment", "like"].includes(engagementType)) return;

  const body = clean(extra.latestEngagementText || conversation.preview_text)
    || (engagementType === "comment" ? "تعليق على منشور" : "إعجاب على منشور");
  const providerMessageId = `social-engagement:${channel}:${eventId}`;
  const occurredAt = conversation.last_customer_message_at || conversation.last_message_at || lead.updated_at || lead.created_at || new Date().toISOString();
  const inserted = await sql<any[]>`
    insert into crm.messages(
      conversation_id,legacy_id,direction,message_type,body,provider_status,provider_message_id,sender_type,created_at,metadata
    ) values(
      ${conversation.id}::uuid,${providerMessageId},'in',${engagementType === "comment" ? "comment" : "reaction"},${body},'received',${providerMessageId},'customer',${occurredAt}::timestamptz,
      ${sql.json({
        origin: "post_engagement",
        socialEngagement: true,
        engagementType,
        providerEventId: eventId,
        socialActorId: clean(extra.socialActorId || metadata.socialActorId),
        commentId: engagementType === "comment" ? clean(extra.commentId || metadata.commentId || eventId) : null,
        messagingReady: false,
        messagingStatus: engagementType !== "comment" ? "social_only" : "private_reply_available",
      })}
    )
    on conflict(conversation_id,provider_message_id) where provider_message_id is not null do nothing
    returning id::text
  `;
  if (inserted.length) {
    await sql`
      update crm.conversations set
        preview_text=coalesce(nullif(${body},''),preview_text),
        unread_count=greatest(unread_count,1),
        last_message_at=greatest(coalesce(last_message_at,'epoch'),${occurredAt}::timestamptz),
        last_customer_message_at=greatest(coalesce(last_customer_message_at,'epoch'),${occurredAt}::timestamptz),
        updated_at=now()
      where id=${conversation.id}::uuid
    `;
  }
}

async function loadAccessibleLead(sql: any, scope: any, leadId: string) {
  const [lead] = await sql`
    select l.*,l.id::text,l.contact_id::text,l.current_request_id::text,l.assigned_to::text,l.call_center_assigned_to::text,
      exists(select 1 from crm.manual_lead_requests r where r.created_lead_id=l.id) as is_manual_entry
    from crm.leads l
    where l.id=${leadId}::uuid and l.is_deleted=false
      and (
        ${scope.all}::boolean or (${scope.includeAssigned}::boolean and (l.assigned_to=${scope.userId}::uuid or l.call_center_assigned_to=${scope.userId}::uuid))
        or (l.department_code=any(${scope.departmentCodes}::text[]) and (not ${scope.branchRestricted}::boolean or ${currentCrmLeadBranchSql(sql)}=any(${scope.branchCodes}::text[])))
      )
    limit 1
  `;
  return lead || null;
}

async function ensureConversationForLead(sql: any, lead: any) {
  const preferredChannel = preferredChannelForLead(lead);
  let [conversation] = await sql`
    select c.*,c.id::text,c.lead_id::text,c.contact_id::text,c.service_request_id::text
    from crm.conversations c
    where c.lead_id=${lead.id}::uuid
      or (${lead.contact_id || null}::uuid is not null and c.contact_id=${lead.contact_id || null}::uuid)
    order by
      (${preferredChannel || null}::text is not null and c.channel_code=${preferredChannel || null}) desc,
      (${lead.current_request_id || null}::uuid is not null and c.service_request_id=${lead.current_request_id || null}::uuid) desc,
      (c.lead_id=${lead.id}::uuid) desc,
      c.last_message_at desc nulls last,c.updated_at desc
    limit 1
  `;

  if (conversation) {
    [conversation] = await sql`
      update crm.conversations set
        lead_id=${lead.id}::uuid,
        contact_id=coalesce(${lead.contact_id || null}::uuid,contact_id),
        service_request_id=coalesce(${lead.current_request_id || null}::uuid,service_request_id),
        customer_name=coalesce(nullif(${lead.customer_name || ""},''),customer_name),
        service_key=coalesce(nullif(${lead.service_key || ""},''),service_key),
        department_code=coalesce(nullif(${lead.department_code || ""},''),department_code),
        branch_code=coalesce(nullif(${lead.branch_code || ""},''),branch_code),
        assigned_to=${lead.assigned_to || null}::uuid,
        call_center_assigned_to=${lead.call_center_assigned_to || null}::uuid,
        classification_state=case when ${Boolean(lead.current_request_id)} then 'classified' else classification_state end,
        updated_at=now()
      where id=${conversation.id}::uuid
      returning *,id::text,lead_id::text,contact_id::text,service_request_id::text
    `;
    if (lead.current_request_id) await sql`update crm.service_requests set conversation_id=${conversation.id}::uuid,lead_id=${lead.id}::uuid,updated_at=now() where id=${lead.current_request_id}::uuid`;
    await ensureSocialEngagementChatMessageForLead(sql, lead, conversation);
    return conversation;
  }

  let identity: any = null;
  if (lead.contact_id) {
    [identity] = await sql`
      select *,id::text,contact_id::text from crm.contact_identities
      where contact_id=${lead.contact_id}::uuid and channel_code<>'crm_manual'
      order by (${preferredChannel || null}::text is not null and channel_code=${preferredChannel || null}) desc,updated_at desc
      limit 1
    `;
  }

  const identityChannel = clean(identity?.channel_code).toLowerCase();
  const channelCode = ["facebook","instagram","tiktok","whatsapp","mersal"].includes(identityChannel)
    ? (identityChannel === "mersal" ? "whatsapp" : identityChannel)
    : preferredChannel;

  if (identity && channelCode) {
    const identityMetadata = identity?.metadata && typeof identity.metadata === "object" ? identity.metadata : {};
    const provisionalSocialIdentity = clean(identityMetadata.origin) === "post_engagement" && !clean(identity.participant_id);
    const participantId = provisionalSocialIdentity ? "" : clean(identity.participant_id || identity.external_id);
    const externalId = clean(identity.external_id || participantId);
    const pageId = clean(identity.page_id);
    if (externalId && (participantId || provisionalSocialIdentity)) {
      const legacyId = provisionalSocialIdentity
        ? `post-engagement:${channelCode}:${pageId || "default"}:${externalId}`
        : channelCode === "whatsapp"
          ? externalId
          : `${channelCode}:${pageId || "default"}:${externalId}`;
      const socialPreview = provisionalSocialIdentity
        ? clean(lead?.extra_data?.latestEngagementText) || (clean(identityMetadata.engagementType) === "comment" ? "تعليق على منشور" : "إعجاب على منشور")
        : "";
      [conversation] = await sql`
        insert into crm.conversations(
          legacy_id,lead_id,contact_id,service_request_id,channel_code,customer_name,participant_id,status,preview_text,unread_count,
          service_key,department_code,branch_code,assigned_to,call_center_assigned_to,provider,page_id,classification_state,metadata,last_message_at,last_customer_message_at
        ) values(
          ${legacyId},${lead.id}::uuid,${lead.contact_id || null}::uuid,${lead.current_request_id || null}::uuid,${channelCode},${lead.customer_name || identity.display_name || "عميل"},${participantId || null},'open',
          ${socialPreview || null},${provisionalSocialIdentity ? 1 : 0},${lead.service_key || null},${lead.department_code || null},${lead.branch_code || null},${lead.assigned_to || null}::uuid,${lead.call_center_assigned_to || null}::uuid,
          ${channelCode},${pageId || null},${lead.current_request_id ? "classified" : "new"},${sql.json({ ...identityMetadata, autoCreatedFromContactIdentity: true, identityId: identity.id, sourceCode: lead.source_code, sourceName: lead.source_name })},
          ${provisionalSocialIdentity ? (lead.updated_at || lead.created_at || null) : null}::timestamptz,${provisionalSocialIdentity ? (lead.updated_at || lead.created_at || null) : null}::timestamptz
        )
        on conflict (legacy_id) do update set
          lead_id=excluded.lead_id,contact_id=coalesce(excluded.contact_id,crm.conversations.contact_id),service_request_id=coalesce(excluded.service_request_id,crm.conversations.service_request_id),
          customer_name=excluded.customer_name,participant_id=coalesce(excluded.participant_id,crm.conversations.participant_id),preview_text=coalesce(excluded.preview_text,crm.conversations.preview_text),
          unread_count=greatest(crm.conversations.unread_count,excluded.unread_count),service_key=coalesce(excluded.service_key,crm.conversations.service_key),
          department_code=coalesce(excluded.department_code,crm.conversations.department_code),branch_code=coalesce(excluded.branch_code,crm.conversations.branch_code),
          assigned_to=excluded.assigned_to,call_center_assigned_to=excluded.call_center_assigned_to,page_id=coalesce(excluded.page_id,crm.conversations.page_id),
          metadata=coalesce(crm.conversations.metadata,'{}'::jsonb)||excluded.metadata,
          classification_state=case when excluded.service_request_id is not null then 'classified' else crm.conversations.classification_state end,updated_at=now()
        returning *,id::text,lead_id::text,contact_id::text,service_request_id::text
      `;
      await ensureSocialEngagementChatMessageForLead(sql, lead, conversation);
    }
  }

  if (!conversation && (lead.phone_normalized || lead.phone)) {
    const legacyId = `crm-manual:${lead.id}`;
    [conversation] = await sql`
      insert into crm.conversations(
        legacy_id,lead_id,contact_id,service_request_id,channel_code,customer_name,participant_id,assigned_to,call_center_assigned_to,
        service_key,department_code,branch_code,classification_state,metadata,last_message_at
      ) values (
        ${legacyId},${lead.id}::uuid,${lead.contact_id || null}::uuid,${lead.current_request_id || null}::uuid,'whatsapp',${lead.customer_name || "عميل"},${lead.phone_normalized || lead.phone},
        ${lead.assigned_to || null}::uuid,${lead.call_center_assigned_to || null}::uuid,${lead.service_key || null},${lead.department_code || null},${lead.branch_code || null},
        ${lead.current_request_id ? "classified" : "new"},${sql.json({ manualEntry: Boolean(lead.is_manual_entry), sourceCode: lead.source_code, sourceName: lead.source_name, autoCreated: true })},null
      )
      on conflict (legacy_id) do update set
        lead_id=excluded.lead_id,contact_id=coalesce(excluded.contact_id,crm.conversations.contact_id),service_request_id=coalesce(excluded.service_request_id,crm.conversations.service_request_id),
        assigned_to=excluded.assigned_to,call_center_assigned_to=excluded.call_center_assigned_to,customer_name=excluded.customer_name,participant_id=excluded.participant_id,
        service_key=coalesce(excluded.service_key,crm.conversations.service_key),department_code=coalesce(excluded.department_code,crm.conversations.department_code),
        branch_code=coalesce(excluded.branch_code,crm.conversations.branch_code),updated_at=now()
      returning *,id::text,lead_id::text,contact_id::text,service_request_id::text
    `;
  }

  if (conversation && lead.current_request_id) await sql`update crm.service_requests set conversation_id=${conversation.id}::uuid,lead_id=${lead.id}::uuid,updated_at=now() where id=${lead.current_request_id}::uuid`;
  if (conversation) await ensureSocialEngagementChatMessageForLead(sql, lead, conversation);
  return conversation || null;
}

export default async function handler(request: VercelRequest, response: VercelResponse) {
  const user = await requireCrmUser(request, response);
  if (!user) return;
  const sql = getSql();
  const scope = userScope(user);

  if (request.method === "GET") {
    const leadId = clean(request.query.leadId);
    const conversationId = clean(request.query.conversationId);
    const limit = Math.min(300, Math.max(1, Number(request.query.limit || 100)));

    if (conversationId) {
      const [conversation] = await sql<any[]>`
        select c.*, c.id::text, c.lead_id::text,
          l.phone,l.phone_normalized,l.customer_name as lead_customer_name,l.source_code,coalesce(src.name,l.source_name) as source_name,l.platform_code,l.service_key,
          sales.full_name as assigned_name,cc.full_name as call_center_name
        from crm.conversations c
        left join crm.leads l on l.id=c.lead_id
        left join core.sources src on src.code=l.source_code
        left join core.users sales on sales.id=c.assigned_to
        left join core.users cc on cc.id=c.call_center_assigned_to
        where c.id=${conversationId}::uuid
          and (
            ${scope.all}::boolean or (${scope.includeAssigned}::boolean and (c.assigned_to=${scope.userId}::uuid or c.call_center_assigned_to=${scope.userId}::uuid))
            or (l.department_code=any(${scope.departmentCodes}::text[]) and (not ${scope.branchRestricted}::boolean or ${currentCrmLeadBranchSql(sql)}=any(${scope.branchCodes}::text[])))
          )
      `;
      if (!conversation) return response.status(404).json({ ok: false, error: "المحادثة غير موجودة" });
      const messages = await sql<any[]>`
        select m.*, m.id::text, m.conversation_id::text, u.full_name as sent_by_name, a.id::text as media_asset_id
        from crm.messages m left join core.users u on u.id=m.sent_by
        left join crm.media_assets a on a.message_id=m.id
        where m.conversation_id=${conversationId}::uuid
          or (
            -- Messages the team sent through this channel while the customer only had a non-messaging conversation
            -- (e.g. the website-form one) belong to the same chat once the customer replies and a channel conversation exists.
            ${conversation.lead_id ? sql`true` : sql`false`}
            and m.direction='out'
            and m.metadata->>'deliveryRoute'=${clean(conversation.channel_code)}
            and m.conversation_id in (
              select sc.id from crm.conversations sc
              where sc.lead_id=${conversation.lead_id || null}::uuid and sc.id<>${conversationId}::uuid and sc.channel_code<>${clean(conversation.channel_code)}
            )
          )
        order by m.created_at asc limit ${limit}
      `;
      if (conversation.lead_id) await markCrmLeadRead(sql, conversation.lead_id);
      else await sql`update crm.conversations set unread_count=0, updated_at=now() where id=${conversationId}::uuid`;
      let liveChatUrl: string | null = null;
      if (conversation.contact_id && (conversation.channel_code === "facebook" || conversation.channel_code === "instagram")) {
        const [identity] = await sql<any[]>`
          select nullif(ci.metadata->>'manychatContactId','') as manychat_contact_id, ci.participant_id
          from crm.contact_identities ci
          where ci.contact_id=${conversation.contact_id}::uuid and ci.channel_code=${conversation.channel_code}
          order by (coalesce(ci.metadata->>'manychatContactId','')<>'') desc, ci.updated_at desc limit 1
        `;
        liveChatUrl = manychatLiveChatUrl(conversation.channel_code, identity?.manychat_contact_id, identity?.participant_id);
      }
      return response.status(200).json({ ok: true, conversation: { ...withMessagingWindow({ ...conversation, unread_count: 0 }), manychat_live_chat_url: liveChatUrl }, messages });
    }

    let lead: any = null;
    if (leadId) {
      lead = await loadAccessibleLead(sql, scope, leadId);
      if (lead) await ensureConversationForLead(sql, lead);
    }

    const rows: any[] = [...await sql<any[]>`
      select c.*, c.id::text, c.lead_id::text, l.phone, l.phone_normalized, l.customer_name as lead_customer_name,
        l.source_code,coalesce(src.name,l.source_name) as source_name,l.platform_code,l.service_key,
        sales.full_name as assigned_name, cc.full_name as call_center_name
      from crm.conversations c
      left join crm.leads l on l.id=c.lead_id
      left join core.sources src on src.code=l.source_code
      left join core.users sales on sales.id=c.assigned_to
      left join core.users cc on cc.id=c.call_center_assigned_to
      where (${leadId || null}::uuid is null or c.lead_id=${leadId || null}::uuid)
        and (
          ${scope.all}::boolean or (${scope.includeAssigned}::boolean and (c.assigned_to=${scope.userId}::uuid or c.call_center_assigned_to=${scope.userId}::uuid))
          or (l.department_code=any(${scope.departmentCodes}::text[]) and (not ${scope.branchRestricted}::boolean or ${currentCrmLeadBranchSql(sql)}=any(${scope.branchCodes}::text[])))
        )
      order by c.last_message_at desc nulls last,c.updated_at desc
      limit ${limit}
    `];

    return response.status(200).json({ ok: true, rows: rows.map(withMessagingWindow) });
  }

  if (request.method === "POST") {
    const body = parseBody(request);
    const conversationId = clean(body.conversationId);
    const text = clean(body.text || body.message);
    const templateId = clean(body.templateId);
    const mediaAssetId = clean(body.mediaAssetId);
    if (!conversationId) return response.status(400).json({ ok: false, error: "المحادثة مطلوبة" });
    if (!text && !templateId && !mediaAssetId) return response.status(400).json({ ok: false, error: "اكتب الرسالة أو اختر القالب أو أرفق ملفًا" });

    const [conversation] = await sql<any[]>`
      select c.*, c.id::text, c.lead_id::text, l.phone, l.phone_normalized, l.customer_name as lead_customer_name,
        l.car_name,l.status_label,l.source_code,coalesce(src.name,l.source_name) as source_name,l.platform_code,l.service_key
      from crm.conversations c left join crm.leads l on l.id=c.lead_id
      left join core.sources src on src.code=l.source_code
      where c.id=${conversationId}::uuid
        and (
          ${scope.all}::boolean or (${scope.includeAssigned}::boolean and (c.assigned_to=${scope.userId}::uuid or c.call_center_assigned_to=${scope.userId}::uuid))
          or (l.department_code=any(${scope.departmentCodes}::text[]) and (not ${scope.branchRestricted}::boolean or ${currentCrmLeadBranchSql(sql)}=any(${scope.branchCodes}::text[])))
        )
    `;
    if (!conversation) return response.status(404).json({ ok: false, error: "المحادثة غير موجودة" });

    let finalText = text;
    let template: any = null;
    let media: any = null;
    if (templateId) {
      [template] = await sql<any[]>`select *,id::text from crm.message_templates where id=${templateId}::uuid and is_active=true`;
      if (!template) return response.status(404).json({ ok: false, error: "القالب غير موجود" });
      finalText = text || renderCrmTemplate(String(template.content || ""), conversation);
      if (/{{\s*[^}]+\s*}}/.test(finalText)) return response.status(400).json({ ok: false, error: "استكمل متغيرات القالب الظاهرة داخل مكان الكتابة قبل الإرسال" });
    }

    if (mediaAssetId) {
      [media] = await sql<any[]>`select *,id::text,conversation_id::text from crm.media_assets where id=${mediaAssetId}::uuid and conversation_id=${conversationId}::uuid and status in ('uploading','ready')`;
      if (!media) return response.status(404).json({ ok: false, error: "المرفق غير موجود" });
      await sql`update crm.media_assets set status='ready',updated_at=now() where id=${media.id}::uuid`;
    }

    try {
      const delivery = await deliverCrmMessage({
        conversation,
        text: finalText,
        template,
        media: media ? { storageKey: media.storage_key, mediaType: media.media_type, fileName: media.original_name, mimeType: media.mime_type, fileSize: media.file_size, caption: finalText, isSensitive: media.is_sensitive } : null,
        actor: user,
        senderType: "human",
        reason: "manual",
        awaitProviderResult: true,
      });
      if (media && delivery.message?.id) await sql`update crm.media_assets set message_id=${delivery.message.id}::uuid,status='ready',updated_at=now() where id=${media.id}::uuid`;
      await publishBackgroundEvent({
        eventKey: `crm-message-sent:${delivery.message?.id || delivery.jobId}`,
        eventType: delivery.providerStatus === "failed" ? "message.failed" : delivery.providerStatus === "queued" ? "message.queued" : "message.sent",
        source: conversation.channel_code,
        contactId: conversation.contact_id || null,
        conversationId,
        serviceRequestId: conversation.service_request_id || null,
        leadId: conversation.lead_id || null,
        payload: { direction: "out", senderType: "human", text: finalText, messageId: delivery.message?.id || null, providerStatus: delivery.providerStatus },
        actor: user,
      });
      await audit(user, delivery.providerStatus === "failed" ? "message_failed" : "message_sent", "conversation", conversationId, {
        channel: delivery.routing?.route || conversation.channel_code,
        source: delivery.routing?.sourceArabic || conversation.source_name,
        providerStatus: delivery.providerStatus,
        templateOnly: delivery.routing?.templateOnly,
      });
      return response.status(delivery.providerStatus === "failed" ? 502 : 201).json({
        ok: delivery.providerStatus !== "failed",
        message: delivery.message,
        providerStatus: delivery.providerStatus,
        routing: delivery.routing,
        workerRoute: delivery.workerRoute || undefined,
        workerAttempts: delivery.workerAttempts || undefined,
        providerResponse: delivery.providerStatus === "failed" ? delivery.providerResponse : undefined,
        error: delivery.errorMessage || undefined,
        errorCode: (delivery as any).errorCode || undefined,
        retryable: (delivery as any).retryable === true ? true : undefined,
      });
    } catch (error: any) {
      return response.status(400).json({ ok: false, error: error?.message || "فشل إرسال الرسالة" });
    }
  }

  return response.status(405).json({ ok: false, error: "Method not allowed" });
}
