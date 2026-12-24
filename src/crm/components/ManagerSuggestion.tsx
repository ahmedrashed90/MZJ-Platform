import { useEffect, useState } from "react";
import { crmFetch } from "../api";

type Advice = { suggestions: string[]; tip: string };

/**
 * زر مقترحات مدير المبيعات. المقترحات بتتجهز لما المندوب يفتح الزر بس.
 * الدوس على مقترح بيحطه في خانة الكتابة، والإرسال بإيد المندوب.
 */
export function ManagerSuggestion({ leadId, stamp, onUse }: { leadId: string; stamp: string; onUse: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [advice, setAdvice] = useState<Advice | null>(null);
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setNote("المدير بيجهز المقترحات...");
    crmFetch<Advice>("/api/crm/leads?view=coach", { method: "POST", body: JSON.stringify({ id: leadId }) })
      .then((result) => { if (alive) { setAdvice(result); setNote(""); } })
      .catch((failure) => { if (alive) { setAdvice(null); setNote(failure instanceof Error ? failure.message : "تعذر تجهيز مقترحات المدير"); } });
    return () => { alive = false; };
  }, [open, leadId, stamp]);

  return (
    <div className="crm-manager-box">
      <button type="button" className="crm-manager-toggle" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
        {open ? "إخفاء مقترحات المدير" : "مقترحات المدير"}
      </button>
      {open ? (
        <div className="crm-manager-list" aria-live="polite">
          {note ? <small>{note}</small> : null}
          {!note && advice ? advice.suggestions.map((text) => <button key={text} type="button" onClick={() => { onUse(text); setOpen(false); }}>{text}</button>) : null}
          {!note && advice?.tip ? <small>نصيحة: {advice.tip}</small> : null}
        </div>
      ) : null}
    </div>
  );
}
