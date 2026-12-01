import { getSql, runSqlScript } from "./_db.js";

let schemaPromise: Promise<void> | null = null;

const CRM_SCHEMA_SQL = String.raw`
create table if not exists core.schema_migrations (
  version text primary key,
  applied_at timestamptz not null default now()
);

alter table crm.leads add column if not exists age integer;
alter table crm.leads add column if not exists salary numeric(14,2);
alter table crm.leads add column if not exists obligation numeric(14,2);
alter table crm.leads add column if not exists salary_bank text;
alter table crm.leads add column if not exists car_model text;
alter table crm.leads add column if not exists car_type text;
alter table crm.leads add column if not exists car_category text;
alter table crm.leads add column if not exists unread_count integer not null default 0;
alter table crm.leads add column if not exists dashboard_unread boolean not null default false;
alter table crm.leads add column if not exists has_unread_message boolean not null default false;
alter table crm.leads add column if not exists has_unread_messages boolean not null default false;
alter table crm.leads add column if not exists message_unread boolean not null default false;
alter table crm.leads add column if not exists is_unread boolean not null default false;
alter table crm.leads add column if not exists last_message_direction text;
alter table crm.leads add column if not exists last_incoming_message_at timestamptz;
alter table crm.leads add column if not exists last_message_at timestamptz;
alter table crm.leads add column if not exists dashboard_message_read_at timestamptz;
alter table crm.leads add column if not exists color text;
alter table crm.leads add column if not exists finance_type text;
alter table crm.leads add column if not exists follow_up_at timestamptz;
alter table crm.leads add column if not exists campaign_name text;
alter table crm.leads add column if not exists campaign_date date;
alter table crm.leads add column if not exists source_history jsonb not null default '[]'::jsonb;
alter table crm.leads add column if not exists extra_data jsonb not null default '{}'::jsonb;
alter table crm.leads add column if not exists created_by uuid references core.users(id);
alter table crm.leads add column if not exists updated_by uuid references core.users(id);
alter table crm.leads add column if not exists deleted_by uuid references core.users(id);
alter table crm.leads add column if not exists deleted_at timestamptz;
alter table crm.leads add column if not exists registered_at timestamptz;
alter table crm.leads add column if not exists status_note text;
alter table crm.leads add column if not exists completion_percent integer;
alter table crm.leads add column if not exists assignment_mode text;
alter table crm.leads add column if not exists last_contact_at timestamptz;
alter table crm.leads add column if not exists responsible_name_snapshot text;
alter table crm.leads add column if not exists call_center_name_snapshot text;
alter table crm.leads add column if not exists sold_quantity integer;
alter table crm.leads add column if not exists sold_at timestamptz;
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname='crm_leads_sold_quantity_positive'
      and conrelid='crm.leads'::regclass
  ) then
    alter table crm.leads add constraint crm_leads_sold_quantity_positive
      check (sold_quantity is null or sold_quantity >= 1);
  end if;
end $$;

alter table crm.conversations add column if not exists service_key text;
alter table crm.conversations add column if not exists department_code text;
alter table crm.conversations add column if not exists branch_code text;
alter table crm.conversations add column if not exists assigned_to uuid references core.users(id);
alter table crm.conversations add column if not exists call_center_assigned_to uuid references core.users(id);
alter table crm.conversations add column if not exists provider text;
alter table crm.conversations add column if not exists page_id text;
alter table crm.conversations add column if not exists metadata jsonb not null default '{}'::jsonb;

alter table crm.messages add column if not exists attachment_type text;
alter table crm.messages add column if not exists file_name text;
alter table crm.messages add column if not exists mime_type text;
alter table crm.messages add column if not exists provider_message_id text;
alter table crm.messages add column if not exists metadata jsonb not null default '{}'::jsonb;

create table if not exists crm.dashboard_statuses (
  id text primary key,
  department_code text not null,
  label text not null,
  value text not null,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  show_on_dashboard boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists crm_dashboard_statuses_department_idx on crm.dashboard_statuses(department_code, sort_order);

create table if not exists crm.sources (
  code text primary key,
  name text not null,
  sort_order integer not null default 0,
  is_active boolean not null default true
);

create table if not exists crm.lead_events (
  id bigserial primary key,
  lead_id uuid not null references crm.leads(id) on delete cascade,
  event_type text not null,
  old_status text,
  new_status text,
  old_department text,
  new_department text,
  old_branch text,
  new_branch text,
  actor_id uuid references core.users(id),
  actor_name text,
  actor_role text,
  note text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists crm_lead_events_lead_idx on crm.lead_events(lead_id, created_at desc);

create table if not exists crm.manual_lead_requests (
  id uuid primary key default gen_random_uuid(),
  customer_name text not null,
  phone text not null,
  phone_normalized text not null,
  source_code text,
  payment_type text,
  service_key text,
  department_code text,
  branch_code text,
  car_name text,
  car_category text,
  car_model text,
  color text,
  finance_type text,
  registered_at timestamptz,
  location text,
  notes text,
  requested_assigned_to uuid references core.users(id),
  requested_call_center_to uuid references core.users(id),
  duplicate_lead_id uuid references crm.leads(id),
  approval_status text not null default 'pending',
  approval_note text,
  requested_by uuid references core.users(id),
  reviewed_by uuid references core.users(id),
  reviewed_at timestamptz,
  created_lead_id uuid references crm.leads(id),
  is_deleted boolean not null default false,
  deleted_by uuid references core.users(id),
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists crm_manual_requests_status_idx on crm.manual_lead_requests(approval_status, created_at desc);

create table if not exists crm.message_templates (
  id uuid primary key default gen_random_uuid(),
  external_id text,
  name text not null,
  display_name text not null,
  content text not null,
  template_type text not null default 'quick_message',
  provider text,
  language_code text,
  departments text[] not null default '{}',
  status text not null default 'active',
  is_active boolean not null default true,
  created_by uuid references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists crm_message_templates_external_unique on crm.message_templates(provider, external_id) where external_id is not null;

create table if not exists crm.status_template_mappings (
  id uuid primary key default gen_random_uuid(),
  department_code text not null,
  status_value text not null,
  status_label text not null,
  template_id uuid not null references crm.message_templates(id) on delete cascade,
  message_type text not null default 'template',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(department_code, status_value)
);

create table if not exists crm.report_quality_settings (
  id text primary key default 'default',
  marketing_numerator_statuses text[] not null default array['مؤهل'],
  marketing_denominator_mode text not null default 'all',
  marketing_denominator_statuses text[] not null default '{}',
  sales_numerator_statuses text[] not null default array['تم البيع'],
  sales_denominator_mode text not null default 'statuses',
  sales_denominator_statuses text[] not null default array['مؤهل','مؤجل','لم يتم الرد','غير مؤهل','تم البيع'],
  qualified_statuses text[] not null default array['مؤهل'],
  total_mode text not null default 'all',
  total_statuses text[] not null default '{}',
  not_contacted_statuses text[] not null default array['عميل جديد'],
  summary_cards text[] not null default array['marketing','total','notContacted','waste','qualified','potential','sold','sales'],
  summary_cards_version integer not null default 2,
  updated_by uuid references core.users(id),
  updated_at timestamptz not null default now()
);

create table if not exists crm.integration_endpoints (
  source_code text primary key,
  display_name text not null,
  send_url text,
  webhook_url text,
  health_url text,
  secret_name text,
  is_active boolean not null default true,
  updated_by uuid references core.users(id),
  updated_at timestamptz not null default now()
);

create table if not exists integrations.outbound_jobs (
  id uuid primary key default gen_random_uuid(),
  source text not null,
  idempotency_key text not null unique,
  conversation_id uuid references crm.conversations(id) on delete set null,
  lead_id uuid references crm.leads(id) on delete set null,
  payload jsonb not null,
  status text not null default 'queued',
  attempts integer not null default 0,
  response_payload jsonb,
  error_message text,
  created_by uuid references core.users(id),
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index if not exists integrations_outbound_jobs_status_idx on integrations.outbound_jobs(status, created_at);

create table if not exists crm.kpi_section_permissions (
  section_code text not null check (section_code in ('speed','efficiency')),
  user_id uuid not null references core.users(id) on delete cascade,
  created_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (section_code,user_id)
);
create index if not exists crm_kpi_section_permissions_user_idx on crm.kpi_section_permissions(user_id,section_code);

create table if not exists crm.kpi_evaluations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references core.users(id) on delete cascade,
  period_start date not null,
  period_end date not null,
  total_sales integer not null default 0,
  speed_score numeric(6,2) not null default 0,
  efficiency_score numeric(6,2) not null default 0,
  discipline_score numeric(6,2) not null default 0,
  value_score numeric(6,2) not null default 0,
  total_score numeric(6,2) not null default 0,
  rating text,
  details jsonb not null default '{}'::jsonb,
  notes text,
  evaluated_by uuid references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(user_id, period_start, period_end)
);

create table if not exists crm.inbox_agent_settings (
  id text primary key default 'default',
  enabled boolean not null default false,
  first_delay_seconds integer not null default 240,
  between_replies_seconds integer not null default 120,
  max_bot_messages integer not null default 2,
  escalate_to_branch_manager boolean not null default true,
  escalate_to_sales_manager boolean not null default true,
  sales_manager_delay_seconds integer not null default 300,
  sales_manager_name text,
  sales_manager_phone text,
  fallback_phone text,
  business_hours_only boolean not null default false,
  business_start time not null default '09:00',
  business_end time not null default '22:00',
  stop_keywords text[] not null default array['إلغاء','خلاص','لا تتواصلون'],
  replies text[] not null default array[
    'أهلًا بك، تم استلام رسالتك وجاري تحويل طلبك للمختص. يسعدنا خدمتك.',
    'حتى نساعدك بشكل أسرع، هل استفسارك عن الشراء كاش أم تمويل؟',
    'تم تصعيد طلبك للمسؤول لضمان الرد عليك في أقرب وقت، ونقدّر انتظارك.'
  ],
  branch_escalation_template text,
  social_enabled boolean not null default false,
  social_worker_url text,
  social_conversation_limit integer not null default 50,
  social_message_limit integer not null default 30,
  social_platforms text[] not null default array['instagram','facebook','tiktok'],
  updated_by uuid references core.users(id),
  updated_at timestamptz not null default now()
);

create table if not exists crm.inbox_agent_managers (
  id uuid primary key default gen_random_uuid(),
  scope_code text not null unique,
  manager_name text not null,
  whatsapp_phone text not null,
  is_active boolean not null default true,
  updated_by uuid references core.users(id),
  updated_at timestamptz not null default now()
);

create table if not exists crm.inbox_agent_logs (
  id bigserial primary key,
  conversation_id uuid references crm.conversations(id) on delete set null,
  lead_id uuid references crm.leads(id) on delete set null,
  action text not null,
  reason text,
  message_text text,
  customer_name text,
  customer_phone text,
  branch_code text,
  assigned_name text,
  manager_name text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists crm_inbox_agent_logs_created_idx on crm.inbox_agent_logs(created_at desc);

create table if not exists crm.inbox_agent_marketing_settings (
  id text primary key,
  marketing_inquiry_alert_enabled boolean not null default false,
  marketing_inquiry_first_minutes integer not null default 10,
  marketing_inquiry_first_phone text,
  marketing_inquiry_second_minutes integer not null default 20,
  marketing_inquiry_second_phone text,
  marketing_inquiry_template_id uuid,
  marketing_inquiry_started_at timestamptz,
  marketing_review_alert_enabled boolean not null default false,
  marketing_review_first_minutes integer not null default 30,
  marketing_review_first_phone text,
  marketing_review_second_minutes integer not null default 60,
  marketing_review_second_phone text,
  marketing_review_template_id uuid,
  marketing_review_started_at timestamptz,
  updated_by uuid references core.users(id),
  updated_at timestamptz not null default now()
);
insert into crm.inbox_agent_marketing_settings(id) values('default') on conflict(id) do nothing;

create table if not exists crm.inbox_agent_marketing_alerts (
  id uuid primary key default gen_random_uuid(),
  alert_kind text not null check(alert_kind in ('inquiry','review')),
  source_id uuid not null,
  item_id uuid not null,
  anchor_at timestamptz not null,
  stage integer not null check(stage in (1,2)),
  phone text,
  task_label text,
  executor_name text,
  message_text text,
  outbound_job_id uuid,
  status text not null default 'queued' check(status in ('queued','sent','failed')),
  error_message text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  processed_at timestamptz,
  unique(alert_kind,source_id,anchor_at,stage)
);
create index if not exists crm_inbox_agent_marketing_alerts_status_idx on crm.inbox_agent_marketing_alerts(status,created_at);

create table if not exists crm.assignment_state (
  pool_key text primary key,
  last_user_id uuid references core.users(id),
  last_branch_code text,
  updated_at timestamptz not null default now()
);

insert into crm.report_quality_settings(id) values ('default') on conflict (id) do nothing;
insert into crm.inbox_agent_settings(id) values ('default') on conflict (id) do nothing;

insert into crm.sources(code, name, sort_order) values
('facebook','فيسبوك',10),
('instagram','إنستجرام',20),
('tiktok','تيك توك',30),
('snapchat','سناب شات',40),
('whatsapp','واتساب',50),
('tiktok_lead','تيك توك ليد',60),
('snapchat_lead','سناب شات ليد',70),
('installment_calculator','حاسبة التقسيط',80),
('haraj','موقع حراج',90),
('other_website','موقع آخر',100),
('website','Website',105),
('branch','خلال الفرع',110),
('qr','QR',115),
('friend','صديق',120),
('unified_number','اتصال الرقم الموحد',130),
('next_erp','NEXT ERP',140)
on conflict (code) do update set name = excluded.name, sort_order = excluded.sort_order;

insert into crm.integration_endpoints(source_code, display_name) values
('facebook','فيسبوك'),('instagram','إنستجرام'),('tiktok','تيك توك'),('whatsapp','واتساب'),
('tiktok-snapchat','ليد تيك توك وسناب شات'),('installment-calculator','حاسبة التقسيط')
on conflict (source_code) do nothing;

insert into crm.dashboard_statuses(id, department_code, label, value, sort_order) values
('cash-new','cash','إجمالي العملاء','عميل جديد',10),
('cash-replied','cash','تم الرد','تم الرد',20),
('cash-not-qualified','cash','غير مؤهل','غير مؤهل',30),
('cash-delayed','cash','مؤجل','مؤجل',40),
('cash-potential','cash','لم يتم الرد','لم يتم الرد',50),
('cash-sold','cash','تم البيع','تم البيع',60),
('finance-new','finance','الكول سنتر','عميل جديد',10),
('finance-called','finance','تم الاتصال','تم الاتصال',20),
('finance-not-qualified','finance','غير مؤهل','غير مؤهل',30),
('finance-delayed','finance','مؤجل','مؤجل',40),
('finance-qualified-no-docs','finance','مؤهل - لم يتم إرسال الأوراق','مؤهل - لم يتم إرسال الأوراق',50),
('finance-qualified-late-docs','finance','مؤهل - تأخر في إرسال الأوراق','مؤهل - تأخر في إرسال الأوراق',60),
('finance-qualified-docs-sent','finance','مؤهل - تم إرسال الأوراق','مؤهل - تم إرسال الأوراق',70),
('finance-request-raised','finance','تم رفع الطلب الى جهة التمويل','تم رفع الطلب الى جهة التمويل',80),
('finance-need-docs','finance','طلب إستكمال أوراق','طلب إستكمال أوراق',90),
('finance-callcenter-support','finance','طلب الدعم من الكول سنتر الى المبيعات','طلب الدعم من الكول سنتر الى المبيعات',100),
('finance-car-selected','finance','تم إختيار السيارة','تم إختيار السيارة',110),
('finance-car-docs-raised','finance','تم رفع أوراق السيارة المطلوبة الى جهة التمويل','تم رفع أوراق السيارة المطلوبة الى جهة التمويل',120),
('finance-advanced','finance','إستيفاء الطلب - متقدم','إستيفاء الطلب - متقدم',130),
('finance-rejected','finance','طلبات لم تتم الموافقة','طلبات لم تتم الموافقة',140),
('finance-approved','finance','طلبات تمت الموافقة','طلبات تمت الموافقة',150),
('finance-contract-issued','finance','تم إصدار العقد','تم إصدار العقد',160),
('finance-contract-call','finance','تم الإتصال لتوقيع العقد','تم الإتصال لتوقيع العقد',170),
('finance-contract-not-signed','finance','لم يتم توقيع العقد','لم يتم توقيع العقد',180),
('finance-contract-signed','finance','تم توقيع العقد','تم توقيع العقد',190),
('finance-done-sale-request','finance','تم البيع','تم البيع',200),
('finance-no-answer','finance','لم يتم الرد','لم يتم الرد',210),
('service-new','service','إجمالي العملاء','عميل جديد',10),
('service-working','service','جاري العمل','جاري العمل',20),
('service-done','service','تم الانتهاء','تم الانتهاء',30),
('service-replied','service','تم الرد','تم الرد',40)
on conflict (id) do update set
  department_code = excluded.department_code,
  label = excluded.label,
  value = excluded.value,
  sort_order = excluded.sort_order;

insert into core.schema_migrations(version) values ('crm-v1.3') on conflict (version) do nothing;
`;


