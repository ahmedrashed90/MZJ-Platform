// Regression: marketing execution inquiries are escalated by the existing CRM inbox agent.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');

const engine = fs.readFileSync('server/_crm-inbox-agent-engine.ts', 'utf8');
const messaging = fs.readFileSync('server/_crm-messaging.ts', 'utf8');
const api = fs.readFileSync('server/crm/inbox-agent.ts', 'utf8');
const ui = fs.readFileSync('src/crm/pages/CrmInboxAgentPage.tsx', 'utf8');
const schema = fs.readFileSync('server/_crm-schema.ts', 'utf8');
const migration = fs.readFileSync('database/migrations/20261201_crm_marketing_inquiry_escalation.sql', 'utf8');

const checks = [
  [engine.includes('runMarketingInquiryEscalations(settings)') && engine.includes('marketing.work_item_inquiries'), 'existing inbox-agent tick monitors marketing inquiries'],
  [engine.includes('marketing_inquiry_first_delay_minutes') && engine.includes('marketing_inquiry_second_delay_minutes'), 'two independent inquiry delays are stored and used'],
  [engine.includes("q.answered_at is null") && engine.includes("status='cancelled'") && engine.includes('answered_at is null limit 1'), 'answered inquiries cancel pending alerts and are rechecked after claim'],
  [engine.includes('crm.inbox_agent_marketing_inquiry_alerts') && engine.includes('on conflict(inquiry_id,stage) do nothing'), 'idempotent ledger prevents duplicate stage sends'],
  [engine.includes("j.idempotency_key=('marketing-inquiry:'||a.inquiry_id::text||':stage:'||a.stage::text)") && engine.includes("j.status='failed'"), 'legacy false-sent rows are reopened only when the old outbound job actually failed'],
  [engine.includes('inquiryLastError') && engine.includes('counters.inquiryLastError = message'), 'runtime tick exposes the latest Mersal inquiry failure reason'],
  [engine.includes('deliverDirectWhatsapp({') && engine.includes('waitForProvider: true') && engine.includes(':attempt:${ledger.attempts}'), 'inquiry alerts wait for the real Mersal result and retries use a fresh idempotency key'],
  [engine.includes("provider='mersal'") && engine.includes('marketing_inquiry_template_id'), 'only an active Mersal template is used for inquiry escalation'],

  [engine.includes('templateParams: values'), 'inquiry alerts pass explicit template params instead of reparsing rendered text'],
  [engine.includes('information_schema.columns') && engine.includes('if (schemaReady) return;'), 'inbox-agent schema uses a read-only fast path before any DDL'],
  [messaging.includes('Array.isArray(input.templateParams)') && messaging.includes('input.templateParams.map'), 'direct WhatsApp supports explicit template params while preserving legacy extraction fallback'],  [engine.includes('compactInquiryTaskName') && engine.includes('templateParamCount > 4') && engine.includes('shortTaskName, executorName, question'), 'compact inquiry template sends short task name, executor, question and wait time while legacy mapping stays compatible'],
  [api.includes('marketingInquiryFirstPhone') && api.includes('marketingInquirySecondPhone') && api.includes('marketingInquiryTemplateId'), 'CRM inbox-agent API persists inquiry settings'],
  [api.includes('تنبيه الاستفسار الثاني لازم يكون بعد التنبيه الأول'), 'second alert must be later than first alert'],
  [api.includes('marketing_inquiry_started_at=case') && api.includes('marketing_inquiry_enabled=false'), 'enabling inquiry alerts starts a fresh rollout window and avoids historical backlog'],
  [ui.includes('تنبيهات استفسارات قسم التنفيذ') && ui.includes('marketingInquiryFirstDelayMinutes') && ui.includes('marketingInquirySecondDelayMinutes'), 'inbox-agent UI exposes 10/20 minute settings'],
  [ui.includes('قالب مرسال الخاص بالاستفسار') && ui.includes('اسم التاسك المختصر') && ui.includes('{{4}}'), 'UI exposes the compact four-variable inquiry Mersal template'],
  [engine.includes('rawWhatsappMessageIdFromWorkerResponse') && engine.includes('mersal_template_missing_whatsapp_wamid'), 'inquiry success requires a raw WhatsApp WAMID instead of Mersal internal message_id'],
  [schema.includes('marketing_inquiry_enabled') && schema.includes('inbox_agent_marketing_inquiry_alerts'), 'clean CRM schema contains inquiry alert configuration and ledger'],
  [migration.includes('marketing_inquiry_first_delay_minutes') && migration.includes('unique(inquiry_id,stage)'), 'deployment migration is additive and idempotent'],
];

