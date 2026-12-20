# MZJ Publisher — منتج عام للنشر على تيك توك (2026-12-20)

## ليه
تيك توك رفض طلب الإنتاج لأن التطبيق وُصف كأداة داخلية للشركة («Applications intended strictly for personal, testing, or internal company use are not eligible»). فبنينا منتجاً عاماً حقيقياً: أي صاحب حساب تيك توك يدخل، يرفع فيديو، وينشره على حسابه.

## المسارات الجديدة (كلها عامة، من غير تسجيل دخول للمنصة)
- `/publisher` — الصفحة الرئيسية + «Log in with TikTok» + صفحة النشر بعد الدخول.
- `/publisher/privacy` و `/publisher/terms` — خصوصية وشروط خاصة بالمنتج العام (إنجليزي + ملخص عربي).
- `/api/publisher` و `/api/publisher/callback` — الـAPI ورابط رجوع تيك توك.
- `/api/internal/publisher-cleanup` — كرون كل ساعة (يحتاج `CRON_SECRET` الموجود أصلاً) يمسح الفيديوهات المؤقتة والجلسات المنتهية.

## مفصول تماماً عن «النشر المباشر» الداخلي
جداول جديدة في schema اسمه `publisher` (حسابات، جلسات، حالات OAuth، منشورات). توكن كل مستخدم يتخزن لمستخدمه وبشكل مشفّر. لم يتغير أي ملف من: `_direct-tiktok.ts`، `direct-publish.ts`، BulkPublish، Zernio، Storrito، Windsor، Snapchat، Meta، YouTube. التغييرات في ملفات موجودة محصورة في: `api/index.ts` (3 مسارات)، `_api-permissions.ts` (مسارين عامين)، `App.tsx` (فرع للصفحات العامة)، `vercel.json` (كرون)، `package.json` (الاختبار الجديد).

## اللي لازم تعمله إنت
### في Vercel
- موجود أصلاً ويُستخدم كما هو: `TIKTOK_DIRECT_CLIENT_KEY` و `TIKTOK_DIRECT_CLIENT_SECRET` و `MZJ_PLATFORM_TOKEN_ENCRYPTION_KEY` و `CRON_SECRET` وإعدادات R2.
- جديد (مهم): `PUBLISHER_CONTACT_EMAIL` = إيميل حقيقي للتواصل بخصوص الخصوصية. يظهر في صفحتي الخصوصية والشروط. لو ما اتحط، الصفحات تكتفي بزر «Delete my data».
- اختياري: `PUBLISHER_TIKTOK_REDIRECT_URI` (الافتراضي `<الدومين>/api/publisher/callback`)، `PUBLISHER_TIKTOK_SCOPES` (الافتراضي `user.info.basic,video.publish`)، `PUBLISHER_MAX_VIDEO_MB` (الافتراضي 1024).

### في تطبيق تيك توك (MZJ Marketing)
1. **Login Kit → Redirect URI (Web):** أضف `https://mzj-platform.vercel.app/api/publisher/callback` (الرابط القديم يفضل كما هو).
2. **Web/Desktop URL:** `https://mzj-platform.vercel.app/publisher`
3. **Terms of Service URL:** `https://mzj-platform.vercel.app/publisher/terms`
4. **Privacy Policy URL:** `https://mzj-platform.vercel.app/publisher/privacy`
5. **Scopes:** أبقِ فقط `user.info.basic` و `video.publish`. احذف `user.info.profile` و `user.info.stats` و `video.list` و `video.upload` (التقديم يتأخر لو فيه صلاحيات غير ظاهرة في الفيديو).
6. **الوصف (يجب أن يكون صادقاً):** مثال: «MZJ Publisher lets TikTok creators and businesses upload a video and publish it directly to their own TikTok account, choosing the caption, visibility, and comment/Duet/Stitch settings.»
7. **شرح كل product و scope:** Login Kit لتسجيل الدخول وعرض اسم وصورة الحساب. Content Posting API (Direct Post) لنشر الفيديو الذي يختاره المستخدم بإعداداته.
8. **فيديو demo جديد من الـSandbox** (يظهر نفس الدومين `mzj-platform.vercel.app`): فتح `/publisher` ← Log in with TikTok ← شاشة الموافقة ← اختيار فيديو ← العنوان والخصوصية والتفاعل ← Post ← ظهور رسالة الإرسال. أضف حسابك كـTarget user في الـSandbox قبل التصوير.
9. أعد التقديم بنفسك (الضغط على Submit بإيدك).

## ملاحظات صريحة
- **لم يُجرَّب على تيك توك الحقيقي من عندي.** الاختبارات تغطي منطق الخادم كاملاً بتيك توك وقاعدة بيانات ومخزن وهميين. أول تجربة حقيقية تكون من الـSandbox بحسابك.
- حتى لو اتوافق على التطبيق، تيك توك بيقيّد النشر على «أنا فقط» لأي تطبيق لم يمر بمراجعة Direct Post الخاصة. الصفحة بتبيّن للمستخدم ده تلقائياً.
- لا توجد صفحة إحصائيات في المنتج العام (لا نطلب `video.list` و `user.info.stats`)، فتبويب نتائج تيك توك في «النشر المباشر» الداخلي لن يعمل في الإنتاج بدون هذه الصلاحيات.
- حدود ضد الإساءة: 3 فيديوهات معلّقة و30 رفعاً يومياً لكل حساب، و1GB للفيديو، وMP4/MOV/WebM فقط. الفيديو يُمسح من التخزين فور استلام تيك توك له.
- صفحة الدخول وأزرارها بالإنجليزي مع عناوين عربية، لأن المراجع في تيك توك يقرأ بالإنجليزي.

## الاختبار والبناء
- اختبار جديد: `scripts/test-publisher-tiktok-20261220.cjs` (مضاف لسلسلة `pnpm run build`): الدخول وربط الحالة بالمتصفح، تخزين التوكن مشفراً وجلسة بـhash فقط، عزل الحسابات، حماية الأصل (CSRF)، حدود الرفع، النشر على مراحل مع إعادة فحص صلاحيات الحساب، حذف الفيديو بعد الإرسال، تجديد التوكن، حذف بياناتي، والكرون.
- `pnpm run build` كامل (كل الاختبارات القديمة + tsc + vite) نجح.
