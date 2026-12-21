import { getSql, runSqlScript, tryWithDatabaseAdvisoryLock } from './_db.js';

import { W } from '../shared/marketing-workflow-labels.js';

export const MARKETING_WORKFLOW_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
create schema if not exists marketing;
create table if not exists marketing.workflow_migrations(code text primary key, applied_at timestamptz not null default now());
create sequence if not exists marketing.work_task_number_seq as bigint;
create sequence if not exists marketing.work_plan_number_seq as bigint;
create table if not exists marketing.work_reservations (
  id uuid primary key default gen_random_uuid(), request_key uuid not null, created_by uuid not null references core.users(id),
  task_number bigint not null default nextval('marketing.work_task_number_seq') unique,
  created_at timestamptz not null default now(), used_at timestamptz, unique(created_by,request_key)
);
create table if not exists marketing.work_tasks (
  id uuid primary key references marketing.work_reservations(id),
  task_number bigint not null unique, task_no text not null unique, name text not null,
  type_id uuid not null references marketing.campaign_types(id),
  created_by uuid not null references core.users(id), created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  status text not null default 'active' check(status in ('active','completed','empty')),
  completed_at timestamptz, version integer not null default 1,
  is_deleted boolean not null default false, deleted_at timestamptz, deleted_by uuid references core.users(id)
);
create table if not exists marketing.work_items (
  id uuid primary key default gen_random_uuid(), task_id uuid not null references marketing.work_tasks(id) on delete cascade,
  client_key uuid not null, department_id uuid not null references marketing.departments(id), assigned_to uuid not null references core.users(id),
  media_kind text not null check(media_kind in ('image','video')),
  idea_name text not null default '', idea text not null default '', formats jsonb not null default '[]', due_on date not null,
  status text not null default 'in_progress' check(status in ('in_progress','submitted','revision','editing','approved','rejected')),
  submitted_at timestamptz, approved_at timestamptz, approved_by uuid references core.users(id),
  review_note text not null default '', version integer not null default 1, sort_order integer not null default 0,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(task_id,client_key), check(jsonb_typeof(formats)='array' and jsonb_array_length(formats)>0)
);
alter table marketing.work_tasks add column if not exists is_deleted boolean not null default false;
alter table marketing.work_tasks add column if not exists deleted_at timestamptz;
alter table marketing.work_tasks add column if not exists deleted_by uuid references core.users(id);
create index if not exists work_items_task on marketing.work_items(task_id,sort_order);
create index if not exists work_items_delivery on marketing.work_items(assigned_to,due_on,status);
create index if not exists work_items_approved on marketing.work_items(approved_at desc) where status='approved';
create table if not exists marketing.work_uploads (
  file_id uuid primary key references marketing.files(id) on delete cascade,
  reservation_id uuid references marketing.work_reservations(id), item_id uuid references marketing.work_items(id) on delete cascade,
  category text not null check(category in ('idea','final')), format_ids jsonb not null default '[]',
  created_by uuid not null references core.users(id), created_at timestamptz not null default now(),
  committed_at timestamptz, cancelled_at timestamptz,
  check((reservation_id is not null) <> (item_id is not null))
);
alter table marketing.work_uploads add column if not exists slot_index integer;
create table if not exists marketing.work_item_files (
  id uuid primary key default gen_random_uuid(), item_id uuid not null references marketing.work_items(id) on delete cascade,
  file_id uuid not null references marketing.files(id), category text not null check(category in ('idea','final')),
  format_id text not null default '', order_index integer not null default 0,
  created_at timestamptz not null default now(), unique(item_id,file_id,format_id)
);
create index if not exists work_item_files_file on marketing.work_item_files(file_id);
create table if not exists marketing.work_history (
  id uuid primary key default gen_random_uuid(), task_id uuid references marketing.work_tasks(id) on delete cascade,
  item_id uuid, action text not null, note text, actor_id uuid references core.users(id), actor_name text,
  data jsonb not null default '{}', created_at timestamptz not null default now()
);
create table if not exists marketing.work_action_progress (
  item_id uuid not null references marketing.work_items(id) on delete cascade,
  action_id uuid not null references marketing.assignment_actions(id), completed boolean not null default false,
  completed_by uuid references core.users(id), updated_at timestamptz not null default now(), primary key(item_id,action_id)
);
create table if not exists marketing.work_item_deadline_exceptions (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references marketing.work_items(id) on delete cascade,
  requested_by uuid not null references core.users(id),
  requested_at timestamptz not null default now(),
  request_note text not null default '',
  status text not null default 'pending' check(status in ('pending','approved','rejected')),
  decided_by uuid references core.users(id),
  decided_at timestamptz,
  decision_note text not null default '',
  unique(item_id)
);
create index if not exists work_item_deadline_exceptions_status on marketing.work_item_deadline_exceptions(status,requested_at desc);
create table if not exists marketing.work_plans (
  id uuid primary key default gen_random_uuid(), request_key uuid not null, plan_number bigint not null default nextval('marketing.work_plan_number_seq'),
  plan_no text not null unique, kind text not null check(kind in ('agenda','campaign')), name text not null,
  created_by uuid not null references core.users(id), created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  is_deleted boolean not null default false, activated_at timestamptz,
  activated_by uuid references core.users(id), deleted_at timestamptz, deleted_by uuid references core.users(id),
  unique(created_by,request_key)
);
create table if not exists marketing.work_plan_items (
  id uuid primary key default gen_random_uuid(), plan_id uuid not null references marketing.work_plans(id) on delete cascade,
  product_id uuid not null references marketing.work_items(id), scheduled_on date not null,
  is_deleted boolean not null default false, post_type_id uuid references marketing.platform_post_types(id),
  budget_amount numeric(15,2) not null default 0,
  caption text not null default '', hashtags text not null default '', version integer not null default 1,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists work_plan_items_date on marketing.work_plan_items(scheduled_on,plan_id);
create table if not exists marketing.work_publish_targets (
  id uuid primary key default gen_random_uuid(), line_id uuid not null references marketing.work_plan_items(id),
  post_type_id uuid not null references marketing.platform_post_types(id), schedule_id uuid not null references marketing.publish_schedule(id),
  unique(line_id,post_type_id), unique(schedule_id)
);
create table if not exists marketing.work_publish_files (
  schedule_id uuid not null references marketing.publish_schedule(id), file_id uuid not null references marketing.files(id),
  sort_order integer not null default 0, primary key(schedule_id,file_id)
);
alter table marketing.tasks add column if not exists workflow_product_id uuid references marketing.work_items(id);
alter table marketing.assignment_actions add column if not exists is_final_approval boolean not null default false;
update marketing.assignment_actions set is_final_approval=true,admin_only=true
 where regexp_replace(name,'[[:space:]_-]+','','g')=regexp_replace('${W.approve}','[[:space:]_-]+','','g');
insert into marketing.workflow_migrations(code) values('schema-1'),('schema-2') on conflict do nothing;
commit;`;

// Small, additive migration for databases created by older Marketing V2 builds.
// Do not re-run the initial full workflow DDL just because a new column/table
// was introduced: ALTER/CREATE within the entire bootstrap may deadlock with
// concurrent reads and leave every serverless request running for 120 seconds.
/** Separate photography-link submissions from publishable creative files. The
 * default is files, preserving every existing item without a data rewrite. */
export const MARKETING_WORKFLOW_CAPTURE_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.work_items add column if not exists delivery_mode text not null default 'files';
alter table marketing.work_items add column if not exists capture_url text;
alter table marketing.work_items add column if not exists capture_submitted_at timestamptz;
alter table marketing.work_items add column if not exists creative_treatment text not null default '';
alter table marketing.work_items drop constraint if exists work_items_delivery_mode_check;
alter table marketing.work_items add constraint work_items_delivery_mode_check
  check(delivery_mode in ('files','drive_link'));
insert into marketing.workflow_migrations(code) values('schema-17') on conflict do nothing;
commit;`;

export const MARKETING_WORKFLOW_REJECTED_RATINGS_SQL = `-- Preserve a rejected executor's rating capability WITHOUT leaving the rejected
-- requirement in the active task, readiness, product or publication pipeline.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
create table if not exists marketing.work_rejected_items (
  item_id uuid primary key,
  task_id uuid not null references marketing.work_tasks(id) on delete cascade,
  assigned_to uuid not null references core.users(id),
  idea_name text not null,
  media_kind text not null check(media_kind in ('image','video')),
  rejected_by uuid references core.users(id),
  rejected_at timestamptz not null default now(),
  rejection_note text not null default '',
  scores jsonb check(scores is null or jsonb_typeof(scores)='array'),
  percentage numeric(5,2) check(percentage is null or percentage between 0 and 100),
  rated_by uuid references core.users(id),
  rated_at timestamptz
);
create index if not exists work_rejected_items_task on marketing.work_rejected_items(task_id,rejected_at desc);
create index if not exists work_rejected_items_ratings on marketing.work_rejected_items(rated_at,assigned_to) where rated_at is not null;
insert into marketing.workflow_migrations(code) values('schema-7') on conflict do nothing;
commit;
`;

// One durable revision sequence per requirement and exactly two configurable raters.
// This is additive, transactional, and never rewrites approved products or prior ratings.
export const MARKETING_WORKFLOW_REVISION_POLICY_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.work_items drop constraint if exists work_items_status_check;
alter table marketing.work_items add constraint work_items_status_check
  check(status in ('in_progress','submitted','revision','editing','approved','rejected'));
alter table marketing.work_item_review_notes add column if not exists revision_number integer;
alter table marketing.work_item_review_notes add column if not exists executor_response text;
alter table marketing.work_item_review_notes drop constraint if exists work_item_review_notes_executor_response_check;
alter table marketing.work_item_review_notes add constraint work_item_review_notes_executor_response_check
  check(executor_response is null or executor_response in ('accepted','declined'));
-- Number every historical note in its original creation order. Past notes remain unchanged.
with numbered as (
  select id,row_number() over(partition by item_id order by created_at,id)::integer as seq
  from marketing.work_item_review_notes
)
update marketing.work_item_review_notes n set revision_number=x.seq
from numbered x where x.id=n.id and n.revision_number is null;
create unique index if not exists work_item_review_notes_sequence_unique
  on marketing.work_item_review_notes(item_id,revision_number) where revision_number is not null;
create table if not exists marketing.work_rating_reviewers (
  slot smallint primary key check(slot in (1,2)),
  user_id uuid not null unique references core.users(id),
  updated_by uuid references core.users(id),
  updated_at timestamptz not null default now()
);
alter table marketing.work_rejected_items add column if not exists revision_notes jsonb not null default '[]'::jsonb;
insert into marketing.workflow_migrations(code) values('schema-8') on conflict do nothing;
commit;`;

// Keep rejected requirements in the same task, independently from approved products.
// This short, additive schema-9 migration is safe after schema-8 and retains all data.
/** One-time read-performance indexes for existing Marketing databases.
 * The normal GET path never creates indexes or performs schema mutations. */
export const MARKETING_WORKFLOW_PERFORMANCE_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '45s';
create index if not exists work_history_task_recent on marketing.work_history(task_id,created_at desc,id desc);
create index if not exists work_history_item_action_recent on marketing.work_history(item_id,action,created_at desc,id desc);
create index if not exists work_item_files_item_format on marketing.work_item_files(item_id,category,format_id);
create index if not exists work_uploads_item_pending on marketing.work_uploads(item_id) where cancelled_at is null and committed_at is null;
create index if not exists work_item_review_notes_item_recent on marketing.work_item_review_notes(item_id,created_at desc,id desc) where deleted_at is null;
insert into marketing.workflow_migrations(code) values('schema-11') on conflict do nothing;
commit;`;

/** Review-first publishing workflow and executor copy. Existing publication adapters remain unchanged. */
export const MARKETING_WORKFLOW_PLAN_REVIEW_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';
alter table marketing.work_plans add column if not exists review_status text not null default 'in_progress';
alter table marketing.work_plans add column if not exists review_note text not null default '';
alter table marketing.work_plans add column if not exists review_note_category_id uuid references marketing.work_review_categories(id);
alter table marketing.work_plans add column if not exists review_revision integer not null default 0;
alter table marketing.work_plans add column if not exists reviewed_at timestamptz;
alter table marketing.work_plans add column if not exists reviewed_by uuid references core.users(id);
alter table marketing.work_plan_items add column if not exists manual_post_url text not null default '';
alter table marketing.work_items add column if not exists caption text not null default '';
alter table marketing.work_items add column if not exists hashtags text not null default '';
create table if not exists marketing.work_plan_reviews (
 id uuid primary key default gen_random_uuid(), plan_id uuid not null references marketing.work_plans(id) on delete cascade,
 action text not null check(action in ('revision','submitted','approved')),
 note text not null default '', category_id uuid references marketing.work_review_categories(id), actor_id uuid not null references core.users(id),
 actor_name text not null default '', created_at timestamptz not null default now()
);
create index if not exists work_plan_reviews_recent on marketing.work_plan_reviews(plan_id,created_at desc);
-- Plans already activated before this upgrade remain eligible for existing publishing jobs.
update marketing.work_plans set review_status='publishing' where activated_at is not null and review_status='in_progress';
insert into marketing.workflow_migrations(code) values('schema-12') on conflict do nothing;
commit;`;

/** Explicit dashboard publication control. Disabled until an administrator opts in. */
export const MARKETING_WORKFLOW_PUBLISH_CONTROL_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
create table if not exists marketing.work_publish_controls (
  singleton boolean primary key default true check(singleton=true),
  dashboard_publish_enabled boolean not null default false,
  updated_by uuid references core.users(id),
  updated_at timestamptz not null default now()
);
insert into marketing.work_publish_controls(singleton,dashboard_publish_enabled)
  values(true,false) on conflict(singleton) do nothing;
insert into marketing.workflow_migrations(code) values('schema-13') on conflict do nothing;
commit;`;

/** A verified publication date is separate from when a URL is saved or a plan is edited.
 * Keep the migration additive and administratively triggered, never from a GET. */
export const MARKETING_WORKFLOW_PUBLICATION_DATES_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.work_plan_items add column if not exists manual_published_on date;
insert into marketing.workflow_migrations(code) values('schema-14') on conflict do nothing;
commit;`;

/** Separate, database-backed approval responsibility for campaigns and agendas.
 * Reviewers are explicit active Marketing accounts, not an admin role shortcut.
 * First install seeds the two nominated accounts if BOTH are registered and active.
 * The settings screen can subsequently replace them; the seed never runs again. */
export const MARKETING_WORKFLOW_PLAN_REVIEWERS_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
create table if not exists marketing.work_plan_reviewers (
 slot smallint primary key check(slot in (1,2)),
 user_id uuid not null unique references core.users(id),
 updated_by uuid references core.users(id),
 updated_at timestamptz not null default now()
);
with candidates as (
 select u.id,case
   when lower(u.email)=concat('mr.ahmed_rashed','@','outlook.sa') then 1
   when lower(u.email)=concat('ceo','@','mzjcars.com') then 2 end as slot
 from core.users u join core.user_systems us on us.user_id=u.id
 where u.is_active=true and coalesce(u.is_archived,false)=false
   and us.system_code='marketing' and us.is_enabled=true
   and lower(u.email) in (concat('mr.ahmed_rashed','@','outlook.sa'),concat('ceo','@','mzjcars.com'))
)
insert into marketing.work_plan_reviewers(slot,user_id)
select slot,id from candidates where (select count(*) from candidates)=2
on conflict do nothing;
insert into marketing.workflow_migrations(code) values('schema-15') on conflict do nothing;
commit;`;

export const MARKETING_WORKFLOW_TERMINAL_REJECTION_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.work_items drop constraint if exists work_items_status_check;
alter table marketing.work_items add constraint work_items_status_check
  check(status in ('in_progress','submitted','revision','editing','approved','rejected'));
insert into marketing.workflow_migrations(code) values('schema-9') on conflict do nothing;
commit;`;

// A late submission exception is a separate approval record. It never changes
// the original due date; it only records the executor request and the decision
// made by one of the two configured Marketing raters.
export const MARKETING_WORKFLOW_DEADLINE_EXCEPTION_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
create table if not exists marketing.work_item_deadline_exceptions (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references marketing.work_items(id) on delete cascade,
  requested_by uuid not null references core.users(id),
  requested_at timestamptz not null default now(),
  request_note text not null default '',
  status text not null default 'pending' check(status in ('pending','approved','rejected')),
  decided_by uuid references core.users(id),
  decided_at timestamptz,
  decision_note text not null default '',
  unique(item_id)
);
create index if not exists work_item_deadline_exceptions_status
  on marketing.work_item_deadline_exceptions(status,requested_at desc);
insert into marketing.workflow_migrations(code) values('schema-10') on conflict do nothing;
commit;`;

export const MARKETING_WORKFLOW_TASK_DELETE_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.work_tasks add column if not exists is_deleted boolean not null default false;
alter table marketing.work_tasks add column if not exists deleted_at timestamptz;
alter table marketing.work_tasks add column if not exists deleted_by uuid references core.users(id);
insert into marketing.workflow_migrations(code) values('schema-2') on conflict do nothing;
commit;`;

export const MARKETING_WORKFLOW_UPGRADE_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
create table if not exists marketing.work_product_drafts (
  product_id uuid primary key references marketing.work_items(id) on delete cascade,
  format_ids jsonb not null default '[]'::jsonb,
  caption text not null default '',
  hashtags text not null default '',
  updated_by uuid references core.users(id),
  updated_at timestamptz not null default now(),
  constraint work_product_drafts_format_array check(jsonb_typeof(format_ids)='array')
);
insert into marketing.workflow_migrations(code) values('schema-3') on conflict do nothing;
commit;`;

export const MARKETING_WORKFLOW_KPI_SQL = `-- Marketing workflow: independent format review and executor quality evaluation.
-- Applied through the platform Marketing workflow schema initializer.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
create table if not exists marketing.work_review_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null, sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists marketing.work_kpi_criteria (
  id uuid primary key default gen_random_uuid(),
  name text not null, sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists marketing.work_format_reviews (
  item_id uuid not null references marketing.work_items(id) on delete cascade,
  format_id text not null,
  status text not null check(status in ('submitted','approved','revision')),
  submitted_at timestamptz,
  approved_at timestamptz,
  approved_by uuid references core.users(id),
  updated_at timestamptz not null default now(),
  primary key(item_id,format_id)
);
create index if not exists work_format_reviews_item_status on marketing.work_format_reviews(item_id,status);
alter table marketing.work_items add column if not exists review_note_type_id uuid references marketing.work_review_categories(id);
alter table marketing.work_items add column if not exists review_note_created_at timestamptz;
create table if not exists marketing.work_item_ratings (
  item_id uuid primary key references marketing.work_items(id) on delete cascade,
  assignee_id uuid not null references core.users(id),
  rated_by uuid not null references core.users(id),
  scores jsonb not null check(jsonb_typeof(scores)='array'),
  percentage numeric(5,2) not null check(percentage between 0 and 100),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists work_item_ratings_monthly on marketing.work_item_ratings(created_at,assignee_id);
-- Preserve previously approved files exactly as approved; previously submitted
-- formats remain awaiting review. A format without a ready file is not marked.
insert into marketing.work_format_reviews(item_id,format_id,status,submitted_at,approved_at,approved_by)
select i.id, f.value->>'id',
  case when i.status='approved' then 'approved' else 'submitted' end,
  i.submitted_at, case when i.status='approved' then i.approved_at else null end,
  case when i.status='approved' then i.approved_by else null end
from marketing.work_items i
cross join lateral jsonb_array_elements(i.formats) f(value)
where i.status in ('approved','submitted')
  and exists(select 1 from marketing.work_item_files w join marketing.files file on file.id=w.file_id
    where w.item_id=i.id and w.format_id=f.value->>'id' and w.category='final' and file.status='ready')
on conflict(item_id,format_id) do nothing;
insert into marketing.workflow_migrations(code) values ('schema-5') on conflict do nothing;
commit;
`;

export const MARKETING_WORKFLOW_NOTES_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
create table if not exists marketing.work_item_review_notes (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references marketing.work_items(id) on delete cascade,
  category_id uuid references marketing.work_review_categories(id) on delete set null,
  note text not null check(length(trim(note))>0),
  created_by uuid references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  responded_at timestamptz,
  deleted_at timestamptz,
  legacy_import boolean not null default false
);
create unique index if not exists work_item_review_notes_legacy_unique
  on marketing.work_item_review_notes(item_id) where legacy_import;
create index if not exists work_item_review_notes_active
  on marketing.work_item_review_notes(item_id, created_at desc) where responded_at is null and deleted_at is null;
-- Import the original single review note exactly once without discarding it.
insert into marketing.work_item_review_notes(item_id,category_id,note,created_at,legacy_import)
select i.id,i.review_note_type_id,i.review_note,coalesce(i.review_note_created_at,i.updated_at),true
from marketing.work_items i where length(trim(i.review_note))>0
on conflict do nothing;
create table if not exists marketing.social_follower_snapshots (
  platform text not null check(platform in ('tiktok','snapchat')),
  channel_id bigint not null,
  account_name text not null default '',
  snapshot_date date not null,
  followers bigint not null check(followers >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key(platform,channel_id,snapshot_date)
);
create index if not exists social_follower_snapshots_date
  on marketing.social_follower_snapshots(snapshot_date desc,channel_id);
insert into marketing.workflow_migrations(code) values ('schema-6') on conflict do nothing;
commit;`;

export const MARKETING_WORKFLOW_PLAN_SCHEDULE_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.work_plans add column if not exists is_deleted boolean not null default false;
alter table marketing.work_plans add column if not exists activated_at timestamptz;
alter table marketing.work_plans add column if not exists activated_by uuid references core.users(id);
alter table marketing.work_plans add column if not exists deleted_at timestamptz;
alter table marketing.work_plans add column if not exists deleted_by uuid references core.users(id);
alter table marketing.work_plan_items add column if not exists is_deleted boolean not null default false;
alter table marketing.work_plan_items add column if not exists post_type_id uuid references marketing.platform_post_types(id);
alter table marketing.work_plan_items add column if not exists budget_amount numeric(15,2) not null default 0;
alter table marketing.work_plan_items drop constraint if exists work_plan_items_plan_id_product_id_scheduled_on_key;
create unique index if not exists work_plan_unique_entry
  on marketing.work_plan_items(plan_id,product_id,scheduled_on,(coalesce(post_type_id,'00000000-0000-0000-0000-000000000000'::uuid)));
insert into marketing.workflow_migrations(code) values('schema-4') on conflict do nothing;
commit;`;

/**
 * Marketing V2 plan columns were introduced after many installations already
 * had work_plans and work_plan_items. Read the actual catalog, not only the
 * schema-4 marker, so an older database can never be reported as ready.
 * This inspection is strictly read-only and safe on dashboard requests.
 */
/** Isolated, idempotent schema for configurable campaign objectives.
 * Stored plan selections live in campaigns.payload and need no legacy row rewrite. */
export const MARKETING_WORKFLOW_CAMPAIGN_GOALS_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
create table if not exists marketing.work_campaign_goals (
 id uuid primary key default gen_random_uuid(), name text not null,
 sort_order integer not null default 0, is_active boolean not null default true,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 created_by uuid references core.users(id), updated_by uuid references core.users(id),
 check(char_length(btrim(name)) between 1 and 120)
);
create unique index if not exists work_campaign_goals_active_name_uq
 on marketing.work_campaign_goals(lower(btrim(name))) where is_active=true;
insert into marketing.workflow_migrations(code) values('schema-16') on conflict do nothing;
commit;`;

/** Strategy-origin publishing drafts (schema-18). Purely additive: the native
 * agenda/campaign tables, statuses and review flow are NOT changed. A draft
 * collects strategy ideas (work items) by name before they are executed; on
 * «إرسال للمراجعة» it is converted to a normal work_plan through createPlan(). */
export const MARKETING_WORKFLOW_STRATEGY_DRAFTS_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
create table if not exists marketing.strategy_plan_drafts (
 id uuid primary key default gen_random_uuid(),
 kind text not null check(kind in ('agenda','campaign')),
 name text not null check(char_length(btrim(name)) between 1 and 250),
 name_key text not null,
 status text not null default 'draft' check(status in ('draft','submitted','archived')),
 plan_number bigint not null,
 plan_no text not null unique,
 work_plan_id uuid references marketing.work_plans(id),
 platform_goals jsonb not null default '[]'::jsonb,
 version integer not null default 1,
 created_by uuid references core.users(id),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 submitted_by uuid references core.users(id),
 submitted_at timestamptz
);
create unique index if not exists strategy_plan_drafts_open_name_uq
 on marketing.strategy_plan_drafts(kind,name_key) where status='draft';
create index if not exists strategy_plan_drafts_plan_idx on marketing.strategy_plan_drafts(work_plan_id);
create table if not exists marketing.strategy_plan_draft_entries (
 id uuid primary key default gen_random_uuid(),
 draft_id uuid not null references marketing.strategy_plan_drafts(id) on delete cascade,
 item_id uuid not null references marketing.work_items(id) on delete cascade,
 task_id uuid not null references marketing.work_tasks(id) on delete cascade,
 idea_code text not null default '',
 marketing_category text not null default '',
 target_on date not null,
 scheduled_on date,
 platforms jsonb not null default '[]'::jsonb,
 request_key uuid,
 version integer not null default 1,
 added_by uuid references core.users(id),
 added_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(draft_id,item_id)
);
create index if not exists strategy_plan_draft_entries_item_idx on marketing.strategy_plan_draft_entries(item_id);
create table if not exists marketing.strategy_plan_line_meta (
 line_id uuid primary key references marketing.work_plan_items(id) on delete cascade,
 draft_id uuid not null references marketing.strategy_plan_drafts(id) on delete cascade,
 entry_id uuid references marketing.strategy_plan_draft_entries(id) on delete set null,
 funding_on date,
 created_at timestamptz not null default now()
);
create table if not exists marketing.strategy_campaign_links (
 line_id uuid primary key references marketing.work_plan_items(id) on delete cascade,
 platform text not null, account_id text not null, campaign_id text not null,
 campaign_name text not null default '',
 linked_on date not null,
 linked_by uuid references core.users(id),
 linked_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
insert into marketing.workflow_migrations(code) values('schema-18') on conflict do nothing;
commit;`;

/** schema-19: a strategy draft has no AGD/CMP code until «إرسال للمراجعة»,
 * so deleted trial drafts never consume plan numbers. Additive (drop not null). */
export const MARKETING_WORKFLOW_STRATEGY_DRAFTS_V2_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.strategy_plan_drafts alter column plan_number drop not null;
alter table marketing.strategy_plan_drafts alter column plan_no drop not null;
insert into marketing.workflow_migrations(code) values('schema-19') on conflict do nothing;
commit;`;

/** schema-20: soft-archive a deleted strategy campaign/agenda draft. Keep
 * task/item relationships intact instead of cascading a hard deletion. */
export const MARKETING_WORKFLOW_STRATEGY_DRAFTS_V3_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.strategy_plan_drafts drop constraint if exists strategy_plan_drafts_status_check;
alter table marketing.strategy_plan_drafts add constraint strategy_plan_drafts_status_check
  check (status in ('draft','submitted','archived'));
insert into marketing.workflow_migrations(code) values('schema-20') on conflict do nothing;
commit;`;

/** schema-21: plan-scoped executor delivery date edits and a campaign end date
 * for strategy campaign drafts. Clearing a date does NOT modify the original
 * work_items.due_on, which remains required by the execution workflow. */
export const MARKETING_WORKFLOW_PLAN_EXECUTOR_DATES_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.strategy_plan_drafts add column if not exists campaign_end_on date;
create table if not exists marketing.work_plan_executor_dates (
 id uuid primary key default gen_random_uuid(),
 plan_id uuid references marketing.work_plans(id) on delete cascade,
 draft_id uuid references marketing.strategy_plan_drafts(id) on delete cascade,
 item_id uuid not null references marketing.work_items(id) on delete cascade,
 due_on date,
 updated_by uuid references core.users(id),
 updated_at timestamptz not null default now(),
 check ((plan_id is null) <> (draft_id is null))
);
create unique index if not exists work_plan_executor_dates_plan_uq
 on marketing.work_plan_executor_dates(plan_id,item_id) where plan_id is not null;
create unique index if not exists work_plan_executor_dates_draft_uq
 on marketing.work_plan_executor_dates(draft_id,item_id) where draft_id is not null;
insert into marketing.workflow_migrations(code) values('schema-21') on conflict do nothing;
commit;`;

/** schema-22: an approved date change becomes the canonical executor deadline.
 * Existing work_items.due_on was NOT NULL, so an approved removal needs this
 * nullable column. New task creation still validates a real date. The plan
 * override keeps a pending/applied marker, preventing re-application on later
 * unrelated approvals and preserving review as the only commit boundary. */
export const MARKETING_WORKFLOW_APPROVED_EXECUTOR_DATES_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.work_items alter column due_on drop not null;
alter table marketing.work_plan_executor_dates add column if not exists applied_at timestamptz;
insert into marketing.workflow_migrations(code) values('schema-22') on conflict do nothing;
commit;`;

/** schema-23: the creator's optional note is stored with an agenda/campaign
 * strategy draft and shown to the reviewer through native review history. */
export const MARKETING_WORKFLOW_DRAFT_REVIEW_NOTE_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.strategy_plan_drafts add column if not exists submission_note text not null default '';
insert into marketing.workflow_migrations(code) values('schema-23') on conflict do nothing;
commit;`;

/** schema-24: executor inquiries («استفسار»). The item gets the extra state
 * 'inquiry' while a question is open; the state it came from is kept on the
 * inquiry row so the answer restores EXACTLY that state. At most one open
 * inquiry per item. Purely additive; existing rows are untouched. */
export const MARKETING_WORKFLOW_ITEM_INQUIRIES_SQL = `begin;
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
commit;`;

/** schema-25: persist the ad group selected for each campaign-linked post.
 * Additive only; existing campaign links remain valid with a NULL group until
 * the user explicitly selects and saves a verified ad group. */
export const MARKETING_WORKFLOW_CAMPAIGN_AD_GROUP_LINKS_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.strategy_campaign_links add column if not exists ad_group_id text;
alter table marketing.strategy_campaign_links add column if not exists ad_group_name text;
create index if not exists strategy_campaign_links_campaign_group_idx
  on marketing.strategy_campaign_links(platform,account_id,campaign_id,ad_group_id);
insert into marketing.workflow_migrations(code) values('schema-25') on conflict do nothing;
commit;`;

/** schema-26: preserve the verified ad/creative assigned to each published post.
 * The provider ad ID is unique per campaign; legacy group-only links stay valid. */
export const MARKETING_WORKFLOW_CAMPAIGN_CREATIVE_LINKS_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.strategy_campaign_links add column if not exists ad_id text;
alter table marketing.strategy_campaign_links add column if not exists ad_name text;
alter table marketing.strategy_campaign_links add column if not exists creative_id text;
create unique index if not exists strategy_campaign_links_one_post_per_ad_idx
  on marketing.strategy_campaign_links(platform,account_id,campaign_id,ad_id)
  where ad_id is not null;
insert into marketing.workflow_migrations(code) values('schema-26') on conflict do nothing;
commit;`;


/** schema-27: the position an executor chose for a carousel image, so its order never depends on which upload finishes first. */
export const MARKETING_WORKFLOW_UPLOAD_SLOTS_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.work_uploads add column if not exists slot_index integer;
insert into marketing.workflow_migrations(code) values('schema-27') on conflict do nothing;
commit;`;

/** schema-28: multiple posts may reference the same actual provider ad.
 * Keep the line_id primary key and all existing links. Replace only the
 * provider-ad uniqueness index with a non-unique lookup index. */
export const MARKETING_WORKFLOW_SHARED_CAMPAIGN_ADS_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
create index if not exists strategy_campaign_links_ad_lookup_idx
  on marketing.strategy_campaign_links(platform,account_id,campaign_id,ad_id)
  where ad_id is not null;
drop index if exists marketing.strategy_campaign_links_one_post_per_ad_idx;
insert into marketing.workflow_migrations(code) values('schema-28') on conflict do nothing;
commit;`;

const PLAN_SCHEDULE_COLUMNS = [
  ['work_plans', 'is_deleted'], ['work_plans', 'activated_at'],
  ['work_plans', 'activated_by'], ['work_plans', 'deleted_at'],
  ['work_plans', 'deleted_by'], ['work_plan_items', 'is_deleted'],
  ['work_plan_items', 'post_type_id'], ['work_plan_items', 'budget_amount'],
] as const;

export async function marketingPlanScheduleSchemaStatus(sql = getSql()) {
  const [relations] = await sql<{ plans: boolean; lines: boolean; migrations: boolean; unique_index: boolean }[]>`
    select to_regclass('marketing.work_plans') is not null as plans,
      to_regclass('marketing.work_plan_items') is not null as lines,
      to_regclass('marketing.workflow_migrations') is not null as migrations,
      to_regclass('marketing.work_plan_unique_entry') is not null as unique_index
  `;
  const baseReady = Boolean(relations?.plans && relations?.lines && relations?.migrations);
  if (!baseReady) return { ready: false, baseReady: false, missing: ['marketing.work_plans / marketing.work_plan_items'] };
  const [columns, migrations] = await Promise.all([
    sql<{ table_name: string; column_name: string }[]>`
      select table_name,column_name from information_schema.columns
      where table_schema='marketing'
        and table_name in ('work_plans','work_plan_items')
    `,
    sql<{ code: string }[]>`select code from marketing.workflow_migrations where code='schema-4'`,
  ]);
  const present = new Set(columns.map(column => `${column.table_name}.${column.column_name}`));
  const missing = PLAN_SCHEDULE_COLUMNS
    .map(([table, column]) => `${table}.${column}`)
    .filter(column => !present.has(column));
  if (!relations.unique_index) missing.push('work_plan_unique_entry');
  if (!migrations.length) missing.push('schema-4');
  return { ready: !missing.length, baseReady: true, missing };
}

/**
 * Only a platform superadmin may invoke this explicit additive upgrade.
 * Ordinary GET requests NEVER acquire DDL locks or change the database.
 * A shared advisory lock + short lock/statement timeouts make concurrent
 * Vercel invocations safe. The SQL migration is atomic and idempotent.
 */
export async function upgradeMarketingPlanScheduleSchema() {
  const sql = getSql();
  const current = await marketingPlanScheduleSchemaStatus(sql);
  if (!current.baseReady) {
    const error = new Error('يجب تهيئة قاعدة بيانات التسويق الأساسية أولًا قبل تحديث جداول النشر');
    (error as Error & { code?: string }).code = 'MARKETING_SCHEMA_NOT_READY';
    throw error;
  }
  if (current.ready) return { ready: true, alreadyApplied: true };
  const { acquired } = await tryWithDatabaseAdvisoryLock('mzj:marketing:schema-setup', async () => {
    if (!(await marketingPlanScheduleSchemaStatus(sql)).ready) {
      await runSqlScript(MARKETING_WORKFLOW_PLAN_SCHEDULE_SQL);
    }
  });
  if (!acquired) {
    const error = new Error('تهيئة قاعدة بيانات التسويق قيد التنفيذ، يرجى إعادة المحاولة بعد قليل');
    (error as Error & { code?: string }).code = 'MARKETING_MIGRATION_BUSY';
    throw error;
  }
  const upgraded = await marketingPlanScheduleSchemaStatus(sql);
  if (!upgraded.ready) throw new Error('لم يكتمل تحديث قاعدة بيانات التسويق؛ يرجى مراجعة صلاحيات قاعدة البيانات');
  return { ready: true, alreadyApplied: false };
}

/** Read-only health check for the Marketing workflow, including the newest
 * revision/rating columns. Do not run DDL in dashboard loads or API GETs. */
export async function marketingWorkflowStructureStatus(sql = getSql()) {
  const [state] = await sql<{
    tasks: boolean; items: boolean; plans: boolean; drafts: boolean;
    files: boolean; ratings: boolean; formats: boolean; categories: boolean;
    notes: boolean; rejected: boolean; reviewers: boolean; deadlineExceptions: boolean;
    revisionNumbers: boolean; executorResponse: boolean; rejectedRevisionNotes: boolean;
    editingState: boolean; rejectedState: boolean; captureMode: boolean; inquiryState: boolean;
  }[]>`
    select
      to_regclass('marketing.work_tasks') is not null as tasks,
      to_regclass('marketing.work_items') is not null as items,
      to_regclass('marketing.work_plans') is not null as plans,
      to_regclass('marketing.work_product_drafts') is not null as drafts,
      to_regclass('marketing.work_item_files') is not null as files,
      to_regclass('marketing.work_item_ratings') is not null as ratings,
      to_regclass('marketing.work_format_reviews') is not null as formats,
      to_regclass('marketing.work_review_categories') is not null as categories,
      to_regclass('marketing.work_item_review_notes') is not null as notes,
      to_regclass('marketing.work_rejected_items') is not null as rejected,
      to_regclass('marketing.work_rating_reviewers') is not null as reviewers,
      to_regclass('marketing.work_item_deadline_exceptions') is not null as "deadlineExceptions",
      exists (select 1 from information_schema.columns where table_schema='marketing'
        and table_name='work_item_review_notes' and column_name='revision_number') as "revisionNumbers",
      exists (select 1 from information_schema.columns where table_schema='marketing'
        and table_name='work_item_review_notes' and column_name='executor_response') as "executorResponse",
      exists (select 1 from information_schema.columns where table_schema='marketing'
        and table_name='work_rejected_items' and column_name='revision_notes') as "rejectedRevisionNotes",
      exists (select 1 from pg_constraint where conrelid=to_regclass('marketing.work_items')
        and conname='work_items_status_check' and pg_get_constraintdef(oid) like '%editing%') as "editingState",
      exists (select 1 from pg_constraint where conrelid=to_regclass('marketing.work_items')
        and conname='work_items_status_check' and pg_get_constraintdef(oid) like '%rejected%') as "rejectedState",
      (to_regclass('marketing.work_item_inquiries') is not null and exists (select 1 from pg_constraint where conrelid=to_regclass('marketing.work_items')
        and conname='work_items_status_check' and pg_get_constraintdef(oid) like '%inquiry%')) as "inquiryState",
      exists (select 1 from information_schema.columns where table_schema='marketing' and table_name='work_items' and column_name='delivery_mode')
        and exists (select 1 from information_schema.columns where table_schema='marketing' and table_name='work_items' and column_name='capture_url')
        and exists (select 1 from information_schema.columns where table_schema='marketing' and table_name='work_items' and column_name='capture_submitted_at')
        and exists (select 1 from information_schema.columns where table_schema='marketing' and table_name='work_items' and column_name='creative_treatment') as "captureMode",
      exists (select 1 from information_schema.columns where table_schema='marketing' and table_name='work_uploads' and column_name='slot_index') as "uploadSlots"
  `;
  const missing = Object.entries(state || {}).filter(([,present]) => !present).map(([name]) => name);
  return {
    ready: missing.length === 0,
    missing,
    kpiReady: Boolean(state?.ratings && state?.formats && state?.categories),
    notesReady: Boolean(state?.notes),
    rejectedReady: Boolean(state?.rejected),
    revisionReady: Boolean(state?.reviewers && state?.revisionNumbers && state?.executorResponse && state?.rejectedRevisionNotes && state?.editingState),
    terminalReady: Boolean(state?.rejectedState),
    deadlineExceptionsReady: Boolean(state?.deadlineExceptions),
    captureReady: Boolean(state?.captureMode),
    inquiryReady: Boolean(state?.inquiryState),
  };
}

let ready: Promise<void> | null = null;
export function ensureMarketingWorkflowSchema() {
  if (!ready) ready = (async () => {
    const sql = getSql();
    const flags = async () => {
      const [present] = await sql<{ relation: string | null }[]>`select to_regclass('marketing.workflow_migrations')::text as relation`;
      if (!present?.relation) return { base: false, hasTaskDeletion: false, hasDrafts: false, current: false, hasKpi: false, hasNotes: false, hasRejected: false, hasRevisionPolicy: false, hasTerminalRejection: false, hasDeadlineExceptions: false, hasPerformanceIndexes: false, hasPlanReview: false, hasPublishControl: false, hasPublicationDates: false, hasPlanReviewers: false, hasCampaignGoals: false, hasCapture: false, hasStrategyDrafts: false, hasStrategyDraftsV2: false, hasStrategyDraftsV3: false, hasPlanExecutorDates: false, hasApprovedExecutorDates: false, hasDraftReviewNote: false, hasItemInquiries: false, hasCampaignAdGroupLinks: false, hasCampaignCreativeLinks: false, hasUploadSlots: false, hasSharedCampaignAds: false };
      const rows = await sql<{ code: string }[]>`select code from marketing.workflow_migrations where code in ('schema-1','schema-2','schema-3','schema-4','schema-5','schema-6','schema-7','schema-8','schema-9','schema-10','schema-11','schema-12','schema-13','schema-14','schema-15','schema-16','schema-17','schema-18','schema-19','schema-20','schema-21','schema-22','schema-23','schema-24','schema-25','schema-26','schema-27','schema-28')`;
      return { base: rows.some(x => x.code === 'schema-1'), hasTaskDeletion: rows.some(x => x.code === 'schema-2'), hasDrafts: rows.some(x => x.code === 'schema-3'), current: rows.some(x => x.code === 'schema-4'), hasKpi: rows.some(x => x.code === 'schema-5'), hasNotes: rows.some(x => x.code === 'schema-6'), hasRejected: rows.some(x => x.code === 'schema-7'), hasRevisionPolicy: rows.some(x => x.code === 'schema-8'), hasTerminalRejection: rows.some(x => x.code === 'schema-9'), hasDeadlineExceptions: rows.some(x => x.code === 'schema-10'), hasPerformanceIndexes: rows.some(x => x.code === 'schema-11'), hasPlanReview: rows.some(x => x.code === 'schema-12'), hasPublishControl: rows.some(x => x.code === 'schema-13'), hasPublicationDates: rows.some(x => x.code === 'schema-14'), hasPlanReviewers: rows.some(x => x.code === 'schema-15'), hasCampaignGoals: rows.some(x => x.code === 'schema-16'), hasCapture: rows.some(x => x.code === 'schema-17'), hasStrategyDrafts: rows.some(x => x.code === 'schema-18'), hasStrategyDraftsV2: rows.some(x => x.code === 'schema-19'), hasStrategyDraftsV3: rows.some(x => x.code === 'schema-20'), hasPlanExecutorDates: rows.some(x => x.code === 'schema-21'), hasApprovedExecutorDates: rows.some(x => x.code === 'schema-22'), hasDraftReviewNote: rows.some(x => x.code === 'schema-23'), hasItemInquiries: rows.some(x => x.code === 'schema-24'), hasCampaignAdGroupLinks: rows.some(x => x.code === 'schema-25'), hasCampaignCreativeLinks: rows.some(x => x.code === 'schema-26'), hasUploadSlots: rows.some(x => x.code === 'schema-27'), hasSharedCampaignAds: rows.some(x => x.code === 'schema-28') };
    };
    const existing = await flags();
    if (existing.current && existing.hasKpi && existing.hasNotes && existing.hasRejected && existing.hasRevisionPolicy && existing.hasTerminalRejection && existing.hasDeadlineExceptions && existing.hasPerformanceIndexes && existing.hasPlanReview && existing.hasPublishControl && existing.hasPublicationDates && existing.hasPlanReviewers && existing.hasCampaignGoals && existing.hasCapture && existing.hasStrategyDrafts && existing.hasStrategyDraftsV2 && existing.hasStrategyDraftsV3 && existing.hasPlanExecutorDates && existing.hasApprovedExecutorDates && existing.hasDraftReviewNote && existing.hasItemInquiries && existing.hasCampaignAdGroupLinks && existing.hasCampaignCreativeLinks && existing.hasUploadSlots && existing.hasSharedCampaignAds
      && (await marketingStrategyCampaignSharedAdsReady(sql))
      && (await marketingPlanScheduleSchemaStatus(sql)).ready && (await marketingWorkflowStructureStatus(sql)).ready) return;
    // Avoid waiting behind a second cold-start migration. The first request
    // performs the migration; other requests receive a quick retriable error.
    const { acquired } = await tryWithDatabaseAdvisoryLock('mzj:marketing:schema-setup', async () => {
      const state = await flags();
      if (!state.base) await runSqlScript(MARKETING_WORKFLOW_SQL);
      if (!(await flags()).hasTaskDeletion) await runSqlScript(MARKETING_WORKFLOW_TASK_DELETE_SQL);
      if (!(await flags()).hasDrafts) await runSqlScript(MARKETING_WORKFLOW_UPGRADE_SQL);
      if (!(await marketingPlanScheduleSchemaStatus(sql)).ready) await runSqlScript(MARKETING_WORKFLOW_PLAN_SCHEDULE_SQL);
      if (!(await flags()).hasKpi || !(await marketingWorkflowStructureStatus(sql)).kpiReady) await runSqlScript(MARKETING_WORKFLOW_KPI_SQL);
      if (!(await flags()).hasNotes || !(await marketingWorkflowStructureStatus(sql)).notesReady) await runSqlScript(MARKETING_WORKFLOW_NOTES_SQL);
      if (!(await flags()).hasRejected || !(await marketingWorkflowStructureStatus(sql)).rejectedReady) await runSqlScript(MARKETING_WORKFLOW_REJECTED_RATINGS_SQL);
      if (!(await flags()).hasRevisionPolicy || !(await marketingWorkflowStructureStatus(sql)).revisionReady) await runSqlScript(MARKETING_WORKFLOW_REVISION_POLICY_SQL);
      if (!(await flags()).hasTerminalRejection || !(await marketingWorkflowStructureStatus(sql)).terminalReady) await runSqlScript(MARKETING_WORKFLOW_TERMINAL_REJECTION_SQL);
      if (!(await flags()).hasDeadlineExceptions || !(await marketingWorkflowStructureStatus(sql)).deadlineExceptionsReady) await runSqlScript(MARKETING_WORKFLOW_DEADLINE_EXCEPTION_SQL);
      if (!(await flags()).hasPerformanceIndexes) await runSqlScript(MARKETING_WORKFLOW_PERFORMANCE_SQL);
      if (!(await flags()).hasPlanReview) await runSqlScript(MARKETING_WORKFLOW_PLAN_REVIEW_SQL);
      if (!(await flags()).hasPublishControl) await runSqlScript(MARKETING_WORKFLOW_PUBLISH_CONTROL_SQL);
      if (!(await flags()).hasPublicationDates) await runSqlScript(MARKETING_WORKFLOW_PUBLICATION_DATES_SQL);
      if (!(await flags()).hasPlanReviewers) await runSqlScript(MARKETING_WORKFLOW_PLAN_REVIEWERS_SQL);
      if (!(await flags()).hasCampaignGoals) await runSqlScript(MARKETING_WORKFLOW_CAMPAIGN_GOALS_SQL);
      if (!(await flags()).hasCapture || !(await marketingWorkflowStructureStatus(sql)).captureReady) await runSqlScript(MARKETING_WORKFLOW_CAPTURE_SQL);
      if (!(await flags()).hasStrategyDrafts) await runSqlScript(MARKETING_WORKFLOW_STRATEGY_DRAFTS_SQL);
      if (!(await flags()).hasStrategyDraftsV2) await runSqlScript(MARKETING_WORKFLOW_STRATEGY_DRAFTS_V2_SQL);
      if (!(await flags()).hasStrategyDraftsV3) await runSqlScript(MARKETING_WORKFLOW_STRATEGY_DRAFTS_V3_SQL);
      if (!(await flags()).hasPlanExecutorDates) await runSqlScript(MARKETING_WORKFLOW_PLAN_EXECUTOR_DATES_SQL);
      if (!(await flags()).hasApprovedExecutorDates) await runSqlScript(MARKETING_WORKFLOW_APPROVED_EXECUTOR_DATES_SQL);
      if (!(await flags()).hasDraftReviewNote) await runSqlScript(MARKETING_WORKFLOW_DRAFT_REVIEW_NOTE_SQL);
      if (!(await flags()).hasItemInquiries || !(await marketingWorkflowStructureStatus(sql)).inquiryReady) await runSqlScript(MARKETING_WORKFLOW_ITEM_INQUIRIES_SQL);
      if (!(await flags()).hasCampaignAdGroupLinks) await runSqlScript(MARKETING_WORKFLOW_CAMPAIGN_AD_GROUP_LINKS_SQL);
      if (!(await flags()).hasCampaignCreativeLinks) await runSqlScript(MARKETING_WORKFLOW_CAMPAIGN_CREATIVE_LINKS_SQL);
      if (!(await flags()).hasUploadSlots) await runSqlScript(MARKETING_WORKFLOW_UPLOAD_SLOTS_SQL);
      if (!(await flags()).hasSharedCampaignAds || !(await marketingStrategyCampaignSharedAdsReady(sql))) await runSqlScript(MARKETING_WORKFLOW_SHARED_CAMPAIGN_ADS_SQL);
    });
    if (!acquired) {
      const error = new Error('تهيئة قاعدة بيانات التسويق قيد التنفيذ، يرجى إعادة المحاولة بعد قليل');
      (error as Error & { code?: string }).code = 'MARKETING_MIGRATION_BUSY';
      throw error;
    }
    const structure = await marketingWorkflowStructureStatus(sql);
    const plan = await marketingPlanScheduleSchemaStatus(sql);
    if (!structure.ready || !plan.ready) {
      const error = new Error('لم يكتمل تحديث جداول التسويق، راجع صلاحيات قاعدة البيانات وسجل التهيئة');
      (error as Error & { code?: string }).code = 'MARKETING_SCHEMA_NOT_READY';
      throw error;
    }
  })().catch(error => { ready = null; throw error; });
  return ready;
}

/**
 * Normal Marketing requests must NEVER execute DDL, lock table schemas or
 * race with a cold-start migration. Database setup is a separate, controlled
 * operation (platform bootstrap). Inspect only catalog metadata at startup.
 * Catalog checks are intentionally read-only and shared per server instance.
 */
let workflowStructureReady: Promise<void> | null = null;
export function assertMarketingWorkflowReady(sql = getSql()) {
  if (!workflowStructureReady) {
    workflowStructureReady = (async () => {
      const structure = await marketingWorkflowStructureStatus(sql);
      if (!structure.ready) {
        const error = new Error('قاعدة بيانات التسويق تحتاج إلى تهيئة أولية منفصلة قبل تشغيل الفلو الجديد');
        (error as Error & { code?: string }).code = 'MARKETING_SCHEMA_NOT_READY';
        throw error;
      }
      const planSchema = await marketingPlanScheduleSchemaStatus(sql);
      if (!planSchema.ready) {
        const error = new Error('قاعدة بيانات التسويق تحتاج تحديث جداول النشر. اطلب من مدير النظام تنفيذ تحديث قاعدة البيانات من الداش بورد.');
        (error as Error & { code?: string }).code = 'MARKETING_SCHEMA_UPGRADE_REQUIRED';
        throw error;
      }
    })().catch(error => { workflowStructureReady = null; throw error; });
  }
  return workflowStructureReady;
}

/** Read-only readiness probe for per-post ad-group links. Never runs DDL. */
let strategyCampaignAdGroupLinksReady = false;
export async function marketingStrategyCampaignAdGroupLinksReady(sql = getSql()) {
  if (strategyCampaignAdGroupLinksReady) return true;
  if (!(await marketingStrategyDraftsReady(sql))) return false;
  const [row] = await sql<{ ready: boolean }[]>`select
    to_regclass('marketing.strategy_campaign_links') is not null
    and exists(select 1 from information_schema.columns where table_schema='marketing' and table_name='strategy_campaign_links' and column_name='ad_group_id')
    and exists(select 1 from information_schema.columns where table_schema='marketing' and table_name='strategy_campaign_links' and column_name='ad_group_name')
    and exists(select 1 from marketing.workflow_migrations where code='schema-25') as ready`;
  strategyCampaignAdGroupLinksReady = Boolean(row?.ready);
  return strategyCampaignAdGroupLinksReady;
}

/** Read-only readiness probe for per-post creative links. */
let strategyCampaignCreativeLinksReady = false;
export async function marketingStrategyCampaignCreativeLinksReady(sql = getSql()) {
  if (strategyCampaignCreativeLinksReady) return true;
  if (!(await marketingStrategyCampaignAdGroupLinksReady(sql))) return false;
  const [row] = await sql<{ready:boolean}[]>`select
    exists(select 1 from information_schema.columns where table_schema='marketing' and table_name='strategy_campaign_links' and column_name='ad_id')
    and exists(select 1 from information_schema.columns where table_schema='marketing' and table_name='strategy_campaign_links' and column_name='ad_name')
    and exists(select 1 from information_schema.columns where table_schema='marketing' and table_name='strategy_campaign_links' and column_name='creative_id')
    and exists(select 1 from marketing.workflow_migrations where code='schema-26') as ready`;
  strategyCampaignCreativeLinksReady = Boolean(row?.ready);
  return strategyCampaignCreativeLinksReady;
}

/** schema-29: campaign-level («ربط مبدئي») links that still need their ad/creative. */
export const MARKETING_WORKFLOW_CAMPAIGN_PENDING_CREATIVE_SQL = `begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.strategy_campaign_links add column if not exists creative_pending boolean not null default false;
create index if not exists strategy_campaign_links_pending_idx
  on marketing.strategy_campaign_links(platform,account_id,campaign_id) where creative_pending;
insert into marketing.workflow_migrations(code) values('schema-29') on conflict do nothing;
commit;`;

let strategyCampaignPendingCreativeReady = false;
export async function marketingStrategyCampaignPendingCreativeReady(sql = getSql()) {
  if (strategyCampaignPendingCreativeReady) return true;
  const [row] = await sql<{ ready: boolean }[]>`select
    exists(select 1 from information_schema.columns where table_schema='marketing' and table_name='strategy_campaign_links' and column_name='creative_pending')
    and exists(select 1 from marketing.workflow_migrations where code='schema-29') as ready`;
  strategyCampaignPendingCreativeReady = Boolean(row?.ready);
  return strategyCampaignPendingCreativeReady;
}

/** Check the actual index and migration marker, not just the old columns.
 * No DDL in a normal publishing request. */
export async function marketingStrategyCampaignSharedAdsReady(sql = getSql()) {
  const [row] = await sql<{ ready: boolean }[]>`select
    exists(select 1 from marketing.workflow_migrations where code='schema-28')
    and to_regclass('marketing.strategy_campaign_links_one_post_per_ad_idx') is null
    and exists(select 1 from pg_index where indexrelid=to_regclass('marketing.strategy_campaign_links_ad_lookup_idx')
      and indisvalid and not indisunique) as ready`;
  return Boolean(row?.ready);
}

/** Read-only probe for the strategy-draft tables; never runs DDL. Cached once
 * true so ordinary dashboard loads do not repeat catalog checks. */
let strategyDraftTablesReady = false;
export async function marketingStrategyDraftsReady(sql = getSql()) {
  if (strategyDraftTablesReady) return true;
  const [row] = await sql<{ ready: boolean }[]>`select
    to_regclass('marketing.strategy_plan_drafts') is not null
    and to_regclass('marketing.strategy_plan_draft_entries') is not null
    and to_regclass('marketing.strategy_plan_line_meta') is not null
    and to_regclass('marketing.strategy_campaign_links') is not null
    and exists(select 1 from information_schema.columns where table_schema='marketing'
      and table_name='strategy_plan_drafts' and column_name='plan_no' and is_nullable='YES')
    and exists (select 1 from pg_constraint where conrelid=to_regclass('marketing.strategy_plan_drafts')
      and conname='strategy_plan_drafts_status_check' and pg_get_constraintdef(oid) like '%archived%') as ready`;
  strategyDraftTablesReady = Boolean(row?.ready);
  return strategyDraftTablesReady;
}
