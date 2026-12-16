import { Fragment, useEffect, useMemo, useState } from 'react';
import { Medal, TrendUp, UsersThree, CalendarBlank } from '@phosphor-icons/react';
import { workRatingLevel } from '../../../shared/marketing-workflow';
import { RatingStars } from '../workflow/TaskDetail';
import { isValidRatingPeriod, ratingDatesForSelection, selectionForRatingDates } from './ratingsDateFilters';
import { useWorkQuery } from '../workflow/api';
import '../marketing.css';

type Rating = {
  item_id: string; assignee_id: string; assignee_name: string; percentage: number;
  scores: { criterionId: string; criterionName: string; score: number }[];
  created_at: string; updated_at: string; requested_on?: string; idea_name: string; task_name: string;
  task_no: string; reviewer_name: string; outcome?: 'approved' | 'rejected';
};
type RatingPayload = { ok: true; rows: Rating[]; canViewAll: boolean };
const dateKey = (date: Date) => new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
const ratingDate = (timestamp: string) => dateKey(new Date(timestamp));
// A rating belongs to the date the requirement was requested for (its due date), not to the day it was delivered or graded.
const periodDay = (row: Pick<Rating, 'requested_on' | 'created_at'>) => row.requested_on || ratingDate(row.created_at);
const defaultFrom = () => `${dateKey(new Date()).slice(0,7)}-01`;
const monthFormat = new Intl.DateTimeFormat('ar-SA-u-ca-gregory', { year: 'numeric', month: 'long' });
const asPercent = (value: number) => `${value.toLocaleString('ar-SA-u-nu-latn', {maximumFractionDigits: 2})}%`;

type Ranking = { id: string; name: string; percentage: number; count: number; ratings: Rating[] };
function rankRatings(rows: Rating[]): Ranking[] {
  const map = new Map<string, Rating[]>();
  for (const row of rows) map.set(row.assignee_id, [...(map.get(row.assignee_id) || []), row]);
  return [...map.entries()].map(([id, ratings]) => ({ id, name: ratings[0]?.assignee_name || id,
    count: ratings.length, percentage: Math.round(ratings.reduce((a, r) => a + Number(r.percentage), 0) / ratings.length * 100) / 100, ratings }))
    .sort((a, b) => b.percentage - a.percentage || b.count - a.count || a.name.localeCompare(b.name, 'ar'));
}

