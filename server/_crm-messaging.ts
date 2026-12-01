import crypto from "node:crypto";
import { waitUntil } from "@vercel/functions";
import type { SessionUser } from "./_auth.js";
import { clean, normalizePhone, sourceLabel } from "./_crm-utils.js";
import { getSql } from "./_db.js";
import { createDownloadUrl } from "./_media-storage.js";

export type ConversationContext = {
  id: string;
  legacy_id?: string | null;
  lead_id?: string | null;
  contact_id?: string | null;
  service_request_id?: string | null;
  channel_code: string;
  participant_id?: string | null;
  phone?: string | null;
  phone_normalized?: string | null;
  customer_name?: string | null;
  lead_customer_name?: string | null;
  car_name?: string | null;
  status_label?: string | null;
  source_code?: string | null;
  source_name?: string | null;
  platform_code?: string | null;
  service_key?: string | null;
  page_id?: string | null;
  metadata?: Record<string, unknown> | null;
  lead_extra_data?: Record<string, unknown> | null;
  manychat_contact_id?: string | null;
  last_customer_message_at?: string | Date | null;
};

export type TemplateRow = {
  id?: string;
  external_id?: string | null;
  name?: string | null;
  display_name?: string | null;
  content?: string | null;
  template_type?: string | null;
  provider?: string | null;
  language_code?: string | null;
};

export type MediaDelivery = {
  storageKey: string;
  mediaType: "image" | "audio" | "video" | "document";
  fileName?: string;
  mimeType?: string;
  fileSize?: number | null;
  caption?: string;
  isSensitive?: boolean;
};

type DeliveryRoute = "whatsapp" | "facebook" | "instagram" | "tiktok";
type DeliveryKind = "text" | "template" | "media";
type DeliveryPolicy = { route: DeliveryRoute; templateOnly: boolean; sourceArabic: string; reason: string };

function normalized(value: unknown) {
  return clean(value).toLowerCase().replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/[\s/]+/g, "_");
}
function isLeadSource(value: string) { const text = normalized(value); return text.includes("lead") || text.includes("ليد"); }

async function resolveDeliveryPolicy(conversation: ConversationContext): Promise<DeliveryPolicy> {
  const sql = getSql();
  const sourceCode = clean(conversation.source_code);
  const [sourceConfig] = sourceCode ? await sql<any[]>`select name,delivery_route,allow_free_text from core.sources where code=${sourceCode} limit 1` : [];
  const sourceArabic = clean(sourceConfig?.name) || sourceLabel(conversation.source_code || conversation.source_name || conversation.platform_code || conversation.channel_code);
  if (sourceConfig?.delivery_route) {
    const route = sourceConfig.delivery_route as DeliveryRoute;
    return { route, templateOnly: false, sourceArabic, reason: route === "whatsapp" ? "الإرسال عبر واتساب بنص حر أو قالب أو مرفق" : `الإرسال عبر ${sourceLabel(route)}` };
  }
  const raw = [conversation.source_code, conversation.source_name, conversation.platform_code, conversation.channel_code, conversation.legacy_id].map(clean).filter(Boolean).join(" ");
  const key = normalized(raw);
  if ((key.includes("facebook") || key.includes("فيسبوك")) && !isLeadSource(`${raw} ${sourceArabic}`)) return { route: "facebook", templateOnly: false, sourceArabic, reason: "الإرسال عبر فيسبوك" };
  if ((key.includes("instagram") || key.includes("انستجرام") || key.includes("انستغرام")) && !isLeadSource(`${raw} ${sourceArabic}`)) return { route: "instagram", templateOnly: false, sourceArabic, reason: "الإرسال عبر إنستجرام" };
  if ((key.includes("tiktok") || key.includes("تيك_توك") || key.includes("تيك")) && !isLeadSource(`${raw} ${sourceArabic}`)) return { route: "tiktok", templateOnly: false, sourceArabic, reason: "الإرسال عبر تيك توك" };
  return { route: "whatsapp", templateOnly: false, sourceArabic, reason: "الإرسال عبر واتساب بنص حر أو قالب أو مرفق" };
}

export function renderCrmTemplate(content: string, conversation: ConversationContext) {
  return String(content || "")
    .replace(/{{\s*(?:name|customer_name|customerName)\s*}}/gi, conversation.lead_customer_name || conversation.customer_name || "عميل")
    .replace(/{{\s*phone\s*}}/gi, conversation.phone || conversation.phone_normalized || "")
    .replace(/{{\s*car\s*}}/gi, conversation.car_name || "")
    .replace(/{{\s*status\s*}}/gi, conversation.status_label || "");
}

function gatewayHeaders(secretName: string | null | undefined) {
  const headers: Record<string, string> = { "content-type": "application/json; charset=utf-8", accept: "application/json" };
  const configuredName = clean(secretName) || "MZJ_GATEWAY_SECRET";
  // All shipped gateway workers authenticate with the shared MZJ_GATEWAY_SECRET.
  // Keep a legacy endpoint-specific variable only as a fallback for old installations.
  const secretValue = clean(process.env.MZJ_GATEWAY_SECRET) || clean(process.env[configuredName]);
  if (!secretValue) throw new Error("متغير السر MZJ_GATEWAY_SECRET غير موجود في Vercel");
  headers["x-mzj-gateway-secret"] = secretValue;
  return headers;
}

function isMersalTemplate(template?: TemplateRow | null) {
  if (!template) return false;
  const raw = normalized([template.provider, template.template_type, template.external_id].filter(Boolean).join(" "));
  return Boolean(template.external_id) || raw.includes("mersal") || raw.includes("whatsapp_template");
}

function extractNumberedTemplateParams(templateBody: string, renderedText: string) {
  const matches = [...String(templateBody || "").matchAll(/{{\s*(\d+)\s*}}/g)];
  if (!matches.length) return [];
  let pattern = "^"; let lastIndex = 0; const order: number[] = [];
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  for (const match of matches) { pattern += escape(templateBody.slice(lastIndex, match.index)); pattern += "([\\s\\S]*?)"; order.push(Number(match[1])); lastIndex = Number(match.index) + match[0].length; }
  pattern += escape(templateBody.slice(lastIndex)) + "$";
  const result = new RegExp(pattern, "i").exec(renderedText);
  if (!result) return [];
  const values: Record<number,string> = {}; order.forEach((position,index) => { values[position] = clean(result[index+1]); });
  return Object.keys(values).map(Number).sort((a,b)=>a-b).map((position)=>values[position]);
}

