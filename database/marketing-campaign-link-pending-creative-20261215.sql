-- schema-29: a post may be linked to its campaign before the platform has any ad for it
-- («ربط مبدئي»). Such a link is NOT a completed link: it never marks the post as published.
-- No row is changed or deleted. Run once before deploying the new source.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.strategy_campaign_links add column if not exists creative_pending boolean not null default false;
create index if not exists strategy_campaign_links_pending_idx
  on marketing.strategy_campaign_links(platform,account_id,campaign_id) where creative_pending;
insert into marketing.workflow_migrations(code) values('schema-29') on conflict do nothing;
commit;
