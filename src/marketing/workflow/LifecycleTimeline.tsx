import { parseReviewNote } from '../../../shared/marketing-review-note-format';
import { showDate } from './api';

export type LifecycleEntry = { event: string; note: string; actor_name: string; created_at: string; category_name: string; data?: Record<string, any> };

const labels: Record<string, string> = {
  draft_created: 'إنشاء المسودة', ideas_added: 'إضافة أفكار للمسودة', plan_created: 'إنشاء الجدول', submitted: 'إرسال للمراجعة',
  revision_requested: 'طلب تعديل', draft_reopened: 'إرجاع كمسودة للتعديل', approved: 'اعتماد', draft_archived: 'أرشفة المسودة', plan_deleted: 'حذف',
};
const tone: Record<string, string> = { approved: 'ok', revision_requested: 'warn', plan_deleted: 'bad', draft_archived: 'bad' };

/** Full lifecycle of an agenda or campaign, newest first: draft, review rounds, approval, deletion. */
export function LifecycleTimeline({ entries, open, title = 'السجل الكامل' }: { entries: LifecycleEntry[]; open?: boolean; title?: string }) {
  if (!entries?.length) return null;
  return <details className="mkw-plan-history mkw-lifecycle" open={open}>
    <summary>{title} ({entries.length})</summary>
    {entries.map((entry, index) => {
      const count = Number(entry.data?.count || 0);
      return <article key={index} className={`mkw-lifecycle-${tone[entry.event] || 'plain'}`}>
        <strong>{labels[entry.event] || entry.event}{entry.actor_name ? ` — ${entry.actor_name}` : ''}</strong>
        <small>{showDate(entry.created_at, true)}</small>
        {entry.event === 'ideas_added' && count > 0 && <small>عدد الأفكار: {count}{Array.isArray(entry.data?.ideaCodes) ? ` (${entry.data!.ideaCodes.join('، ')})` : ''}</small>}
        {entry.category_name && <small>نوع الملاحظة: {entry.category_name}</small>}
        {entry.note && <div className="mkw-review-document">{parseReviewNote(entry.note).map((block, i) => <p key={i}>{block.text}</p>)}</div>}
      </article>;
    })}
  </details>;
}