function endpointCandidates(route: DeliveryRoute) {
  if (route === "whatsapp") return ["whatsapp", "mersal"];
  if (route === "facebook") return ["facebook", "facebook-chat", "facebook_chat"];
  if (route === "instagram") return ["instagram", "instagram-chat", "instagram_chat"];
  return ["tiktok", "tiktok-chat", "tiktok_chat"];
}

function unifiedWhatsappSendUrl(endpoint: Record<string, unknown>) {
  return clean(endpoint.text_send_url || endpoint.send_url || endpoint.template_send_url);
}

function whatsappRouteCandidates(endpoint: Record<string, unknown>, kind: DeliveryKind) {
  const configured = kind === "media"
    ? clean(endpoint.media_send_url || unifiedWhatsappSendUrl(endpoint))
    : unifiedWhatsappSendUrl(endpoint);
  return configured ? [configured] : [];
}

function endpointUrlCandidates(route: DeliveryRoute, kind: DeliveryKind, endpoint: Record<string, unknown>) {
  if (route === "whatsapp") return whatsappRouteCandidates(endpoint, kind);
  const url = kind === "template"
    ? clean(endpoint.template_send_url || endpoint.text_send_url || endpoint.send_url)
    : kind === "media"
      ? clean(endpoint.media_send_url || endpoint.text_send_url || endpoint.send_url)
      : clean(endpoint.text_send_url || endpoint.send_url);
  return url ? [url] : [];
}

async function resolveEndpoint(route: DeliveryRoute, kind: DeliveryKind) {
  const sql = getSql();
  const candidates = endpointCandidates(route);
  const rows = await sql<any[]>`
    select * from crm.integration_endpoints where is_active=true and source_code = any(${candidates})
    order by case source_code when ${candidates[0]} then 0 else 1 end
  `;
  const endpoint = rows[0];
  if (!endpoint) throw new Error(`لم يتم ضبط Endpoint فعال لقناة ${sourceLabel(route)}`);
  const urls = endpointUrlCandidates(route, kind, endpoint);
  if (!urls.length) throw new Error(`لم يتم ضبط مسار ${kind === "template" ? "القوالب" : kind === "media" ? "الوسائط" : "النص"} لقناة ${sourceLabel(route)}`);
  return { endpoint, urls };
}

async function postToWorker(urls: string[], headers: Record<string, string>, payload: Record<string, unknown>) {
  const url = clean(urls[0]);
  if (!url) return { ok: false, provider: null, response: { error: "No worker route configured" }, usedUrl: "", attempts: [] as Array<{ url: string; status: number; response: any }> };
  try {
    const provider = await fetch(url, { method: "POST", headers, body: JSON.stringify(payload) });
    const raw = await provider.text();
    let response: any;
    try { response = JSON.parse(raw); } catch { response = { raw }; }
    return { ok: provider.ok, provider, response, usedUrl: url, attempts: [{ url, status: provider.status, response }] };
  } catch (error: any) {
    const response = { error: error?.message || String(error) };
    return { ok: false, provider: null, response, usedUrl: url, attempts: [{ url, status: 0, response }] };
  }
}

function providerMessageIdFrom(data: any) {
  return clean(
    data?.provider_message_id || data?.providerMessageId || data?.message_wamid || data?.messageWamid || data?.wamid || data?.message_id ||
    data?.raw?.provider_message_id || data?.raw?.providerMessageId || data?.raw?.message_wamid || data?.raw?.messageWamid || data?.raw?.wamid || data?.raw?.message_id ||
    data?.raw?.data?.provider_message_id || data?.raw?.data?.providerMessageId || data?.raw?.data?.message_wamid || data?.raw?.data?.messageWamid || data?.raw?.data?.wamid || data?.raw?.data?.message_id ||
    data?.data?.provider_message_id || data?.data?.providerMessageId || data?.data?.message_wamid || data?.data?.messageWamid || data?.data?.wamid || data?.data?.message_id || "",
  );
}

function providerRecipientIdFrom(data: any) {
  return clean(
    data?.recipient_id || data?.recipientId ||
    data?.raw?.recipient_id || data?.raw?.recipientId ||
    data?.raw?.data?.recipient_id || data?.raw?.data?.recipientId ||
    data?.data?.recipient_id || data?.data?.recipientId || "",
  );
}

function workerAccepted(delivery: Awaited<ReturnType<typeof postToWorker>>, data: any, providerMessageId: string) {
  const rawStatus = normalized(data?.provider_status || data?.providerStatus || data?.status || data?.raw?.status || data?.raw?.data?.status || "");
  const failed = ["error", "failed", "failure", "rejected", "invalid"].includes(rawStatus);
  const succeeded = ["ok", "success", "sent", "queued", "accepted", "submitted", "delivered", "processing"].includes(rawStatus);
  const explicitFailure = data?.ok === false || data?.success === false || data?.raw?.ok === false || data?.raw?.success === false || failed;
  const explicitSuccess = data?.ok === true || data?.success === true || data?.raw?.ok === true || data?.raw?.success === true || succeeded;

  // Mersal may return a non-2xx HTTP status after accepting the template. A real
  // WhatsApp message id is the definitive acceptance signal and must not be shown as failed.
  return Boolean(providerMessageId) || explicitSuccess || (Boolean(delivery.provider?.ok) && !explicitFailure);
}

type BackgroundDeliveryInput = {
  urls: string[];
  headers: Record<string, string>;
  payload: Record<string, unknown>;
  jobId: string;
  messageId?: string | null;
  conversationId?: string | null;
  hasMedia?: boolean;
  automaticDispatchId?: string | null;
};

