-- RUN ONLY after deploying both the updated application and Worker.
-- Records one immutable start timestamp; never resets or replays customer data.
BEGIN;
UPDATE marketing.ad_tracking_config SET activated_at=date_trunc('milliseconds',now()) WHERE singleton=true AND activated_at IS NULL;
SELECT activated_at, to_char(activated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS worker_start_at FROM marketing.ad_tracking_config WHERE singleton=true;
COMMIT;