const CRM_SETTINGS_V15_SQL = String.raw`
alter table crm.leads add column if not exists credit_limit numeric(14,2);
alter table crm.leads add column if not exists credit_qualified boolean;

create table if not exists core.sources (
  code text primary key,
  name text not null,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  system_codes text[] not null default array['crm','marketing'],
  delivery_route text not null default 'whatsapp',
  allow_free_text boolean not null default false,
  report_group text not null default 'other' check(report_group in ('digital','direct','other')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into core.sources(code,name,sort_order,is_active)
select code,name,sort_order,is_active from crm.sources
on conflict (code) do update set name=excluded.name,sort_order=excluded.sort_order,is_active=excluded.is_active,updated_at=now();

insert into core.sources(code,name,sort_order,is_active,system_codes,delivery_route,allow_free_text,report_group) values
('facebook','فيسبوك',10,true,array['crm','marketing'],'facebook',true,'digital'),
('facebook_post','بوست فيس بوك',15,true,array['crm','marketing'],'facebook',true,'digital'),
('instagram','إنستجرام',20,true,array['crm','marketing'],'instagram',true,'digital'),
('instagram_post','بوست انستجرام',25,true,array['crm','marketing'],'instagram',true,'digital'),
('tiktok','تيك توك',30,true,array['crm','marketing'],'tiktok',true,'digital'),
('snapchat','سناب شات',40,true,array['crm','marketing'],'whatsapp',false,'digital'),
('whatsapp','واتساب',50,true,array['crm','marketing'],'whatsapp',true,'digital'),
('tiktok_lead','تيك توك ليد',60,true,array['crm','marketing'],'whatsapp',false,'digital'),
('snapchat_lead','سناب شات ليد',70,true,array['crm','marketing'],'whatsapp',false,'digital'),
('installment_calculator','حاسبة التقسيط',80,true,array['crm','marketing'],'whatsapp',false,'digital'),
('haraj','موقع حراج',90,true,array['crm','marketing'],'whatsapp',false,'direct'),
('other_website','موقع آخر',100,true,array['crm','marketing'],'whatsapp',false,'direct'),
('website','Website',105,true,array['crm','marketing'],'whatsapp',false,'direct'),
('branch','خلال الفرع',110,true,array['crm','marketing'],'whatsapp',false,'direct'),
('qr','QR',115,true,array['crm'],'whatsapp',false,'direct'),
('friend','صديق',120,true,array['crm','marketing'],'whatsapp',false,'direct'),
('unified_number','اتصال الرقم الموحد',130,true,array['crm','marketing'],'whatsapp',false,'digital'),
('manual','إدخال يدوي',140,true,array['crm'],'whatsapp',false,'direct')
on conflict (code) do update set
  name=excluded.name,
  sort_order=excluded.sort_order,
  system_codes=excluded.system_codes,
  delivery_route=excluded.delivery_route,
  allow_free_text=excluded.allow_free_text,
  report_group=excluded.report_group,
  updated_at=now();

-- توحيد أكواد المصادر القديمة مع الأكواد المركزية بدون تغيير الاسم العربي المعروض.
update crm.leads set source_code='installment_calculator', source_name='حاسبة التقسيط' where source_code in ('installment-calculator','installment');
update crm.leads set source_code='facebook' where source_code in ('facebook-chat','facebook_chat','fb');
update crm.leads set source_code='instagram' where source_code in ('instagram-chat','instagram_chat','ig');
update crm.leads set source_code='tiktok' where source_code in ('tiktok-chat','tiktok_chat','tt');
update crm.manual_lead_requests set source_code='installment_calculator' where source_code in ('installment-calculator','installment');

create table if not exists crm.assignment_rules (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  department_code text not null,
  branch_code text,
  source_codes text[] not null default '{}',
  assignment_mode text not null default 'round_robin',
  prevent_consecutive boolean not null default true,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_by uuid references core.users(id),
  updated_by uuid references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists crm_assignment_rules_match_idx on crm.assignment_rules(department_code,branch_code,is_active,sort_order);

create table if not exists crm.assignment_rule_members (
  rule_id uuid not null references crm.assignment_rules(id) on delete cascade,
  user_id uuid not null references core.users(id) on delete cascade,
  priority integer not null default 100,
  is_active boolean not null default true,
  assignment_count integer not null default 0,
  last_assigned_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key(rule_id,user_id)
);

create table if not exists crm.assignment_logs (
  id bigserial primary key,
  rule_id uuid references crm.assignment_rules(id) on delete set null,
  lead_id uuid references crm.leads(id) on delete set null,
  department_code text not null,
  branch_code text,
  source_code text,
  assigned_to uuid references core.users(id) on delete set null,
  assigned_name text,
  previous_assigned_to uuid references core.users(id) on delete set null,
  previous_assigned_name text,
  assignment_mode text not null default 'round_robin',
  action text not null default 'automatic_assignment',
  actor_id uuid references core.users(id) on delete set null,
  actor_name text,
  created_at timestamptz not null default now()
);
create index if not exists crm_assignment_logs_created_idx on crm.assignment_logs(created_at desc);

insert into core.schema_migrations(version) values ('platform-settings-v1.5') on conflict (version) do nothing;
`;



