import { useState } from "react";
import { crmFetch } from "../api";

type Advice = { reply: string; advice: string[]; why: string };

/** اقتراح مدير المبيعات للمندوب. بيتحط في خانة الكتابة بس، والإرسال بإيد المندوب. */
export function ManagerSuggestion({ leadId, onUse }: { leadId: string; onUse: (text: string) => void }) {
  const [advice, setAdvice] = useState<Advice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function ask() {
    setBusy(true); setError("");
    try {
      setAdvice(await crmFetch<Advice>("/api/crm/leads?view=coach", { method: "POST", body: JSON.stringify({ id: leadId }) }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر تجهيز اقتراح المدير");
    } finally { setBusy(false); }
  }

  return (
    <div className="crm-manager-suggestion">
      <button type="button" onClick={() => void ask()} disabled={busy}>{busy ? "المدير بيقرا المحادثة..." : "اقتراح المدير"}</button>
      {error ? <small role="alert">{error}</small> : null}
      {advice ? (
        <div>
          {advice.reply ? <p dir="auto">{advice.reply}</p> : null}
          {advice.advice.length ? <ul>{advice.advice.map((item) => <li key={item}>{item}</li>)}</ul> : null}
          {advice.why ? <small>ليه: {advice.why}</small> : null}
          <span>
            {advice.reply ? <button type="button" onClick={() => { onUse(advice.reply); setAdvice(null); }}>حطه في الرسالة وراجعه</button> : null}
            <button type="button" onClick={() => setAdvice(null)}>إغلاق</button>
          </span>
        </div>
      ) : null}
    </div>
  );
}
