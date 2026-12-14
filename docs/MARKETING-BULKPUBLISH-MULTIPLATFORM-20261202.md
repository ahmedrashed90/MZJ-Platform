# النشر عبر BulkPublish: TikTok وLinkedIn وSnapchat (+ Google Business وX)

## التوزيع
- **مباشرة من المنصة:** Facebook وInstagram وYouTube (Meta Graph وYouTube API) — لم يتغير.
- **عبر BulkPublish:** TikTok وLinkedIn وSnapchat. Google Business وX مجهزتان في نفس الطبقة وتعملان فور ربط الحساب في BulkPublish.

## الإعداد (Vercel فقط)
- `BULKPUBLISH_API_KEY` (مفتاح واحد). القنوات تُكتشف تلقائيًا من `/api/channels` حسب المنصة؛ لا يوجد معرّف قناة ثابت.
- اختياري عند وجود أكثر من قناة لنفس المنصة: `BULKPUBLISH_PUBLISH_{TIKTOK|LINKEDIN|SNAPCHAT|GOOGLE|X}_CHANNEL_ID`.
- مفتاح تحليلات Snapchat المنفصل (`BULKPUBLISH_SNAPCHAT_API_KEY`) لم يتغير.
- الخطة المجانية (10 طلبات API يوميًا) لا تكفي؛ يلزم Pro.

## أنواع النشر
| المنصة | الوسائط | نوع BulkPublish |
|---|---|---|
| TikTok | فيديو واحد أو 1–35 صورة | video / photo_slideshow |
| LinkedIn | صورة أو فيديو، أو 2–20 صورة | post / multi_image |
| Snapchat | ملف واحد فقط | Story (بدون كابشن) أو Spotlight للفيديو (الوصف حتى 160 حرفًا، يُقصّ تلقائيًا ويُسجَّل `captionTruncated`) |
| Google Business | صورة واحدة | standard (حتى 1500 حرف) |
| X | حتى 4 صور أو فيديو | نص حتى 280 حرفًا |

## السلوك
- «تفعيل النشر»: يُجدول المنشور عند BulkPublish في تاريخه ووقته المعتمد؛ «نشر الآن»: يُجدول بعد 4 دقائق (BulkPublish يقبل مواعيد مستقبلية فقط).
- نجاح الإرسال = «مجدول» وليس «منشور». الـcron يتحقق بعد موعد النشر بـ3 دقائق ويحوّل الحالة إلى «منشور» ويسجّل الرابط تلقائيًا (publish_result.url). زر «التحقق من حالة النشر» يدويًا متاح.
- تغيير الموعد يعدّل نفس المنشور عند BulkPublish دون إنشاء منشور جديد.
- لا إعادة محاولة تلقائية عند الغموض؛ الحالة تصبح `verification_required`.