const CRM_CUSTOMER_FIELDS_V16_SQL = String.raw`
create table if not exists crm.customer_field_definitions (
  id uuid primary key default gen_random_uuid(),
  field_key text not null unique,
  label text not null,
  field_type text not null default 'text',
  sort_order integer not null default 0,
  department_keys text[] not null default '{}',
  is_active boolean not null default true,
  is_required boolean not null default false,
  include_in_completion boolean not null default false,
  options jsonb not null default '[]'::jsonb,
  is_system boolean not null default false,
  is_locked boolean not null default false,
  created_by uuid references core.users(id),
  updated_by uuid references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists crm_customer_fields_order_idx on crm.customer_field_definitions(is_active,sort_order);

insert into crm.customer_field_definitions(
  field_key,label,field_type,sort_order,department_keys,is_active,is_required,include_in_completion,options,is_system,is_locked
) values
('status_label','حالة العميل','status',10,'{}',true,true,true,'[]'::jsonb,true,true),
('follow_up_at','تاريخ المتابعة','date',20,'{}',true,false,false,'[]'::jsonb,true,false),
('source_code','المصدر','source',30,'{}',true,true,true,'[]'::jsonb,true,true),
('department_code','القسم','department',40,'{}',true,true,true,'[]'::jsonb,true,true),
('department_transfer','تحويل لقسم آخر','transfer',50,'{}',true,false,false,'[]'::jsonb,true,true),
('customer_name','اسم العميل','text',60,'{}',true,true,true,'[]'::jsonb,true,true),
('phone','رقم الجوال','phone',70,'{}',true,false,true,'[]'::jsonb,true,true),
('age','العمر','number',80,'{}',true,false,true,'[]'::jsonb,true,false),
('salary','الراتب','number',90,'{}',true,false,true,'[]'::jsonb,true,true),
('obligation','الالتزام إن وجد','number',100,'{}',true,false,true,'[]'::jsonb,true,true),
('salary_bank','نزول الراتب على أي بنك','text',110,'{}',true,false,true,'[]'::jsonb,true,false),
('location','المكان','text',120,'{}',true,false,true,'[]'::jsonb,true,false),
('car_type','نوع السيارة','text',130,'{}',true,false,true,'[]'::jsonb,true,false),
('car_model','الموديل','text',140,'{}',true,false,true,'[]'::jsonb,true,false),
('color','اللون','text',150,'{}',true,false,true,'[]'::jsonb,true,false),
('finance_type','نوع التمويل','select',160,array['finance'],true,false,false,
 '[{"value":"general","label":"عام 45%"},{"value":"rate55","label":"55%"},{"value":"realEstate","label":"عقاري 65%"}]'::jsonb,true,true),
('notes','ملاحظات','textarea',170,'{}',true,false,false,'[]'::jsonb,true,false)
on conflict (field_key) do nothing;

insert into core.schema_migrations(version) values ('crm-customer-fields-v1.6') on conflict (version) do nothing;
`;


const CRM_REFERENCE_V17_SQL = String.raw`
alter table crm.leads add column if not exists car_category text;
alter table crm.leads add column if not exists unread_count integer not null default 0;
alter table crm.leads add column if not exists dashboard_unread boolean not null default false;
alter table crm.leads add column if not exists has_unread_message boolean not null default false;
alter table crm.leads add column if not exists has_unread_messages boolean not null default false;
alter table crm.leads add column if not exists message_unread boolean not null default false;
alter table crm.leads add column if not exists is_unread boolean not null default false;
alter table crm.leads add column if not exists last_message_direction text;
alter table crm.leads add column if not exists last_incoming_message_at timestamptz;
alter table crm.leads add column if not exists last_message_at timestamptz;
alter table crm.leads add column if not exists dashboard_message_read_at timestamptz;
create index if not exists crm_leads_dashboard_unread_idx on crm.leads(department_code,dashboard_unread,last_incoming_message_at desc) where is_deleted=false;

insert into crm.customer_field_definitions(
  field_key,label,field_type,sort_order,department_keys,is_active,is_required,include_in_completion,options,is_system,is_locked
) values ('car_category','الفئة','text',135,'{}',true,false,true,'[]'::jsonb,true,false)
on conflict (field_key) do update set
  label='الفئة',field_type='text',department_keys='{}',is_active=true,include_in_completion=true,is_system=true,updated_at=now();

insert into core.schema_migrations(version) values ('crm-reference-v27-v1.7') on conflict (version) do nothing;
`;



