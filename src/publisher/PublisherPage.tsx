import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import "./publisher.css";
import {
  LOGIN_ERRORS, PublisherApiError, loadSession, publisherAction,
  type PublisherCreator, type PublisherPost, type PublisherSession,
} from "./publisherApi";

type Selected = { file: File; url: string; durationSec: number | null; width: number | null; height: number | null };
type Notice = { type: "error" | "success" | "info"; text: string } | null;

const PRIVACY_LABELS: Record<string, string> = {
  PUBLIC_TO_EVERYONE: "Everyone · الجميع",
  MUTUAL_FOLLOW_FRIENDS: "Friends · الأصدقاء",
  FOLLOWER_OF_CREATOR: "Followers · المتابعون",
  SELF_ONLY: "Only me · أنا فقط",
};
const STATUS_LABELS: Record<PublisherPost["status"], string> = {
  draft: "Draft",
  uploading: "Uploading",
  processing: "Processing on TikTok",
  published: "Published",
  failed: "Failed",
};
const ACCEPT = "video/mp4,video/quicktime,video/webm";

function bytes(value: number) {
  if (!value) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let size = value;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) { size /= 1024; index += 1; }
  return `${size.toLocaleString("en-US", { maximumFractionDigits: 1 })} ${units[index]}`;
}
function wait(ms: number) { return new Promise((resolve) => window.setTimeout(resolve, ms)); }
function when(iso: string) {
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "—";
}

function readVideo(file: File): Promise<Selected> {
  const url = URL.createObjectURL(file);
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.onloadedmetadata = () => resolve({ file, url, durationSec: Number.isFinite(video.duration) ? video.duration : null, width: video.videoWidth || null, height: video.videoHeight || null });
    video.onerror = () => resolve({ file, url, durationSec: null, width: null, height: null });
    video.src = url;
  });
}

function putFile(url: string, file: File, onProgress: (percent: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) onProgress((event.loaded / event.total) * 100); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`The video could not be uploaded (${xhr.status}).`)));
    xhr.onerror = () => reject(new Error("The connection was lost while uploading the video."));
    xhr.send(file);
  });
}

function Shell({ children, account, onLogout }: { children: ReactNode; account?: PublisherSession["account"]; onLogout?: () => void }) {
  return (
    <div className="pub-page" dir="ltr">
      <header className="pub-header">
        <Link to="/publisher" className="pub-brand" aria-label="MZJ Publisher">
          <span className="pub-logo" aria-hidden="true">M</span>
          <span><b>MZJ Publisher</b><small>Post videos to your TikTok · انشر فيديوهاتك على تيك توك</small></span>
        </Link>
        {account ? (
          <div className="pub-account">
            {account.avatarUrl ? <img src={account.avatarUrl} alt="" className="pub-avatar" referrerPolicy="no-referrer" /> : null}
            <span>{account.displayName || "TikTok account"}</span>
            {onLogout ? <button type="button" className="pub-btn pub-btn-ghost" onClick={onLogout}>Log out</button> : null}
          </div>
        ) : null}
      </header>
      <main className="pub-main">{children}</main>
      <footer className="pub-footer">
        <span>© MZJ · Mohammed Bin Dhaar Al-Ajmi Cars</span>
        <nav><Link to="/publisher/privacy">Privacy Policy</Link><Link to="/publisher/terms">Terms of Service</Link></nav>
      </footer>
    </div>
  );
}