async function finishWorkerDelivery(input: BackgroundDeliveryInput) {
  const sql = getSql();
  try {
    const delivery = await postToWorker(input.urls, input.headers, input.payload);
    const data = delivery.response;
    const providerMessageId = providerMessageIdFrom(data);
    const providerStatus = workerAccepted(delivery, data, providerMessageId) ? "sent" : "failed";
    const attempts = delivery.attempts.map((attempt) => ({
      url: attempt.url,
      status: attempt.status,
      error: clean(attempt.response?.error || attempt.response?.message || attempt.response?.raw) || null,
    }));
    const rawProviderError = providerStatus === "failed"
      ? clean(data?.error || data?.message || data?.raw?.message || data?.raw?.error || data?.raw) || (delivery.provider ? `HTTP ${delivery.provider.status}` : "تعذر الوصول إلى Worker الإرسال")
      : "";
    const errorCode = providerStatus === "failed" ? clean(data?.error_code || data?.errorCode) : "";
    const retryable = providerStatus === "failed" && data?.retryable === true;
    // Prefer the worker's classified Arabic message so the agent sees WHY it failed.
    const errorMessage = providerStatus === "failed" ? (clean(data?.error_ar) || rawProviderError) : "";

    if (input.messageId) {
      await sql`
        update crm.messages set
          provider_status=${providerStatus},
          provider_message_id=coalesce(nullif(${providerMessageId},''),provider_message_id),
          media_status=case when storage_key is not null then ${providerStatus} else media_status end,
          metadata=coalesce(metadata,'{}'::jsonb)||${sql.json({ workerRoute: delivery.usedUrl, workerAttempts: attempts, providerResult: data, providerConfirmedAt: new Date().toISOString(), providerError: errorMessage || null, providerRawError: rawProviderError || null, providerErrorCode: errorCode || null, providerRetryable: retryable, deliveryConfirmed: data?.delivery_confirmed === false ? false : undefined, usedMessageTag: clean(data?.used_message_tag) || undefined })}::jsonb
        where id=${input.messageId}::uuid
      `;
    }

    await sql`
      update integrations.outbound_jobs set
        status=${providerStatus},attempts=attempts+1,response_payload=${data ? sql.json(data) : null},
        error_message=${errorMessage || null},processed_at=now()
      where id=${input.jobId}::uuid
    `;

    if (input.automaticDispatchId) {
      await sql`
        update crm.automatic_template_dispatches set
          status=${providerStatus},provider_response=${data ? sql.json(data) : null},error_message=${errorMessage || null},
          sent_at=case when ${providerStatus}='sent' then now() else sent_at end,
          failed_at=case when ${providerStatus}='failed' then now() else failed_at end,updated_at=now()
        where id=${input.automaticDispatchId}::uuid
      `;
    }

    if (input.conversationId) {
      const recipientId = providerRecipientIdFrom(data);
      const requestedPrivateReply = input.payload?.privateReply === true || input.payload?.private_reply === true;
      const providerPrivateReply = data?.privateReply ?? data?.private_reply;
      const privateReply = providerPrivateReply === true || (providerPrivateReply == null && requestedPrivateReply);
      const route = clean(input.payload?.deliveryChannel || input.payload?.platform || input.payload?.channel).toLowerCase();
      const commentId = clean(input.payload?.commentId || input.payload?.comment_id);
      const manychatContactId = clean(data?.manychatContactId || data?.manychat_contact_id);
      const resolvedFacebookPsid = route === "facebook" && !privateReply
        ? clean(data?.participantId || data?.participant_id || data?.facebookPsid || data?.facebook_psid || recipientId)
        : "";

      if (providerStatus === "sent" && route === "facebook" && resolvedFacebookPsid) {
        const [conversation] = await sql<any[]>`
          update crm.conversations set
            participant_id=${resolvedFacebookPsid},
            metadata=coalesce(metadata,'{}'::jsonb)||${sql.json({
              messagingParticipantId: resolvedFacebookPsid,
              facebookPsid: resolvedFacebookPsid,
              manychatContactId: manychatContactId || null,
              messagingReady: true,
              messagingStatus: "ready",
              identityResolution: clean(data?.identityResolution) || "provider_confirmed_psid",
            })}::jsonb,
            updated_at=now()
          where id=${input.conversationId}::uuid
          returning id::text,contact_id::text,page_id
        `;
        if (conversation?.contact_id) {
          await sql`
            insert into crm.contact_identities(contact_id,channel_code,external_id,participant_id,page_id,display_name,metadata)
            select ${conversation.contact_id}::uuid,'facebook',${resolvedFacebookPsid},${resolvedFacebookPsid},${clean(conversation.page_id) || null},c.display_name,
              ${sql.json({ origin: "facebook_provider_confirmed_identity", messagingReady: true, messagingStatus: "ready", manychatContactId: manychatContactId || null })}::jsonb
            from crm.contacts c where c.id=${conversation.contact_id}::uuid
            on conflict(channel_code,external_id) do update set
              contact_id=excluded.contact_id,participant_id=excluded.participant_id,page_id=coalesce(excluded.page_id,crm.contact_identities.page_id),
              metadata=coalesce(crm.contact_identities.metadata,'{}'::jsonb)||excluded.metadata,updated_at=now()
          `;
          await sql`
            update crm.leads set extra_data=coalesce(extra_data,'{}'::jsonb)||${sql.json({
              messagingParticipantId: resolvedFacebookPsid,
              facebookPsid: resolvedFacebookPsid,
              manychatContactId: manychatContactId || null,
              messagingReady: true,
              messagingStatus: "ready",
            })}::jsonb,updated_at=now()
            where contact_id=${conversation.contact_id}::uuid and is_deleted=false
          `;
        }
      } else if (providerStatus === "sent" && privateReply && ["instagram", "facebook"].includes(route)) {
        const hasProviderRecipient = Boolean(recipientId);
        const identityReady = false;
        const [conversation] = await sql<any[]>`
          update crm.conversations set
            participant_id=case when ${hasProviderRecipient} then ${recipientId} else participant_id end,
            metadata=coalesce(metadata,'{}'::jsonb)||${sql.json({
              messagingParticipantId: recipientId || null,
              messagingReady: identityReady,
              messagingStatus: identityReady ? "ready" : "private_reply_sent",
              privateReplyCommentId: commentId || null,
              privateReplyProviderMessageId: providerMessageId || null,
              privateReplySentAt: new Date().toISOString(),
            })}::jsonb,
            updated_at=now()
          where id=${input.conversationId}::uuid
          returning id::text,contact_id::text,page_id
        `;
        if (conversation?.contact_id) {
          if (hasProviderRecipient) {
            await sql`
              insert into crm.contact_identities(contact_id,channel_code,external_id,participant_id,page_id,display_name,metadata)
              select ${conversation.contact_id}::uuid,${route},${recipientId},${recipientId},${clean(conversation.page_id) || null},c.display_name,
                ${sql.json({ origin: `${route}_private_reply`, messagingReady: identityReady, messagingStatus: identityReady ? "ready" : "private_reply_sent", commentId: commentId || null, manychatContactId: manychatContactId || null })}::jsonb
              from crm.contacts c where c.id=${conversation.contact_id}::uuid
              on conflict(channel_code,external_id) do update set
                contact_id=excluded.contact_id,participant_id=excluded.participant_id,page_id=coalesce(excluded.page_id,crm.contact_identities.page_id),
                metadata=coalesce(crm.contact_identities.metadata,'{}'::jsonb)||excluded.metadata,updated_at=now()
            `;
          }
          await sql`
            update crm.leads set extra_data=coalesce(extra_data,'{}'::jsonb)||${sql.json({
              messagingParticipantId: recipientId || null,
              facebookPsid: route === "facebook" && recipientId ? recipientId : null,
              instagramScopedId: route === "instagram" && recipientId ? recipientId : null,
              messagingReady: identityReady,
              messagingStatus: identityReady ? "ready" : "private_reply_sent",
              privateReplyProviderMessageId: providerMessageId || null,
              privateReplyCommentId: commentId || null,
            })}::jsonb,updated_at=now()
            where contact_id=${conversation.contact_id}::uuid and is_deleted=false
          `;
        }
      } else {
        await sql`update crm.conversations set updated_at=now() where id=${input.conversationId}::uuid`;
      }
    }
    return { providerStatus, providerMessageId, providerResponse: data, errorMessage, errorCode, retryable, httpStatus: delivery.provider?.status || 0, workerRoute: delivery.usedUrl, attempts };
  } catch (error: any) {
    const errorMessage = clean(error?.message || error) || "تعذر إكمال إرسال الرسالة";
    if (input.messageId) {
      await sql`
        update crm.messages set
          provider_status='failed',
          media_status=case when storage_key is not null then 'failed' else media_status end,
          metadata=coalesce(metadata,'{}'::jsonb)||${sql.json({ providerError: errorMessage, providerConfirmedAt: new Date().toISOString() })}::jsonb
        where id=${input.messageId}::uuid
      `.catch(()=>undefined);
    }
    await sql`
      update integrations.outbound_jobs set status='failed',attempts=attempts+1,error_message=${errorMessage},processed_at=now()
      where id=${input.jobId}::uuid
    `.catch(()=>undefined);
    if (input.automaticDispatchId) {
      await sql`
        update crm.automatic_template_dispatches set status='failed',error_message=${errorMessage},failed_at=now(),updated_at=now()
        where id=${input.automaticDispatchId}::uuid
      `.catch(()=>undefined);
    }
    return { providerStatus: 'failed', providerMessageId: '', providerResponse: null, errorMessage, errorCode: 'PROVIDER_UNAVAILABLE', retryable: true, httpStatus: 0, workerRoute: input.urls[0] || '', attempts: [] };
  }
}

