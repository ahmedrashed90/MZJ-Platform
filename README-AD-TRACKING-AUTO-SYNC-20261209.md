# Advertising catalog automatic synchronization and campaign-list cache

Base: MZJ-Platform-Full-20261209-Snapchat-Windsor-Direct.zip.

## Installation (production database and deployment)
1. Run `database/migrations/20261209_ad_tracking_auto_sync.sql` once on the primary database before deployment. It creates only a separate marketing sync-state/cache table. It does not alter any CRM table, tracking event, activation timestamp, existing form link or sheet/worker setting.
2. Deploy the entire source ZIP normally. Existing CRON_SECRET must be set in the Vercel production environment; do not disclose it. The connected advertising credentials remain the existing ones.
3. Vercel registers the four new authenticated cron paths on a production deployment. Check the existing plan supports sub-daily cron scheduling (the previous project already uses minute-level schedules).
4. The scheduler is enabled by default. Set AD_TRACKING_AUTO_SYNC_ENABLED=false only if automatic sync must be paused; manual campaign reads remain available.
5. Each connected provider is attempted twice per hour, staggered (UTC and Riyadh have the same minute positions): Meta 00/30, TikTok 05/35, Google Ads 10/40, Snapchat 15/45. It uses the existing advertising connections, not the organic publishing endpoints. With all four connected this is 192 scheduled invocations per day. Provider API usage is additional.

## Behavior
- Meta, TikTok and Google read account-level campaigns, groups and ads without report/date filters. Snapchat uses its existing Windsor connection and three parallel requests of no more than nine fields each for the default 30-day view; native Snapchat is a fallback only when Windsor is not configured. Windsor coverage and freshness depend on its subscription and available reporting period; it may omit undelivered entities. No provider mutation endpoints are used.
- Verified hierarchy is saved through the existing `syncTrackingCatalog` implementation. `marketing.ad_tracking_resolved` continues to resolve already-captured forward-only events dynamically when their exact IDs become available; no event or customer is replayed, edited, deleted, created or reassigned.
- The default last-30-days/all-accounts campaign list uses a persistent, connection-specific PostgreSQL snapshot from the same Riyadh day (max age two hours). Snapchat account selection for this range can use the all-account snapshot too. The first uncached request, explicit refresh and custom date ranges still require live reads. Non-Snap display metrics refresh when the scheduler has enough time, separately from identity discovery. Manual detail reads are unchanged. The UI shows snapshot and successful catalog sync times. Partial/failed reads retain the last valid snapshot and verified identities. No stale data from another connection is intentionally reused.
- Locks and duplicate-attempt guards prevent scheduled or default-list live reads from running concurrently for the same provider. API deadlines and rotating starting order bound work. Large, rate-limited or paginated accounts can be partial and may need additional cycles; a 30-minute schedule is not a promise of completeness or upstream real-time freshness. Current Google Performance Max still has campaign-level identity only; asset groups are not implemented here. TikTok leads with absent ad/group/campaign IDs are not inferred.

## Read-only verification
```sql
SELECT provider, catalog_status, last_attempt_at, catalog_at,
       overview_at, campaign_count, group_count, ad_count, error_count
FROM marketing.ad_tracking_sync_state
ORDER BY provider;
```

Inspect Vercel runtime logs for `Ad tracking automatic sync` (only counts/status, no secrets). No customer test or historical matching is necessary. Compare existing/new catalog IDs with a real newly arriving lead using the existing resolved view.

## Validation
All 220 repository script checks (the node scripts preceding tsc in the original build pipeline) passed, including the new automatic sync mock, old forward-only attribution, CRM filters, Google API, Windsor nine-field and direct-publishing tests. Existing test assertions were updated only for the relocated shared overview code and the new scoped deadline import; no tests disabled. Full dependency-based tsc/Vite build and production API/DB/cron execution were not verified locally. Use a Vercel build and live read-only checks before relying on the schedule.
