import { useEffect, useRef, useState } from "react";
import { Robot, PaperPlaneRight, X } from "@phosphor-icons/react";
import { marketingFetch } from "../api";
import "./agent.css";

type Msg = { role: "user" | "assistant"; content: string };
type Status = { mode: string; configured: boolean; strategyConfigured: boolean; callsToday: number; dailyCallLimit: number };

const SUGGESTIONS = ["إيه وضع التسويق النهارده؟", "إيه التاسكات المتأخرة؟", "اعرض جدول النشر الأسبوع الجاي", "لخّص الأجندات الحالية"];

export function AgentPanel() {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    marketingFetch<Status & { ok: boolean }>("/api/agent").then(setStatus).catch(() => setStatus(null));
  }, [open]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [messages, busy]);

  async function send(value: string) {
    const message = value.trim();
    if (!message || busy) return;
    setError(""); setText(""); setBusy(true);
    const history = messages;
    setMessages([...history, { role: "user", content: message }]);
    try {
      const result = await marketingFetch<{ ok: boolean; reply: string }>("/api/agent", { method: "POST", body: JSON.stringify({ message, history }) });
      setMessages((current) => [...current, { role: "assistant", content: result.reply }]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تنفيذ الطلب");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="agent-fab" onClick={() => setOpen((v) => !v)} aria-label="مدير التسويق الذكي">
        <Robot size={22} weight="duotone" /><span>مدير التسويق الذكي</span>
      </button>
      {open ? (
        <aside className="agent-panel" dir="rtl" aria-label="مدير التسويق الذكي">
          <header>
            <div><strong>مدير التسويق الذكي</strong><small>وضع القراءة فقط · لا يغيّر أي تاريخ</small></div>
            <button type="button" onClick={() => setOpen(false)} aria-label="إغلاق"><X size={18} /></button>
          </header>
          {status && !status.configured ? <p className="agent-warn">مفتاح Claude API غير مضبوط في Vercel.</p> : null}
          {status && status.configured && !status.strategyConfigured ? <p className="agent-warn">الربط مع سيستم الاستراتيجية غير مفعّل بعد (MZJ_STRATEGY_AGENT_KEY).</p> : null}
          <div className="agent-body">
            {!messages.length ? (
              <div className="agent-empty">
                <p>اسألني عن حالة التسويق وسيستم الاستراتيجية. أقرأ فقط ولا أنفذ.</p>
                <div className="agent-chips">{SUGGESTIONS.map((s) => <button type="button" key={s} onClick={() => send(s)}>{s}</button>)}</div>
              </div>
            ) : messages.map((m, i) => <div key={i} className={`agent-msg ${m.role}`}>{m.content}</div>)}
            {busy ? <div className="agent-msg assistant agent-typing">يقرأ البيانات…</div> : null}
            {error ? <p className="agent-warn">{error}</p> : null}
            <div ref={endRef} />
          </div>
          <form onSubmit={(e) => { e.preventDefault(); void send(text); }}>
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="اكتب سؤالك…" maxLength={4000} />
            <button type="submit" disabled={busy || !text.trim()} aria-label="إرسال"><PaperPlaneRight size={18} weight="fill" /></button>
          </form>
          {status ? <footer>{status.callsToday} / {status.dailyCallLimit} رسالة اليوم</footer> : null}
        </aside>
      ) : null}
    </>
  );
}