function Landing({ session, error, onLogin, busy }: { session: PublisherSession; error: string; onLogin: () => void; busy: boolean }) {
  return (
    <>
      <section className="pub-hero">
        <h1>Post your videos to TikTok from one simple page</h1>
        <p>MZJ Publisher lets you upload a video and publish it directly to <b>your own TikTok account</b>, with full control over who can watch it and how people can interact with it.</p>
        <p className="pub-ar" dir="rtl">ارفع الفيديو وانشره مباشرة على حسابك في تيك توك، مع التحكم الكامل في من يشاهده وكيف يتفاعل الناس معه.</p>
        {error ? <p className="pub-alert pub-alert-error" role="alert">{error}</p> : null}
        {!session.configured ? <p className="pub-alert pub-alert-info">MZJ Publisher is not available right now. Please try again later.</p> : null}
        <button type="button" className="pub-btn pub-btn-primary pub-btn-large" onClick={onLogin} disabled={busy || !session.configured}>
          {busy ? "Opening TikTok…" : "Log in with TikTok"}
        </button>
        <small className="pub-muted">You will be taken to TikTok to approve access. You can remove it at any time.</small>
      </section>

      <section className="pub-grid">
        <article className="pub-card">
          <h2>How it works</h2>
          <ol className="pub-steps">
            <li><b>Log in with TikTok</b><span>Approve the access requested below.</span></li>
            <li><b>Choose your video</b><span>Add a caption and pick who can view it, plus comment, Duet and Stitch settings.</span></li>
            <li><b>Post</b><span>We send the video to TikTok. Nothing is posted unless you press Post.</span></li>
          </ol>
        </article>
        <article className="pub-card">
          <h2>What we access and why</h2>
          <ul className="pub-list">
            <li><code>user.info.basic</code><span>Your TikTok display name and profile picture, so you can see which account you are posting to.</span></li>
            <li><code>video.publish</code><span>To post the videos you choose, with the settings you choose, to your account.</span></li>
          </ul>
          <p className="pub-muted">We do not read your messages, your followers, or your existing videos. Details in our <Link to="/publisher/privacy">Privacy Policy</Link>.</p>
        </article>
      </section>
    </>
  );
}