const CRM_AUTOMATION_CORE_V19_SQL = String.raw`
create table if not exists crm.contacts (
  id uuid primary key default gen_random_uuid(),
  contact_key text not null unique,
  display_name text,
  primary_phone text,
  primary_phone_normalized text,
  is_active boolean not null default true,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists crm_contacts_phone_unique on crm.contacts(primary_phone_normalized) where primary_phone_normalized is not null and primary_phone_normalized<>'';

create table if not exists crm.contact_identities (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references crm.contacts(id) on delete cascade,
  channel_code text not null,
  external_id text not null,
  participant_id text,
  page_id text,
  display_name text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(channel_code,external_id)
);
create index if not exists crm_contact_identities_contact_idx on crm.contact_identities(contact_id,channel_code);

alter table crm.integration_endpoints add column if not exists text_send_url text;
alter table crm.integration_endpoints add column if not exists template_send_url text;
alter table crm.integration_endpoints add column if not exists media_send_url text;
alter table crm.integration_endpoints add column if not exists templates_sync_url text;
alter table crm.integration_endpoints add column if not exists inbound_webhook_url text;
update crm.integration_endpoints set text_send_url=coalesce(text_send_url,send_url),inbound_webhook_url=coalesce(inbound_webhook_url,webhook_url)
where text_send_url is null or inbound_webhook_url is null;

-- WhatsApp/Mersal uses one CRM send route for both free text and templates.
-- Normalize old rows that still contain a separate legacy template route.
update crm.integration_endpoints
set send_url=coalesce(nullif(text_send_url,''),nullif(send_url,''),nullif(template_send_url,'')),
    text_send_url=coalesce(nullif(text_send_url,''),nullif(send_url,''),nullif(template_send_url,'')),
    template_send_url=coalesce(nullif(text_send_url,''),nullif(send_url,''),nullif(template_send_url,'')),
    updated_at=now()
where source_code in ('whatsapp','mersal')
  and coalesce(nullif(text_send_url,''),nullif(send_url,''),nullif(template_send_url,'')) is not null
  and (
    send_url is distinct from coalesce(nullif(text_send_url,''),nullif(send_url,''),nullif(template_send_url,'')) or
    text_send_url is distinct from coalesce(nullif(text_send_url,''),nullif(send_url,''),nullif(template_send_url,'')) or
    template_send_url is distinct from coalesce(nullif(text_send_url,''),nullif(send_url,''),nullif(template_send_url,''))
  );

alter table crm.leads add column if not exists contact_id uuid references crm.contacts(id) on delete set null;

create table if not exists crm.service_requests (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references crm.contacts(id) on delete cascade,
  lead_id uuid references crm.leads(id) on delete set null,
  conversation_id uuid references crm.conversations(id) on delete set null,
  service_key text not null,
  department_code text not null,
  branch_code text,
  status_label text not null default 'عميل جديد',
  request_state text not null default 'open' check(request_state in ('open','closed')),
  source_code text,
  classification_method text,
  assigned_to uuid references core.users(id) on delete set null,
  call_center_assigned_to uuid references core.users(id) on delete set null,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  closed_by uuid references core.users(id) on delete set null,
  closure_reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists crm_service_requests_contact_state_idx on crm.service_requests(contact_id,request_state,opened_at desc);
create index if not exists crm_service_requests_lead_idx on crm.service_requests(lead_id,opened_at desc);
create index if not exists crm_service_requests_assignment_idx on crm.service_requests(assigned_to,request_state,updated_at desc);

alter table crm.leads add column if not exists current_request_id uuid references crm.service_requests(id) on delete set null;
alter table crm.conversations add column if not exists contact_id uuid references crm.contacts(id) on delete set null;
alter table crm.conversations add column if not exists service_request_id uuid references crm.service_requests(id) on delete set null;
alter table crm.conversations add column if not exists classification_state text not null default 'new';
alter table crm.conversations add column if not exists service_selection_sent_at timestamptz;
alter table crm.conversations add column if not exists service_selection_version integer not null default 0;
alter table crm.conversations add column if not exists last_customer_message_at timestamptz;
alter table crm.conversations add column if not exists last_human_reply_at timestamptz;
alter table crm.conversations add column if not exists last_bot_reply_at timestamptz;
alter table crm.conversations add column if not exists closed_at timestamptz;

alter table crm.messages add column if not exists caption text;
alter table crm.messages add column if not exists file_size bigint;
alter table crm.messages add column if not exists storage_key text;
alter table crm.messages add column if not exists media_status text;
alter table crm.messages add column if not exists media_expires_at timestamptz;
alter table crm.messages add column if not exists is_sensitive boolean not null default false;
alter table crm.messages add column if not exists sender_type text not null default 'customer';
create unique index if not exists crm_messages_provider_unique on crm.messages(conversation_id,provider_message_id) where provider_message_id is not null;

create table if not exists crm.media_assets (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid references crm.conversations(id) on delete cascade,
  message_id uuid references crm.messages(id) on delete cascade,
  storage_provider text not null default 'r2',
  storage_key text not null unique,
  original_name text,
  media_type text not null,
  mime_type text,
  file_size bigint,
  checksum text,
  is_sensitive boolean not null default false,
  status text not null default 'ready',
  metadata jsonb not null default '{}'::jsonb,
  created_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists crm_media_assets_conversation_idx on crm.media_assets(conversation_id,created_at desc);

create table if not exists crm.media_access_logs (
  id bigserial primary key,
  asset_id uuid not null references crm.media_assets(id) on delete cascade,
  user_id uuid references core.users(id) on delete set null,
  action text not null,
  ip_address text,
  user_agent text,
  created_at timestamptz not null default now()
);

create table if not exists crm.ownership_events (
  id bigserial primary key,
  contact_id uuid references crm.contacts(id) on delete set null,
  service_request_id uuid references crm.service_requests(id) on delete set null,
  lead_id uuid references crm.leads(id) on delete set null,
  previous_assigned_to uuid references core.users(id) on delete set null,
  previous_assigned_name text,
  new_assigned_to uuid references core.users(id) on delete set null,
  new_assigned_name text,
  previous_department_code text,
  new_department_code text,
  previous_branch_code text,
  new_branch_code text,
  actor_id uuid references core.users(id) on delete set null,
  actor_name text,
  actor_type text not null default 'user',
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists crm_ownership_events_lead_idx on crm.ownership_events(lead_id,created_at desc);
create index if not exists crm_ownership_events_previous_idx on crm.ownership_events(previous_assigned_to,created_at desc);

create table if not exists crm.automation_settings (
  id text primary key default 'default',
  service_selection_enabled boolean not null default true,
  service_selection_message text not null default 'مرحبًا بك في مجموعة محمد ذعار العجمي للسيارات. يسعدنا خدمتك، فضلاً اختر نوع الخدمة المطلوبة:\n\n1- مبيعات كاش\n2- مبيعات تمويل\n3- خدمة العملاء',
  service_options jsonb not null default '[{"key":"cash","label":"مبيعات كاش","aliases":["1","كاش","مبيعات كاش","شراء كاش"]},{"key":"finance","label":"مبيعات تمويل","aliases":["2","تمويل","مبيعات تمويل","شراء تمويل"]},{"key":"service","label":"خدمة العملاء","aliases":["3","خدمة العملاء","خدمه العملاء","خدمة"]}]'::jsonb,
  ask_for_branch boolean not null default false,
  no_match_behavior text not null default 'wait',
  unclassified_label text not null default 'بانتظار اختيار الخدمة',
  closed_statuses jsonb not null default '{"cash":["تم البيع","غير مؤهل"],"finance":["تم البيع","غير مؤهل"],"service":["تم الانتهاء"]}'::jsonb,
  updated_by uuid references core.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into crm.automation_settings(id) values('default') on conflict(id) do nothing;

create table if not exists crm.automation_events (
  id uuid primary key default gen_random_uuid(),
  event_key text not null unique,
  event_type text not null,
  source text,
  contact_id uuid references crm.contacts(id) on delete set null,
  conversation_id uuid references crm.conversations(id) on delete set null,
  service_request_id uuid references crm.service_requests(id) on delete set null,
  lead_id uuid references crm.leads(id) on delete set null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'received',
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

create table if not exists crm.automation_jobs (
  id uuid primary key default gen_random_uuid(),
  idempotency_key text not null unique,
  job_type text not null,
  contact_id uuid references crm.contacts(id) on delete cascade,
  conversation_id uuid references crm.conversations(id) on delete cascade,
  service_request_id uuid references crm.service_requests(id) on delete cascade,
  lead_id uuid references crm.leads(id) on delete set null,
  trigger_message_id uuid references crm.messages(id) on delete set null,
  status text not null default 'queued',
  attempt integer not null default 1,
  due_at timestamptz not null,
  payload jsonb not null default '{}'::jsonb,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  processed_at timestamptz
);
alter table crm.automation_jobs add column if not exists scheduler_status text not null default 'pending';
alter table crm.automation_jobs add column if not exists scheduler_message_id text;
alter table crm.automation_jobs add column if not exists scheduler_error text;
alter table crm.automation_jobs add column if not exists scheduled_at timestamptz;
create index if not exists crm_automation_jobs_due_idx on crm.automation_jobs(status,due_at);
create index if not exists crm_automation_jobs_scheduler_idx on crm.automation_jobs(scheduler_status,status,due_at);

-- Entry and distribution are deterministic platform flows. Remove the obsolete generic rule-builder tables from v1.9.1.
drop table if exists crm.automation_runs;
drop table if exists crm.automation_rules;
update crm.inbox_agent_settings set replies=array_replace(replies,'فضلاً اكتب لنا المدينة أو الفرع الأقرب لك، وسيقوم أحد المختصين بالتواصل معك في أقرب وقت.','تم تصعيد طلبك للمسؤول لضمان الرد عليك في أقرب وقت، ونقدّر انتظارك.');

alter table crm.inbox_agent_settings drop column if exists social_worker_url;
alter table crm.inbox_agent_settings drop column if exists social_conversation_limit;
alter table crm.inbox_agent_settings drop column if exists social_message_limit;

insert into crm.contacts(contact_key,display_name,primary_phone,primary_phone_normalized,metadata)
select case when nullif(l.phone_normalized,'') is not null then 'phone:'||l.phone_normalized else 'lead:'||l.id::text end,
       l.customer_name,l.phone,l.phone_normalized,jsonb_build_object('migratedFromLeadId',l.id::text)
from crm.leads l
on conflict(contact_key) do update set display_name=coalesce(excluded.display_name,crm.contacts.display_name),updated_at=now();

update crm.leads l set contact_id=c.id
from crm.contacts c
where l.contact_id is null and c.contact_key=case when nullif(l.phone_normalized,'') is not null then 'phone:'||l.phone_normalized else 'lead:'||l.id::text end;

insert into crm.service_requests(contact_id,lead_id,service_key,department_code,branch_code,status_label,request_state,source_code,classification_method,assigned_to,call_center_assigned_to,opened_at,closed_at,closure_reason,metadata)
select l.contact_id,l.id,coalesce(nullif(l.service_key,''),'cash'),coalesce(nullif(l.department_code,''),'cash_sales'),l.branch_code,
       coalesce(nullif(l.status_label,''),'عميل جديد'),
       case when l.status_label in ('تم البيع','تم الانتهاء','تم الانتهاء - إنشاء طلب البيع','تم الإنتهاء - إنشاء طلب البيع') then 'closed' else 'open' end,
       l.source_code,'legacy_migration',l.assigned_to,l.call_center_assigned_to,coalesce(l.registered_at,l.created_at),
       case when l.status_label in ('تم البيع','تم الانتهاء','تم الانتهاء - إنشاء طلب البيع','تم الإنتهاء - إنشاء طلب البيع') then coalesce(l.updated_at,now()) else null end,
       case when l.status_label in ('تم البيع','تم الانتهاء','تم الانتهاء - إنشاء طلب البيع','تم الإنتهاء - إنشاء طلب البيع') then l.status_label else null end,
       jsonb_build_object('migratedFromLeadId',l.id::text)
from crm.leads l
where l.contact_id is not null and not exists(select 1 from crm.service_requests r where r.lead_id=l.id);

with open_rank as (
  select id,contact_id,row_number() over(partition by contact_id order by opened_at desc,id desc) rn
  from crm.service_requests where request_state='open'
)
update crm.service_requests r set request_state='closed',closed_at=coalesce(closed_at,now()),closure_reason=coalesce(closure_reason,'إغلاق تلقائي لطلب قديم أثناء الترحيل')
from open_rank x where r.id=x.id and x.rn>1;

update crm.leads l set current_request_id=r.id
from crm.service_requests r
where r.lead_id=l.id and r.request_state='open' and l.current_request_id is null;

create unique index if not exists crm_service_requests_one_open_per_contact on crm.service_requests(contact_id) where request_state='open';

update crm.conversations c set contact_id=l.contact_id,service_request_id=l.current_request_id,
  classification_state=case when l.current_request_id is null then 'new' else 'classified' end
from crm.leads l where c.lead_id=l.id and c.contact_id is null;

insert into core.schema_migrations(version) values('crm-entry-distribution-v1.9.2') on conflict(version) do nothing;
`;


const CRM_INBOUND_DIRECTION_FIX_V1117_SQL = String.raw`
update crm.messages
set direction='in',provider_status='received'
where lower(coalesce(sender_type,''))='customer'
  and (direction<>'in' or provider_status<>'received');

insert into core.schema_migrations(version) values('crm-inbound-direction-v1.11.7') on conflict(version) do nothing;
`;


const CRM_COMPLETED_WORKFLOW_V1155_SQL = String.raw`
update crm.dashboard_statuses
set label='تم البيع',value='تم البيع',updated_at=now()
where id='finance-done-sale-request';

update crm.leads
set status_label='تم البيع',updated_at=now()
where department_code in ('finance_sales','call_center')
  and status_label in ('تم الانتهاء - إنشاء طلب البيع','تم الإنتهاء - إنشاء طلب البيع');

update crm.service_requests
set status_label='تم البيع',
    closure_reason=case when closure_reason in ('تم الانتهاء - إنشاء طلب البيع','تم الإنتهاء - إنشاء طلب البيع') then 'تم البيع' else closure_reason end,
    updated_at=now()
where department_code in ('finance_sales','call_center')
  and status_label in ('تم الانتهاء - إنشاء طلب البيع','تم الإنتهاء - إنشاء طلب البيع');

with preferred_old_mapping as (
  select id
  from crm.status_template_mappings
  where department_code='finance'
    and status_value in ('تم الانتهاء - إنشاء طلب البيع','تم الإنتهاء - إنشاء طلب البيع')
  order by updated_at desc,id desc
  limit 1
)
delete from crm.status_template_mappings old_mapping
where old_mapping.department_code='finance'
  and old_mapping.status_value in ('تم الانتهاء - إنشاء طلب البيع','تم الإنتهاء - إنشاء طلب البيع')
  and (
    exists (
      select 1 from crm.status_template_mappings sold_mapping
      where sold_mapping.department_code='finance' and sold_mapping.status_value='تم البيع'
    )
    or old_mapping.id<>(select id from preferred_old_mapping)
  );

update crm.status_template_mappings
set status_value='تم البيع',status_label='تم البيع',updated_at=now()
where department_code='finance'
  and status_value in ('تم الانتهاء - إنشاء طلب البيع','تم الإنتهاء - إنشاء طلب البيع');

update crm.report_quality_settings
set sales_numerator_statuses=array['تم البيع'],
    sales_denominator_statuses=(
      select coalesce(array_agg(value order by position),array[]::text[])
      from (
        select distinct on (value) value,position
        from (
          select case when item in ('تم الانتهاء - إنشاء طلب البيع','تم الإنتهاء - إنشاء طلب البيع') then 'تم البيع' else item end as value,
                 ordinality::int as position
          from unnest(coalesce(sales_denominator_statuses,array[]::text[])) with ordinality as statuses(item,ordinality)
          union all select 'تم البيع',100000
        ) normalized
        where nullif(trim(value),'') is not null
        order by value,position
      ) unique_values
    ),
    updated_at=now()
where id='default';

update crm.automation_settings
set closed_statuses=jsonb_set(coalesce(closed_statuses,'{}'::jsonb),'{finance}','["تم البيع"]'::jsonb,true),updated_at=now()
where id='default';

insert into core.schema_migrations(version) values('crm-completed-workflow-v1.15.5') on conflict(version) do nothing;
`;