let passed = 0;
for (const [ok, label] of checks) {
  assert.ok(ok, label);
  console.log('PASS:', label);
  passed += 1;
}
console.log(`\n${passed} inquiry-alert checks passed`);

// Runtime behavior with all external services stubbed: a 25-minute unanswered
// inquiry must send exactly stage 1 to phone A and stage 2 to phone B in the
// same existing inbox-agent tick, using the selected Mersal template.
(async () => {
  const { createLoader } = require('./marketing-workflow-test-support.cjs');
  const sent = [];
  let ledgerSeq = 0;
  const inquiryId = '00000000-0000-4000-8000-000000000901';
  const itemId = '00000000-0000-4000-8000-000000000902';
  const taskId = '00000000-0000-4000-8000-000000000903';
  const templateId = '00000000-0000-4000-8000-000000000904';
  const askedAt = new Date(Date.now() - 25 * 60_000).toISOString();
  const sql = async (parts, ...values) => {
    const q = parts.join('?').replace(/\s+/g, ' ').trim();
    if (q.includes("to_regclass('marketing.work_item_inquiries')")) return [{ inquiries_ready: true, items_ready: true, tasks_ready: true }];
    if (q.includes('from crm.message_templates')) return [{ id: templateId, provider: 'mersal', is_active: true, content: 'تنبيه استفسار من قسم التنفيذ\nاسم التاسك: {{1}}\nالمنفذ: {{2}}\nالاستفسار: {{3}}\nبانتظار الرد منذ: {{4}}\nيرجى مراجعة الاستفسار والرد عليه من خلال النظام.', name: 'marketing_inquiry' }];
    if (q.startsWith('update crm.inbox_agent_marketing_inquiry_alerts a')) return [];
    if (q.startsWith("update crm.inbox_agent_marketing_inquiry_alerts a set status='failed'")) return [];
    if (q.includes('from marketing.work_item_inquiries q') && q.includes('join marketing.work_items i')) return [{
      inquiry_id: inquiryId, item_id: itemId, task_id: taskId, question: 'هل نعتمد المقاس؟', asked_at: askedAt,
      idea_name: 'المطلوب التجريبي', media_kind: 'video', task_no: 'TSK-000253', task_name: 'تعريفي - بالويب سايت معرض سيارات بالرياض؟ شوف مخزونه قبل تزوره + السعر القديم مشطوب وسعر العرض شامل الضريبة + 5 فكرة أخرى',
      asked_by_name: 'محمود فؤاد', executor_name: 'محمود فؤاد', department_name: 'قسم المونتاج',
    }];
    if (q.startsWith('insert into crm.inbox_agent_marketing_inquiry_alerts')) {
      ledgerSeq += 1;
      return [{ id: `00000000-0000-4000-8000-${String(910 + ledgerSeq).padStart(12, '0')}`, attempts: 1 }];
    }
    if (q.startsWith('select id::text from marketing.work_item_inquiries')) return [{ id: inquiryId }];
    if (q.startsWith('update crm.inbox_agent_marketing_inquiry_alerts')) return [];
    if (q.startsWith('insert into crm.inbox_agent_logs')) return [];
    throw new Error('Unexpected SQL in inquiry runtime test: ' + q + '\nvalues=' + JSON.stringify(values));
  };
  sql.json = (value) => value;

  const load = createLoader(process.cwd(), {
    './_db.js': { getSql: () => sql, tryWithDatabaseAdvisoryLock: async (_key, fn) => fn() },
    './_crm-utils.js': {
      chooseAssignment: async () => null,
      clean: (v) => String(v ?? '').trim(),
      normalizePhone: (v) => String(v ?? '').replace(/\D/g, ''),
      sourceLabel: (v) => String(v ?? ''),
    },
    './_crm-messaging.js': {
      deliverConversationMessage: async () => ({}),
      deliverDirectWhatsapp: async (input) => { sent.push(input); const wamid = `wamid.test.${sent.length}`; return { ok: true, status: 'sent', providerMessageId: wamid, response: { raw: { status: 'success', message_id: 100 + sent.length, message_wamid: wamid } } }; },
    },
    './_crm-lifecycle.js': {
      classifyConversationService: async () => ({}), findLatestServiceRequest: async () => null, canStartNewServiceRequest: () => false,
    },
  });
  const { runMarketingInquiryEscalations } = load('server/_crm-inbox-agent-engine.ts');
  const result = await runMarketingInquiryEscalations({
    marketing_inquiry_enabled: true,
    marketing_inquiry_started_at: new Date(Date.now() - 60 * 60_000).toISOString(),
    marketing_inquiry_template_id: templateId,
    marketing_inquiry_first_delay_minutes: 10,
    marketing_inquiry_first_phone: '0500000001',
    marketing_inquiry_second_delay_minutes: 20,
    marketing_inquiry_second_phone: '0500000002',
  });
  assert.equal(sent.length, 2, '25-minute unanswered inquiry sends both due stages once');
  assert.deepEqual(sent.map(x => x.phone), ['0500000001', '0500000002']);
  assert.match(sent[0].text, /اسم التاسك: تعريفي - بالويب سايت معرض سيارات بالرياض؟/);
  assert.doesNotMatch(sent[0].text, /شوف مخزونه قبل تزوره/);
  assert.doesNotMatch(sent[0].text, /TSK-000253/);
  assert.doesNotMatch(sent[0].text, /المطلوب:/);
  assert.match(sent[0].text, /المنفذ: محمود فؤاد/);
  assert.match(sent[0].text, /الاستفسار: هل نعتمد المقاس؟/);
  assert.match(sent[0].text, /10 دقيقة/);
  assert.deepEqual(sent[0].templateParams, ['تعريفي - بالويب سايت معرض سيارات بالرياض؟', 'محمود فؤاد', 'هل نعتمد المقاس؟', '10 دقيقة']);
  assert.deepEqual(sent[1].templateParams, ['تعريفي - بالويب سايت معرض سيارات بالرياض؟', 'محمود فؤاد', 'هل نعتمد المقاس؟', '20 دقيقة']);
  assert.match(sent[1].text, /20 دقيقة/);
  assert.equal(result.inquiryEscalations, 2);
  assert.equal(result.inquiryFailures, 0);
  assert.equal(result.inquiryLastError, '');
  assert.ok(sent.every(x => x.waitForProvider === true), 'inquiry delivery waits for provider confirmation');
  assert.deepEqual(sent.map(x => x.idempotencyKey), [
    `marketing-inquiry:${inquiryId}:stage:1:attempt:1`,
    `marketing-inquiry:${inquiryId}:stage:2:attempt:1`,
  ]);
  console.log('PASS: runtime 10/20-minute inquiry escalation waits for real Mersal acceptance');
})().catch((error) => { console.error(error); process.exitCode = 1; });