function Composer({ onSent }: { onSent: () => void }) {
  const [creator, setCreator] = useState<PublisherCreator | null>(null);
  const [creatorError, setCreatorError] = useState("");
  const [media, setMedia] = useState<Selected | null>(null);
  const [title, setTitle] = useState("");
  const [privacy, setPrivacy] = useState("");
  const [allowComment, setAllowComment] = useState(false);
  const [allowDuet, setAllowDuet] = useState(false);
  const [allowStitch, setAllowStitch] = useState(false);
  const [disclosure, setDisclosure] = useState(false);
  const [yourBrand, setYourBrand] = useState(false);
  const [brandedContent, setBrandedContent] = useState(false);
  const [isAigc, setIsAigc] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<{ text: string; percent: number } | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  useEffect(() => () => { if (media) URL.revokeObjectURL(media.url); }, [media]);

  const loadCreator = useCallback(async () => {
    setCreatorError("");
    try {
      const result = await publisherAction<{ creator: PublisherCreator }>({ action: "creator_info" });
      setCreator(result.creator);
      setPrivacy((current) => (result.creator.privacyLevelOptions.includes(current) ? current : ""));
    } catch (error: any) {
      setCreator(null);
      setCreatorError(error?.message || "Could not read your TikTok account.");
    }
  }, []);
  useEffect(() => { void loadCreator(); }, [loadCreator]);
  useEffect(() => { if (brandedContent && privacy === "SELF_ONLY") setPrivacy(""); }, [brandedContent, privacy]);
  useEffect(() => { if (!disclosure) { setYourBrand(false); setBrandedContent(false); } }, [disclosure]);

  const tooLong = Boolean(media?.durationSec && creator?.maxVideoPostDurationSec && media.durationSec > creator.maxVideoPostDurationSec);
  const disclosureIncomplete = disclosure && !yourBrand && !brandedContent;
  const onlyPrivate = Boolean(creator && creator.privacyLevelOptions.length > 0 && creator.privacyLevelOptions.every((option) => option === "SELF_ONLY"));
  const blockedReason = !creator ? "Your TikTok account could not be read yet."
    : !media ? "Choose a video."
      : tooLong ? `The video is longer than this account allows (${creator.maxVideoPostDurationSec} seconds).`
        : !privacy ? "Choose who can view this video."
          : disclosureIncomplete ? "You need to indicate if your content promotes yourself, a third party, or both."
            : "";
  const label = brandedContent ? "Paid partnership" : yourBrand ? "Promotional content" : "";

  async function choose(file: File | undefined) {
    setNotice(null);
    if (media) URL.revokeObjectURL(media.url);
    setMedia(file ? await readVideo(file) : null);
  }

  async function submit() {
    if (!media || blockedReason) return;
    setBusy(true);
    setNotice(null);
    let postId = "";
    try {
      setStage({ text: "Preparing upload", percent: 0 });
      const prepared = await publisherAction<{ postId: string; uploadUrl: string }>({
        action: "prepare_media", fileName: media.file.name, mimeType: media.file.type, fileSize: media.file.size, durationSec: media.durationSec,
      });
      postId = prepared.postId;
      try {
        await putFile(prepared.uploadUrl, media.file, (percent) => setStage({ text: "Uploading your video", percent: percent * 0.4 }));
      } catch (error) {
        await publisherAction({ action: "cancel_draft", postId }).catch(() => undefined);
        throw error;
      }
      setStage({ text: "Sending to TikTok", percent: 40 });
      let result = await publisherAction<{ post: PublisherPost; done: boolean }>({
        action: "publish", postId, title, privacyLevel: privacy, allowComment, allowDuet, allowStitch,
        commercialDisclosure: disclosure, yourBrand, brandedContent, isAigc, consent: true,
      });
      while (!result.done && result.post.status === "uploading") {
        setStage({ text: "Sending to TikTok", percent: 40 + (result.post.progress || 0) * 0.5 });
        result = await publisherAction({ action: "continue_upload", postId });
      }
      if (result.post.status === "failed") throw new Error(result.post.error || "TikTok could not post the video.");
      setStage({ text: "Waiting for TikTok", percent: 92 });
      setNotice({ type: "success", text: "Your video was sent to TikTok. It may take a few minutes for the content to process and be visible on your profile. · تم إرسال الفيديو إلى تيك توك، وقد يستغرق ظهوره على الحساب بضع دقائق." });
      setMedia(null);
      if (inputRef.current) inputRef.current.value = "";
      setTitle(""); setPrivacy(""); setAllowComment(false); setAllowDuet(false); setAllowStitch(false); setDisclosure(false); setIsAigc(false);
      onSent();
      for (let attempt = 0; attempt < 24 && alive.current; attempt += 1) {
        await wait(5000);
        const refreshed = await publisherAction<{ post: PublisherPost }>({ action: "refresh_status", postId }).catch(() => null);
        if (!refreshed || refreshed.post.status !== "processing") { if (alive.current) onSent(); break; }
      }
    } catch (error: any) {
      if (alive.current) setNotice({ type: "error", text: error?.message || "The video could not be posted." });
      onSent();
    } finally {
      if (alive.current) { setBusy(false); setStage(null); void loadCreator(); }
    }
  }

  return (
    <section className="pub-card pub-composer">
      <h2>Post to TikTok · نشر فيديو على تيك توك</h2>
      {creatorError ? <p className="pub-alert pub-alert-error" role="alert">{creatorError}</p> : null}
      {creator ? (
        <div className="pub-creator">
          {creator.avatarUrl ? <img src={creator.avatarUrl} alt="" className="pub-avatar" referrerPolicy="no-referrer" /> : null}
          <div><small>Posting to · النشر على حساب</small><b>{creator.nickname}</b>{creator.username ? <span> @{creator.username}</span> : null}</div>
          {creator.maxVideoPostDurationSec ? <span className="pub-chip">Max {creator.maxVideoPostDurationSec}s</span> : null}
        </div>
      ) : null}
      {onlyPrivate ? <p className="pub-alert pub-alert-info">TikTok has not finished approving this app yet. Until then, videos can only be posted with the visibility «Only me».</p> : null}
      <div className="pub-form">
        <div>
          <label className="pub-file">
            {media ? "Change video · تغيير الفيديو" : "Choose a video · اختر فيديو"}
            <input ref={inputRef} type="file" accept={ACCEPT} disabled={busy || !creator} onChange={(event) => void choose(event.target.files?.[0])} />
          </label>
          {media ? (
            <div className="pub-preview">
              <video src={media.url} controls playsInline />
              <div><b>{media.file.name}</b><span>{bytes(media.file.size)}{media.durationSec ? ` · ${Math.round(media.durationSec)} s` : ""}{media.width && media.height ? ` · ${media.width}×${media.height}` : ""}</span></div>
            </div>
          ) : <small className="pub-muted">MP4, MOV or WebM.</small>}
          {tooLong ? <p className="pub-alert pub-alert-error">The video is longer than this account allows.</p> : null}
        </div>
        <div className="pub-fields">
          <label className="pub-field">
            <span>Title · العنوان والوصف</span>
            <textarea value={title} maxLength={2200} rows={4} onChange={(event) => setTitle(event.target.value)} disabled={busy} placeholder="Write a caption and hashtags · اكتب الوصف والهاشتاجات" />
            <small>{title.length}/2200</small>
          </label>
          <label className="pub-field">
            <span>Who can view this video · من يمكنه المشاهدة</span>
            <select value={privacy} onChange={(event) => setPrivacy(event.target.value)} disabled={busy || !creator}>
              <option value="" disabled>Select · اختر</option>
              {(creator?.privacyLevelOptions || []).map((option) => (
                <option key={option} value={option} disabled={brandedContent && option === "SELF_ONLY"} title={brandedContent && option === "SELF_ONLY" ? "Branded content visibility cannot be set to private." : undefined}>{PRIVACY_LABELS[option] || option}</option>
              ))}
            </select>
            {brandedContent ? <small className="pub-muted">Branded content visibility cannot be set to private.</small> : null}
          </label>
          <fieldset className="pub-field pub-checks">
            <legend>Allow users to · السماح للمستخدمين بـ</legend>
            <label className={creator?.commentDisabled ? "pub-disabled" : ""}><input type="checkbox" checked={allowComment} disabled={busy || !creator || creator.commentDisabled} onChange={(event) => setAllowComment(event.target.checked)} /> Comment · التعليق</label>
            <label className={creator?.duetDisabled ? "pub-disabled" : ""}><input type="checkbox" checked={allowDuet} disabled={busy || !creator || creator.duetDisabled} onChange={(event) => setAllowDuet(event.target.checked)} /> Duet</label>
            <label className={creator?.stitchDisabled ? "pub-disabled" : ""}><input type="checkbox" checked={allowStitch} disabled={busy || !creator || creator.stitchDisabled} onChange={(event) => setAllowStitch(event.target.checked)} /> Stitch</label>
          </fieldset>
          <div className="pub-field">
            <label className="pub-switch">
              <input type="checkbox" checked={disclosure} disabled={busy} onChange={(event) => setDisclosure(event.target.checked)} />
              <span><b>Disclose video content · الإفصاح عن محتوى ترويجي</b><small>Turn on to disclose that this video promotes goods or services in exchange for something of value.</small></span>
            </label>
            {disclosure ? (
              <div className="pub-disclosure">
                <label><input type="checkbox" checked={yourBrand} disabled={busy} onChange={(event) => setYourBrand(event.target.checked)} /> <span><b>Your brand · علامتك التجارية</b><small>You are promoting yourself or your own business.</small></span></label>
                <label><input type="checkbox" checked={brandedContent} disabled={busy} onChange={(event) => setBrandedContent(event.target.checked)} /> <span><b>Branded content · محتوى مدفوع لطرف ثالث</b><small>You are promoting another brand or a third party.</small></span></label>
                {label ? <p className="pub-label-note">Your video will be labeled as "{label}".</p> : null}
                {disclosureIncomplete ? <p className="pub-alert pub-alert-error">You need to indicate if your content promotes yourself, a third party, or both.</p> : null}
              </div>
            ) : null}
          </div>
          <label className="pub-inline"><input type="checkbox" checked={isAigc} disabled={busy} onChange={(event) => setIsAigc(event.target.checked)} /> AI-generated content · محتوى مولد بالذكاء الاصطناعي</label>
          <p className="pub-consent">
            {brandedContent ? (
              <>By posting, you agree to TikTok's <a href="https://www.tiktok.com/legal/page/global/bc-policy/en" target="_blank" rel="noreferrer">Branded Content Policy</a> and <a href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en" target="_blank" rel="noreferrer">Music Usage Confirmation</a>.</>
            ) : (
              <>By posting, you agree to TikTok's <a href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en" target="_blank" rel="noreferrer">Music Usage Confirmation</a>.</>
            )}
          </p>
          {stage ? (
            <div className="pub-progress" role="status">
              <div className="pub-progress-bar"><span style={{ width: `${Math.max(2, Math.min(100, stage.percent))}%` }} /></div>
              <small>{stage.text} · {Math.round(stage.percent)}%</small>
            </div>
          ) : null}
          {notice ? <p className={`pub-alert pub-alert-${notice.type}`} role={notice.type === "error" ? "alert" : "status"}>{notice.text}</p> : null}
          <button type="button" className="pub-btn pub-btn-primary" disabled={busy || Boolean(blockedReason)} title={blockedReason || undefined} onClick={() => void submit()}>
            {busy ? "Posting…" : "Post · نشر"}
          </button>
          {blockedReason && !busy ? <small className="pub-muted">{blockedReason}</small> : null}
        </div>
      </div>
    </section>
  );
}

