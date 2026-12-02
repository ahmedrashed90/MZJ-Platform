# إصلاحات النشر 2026-12-02 (ب)
- BulkPublish: قراءة Media ID من `file.id` (الشكل الفعلي للرد)، وحذف ملفات الرفع تلقائيًا لو فشل إنشاء المنشور، و`deleteMediaAfterPublish` لتحرير المساحة بعد النشر، ورسالة واضحة لامتلاء المساحة.
- Instagram: رفع الفيديو كبايتات كاملة، وعند رفض Meta («Request processing failed») يُعاد بحاوية جديدة عبر video_url.
- رسالة ستوري تيك توك (غير مدعوم في BulkPublish).
- Instagram: الرجوع لـvideo_url يعمل لكل المصادر (Google Drive/Zoho) عبر رابط التسليم الموقّع.
