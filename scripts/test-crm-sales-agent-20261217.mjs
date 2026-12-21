import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const data = read('server/crm/_sales-agent-data.ts');
const settings = read('server/crm/_sales-agent-settings.ts');
const handler = read('server/crm/sales-agent.ts');
const alerts = read('server/crm/_sales-agent-alerts.ts');
const closures = read('server/crm/_sales-agent-closures.ts');

// قراءة فقط: لا كتابة على أي جدول، والاستعلامات داخل معاملة READ ONLY.
assert.match(data, /begin\("read only"/);
assert.doesNotMatch(data, /\b(insert\s+into|delete\s+from|update\s+(crm|core)\.)/i);
for (const source of [settings, handler, alerts, closures]) {
  assert.doesNotMatch(source, /\b(insert\s+into|delete\s+from|update)\s+crm\.(leads|lead_events|messages|conversations|sales_transactions|kpi_evaluations)\b/i);
}

// الـAPI مقفول افتراضياً، والإعدادات لمدير النظام فقط.
assert.match(settings, /api_enabled boolean not null default false/);
assert.match(settings, /catch \{ return false; \}/);
assert.match(handler, /if \(tab === "settings"\) \{\s*if \(!admin\)/);
assert.match(handler, /request\.method === "PUT"\) \{\s*if \(!admin\)/);
assert.match(handler, /isSystemAdministrator\(user\)/);

// الإشعارات لمدير النظام فقط.
assert.match(read('server/crm/_sales-agent-audience.ts'), /ADMIN_ONLY_AUDIENCE = \["00000000-0000-4000-8000-000000000000"\]/);
assert.match(closures, /audienceUserIds: ADMIN_ONLY_AUDIENCE/);
assert.equal((closures.match(/createNotification\(\{/g) || []).length, (closures.match(/\.\.\.base,/g) || []).length);
// الكتابة في تقرير الإقفالات على جدول الوكيل فقط، وتشغيل المراجعة لمدير النظام فقط.
for (const table of closures.matchAll(/(?:insert into|update)\s+((?:crm|core)\.\w+)/g)) assert.equal(table[1], 'crm.sales_agent_closure_reviews');
assert.match(handler, /request\.method === "POST"\) \{\s*if \(!admin\)/);
assert.match(closures, /if \(!key \|\| !\(await isSalesAgentApiEnabled\(\)\)\) return/);
assert.match(alerts, /audienceUserIds: ADMIN_ONLY_AUDIENCE/);
assert.equal((alerts.match(/createNotification\(\{/g) || []).length, (alerts.match(/\.\.\.base,/g) || []).length);

// صلاحية لكل تبويب، مسجلة في الكتالوج وفي القاعدة، وممنوحة لمدير النظام فقط افتراضياً.
const catalog = read('shared/access-control.ts');
const schema = read('server/_access-control-schema.ts');
for (const code of ['view', 'closures', 'reps', 'managers', 'sales'].map((key) => `crm.sales_agent.${key}`)) {
  assert.ok(catalog.includes(`p("${code}"`), code);
  assert.ok(schema.includes(`('${code}',`), code);
  assert.ok(handler.includes(`"${code}"`), code);
}
assert.match(schema, /'crm\.sales_agent\.sales'\)\nwhere r\.code in \('admin','system_admin'\)/);
assert.match(read('server/_api-permissions.ts'), /route === "crm\/sales-agent"/);
assert.match(read('src/App.tsx'), /path="sales-agent" element=\{<PermissionGuard permission="crm\.sales_agent\.view"/);
assert.match(read('src/crm/CrmLayout.tsx'), /\/crm\/sales-agent/);
assert.match(read('src/components/Sidebar.tsx'), /\/crm\/sales-agent/);
assert.match(read('api/index.ts'), /\["crm\/sales-agent", crmSalesAgentHandler\]/);
assert.match(read('api/index.ts'), /\["internal\/sales-agent-alerts-tick"/);
assert.ok(JSON.parse(read('vercel.json')).crons.some((job) => job.path === '/api/internal/sales-agent-alerts-tick'));

// المرحلة 3: الدوام من سيستم الحضور، وكل كتابة جديدة في جداول الوكيل فقط.
const hours = read('server/crm/_sales-agent-hours.ts');
assert.match(hours, /core\.attendance_user_schedules/);
assert.match(hours, /resolveAssignedPeriodTimes/);
assert.doesNotMatch(hours, /\b(insert\s+into|delete\s+from|update\s+(crm|core)\.)/i);
assert.doesNotMatch(read('server/crm/_sales-agent-weekly.ts'), /\b(insert\s+into|delete\s+from|update\s+(crm|core)\.)/i);
for (const [file, own] of [['_sales-agent-feedback.ts', 'crm.sales_agent_feedback'], ['_sales-agent-ask.ts', 'crm.sales_agent_questions']]) {
  for (const table of read(`server/crm/${file}`).matchAll(/(?:insert into|delete from|update)\s+((?:crm|core)\.\w+)/g)) assert.equal(table[1], own);
}
const ask = read('server/crm/_sales-agent-ask.ts');
assert.match(ask, /if \(!\(await isSalesAgentApiEnabled\(\)\)\) throw/);
assert.doesNotMatch(ask, /\btools\s*:/);
assert.match(handler, /tab === "ask"\) \{\s*if \(!admin\)/);
assert.match(handler, /weekly: "crm\.sales_agent\.reps"/);

// التحويل = عملاء اشتروا ÷ عملاء، لا سيارات ÷ عملاء.
assert.match(data, /metrics\.buyers \/ metrics\.total/);
assert.doesNotMatch(data, /conversion: metrics\.salesQuality/);
assert.match(data, /person\.buyers \/ person\.registered/);
assert.doesNotMatch(read('server/crm/_sales-agent-insights.ts'), /getSql|fetch\(/);

// التقرير اليومي: لمدير النظام فقط، قراءة فقط، بدون API، وتنبيهه لمدير النظام فقط.
const daily = read('server/crm/_sales-agent-daily.ts');
assert.doesNotMatch(daily, /\b(insert\s+into|delete\s+from|update\s+(crm|core)\.)/i);
assert.doesNotMatch(daily, /fetch\(|api\.anthropic/);
assert.match(handler, /tab === "daily"\) \{\s*if \(!admin\)/);
assert.match(read('server/crm/_sales-agent-alerts.ts'), /sales_agent_daily_report[\s\S]*ADMIN_ONLY_AUDIENCE|ADMIN_ONLY_AUDIENCE[\s\S]*sales_agent_daily_report/);
assert.match(read('src/crm/pages/CrmSalesAgentPage.tsx'), /key: "daily", label: "التقرير اليومي", icon: Notebook, show: admin/);

// تفكير العملاء: لمدير النظام فقط، جدولها الخاص فقط، مفتاحها مغلق افتراضياً، ويعتمد على تشغيل الـAPI.
const ideas = read('server/crm/_sales-agent-ideas.ts');
for (const table of ideas.matchAll(/(?:insert into|delete from|update)\s+((?:crm|core)\.\w+)/g)) assert.ok(['crm.sales_agent_ideas', 'crm.sales_agent_idea_patterns'].includes(table[1]), table[1]);
assert.match(ideas, /isSalesAgentApiEnabled|apiEnabled/);
assert.match(ideas, /ideasEnabled/);
assert.match(ideas, /on conflict \(lead_id\) do update[\s\S]*where crm\.sales_agent_ideas\.status='failed' and crm\.sales_agent_ideas\.attempts<2/);
assert.match(ideas, /raw_text/);
assert.match(ideas, /create table if not exists crm\.sales_agent_idea_patterns/);
assert.match(ideas, /PATTERN_DAILY_LIMIT/);
assert.match(handler, /body\.action === "patterns"/);
assert.match(read('src/crm/pages/CrmSalesAgentPage.tsx'), /sa-topic-chip/);
assert.match(read('src/crm/pages/CrmSalesAgentPage.tsx'), /لخّص الأنماط دلوقتي/);
assert.match(handler, /tab === "ideas"\) \{\s*if \(!admin\)/);
assert.match(read('server/internal/sales-agent-alerts-tick.ts'), /collectIdeas/);
assert.match(read('server/crm/_sales-agent-settings.ts'), /ideas_enabled boolean[^,]*default false/i);
assert.match(read('src/crm/pages/CrmSalesAgentPage.tsx'), /key: "ideas", label: "تفكير العملاء", icon: Lightbulb, show: admin/);

console.log('crm sales agent: ok');
