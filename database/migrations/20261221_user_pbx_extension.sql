-- PBX (switchboard) extension linked to a platform user. Also applied automatically by the access-control bootstrap.
alter table core.users add column if not exists pbx_extension text;
create unique index if not exists core_users_pbx_extension_unique on core.users(pbx_extension) where pbx_extension is not null;
