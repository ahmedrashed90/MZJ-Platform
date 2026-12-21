import { useEffect, useState } from 'react';
import { WorkAlert } from './components';
import { workPost } from './api';
import { GRADES, gradeForScore, publisherCriteria, publisherRatingResult, type PublisherScores } from '../../../shared/marketing-publisher-rating';

export type PublisherRatingData = { migrationRequired: boolean; rating: { scores: PublisherScores; percentage: number | null; rated_by_name?: string; updated_at?: string } | null };

/** «تقييم منفذ النشر»: each criterion is chosen 0–3 (optional); the result is shown once all are chosen. */
export function PublisherRating({ planId, kind, canRate, data, onSaved }: { planId: string; kind: 'agenda' | 'campaign'; canRate: boolean; data?: PublisherRatingData; onSaved: () => void }) {
  const criteria = publisherCriteria(kind);
  const [scores, setScores] = useState<PublisherScores>({});
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  useEffect(() => { setScores(data?.rating?.scores || {}); }, [data]);
  if (!data) return null;
  const result = publisherRatingResult(kind, scores);
  async function save() {
    setBusy(true); setError(''); setMessage('');
    try { await workPost('save_plan_publisher_rating', { planId, scores }); setMessage('تم حفظ تقييم منفذ النشر'); onSaved(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'تعذر حفظ التقييم'); }
    finally { setBusy(false); }
  }
  return <section className="mkw-panel mkw-publisher-rating" aria-label="تقييم منفذ النشر">
    <div className="mkw-section-title"><div><h3>تقييم منفذ النشر</h3><p className="mkw-muted">كل بند من 0 إلى 3{kind === 'campaign' ? '، وجودة الحملة تختارها بعد مراجعتها في التقارير' : ''}.</p></div>
      {result.complete && result.grade && <span className={`mkw-grade is-${result.grade.tone}`}>{result.grade.label} · {result.percentage}%</span>}</div>
    <WorkAlert>{error}</WorkAlert><WorkAlert success>{message}</WorkAlert>
    {data.migrationRequired && <p className="mkw-muted">يلزم تشغيل ملف تحديث تقييم منفذ النشر أولًا.</p>}
    <div className="mkw-publisher-rating-list">{criteria.map(criterion => {
      const value = scores[criterion.key];
      return <div className="mkw-publisher-rating-row" key={criterion.key}>
        <strong>{criterion.label}</strong>
        <div className="mkw-publisher-rating-choices" role="radiogroup" aria-label={criterion.label}>{GRADES.map(grade =>
          <button type="button" key={grade.score} role="radio" aria-checked={value === grade.score} disabled={!canRate || busy || data.migrationRequired}
            className={`mkw-grade-choice is-${grade.tone}${value === grade.score ? ' is-selected' : ''}`}
            onClick={() => setScores(current => ({ ...current, [criterion.key]: current[criterion.key] === grade.score ? null : grade.score }))}>{grade.score} · {grade.label}</button>)}
        </div>
        {typeof value === 'number' && <span className={`mkw-grade is-${gradeForScore(value).tone}`}>{gradeForScore(value).label}</span>}
      </div>;
    })}</div>
    <div className="mkw-publisher-rating-footer">
      <span className="mkw-muted">{result.complete ? `النتيجة ${result.percentage}%` : `تم اختيار ${result.chosen} من ${result.total} بنود`}{data.rating?.rated_by_name ? ` · آخر تقييم: ${data.rating.rated_by_name}` : ''}</span>
      {canRate && <button type="button" className="primary" disabled={busy || data.migrationRequired} onClick={() => void save()}>حفظ التقييم</button>}
    </div>
  </section>;
}
