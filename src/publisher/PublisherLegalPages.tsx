import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { PublisherShell } from "./PublisherPage";
import { loadSession } from "./publisherApi";

const UPDATED = "December 20, 2026";

function useContact() {
  const [email, setEmail] = useState("");
  useEffect(() => { loadSession().then((session) => setEmail(session.contactEmail || "")).catch(() => undefined); }, []);
  return email;
}

function Contact({ email }: { email: string }) {
  return email
    ? <>You can contact us at <a href={`mailto:${email}`}>{email}</a>.</>
    : <>You can also delete your data yourself at any time from the <Link to="/publisher">MZJ Publisher</Link> page using “Delete my data”.</>;
}

export function PublisherPrivacyPage() {
  const email = useContact();
  useEffect(() => { document.title = "Privacy Policy — MZJ Publisher"; }, []);
  return (
    <PublisherShell>
      <article className="pub-card pub-legal">
        <h1>Privacy Policy</h1>
        <p className="pub-muted">MZJ Publisher · Last updated: {UPDATED}</p>
        <p>MZJ Publisher (“we”, “us”) is a web service operated by Mohammed Bin Dhaar Al-Ajmi Cars (MZJ), Riyadh, Saudi Arabia. It lets you upload a video and publish it to your own TikTok account. This policy explains what we collect, why, and the choices you have.</p>

        <h2>1. What we collect</h2>
        <ul>
          <li><b>TikTok account details</b> — your TikTok Open ID, display name and profile picture, received when you log in with TikTok (permission <code>user.info.basic</code>).</li>
          <li><b>TikTok access tokens</b> — the tokens TikTok gives us so we can post on your behalf (permission <code>video.publish</code>). They are stored encrypted.</li>
          <li><b>Content you submit</b> — the video file you upload, the caption, and the visibility and interaction settings you choose, plus the status of each post.</li>
          <li><b>A session cookie</b> — a strictly necessary cookie that keeps you logged in (and a short-lived one used during login to protect against forged requests).</li>
        </ul>
        <p>We do not collect your email address, phone number or password. We do not use advertising or analytics cookies, and we do not track you across other sites.</p>

        <h2>2. How we use it</h2>
        <p>Only to run the service: to log you in, to show which TikTok account you are posting to, and to send the videos you choose to TikTok with the settings you choose. We never post anything unless you press “Post”. We do not read your TikTok messages, followers or existing videos.</p>

        <h2>3. Who receives it</h2>
        <p>We do not sell your data and we do not share it for advertising. Your video and settings are sent to TikTok to publish them. We rely on infrastructure providers to operate the service (web hosting, database, and file storage), who process data only on our behalf.</p>

        <h2>4. How long we keep it</h2>
        <ul>
          <li><b>Video files</b> are deleted from our storage as soon as TikTok has received them, or if the upload fails. Unfinished uploads are removed automatically within about a day.</li>
          <li><b>Account, tokens and post history</b> are kept until you delete them or revoke access (see below).</li>
          <li><b>Login sessions</b> expire after 14 days.</li>
        </ul>

        <h2>5. Your choices and deleting your data</h2>
        <p>You can delete your data at any time from the MZJ Publisher page using <b>Delete my data</b>. This revokes our access to your TikTok account and erases your login, post history and any stored video files. Videos that were already posted on TikTok stay on TikTok and are managed in the TikTok app. You can also remove our access from TikTok under <i>Settings and privacy → Security and permissions → Apps and services permissions</i>. <Contact email={email} /></p>

        <h2>6. Security</h2>
        <p>Tokens are encrypted at rest, connections use HTTPS, and your files are stored privately and are never public. No system is perfectly secure, but we limit access to what is needed to operate the service.</p>

        <h2>7. Children</h2>
        <p>MZJ Publisher is not intended for children under 13, or under the minimum age required by TikTok in your country.</p>

        <h2>8. Changes</h2>
        <p>We may update this policy and will change the date above when we do.</p>

        <section className="pub-ar" dir="rtl">
          <h2>ملخص بالعربية</h2>
          <p>MZJ Publisher خدمة تتيح لك رفع فيديو ونشره على حسابك في تيك توك. نحفظ فقط بيانات حسابك الأساسية (المعرّف والاسم والصورة) ورموز الوصول مشفّرة، والفيديو الذي ترفعه مؤقتاً حتى يستلمه تيك توك، وإعدادات المنشور وحالته. لا نبيع بياناتك ولا نستخدمها للإعلانات ولا ننشر شيئاً دون ضغطك على «نشر». يمكنك في أي وقت حذف بياناتك بالكامل من صفحة الخدمة عبر «حذف بياناتي»، ما يلغي وصولنا إلى حسابك ويمسح سجلاتك وملفاتك. الفيديوهات المنشورة سابقاً تبقى على تيك توك.</p>
        </section>
      </article>
    </PublisherShell>
  );
}