function startWorkerDelivery(input: BackgroundDeliveryInput) {
  waitUntil(finishWorkerDelivery(input));
}

function conversationMetadata(conversation: ConversationContext) {
  const leadMetadata = conversation.lead_extra_data && typeof conversation.lead_extra_data === "object" ? conversation.lead_extra_data : {};
  const conversationData = conversation.metadata && typeof conversation.metadata === "object" ? conversation.metadata : {};
  return { ...leadMetadata, ...conversationData };
}

function metadataFlag(value: unknown) {
  if (value === true) return true;
  return ["1", "true", "yes", "on"].includes(clean(value).toLowerCase());
}

function isPostEngagementConversation(conversation: ConversationContext) {
  const metadata = conversationMetadata(conversation);
  const legacyId = clean(conversation.legacy_id).toLowerCase();
  return clean(metadata.origin).toLowerCase() === "post_engagement"
    || legacyId.startsWith("post-engagement:")
    || legacyId.startsWith("post-comment:");
}

function socialMessagingReady(conversation: ConversationContext) {
  return metadataFlag(conversationMetadata(conversation).messagingReady);
}

async function normalizeProvisionalFacebookMessagingIdentity(
  sql: ReturnType<typeof getSql>,
  conversation: ConversationContext,
  route: DeliveryRoute,
) {
  if (route !== "facebook" || !isPostEngagementConversation(conversation) || socialMessagingReady(conversation)) return;
  if (!clean(conversation.participant_id)) return;

  const metadata = conversationMetadata(conversation);
  const engagementType = clean(metadata.engagementType).toLowerCase();
  const messagingStatus = engagementType === "comment" ? "private_reply_available" : "social_only";
  await sql`
    update crm.conversations set
      participant_id=null,
      metadata=coalesce(metadata,'{}'::jsonb)||${sql.json({ messagingReady: false, messagingStatus } as any)}::jsonb,
      updated_at=now()
    where id=${conversation.id}::uuid
  `;
  conversation.participant_id = null;
  conversation.metadata = { ...metadata, messagingReady: false, messagingStatus };
}

