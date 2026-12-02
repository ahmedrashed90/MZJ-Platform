import { useEffect, useState } from "react";
import { FloppyDisk, SpinnerGap } from "@phosphor-icons/react";
import { marketingFetch } from "../api";

type Mode = "queued" | "at_time";
type Times = { video: string; story: string; post: string };
type Entry = { mode: Mode; times: Times };
type Settings = Record<string, Entry>;

const PLATFORMS: { key: string; label: string }[] = [
  { key: "tiktok", label: "تيك توك" },
  { key: "snapchat", label: "سناب شات" },
  { key: "linkedin", label: "لينكد إن" },
  { key: "google_my_business", label: "Google Business" },
  { key: "x", label: "X" },
];
const SLOTS: { key: keyof Times; label: string }[] = [
  { key: "video", label: "ريل / فيديو" },
  { key: "story", label: "ستوري" },
  { key: "post", label: "صور / بوست" },
];

/** Per-platform control of how BulkPublish posts are scheduled, and the default hour for new posts. */
export function BulkPublishSettingsPanel({ canManage }: { canManage: boolean }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    marketingFetch<{ settings: Settings }>("/api/marketing/platform-connections", { method: "POST", body: JSON.stringify({ action: "bulkpublish_settings" }) })
      .then(result => { if (alive) setSettings(result.settings); })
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

  function update(key: string, patch: Partial<Entry>) {
    setSettings(current => current ? { ...current, [key]: { ...current[key], ...patch } } : current);
  }

  return <section className="marketing-connection-history" data-testid="bulkpublish-settings">
    <header><div><span><h2>جدولة BulkPublish</h2><p>تحكم لكل منصة في طريقة الجدولة والساعة الافتراضية للنشر (بتوقيت السعودية). الساعة الجديدة تسري على المنشورات التي تُجهَّز بعد الحفظ، ولا تغيّر منشورًا محفوظًا أو مجدولًا.</p></span></div></header>
    {error && <p className="marketing-connection-error">{error}</p>}
    {message && <p>{message}</p>}
    {!settings ? <p><SpinnerGap size={17} className="marketing-spin" /> جارٍ التحميل…</p> : <div style={{ display: "grid", gap: 14 }}>
      {PLATFORMS.map(platform => {
        const entry = settings[platform.key];
        if (!entry) return null;
        return <article key={platform.key} style={{ display: "grid", gap: 8, padding: 12, border: "1px solid var(--border, #e6dccf)", borderRadius: 10 }}>
          <strong>{platform.label}</strong>
          <label style={{ display: "grid", gap: 4 }}>
            <span>طريقة الجدولة</span>
            <select value={entry.mode} disabled={!canManage || busy} onChange={event => update(platform.key, { mode: event.target.value as Mode })}>
              <option value="queued">إرسال مسبق: يُرسل المنشور لـBulkPublish فور التفعيل وينشره في موعده</option>
              <option value="at_time">عند الموعد: المنصة تحتفظ به وترسله عند حلول الساعة (ينشر خلال دقائق)</option>
            </select>
          </label>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            {SLOTS.map(slot => <label key={slot.key} style={{ display: "grid", gap: 4 }}>
              <span>{slot.label}</span>
              <input type="time" value={entry.times[slot.key]} disabled={!canManage || busy} onChange={event => update(platform.key, { times: { ...entry.times, [slot.key]: event.target.value } })} />
            </label>)}
          </div>
        </article>;
      })}
      {canManage && <button type="button" className="primary" disabled={busy} onClick={() => void save()}>{busy ? <SpinnerGap size={17} className="marketing-spin" /> : <FloppyDisk size={17} />}حفظ إعدادات BulkPublish</button>}
    </div>}
  </section>;
}
