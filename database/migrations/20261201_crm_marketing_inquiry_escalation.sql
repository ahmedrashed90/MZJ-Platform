begin;

alter table crm.inbox_agent_settings add column if not exists marketing_inquiry_enabled boolean not null default false;
alter table crm.inbox_agent_settings add column if not exists marketing_inquiry_first_delay_minutes integer not null default 10;
alter table crm.inbox_agent_settings add column if not exists marketing_inquiry_first_phone text;
alter table crm.inbox_agent_settings add column if not exists marketing_inquiry_second_delay_minutes integer not null default 20;
alter table crm.inbox_agent_settings add column if not exists marketing_inquiry_second_phone text;
alter table crm.inbox_agent_settings add column if not exists marketing_inquiry_template_id uuid;
alter table crm.inbox_agent_settings add column if not exists marketing_inquiry_started_at timestamptz;

create table if not exists crm.inbox_agent_marketing_inquiry_alerts (
  id uuid primary key default gen_random_uuid(),
  inquiry_id uuid not null,
  stage integer not null check(stage in (1,2)),
  status text not null default 'sending' check(status in ('sending','sent','failed','cancelled')),
  attempts integer not null default 0,
  last_attempt_at timestamptz,
  sent_at timestamptz,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(inquiry_id,stage)
);

create index if not exists crm_inbox_agent_marketing_inquiry_alerts_status_idx
  on crm.inbox_agent_marketing_inquiry_alerts(status,last_attempt_at);

commit;
