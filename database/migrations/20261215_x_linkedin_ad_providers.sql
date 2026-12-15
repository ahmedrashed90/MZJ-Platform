-- Allow X and LinkedIn Ads as advertising-catalog providers (preparation link + report merge).
-- Idempotent: every CHECK that lists the four current providers is replaced by the six-provider list.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT n.nspname AS schema_name, c.relname AS table_name, k.conname, pg_get_constraintdef(k.oid) AS def
    FROM pg_constraint k
    JOIN pg_class c ON c.oid = k.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE k.contype = 'c' AND n.nspname = 'marketing'
      AND pg_get_constraintdef(k.oid) ~ 'provider'
      AND pg_get_constraintdef(k.oid) ~ '''meta''' AND pg_get_constraintdef(k.oid) ~ '''snapchat'''
      AND pg_get_constraintdef(k.oid) ~ '''google'''
      AND pg_get_constraintdef(k.oid) !~ '''linkedin'''
  LOOP
    EXECUTE format('ALTER TABLE %I.%I DROP CONSTRAINT %I', r.schema_name, r.table_name, r.conname);
    EXECUTE format('ALTER TABLE %I.%I ADD CONSTRAINT %I CHECK (provider IN (''meta'',''tiktok'',''snapchat'',''google'',''x'',''linkedin''))',
      r.schema_name, r.table_name, r.conname);
  END LOOP;
END $$;
