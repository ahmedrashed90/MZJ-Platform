import { useState } from "react";
import { crmFetch } from "../api";

export type CallCardView = {
  summary: string; wants: string; car: string; payment: string; objection: string; seriousness: string; nextStep: string;
  nextStepAgreed: boolean; repGood: string; repMissed: string; quotes: string[]; topics: string[];
};
type Count = { name: string; count: number };
export type PatternsData = {
  analyzed: number; enough: boolean; minCalls: number; total: number; missed: number; withNextStep: number;
  cars: Count[]; payment: Count[]; topics: Count[]; seriousness: Count[]; missedHours: Count[];
  reps: Array<{ name: string; calls: number; withNextStep: number; missed: string[] }>;
  latest: { createdAt: string; from: string; to: string; callCount: number; summary: { headline: string; patterns: Array<{ title: string; evidence: string; repTip: string; marketingIdea: string }> } } | null;
};

const STATUS: Record<string, string> = { pending: "مستنية التحليل", empty: "التسجيل مفيهوش كلام كفاية", failed: "تعذر التحليل" };

/** تحليل مكالمة واحدة + نص التفريغ عند الطلب. */
export function CallAnalysis({ callId, analysis }: { callId: string; analysis: { status: string; card: CallCardView | null } }) {
  const [transcript, setTranscript] = useState<string | null>(null);
  const card = analysis.card;

  async function showTranscript() {
    try {
      const result = await crmFetch<{ transcript: string }>(`/api/crm/sales-agent?tab=call_transcript&id=${encodeURIComponent(callId)}`);
      setTranscript(result.transcript || "لا يوجد نص");
    } catch (failure) {
      setTranscript(failure instanceof Error ? failure.message : "تعذر تحميل التفريغ");
    }
  }

  return (
    <details className="sa-call-analysis">
      <summary>{card ? card.summary : STATUS[analysis.status] || "اتفرغت"}</summary>
      {card ? (
        <dl>
          {[["عايز", card.wants], ["السيارة", card.car], ["الدفع", card.payment], ["اللي وقفه", card.objection], ["جديته", card.seriousness],
            ["الخطوة الجاية", card.nextStep && `${card.nextStep}${card.nextStepAgreed ? " (متفق عليها)" : " (مش متفق عليها مع العميل)"}`],
            ["المندوب عمل صح", card.repGood], ["اللي فات المندوب", card.repMissed], ["بناءً على", card.quotes.map((quote) => `«${quote}»`).join(" ")],
          ].filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
      ) : null}
      {transcript === null
        ? <button type="button" onClick={() => void showTranscript()}>نص التفريغ</button>
        : <p className="sa-transcript" dir="auto">{transcript}</p>}
    </details>
  );
}

function Counts({ title, items }: { title: string; items: Count[] }) {
  if (!items.length) return null;
  return (
    <div>
      <h3>{title}</h3>
      <ul>{items.map((item) => <li key={item.name}><span>{item.name}</span><b>{item.count}</b></li>)}</ul>
    </div>
  );
}

export function CallPatterns({ data, from, to, onRefresh }: { data: PatternsData; from: string; to: string; onRefresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function summarize() {
    setBusy(true); setError("");
    try {
      await crmFetch("/api/crm/sales-agent", { method: "POST", body: JSON.stringify({ action: "call_summary", from, to }) });
      onRefresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر عمل الملخص");
    } finally { setBusy(false); }
  }

  return (
    <section className="sa-panel">
      <header>
        <div>
          <h2>ملخص أنماط المكالمات</h2>
          <p>{data.analyzed} مكالمة متحللة من {data.total} في الفترة{data.analyzed && !data.enough ? ` · العدد قليل ومايكفيش نحكم منه (محتاج ${data.minCalls})` : ""}</p>
        </div>
        <button type="button" disabled={busy || !data.enough} onClick={() => void summarize()}>{busy ? "المدير بيلخص..." : "لخص الأنماط"}</button>
      </header>
      {error ? <p className="sa-upload-error" role="alert">{error}</p> : null}
      <div className="sa-call-patterns">
        <Counts title="السيارات المطلوبة" items={data.cars} />
        <Counts title="كاش ولا قسط" items={data.payment} />
        <Counts title="أسباب التردد والأسئلة" items={data.topics} />
        <Counts title="جدية العملاء" items={data.seriousness} />
        <Counts title="ساعات المكالمات الفائتة" items={data.missedHours} />
        {data.reps.length ? (
          <div>
            <h3>المناديب: كام مكالمة انتهت بخطوة متفق عليها</h3>
            <ul>{data.reps.map((rep) => <li key={rep.name}><span>{rep.name}{rep.missed.length ? <small>فاته: {rep.missed.join(" · ")}</small> : null}</span><b>{rep.withNextStep}/{rep.calls}</b></li>)}</ul>
          </div>
        ) : null}
      </div>
      {data.latest ? (
        <div className="sa-call-summary">
          <p><b>{data.latest.summary.headline}</b> <small>({data.latest.from} إلى {data.latest.to} · {data.latest.callCount} مكالمة)</small></p>
          {data.latest.summary.patterns.map((pattern) => (
            <article key={pattern.title}>
              <h3>{pattern.title}</h3>
              <p>{pattern.evidence}</p>
              {pattern.repTip ? <p><b>للمندوب:</b> {pattern.repTip}</p> : null}
              {pattern.marketingIdea ? <p><b>للتسويق:</b> {pattern.marketingIdea}</p> : null}
            </article>
          ))}
        </div>
      ) : null}
    </section>
  );
}
