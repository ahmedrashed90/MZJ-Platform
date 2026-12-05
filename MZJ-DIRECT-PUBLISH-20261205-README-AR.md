# النشر المباشر — TikTok + Snapchat + Facebook/Instagram (5 ديسمبر 2026)

صفحة جديدة في سيستم التسويق: **/marketing/direct-publish** («النشر المباشر» في القائمة).
مستقلة تمامًا عن «ربط المنصات» القديم وBulkPublish وZernio وStorrito وWindsor. لم يتم تعديل أي ربط قديم.

## ما الجديد
- **جداول جديدة** (تُنشأ تلقائيًا أول استخدام): `marketing.direct_social_connections`، `direct_social_oauth_states`، `direct_social_posts`، `direct_social_events`، `direct_social_schema_state`.
- **مفاتيح جديدة منفصلة** لكل منصة (لا تستخدم `TIKTOK_CLIENT_KEY` ولا `META_APP_ID` القديمة).
- لكل منصة تبويب فيه: ربط / إعادة ربط / فصل، نشر، سجل النشر وحالته، النتائج، والحملات لسناب وميتا (قراءة فقط).
- **TikTok:** Direct Post بالرفع المباشر (FILE_UPLOAD على أجزاء)، مع متابعة الحالة.
  - الواجهة مطابقة لمتطلبات مراجعة TikTok:
    - بيانات الحساب واسمه تُقرأ قبل كل نشر.
    - الخصوصية من غير اختيار افتراضي.
    - التعليق والدويت والستيتش مقفولة افتراضيًا.
    - الإفصاح التجاري: Your brand / Branded content.
    - نص الموافقة على Music Usage Confirmation وBranded Content Policy.
    - رسالة «قد يستغرق دقائق».
  - النتائج: المتابعون والإعجابات وآخر 20 فيديو بالمشاهدات والتفاعل.
- **Snapchat:**
  - النشر: ستوري، ستوري محفوظة، سبوتلايت (رفع مشفر AES حسب متطلبات Snap، على أجزاء).
  - النتائج: إحصائيات الحساب (إجمالي وآخر 28 يوم) وإحصائيات كل سبوتلايت.
  - الحملات الإعلانية: الظهور والسوايب والمشاهدات والصرف.
- **Meta (تطبيق جديد):**
  - النشر: فيديو أو صورة لصفحة فيسبوك، وريلز أو صورة لإنستجرام.
  - النتائج: المتابعون وآخر المنشورات بالتفاعل، وإحصائيات منشورات إنستجرام.
  - الحملات: الظهور والوصول والنقرات وCTR والعملاء والصرف.
  - اختيار الصفحة متاح لو الحساب بيدير أكثر من صفحة.
- **صفحات قانونية:**
  - تحديث `/privacy` و`/terms` بفقرة TikTok وSnapchat وMeta (عربي وإنجليزي).
  - صفحة جديدة `/data-deletion`.
- **الصلاحيات** (نفس الصلاحيات الحالية، بدون صلاحيات جديدة):
  - مشاهدة الصفحة: `marketing.platforms.view`
  - الربط والفصل: `marketing.connections.manage`
  - النشر: `marketing.publish.now`

## متغيرات Vercel (تضيفها أنت — لا ترسل القيم السرية في الشات)
| المتغير | القيمة |
|---|---|
| `TIKTOK_DIRECT_CLIENT_KEY` | Client key لتطبيق TikTok الجديد (Sandbox الآن، ثم Production بعد الموافقة) |
| `TIKTOK_DIRECT_CLIENT_SECRET` | Client secret لنفس التطبيق |
| `SNAPCHAT_CLIENT_ID` | `40541980-7c91-4860-8b20-2aecdd0787e4` |
| `SNAPCHAT_CLIENT_SECRET` | من صفحة تطبيق Snap |
| `SNAPCHAT_ORGANIZATION_ID` | `880511a4-f963-413c-abd4-101d2ac2929e` |
| `META_DIRECT_APP_ID` | App ID لتطبيق ميتا الجديد |
| `META_DIRECT_APP_SECRET` | App secret لتطبيق ميتا الجديد |
| `META_DIRECT_CONFIG_ID` | اختياري: Configuration ID لو التطبيق Facebook Login for Business |

متغيرات موجودة بالفعل ومطلوبة: `MZJ_PLATFORM_TOKEN_ENCRYPTION_KEY` و`MZJ_PUBLIC_BASE_URL` ومتغيرات تخزين R2.

