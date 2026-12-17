-- ONE-TIME, owner-approved estimate (Ahmed, 2026-12-15): every earlier Google form lead
-- that arrived through the website WITHOUT a campaign identifier is attributed to the
-- Google Ads campaign «حمله تسجيل ليدز مباشر من الموقع 11-2026».
-- Run AFTER 20261214_google_form_id_attribution.sql. Only marketing.ad_tracking_events rows
-- with provider=google, intake=mzj_form, no tracking ref and no campaign/ad id are updated
-- (no customer, request, status, sale or catalog change). Refuses unless exactly one verified
-- campaign matches. Idempotent: a second run updates nothing.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE marketing.ad_tracking_events IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE
  matches integer;
  g_account text;
  g_campaign text;
  g_name text;
  moved integer;
BEGIN
  SELECT count(*), min(account_id), min(campaign_id), min(campaign_name)
    INTO matches, g_account, g_campaign, g_name
  FROM (SELECT DISTINCT account_id,campaign_id,campaign_name FROM marketing.ad_tracking_catalog
        WHERE provider='google' AND btrim(campaign_name) IN ('حمله تسجيل ليدز مباشر من الموقع 11-2026','حمله تسجيل ليدز مباشر من الموقع 2026-11')
          AND account_id<>'' AND campaign_id<>'' AND group_id='' AND ad_id='') c;
  IF matches<>1 THEN RAISE EXCEPTION 'Expected exactly one verified Google Ads campaign row; found %. No changes made.', matches; END IF;
  UPDATE marketing.ad_tracking_events
     SET account_id=g_account, campaign_id=g_campaign, campaign_name=g_name
   WHERE provider='google' AND intake='mzj_form'
     AND coalesce(tracking_ref,'')='' AND campaign_id='' AND ad_id='' AND group_id='';
  GET DIAGNOSTICS moved = ROW_COUNT;
  RAISE NOTICE 'Attributed % earlier website Google lead event(s) to campaign % (%).', moved, g_campaign, g_name;
END $$;
COMMIT;
