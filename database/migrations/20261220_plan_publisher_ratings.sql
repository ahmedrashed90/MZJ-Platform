begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
-- تقييم منفذ النشر للحملة أو الأجندة المعتمدة: درجات من 0 إلى 3 لكل بند (البند الفارغ = لم يُقيَّم بعد).
create table if not exists marketing.plan_publisher_ratings (
  plan_id uuid primary key references marketing.work_plans(id) on delete cascade,
  scores jsonb not null default '{}'::jsonb,
  percentage numeric(5,2),
  rated_by uuid references core.users(id),
  rated_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
commit;
