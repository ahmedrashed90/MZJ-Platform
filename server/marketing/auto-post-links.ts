import { getSql } from '../_db.js';

type Sql = ReturnType<typeof getSql>;

/**
 * Persists the real post link (and its actual Saudi publishing day) of lines that were published
 * through the platform's own scheduler / direct publishing, so nobody has to paste it by hand.
 *
 * Exact mapping only: plan line → publish target → published schedule → that schedule's own
 * published post (permalink) or provider result URL. No guessing by caption or date.
 * A line with a manual link or a manual publishing date is never touched, and like the manual
 * save the first stored link/date is final. Stories without a permanent link have no URL, so they stay manual.
 */
export async function autoSavePublishedPostLinks(sql: Sql = getSql()) {
  const saved = await sql.begin(async tx => {
    await tx`set local lock_timeout='3s'`;
    await tx`set local statement_timeout='20s'`;
    return tx<{ id: string; url: string; published_on: string }[]>`
      with source as (
        select distinct on (target.line_id) target.line_id,
          coalesce(nullif(btrim(pp.permalink),''),nullif(btrim(s.publish_result->>'url'),'')) as url,
          (coalesce(s.published_at,pp.published_at) at time zone 'Asia/Riyadh')::date as published_on
        from marketing.work_publish_targets target
        join marketing.work_plan_items li on li.id=target.line_id and li.is_deleted=false
          and coalesce(li.manual_post_url,'')='' and li.manual_published_on is null
        join marketing.work_plans p on p.id=li.plan_id and p.is_deleted=false and p.review_status in ('publishing','published')
        join marketing.publish_schedule s on s.id=target.schedule_id and s.status='published'
        left join marketing.published_posts pp on pp.schedule_id=s.id
        where coalesce(nullif(btrim(pp.permalink),''),nullif(btrim(s.publish_result->>'url'),'')) ~* '^https?://[^[:space:]]+$'
          and coalesce(s.published_at,pp.published_at) is not null
        order by target.line_id,coalesce(s.published_at,pp.published_at) desc
      )
      update marketing.work_plan_items l
      set manual_post_url=source.url,manual_published_on=source.published_on,updated_at=now(),version=version+1
      from source
      where l.id=source.line_id and coalesce(l.manual_post_url,'')='' and l.manual_published_on is null
      returning l.id::text as id,source.url,source.published_on::text as published_on`;
  });
  for (const row of saved) {
    await sql`insert into audit.activity_log(user_id,system_code,action,entity_type,entity_id,after_data)
      values(null,'marketing','work_save_plan_post_url','marketing_workflow',${row.id},
        ${sql.json({ lineId: row.id, url: row.url, publishedOn: row.published_on, automatic: true })})`;
  }
  return { saved: saved.length };
}
