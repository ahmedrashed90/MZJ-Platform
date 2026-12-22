import { useRef, useState } from "react";
import { ClockCountdown, Phone, PhoneIncoming, PhoneOutgoing, PhoneX, UploadSimple } from "@phosphor-icons/react";
import { batchCdrRows, readCdrCsv } from "../../../shared/pbx-cdr";
import { crmFetch } from "../api";

type Call = {
  id: string; userId: string; agent: string; extension: string; direction: "in" | "out" | "missed"; answered: boolean;
  startedAt: string; talkSeconds: number; phone: string; customer: string; inCrm: boolean; needsCallback: boolean;
};
export type CallsData = {
  agentSeenAt: string | null; agentSource: "office" | "email" | "push"; push?: { last?: { at: string; legs: number; fields?: string[]; sample?: string }; denied?: { at: string; scheme: string } }; startDate: string; testMode: boolean; missedToCall: number; lastCallAt: string | null; lastImportAt: string | null; calls: Call[];
  reps: Array<{ id: string; name: string; extension: string; inAnswered: number; outTotal: number; outAnswered: number; talkSeconds: number; needsCallback: number }>;
};
type Summary = {
  saved: number; duplicates: number; beforeStart: number; total: number; missed: number;
  reps: Array<{ name: string; extension: string; inAnswered: number; outTotal: number; outAnswered: number; talkSeconds: number }>;
};

/** يجمع نتايج الدفعات: كل مكالمة كاملة جوه دفعة واحدة فالجمع سليم. */
function addSummary(total: Summary | null, next: Summary): Summary {
  if (!total) return next;
  return {
    saved: total.saved + next.saved, duplicates: total.duplicates + next.duplicates, beforeStart: total.beforeStart + next.beforeStart,
    total: total.total + next.total, missed: total.missed + next.missed,
    reps: total.reps.map((rep) => {
      const other = next.reps.find((item) => item.extension === rep.extension);
      return other ? { ...rep, inAnswered: rep.inAnswered + other.inAnswered, outTotal: rep.outTotal + other.outTotal, outAnswered: rep.outAnswered + other.outAnswered, talkSeconds: rep.talkSeconds + other.talkSeconds } : rep;
    }),
  };
}

