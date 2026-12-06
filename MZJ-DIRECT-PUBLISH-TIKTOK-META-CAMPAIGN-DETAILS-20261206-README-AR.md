# MZJ — تفاصيل الحملات داخل النشر المباشر (TikTok وMeta)

## النطاق
- صفحة «النشر المباشر»، قسم الحملات الإعلانية في TikTok وMeta فقط.
- اضغط اسم الحملة لعرض مجموعاتها الإعلانية، ثم اختر المجموعة لعرض كل إعلان متاح؛ اضغط الإعلان لعرض الكرييتيف والصورة أو الفيديو والنص ومعرّفاته وإحصائيات الفترة.
- يُحمّل النظام التفاصيل عند فتح الحملة؛ لا توجد عمليات تعديل أو إيقاف أو إنشاء للحملات في هذا المسار.
- يستخدم الربط الحالي لـTikTok for Business وMeta الموجود داخل «النشر المباشر». لا يحتاج إلى تعديل التوكنات أو قاعدة البيانات.
- بيانات الإعلان مستقلة عن إجمالي الحملة؛ لا تُجمع صور الكاروسيل كإعلانات جديدة، والمؤشرات غير المتاحة تظهر «—».
- قد لا تتيح المنصة رابط تشغيل الفيديو أو بعض المؤشرات؛ تُعرض البيانات التي أرجعتها فقط مع التحذير المناسب.

## ملفات التغيير
- src/marketing/pages/DirectPublishPage.tsx
- src/marketing/pages/direct-publish.css
- server/marketing/direct-publish.ts
- server/_direct-tiktok-ads.ts
- server/_direct-meta.ts
- scripts/test-direct-campaign-drilldown-20261206.cjs (اختبار جديد)

## الفحص
- PASS: node scripts/test-direct-campaign-drilldown-20261206.cjs
- PASS: node scripts/check-direct-social-publish-v11919.mjs
- PASS: node scripts/check-api-imports.mjs
- PASS: node scripts/check-no-merge-conflicts.mjs
- PASS: TypeScript/TSX syntax parse for modified source files.
- لم يكتمل فحص Build الإنتاجي: اعتماديات المشروع لم تتوفر كاملة في بيئة الفحص (npm cache/network).
- لم يتم اختبار الاتصال المباشر بحسابات إعلانات المستخدم، ولم يُنفّذ نشر على Vercel.