const CRM_FACEBOOK_IDENTITY_AUTO_TEMPLATE_V1173_SQL = String.raw`
alter table crm.automation_settings
  add column if not exists cash_total_customers_template_enabled boolean not null default false;
alter table crm.automation_settings
  add column if not exists finance_call_center_template_enabled boolean not null default false;

create table if not exists crm.service_selection_state (
  conversation_id uuid primary key references crm.conversations(id) on delete cascade,
  last_event_key text not null,
  last_event_at timestamptz not null,
  service_key text not null,
  updated_at timestamptz not null default now()
);
create table if not exists crm.automatic_template_dispatches (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references crm.contacts(id) on delete cascade,
  lead_id uuid not null references crm.leads(id) on delete cascade,
  conversation_id uuid not null references crm.conversations(id) on delete cascade,
  service_request_id uuid not null references crm.service_requests(id) on delete cascade,
  template_name text not null,
  reason text not null check(reason in ('cash_total_customers','finance_call_center')),
  status text not null default 'pending' check(status in ('pending','queued','sent','failed')),
  outbound_job_id uuid references integrations.outbound_jobs(id) on delete set null,
  message_id uuid references crm.messages(id) on delete set null,
  error_message text,
  provider_response jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  failed_at timestamptz,
  unique(service_request_id,template_name,reason)
);
create index if not exists crm_automatic_template_dispatches_status_idx
  on crm.automatic_template_dispatches(status,created_at);

insert into core.schema_migrations(version)
values('crm-facebook-identity-auto-template-v1.17.3')
on conflict(version) do nothing;
`;

const CRM_CLOSED_NOT_QUALIFIED_V1172_SQL = String.raw`
update crm.automation_settings
set closed_statuses=jsonb_set(
      jsonb_set(coalesce(closed_statuses,'{}'::jsonb),'{cash}','["تم البيع","غير مؤهل"]'::jsonb,true),
      '{finance}','["تم البيع","غير مؤهل"]'::jsonb,true
    ),
    updated_at=now()
where id='default';

insert into core.schema_migrations(version) values('crm-closed-not-qualified-v1.17.2') on conflict(version) do nothing;
`;

const CRM_AUTOMATION_FLOW_REBUILD_V1180_SQL = String.raw`
begin;

-- The former automation tables mixed CRM entry-flow behavior with unrelated delayed
-- inbox jobs. Move the delayed-job infrastructure out of the automation namespace
-- before rebuilding the customer automation engine.
do $$
begin
  if to_regclass('crm.automation_settings') is not null and to_regclass('crm.crm_runtime_settings') is null then
    alter table crm.automation_settings rename to crm_runtime_settings;
  elsif to_regclass('crm.automation_settings') is not null then
    drop table crm.automation_settings cascade;
  end if;

  if to_regclass('crm.automation_events') is not null and to_regclass('crm.background_events') is null then
    alter table crm.automation_events rename to background_events;
  elsif to_regclass('crm.automation_events') is not null then
    drop table crm.automation_events cascade;
  end if;

  if to_regclass('crm.automation_jobs') is not null and to_regclass('crm.background_jobs') is null then
    alter table crm.automation_jobs rename to background_jobs;
  elsif to_regclass('crm.automation_jobs') is not null then
    drop table crm.automation_jobs cascade;
  end if;
end $$;

-- Preserve the non-flow CRM flags even on databases that never had the old table.
create table if not exists crm.crm_runtime_settings (
  id text primary key default 'default',
  closed_statuses jsonb not null default '{"cash":["تم البيع","غير مؤهل"],"finance":["تم البيع","غير مؤهل"],"service":["تم الانتهاء"]}'::jsonb,
  cash_total_customers_template_enabled boolean not null default false,
  finance_call_center_template_enabled boolean not null default false,
  updated_by uuid references core.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table crm.crm_runtime_settings add column if not exists closed_statuses jsonb not null default '{"cash":["تم البيع","غير مؤهل"],"finance":["تم البيع","غير مؤهل"],"service":["تم الانتهاء"]}'::jsonb;
alter table crm.crm_runtime_settings add column if not exists cash_total_customers_template_enabled boolean not null default false;
alter table crm.crm_runtime_settings add column if not exists finance_call_center_template_enabled boolean not null default false;
insert into crm.crm_runtime_settings(id) values('default') on conflict(id) do nothing;

create table if not exists crm.background_events (
  id uuid primary key default gen_random_uuid(),
  event_key text not null unique,
  event_type text not null,
  source text,
  contact_id uuid references crm.contacts(id) on delete set null,
  conversation_id uuid references crm.conversations(id) on delete set null,
  service_request_id uuid references crm.service_requests(id) on delete set null,
  lead_id uuid references crm.leads(id) on delete set null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'received',
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

create table if not exists crm.background_jobs (
  id uuid primary key default gen_random_uuid(),
  idempotency_key text not null unique,
  job_type text not null,
  contact_id uuid references crm.contacts(id) on delete cascade,
  conversation_id uuid references crm.conversations(id) on delete cascade,
  service_request_id uuid references crm.service_requests(id) on delete cascade,
  lead_id uuid references crm.leads(id) on delete set null,
  trigger_message_id uuid references crm.messages(id) on delete set null,
  status text not null default 'queued',
  attempt integer not null default 1,
  due_at timestamptz not null,
  payload jsonb not null default '{}'::jsonb,
  error_message text,
  scheduler_status text not null default 'pending',
  scheduler_message_id text,
  scheduler_error text,
  scheduled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  processed_at timestamptz
);
create index if not exists crm_background_jobs_due_idx on crm.background_jobs(status,due_at);
create index if not exists crm_background_jobs_scheduler_idx on crm.background_jobs(scheduler_status,status,due_at);

-- Remove any previous customer-flow implementation and its data. This migration is
-- intentionally authoritative: after it runs, only the schema below owns automation.
drop table if exists crm.automation_final_actions cascade;
drop table if exists crm.automation_outbound_messages cascade;
drop table if exists crm.automation_answers cascade;
drop table if exists crm.automation_inbound_events cascade;
drop table if exists crm.automation_sessions cascade;
drop table if exists crm.automation_step_options cascade;
drop table if exists crm.automation_steps cascade;
drop table if exists crm.automation_choice_replies cascade;
drop table if exists crm.automation_choices cascade;
drop table if exists crm.automation_start_messages cascade;
drop table if exists crm.automation_platforms cascade;
drop table if exists crm.automation_definitions cascade;

create table crm.automation_definitions (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  is_active boolean not null default true,
  trigger_policy text not null default 'every_message' check(trigger_policy in ('every_message','once_24_hours','custom_duration')),
  trigger_interval_seconds integer check(trigger_interval_seconds is null or trigger_interval_seconds > 0),
  version integer not null default 1,
  created_by uuid references core.users(id) on delete set null,
  updated_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check(trigger_policy <> 'custom_duration' or trigger_interval_seconds is not null)
);

create table crm.automation_platforms (
  id uuid primary key default gen_random_uuid(),
  automation_id uuid not null references crm.automation_definitions(id) on delete cascade,
  source_code text not null,
  worker_code text,
  is_enabled boolean not null default false,
  last_health_status text,
  last_health_at timestamptz,
  last_success_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(automation_id,source_code)
);

create table crm.automation_start_messages (
  id uuid primary key default gen_random_uuid(),
  automation_id uuid not null references crm.automation_definitions(id) on delete cascade,
  message_code text not null,
  body text not null,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(automation_id,message_code),
  unique(automation_id,sort_order)
);

create table crm.automation_choices (
  id uuid primary key default gen_random_uuid(),
  automation_id uuid not null references crm.automation_definitions(id) on delete cascade,
  choice_code text not null,
  display_name text not null,
  emoji text,
  department_code text not null,
  service_key text not null check(service_key in ('cash','finance','service')),
  branch_policy text not null default 'system' check(branch_policy in ('system','fixed')),
  branch_code text,
  final_action jsonb not null default '{}'::jsonb,
  final_message text not null,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(automation_id,choice_code),
  unique(automation_id,sort_order),
  check(branch_policy <> 'fixed' or nullif(branch_code,'') is not null)
);

create table crm.automation_choice_replies (
  id uuid primary key default gen_random_uuid(),
  choice_id uuid not null references crm.automation_choices(id) on delete cascade,
  reply_type text not null default 'text' check(reply_type in ('text','number','payload')),
  reply_value text not null,
  normalized_value text not null,
  created_at timestamptz not null default now(),
  unique(choice_id,reply_type,normalized_value)
);
create index crm_automation_choice_replies_match_idx on crm.automation_choice_replies(reply_type,normalized_value);

create table crm.automation_steps (
  id uuid primary key default gen_random_uuid(),
  choice_id uuid not null references crm.automation_choices(id) on delete cascade,
  step_code text not null,
  name text not null,
  prompt text not null,
  step_type text not null check(step_type in ('message','text','phone','choice')),
  customer_field_key text,
  is_required boolean not null default true,
  validation_rules jsonb not null default '{}'::jsonb,
  validation_error_message text,
  max_attempts integer check(max_attempts is null or max_attempts > 0),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(choice_id,step_code),
  unique(choice_id,sort_order)
);

create table crm.automation_step_options (
  id uuid primary key default gen_random_uuid(),
  step_id uuid not null references crm.automation_steps(id) on delete cascade,
  option_code text not null,
  label text not null,
  accepted_replies jsonb not null default '[]'::jsonb,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  unique(step_id,option_code),
  unique(step_id,sort_order)
);

create table crm.automation_sessions (
  id uuid primary key default gen_random_uuid(),
  automation_id uuid not null references crm.automation_definitions(id) on delete restrict,
  contact_id uuid not null references crm.contacts(id) on delete cascade,
  conversation_id uuid not null references crm.conversations(id) on delete cascade,
  platform_code text not null,
  worker_code text,
  trigger_policy text not null,
  selected_choice_id uuid references crm.automation_choices(id) on delete set null,
  current_step_id uuid references crm.automation_steps(id) on delete set null,
  status text not null check(status in ('awaiting_choice','sending','awaiting_answer','completed','cancelled','expired','failed')),
  started_at timestamptz not null default now(),
  last_activity_at timestamptz not null default now(),
  completed_at timestamptz,
  final_action_result jsonb,
  error_message text,
  metadata jsonb not null default '{}'::jsonb
);
create unique index crm_automation_sessions_one_active_idx
  on crm.automation_sessions(conversation_id)
  where status in ('awaiting_choice','sending','awaiting_answer');
create unique index crm_automation_sessions_one_active_contact_idx
  on crm.automation_sessions(contact_id)
  where status in ('awaiting_choice','sending','awaiting_answer');
create index crm_automation_sessions_contact_idx on crm.automation_sessions(contact_id,last_activity_at desc);

create table crm.automation_inbound_events (
  id uuid primary key default gen_random_uuid(),
  event_key text not null unique,
  provider_message_id text,
  conversation_id uuid not null references crm.conversations(id) on delete cascade,
  contact_id uuid not null references crm.contacts(id) on delete cascade,
  session_id uuid references crm.automation_sessions(id) on delete set null,
  platform_code text not null,
  worker_code text,
  message_text text,
  payload_value text,
  message_type text,
  occurred_at timestamptz not null,
  status text not null default 'received' check(status in ('received','processed','ignored','failed')),
  result jsonb not null default '{}'::jsonb,
  error_message text,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);
create index crm_automation_inbound_events_session_idx on crm.automation_inbound_events(session_id,occurred_at);

create table crm.automation_answers (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references crm.automation_sessions(id) on delete cascade,
  step_id uuid not null references crm.automation_steps(id) on delete restrict,
  inbound_event_id uuid not null references crm.automation_inbound_events(id) on delete restrict,
  raw_value text,
  normalized_value text,
  validation_status text not null check(validation_status in ('valid','invalid')),
  validation_error text,
  attempt_number integer not null default 1,
  created_at timestamptz not null default now(),
  unique(session_id,step_id,inbound_event_id)
);
create index crm_automation_answers_session_idx on crm.automation_answers(session_id,created_at);

create table crm.automation_outbound_messages (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references crm.automation_sessions(id) on delete cascade,
  step_id uuid references crm.automation_steps(id) on delete set null,
  message_kind text not null check(message_kind in ('start','step_message','question','validation_error','final')),
  idempotency_key text not null unique,
  body text not null,
  buttons jsonb not null default '[]'::jsonb,
  status text not null default 'pending' check(status in ('pending','sending','sent','failed')),
  provider_message_id text,
  http_status integer,
  provider_response jsonb,
  error_message text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  failed_at timestamptz
);
create index crm_automation_outbound_messages_session_idx on crm.automation_outbound_messages(session_id,created_at);

create table crm.automation_final_actions (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null unique references crm.automation_sessions(id) on delete cascade,
  action_key text not null unique,
  choice_id uuid not null references crm.automation_choices(id) on delete restrict,
  contact_id uuid not null references crm.contacts(id) on delete restrict,
  conversation_id uuid not null references crm.conversations(id) on delete restrict,
  lead_id uuid references crm.leads(id) on delete set null,
  service_request_id uuid references crm.service_requests(id) on delete set null,
  status text not null default 'processing' check(status in ('processing','completed','failed')),
  assignment_result jsonb,
  final_message_result jsonb,
  error_message text,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  failed_at timestamptz
);

create index crm_automation_choices_active_idx on crm.automation_choices(automation_id,is_active,sort_order);
create index crm_automation_steps_active_idx on crm.automation_steps(choice_id,is_active,sort_order);
create index crm_automation_platforms_enabled_idx on crm.automation_platforms(automation_id,is_enabled,source_code);

-- Default, editable scenario agreed with the business.
insert into crm.automation_definitions(code,name,is_active,trigger_policy,trigger_interval_seconds)
values('default_customer_entry','أوتوميشن استقبال وتوزيع العملاء',true,'every_message',null);

insert into crm.automation_platforms(automation_id,source_code,worker_code,is_enabled)
select a.id,p.source_code,e.source_code,
       case when p.source_code='facebook' and e.is_active=true and nullif(coalesce(e.text_send_url,e.send_url),'') is not null then true else false end
from crm.automation_definitions a
cross join (values('facebook'),('instagram'),('whatsapp'),('tiktok')) p(source_code)
left join lateral (
  select * from crm.integration_endpoints ie
  where ie.source_code=p.source_code
     or (p.source_code='whatsapp' and ie.source_code='mersal')
  order by case when ie.source_code=p.source_code then 0 else 1 end
  limit 1
) e on true
where a.code='default_customer_entry';

insert into crm.automation_start_messages(automation_id,message_code,body,sort_order,is_active)
select id,'welcome',E'مرحباً بك في مجموعة محمد بن ذعار العجمي للسيارات 👋\n\nبرجاء اختيار الخدمة:\n💰 مبيعات الكاش\n🏦 مبيعات التمويل\n🛠 خدمة العملاء',10,true
from crm.automation_definitions where code='default_customer_entry';

insert into crm.automation_choices(automation_id,choice_code,display_name,emoji,department_code,service_key,branch_policy,branch_code,final_action,final_message,sort_order,is_active)
select a.id,v.choice_code,v.display_name,v.emoji,v.department_code,v.service_key,v.branch_policy,v.branch_code,v.final_action,v.final_message,v.sort_order,true
from crm.automation_definitions a
cross join (values
 ('cash','مبيعات الكاش','💰','cash_sales','cash','system',null::text,'{"createOrUpdateCustomer":true,"classifyService":true,"requestDistribution":true,"assignSales":true,"assignCallCenter":false,"assignCustomerService":false,"sendFinalMessage":true}'::jsonb,E'تم تحويل طلبك إلى قسم مبيعات الكاش ✅\nسيتم التواصل معك قريباً',10),
 ('finance','مبيعات التمويل','🏦','finance_sales','finance','system',null::text,'{"createOrUpdateCustomer":true,"classifyService":true,"requestDistribution":true,"assignSales":true,"assignCallCenter":true,"assignCustomerService":false,"sendFinalMessage":true}'::jsonb,E'سيتم التواصل معك في أقرب وقت\nنسعد بخدمتكم دائمًا 🌹',20),
 ('customer_service','خدمة العملاء','🛠','customer_service','service','system',null::text,'{"createOrUpdateCustomer":true,"classifyService":true,"requestDistribution":true,"assignSales":false,"assignCallCenter":false,"assignCustomerService":true,"sendFinalMessage":true}'::jsonb,'سيتم التواصل معك قريباً من أحد ممثلي قسم خدمة العملاء 👨‍🔧',30)
) v(choice_code,display_name,emoji,department_code,service_key,branch_policy,branch_code,final_action,final_message,sort_order)
where a.code='default_customer_entry';

insert into crm.automation_choice_replies(choice_id,reply_type,reply_value,normalized_value)
select c.id,v.reply_type,v.reply_value,v.normalized_value
from crm.automation_choices c
join crm.automation_definitions a on a.id=c.automation_id and a.code='default_customer_entry'
cross join lateral (
  select * from (values
    ('cash','text','مبيعات الكاش','مبيعات الكاش'),('cash','text','كاش','كاش'),('cash','number','1','1'),('cash','payload','cash','cash'),('cash','payload','service_cash','service cash'),
    ('finance','text','مبيعات التمويل','مبيعات التمويل'),('finance','text','تمويل','تمويل'),('finance','number','2','2'),('finance','payload','finance','finance'),('finance','payload','service_finance','service finance'),
    ('customer_service','text','خدمة العملاء','خدمه العملاء'),('customer_service','text','خدمة عملاء','خدمه عملاء'),('customer_service','number','3','3'),('customer_service','payload','customer_service','customer service'),('customer_service','payload','service_cs','service cs')
  ) r(choice_code,reply_type,reply_value,normalized_value)
  where r.choice_code=c.choice_code
) v;

insert into crm.automation_steps(choice_id,step_code,name,prompt,step_type,customer_field_key,is_required,validation_rules,validation_error_message,max_attempts,sort_order,is_active)
select c.id,v.step_code,v.name,v.prompt,v.step_type,v.customer_field_key,true,v.validation_rules,v.validation_error_message,v.max_attempts,v.sort_order,true
from crm.automation_choices c
join crm.automation_definitions a on a.id=c.automation_id and a.code='default_customer_entry'
cross join (values
 ('finance','finance_name','الاسم',E'برجاء إدخال بيانات التمويل 👇\nالاسم','text','customer_name','{"minLength":2,"maxLength":120}'::jsonb,'برجاء إدخال الاسم بصورة صحيحة.',3,10),
 ('finance','finance_car','السيارة','السيارة','text','car_name','{"minLength":1,"maxLength":120}'::jsonb,'برجاء إدخال اسم السيارة.',3,20),
 ('finance','finance_phone','رقم الجوال','رقم الجوال','phone','phone','{"country":"SA","normalize":true,"deduplicate":true}'::jsonb,'رقم الجوال غير صحيح. برجاء إدخال رقم سعودي صحيح.',null,30)
) v(choice_code,step_code,name,prompt,step_type,customer_field_key,validation_rules,validation_error_message,max_attempts,sort_order)
where c.choice_code=v.choice_code;

insert into core.schema_migrations(version)
values('crm-automation-flow-rebuild-v1.18.0')
on conflict(version) do nothing;

commit;
`;