function basePayload(route: DeliveryRoute, conversation: ConversationContext) {
  const conversationId = clean(conversation.legacy_id) || conversation.id;
  const participantId = clean(conversation.participant_id);
  const metadata = conversationMetadata(conversation);
  const displayName = conversation.lead_customer_name || conversation.customer_name || "عميل";
  const commentId = clean(metadata.commentId || metadata.privateReplyCommentId);
  const engagementType = clean(metadata.engagementType).toLowerCase();
  const origin = clean(metadata.origin).toLowerCase();
  const socialConversation = isPostEngagementConversation(conversation);
  const messagingReady = socialMessagingReady(conversation);
  const socialActorId = clean(metadata.socialActorId);
  const manychatContactId = clean(conversation.manychat_contact_id || metadata.manychatContactId);
  const messagingStatus = clean(metadata.messagingStatus).toLowerCase();

  if (route === "whatsapp") {
    const phone = normalizePhone(conversation.phone_normalized || conversation.phone || participantId);
    if (!phone) throw new Error("رقم واتساب غير موجود أو غير صالح");
    return { phone, waId: phone, conversationId: conversationId || phone, convId: conversationId || phone, leadId: conversation.lead_id || "", contactId: conversation.contact_id || "", serviceRequestId: conversation.service_request_id || "" };
  }
  if (route === "tiktok") {
    const subscriber = participantId || conversationId.replace(/^tiktok[_:]/i, "");
    return { subscriber_id: subscriber, subscriberId: subscriber, participantId: subscriber, conversationId, convId: conversationId, displayName, serviceKey: conversation.service_key || "" };
  }
  if (route === "instagram") {
    if (manychatContactId) {
      return {
        subscriber_id: manychatContactId, subscriberId: manychatContactId, manychatContactId,
        participantId, instagramScopedId: participantId, igId: participantId, instagramAccountId: conversation.page_id || "", pageId: conversation.page_id || "",
        conversationId, convId: conversationId, displayName, serviceKey: conversation.service_key || "",
      };
    }
    if (commentId && origin === "post_engagement" && engagementType === "comment") {
      return {
        participantId, instagramScopedId: participantId, igId: participantId, instagramAccountId: conversation.page_id || "", pageId: conversation.page_id || "",
        commentId, comment_id: commentId, privateReply: true, private_reply: true,
        conversationId, convId: conversationId, displayName, serviceKey: conversation.service_key || "",
      };
    }
    // No ManyChat Contact ID yet: send straight to the customer's IGSID. The
    // Instagram worker delivers through the Graph API for this case (inside the
    // 24h window). Set CRM_INSTAGRAM_DIRECT_SEND=false to require ManyChat again.
    if (participantId && process.env.CRM_INSTAGRAM_DIRECT_SEND?.trim().toLowerCase() !== "false") {
      return {
        participantId, instagramScopedId: participantId, igId: participantId, instagramAccountId: conversation.page_id || "", pageId: conversation.page_id || "",
        conversationId, convId: conversationId, displayName, serviceKey: conversation.service_key || "",
      };
    }
    throw new Error("حساب Instagram غير جاهز للمراسلة: ManyChat Contact ID غير مربوط بالمحادثة بعد");
  }

  if (socialConversation && !messagingReady) {
    if (engagementType === "comment" && commentId && origin === "post_engagement") {
      if (messagingStatus === "private_reply_sent") {
        throw new Error("تم إرسال أول رسالة خاصة من تعليق Facebook؛ انتظر رد العميل في Messenger لاستكمال المحادثة");
      }
      return {
        pageId: conversation.page_id || "",
        participantId: participantId || undefined,
        facebookPsid: participantId || undefined,
        manychatContactId: manychatContactId || undefined,
        manychat_contact_id: manychatContactId || undefined,
        commentId,
        comment_id: commentId,
        privateReply: true,
        private_reply: true,
        socialActorId: socialActorId || undefined,
        social_actor_id: socialActorId || undefined,
        conversationId,
        convId: conversationId,
        displayName,
        serviceKey: conversation.service_key || "",
      };
    }
    if (engagementType === "like") {
      throw new Error("عميل Facebook الناتج من Like لم يبدأ محادثة Messenger بعد؛ لا يمكن إرسال رسالة حتى تتوفر هوية PSID حقيقية");
    }
    if (manychatContactId) {
      return {
        pageId: conversation.page_id || "",
        manychatContactId,
        manychat_contact_id: manychatContactId,
        socialActorId: socialActorId || undefined,
        social_actor_id: socialActorId || undefined,
        conversationId,
        convId: conversationId,
        displayName,
      };
    }
    throw new Error("عميل Facebook الاجتماعي لم يصبح جاهزًا للمراسلة بعد");
  }

  if (!participantId) throw new Error("Facebook PSID غير موجود للمحادثة");
  return {
    convId: conversationId, conversationId, participantId, facebookPsid: participantId,
    pageId: conversation.page_id || "", manychatContactId: manychatContactId || undefined,
  };
}

function deliveryPayload(input: { route: DeliveryRoute; conversation: ConversationContext; text: string; template?: TemplateRow | null; media?: MediaDelivery | null; policy: DeliveryPolicy; buttons?: unknown[]; header?: string; footer?: string }) {
  const payload: Record<string,unknown> = { ...basePayload(input.route, input.conversation), source: input.policy.sourceArabic, deliveryChannel: input.route, saveMessage: false };
  if (input.media) {
    const mediaUrl = createDownloadUrl(input.media.storageKey, 900);
    return { ...payload, type: "media", media_url: mediaUrl, mediaUrl, file_url: mediaUrl, fileUrl: mediaUrl, media_type: input.media.mediaType, mediaType: input.media.mediaType, attachmentType: input.media.mediaType, file_name: input.media.fileName || "", fileName: input.media.fileName || "", mimeType: input.media.mimeType || "", fileSize: input.media.fileSize || null, caption: input.media.caption || input.text || "" };
  }
  if (input.template) {
    const templateName = clean(input.template.name || input.template.external_id);
    if (!templateName) throw new Error("قالب واتساب غير مربوط باسم قالب مرسال");
    const params = extractNumberedTemplateParams(clean(input.template.content), input.text);
    return {
      ...payload,
      type: "template",
      template_name: templateName,
      template_language: clean(input.template.language_code) || "ar",
      params,
      components: params.length ? [{ type: "body", parameters: params.map((value) => ({ type: "text", text: value })) }] : [],
      text: input.text,
    };
  }
  return { ...payload, type: "text", message: input.text, text: input.text, ...(Array.isArray(input.buttons) && input.buttons.length ? { buttons: input.buttons, header: input.header || "", footer: input.footer || "" } : {}) };
}