export function PublisherTermsPage() {
  const email = useContact();
  useEffect(() => { document.title = "Terms of Service — MZJ Publisher"; }, []);
  return (
    <PublisherShell>
      <article className="pub-card pub-legal">
        <h1>Terms of Service</h1>
        <p className="pub-muted">MZJ Publisher · Last updated: {UPDATED}</p>
        <p>These terms govern your use of MZJ Publisher, operated by Mohammed Bin Dhaar Al-Ajmi Cars (MZJ), Riyadh, Saudi Arabia. By logging in you agree to them.</p>

        <h2>1. The service</h2>
        <p>MZJ Publisher lets you upload a video and publish it to your own TikTok account using TikTok’s official Content Posting API. We only post what you submit, with the settings you choose, when you press “Post”.</p>

        <h2>2. Your account and TikTok</h2>
        <p>You log in with your TikTok account and must be allowed to use it. Your use of TikTok remains subject to TikTok’s own <a href="https://www.tiktok.com/legal/page/global/terms-of-service/en" target="_blank" rel="noreferrer">Terms of Service</a> and <a href="https://www.tiktok.com/community-guidelines/en" target="_blank" rel="noreferrer">Community Guidelines</a>. By posting you also agree to TikTok’s <a href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en" target="_blank" rel="noreferrer">Music Usage Confirmation</a> (and the Branded Content Policy where you disclose branded content). TikTok may limit, delay or reject posts; we cannot control that.</p>

        <h2>3. Your content</h2>
        <p>You keep ownership of your videos. You confirm that you own or have the rights to everything you post, that it does not infringe anyone’s rights, and that it is lawful. You are responsible for the content you post and for disclosing paid or promotional content correctly.</p>

        <h2>4. Acceptable use</h2>
        <p>Do not use the service to post unlawful, harmful, deceptive or infringing content, to spam, to try to bypass TikTok’s limits or our limits (for example the daily upload limit), or to interfere with the service or other users.</p>

        <h2>5. Availability</h2>
        <p>The service is provided “as is”, without guarantees of availability or that every post will be published. We may change, limit or stop the service, or restrict access if these terms are broken.</p>

        <h2>6. Ending your use</h2>
        <p>You can stop at any time and delete your data from the MZJ Publisher page using “Delete my data”. How we handle your data is described in our <Link to="/publisher/privacy">Privacy Policy</Link>.</p>

        <h2>7. Liability</h2>
        <p>To the extent permitted by law, we are not liable for indirect or consequential losses, or for content you post or actions taken by TikTok.</p>

        <h2>8. Contact</h2>
        <p><Contact email={email} /></p>

        <section className="pub-ar" dir="rtl">
          <h2>ملخص بالعربية</h2>
          <p>MZJ Publisher تتيح لك رفع فيديو ونشره على حسابك في تيك توك عبر واجهة تيك توك الرسمية، ولا ننشر شيئاً إلا عند ضغطك على «نشر». أنت مسؤول عن المحتوى وحقوقه والإفصاح عن المحتوى الترويجي، وتلتزم بشروط تيك توك. الخدمة مقدّمة كما هي دون ضمان نشر كل منشور، ويمكنك التوقف وحذف بياناتك في أي وقت.</p>
        </section>
      </article>
    </PublisherShell>
  );
}
