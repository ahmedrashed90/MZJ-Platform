import { useState } from "react";
import { ArrowsClockwise, Barbell, CaretDown, ChartLineUp, ChatCircleText, Check, CheckCircle, Copy, Hourglass, Target, XCircle } from "@phosphor-icons/react";
import { crmFetch } from "../api";
import "./CrmSalesAgentTraining.css";

// drill: الخطط اللي اتعملت قبل الشكل المبسط.
type Point = { title: string; evidence: string; steps?: string[]; drill?: string; phrases: string[]; examples: Array<{ wants: string; did: string; better: string }> };
type Plan = { summary: string; followup: string; points: Point[] };
type Row = { id: string; name: string; branch: string; weekFrom: string | null; cards: number; plan: Plan | null };
export type TrainingData = { weekFrom: string; minCards: number; admin: boolean; pending: number; rows: Row[] };

const day = (value: string, offset = 0) => {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toLocaleDateString("ar-EG-u-nu-latn", { day: "numeric", month: "long", timeZone: "UTC" });
};
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((part) => part.replace(/^ال(?=.)/, "")[0]).join(" ");
// أرقام البطاقات الداخلية (#5 و#7) مالهاش معنى للي بيقرا الخطة.
const readable = (text: string) => text.replace(/\s*\([^()]*#\d[^()]*\)/g, "");
const headline = (text: string) => text.replace(/^\s*أهم حاجة يشتغل عليها\s*(إنه|:)?\s*/, "");

function Phrase({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <li>
      <span>{text}</span>
      <button type="button" aria-label="نسخ الجملة" title="نسخ" onClick={() => void navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
        {copied ? <Check size={15} weight="bold" /> : <Copy size={15} />}
      </button>
    </li>
  );
}

function PointView({ point, index }: { point: Point; index: number }) {
  const [open, setOpen] = useState(index === 0);
  const steps = point.steps?.length ? point.steps : point.drill ? [point.drill] : [];
  const example = point.examples[0];
  return (
    <article className="tp-point" data-first={index === 0}>
      <button type="button" className="tp-point-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="tp-number">{index + 1}</span>
        <span><small>{index === 0 ? "ركّز على دي الأسبوع ده" : "بعدها"}</small><b>{point.title}</b></span>
        <CaretDown size={18} />
      </button>
      {open ? (
        <div className="tp-point-body">
          <p className="tp-why">{readable(point.evidence)}</p>
          {steps.length ? <div><h4><Barbell size={18} weight="duotone" />اعمل كده</h4><ol>{steps.map((step) => <li key={step}>{step}</li>)}</ol></div> : null}
          {point.phrases.length ? <div><h4><ChatCircleText size={18} weight="duotone" />قول للعميل</h4><ul>{point.phrases.map((phrase) => <Phrase key={phrase} text={phrase} />)}</ul></div> : null}
          {example ? (
            <details>
              <summary>مثال من محادثاتك</summary>
              <p className="tp-wants"><b>العميل:</b> {example.wants}</p>
              <p className="tp-did"><XCircle size={17} weight="fill" /><span><b>إنت عملت:</b> {example.did}</span></p>
              <p className="tp-better"><CheckCircle size={17} weight="fill" /><span><b>الأحسن:</b> {example.better}</span></p>
            </details>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function PlanView({ row, plan }: { row: Row; plan: Plan }) {
  return (
    <section className="tp-plan" aria-label={`خطة ${row.name}`}>
      <header className="tp-hero">
        <i className="tp-avatar large">{initials(row.name)}</i>
        <div><h2>{row.name}</h2><p>{row.branch}</p></div>
        <div className="tp-goal"><Target size={22} weight="duotone" /><div><b>هدفك الأسبوع ده</b><p>{headline(plan.summary)}</p></div></div>
      </header>
      {plan.followup ? (
        <div className="tp-follow"><ChartLineUp size={20} weight="duotone" /><div><b>الأسبوع اللي فات</b><p>{readable(plan.followup)}</p></div></div>
      ) : null}
      {plan.points.map((point, index) => <PointView key={point.title} point={point} index={index} />)}
    </section>
  );
}

export function TrainingTab({ data, onReload }: { data: TrainingData; onReload: () => void }) {
  const [selected, setSelected] = useState("");
  const [running, setRunning] = useState(false);
  const [left, setLeft] = useState<number | null>(null);
  const [error, setError] = useState("");
  const withPlan = data.rows.filter((row) => row.plan);
  const current = data.rows.find((row) => row.id === selected) || withPlan[0] || data.rows[0];
  const branches = [...new Set(data.rows.map((row) => row.branch))];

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
    <div className="tp">
      <div className="tp-top">
        <div><h2>خطة التدريب الأسبوعية</h2><p>من {day(data.weekFrom)} إلى {day(data.weekFrom, 6)}</p></div>
        {data.rows.length > 1 ? <dl><div><dt>خطط جاهزة</dt><dd>{withPlan.length}</dd></div><div><dt>مناديب</dt><dd>{data.rows.length}</dd></div><div><dt>محادثات متحللة</dt><dd>{data.rows.reduce((sum, row) => sum + row.cards, 0)}</dd></div></dl> : null}
      </div>
      {data.admin && data.pending ? (
        <div className="sa-callout">
          <span>{running ? `بيجهز الخطط... فاضل ${left ?? data.pending}` : `${data.pending} مندوب لسه مالوش خطة الأسبوع ده.`}</span>
          <button type="button" className="sa-training-build" onClick={() => void build()} disabled={running}><ArrowsClockwise size={15} />جهّز الخطط دلوقتي</button>
        </div>
      ) : null}
      {error ? <div className="sa-error" role="alert">{error}</div> : null}
      {current ? (
        <div className={`tp-body${data.rows.length > 1 ? "" : " single"}`}>
          {data.rows.length > 1 ? (
            <nav className="tp-reps" aria-label="المناديب">
              {branches.map((branch) => (
                <div key={branch} className="tp-branch">
                  <h3>{branch}</h3>
                  {data.rows.filter((row) => row.branch === branch).map((row) => (
                    <button key={row.id} type="button" className="tp-rep" aria-current={current.id === row.id} onClick={() => setSelected(row.id)}>
                      <i className="tp-avatar">{initials(row.name)}</i>
                      <span><b>{row.name}</b><small>{row.plan ? row.plan.points[0]?.title : "لسه مفيش خطة"}</small></span>
                    </button>
                  ))}
                </div>
              ))}
            </nav>
          ) : null}
          {current.plan ? <PlanView key={current.id} row={current} plan={current.plan} /> : (
            <div className="tp-empty"><Hourglass size={34} weight="duotone" /><b>{current.name}</b><p>لسه مفيش خطة. بتطلع أول سبت بعد ما يبقى عنده {data.minCards} محادثات مقفولة ومتحللة.</p></div>
          )}
        </div>
      ) : <p className="sa-quiet">مفيش مناديب في نطاقك</p>}
    </div>
  );
}