const CRM_KPI_PERMISSIONS_SOLD_QUANTITY_20260728_SQL = String.raw`
begin;

alter table crm.leads
  add column if not exists sold_quantity integer;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'crm_leads_sold_quantity_positive'
      and conrelid = 'crm.leads'::regclass
  ) then
    alter table crm.leads
      add constraint crm_leads_sold_quantity_positive
      check (sold_quantity is null or sold_quantity >= 1);
  end if;
end $$;

create table if not exists crm.kpi_section_permissions (
  section_code text not null check (section_code in ('speed','efficiency')),
  user_id uuid not null references core.users(id) on delete cascade,
  created_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (section_code,user_id)
);

create index if not exists crm_kpi_section_permissions_user_idx
  on crm.kpi_section_permissions(user_id,section_code);

insert into core.schema_migrations(version)
values('crm-kpi-permissions-sold-quantity-20260728')
on conflict(version) do nothing;

commit;
`;

const CRM_ONLY_SOLD_CLOSES_REQUEST_20260802_SQL = String.raw`
begin;

alter table crm.crm_runtime_settings
  alter column closed_statuses set default '{"cash":["تم البيع"],"finance":["تم البيع"],"service":["تم الانتهاء"]}'::jsonb;

update crm.crm_runtime_settings
set closed_statuses=jsonb_set(
      jsonb_set(coalesce(closed_statuses,'{}'::jsonb),'{cash}','["تم البيع"]'::jsonb,true),
      '{finance}','["تم البيع"]'::jsonb,true
    ),
    updated_at=now()
where id='default';

with candidates as (
  select distinct on (l.id)
    l.id as lead_id,
    r.id as request_id
  from crm.leads l
  join crm.service_requests r on r.lead_id=l.id
  where l.is_deleted=false
    and l.current_request_id is null
    and l.service_key in ('cash','finance')
    and trim(coalesce(l.status_label,''))='غير مؤهل'
    and r.request_state='closed'
    and trim(coalesce(r.status_label,''))='غير مؤهل'
    and not exists (
      select 1 from crm.service_requests open_request
      where open_request.lead_id=l.id and open_request.request_state='open'
    )
  order by l.id,r.opened_at desc,r.updated_at desc
), reopened as (
  update crm.service_requests r
  set request_state='open',closed_at=null,closed_by=null,closure_reason=null,updated_at=now()
  from candidates c
  where r.id=c.request_id
  returning r.id,r.lead_id,r.conversation_id
)
update crm.leads l
set current_request_id=reopened.id,updated_at=now()
from reopened
where l.id=reopened.lead_id;

update crm.conversations c
set service_request_id=r.id,classification_state='classified',closed_at=null,updated_at=now()
from crm.service_requests r
where r.conversation_id=c.id
  and r.request_state='open'
  and trim(coalesce(r.status_label,''))='غير مؤهل'
  and r.service_key in ('cash','finance');

insert into core.schema_migrations(version)
values('crm-only-sold-closes-request-20260802')
on conflict(version) do nothing;

commit;
`;