export function MarketingRatingsPage() {
  const [from, setFrom] = useState(defaultFrom);
  const [to, setTo] = useState(() => dateKey(new Date()));
  const [applied, setApplied] = useState({ from: defaultFrom(), to: dateKey(new Date()) });
  const [assignee, setAssignee] = useState('all');
  const [month, setMonth] = useState(() => dateKey(new Date()).slice(5,7));
  const [year, setYear] = useState(() => dateKey(new Date()).slice(0,4));
  const [expanded, setExpanded] = useState('');
  const valid = isValidRatingPeriod(from, to);
  const editDates = (nextFrom: string, nextTo: string) => {
    setFrom(nextFrom);
    setTo(nextTo);
    const selected = selectionForRatingDates(nextFrom, nextTo);
    setMonth(selected.month);
    setYear(selected.year);
  };
  const editCalendar = (nextMonth: string, nextYear: string) => {
    const period = ratingDatesForSelection(nextMonth, nextYear, dateKey(new Date()));
    setFrom(period.from);
    setTo(period.to);
    setMonth(period.month);
    setYear(period.year);
  };
  const applyPeriod = () => {
    if (!valid) return;
    setExpanded('');
    setApplied({ from, to });
  };
  const query = useWorkQuery<RatingPayload>('ratings', { dateFrom: applied.from, dateTo: applied.to });
  // Keep the ranking up-to-date when a requirement is graded in another panel.
  useEffect(() => {
    const refreshRatings = () => { if (document.visibilityState === 'visible') void query.reload(); };
    window.addEventListener('mzj-marketing-work-changed', refreshRatings);
    return () => window.removeEventListener('mzj-marketing-work-changed', refreshRatings);
  }, [query.reload]);
  const all = query.data?.rows || [];
  const people = useMemo(() => [...new Map(all.map(row => [row.assignee_id, row.assignee_name])).entries()].sort((a,b) => a[1].localeCompare(b[1], 'ar')), [all]);
  const years = useMemo(() => [...new Set([
    ...Array.from({length: 10}, (_, i) => String(Number(dateKey(new Date()).slice(0, 4)) - i)),
    year, from.slice(0,4), to.slice(0,4), ...all.map(row => periodDay(row).slice(0,4))])]
    .filter(value => /^\d{4}$/.test(value)).sort().reverse(), [all, year, from, to]);
  // The server already filters by the applied range. Do not filter its rows by
  // another, possibly stale month/year: custom ranges may cross month boundaries.
  const rows = useMemo(() => all.filter(row => assignee === 'all' || row.assignee_id === assignee), [all,assignee]);
  const ranking = useMemo(() => rankRatings(rows), [rows]);
  const months = useMemo(() => {
    const groups = new Map<string, Rating[]>();
    for (const row of all) {
      const key = periodDay(row).slice(0,7);
      groups.set(key, [...(groups.get(key) || []), row]);
    }
    return [...groups.entries()].sort((a,b) => b[0].localeCompare(a[0])).map(([key, group]) => {
      const leaders = rankRatings(group.filter(row => assignee === 'all' || row.assignee_id === assignee));
      return { key, winner: leaders[0] || null, count: group.length };
    }).filter(month => month.winner);
  }, [all,assignee]);
  const average = rows.length ? rows.reduce((sum,row)=>sum+Number(row.percentage),0)/rows.length : null;
  return <div className="mkw-rating-dashboard">
    <section className="panel mkw-ratings-head"><div><h2>تقييمات المنفذين</h2></div>
      <div className="mkw-ratings-filters">
        <label>من تاريخ<input type="date" value={from} onChange={e => editDates(e.target.value, to)}/></label>
        <label>إلى تاريخ<input type="date" value={to} onChange={e => editDates(from, e.target.value)}/></label>
        <button type="button" className="primary-button mkw-ratings-apply-button" disabled={!valid || query.loading} onClick={applyPeriod}><CalendarBlank size={17} weight="bold"/>تطبيق التاريخ</button>
        <label>الشهر<select value={month} onChange={e=>editCalendar(e.target.value, year)}><option value="all">جميع الشهور</option>{Array.from({length:12},(_,i)=>String(i+1).padStart(2,'0')).map(m=><option key={m} value={m}>{monthFormat.format(new Date(2026,Number(m)-1,1)).split(' ')[0]}</option>)}</select></label>
        <label>السنة<select value={year} onChange={e=>editCalendar(e.target.value === 'all' ? 'all' : month, e.target.value)}><option value="all">جميع السنوات</option>{years.map(y=><option key={y} value={y}>{y}</option>)}</select></label>
        <label>المنفذ<select value={assignee} onChange={e=>setAssignee(e.target.value)}><option value="all">كل المنفذين</option>{people.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
      </div>
    </section>
    {query.error && <div className="mkw-alert" role="alert">{query.error}</div>}
    <div className="mkw-ratings-stats">
      <article className="panel"><Medal size={28}/><span>أعلى تقييم خلال الفترة</span><strong>{ranking.length ? asPercent(ranking[0].percentage) : '—'}</strong><small>{ranking[0]?.name || ''}</small></article>
      <article className="panel"><TrendUp size={28}/><span>متوسط جودة التنفيذ</span><strong>{average === null ? '—' : asPercent(average)}</strong><small>{rows.length.toLocaleString('ar-SA-u-nu-latn')} مطلوب مقيّم</small></article>
      <article className="panel"><UsersThree size={28}/><span>المنفذون المقيّمون</span><strong>{ranking.length.toLocaleString('ar-SA-u-nu-latn')}</strong></article>
    </div>
    <section className="panel mkw-ratings-monthly"><header><CalendarBlank size={23}/><h3>أعلى تقييم خلال كل شهر</h3></header>
      <div className="mkw-ratings-months">{months.map(({key,winner}) => winner && <article key={key}><small>{monthFormat.format(new Date(`${key}-01T12:00:00Z`))}</small><strong>{winner.name}</strong>
        <div className="mkw-ratings-monthly-grade"><span>التقدير</span><strong className={`mkw-rating-level is-${workRatingLevel(winner.percentage).css}`}>{workRatingLevel(winner.percentage).label}</strong></div>
        <div className="mkw-ratings-monthly-grade"><span>نتيجة التقدير</span><b>{asPercent(winner.percentage)}</b></div>
        <RatingStars percentage={winner.percentage}/><span>{winner.count} مطلوب مقيّم</span></article>)}</div>
      {!months.length && <div className="mkw-ratings-empty">لا توجد تقييمات للفترة المحددة</div>}
    </section>
    <section className="panel mkw-ratings-ranking"><h3>ترتيب المنفذين</h3>
      <div className="mkw-ratings-table-scroll"><table><thead><tr><th>الترتيب</th><th>المنفذ</th><th>عدد المطلوبات المقيّمة</th><th>نسبة الجودة</th><th>التقدير</th><th>النجوم</th><th>التفاصيل</th></tr></thead><tbody>
        {ranking.map((row,index) => <Fragment key={row.id}><tr><td>{index+1}</td><td>{row.name}</td><td>{row.count}</td><td><strong>{asPercent(row.percentage)}</strong></td><td><span className={`mkw-rating-level is-${workRatingLevel(row.percentage).css}`}>{workRatingLevel(row.percentage).label}</span></td><td><RatingStars percentage={row.percentage}/></td><td><button type="button" className="secondary-button small" onClick={() => setExpanded(expanded === row.id ? '' : row.id)}>{expanded === row.id ? 'إغلاق' : 'عرض المطلوبات'}</button></td></tr>
          {expanded === row.id && <tr key={`${row.id}-detail`} className="mkw-rating-detail-row"><td colSpan={7}><div>{row.ratings.map(item=><article key={item.item_id}><div><strong>{item.task_no} · {item.idea_name}{item.outcome === 'rejected' ? ' · مطلوب مرفوض' : ''}</strong><span>{item.reviewer_name} · {item.requested_on ? `مطلوب بتاريخ ${item.requested_on}` : new Date(item.created_at).toLocaleDateString('ar-SA-u-ca-gregory-nu-latn',{timeZone:'Asia/Riyadh'})}</span></div><b>{asPercent(Number(item.percentage))}</b><div>{item.scores.map(score=><small key={score.criterionId} className={Number(score.score)>=3?'is-full':'is-low'}><span>{score.criterionName}</span><b>{score.score} / 3</b></small>)}</div></article>)}</div></td></tr>}
        </Fragment>)}
        {!ranking.length && <tr><td colSpan={7}>لا توجد تقييمات للفترة المحددة</td></tr>}
      </tbody></table></div>
    </section>
  </div>;
}