async function loadConversation(conversationId: string): Promise<ConversationContext | null> {
  const sql = getSql();
  const [row] = await sql<any[]>`
    select c.*,c.id::text,c.lead_id::text,c.contact_id::text,c.service_request_id::text,
      l.phone,l.phone_normalized,l.customer_name as lead_customer_name,l.car_name,l.status_label,l.source_code,l.source_name,l.platform_code,l.service_key,
      l.extra_data as lead_extra_data,identity.manychat_contact_id
    from crm.conversations c
    left join crm.leads l on l.id=c.lead_id
    left join lateral (
      select nullif(ci.metadata->>'manychatContactId','') as manychat_contact_id
      from crm.contact_identities ci
      where ci.contact_id=c.contact_id and ci.channel_code=c.channel_code
        and (c.page_id is null or ci.page_id is null or ci.page_id=c.page_id)
        and coalesce(ci.metadata->>'manychatContactId','')<>''
      order by ci.updated_at desc
      limit 1
    ) identity on true
    where c.id=${conversationId}::uuid limit 1
  `;
  return row || null;
}

type MessagingWindowState = "skipped" | "unknown" | "open" | "human_agent" | "closed";
type MessagingWindowCheck = { blocked: boolean; message: string; tag?: "HUMAN_AGENT"; state: MessagingWindowState; ageHours: number | null };

function envFlag(value: unknown) { return ["1", "true", "yes", "on"].includes(clean(value).toLowerCase()); }

/**
 * Meta (Messenger / Instagram) only allows a reply within 24 hours of the customer's last message.
 * A human agent may reply up to 7 days later with the HUMAN_AGENT tag (needs the permission on the Meta app).
 * Env:
 *  CRM_MESSAGING_WINDOW_MODE   enforce (default) | warn | off
 *  META_HUMAN_AGENT_ENABLED    true to let human replies use the HUMAN_AGENT tag between 24h and 7 days
 *  TIKTOK_WINDOW_HOURS         optional; TikTok is not checked unless this is set
 */
function evaluateMessagingWindow(conversation: ConversationContext, route: DeliveryRoute, senderType: "human" | "bot" | "system"): MessagingWindowCheck {
  const mode = clean(process.env.CRM_MESSAGING_WINDOW_MODE).toLowerCase() || "enforce";
  if (mode === "off" || route === "whatsapp") return { blocked: false, message: "", state: "skipped", ageHours: null };

  const windowHours = route === "tiktok" ? Number(process.env.TIKTOK_WINDOW_HOURS || 0) : 24;
  if (!windowHours || !Number.isFinite(windowHours)) return { blocked: false, message: "", state: "skipped", ageHours: null };

  const last = conversation.last_customer_message_at ? new Date(conversation.last_customer_message_at as any).getTime() : NaN;
  if (!Number.isFinite(last)) return { blocked: false, message: "", state: "unknown", ageHours: null };

  const ageHours = Math.max(0, (Date.now() - last) / 3_600_000);
  if (ageHours <= windowHours) return { blocked: false, message: "", state: "open", ageHours };

  const metaRoute = route === "facebook" || route === "instagram";
  const humanAgentFlag = envFlag(process.env.META_HUMAN_AGENT_ENABLED);
  if (metaRoute && senderType === "human" && humanAgentFlag && ageHours <= 24 * 7) {
    return { blocked: false, message: "", tag: "HUMAN_AGENT", state: "human_agent", ageHours };
  }

  const hours = Math.floor(ageHours);
  const label = sourceLabel(route);
  let message = `انتهت نافذة الرد على عميل ${label}: آخر رسالة من العميل كانت قبل ${hours} ساعة. لا يمكن إرسال رسالة قبل أن يراسلنا العميل من جديد.`;
  if (metaRoute && senderType !== "human") message += " الرسائل الآلية لا تستخدم الاستثناء الخاص بالموظف البشري.";
  else if (metaRoute && !humanAgentFlag) message += " (تفعيل HUMAN_AGENT على تطبيق ميتا ثم META_HUMAN_AGENT_ENABLED يسمح بالرد البشري حتى 7 أيام.)";
  else if (metaRoute && ageHours > 24 * 7) message += " مرّ أكثر من 7 أيام فلا يوجد استثناء للرد.";

  if (mode === "warn") {
    console.warn("CRM messaging window closed (warn mode)", { route, hours, conversationId: conversation.id });
    return { blocked: false, message, state: "closed", ageHours };
  }
  return { blocked: true, message, state: "closed", ageHours };
}