// Supersedes the old sold-only closure policy without replaying old migrations.
// Final statuses already saved by the normal sales workflow are reconciled only
// when both the active lead and its linked open request agree on the final status.
const CRM_FINAL_SALES_REQUEST_LIFECYCLE_20261129_SQL = String.raw`
begin;
alter table crm.crm_runtime_settings
  alter column closed_statuses set default '{"cash":["تم البيع","غير مؤهل"],"finance":["تم البيع","غير مؤهل"],"service":["تم الانتهاء"]}'::jsonb;
update crm.crm_runtime_settings set closed_statuses=jsonb_set(
  jsonb_set(coalesce(closed_statuses,'{}'::jsonb),'{cash}','["تم البيع","غير مؤهل"]'::jsonb,true),
  '{finance}','["تم البيع","غير مؤهل"]'::jsonb,true),updated_at=now()
where id='default';

with final_requests as (
  update crm.service_requests r set request_state='closed',closed_at=now(),
    closure_reason=r.status_label,
    metadata=coalesce(r.metadata,'{}'::jsonb)||jsonb_build_object(
      'finalStatusPolicyReconciled',true,'finalFollowUpAt',l.follow_up_at,
      'preReconciliationLeadUpdatedAt',l.updated_at),updated_at=now()
  from crm.leads l
  where l.current_request_id=r.id and l.id=r.lead_id and l.contact_id=r.contact_id
    and l.is_deleted=false and r.request_state='open'
    and r.service_key in ('cash','finance') and l.service_key=r.service_key
    and r.status_label in ('تم البيع','غير مؤهل') and l.status_label=r.status_label
  returning r.id,r.lead_id,r.closed_at
), detached_leads as (
  -- Detaching a request during schema maintenance is not customer activity.
  -- Keep the existing lead timestamp: the CRM database sorts by updated_at.
  update crm.leads l set current_request_id=null
  from final_requests r where l.id=r.lead_id and l.current_request_id=r.id
  returning l.id
)
update crm.conversations c set service_request_id=null,classification_state='closed',
  service_selection_sent_at=null,closed_at=r.closed_at,updated_at=now()
from final_requests r where c.service_request_id=r.id;

insert into core.schema_migrations(version) values('crm-final-sales-request-lifecycle-20261129') on conflict(version) do nothing;
commit;
`;

const CRM_SOLD_AT_20260803_SQL = String.raw`
begin;

alter table crm.leads
  add column if not exists sold_at timestamptz;

create index if not exists crm_leads_sold_at_idx
  on crm.leads(sold_at)
  where is_deleted=false and status_label='تم البيع';

insert into core.schema_migrations(version)
values('crm-sold-at-20260803')
on conflict(version) do nothing;

commit;
`;

const CRM_KPI_MANUAL_SALES_RESET_ALIGNMENT_20260803_SQL = String.raw`
begin;

do $$
declare
  latest_test_reset timestamptz;
begin
  if to_regclass('audit.activity_log') is not null
     and to_regclass('crm.kpi_evaluations') is not null then
    select max(created_at)
    into latest_test_reset
    from audit.activity_log
    where action='test_data_reset';

    if latest_test_reset is not null then
      delete from crm.kpi_evaluations
      where updated_at < latest_test_reset;
    end if;
  end if;
end $$;

insert into core.schema_migrations(version)
values('crm-kpi-manual-sales-reset-alignment-20260803')
on conflict(version) do nothing;

commit;
`;

const CRM_DASHBOARD_STATUS_VISIBILITY_20260802_SQL = String.raw`
begin;

alter table crm.dashboard_statuses
  add column if not exists show_on_dashboard boolean not null default true;

update crm.dashboard_statuses
set show_on_dashboard=false,updated_at=now()
where department_code in ('cash','finance')
  and trim(coalesce(value,label,''))='تم البيع';

insert into core.schema_migrations(version)
values('crm-dashboard-status-visibility-20260802')
on conflict(version) do nothing;

commit;
`;

const CRM_REPORT_INDICATORS_ALIGNMENT_20260805_SQL = String.raw`
begin;

alter table crm.report_quality_settings add column if not exists qualified_statuses text[] not null default array['مؤهل'];
alter table crm.report_quality_settings add column if not exists total_mode text not null default 'all';
alter table crm.report_quality_settings add column if not exists total_statuses text[] not null default '{}';
alter table crm.report_quality_settings add column if not exists not_contacted_statuses text[] not null default array['عميل جديد'];
alter table crm.report_quality_settings add column if not exists summary_cards text[] not null default array['marketing','total','notContacted','waste','qualified','potential','sold','sales'];
alter table crm.report_quality_settings add column if not exists summary_cards_version integer not null default 2;

with sales_statuses as (
  select trim(value) as value,min(sort_order)::int as sort_order
  from crm.dashboard_statuses
  where is_active=true
    and department_code in ('cash','finance')
    and nullif(trim(value),'') is not null
  group by trim(value)
), qualified as (
  select value,sort_order
  from sales_statuses
  where value not in ('عميل جديد','لم يتم الرد','غير مؤهل','تم الاتصال','تم الرد','تم البيع','تم الانتهاء','تم الإنتهاء','جاري العمل')
), marketing_numerator as (
  select value,sort_order from qualified
  union all
  select 'تم البيع',100000
  where exists(select 1 from sales_statuses where value='تم البيع')
), marketing_denominator as (
  select value,sort_order
  from sales_statuses
  where value not in ('عميل جديد','لم يتم الرد')
)
update crm.report_quality_settings
set total_mode='all',
    total_statuses=array[]::text[],
    not_contacted_statuses=array['عميل جديد'],
    qualified_statuses=coalesce((select array_agg(value order by sort_order,value) from qualified),array['مؤهل']::text[]),
    marketing_numerator_statuses=coalesce((select array_agg(value order by sort_order,value) from marketing_numerator),array['مؤهل','تم البيع']::text[]),
    marketing_denominator_mode='statuses',
    marketing_denominator_statuses=coalesce((select array_agg(value order by sort_order,value) from marketing_denominator),array['غير مؤهل','مؤهل','تم البيع']::text[]),
    sales_numerator_statuses=array['تم البيع'],
    sales_denominator_mode='statuses',
    sales_denominator_statuses=coalesce((select array_agg(value order by sort_order,value) from sales_statuses),array['عميل جديد','لم يتم الرد','غير مؤهل','مؤهل','تم البيع']::text[]),
    summary_cards=array['marketing','total','notContacted','potential','waste','qualified','sold','sales'],
    summary_cards_version=2,
    updated_at=now()
where id='default';

insert into core.schema_migrations(version)
values('crm-report-indicators-settings-20260805')
on conflict(version) do nothing;

commit;
`;


const CRM_SALES_HISTORY_20260806_SQL = String.raw`
create table if not exists crm.sales_transactions (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references crm.leads(id) on delete cascade,
  source_type text not null default 'manual',
  source_reference text,
  sale_at timestamptz not null,
  quantity integer not null default 1 check (quantity >= 1),
  total_amount numeric(14,2) not null default 0 check (total_amount >= 0),
  assigned_to uuid references core.users(id),
  assigned_name text,
  department_code text,
  branch_code text,
  source_code text,
  source_name text,
  car_name text,
  car_category text,
  created_by uuid references core.users(id),
  updated_by uuid references core.users(id),
  metadata jsonb not null default '{}'::jsonb,
  is_cancelled boolean not null default false,
  cancelled_at timestamptz,
  cancelled_by uuid references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists crm_sales_transactions_source_reference_unique
  on crm.sales_transactions(source_type,source_reference)
  where source_reference is not null;
create index if not exists crm_sales_transactions_lead_date_idx
  on crm.sales_transactions(lead_id,sale_at desc)
  where is_cancelled=false;
create index if not exists crm_sales_transactions_report_idx
  on crm.sales_transactions(department_code,branch_code,assigned_to,sale_at desc)
  where is_cancelled=false;

insert into crm.sales_transactions(
  lead_id,source_type,source_reference,sale_at,quantity,total_amount,
  assigned_to,assigned_name,department_code,branch_code,source_code,source_name,
  car_name,car_category,created_by,updated_by,metadata
)
select
  l.id,'legacy_backfill','lead:'||l.id::text,
  coalesce(l.sold_at,l.updated_at,l.created_at),greatest(coalesce(l.sold_quantity,1),1),0,
  l.assigned_to,l.responsible_name_snapshot,l.department_code,l.branch_code,l.source_code,l.source_name,
  l.car_name,l.car_category,l.created_by,l.updated_by,
  jsonb_build_object('backfilledAt',now(),'reason','initial_sales_history_migration')
from crm.leads l
where l.is_deleted=false
  and l.status_label='تم البيع'
  and not exists(
    select 1 from integrations.erpnext_sales_orders so
    where so.crm_lead_id=l.id and coalesce(so.is_cancelled,false)=false
  )
  and not exists(
    select 1 from crm.sales_transactions st
    where st.lead_id=l.id and coalesce(st.is_cancelled,false)=false
  );

insert into core.schema_migrations(version)
values('crm-sales-history-20260806')
on conflict(version) do nothing;
`;

const CRM_PHONE_OPTIONAL_20260820_SQL = String.raw`
update crm.customer_field_definitions
set is_required=false,updated_at=now()
where field_key='phone' and is_required=true;

insert into core.schema_migrations(version)
values('crm-phone-optional-20260820')
on conflict(version) do nothing;
`;

const CRM_SALES_ORDER_ACTUAL_TIME_20260817_SQL = String.raw`
begin;

create temporary table _crm_sale_time_affected_leads (
  lead_id uuid primary key
) on commit drop;

with corrected as (
  update crm.sales_transactions st
  set
    sale_at=(
      (st.sale_at at time zone 'Asia/Riyadh')::date
      + (st.created_at at time zone 'Asia/Riyadh')::time
    ) at time zone 'Asia/Riyadh',
    metadata=coalesce(st.metadata,'{}'::jsonb)||jsonb_build_object(
      'soldTimeCorrectedAt',now(),
      'soldTimeCorrectionReason','replace_default_midnight_or_noon_with_sales_order_entry_time',
      'previousSaleAt',st.sale_at
    ),
    updated_at=now()
  from integrations.erpnext_sales_orders so
  where so.sales_order_no=st.source_reference
    and st.source_type in ('erpnext_sales_order','crm_contact_sales_order','erp_reconciliation')
    and coalesce(st.is_cancelled,false)=false
    and (st.sale_at at time zone 'Asia/Riyadh')::time in (time '00:00:00',time '12:00:00')
  returning st.lead_id
)
insert into _crm_sale_time_affected_leads(lead_id)
select distinct lead_id
from corrected
where lead_id is not null
on conflict(lead_id) do nothing;

with sales_summary as (
  select
    st.lead_id,
    coalesce(sum(greatest(coalesce(st.quantity,1),1)),0)::int as sold_quantity,
    max(st.sale_at) as sold_at
  from crm.sales_transactions st
  join _crm_sale_time_affected_leads a on a.lead_id=st.lead_id
  where coalesce(st.is_cancelled,false)=false
  group by st.lead_id
)
update crm.leads l
set
  sold_quantity=s.sold_quantity,
  sold_at=s.sold_at
from sales_summary s
where l.id=s.lead_id
  and (
    l.sold_quantity is distinct from s.sold_quantity
    or l.sold_at is distinct from s.sold_at
  );

insert into core.schema_migrations(version)
values('crm-sales-order-actual-time-20260817')
on conflict(version) do nothing;

commit;

`;

