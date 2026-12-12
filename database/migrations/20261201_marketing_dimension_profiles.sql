begin;
set local lock_timeout = '3s';
set local statement_timeout = '12s';
alter table marketing.production_dimensions alter column width drop not null;
alter table marketing.production_dimensions alter column height drop not null;
alter table marketing.production_dimensions add column if not exists media_type text check(media_type in ('image','video'));
alter table marketing.production_dimensions add column if not exists aspect_ratio text check(aspect_ratio in ('4:5','9:16','1:1','16:9'));
alter table marketing.production_dimensions add column if not exists orientation text check(orientation in ('vertical','horizontal','square'));
alter table marketing.production_dimensions add column if not exists platform_codes jsonb not null default '[]'::jsonb;
alter table marketing.production_dimensions drop constraint if exists production_dimensions_width_height_key;
create unique index if not exists production_dimensions_profile_uq on marketing.production_dimensions
  ((coalesce(media_type,'')),(coalesce(aspect_ratio,'')),(coalesce(width,0)),(coalesce(height,0)));
update marketing.production_dimensions set
  aspect_ratio=case when width*5=height*4 then '4:5' when width*16=height*9 then '9:16' when width=height then '1:1' when width*9=height*16 then '16:9' end,
  orientation=case when width=height then 'square' when height>width then 'vertical' else 'horizontal' end
where aspect_ratio is null and width is not null and height is not null;
update marketing.schema_state set version=greatest(version,5),updated_at=now() where id=1;
commit;
