begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.work_items drop constraint if exists work_items_status_check;
alter table marketing.work_items add constraint work_items_status_check
  check(status in ('in_progress','submitted','revision','editing','approved','rejected','inquiry'));
create table if not exists marketing.work_item_inquiries (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references marketing.work_items(id) on delete cascade,
  question text not null check(char_length(question) between 1 and 4000),
  asked_by uuid not null references core.users(id),
  asked_at timestamptz not null default now(),
  status_before text not null check(status_before in ('in_progress','submitted','revision','editing')),
  answer text check(answer is null or char_length(answer) between 1 and 4000),
  answered_by uuid references core.users(id),
  answered_at timestamptz,
  check((answer is null and answered_by is null and answered_at is null) or (answer is not null and answered_by is not null and answered_at is not null))
);
create unique index if not exists work_item_inquiries_one_open on marketing.work_item_inquiries(item_id) where answered_at is null;
create index if not exists work_item_inquiries_item on marketing.work_item_inquiries(item_id,asked_at);
insert into marketing.workflow_migrations(code) values('schema-24') on conflict do nothing;
commit;