function talk(seconds: number) {
  if (!seconds) return "—";
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function when(value: string) {
  return new Intl.DateTimeFormat("ar-EG-u-nu-latn", { timeZone: "Asia/Riyadh", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function localPhone(phone: string) {
  return phone.startsWith("966") ? `0${phone.slice(3)}` : phone;
}

const KIND = {
  in: { label: "داخلة", icon: PhoneIncoming },
  out: { label: "صادرة", icon: PhoneOutgoing },
  missed: { label: "ماحدش رد", icon: PhoneX },
} as const;

type Filter = "all" | "callback" | "missed" | "new";

export function CallsTab({ data, onImported }: { data: CallsData; onImported: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ name: string; batches: string[][][]; preview: Summary } | null>(null);
  const [result, setResult] = useState<Summary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [agent, setAgent] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [limit, setLimit] = useState(30);

  async function send(batches: string[][][], dryRun: boolean) {
    let total: Summary | null = null;
    for (const rows of batches) {
      total = addSummary(total, await crmFetch<Summary>("/api/crm/sales-agent", { method: "POST", body: JSON.stringify({ action: "calls_import", rows, dryRun }) }));
    }
    return total as Summary;
  }

  async function pick(file: File | undefined) {
    if (!file) return;
    setBusy(true); setError(""); setPending(null); setResult(null);
    try {
      const batches = batchCdrRows(readCdrCsv(await file.text()));
      if (!batches.length) throw new Error("الملف مفيهوش مكالمات");
      setPending({ name: file.name, batches, preview: await send(batches, true) });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر قراءة الملف");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function save() {
    if (!pending) return;
    setBusy(true); setError("");
    try {
      setResult(await send(pending.batches, false));
      setPending(null);
      onImported();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر حفظ المكالمات. ارفع الملف تاني، المكالمات اللي اتحفظت مش هتتكرر.");
    } finally {
      setBusy(false);
    }
  }

  const calls = data.calls.filter((call) => (!agent || call.userId === agent)
    && (filter === "all" || (filter === "callback" && call.needsCallback) || (filter === "missed" && call.direction === "missed") || (filter === "new" && !call.inCrm)));
  const savable = pending ? pending.preview.total - pending.preview.beforeStart : 0;

  // برنامج المكتب بيبعت كل 5 دقايق (سكوت نص ساعة = واقف)؛ الإيميل يومي والإرسال اللحظي مع المكالمات بس (سكوت يوم ونص = واقف).
  const byEmail = data.agentSource === "email";
  const agentStopped = data.agentSeenAt ? Date.now() - Date.parse(data.agentSeenAt) > (data.agentSource === "office" ? 30 : 36 * 60) * 60_000 : false;

  return (
    <>
      {data.agentSeenAt ? (
        <div className={agentStopped ? "sa-callout" : "sa-agent-ok"}>
          <span>{agentStopped ? `السحب التلقائي واقف. ${byEmail ? "اتأكد إن إيميل السنترال بيوصل. " : data.agentSource === "push" ? "اتأكد إن الإرسال اللحظي مفعل في السنترال. " : "اتأكد إن جهاز المكتب شغال. "}` : "السحب التلقائي شغال. "}آخر اتصال: {when(data.agentSeenAt)}</span>
        </div>
      ) : null}
      {data.push?.last ? (
        <div className={data.push.last.legs ? "sa-agent-ok" : "sa-callout"}>
          <span>
            آخر رسالة لحظية من السنترال: {when(data.push.last.at)} · {data.push.last.legs ? `${data.push.last.legs} سجل` : "وصلت بصيغة مش مفهومة"}
            {!data.push.last.legs ? <small dir="ltr" style={{ display: "block", wordBreak: "break-all" }}>{data.push.last.fields?.join(", ")} {data.push.last.sample}</small> : null}
          </span>
        </div>
      ) : null}
      {data.push?.denied && (!data.push.last || data.push.denied.at > data.push.last.at) ? (
        <div className="sa-callout"><span>السنترال (أو غيره) حاول يبعت بيوزر أو كلمة سر غلط: {when(data.push.denied.at)}</span></div>
      ) : null}
      <section className="sa-panel">
        <header>
          <div>
            <h2>رفع سجل المكالمات (احتياطي)</h2>
            <p>من السنترال: CDR ← Download All Records (أو نتيجة البحث). بيتحفظ من {data.startDate} وبعده بس.{data.testMode ? " (وضع تجربة: مكالمات ديسمبر تختفي من 1 يناير 2027.)" : ""}{data.lastCallAt ? ` آخر مكالمة محفوظة: ${when(data.lastCallAt)}.` : ""}</p>
          </div>
        </header>
        <div className="sa-upload">
          <input ref={input} type="file" accept=".csv,text/csv" hidden onChange={(event) => void pick(event.target.files?.[0])} />
          <button type="button" disabled={busy} onClick={() => input.current?.click()}><UploadSimple size={17} weight="bold" /> {busy ? "جاري القراءة..." : "اختار ملف السجل"}</button>
          {error ? <p className="sa-upload-error" role="alert">{error}</p> : null}
          {result ? <p>اتحفظ {result.saved} مكالمة{result.duplicates ? ` · ${result.duplicates} كانت محفوظة قبل كده` : ""}{result.beforeStart ? ` · ${result.beforeStart} قبل تاريخ البداية ما اتحفظتش` : ""}.</p> : null}
        </div>
        {pending ? (
          <div className="sa-upload-preview">
            <p><b>فحص «{pending.name}»</b> (لسه ما اتحفظش حاجة): {pending.preview.total} مكالمة، منهم {pending.preview.missed} ماحدش رد عليها{pending.preview.beforeStart ? `، و${pending.preview.beforeStart} قبل ${data.startDate}` : ""}.</p>
            <ul>{pending.preview.reps.map((rep) => (
              <li key={rep.extension}>{rep.name} ({rep.extension}): داخلة {rep.inAnswered} · صادرة {rep.outTotal} (اترد على {rep.outAnswered}) · كلام {talk(rep.talkSeconds)}</li>
            ))}</ul>
            <div className="sa-actions">
              <button type="button" disabled={busy || !savable} onClick={() => void save()}>{savable ? `احفظ ${savable} مكالمة` : "مفيش مكالمات بعد تاريخ البداية"}</button>
              <button type="button" className="ghost" disabled={busy} onClick={() => setPending(null)}>إلغاء</button>
            </div>
          </div>
        ) : null}
      </section>

      {data.reps.length ? (
        <div className="sa-people">
          {data.reps.map((rep) => (
            <article key={rep.id}>
              <header>
                <span className="sa-avatar" aria-hidden="true">{rep.name.trim().charAt(0) || "؟"}</span>
                <div><h3>{rep.name}</h3><span>تحويلة {rep.extension}</span></div>
              </header>
              <dl>
                <div><dt>داخلة رد عليها</dt><dd>{rep.inAnswered}</dd></div>
                <div><dt>صادرة</dt><dd>{rep.outTotal}</dd></div>
                <div><dt>منها اترد عليها</dt><dd>{rep.outAnswered}</dd></div>
                <div><dt>إجمالي الكلام (دقيقة:ثانية)</dt><dd>{talk(rep.talkSeconds)}</dd></div>
                <div data-tone={rep.needsCallback ? "warning" : undefined}><dt>عملاء محتاجين إعادة اتصال</dt><dd>{rep.needsCallback}</dd></div>
              </dl>
            </article>
          ))}
        </div>
      ) : <div className="sa-callout"><span>مفيش مستخدم مربوط برقم تحويلة. ضيف الرقم من «المستخدمون والصلاحيات».</span></div>}

      <section className="sa-panel">
        <header><div><h2>المكالمات</h2>{data.missedToCall ? <p>{data.missedToCall} رقم اتصل وماحدش رد ولسه ما اتكلمش معاه حد</p> : null}</div><b>{calls.length}</b></header>
        <div className="sa-filters">
          <select value={agent} onChange={(event) => { setAgent(event.target.value); setLimit(30); }} aria-label="المندوب">
            <option value="">كل المناديب</option>
            {data.reps.map((rep) => <option key={rep.id} value={rep.id}>{rep.name}</option>)}
          </select>
          <select value={filter} onChange={(event) => { setFilter(event.target.value as Filter); setLimit(30); }} aria-label="نوع المكالمات">
            <option value="all">كل المكالمات</option>
            <option value="callback">محتاج إعادة اتصال</option>
            <option value="missed">ماحدش رد</option>
            <option value="new">أرقام مش في CRM</option>
          </select>
        </div>
        {calls.length ? (
          <ul className="sa-list">
            {calls.slice(0, limit).map((call) => {
              const Icon = KIND[call.direction].icon;
              return (
                <li key={call.id}>
                  <span className="sa-call-icon" data-kind={call.direction} data-answered={call.answered}><Icon size={17} weight="bold" /></span>
                  <div>
                    <b>{call.customer || <bdi dir="ltr">{localPhone(call.phone)}</bdi>}</b>
                    <span>{KIND[call.direction].label}{call.direction === "out" && !call.answered ? " · ماردش" : ""}{call.agent ? ` · ${call.agent}` : ""}{call.customer ? <> · <bdi dir="ltr">{localPhone(call.phone)}</bdi></> : null} · {when(call.startedAt)}</span>
                  </div>
                  {call.needsCallback ? <em><ClockCountdown size={13} /> إعادة اتصال</em> : <span className="sa-badge"><Phone size={12} /> {talk(call.talkSeconds)}</span>}
                </li>
              );
            })}
          </ul>
        ) : <div className="sa-empty"><Phone size={26} weight="duotone" /><span>مفيش مكالمات في الفترة</span></div>}
        {calls.length > limit ? <button type="button" className="sa-more" onClick={() => setLimit(limit + 100)}>عرض أكتر ({calls.length - limit})</button> : null}
      </section>
    </>
  );
}
