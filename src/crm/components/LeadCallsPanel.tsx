import { useEffect, useState } from "react";
import { crmFetch } from "../api";
import { pbxTestMode } from "../../../shared/pbx-cdr";

type LeadCall = { id: string; agent: string; extension: string; direction: "in" | "out" | "missed"; answered: boolean; startedAt: string; talkSeconds: number; card?: { summary: string; objection: string; nextStep: string } | null };

function callLabel(call: LeadCall) {
  if (call.direction === "missed") return "واردة · لم يرد أحد";
  if (call.direction === "in") return "واردة · تم الرد";
  return call.answered ? "صادرة · رد العميل" : "صادرة · لم يرد العميل";
}

function talkTime(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const callDate = new Intl.DateTimeFormat("ar-SA-u-ca-gregory-nu-latn", { timeZone: "Asia/Riyadh", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** مكالمات السنترال الخاصة بالعميل المفتوح. */
export function LeadCallsPanel({ leadId }: { leadId: string }) {
  const [state, setState] = useState<{ leadId: string; rows: LeadCall[]; error: string } | null>(null);
  useEffect(() => {
    let active = true;
    void crmFetch<{ rows: LeadCall[] }>(`/api/crm/leads?view=calls&id=${encodeURIComponent(leadId)}`)
      .then((result) => { if (active) setState({ leadId, rows: result.rows || [], error: "" }); })
      .catch((failure) => { if (active) setState({ leadId, rows: [], error: failure instanceof Error ? failure.message : "تعذر تحميل مكالمات العميل" }); });
    return () => { active = false; };
  }, [leadId]);

  const current = state?.leadId === leadId ? state : null;
  return (
    <section className="crm-sales-history-panel" aria-label="مكالمات العميل">
      <header>
        <div><strong>مكالمات السنترال</strong><span>{pbxTestMode() ? "وضع تجربة: مكالمات ديسمبر تختفي من 1 يناير 2027" : "من 1 يناير 2027"}</span></div>
        {current && !current.error ? <b>{current.rows.length.toLocaleString("ar-SA-u-nu-latn")} مكالمة</b> : null}
      </header>
      <div className="crm-sales-history-list">
        {!current ? <p>جاري تحميل المكالمات...</p> : current.error ? <p>{current.error}</p> : current.rows.length ? current.rows.map((call) => (
          <article key={call.id}>
            <div>
              <strong>{callLabel(call)}</strong>
              {call.card ? <p><strong>{call.card.summary}</strong>{call.card.objection ? <><br />اللي وقفه: {call.card.objection}</> : null}{call.card.nextStep ? <><br />المطلوب منك: {call.card.nextStep}</> : null}</p> : null}
              <span>{[call.agent, call.extension && `تحويلة ${call.extension}`, call.direction !== "missed" && !call.extension && "تحويلة غير متابعة", callDate.format(new Date(call.startedAt))].filter(Boolean).join(" · ")}</span>
            </div>
            <b dir="ltr">{call.talkSeconds ? talkTime(call.talkSeconds) : "—"}</b>
          </article>
        )) : <p>لا توجد مكالمات مسجلة لهذا العميل.</p>}
      </div>
    </section>
  );
}
