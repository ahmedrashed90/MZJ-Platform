import { useEffect, useState } from "react";
import { crmFetch } from "../api";

type Advice = { suggestions: string[]; tip: string };

/** سطر مقترحات مدير المبيعات. الدوس على مقترح بيحطه في خانة الكتابة بس، والإرسال بإيد المندوب. */
export function ManagerSuggestion({ leadId, stamp, onUse }: { leadId: string; stamp: string; onUse: (text: string) => void }) {
  const [advice, setAdvice] = useState<Advice | null>(null);
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!stamp) return;
    let alive = true;
    setNote("المدير بيجهز المقترحات...");
    const timer = window.setTimeout(() => {
      crmFetch<Advice>("/api/crm/leads?view=coach", { method: "POST", body: JSON.stringify({ id: leadId }) })
        .then((result) => { if (alive) { setAdvice(result); setNote(""); } })
        .catch((failure) => { if (alive) { setAdvice(null); setNote(failure instanceof Error ? failure.message : "تعذر تجهيز مقترحات المدير"); } });
    }, 700);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [leadId, stamp]);

  if (!stamp) return null;
  return (
    <div className="crm-manager-line" aria-live="polite">
      <b title={advice?.tip || undefined}>المدير</b>
      {note ? <small>{note}</small> : null}
      {!note && advice ? advice.suggestions.map((text) => <button key={text} type="button" title={text} onClick={() => onUse(text)}>{text}</button>) : null}
      {!note && advice?.tip ? <small title={advice.tip}>نصيحة: {advice.tip}</small> : null}
    </div>
  );
}
