-- Reporting-only schema change. No CRM or tracking writes. Existing groups and aliases stay intact.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE marketing.report_campaign_merges, marketing.report_campaign_merge_members IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE marketing.report_campaign_merges ADD COLUMN IF NOT EXISTS plan_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS report_campaign_merge_plan_unique ON marketing.report_campaign_merges(plan_id) WHERE plan_id IS NOT NULL;
-- Preserve the separate full-identity unique index referenced by the CRM alias foreign key.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='marketing.report_campaign_merge_members'::regclass AND contype='p' AND pg_get_constraintdef(oid)='PRIMARY KEY (merge_id, provider, account_id, campaign_id)') THEN
    ALTER TABLE marketing.report_campaign_merge_members DROP CONSTRAINT IF EXISTS report_campaign_merge_members_pkey;
    ALTER TABLE marketing.report_campaign_merge_members ADD CONSTRAINT report_campaign_merge_members_pkey PRIMARY KEY(merge_id,provider,account_id,campaign_id);
  END IF;
END; $$;
COMMIT;
