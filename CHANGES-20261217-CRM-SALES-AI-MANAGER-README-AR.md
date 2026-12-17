# مدير المبيعات الذكي (CRM) — المرحلة 1

صفحة جديدة: `CRM ← مدير المبيعات الذكي` على `/crm/sales-agent`. قراءة فقط.

## التبويبات
- اللوحة الحية: عملاء بدون رد، متابعات فات ميعادها، نافذة رد قربت تقفل، إقفال سريع، إقفال بالجملة.
- المناديب: مبيعات، عملاء الفترة، تحويل، مفتوحين، إقفالات، آخر KPI.
- المديرين: حال كل فرع، مين اتقيّم ومين لأ، وايه الواقف عند كل مندوب.
- تحليل المبيعات: حسب الفرع والقسم والمصدر والحالة (نفس بيانات صفحة التقارير).
- الإعدادات (مدير النظام فقط): تشغيل/إيقاف الـAPI (مقفول افتراضياً)، تشغيل/إيقاف التنبيهات.

## الصلاحيات
`crm.sales_agent.view` / `.reps` / `.managers` / `.sales`
بتتسجل في القاعدة تلقائياً مع أول طلب بعد الرفع، وممنوحة افتراضياً لـ admin و system_admin فقط.
نطاق البيانات هو نفس نطاق المستخدم في CRM (مدير الفرع يشوف فرعه).

## التنبيهات
Cron كل ساعة: `/api/internal/sales-agent-alerts-tick` (نفس `CRON_SECRET`). بدون API. لمدير النظام فقط.

## قاعدة البيانات
جدول واحد جديد يتعمل تلقائياً: `crm.sales_agent_settings`. لا تعديل على أي جدول قائم.

## الملفات
جديدة: `server/crm/sales-agent.ts`, `server/crm/_sales-agent-{data,settings,alerts}.ts`,
`server/internal/sales-agent-alerts-tick.ts`, `src/crm/pages/CrmSalesAgentPage.{tsx,css}`,
`scripts/test-crm-sales-agent-20261217.mjs`
معدلة (إضافات ربط فقط): `api/index.ts`, `vercel.json`, `package.json`, `shared/access-control.ts`,
`server/_access-control-schema.ts`, `server/_api-permissions.ts`, `src/App.tsx`, `src/crm/CrmLayout.tsx`,
`src/components/Sidebar.tsx`, `scripts/check-central-access-control-v1190.mjs`
