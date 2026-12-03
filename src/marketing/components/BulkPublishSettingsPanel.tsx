import { useEffect, useState } from "react";
import { FloppyDisk, SpinnerGap } from "@phosphor-icons/react";
import { marketingFetch } from "../api";

type Mode = "queued" | "at_time";
type Times = { video: string; image: string };
type Entry = { mode: Mode; times: Times };
type Settings = Record<string, Entry>;
type AutoActivation = { enabled: boolean; enabledBy: string | null; enabledAt: string | null };

const PLATFORMS: { key: string; label: string; direct?: boolean; videoOnly?: boolean }[] = [
  { key: "instagram", label: "إنستجرام", direct: true },
  { key: "facebook", label: "فيسبوك", direct: true },
  { key: "youtube", label: "يوتيوب", direct: true, videoOnly: true },
  { key: "tiktok", label: "تيك توك" },
  { key: "snapchat", label: "سناب شات" },
  { key: "linkedin", label: "لينكد إن" },
  { key: "google_my_business", label: "Google Business" },
  { key: "x", label: "X" },
];
const SLOTS: { key: keyof Times; label: string }[] = [
  { key: "video", label: "فيديو" },
  { key: "image", label: "صورة" },
];

/** Per-platform control of how BulkPublish posts are scheduled, and the default hour for new posts. */
export function BulkPublishSettingsPanel({ canManage }: { canManage: boolean }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [auto, setAuto] = useState<AutoActivation | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    marketingFetch<{ settings: Settings; autoActivation?: AutoActivation }>("/api/marketing/platform-connections", { method: "POST", body: JSON.stringify({ action: "bulkpublish_settings" }) })
      .then(result => { if (alive) { setSettings(result.settings); setAuto(result.autoActivation ?? { enabled: false, enabledBy: null, enabledAt: null }); } })
      .catch(failure => { if (alive) setError(failure instanceof Error ? failure.message : "تعذر تحميل إعدادات BulkPublish"); });
    return () => { alive = false; };
  }, []);

  async function save() {
    if (!settings) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await marketingFetch<{ settings: Settings; message: string }>("/api/marketing/platform-connections", { method: "POST", body: JSON.stringify({ action: "save_bulkpublish_settings", settings }) });
      setSettings(result.settings); setMessage(result.message);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر حفظ إعدادات BulkPublish");
    } finally { setBusy(false); }
  }

  async function toggleAuto(enabled: boolean) {
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await marketingFetch<{ autoActivation: AutoActivation; message: string }>("/api/marketing/platform-connections", { method: "POST", body: JSON.stringify({ action: "save_auto_activation_settings", enabled }) });
      setAuto(result.autoActivation); setMessage(result.message);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر حفظ إعداد التفعيل التلقائي");
    } finally { setBusy(false); }
  }

  function update(key: string, patch: Partial<Entry>) {
    setSettings(current => current ? { ...current, [key]: { ...current[key], ...patch } } : current);
  }

  return <section className="marketing-connection-history mkbp" data-testid="bulkpublish-settings">
    <header><div><span><h2>جدولة النشر</h2><p>ساعة النشر الافتراضية لكل منصة ولكل نوع (فيديو / صورة) بتوقيت السعودية، وطريقة الجدولة لمنصات BulkPublish. فيسبوك وإنستجرام ويوتيوب تُنشر مباشرة في الساعة المحددة. تسري الساعة الجديدة على المنشورات التي تُجهَّز بعد الحفظ، ولا تغيّر منشورًا محفوظًا أو مجدولًا.</p></span></div></header>
    <div className="mkbp-body">
      {error && <p className="marketing-connection-error">{error}</p>}
      {message && <p className="mkbp-ok">{message}</p>}
      {!settings ? <p><SpinnerGap size={17} className="marketing-spin" /> جارٍ التحميل…</p> : <>
        {auto && <article className="mkbp-card" data-testid="auto-activation">
          <h3>التفعيل التلقائي للمنشورات المكتملة</h3>
          <p className="mkbp-direct">{auto.enabled
            ? "مفعّل: أي منشور في أجندة معتمدة له ملف نهائي جاهز وكابشن وهاشتاج، وتاريخ نشره خلال الأيام السبعة القادمة، يُجهَّز ويُفعَّل تلقائيًا ويُنشر في ساعته."
            : "متوقف: كل منشور يحتاج «حفظ» ثم «تفعيل النشر» يدويًا من تجهيز النشر."}</p>
          <small>لا يشمل: ما تنشره يدويًا (Google Business وStory إنستجرام وStory تيك توك)، والأيام الماضية، والمنشور الذي فات موعده بأكثر من ساعة، وأي منشور أوقفت تفعيله بنفسك، ولا الحملات. يتطلب تشغيل زر النشر في الإعدادات.</small>
          {canManage && <button type="button" className={auto.enabled ? "secondary" : "primary"} disabled={busy} onClick={() => void toggleAuto(!auto.enabled)}>{auto.enabled ? "إيقاف التفعيل التلقائي" : "تشغيل التفعيل التلقائي"}</button>}
        </article>}
        <div className="mkbp-grid">
          {PLATFORMS.map(platform => {
            const entry = settings[platform.key];
            if (!entry) return null;
            return <article key={platform.key} className="mkbp-card">
              <h3>{platform.label}</h3>
              {platform.direct ? <p className="mkbp-direct">نشر مباشر من المنصة في الساعة المحددة</p> : <div className="mkbp-modes" role="radiogroup" aria-label={`طريقة الجدولة - ${platform.label}`}>
                <label className={entry.mode === "queued" ? "selected" : ""}>
                  <input type="radio" name={`mode-${platform.key}`} checked={entry.mode === "queued"} disabled={!canManage || busy} onChange={() => update(platform.key, { mode: "queued" })} />
                  <span><strong>إرسال مسبق</strong><small>يُرسل لـBulkPublish فور التفعيل وينشره في موعده</small></span>
                </label>
                <label className={entry.mode === "at_time" ? "selected" : ""}>
                  <input type="radio" name={`mode-${platform.key}`} checked={entry.mode === "at_time"} disabled={!canManage || busy} onChange={() => update(platform.key, { mode: "at_time" })} />
                  <span><strong>عند الموعد</strong><small>تحتفظ به المنصة وترسله عند حلول الساعة، وينشر خلال دقائق</small></span>
                </label>
              </div>}
              <div className="mkbp-times">
                {SLOTS.filter(slot => !(platform.videoOnly && slot.key === "image")).map(slot => <label key={slot.key}>
                  <span>{slot.label}</span>
                  <input type="time" value={entry.times[slot.key]} disabled={!canManage || busy} onChange={event => update(platform.key, { times: { ...entry.times, [slot.key]: event.target.value } })} />
                </label>)}
              </div>
            </article>;
          })}
        </div>
        {canManage && <button type="button" className="primary mkbp-save" disabled={busy} onClick={() => void save()}>{busy ? <SpinnerGap size={17} className="marketing-spin" /> : <FloppyDisk size={17} />}حفظ إعدادات الجدولة</button>}
      </>}
    </div>
  </section>;
}
