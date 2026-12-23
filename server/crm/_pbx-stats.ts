/**
 * أرقام المكالمات لتقارير مدير المبيعات. المندوب اللي مالوش تحويلة «مش مربوط»: ما بيتحسبلوش صفر.
 */
import { getSql } from "../_db.js";
import { pbxVisibleFrom } from "../../shared/pbx-cdr.js";
import { ensurePbxCallsSchema } from "./_sales-agent-calls.js";

export type RepCalls = { inAnswered: number; outTotal: number; outAnswered: number; talkSeconds: number; needsCallback: number };
export const noCalls = (): RepCalls => ({ inAnswered: 0, outTotal: 0, outAnswered: 0, talkSeconds: 0, needsCallback: 0 });

/** لكل مندوب مربوط برقم تحويلة (حتى لو مفيش مكالمات في الفترة). */
export async function repCallStats(from: string, to: string) {
  await ensurePbxCallsSchema();
  const rows = await getSql()<any[]>`
    select u.id::text,
      count(c.id) filter (where c.direction='in')::int as in_answered,
      count(c.id) filter (where c.direction='out')::int as out_total,
      count(c.id) filter (where c.direction='out' and c.answered)::int as out_answered,
      coalesce(sum(c.talk_seconds),0)::int as talk_seconds,
      count(distinct c.customer_phone) filter (where not c.answered and not exists(
        select 1 from crm.pbx_calls later where later.customer_phone=c.customer_phone and later.started_at>c.started_at))::int as needs_callback
    from core.users u
    left join crm.pbx_calls c on c.user_id=u.id and c.started_at>=${pbxVisibleFrom()}::timestamptz
      and (c.started_at at time zone 'Asia/Riyadh')::date between ${from}::date and ${to}::date
    where u.pbx_extension is not null and u.pbx_extension<>''
    group by u.id
  `;
  return new Map<string, RepCalls>(rows.map((row) => [row.id, {
    inAnswered: row.in_answered, outTotal: row.out_total, outAnswered: row.out_answered, talkSeconds: row.talk_seconds, needsCallback: row.needs_callback,
  }]));
}

export type LeadCallCount = { answered: number; unanswered: number; talkSeconds: number };

/** مكالمات كل عميل (بآخر 9 أرقام من جواله). */
export async function leadCallCounts(leadIds: string[]) {
  const result = new Map<string, LeadCallCount>();
  if (!leadIds.length) return result;
  await ensurePbxCallsSchema();
  const rows = await getSql()<any[]>`
    with wanted as (
      select id, right(regexp_replace(coalesce(phone_normalized,phone,''),'\\D','','g'),9) as tail
      from crm.leads where id=any(${leadIds}::uuid[])
    )
    select w.id::text,
      count(*) filter (where c.answered)::int as answered,
      count(*) filter (where not c.answered)::int as unanswered,
      coalesce(sum(c.talk_seconds),0)::int as talk_seconds
    from wanted w join crm.pbx_calls c on right(c.customer_phone,9)=w.tail
    where length(w.tail)=9 and c.started_at>=${pbxVisibleFrom()}::timestamptz
    group by w.id
  `;
  for (const row of rows) result.set(row.id, { answered: row.answered, unanswered: row.unanswered, talkSeconds: row.talk_seconds });
  return result;
}

export function callsLine(calls: RepCalls) {
  const minutes = Math.round(calls.talkSeconds / 60);
  return `مكالمات: رد على ${calls.inAnswered} واردة، وعمل ${calls.outTotal} صادرة (اترد على ${calls.outAnswered})، كلام ${minutes} دقيقة.`;
}