// Runtime failure path: a provider rejection must not be counted as an escalation.
(async () => {
  const { createLoader } = require('./marketing-workflow-test-support.cjs');
  const inquiryId = '00000000-0000-4000-8000-000000000921';
  const templateId = '00000000-0000-4000-8000-000000000924';
  const askedAt = new Date(Date.now() - 15 * 60_000).toISOString();
  let ledgerStatus = '';
  const sql = async (parts, ...values) => {
    const q = parts.join('?').replace(/\s+/g, ' ').trim();
    if (q.includes("to_regclass('marketing.work_item_inquiries')")) return [{ inquiries_ready: true, items_ready: true, tasks_ready: true }];
    if (q.includes('from crm.message_templates')) return [{ id: templateId, provider: 'mersal', is_active: true, content: 'تنبيه {{1}} {{2}} {{3}} {{4}} {{5}} {{6}} نهاية', name: 'task' }];
    if (q.startsWith("update crm.inbox_agent_marketing_inquiry_alerts a set status='failed'")) return [];
    if (q.startsWith('update crm.inbox_agent_marketing_inquiry_alerts a')) return [];
    if (q.includes('from marketing.work_item_inquiries q') && q.includes('join marketing.work_items i')) return [{
      inquiry_id: inquiryId, item_id: '00000000-0000-4000-8000-000000000922', task_id: '00000000-0000-4000-8000-000000000923',
      question: 'هل نعتمد؟', asked_at: askedAt, idea_name: 'فيديو', media_kind: 'video', task_no: 'TSK-FAIL', task_name: 'اختبار فشل',
      asked_by_name: 'منفذ', executor_name: 'منفذ', department_name: 'قسم المونتاج',
    }];
    if (q.startsWith('insert into crm.inbox_agent_marketing_inquiry_alerts')) return [{ id: '00000000-0000-4000-8000-000000000925', attempts: 1 }];
    if (q.startsWith('select id::text from marketing.work_item_inquiries')) return [{ id: inquiryId }];
    if (q.startsWith('update crm.inbox_agent_marketing_inquiry_alerts')) {
      if (q.includes("set status='failed'")) ledgerStatus = 'failed';
      return [];
    }
    if (q.startsWith('insert into crm.inbox_agent_logs')) return [];
    throw new Error('Unexpected SQL in failure test: ' + q + '\nvalues=' + JSON.stringify(values));
  };
  sql.json = (value) => value;
  const load = createLoader(process.cwd(), {
    './_db.js': { getSql: () => sql, tryWithDatabaseAdvisoryLock: async (_key, fn) => fn() },
    './_crm-utils.js': { chooseAssignment: async () => null, clean: (v) => String(v ?? '').trim(), normalizePhone: (v) => String(v ?? '').replace(/\D/g, ''), sourceLabel: (v) => String(v ?? '') },
    './_crm-messaging.js': { deliverConversationMessage: async () => ({}), deliverDirectWhatsapp: async () => ({ ok: true, status: 'sent', providerMessageId: '124', response: { provider_message_id: '124', message_wamid: '124', raw: { status: 'success', message_id: 124 } } }) },
    './_crm-lifecycle.js': { classifyConversationService: async () => ({}), findLatestServiceRequest: async () => null, canStartNewServiceRequest: () => false },
  });
  const { runMarketingInquiryEscalations } = load('server/_crm-inbox-agent-engine.ts');
  const result = await runMarketingInquiryEscalations({
    marketing_inquiry_enabled: true,
    marketing_inquiry_started_at: new Date(Date.now() - 60 * 60_000).toISOString(),
    marketing_inquiry_template_id: templateId,
    marketing_inquiry_first_delay_minutes: 10,
    marketing_inquiry_first_phone: '0500000001',
    marketing_inquiry_second_delay_minutes: 20,
    marketing_inquiry_second_phone: '0500000002',
  });
  assert.equal(result.inquiryEscalations, 0);
  assert.equal(result.inquiryFailures, 1);
  assert.match(result.inquiryLastError, /mersal_template_missing_whatsapp_wamid/);
  assert.equal(ledgerStatus, 'failed');
  console.log('PASS: internal Mersal message_id without raw WhatsApp WAMID is recorded as failure, not false sent');
})().catch((error) => { console.error(error); process.exitCode = 1; });
