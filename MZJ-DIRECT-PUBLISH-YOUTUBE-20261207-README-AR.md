# إضافة YouTube إلى «النشر المباشر» — 2026-12-07

تبويب رابع في صفحة النشر المباشر: **YouTube** (ربط، نشر فيديو، نتائج القناة). لا حملات لليوتيوب في هذه الصفحة.
الربط القديم لليوتيوب في «ربط المنصات» وباقي التكاملات (BulkPublish / Zernio / Storrito / Windsor وتيك توك وسناب وميتا) لم تتغير.

## ما الذي تغيّر
- `server/_direct-youtube.ts` (جديد): OAuth (offline + PKCE) بصلاحيتين فقط `youtube.upload` و `youtube.readonly`، رفع Resumable على أجزاء 16MB مع استئناف عند الانقطاع، متابعة حالة المعالجة، نتائج القناة وآخر 20 فيديو، فصل الربط مع revoke.
- `server/_direct-social.ts`: مزوّد `youtube` + schema v3 (تلقائي، يضيف youtube لقيود الجداول).
- `server/marketing/direct-publish.ts` و `api/index.ts` و `server/_api-permissions.ts`: ربط الـ router والـ callback العام `/api/youtube/callback`.
- `src/marketing/pages/DirectPublishPage.tsx`: تبويب YouTube (عنوان، وصف، وسوم، تصنيف، لغة، خصوصية، «موجّه للأطفال» إلزامي، إشعار المشتركين، ذكاء اصطناعي، موافقة على الشروط) + نتائج.
- `src/pages/PrivacyPolicyPage.tsx`: فقرة YouTube API Services وروابط شروط YouTube وسياسة Google (مطلوبة في التحقق).
- `scripts/check-direct-social-publish-v11919.mjs`: فحوصات YouTube (داخل `typecheck`).

## متغيرات Vercel (تضيفها أنت)
- `YOUTUBE_DIRECT_CLIENT_ID`
- `YOUTUBE_DIRECT_CLIENT_SECRET`
- اختياري: `YOUTUBE_DIRECT_REDIRECT_URI` (الافتراضي `https://mzj-platform.vercel.app/api/youtube/callback`) و `YOUTUBE_DIRECT_SCOPES`.
(نفس `MZJ_PLATFORM_TOKEN_ENCRYPTION_KEY` و `MZJ_PUBLIC_BASE_URL` وإعدادات R2 المستخدمة أصلًا.)

## في Google Cloud
أضف إلى OAuth client «MZJ Platform YouTube» (Authorized redirect URIs):
`https://mzj-platform.vercel.app/api/youtube/callback`
(اترك الرابط القديم كما هو. هكذا يبقى client واحد فقط للتحقق.)

## ملاحظات
- قبل التحقق/الـ Audit: أي فيديو بخصوصية «عام» يحوّله YouTube تلقائيًا إلى «خاص»؛ الصفحة تعرض تنبيهًا بذلك في تبويب النتائج.
- حصة YouTube: الرفع الواحد 1600 وحدة من 10,000 يوميًا (حوالي 6 فيديوهات).
- بعد النشر والـ build على Vercel: اربط من تبويب YouTube، ثم سجّل فيديو التحقق من نفس الصفحة.

## الفحوصات
`pnpm run build` (كل الفحوصات + tsc + vite build) نجح بالكامل.
