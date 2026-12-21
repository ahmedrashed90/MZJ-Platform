import { useEffect } from "react";
import { Link } from "react-router-dom";

export function DataDeletionPage() {
  const code = new URLSearchParams(window.location.search).get("code") || "";
  useEffect(() => {
    document.title = "حذف البيانات | MZJ Platform";
  }, []);

  return (
    <main className="legal-page" dir="rtl">
      <section className="legal-card">
        <header className="legal-header">
          <a className="legal-brand" href="/" aria-label="MZJ Platform">
            <img src="/logo.png" alt="MZJ" />
            <div>
              <strong>MZJ Platform</strong>
              <span>حذف البيانات</span>
            </div>
          </a>
          <span className="legal-date">آخر تحديث: 5 ديسمبر 2026</span>
        </header>

        <div className="legal-intro">
          <h1>طلب حذف البيانات</h1>
          <p>
            توضح هذه الصفحة كيف يحذف صاحب الحساب البيانات التي حصلت عليها MZJ Platform من TikTok أو Snapchat أو Facebook/Instagram
            عند استخدام «النشر المباشر».
          </p>
          {code ? <p><b>تم استلام طلب الحذف. رمز التأكيد: <code dir="ltr">{code}</code></b></p> : null}
        </div>

        <div className="legal-sections">
          <section>
            <h2>1. البيانات المحفوظة</h2>
            <p>
              توكنات الوصول المشفرة، وبيانات الحساب الأساسية (الاسم واسم المستخدم والصورة والمعرف)، وسجل المنشورات التي تم نشرها
              من المنصة وحالتها. لا تحفظ المنصة كلمات المرور.
            </p>
          </section>
          <section>
            <h2>2. طرق الحذف</h2>
            <p>
              (أ) من داخل المنصة: صفحة «النشر المباشر» ← اختر المنصة ← «فصل». يتم حذف التوكنات فورًا وإيقاف أي وصول جديد.
            </p>
            <p>
              (ب) من المنصة نفسها: إلغاء وصول تطبيق MZJ من إعدادات الأمان والتطبيقات المتصلة في TikTok أو Snapchat، أو من
              «التطبيقات ومواقع الويب» في Facebook. عند إزالة التطبيق من Facebook يصلنا طلب الحذف تلقائيًا وتُحذف البيانات المرتبطة.
            </p>
            <p>
              (ج) طلب كامل: يمكن لصاحب الحساب طلب حذف سجل المنشورات والبيانات المرتبطة من خلال مسؤول المنصة في MZJ، ويتم التنفيذ
              خلال 30 يومًا كحد أقصى.
            </p>
          </section>
          <section className="legal-en" dir="ltr">
            <h2>Data deletion instructions</h2>
            <p>
              MZJ Platform stores encrypted access tokens, basic profile information and the history of posts published from the
              platform. To delete this data: (a) open "Direct Publish" in MZJ Platform, choose the platform and click "Disconnect";
              tokens are deleted immediately. (b) Remove the MZJ app from your TikTok, Snapchat or Facebook app settings; Facebook
              removals send us an automatic deletion request. (c) Ask the MZJ platform administrator to delete the remaining post
              history; requests are completed within 30 days.
            </p>
          </section>
        </div>

        <footer className="legal-footer">
          <Link to="/privacy">سياسة الخصوصية</Link>
          <Link to="/terms">الشروط والأحكام</Link>
          <a href="/">MZJ Platform</a>
        </footer>
      </section>
    </main>
  );
}
