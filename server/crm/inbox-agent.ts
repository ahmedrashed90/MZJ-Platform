import type { VercelRequest, VercelResponse } from "@vercel/node";
import { clean, isCrmManager, normalizePhone, parseBody, positiveInt, requireCrmUser } from "../_crm-utils.js";
import { getSql } from "../_db.js";
import { ensureInboxAgentEngineSchema, ensureMarketingExecutionAlertSchema, DEFAULT_CUSTOMER_MESSAGE } from "../_crm-inbox-agent-engine.js";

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

function hasExactNumberedTemplateSlots(content: unknown, expected: number) {
  const slots = numberedTemplateSlots(content);
  return slots.length === expected && slots.every((value, index) => value === index + 1);
}


export default async function handler(request: VercelRequest, response: VercelResponse) {
  const user = await requireCrmUser(request, response);
  if (!user) return;
  const sql = getSql();
  await ensureInboxAgentEngineSchema();

  if (request.method === "GET") {
    const limit = positiveInt(request.query.limit, 100, 200);
    const offset = Math.max(0, Number(request.query.offset || 0) || 0);
    const [settings, marketingSettings, managers, logs, logCounts, statuses, templates, statusRulesRaw] = await Promise.all([
      sql`select * from crm.inbox_agent_settings where id='default'`,
      sql<any[]>`select * from crm.inbox_agent_marketing_settings where id='default'`.catch(() => [] as any[]),
      sql`select *,id::text,updated_by::text from crm.inbox_agent_managers order by scope_code`,
      sql`select *,id::text,conversation_id::text,lead_id::text from crm.inbox_agent_logs order by created_at desc limit ${limit} offset ${offset}`,
      sql<{ total: number; today: number }[]>`
        select count(*)::int as total,
          count(*) filter (where (created_at at time zone 'Asia/Riyadh')::date=(now() at time zone 'Asia/Riyadh')::date)::int as today
        from crm.inbox_agent_logs
      `,
      sql<{ label: string }[]>`select distinct label from crm.dashboard_statuses where is_active=true order by label`,
      sql<any[]>`select id::text,name,display_name,content,language_code,status from crm.message_templates where provider='mersal' and is_active=true order by display_name`,
      sql<any[]>`
        select r.id::text as id, r.status_label, r.is_active,
          coalesce(json_agg(s order by s.stage) filter (where s.id is not null), '[]') as stages
        from crm.inbox_agent_status_rules r
        left join crm.inbox_agent_status_rule_stages s on s.rule_id=r.id
        group by r.id, r.status_label, r.is_active
        order by r.status_label
      `.catch(() => [] as any[]),
    ]);
    const mergedSettings = { ...(settings[0] || {}), ...(marketingSettings[0] || {}) };
    return response.status(200).json({ ok: true, defaultCustomerMessage: DEFAULT_CUSTOMER_MESSAGE, statuses: statuses.map((row) => row.label), templates, settings: mergedSettings, managers, statusRules: statusRulesRaw, logs, logsTotal: Number(logCounts[0]?.total || 0), logsToday: Number(logCounts[0]?.today || 0), limit, offset });
  }

  if (!isCrmManager(user)) return response.status(403).json({ ok: false, error: "لا توجد صلاحية لحفظ إعدادات الوكيل" });
  const body = parseBody(request);
  const section = clean(body.section || "settings");

  if (request.method === "POST" || request.method === "PUT" || request.method === "PATCH") {
    if (section === "status_rule") {
      // r11: multi-stage status escalation rules
      // body: { statusLabel, isActive, stages: [{stage,delayMinutes,target},...] }
      // DELETE: body: { section:"status_rule", delete:true, statusLabel }
      const statusLabel = clean(body.statusLabel);
      if (!statusLabel) return response.status(400).json({ ok: false, error: "statusLabel مطلوب" });
      if (body.delete) {
        await sql`delete from crm.inbox_agent_status_rules where status_label=${statusLabel}`;
        return response.status(200).json({ ok: true });
      }
      const isActive = body.isActive !== false;
      // Validate stages
      const rawStages: any[] = Array.isArray(body.stages) ? body.stages : [];
      const validTargets = ["branch_manager", "sales_manager", "system_manager"];
      const stages = rawStages
        .filter((s) => [1, 2, 3].includes(Number(s.stage)) && validTargets.includes(clean(s.target)))
        .map((s) => ({
          stage: Number(s.stage),
          delayMinutes: Math.min(10080, Math.max(1, Number(s.delayMinutes) || 60)),
          target: clean(s.target) as string,
        }));
      if (stages.length === 0) return response.status(400).json({ ok: false, error: "لازم تضيف مرحلة واحدة على الأقل" });
      // Upsert rule (status_label is unique)
      const [rule] = await sql<any[]>`
        insert into crm.inbox_agent_status_rules(status_label,is_active,updated_by,updated_at)
        values (${statusLabel},${isActive},${user.id}::uuid,now())
        on conflict (status_label) do update
          set is_active=excluded.is_active,updated_by=excluded.updated_by,updated_at=now()
        returning *,id::text
      `;
      // Replace stages (delete old, insert new)
      await sql`delete from crm.inbox_agent_status_rule_stages where rule_id=${rule.id}::uuid`;
      for (const s of stages) {
        await sql`
          insert into crm.inbox_agent_status_rule_stages(rule_id,stage,delay_minutes,target)
          values (${rule.id}::uuid,${s.stage},${s.delayMinutes},${s.target})
        `;
      }
      return response.status(200).json({ ok: true, rule, stages });
    }

    if (section === "manager") {
      const scopeCode = clean(body.scopeCode);
      const managerName = clean(body.managerName);
      const whatsappPhone = clean(body.whatsappPhone);
      if (!scopeCode || !managerName || !whatsappPhone) return response.status(400).json({ ok: false, error: "اختر القسم واكتب اسم المدير ورقم الواتساب" });
      const [row] = await sql<any[]>`
        insert into crm.inbox_agent_managers(scope_code,manager_name,whatsapp_phone,is_active,updated_by,updated_at)
        values (${scopeCode},${managerName},${whatsappPhone},${body.isActive!==false},${user.id}::uuid,now())
        on conflict (scope_code) do update set manager_name=excluded.manager_name,whatsapp_phone=excluded.whatsapp_phone,is_active=excluded.is_active,updated_by=excluded.updated_by,updated_at=now()
        returning *,id::text
      `;
      return response.status(200).json({ ok: true, row });
    }

    // Marketing alert storage is isolated from the legacy settings table; no ALTER TABLE occurs on save.
    await ensureMarketingExecutionAlertSchema();
    const stopKeywords = Array.isArray(body.stopKeywords) ? body.stopKeywords.map(clean).filter(Boolean) : [];
    const socialPlatforms = (Array.isArray(body.socialPlatforms) ? body.socialPlatforms.map(clean) : []).filter((item: string) => ["instagram", "facebook", "tiktok", "whatsapp"].includes(item));
    const excludedStatuses = Array.isArray(body.excludedStatuses) ? body.excludedStatuses.map(clean).filter(Boolean) : [];
    const minutes = (value: unknown, fallback: number, min: number, max: number) => { const n = Math.floor(Number(value)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };
    const templateId = clean(body.escalationTemplateId);
    const statusTemplateId = clean(body.statusEscalationTemplateId);
    const marketingInquiryTemplateId = clean(body.marketingInquiryTemplateId);
    const marketingReviewTemplateId = clean(body.marketingReviewTemplateId);
    if (Boolean(body.marketingInquiryAlertEnabled) && !marketingInquiryTemplateId) {
      return response.status(400).json({ ok: false, error: "اختر قالب مرسال مستقل لتنبيه استفسار التنفيذ" });
    }
    if (Boolean(body.marketingReviewAlertEnabled) && !marketingReviewTemplateId) {
      return response.status(400).json({ ok: false, error: "اختر قالب مرسال مستقل لتنبيه قيد المراجعة" });
    }
    if (marketingInquiryTemplateId && marketingReviewTemplateId && marketingInquiryTemplateId === marketingReviewTemplateId) {
      return response.status(400).json({ ok: false, error: "قالب استفسار التنفيذ وقالب قيد المراجعة لازم يكونوا قالبين مختلفين" });
    }
    for (const [templateIdToCheck, label] of [[marketingInquiryTemplateId, "استفسار التنفيذ"], [marketingReviewTemplateId, "قيد المراجعة"]] as const) {
      if (!templateIdToCheck) continue;
      const [templateRow] = await sql<any[]>`select content from crm.message_templates where id=${templateIdToCheck}::uuid and provider='mersal' and is_active=true limit 1`;
      if (!templateRow) return response.status(400).json({ ok: false, error: `قالب ${label} غير موجود أو غير نشط في مرسال` });
      if (!hasExactNumberedTemplateSlots(templateRow.content, 3)) {
        return response.status(400).json({ ok: false, error: `قالب ${label} يجب أن يحتوي على {{1}} و{{2}} و{{3}} فقط` });
      }
    }
    const inquiryFirstMinutes = minutes(body.marketingInquiryFirstMinutes, 10, 1, 10080);
    const inquirySecondMinutes = Math.max(inquiryFirstMinutes + 1, minutes(body.marketingInquirySecondMinutes, 20, 2, 10080));
    const reviewFirstMinutes = minutes(body.marketingReviewFirstMinutes, 30, 1, 10080);
    const reviewSecondMinutes = Math.max(reviewFirstMinutes + 1, minutes(body.marketingReviewSecondMinutes, 60, 2, 10080));
    const inquiryFirstRaw = clean(body.marketingInquiryFirstPhone);
    const inquirySecondRaw = clean(body.marketingInquirySecondPhone);
    const reviewFirstRaw = clean(body.marketingReviewFirstPhone);
    const reviewSecondRaw = clean(body.marketingReviewSecondPhone);
    const inquiryFirstPhone = normalizePhone(inquiryFirstRaw);
    const inquirySecondPhone = normalizePhone(inquirySecondRaw);
    const reviewFirstPhone = normalizePhone(reviewFirstRaw);
    const reviewSecondPhone = normalizePhone(reviewSecondRaw);
    if (inquiryFirstRaw && !inquiryFirstPhone) return response.status(400).json({ ok: false, error: "رقم التنبيه الأول لاستفسارات التنفيذ غير صالح" });
    if (inquirySecondRaw && !inquirySecondPhone) return response.status(400).json({ ok: false, error: "رقم التنبيه الثاني لاستفسارات التنفيذ غير صالح" });
    if (reviewFirstRaw && !reviewFirstPhone) return response.status(400).json({ ok: false, error: "رقم التنبيه الأول لقيد المراجعة غير صالح" });
    if (reviewSecondRaw && !reviewSecondPhone) return response.status(400).json({ ok: false, error: "رقم التنبيه الثاني لقيد المراجعة غير صالح" });
    const unassignedAlertRaw = clean(body.unassignedAlertPhone);
    const unassignedAlertPhone = normalizePhone(unassignedAlertRaw);
    if (unassignedAlertRaw && !unassignedAlertPhone) return response.status(400).json({ ok: false, error: "رقم تنبيهات غير الموزعين غير صالح" });
    const [row] = await sql<any[]>`
      update crm.inbox_agent_settings set
        escalation_started_at=case when ${Boolean(body.enabled)} and (enabled=false or escalation_started_at is null) then now() else escalation_started_at end,
        enabled=${Boolean(body.enabled)},
        idle_minutes=${minutes(body.idleMinutes, 60, 1, 1380)},window_hours=${minutes(body.windowHours, 23, 2, 23)},step_minutes=${minutes(body.stepMinutes, 10, 1, 120)},
        auto_assign_minutes=${minutes(body.autoAssignMinutes, 2, 2, 60)},
        customer_message=${clean(body.customerMessage) || null},
        disable_customer_message=${Boolean(body.disableCustomerMessage)},
        excluded_statuses=${excludedStatuses}::text[],
        escalate_to_branch_manager=${body.escalateToBranchManager!==false},escalate_to_sales_manager=${body.escalateToSalesManager!==false},escalate_to_system_manager=${body.escalateToSystemManager!==false},
        sales_manager_name=${clean(body.salesManagerName)||null},sales_manager_phone=${clean(body.salesManagerPhone)||null},
        system_manager_name=${clean(body.systemManagerName)||null},system_manager_phone=${clean(body.systemManagerPhone)||null},fallback_phone=${clean(body.fallbackPhone)||null},
        unassigned_alert_phone=${unassignedAlertPhone||null},
        escalation_template_id=${templateId || null}::uuid,
        status_escalation_template_id=${statusTemplateId || null}::uuid,
        business_hours_only=${Boolean(body.businessHoursOnly)},business_start=${clean(body.businessStart)||"09:00"}::time,business_end=${clean(body.businessEnd)||"22:00"}::time,
        stop_keywords=${stopKeywords.length?stopKeywords:["إلغاء","خلاص","لا تتواصلون"]},
        social_enabled=true,social_platforms=${socialPlatforms.length?socialPlatforms:["instagram","facebook","tiktok","whatsapp"]},
        updated_by=${user.id}::uuid,updated_at=now()
      where id='default' returning *
    `;
    const [marketingRow] = await sql<any[]>`
      insert into crm.inbox_agent_marketing_settings(
        id,
        marketing_inquiry_alert_enabled,marketing_inquiry_first_minutes,marketing_inquiry_first_phone,
        marketing_inquiry_second_minutes,marketing_inquiry_second_phone,marketing_inquiry_template_id,marketing_inquiry_started_at,
        marketing_review_alert_enabled,marketing_review_first_minutes,marketing_review_first_phone,
        marketing_review_second_minutes,marketing_review_second_phone,marketing_review_template_id,marketing_review_started_at,
        updated_by,updated_at
      ) values (
        'default',
        ${Boolean(body.marketingInquiryAlertEnabled)},${inquiryFirstMinutes},${inquiryFirstPhone || null},
        ${inquirySecondMinutes},${inquirySecondPhone || null},${marketingInquiryTemplateId || null}::uuid,
        case when ${Boolean(body.enabled) && Boolean(body.marketingInquiryAlertEnabled)} then now() else null end,
        ${Boolean(body.marketingReviewAlertEnabled)},${reviewFirstMinutes},${reviewFirstPhone || null},
        ${reviewSecondMinutes},${reviewSecondPhone || null},${marketingReviewTemplateId || null}::uuid,
        case when ${Boolean(body.enabled) && Boolean(body.marketingReviewAlertEnabled)} then now() else null end,
        ${user.id}::uuid,now()
      )
      on conflict (id) do update set
        marketing_inquiry_started_at=case
          when ${Boolean(body.enabled) && Boolean(body.marketingInquiryAlertEnabled)}
            and (crm.inbox_agent_marketing_settings.marketing_inquiry_alert_enabled=false or crm.inbox_agent_marketing_settings.marketing_inquiry_started_at is null)
          then now() else crm.inbox_agent_marketing_settings.marketing_inquiry_started_at end,
        marketing_inquiry_alert_enabled=excluded.marketing_inquiry_alert_enabled,
        marketing_inquiry_first_minutes=excluded.marketing_inquiry_first_minutes,
        marketing_inquiry_first_phone=excluded.marketing_inquiry_first_phone,
        marketing_inquiry_second_minutes=excluded.marketing_inquiry_second_minutes,
        marketing_inquiry_second_phone=excluded.marketing_inquiry_second_phone,
        marketing_inquiry_template_id=excluded.marketing_inquiry_template_id,
        marketing_review_started_at=case
          when ${Boolean(body.enabled) && Boolean(body.marketingReviewAlertEnabled)}
            and (crm.inbox_agent_marketing_settings.marketing_review_alert_enabled=false or crm.inbox_agent_marketing_settings.marketing_review_started_at is null)
          then now() else crm.inbox_agent_marketing_settings.marketing_review_started_at end,
        marketing_review_alert_enabled=excluded.marketing_review_alert_enabled,
        marketing_review_first_minutes=excluded.marketing_review_first_minutes,
        marketing_review_first_phone=excluded.marketing_review_first_phone,
        marketing_review_second_minutes=excluded.marketing_review_second_minutes,
        marketing_review_second_phone=excluded.marketing_review_second_phone,
        marketing_review_template_id=excluded.marketing_review_template_id,
        updated_by=excluded.updated_by,updated_at=now()
      returning *
    `;
    return response.status(200).json({ ok: true, row: { ...row, ...marketingRow } });
  }

  if (request.method === "DELETE") {
    const scopeCode = clean(body.scopeCode || request.query.scopeCode);
    await sql`delete from crm.inbox_agent_managers where scope_code=${scopeCode}`;
    return response.status(200).json({ ok: true });
  }
  return response.status(405).json({ ok: false, error: "Method not allowed" });
}