function History({ posts }: { posts: PublisherPost[] }) {
  if (!posts.length) return null;
  return (
    <section className="pub-card">
      <h2>Your recent posts · آخر منشوراتك</h2>
      <div className="pub-table-wrap" tabIndex={0}>
        <table className="pub-table">
          <thead><tr><th>Date</th><th>Caption</th><th>Visibility</th><th>Status</th></tr></thead>
          <tbody>
            {posts.map((post) => (
              <tr key={post.id}>
                <td>{when(post.createdAtIso)}</td>
                <td className="pub-cell-text">{post.title || post.mediaName || "—"}</td>
                <td>{PRIVACY_LABELS[post.privacyLevel]?.split(" · ")[0] || "—"}</td>
                <td><span className={`pub-status pub-status-${post.status}`}>{STATUS_LABELS[post.status] || post.status}</span>{post.error ? <small className="pub-error-text">{post.error}</small> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function DeleteData({ onDeleted }: { onDeleted: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function remove() {
    setBusy(true);
    setError("");
    try { await publisherAction({ action: "delete_account", confirm: true }); onDeleted(); }
    catch (failure: any) { setError(failure?.message || "Could not delete your data."); setBusy(false); }
  }
  return (
    <section className="pub-card">
      <h2>Your data · بياناتك</h2>
      <p className="pub-muted">Delete your MZJ Publisher data at any time. This revokes our access to your TikTok account and erases your login, post history and any stored video files. Videos already posted on TikTok stay on TikTok.</p>
      {!open ? <button type="button" className="pub-btn pub-btn-danger" onClick={() => setOpen(true)}>Delete my data · حذف بياناتي</button> : (
        <div className="pub-confirm">
          <p><b>This cannot be undone.</b> Delete everything MZJ Publisher stores about you?</p>
          {error ? <p className="pub-alert pub-alert-error" role="alert">{error}</p> : null}
          <button type="button" className="pub-btn pub-btn-danger" onClick={() => void remove()} disabled={busy}>{busy ? "Deleting…" : "Yes, delete everything"}</button>
          <button type="button" className="pub-btn pub-btn-ghost" onClick={() => setOpen(false)} disabled={busy}>Cancel</button>
        </div>
      )}
    </section>
  );
}

export function PublisherPage() {
  const [session, setSession] = useState<PublisherSession | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState("");

  const refresh = useCallback(async () => {
    try { setSession(await loadSession()); setLoadError(""); }
    catch (error: any) { setLoadError(error?.message || "MZJ Publisher could not be loaded."); }
  }, []);

  useEffect(() => {
    document.title = "MZJ Publisher — Post videos to TikTok";
    const params = new URLSearchParams(window.location.search);
    const code = params.get("error");
    if (code) {
      setLoginError(LOGIN_ERRORS[code] || LOGIN_ERRORS.login_failed);
      window.history.replaceState(null, "", "/publisher");
    }
    void refresh();
  }, [refresh]);

  async function login() {
    setLoginBusy(true);
    setLoginError("");
    try {
      const result = await publisherAction<{ authorizationUrl: string }>({ action: "login_start" });
      window.location.assign(result.authorizationUrl);
    } catch (error) {
      setLoginError(error instanceof PublisherApiError ? error.message : "Could not start the login. Please try again.");
      setLoginBusy(false);
    }
  }

  async function logout() {
    await publisherAction({ action: "logout" }).catch(() => undefined);
    await refresh();
  }

  const posts = useMemo(() => session?.posts || [], [session]);

  if (loadError) return <Shell><p className="pub-alert pub-alert-error" role="alert">{loadError}</p><button type="button" className="pub-btn pub-btn-primary" onClick={() => void refresh()}>Try again</button></Shell>;
  if (!session) return <Shell><p className="pub-muted" role="status">Loading…</p></Shell>;
  if (!session.account) return <Shell><Landing session={session} error={loginError} onLogin={() => void login()} busy={loginBusy} /></Shell>;
  return (
    <Shell account={session.account} onLogout={() => void logout()}>
      {session.storageConfigured ? <Composer onSent={() => void refresh()} /> : <p className="pub-alert pub-alert-info">Video upload is not available right now. Please try again later.</p>}
      <History posts={posts} />
      <DeleteData onDeleted={() => void refresh()} />
    </Shell>
  );
}

export { Shell as PublisherShell };