متغيرات اختيارية:
- `TIKTOK_DIRECT_SCOPES` الافتراضي: `user.info.basic,user.info.profile,user.info.stats,video.list,video.publish`
- `SNAPCHAT_SCOPES` الافتراضي: `snapchat-profile-api snapchat-marketing-api`
- `META_DIRECT_SCOPES`
- `META_DIRECT_GRAPH_VERSION` الافتراضي: `v25.0`
- `*_REDIRECT_URI` للتجاوز فقط

## روابط تُسجَّل في المنصات
| المنصة | الرابط |
|---|---|
| TikTok Redirect URI | `https://mzj-platform.vercel.app/api/tiktok/callback` |
| Snapchat Redirect URI | `https://mzj-platform.vercel.app/api/snapchat/callback` |
| Meta Valid OAuth Redirect URI | `https://mzj-platform.vercel.app/api/meta/callback` |
| Meta Data Deletion Callback | `https://mzj-platform.vercel.app/api/meta/data-deletion` |
| Privacy / Terms / Data deletion | `/privacy` ، `/terms` ، `/data-deletion` |

## ملاحظات تشغيل
- **TikTok قبل الموافقة (Sandbox):**
  - النشر يقبل خصوصية «Only me» فقط.
  - الحساب لازم يكون **خاص (Private)** وقت التجربة، وإلا TikTok يرجع `unaudited_client_can_only_post_to_private_accounts`.
  - بعد موافقة الإنتاج تتغير المفاتيح لمفاتيح Production، والنشر يبقى عام.
- **Snapchat:** النشر على Public Profile يتطلب موافقة Snap (allowlist، الطلب مرسل). الحملات تعمل بنفس الربط.
- **ميتا:**
  - تطبيق ميتا الجديد يحتاج App Review للصلاحيات: `pages_manage_posts`، `instagram_content_publish`، `ads_read`، `read_insights`، وغيرها.
  - قبل المراجعة، يعمل فقط مع حسابات لها دور في التطبيق.
  - منشورات فيديو ميتا وإنستجرام تُستكمل عند متابعة الحالة. الصفحة تتابعها تلقائيًا بعد النشر، وزر «تحديث الحالات» يكمل أي منشور معلق.
- الملفات تُرفع أولاً إلى R2 الخاص (`marketing/direct-publish/...`)، ثم يرسلها السيرفر للمنصة.

## الفحوصات
- `scripts/check-direct-social-publish-v11919.mjs`: مضاف لسلسلة `typecheck`. يتحقق من:
  - الفصل عن الربط القديم والمسارات والصلاحيات.
  - متطلبات واجهة TikTok.
  - صحة تشفير Snapchat المجزأ.
- تم تشغيل `pnpm run build` كاملاً بنجاح (كل الفحوصات + tsc + vite build).

## تحديث 5 ديسمبر 2026 (مساءً)
- حملات Meta: كل الحسابات الإعلانية مرة واحدة (أو حساب محدد)، مع تقليب كامل للصفحات (مش أول 25 بس)، وفترات جاهزة أو فترة مخصصة.
  - الفلاتر: الحالة، الهدف، بحث، "عليها صرف/ظهور فقط"، ترتيب، تصدير CSV.
  - الإجماليات بتتحسب لكل عملة لوحدها. الحسابات اللي فيها حملات بتظهر أولاً في القائمة.
- ستوري فيسبوك (صفحة) وإنستجرام من النشر المباشر: صورة أو فيديو من 3 إلى 60 ثانية، بدون كابشن.
- توسيط وتنسيق تبويبات النشر / النتائج / الحملات.
- ستوري TikTok غير متاح في TikTok Content Posting API الرسمي.

## حملات TikTok (TikTok for Business — قراءة فقط)
تطبيق جديد ومستقل على https://business-api.tiktok.com/portal (Developer → My Apps → Create App).
- Advertiser redirect URL: `https://mzj-platform.vercel.app/api/tiktok-ads/callback`
- الصلاحيات المطلوبة (قراءة بس): Ad Account Management، Ads Management (Read)، Reporting.
- متغيرات Vercel:
  - `TIKTOK_ADS_DIRECT_APP_ID`
  - `TIKTOK_ADS_DIRECT_SECRET`
  - `TIKTOK_ADS_DIRECT_REDIRECT_URI` (اختياري)
- الربط من: النشر المباشر ← TikTok ← الحملات ← «ربط TikTok for Business».
- قاعدة البيانات: المخطط v2 بيضيف `tiktok_ads` لقيود الجداول تلقائياً.
- مستقل عن «تقارير الحملات» (TikTok Ads MCP)، واللي محصلش فيه أي تغيير.