const CRM_TRACKING_FINAL_DELIVERY_WELCOME_20260822_SQL = String.raw`
begin;

alter table crm.crm_runtime_settings
  add column if not exists tracking_final_delivery_welcome_enabled boolean not null default false;

insert into core.schema_migrations(version)
values('crm-tracking-final-delivery-welcome-20260822')
on conflict(version) do nothing;

commit;
`;

const CRM_PERCENTAGE_DISTRIBUTION_20260901_SQL = String.raw`
begin;

alter table crm.assignment_rule_members
  add column if not exists allocation_percentage numeric(5,2) not null default 0;

alter table crm.assignment_rule_members
  add column if not exists weighted_assignment_count integer not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname='crm_assignment_rule_members_percentage_range'
      and conrelid='crm.assignment_rule_members'::regclass
  ) then
    alter table crm.assignment_rule_members
      add constraint crm_assignment_rule_members_percentage_range
      check (allocation_percentage >= 0 and allocation_percentage <= 100);
  end if;
end $$;

insert into core.schema_migrations(version)
values('crm-percentage-distribution-20260901')
on conflict(version) do nothing;

commit;
`;

const CRM_MERSAL_USER_LINK_20260918_SQL = String.raw`
begin;

alter table crm.integration_endpoints
  add column if not exists mersal_token text;

insert into core.schema_migrations(version)
values('crm-mersal-user-link-20260918')
on conflict(version) do nothing;

commit;
`;

const CRM_INBOX_AGENT_MARKETING_ALERTS_20261201_SQL = String.raw`
begin;

create table if not exists crm.inbox_agent_marketing_settings (
  id text primary key,
  marketing_inquiry_alert_enabled boolean not null default false,
  marketing_inquiry_first_minutes integer not null default 10,
  marketing_inquiry_first_phone text,
  marketing_inquiry_second_minutes integer not null default 20,
  marketing_inquiry_second_phone text,
  marketing_inquiry_template_id uuid,
  marketing_inquiry_started_at timestamptz,
  marketing_review_alert_enabled boolean not null default false,
  marketing_review_first_minutes integer not null default 30,
  marketing_review_first_phone text,
  marketing_review_second_minutes integer not null default 60,
  marketing_review_second_phone text,
  marketing_review_template_id uuid,
  marketing_review_started_at timestamptz,
  updated_by uuid references core.users(id),
  updated_at timestamptz not null default now()
);

insert into crm.inbox_agent_marketing_settings(id) values('default') on conflict(id) do nothing;

create table if not exists crm.inbox_agent_marketing_alerts (
  id uuid primary key default gen_random_uuid(),
  alert_kind text not null check(alert_kind in ('inquiry','review')),
  source_id uuid not null,
  item_id uuid not null,
  anchor_at timestamptz not null,
  stage integer not null check(stage in (1,2)),
  phone text,
  task_label text,
  executor_name text,
  message_text text,
  outbound_job_id uuid,
  status text not null default 'queued' check(status in ('queued','sent','failed')),
  error_message text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  processed_at timestamptz,
  unique(alert_kind,source_id,anchor_at,stage)
);
create index if not exists crm_inbox_agent_marketing_alerts_status_idx on crm.inbox_agent_marketing_alerts(status,created_at);

insert into core.schema_migrations(version) values('crm-inbox-agent-marketing-alerts-20261201') on conflict(version) do nothing;

commit;
`;

export async function ensureCrmSchema() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      const sql = getSql();
      await sql`
        create table if not exists core.schema_migrations (
          version text primary key,
          applied_at timestamptz not null default now()
        )
      `;
      const [baseMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-v1.3'
      `;
      if (!baseMigration) await runSqlScript(CRM_SCHEMA_SQL);
      const [mersalUserLinkMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-mersal-user-link-20260918'
      `;
      if (!mersalUserLinkMigration) await runSqlScript(CRM_MERSAL_USER_LINK_20260918_SQL);
      const [settingsMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'platform-settings-v1.5'
      `;
      if (!settingsMigration) await runSqlScript(CRM_SETTINGS_V15_SQL);
      const [customerFieldsMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-customer-fields-v1.6'
      `;
      if (!customerFieldsMigration) await runSqlScript(CRM_CUSTOMER_FIELDS_V16_SQL);
      const [referenceV17Migration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-reference-v27-v1.7'
      `;
      if (!referenceV17Migration) await runSqlScript(CRM_REFERENCE_V17_SQL);
      const [automationV19Migration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-entry-distribution-v1.9.2'
      `;
      if (!automationV19Migration) await runSqlScript(CRM_AUTOMATION_CORE_V19_SQL);
      const [inboundDirectionFix] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-inbound-direction-v1.11.7'
      `;
      if (!inboundDirectionFix) await runSqlScript(CRM_INBOUND_DIRECTION_FIX_V1117_SQL);
      const [completedWorkflowMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-completed-workflow-v1.15.5'
      `;
      if (!completedWorkflowMigration) await runSqlScript(CRM_COMPLETED_WORKFLOW_V1155_SQL);
      const [closedNotQualifiedMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-closed-not-qualified-v1.17.2'
      `;
      if (!closedNotQualifiedMigration) await runSqlScript(CRM_CLOSED_NOT_QUALIFIED_V1172_SQL);
      const [facebookIdentityAutoTemplateMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-facebook-identity-auto-template-v1.17.3'
      `;
      if (!facebookIdentityAutoTemplateMigration) await runSqlScript(CRM_FACEBOOK_IDENTITY_AUTO_TEMPLATE_V1173_SQL);
      const [automationFlowRebuildMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-automation-flow-rebuild-v1.18.0'
      `;
      if (!automationFlowRebuildMigration) await runSqlScript(CRM_AUTOMATION_FLOW_REBUILD_V1180_SQL);
      const [kpiPermissionsSoldQuantityMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-kpi-permissions-sold-quantity-20260728'
      `;
      if (!kpiPermissionsSoldQuantityMigration) await runSqlScript(CRM_KPI_PERMISSIONS_SOLD_QUANTITY_20260728_SQL);
      const [onlySoldClosesRequestMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-only-sold-closes-request-20260802'
      `;
      if (!onlySoldClosesRequestMigration) await runSqlScript(CRM_ONLY_SOLD_CLOSES_REQUEST_20260802_SQL);
      const [dashboardStatusVisibilityMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-dashboard-status-visibility-20260802'
      `;
      if (!dashboardStatusVisibilityMigration) await runSqlScript(CRM_DASHBOARD_STATUS_VISIBILITY_20260802_SQL);
      const [soldAtMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-sold-at-20260803'
      `;
      if (!soldAtMigration) await runSqlScript(CRM_SOLD_AT_20260803_SQL);
      const [kpiManualSalesResetAlignmentMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-kpi-manual-sales-reset-alignment-20260803'
      `;
      if (!kpiManualSalesResetAlignmentMigration) await runSqlScript(CRM_KPI_MANUAL_SALES_RESET_ALIGNMENT_20260803_SQL);
      const [reportIndicatorsAlignmentMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-report-indicators-settings-20260805'
      `;
      if (!reportIndicatorsAlignmentMigration) await runSqlScript(CRM_REPORT_INDICATORS_ALIGNMENT_20260805_SQL);
      const [salesHistoryMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-sales-history-20260806'
      `;
      if (!salesHistoryMigration) await runSqlScript(CRM_SALES_HISTORY_20260806_SQL);
      const [salesOrderActualTimeMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-sales-order-actual-time-20260817'
      `;
      if (!salesOrderActualTimeMigration) await runSqlScript(CRM_SALES_ORDER_ACTUAL_TIME_20260817_SQL);
      const [phoneOptionalMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-phone-optional-20260820'
      `;
      if (!phoneOptionalMigration) await runSqlScript(CRM_PHONE_OPTIONAL_20260820_SQL);
      const [trackingFinalDeliveryWelcomeMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-tracking-final-delivery-welcome-20260822'
      `;
      if (!trackingFinalDeliveryWelcomeMigration) await runSqlScript(CRM_TRACKING_FINAL_DELIVERY_WELCOME_20260822_SQL);
      const [percentageDistributionMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-percentage-distribution-20260901'
      `;
      if (!percentageDistributionMigration) await runSqlScript(CRM_PERCENTAGE_DISTRIBUTION_20260901_SQL);
      const [finalSalesLifecycleMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-final-sales-request-lifecycle-20261129'
      `;
      if (!finalSalesLifecycleMigration) await runSqlScript(CRM_FINAL_SALES_REQUEST_LIFECYCLE_20261129_SQL);
      const [inboxAgentMarketingAlertsMigration] = await sql<{ version: string }[]>`
        select version from core.schema_migrations where version = 'crm-inbox-agent-marketing-alerts-20261201'
      `;
      if (!inboxAgentMarketingAlertsMigration) await runSqlScript(CRM_INBOX_AGENT_MARKETING_ALERTS_20261201_SQL);


      // Keep the dedicated Website source/branch/user available for confirmed online
      // checkout Sales Orders. Public cash-register / QR registrations are distributed
      // independently across real cash-sales representatives and their CRM branches.
      await sql`
        insert into crm.sources(code,name,sort_order,is_active)
        values('website','Website',105,true)
        on conflict(code) do update set name='Website',sort_order=105,is_active=true
      `;
      await sql`
        insert into core.sources(code,name,sort_order,is_active,system_codes,delivery_route,allow_free_text,report_group,updated_at)
        values('website','Website',105,true,array['crm','marketing'],'whatsapp',false,'direct',now())
        on conflict(code) do update set
          name='Website',sort_order=105,is_active=true,system_codes=array['crm','marketing'],
          delivery_route='whatsapp',allow_free_text=false,report_group='direct',updated_at=now()
      `;
      await sql`
        insert into core.branches(code,name,sort_order,is_active,updated_at)
        values('website','الموقع الإلكتروني',45,true,now())
        on conflict(code) do update set
          name='الموقع الإلكتروني',sort_order=45,is_active=true,updated_at=now()
      `;
      await sql`
        insert into core.users(employee_no,full_name,is_active,can_receive_leads,can_receive_tasks,must_change_password,updated_at)
        values('SYSTEM-WEBSITE','Website',true,false,false,false,now())
        on conflict(employee_no) do update set
          full_name='Website',is_active=true,can_receive_leads=false,can_receive_tasks=false,
          must_change_password=false,updated_at=now()
      `;
      await sql`
        insert into core.user_departments(user_id,department_id,is_primary)
        select u.id,d.id,true
        from core.users u
        join core.departments d on d.code='cash_sales' and d.is_active=true
        where u.employee_no='SYSTEM-WEBSITE'
        on conflict(user_id,department_id) do update set is_primary=true
      `;
      await sql`
        insert into core.user_branches(user_id,branch_id,is_primary)
        select u.id,b.id,true
        from core.users u
        join core.branches b on b.code='website' and b.is_active=true
        where u.employee_no='SYSTEM-WEBSITE'
        on conflict(user_id,branch_id) do update set is_primary=true
      `;
    })().catch((error) => {
      schemaPromise = null;
      throw error;
    });
  }
  await schemaPromise;
}
