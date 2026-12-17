-- Move only saved REPORT aliases. No customer, request, status, sale, ad or tracking change.
-- Transactional, idempotent, refuses ambiguous/missing Google identities rather than guessing.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE marketing.report_campaign_merges, marketing.report_campaign_merge_members IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE marketing.report_campaign_crm_links IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE
  old_count integer;
  matches integer;
  google_account text;
  google_campaign text;
  google_merge uuid;
  moved integer;
BEGIN
  SELECT count(*) INTO old_count FROM marketing.report_campaign_crm_links
    WHERE provider='website' AND account_id='crm' AND campaign_id='website' AND merge_id IS NULL;
  IF old_count=0 THEN RAISE NOTICE 'Website aliases already moved or none exist.'; RETURN; END IF;
  SELECT count(*), min(account_id), min(campaign_id) INTO matches, google_account, google_campaign
    FROM (SELECT DISTINCT account_id,campaign_id FROM marketing.ad_tracking_catalog
          WHERE provider='google' AND btrim(campaign_name) IN ('حمله تسجيل ليدز مباشر من الموقع 11-2026','حمله تسجيل ليدز مباشر من الموقع 2026-11')
            AND account_id<>'' AND campaign_id<>'') AS candidates;
  IF matches<>1 THEN RAISE EXCEPTION 'Expected exactly one verified Google Ads website campaign; found %. No changes made.', matches; END IF;
  SELECT merge_id INTO google_merge FROM marketing.report_campaign_merge_members
    WHERE provider='google' AND account_id=google_account AND campaign_id=google_campaign;
  UPDATE marketing.report_campaign_crm_links
    SET provider='google', account_id=google_account, campaign_id=google_campaign, merge_id=google_merge
    WHERE provider='website' AND account_id='crm' AND campaign_id='website' AND merge_id IS NULL;
  GET DIAGNOSTICS moved = ROW_COUNT;
  IF moved<>old_count THEN RAISE EXCEPTION 'Alias count changed; rolling back.'; END IF;
  RAISE NOTICE 'Moved % report-only alias(es) to Google Ads campaign %.', moved, google_campaign;
END $$;
COMMIT;
