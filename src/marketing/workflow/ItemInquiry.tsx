import { useState } from 'react';
import { PaperPlaneTilt, Question } from '@phosphor-icons/react';
import { WORK_INQUIRY_RETURN_STATES, type WorkItem } from '../../../shared/marketing-workflow';
import { WorkAlert } from './components';
import { showDate, workPost } from './api';

const STATE_LABEL: Record<string, string> = {
  in_progress: 'قيد التنفيذ', editing: 'قيد التعديل', revision: 'مطلوب تعديل', submitted: 'قيد المراجعة',
};

/** The «استفسار» button and its conversation. The executor asks from here and the
 * reviewer answers from the SAME place; the answer returns the requirement to the
 * exact state it had before the question. */
export function ItemInquiry({ item, own, canAnswer, refresh }: {
  item: WorkItem; own: boolean; canAnswer: boolean; refresh: () => Promise<void>;
}) {
  const inquiries = item.inquiries || [];
  const open = inquiries.find(entry => !entry.answered_at) || null;
  const canAsk = own && !open && (WORK_INQUIRY_RETURN_STATES as readonly string[]).includes(item.status);
  const [composing, setComposing] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!inquiries.length && !canAsk) return null;

  async function send(action: 'ask_inquiry' | 'answer_inquiry') {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true); setError('');
    try {
      await workPost(action, action === 'ask_inquiry'
        ? { itemId: item.id, version: item.version, question: value }
        : { itemId: item.id, version: item.version, answer: value });
      setText(''); setComposing(false);
      await refresh();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'تعذر إرسال الرسالة'); }
    finally { setBusy(false); }
  }

  return <section className="mkw-inquiry" aria-label="الاستفسارات">
    <div className="mkw-section-title"><h4><Question size={18}/> الاستفسارات</h4>
      {canAsk && !composing && <button type="button" className="secondary" disabled={busy}
        onClick={() => { setComposing(true); setError(''); }}>استفسار</button>}
    </div>
    <WorkAlert>{error}</WorkAlert>
    {open && <p className="mkw-inquiry-state" role="status">حالة المطلوب: <strong>قيد الاستفسار</strong> — بانتظار رد المراجع.
      بعد الرد يعود المطلوب إلى حالته السابقة: {STATE_LABEL[open.status_before] || open.status_before}.</p>}
    {inquiries.length > 0 && <div className="mkw-inquiry-list">{inquiries.map(entry => <article key={entry.id} className="mkw-inquiry-record">
      <header><strong>استفسار من {entry.asked_by_name || 'المنفذ'}</strong><span>{showDate(entry.asked_at, true)}</span></header>
      <p className="mkw-inquiry-text">{entry.question}</p>
      {entry.answered_at
        ? <div className="mkw-inquiry-answer"><header><strong>رد {entry.answered_by_name || 'المراجع'}</strong><span>{showDate(entry.answered_at, true)}</span></header>
            <p className="mkw-inquiry-text">{entry.answer}</p></div>
        : <small className="mkw-muted">بانتظار الرد</small>}
    </article>)}</div>}
    {composing && canAsk && <div className="mkw-inquiry-compose">
      <label>اكتب استفسارك<textarea rows={4} dir="rtl" value={text} maxLength={4000} disabled={busy}
        placeholder="اكتب ما تريد السؤال عنه في هذا المطلوب" onChange={event => setText(event.target.value)}/></label>
      <div className="mkw-actions">
        <button type="button" className="primary" disabled={busy || !text.trim()} onClick={() => void send('ask_inquiry')}>
          <PaperPlaneTilt size={16}/> إرسال الاستفسار</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => { setComposing(false); setText(''); }}>إلغاء</button>
      </div>
    </div>}
    {open && canAnswer && <div className="mkw-inquiry-compose">
      <label>الرد على الاستفسار<textarea rows={4} dir="rtl" value={text} maxLength={4000} disabled={busy}
        placeholder="اكتب الرد على استفسار المنفذ" onChange={event => setText(event.target.value)}/></label>
      <div className="mkw-actions">
        <button type="button" className="primary" disabled={busy || !text.trim()} onClick={() => void send('answer_inquiry')}>
          <PaperPlaneTilt size={16}/> إرسال الرد</button>
      </div>
    </div>}
  </section>;
}