export async function deliverCrmMessage(input: {
  conversation: ConversationContext;
  text?: string;
  template?: TemplateRow | null;
  media?: MediaDelivery | null;
  actor?: SessionUser | null;
  senderType?: "human" | "bot" | "system";
  idempotencyKey?: string;
  reason?: string;
  automaticDispatchId?: string;
  buttons?: unknown[];
  header?: string;
  footer?: string;
  awaitProviderResult?: boolean;
}) {
  const sql = getSql();
  const senderType = input.senderType || (input.actor ? "human" : "bot");
  const finalText = clean(input.text || input.media?.caption || input.template?.content);
  if (!finalText && !input.media) throw new Error("اكتب الرسالة أو اختر قالبًا أو ملفًا صالحًا");

  const hydratedConversation = input.conversation?.id ? await loadConversation(input.conversation.id) : null;
  const conversation = hydratedConversation || input.conversation;
  const policy = await resolveDeliveryPolicy(conversation);
  await normalizeProvisionalFacebookMessagingIdentity(sql, conversation, policy.route);
  const kind: DeliveryKind = input.media ? "media" : input.template ? "template" : "text";
  const metadata = conversationMetadata(conversation);
  const needsInstagramPrivateReply = policy.route === "instagram"
    && !clean(conversation.manychat_contact_id || metadata.manychatContactId)
    && clean(metadata.origin) === "post_engagement"
    && clean(metadata.engagementType) === "comment"
    && Boolean(clean(metadata.commentId || metadata.privateReplyCommentId));
  const needsFacebookPrivateReply = policy.route === "facebook"
    && !socialMessagingReady(conversation)
    && clean(metadata.origin) === "post_engagement"
    && clean(metadata.engagementType) === "comment"
    && Boolean(clean(metadata.commentId || metadata.privateReplyCommentId));
  if (needsInstagramPrivateReply && (kind !== "text" || (Array.isArray(input.buttons) && input.buttons.length))) {
    throw new Error("أول رسالة خاصة لعميل Instagram القادم من تعليق يجب أن تكون رسالة نصية فقط");
  }
  if (needsFacebookPrivateReply && (kind !== "text" || (Array.isArray(input.buttons) && input.buttons.length))) {
    throw new Error("أول رسالة خاصة لعميل Facebook القادم من تعليق يجب أن تكون رسالة نصية فقط");
  }
  // Comment private replies have their own (7 day) rule; do not apply the 24h DM window to them.
  const windowCheck: MessagingWindowCheck = (needsInstagramPrivateReply || needsFacebookPrivateReply)
    ? { blocked: false, message: "", state: "skipped", ageHours: null }
    : evaluateMessagingWindow(conversation, policy.route, senderType);
  if (windowCheck.blocked) throw new Error(windowCheck.message);

  const { endpoint, urls } = await resolveEndpoint(policy.route, kind);
  const idempotencyKey = clean(input.idempotencyKey) || `crm:${conversation.id}:${kind}:${crypto.randomUUID()}`;
  const proposedJobId = crypto.randomUUID();
  const baseWorkerPayload: Record<string, unknown> = {
    ...deliveryPayload({ route: policy.route, conversation, text: finalText, template: input.template, media: input.media, policy, buttons: input.buttons, header: input.header, footer: input.footer }),
    windowState: windowCheck.state,
    ...(windowCheck.tag ? { messageTag: windowCheck.tag, tag: windowCheck.tag, messaging_type: "MESSAGE_TAG" } : {}),
  };

  const [job] = await sql<any[]>`
    insert into integrations.outbound_jobs(id,source,idempotency_key,conversation_id,lead_id,payload,status,created_by)
    values (${proposedJobId}::uuid,${policy.route},${idempotencyKey},${conversation.id}::uuid,${conversation.lead_id||null}::uuid,${sql.json(baseWorkerPayload as any)},'queued',${input.actor?.id||null}::uuid)
    on conflict(idempotency_key) do update set idempotency_key=excluded.idempotency_key
    returning *,id::text
  `;

  if (job.status !== "queued" && job.processed_at) {
    const [existing] = await sql<any[]>`select *,id::text,conversation_id::text from crm.messages where metadata->>'jobId'=${job.id} limit 1`;
    if (job.status !== "failed") {
      return { message: existing, providerStatus: job.status, providerResponse: job.response_payload, errorMessage: job.error_message, jobId: job.id, routing: policy };
    }
    await sql`update integrations.outbound_jobs set status='queued',processed_at=null,error_message=null,response_payload=null where id=${job.id}::uuid`;
    if (existing?.id) await sql`update crm.messages set provider_status='queued',metadata=coalesce(metadata,'{}'::jsonb)-'providerError' where id=${existing.id}::uuid`;
    job.status = "queued";
    job.processed_at = null;
  }

  const payload = {
    ...baseWorkerPayload,
    jobId: job.id,
    idempotencyKey,
  };
  await sql`update integrations.outbound_jobs set payload=${sql.json(payload as any)} where id=${job.id}::uuid`;

  let [message] = await sql<any[]>`select *,id::text,conversation_id::text from crm.messages where metadata->>'jobId'=${job.id} limit 1`;
  if (!message) {
    [message] = await sql<any[]>`
      insert into crm.messages(
        conversation_id,direction,message_type,body,attachment_url,attachment_type,file_name,mime_type,file_size,storage_key,media_status,
        is_sensitive,provider_status,sent_by,sender_type,metadata
      ) values (
        ${conversation.id}::uuid,'out',${kind},${finalText||null},${input.media ? createDownloadUrl(input.media.storageKey,900) : null},${input.media?.mediaType||null},
        ${input.media?.fileName||null},${input.media?.mimeType||null},${input.media?.fileSize||null},${input.media?.storageKey||null},${input.media ? 'queued' : null},
        ${Boolean(input.media?.isSensitive)},'queued',${input.actor?.id||null}::uuid,${senderType},${sql.json({ jobId: job.id, templateId: input.template?.id || null, reason: input.reason || "manual", deliveryRoute: policy.route, sourceArabic: policy.sourceArabic, workerRoute: urls[0] || "" })}
      ) returning *,id::text,conversation_id::text
    `;
  }

  const nowField = senderType === "human" ? "last_human_reply_at" : "last_bot_reply_at";
  await sql.unsafe(`update crm.conversations set preview_text=$1,last_message_at=now(),updated_at=now(),unread_count=case when $3::boolean then 0 else unread_count end,${nowField}=now() where id=$2::uuid`, [finalText || input.media?.fileName || "مرفق", conversation.id, senderType === "human"]);

  const headers = gatewayHeaders(endpoint.secret_name);
  const deliveryInput = {
    urls,
    headers,
    payload,
    jobId: job.id,
    messageId: message.id,
    conversationId: conversation.id,
    hasMedia: Boolean(input.media),
    automaticDispatchId: input.automaticDispatchId || null,
  };

  if (input.awaitProviderResult) {
    const providerResult = await finishWorkerDelivery(deliveryInput);
    const [confirmedMessage] = await sql<any[]>`select *,id::text,conversation_id::text from crm.messages where id=${message.id}::uuid`;
    return {
      message: confirmedMessage || message,
      providerStatus: providerResult.providerStatus,
      providerResponse: providerResult.providerResponse,
      errorMessage: providerResult.errorMessage,
      errorCode: providerResult.errorCode,
      retryable: providerResult.retryable,
      windowState: windowCheck.state,
      jobId: job.id,
      routing: policy,
      workerRoute: providerResult.workerRoute,
      workerAttempts: providerResult.attempts,
      providerMessageId: providerResult.providerMessageId,
      httpStatus: providerResult.httpStatus,
    };
  }

  startWorkerDelivery(deliveryInput);
  return {
    message: { ...message, provider_status: "queued", media_status: input.media ? "queued" : message.media_status },
    providerStatus: "queued",
    providerResponse: { ok: true, accepted: true, status: "queued" },
    errorMessage: "",
    jobId: job.id,
    routing: policy,
    workerRoute: urls[0] || "",
    workerAttempts: [],
  };
}

