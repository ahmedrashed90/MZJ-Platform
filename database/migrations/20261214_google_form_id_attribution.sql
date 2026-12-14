-- Website-routed Google Ads leads: the ad's tracking template passes the numeric
-- Google campaign ID (utm_campaign={campaignid}) and ad ID (utm_content={creative})
-- through the website to the MZJ form. Such an MZJ-form event WITHOUT a tracking ref
-- is matched by exact IDs against the verified Google catalog, exactly like a sheet
-- event. Nothing is inferred from names; a missing ID or catalog row stays unresolved.
-- View only: no customer, request, event or catalog row is modified.
BEGIN;
SET LOCAL lock_timeout = '10s';
CREATE OR REPLACE VIEW marketing.ad_tracking_resolved AS
SELECT e.*,coalesce(c.n,0) AS match_count,
  CASE WHEN c.n=1 THEN c.account_id ELSE '' END AS verified_account_id,
  CASE WHEN c.n=1 THEN c.campaign_id ELSE '' END AS verified_campaign_id,
  CASE WHEN c.n=1 THEN c.campaign_name ELSE '' END AS verified_campaign_name,
  CASE WHEN c.n=1 THEN c.group_id ELSE '' END AS verified_group_id,
  CASE WHEN c.n=1 THEN c.group_name ELSE '' END AS verified_group_name,
  CASE WHEN c.n=1 THEN c.ad_id ELSE '' END AS verified_ad_id,
  CASE WHEN c.n=1 THEN c.ad_name ELSE '' END AS verified_ad_name,
  CASE WHEN c.n=1 THEN c.creative_id ELSE '' END AS verified_creative_id,
  CASE WHEN c.n>1 THEN 'ambiguous' WHEN c.n=1 AND c.ad_id<>'' THEN 'ad'
       WHEN c.n=1 AND c.group_id<>'' THEN 'group' WHEN c.n=1 THEN 'campaign' ELSE 'unresolved' END AS attribution_status
FROM marketing.ad_tracking_events e
LEFT JOIN marketing.ad_tracking_form_links f ON f.ref::text=e.tracking_ref AND f.provider=e.provider AND f.form_id::text=e.form_id
LEFT JOIN LATERAL (
  SELECT count(*)::int AS n,min(a.account_id) AS account_id,min(a.campaign_id) AS campaign_id,
    min(a.campaign_name) AS campaign_name,min(a.group_id) AS group_id,min(a.group_name) AS group_name,
    min(a.ad_id) AS ad_id,min(a.ad_name) AS ad_name,min(a.creative_id) AS creative_id
  FROM marketing.ad_tracking_catalog a
  WHERE a.provider=e.provider AND (
    (e.intake='mzj_form' AND f.ref IS NOT NULL AND a.ad_id<>'' AND (
      EXISTS(SELECT 1 FROM marketing.ad_tracking_form_destinations d WHERE d.ref=f.ref::text AND (d.provider,d.account_id,d.campaign_id,d.group_id,d.ad_id)=(a.provider,a.account_id,a.campaign_id,a.group_id,a.ad_id)) OR (f.manual_ad_id<>'' AND a.account_id=f.manual_account_id AND a.campaign_id=f.manual_campaign_id AND a.group_id=f.manual_group_id AND a.ad_id=f.manual_ad_id)
    )) OR
    ((e.intake='sheet' OR (e.intake='mzj_form' AND f.ref IS NULL AND e.provider='google' AND e.campaign_id<>'')) AND (e.account_id='' OR a.account_id=e.account_id)
      AND (e.campaign_id='' OR a.campaign_id=e.campaign_id)
      AND (e.group_id='' OR a.group_id=e.group_id)
      AND ((e.ad_id<>'' AND a.ad_id=e.ad_id) OR
        (e.ad_id='' AND e.group_id<>'' AND a.ad_id='' AND a.group_id=e.group_id) OR
        (e.ad_id='' AND e.group_id='' AND e.campaign_id<>'' AND a.group_id='' AND a.ad_id='')))
  )
) c ON true;
COMMIT;
