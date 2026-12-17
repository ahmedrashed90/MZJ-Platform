-- Opt-in per-user login policy. The runtime applies the same idempotent DDL.
-- Existing users remain on the original 12-hour session policy.
alter table core.users add column if not exists persistent_login boolean not null default false;
