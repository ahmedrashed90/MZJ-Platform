import { useState } from "react";
import { crmFetch } from "../api";

type Plan = { summary: string; followup: string; points: Array<{ title: string; evidence: string; drill: string; phrases: string[]; examples: Array<{ wants: string; did: string; better: string }> }> };
export type TrainingData = { weekFrom: string; minCards: number; admin: boolean; pending: number; rows: Array<{ id: string; name: string; branch: string; weekFrom: string | null; cards: number; plan: Plan | null }> };

export function TrainingTab({ data, onReload }: { data: TrainingData; onReload: () => void }) {
  const [open, setOpen] = useState("");
  const [running, setRunning] = useState(false);
  const [left, setLeft] = useState<number | null>(null);
  const [error, setError] = useState("");

  async function build() {
    setRunning(true); setError("");
    try {
      let remaining = data.pending;
      // كل طلب بيجهز 3 مناديب؛ بنكمل لحد ما يخلصوا أو يقف التقدم.
      while (remaining > 0) {
        const result = await crmFetch<{ made: number; remaining: number }>("/api/crm/sales-agent", { method: "POST", body: JSON.stringify({ action: "training" }) });
        remaining = result.remaining;
        setLeft(remaining);
        if (!result.made) break;
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تجهيز الخطط");
    } finally {
      setRunning(false); setLeft(null);
      onReload();
    }
  }

  return (
    <div className="sa-training">
      {data.admin && data.pending ? (
        <div className="sa-callout">
          <span>{running ? `بيجهز الخطط... فاضل ${left ?? data.pending}` : `${data.pending} مندوب لسه مالوش خطة الأسبوع ده.`}</span>
          <button type="button" className="sa-training-build" onClick={() => void build()} disabled={running}>جهّز الخطط دلوقتي</button>
        </div>
      ) : null}
      {error ? <div className="sa-error" role="alert">{error}</div> : null}
      {data.rows.length ? data.rows.map((row) => (
        <article key={row.id}>
          <button type="button" className="sa-training-rep" aria-expanded={open === row.id} disabled={!row.plan} onClick={() => setOpen(open === row.id ? "" : row.id)}>
            <b>{row.name}</b>
            <span>{row.branch}</span>
            <small>{row.plan ? row.plan.summary : `لسه مفيش خطة (محتاج ${data.minCards} بطاقات على الأقل)`}</small>
          </button>
          {open === row.id && row.plan ? (
            <div className="sa-training-plan">
              <p className="sa-quiet">خطة أسبوع {row.weekFrom} · من {row.cards} بطاقة</p>
              {row.plan.followup ? <div className="sa-training-follow"><h4>متابعة الأسبوع اللي فات</h4><p>{row.plan.followup}</p></div> : null}
              {row.plan.points.map((point, index) => (
                <section key={point.title}>
                  <h3>{index + 1}. {point.title}</h3>
                  <p>{point.evidence}</p>
                  <h4>تمرين الأسبوع</h4>
                  <p>{point.drill}</p>
                  {point.phrases.length ? <><h4>جمل جاهزة</h4><ul>{point.phrases.map((phrase) => <li key={phrase}>{phrase}</li>)}</ul></> : null}
                  {point.examples.map((example) => (
                    <dl key={example.better}>
                      <div><dt>العميل كان عايز</dt><dd>{example.wants}</dd></div>
                      <div><dt>المندوب عمل</dt><dd>{example.did}</dd></div>
                      <div><dt>كان ممكن</dt><dd>{example.better}</dd></div>
                    </dl>
                  ))}
                </section>
              ))}
            </div>
          ) : null}
        </article>
      )) : <p className="sa-quiet">مفيش مناديب في نطاقك</p>}
    </div>
  );
}