export async function deliverConversationMessage(input: Omit<Parameters<typeof deliverCrmMessage>[0],"conversation"> & { conversationId: string }) {
  const conversation = await loadConversation(input.conversationId);
  if (!conversation) throw new Error("المحادثة غير موجودة");
  return deliverCrmMessage({ ...input, conversation });
}

export async function deliverDirectWhatsapp(input: { phone: string; text: string; template?: TemplateRow | null; templateParams?: string[]; idempotencyKey?: string; reason?: string; waitForProvider?: boolean }) {
  const sql = getSql();
  const phone = normalizePhone(input.phone);
  if (!phone) throw new Error("رقم واتساب للإشعار غير صالح");

  const kind: DeliveryKind = input.template ? "template" : "text";
  const { endpoint, urls } = await resolveEndpoint("whatsapp", kind);
  const templateName = clean(input.template?.name || input.template?.external_id);
  if (input.template && !templateName) throw new Error("قالب واتساب غير مربوط باسم قالب مرسال");
  const templateParams = input.template
    ? (Array.isArray(input.templateParams)
        ? input.templateParams.map((value) => clean(value))
        : extractNumberedTemplateParams(clean(input.template.content), input.text))
    : [];
  const jobId = crypto.randomUUID();
  const key = clean(input.idempotencyKey) || `direct-wa:${phone}:${crypto.randomUUID()}`;
  const payload: Record<string, unknown> = input.template
    ? {
        phone,
        waId: phone,
        type: "template",
        template_name: templateName,
        template_language: clean(input.template.language_code) || "ar",
        params: templateParams,
        components: templateParams.length ? [{ type: "body", parameters: templateParams.map((value) => ({ type: "text", text: value })) }] : [],
        text: input.text,
        agentAuto: true,
      }
    : { phone, waId: phone, type: "text", text: input.text, message: input.text, agentAuto: true };
  const workerPayload = { ...payload, jobId, idempotencyKey: key, reason: input.reason || "automation" };

  const [job] = await sql<any[]>`
    insert into integrations.outbound_jobs(id,source,idempotency_key,payload,status)
    values(${jobId}::uuid,'whatsapp',${key},${sql.json(workerPayload as any)},'queued')
    on conflict(idempotency_key) do update set idempotency_key=excluded.idempotency_key
    returning *,id::text
  `;
  if (job.processed_at) return { ok: job.status !== "failed", status: job.status, response: job.response_payload };

  const headers = gatewayHeaders(endpoint.secret_name);
  const deliveryInput = { urls, headers, payload: workerPayload, jobId: job.id };
  if (input.waitForProvider) {
    const result = await finishWorkerDelivery(deliveryInput);
    return {
      ok: result.providerStatus === "sent",
      status: result.providerStatus,
      response: result.providerResponse,
      errorMessage: result.errorMessage || "",
      errorCode: result.errorCode || "",
      retryable: result.retryable === true,
      workerRoute: result.workerRoute,
      workerAttempts: result.attempts,
      providerMessageId: result.providerMessageId,
      httpStatus: result.httpStatus,
    };
  }
  startWorkerDelivery(deliveryInput);
  return { ok: true, status: "queued", response: { ok: true, accepted: true, status: "queued" }, workerRoute: urls[0] || "", workerAttempts: [] };
}

export async function getMappedStatusDraft(input: { leadId: string; departmentCode: string; statusValue: string }) {
  const sql = getSql();
  const [mapping] = await sql<any[]>`
    select m.id::text as mapping_id,t.*,t.id::text from crm.status_template_mappings m join crm.message_templates t on t.id=m.template_id
    where m.department_code=${input.departmentCode} and m.status_value=${input.statusValue} and m.is_active=true and t.is_active=true limit 1
  `;
  if (!mapping) return null;
  const [conversation] = await sql<any[]>`
    select c.*,c.id::text,c.lead_id::text,l.phone,l.phone_normalized,l.customer_name as lead_customer_name,l.car_name,l.status_label,l.source_code,l.source_name,l.platform_code,l.service_key
    from crm.conversations c join crm.leads l on l.id=c.lead_id where c.lead_id=${input.leadId}::uuid order by c.last_message_at desc nulls last,c.updated_at desc limit 1
  `;
  return { template: mapping, text: renderCrmTemplate(mapping.content || "", conversation || {}) };
}

/** Kept for backwards compatibility. New UI only prepares the draft and never calls this automatically on status save. */
export async function sendMappedStatusMessage(input: { leadId: string; departmentCode: string; statusValue: string; actor: SessionUser; eventId?: string|number }) {
  const draft = await getMappedStatusDraft(input);
  if (!draft) return { skipped:true,reason:"no_mapping" };
  const sql = getSql();
  const [conversation] = await sql<any[]>`select c.*,c.id::text,c.lead_id::text,l.phone,l.phone_normalized,l.customer_name as lead_customer_name,l.car_name,l.status_label,l.source_code,l.source_name,l.platform_code,l.service_key from crm.conversations c join crm.leads l on l.id=c.lead_id where c.lead_id=${input.leadId}::uuid order by c.last_message_at desc nulls last limit 1`;
  if (!conversation) return { skipped:true,reason:"no_conversation" };
  return { skipped:false, ...(await deliverCrmMessage({ conversation, text:draft.text, template:draft.template, actor:input.actor, senderType:"human", idempotencyKey:input.eventId ? `status-event:${input.eventId}` : undefined, reason:"status_change_manual" })) };
}
