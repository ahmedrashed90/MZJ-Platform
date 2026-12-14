-- schema-28: allow multiple MZJ posts to reference the same verified ad.
-- No row updates, deletions, or changes to CRM/attribution.
-- Apply once to the intended database before deploying the new source.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
create index if not exists strategy_campaign_links_ad_lookup_idx
  on marketing.strategy_campaign_links(platform,account_id,campaign_id,ad_id)
  where ad_id is not null;
drop index if exists marketing.strategy_campaign_links_one_post_per_ad_idx;
insert into marketing.workflow_migrations(code) values('schema-28') on conflict do nothing;
commit;
