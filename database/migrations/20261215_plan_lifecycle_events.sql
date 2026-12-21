-- Full lifecycle log of agendas and campaigns (drafts and approved plans).
-- Additive and idempotent: one new table, no change to existing tables.
-- No foreign keys on purpose: the log must survive the hard delete of a trial
-- plan and its draft. Submitted / revision / approved keep living in
-- marketing.work_plan_reviews and are merged by the reader, not copied.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';
create table if not exists marketing.plan_lifecycle_events (
  id uuid primary key default gen_random_uuid(),
  draft_id uuid,
  plan_id uuid,
  kind text not null check (kind in ('agenda','campaign')),
  plan_name text not null default '',
  plan_no text,
  event text not null check (event in ('draft_created','ideas_added','draft_reopened','draft_archived','plan_deleted')),
  note text not null default '',
  actor_id uuid,
  actor_name text not null default '',
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists plan_lifecycle_events_draft_idx on marketing.plan_lifecycle_events(draft_id, created_at desc) where draft_id is not null;
create index if not exists plan_lifecycle_events_plan_idx on marketing.plan_lifecycle_events(plan_id, created_at desc) where plan_id is not null;
commit;
