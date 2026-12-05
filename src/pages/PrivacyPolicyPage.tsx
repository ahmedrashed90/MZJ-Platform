import { useEffect } from "react";
import { Link } from "react-router-dom";

export function PrivacyPolicyPage() {
  useEffect(() => {
    document.title = "سياسة الخصوصية | MZJ Platform";
  }, []);

  return (
    <main className="legal-page" dir="rtl">
      <section className="legal-card">
        <header className="legal-header">
          <a className="legal-brand" href="/" aria-label="MZJ Platform">
            <img src="/logo.png" alt="MZJ" />
            <div>
              <strong>MZJ Platform</strong>
              <span>سياسة الخصوصية</span>
            </div>
          </a>
          <span className="legal-date">آخر تحديث: 5 ديسمبر 2026</span>
        </header>

        <div className="legal-intro">
          <h1>سياسة الخصوصية</h1>
          <p>
            توضح هذه السياسة كيفية جمع واستخدام وحماية البيانات عند استخدام MZJ Platform، بما في ذلك
            عمليات رفع الملفات وتحميلها وإدارتها من خلال خدمات Google Drive المربوطة بالمنصة.
          </p>
        </div>

        <div className="legal-sections">
          <section>
            <h2>1. البيانات التي تعالجها المنصة</h2>
            <p>
              قد تعالج المنصة بيانات الحساب الوظيفي، الصلاحيات، بيانات المهام والحملات والأجندة،
              وسجلات التشغيل، إضافة إلى الملفات التي يرفعها المستخدمون أو يديرونها من خلال المنصة.
            </p>
          </section>

          <section>
            <h2>2. استخدام Google Drive وGoogle API</h2>
            <p>
              عند ربط حساب Google بالمنصة، تستخدم MZJ Platform صلاحيات Google Drive اللازمة لتخزين
              الملفات وإنشاء المجلدات وتحميل الملفات وحذفها وإدارتها ضمن سير العمل الخاص بالمنصة.
              لا تستخدم المنصة وصول Google Drive لقراءة أو إدارة ملفات خارج النطاق الذي يستخدمه التطبيق
              إلا بقدر ما تسمح به الصلاحية التي وافق عليها مالك الحساب.
            </p>
            <p>
              استخدام البيانات المستلمة من Google APIs يلتزم بسياسة بيانات مستخدمي خدمات Google API،
              بما في ذلك متطلبات الاستخدام المحدود (Limited Use).
            </p>
          </section>

          <section>
            <h2>3. الغرض من استخدام البيانات</h2>
            <p>
              تستخدم البيانات لتشغيل وظائف المنصة، إدارة المهام والصلاحيات، تنظيم ملفات العمل، تنفيذ
              عمليات الرفع والتحميل، دعم النشر والتسليم، حفظ السجلات التشغيلية، وتحسين استقرار وأمان الخدمة.
            </p>
          </section>

          <section>
            <h2>4. مشاركة البيانات</h2>
            <p>
              لا نبيع البيانات الشخصية أو بيانات Google للمعلنين. قد تتم معالجة البيانات بواسطة مزودي
              الخدمات اللازمين لتشغيل المنصة، مثل خدمات الاستضافة وقواعد البيانات والتخزين، بالقدر المطلوب
              لتقديم الخدمة وبما يتوافق مع الصلاحيات الممنوحة.
            </p>
          </section>

          <section>
            <h2>5. حفظ الملفات وحذفها</h2>
            <p>
              تظل الملفات محفوظة وفق متطلبات العمل إلى أن يتم حذفها بواسطة المستخدم المخول أو مسؤول
              النظام أو وفق سياسة الاحتفاظ الداخلية. الملفات الجديدة المخزنة على Google Drive يمكن إدارتها
              أو حذفها من خلال وظائف المنصة المخصصة لذلك.
            </p>
          </section>

          <section>
            <h2>6. إلغاء الوصول إلى Google</h2>
            <p>
              يمكن لمالك حساب Google إلغاء وصول MZJ Platform في أي وقت من إعدادات أمان حساب Google.
              يؤدي إلغاء الوصول إلى منع المنصة من تنفيذ عمليات جديدة على Google Drive إلى أن تتم إعادة الربط.
            </p>
          </section>

          <section>
            <h2>7. TikTok وSnapchat وFacebook/Instagram (النشر المباشر)</h2>
            <p>
              عند ربط حساب TikTok أو Snapchat أو صفحة Facebook وحساب Instagram من صفحة «النشر المباشر»، تحصل المنصة
              بموافقة صاحب الحساب على توكنات وصول مشفرة وبيانات الحساب الأساسية (الاسم، اسم المستخدم، الصورة، المعرف)
              والإحصائيات العامة للحساب والمنشورات (مثل المتابعين والمشاهدات والإعجابات والتعليقات والمشاركات)،
              وبيانات الحملات الإعلانية للقراءة فقط في Snapchat وMeta.
            </p>
            <p>
              تُستخدم هذه البيانات فقط لنشر المحتوى الذي يختاره ويؤكده المستخدم المخول على حساب الشركة، ومتابعة حالة
              النشر وعرض النتائج داخل المنصة. لا يتم نشر أي محتوى دون إجراء صريح من المستخدم، ولا تُباع البيانات أو
              تُشارك مع أطراف أخرى، ولا تُستخدم لأغراض إعلانية خارج المنصة. تُحفظ التوكنات مشفرة (AES-256) ويمكن
              فصل الحساب في أي وقت من المنصة أو من إعدادات التطبيقات المتصلة في TikTok أو Snapchat أو Facebook، وعندها
              تُحذف التوكنات المحفوظة. تفاصيل طلب حذف البيانات متاحة في <Link to="/data-deletion">صفحة حذف البيانات</Link>.
            </p>
            <p className="legal-en" dir="ltr">
              Direct publishing (TikTok, Snapchat, Facebook/Instagram): with the account owner's authorization MZJ Platform stores
              encrypted access tokens, basic profile information (name, username, avatar, ID), account and post statistics, and
              read-only ad campaign data (Snapchat, Meta). This data is used only to publish content that an authorized MZJ user
              selects and confirms, to track publishing status, and to show results inside the platform. Nothing is posted without
              an explicit user action. Data is not sold, shared with third parties or used for advertising. Disconnecting the
              account deletes the stored tokens. See the <Link to="/data-deletion">data deletion page</Link>.
            </p>
          </section>

          <section>
            <h2>8. حماية البيانات</h2>
            <p>
              نستخدم ضوابط وصول وصلاحيات وإجراءات تقنية وتنظيمية مناسبة لحماية البيانات من الوصول غير
              المصرح به أو التعديل أو الإفصاح أو الفقد. ومع ذلك، لا توجد وسيلة تخزين أو نقل إلكتروني تضمن
              أمانًا مطلقًا بنسبة 100%.
            </p>
          </section>

          <section>
            <h2>9. حقوق المستخدم والتواصل</h2>
            <p>
              يمكن للمستخدم المخول طلب الاستفسار عن بياناته أو تصحيحها أو حذفها وفق الصلاحيات والسياسات
              المعمول بها داخل المنشأة. للاستفسارات المتعلقة بالخصوصية أو تكامل Google، استخدم قنوات الدعم
              الرسمية المرتبطة بـ MZJ Platform أو بيانات التواصل المعروضة في شاشة موافقة Google OAuth.
            </p>
          </section>

          <section>
            <h2>10. تحديثات السياسة</h2>
            <p>
              قد يتم تحديث هذه السياسة عند تغيير وظائف المنصة أو مزودي الخدمات أو المتطلبات النظامية.
              يظهر تاريخ آخر تحديث أعلى هذه الصفحة.
            </p>
          </section>
        </div>

        <footer className="legal-footer">
          <Link to="/terms">الشروط والأحكام</Link>
          <Link to="/data-deletion">حذف البيانات</Link>
          <a href="/">MZJ Platform</a>
        </footer>
      </section>
    </main>
  );
}
