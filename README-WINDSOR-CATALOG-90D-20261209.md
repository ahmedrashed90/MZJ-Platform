# Snapchat Windsor 90-day catalog discovery (2026-12-09)

Base: the deployed Ad-Tracking-Auto-Sync full source.

## Deployment

1. Run `database/migrations/20261209_windsor_catalog_90d.sql` once on the primary Neon database. It only adds status/timestamp/count columns to the existing marketing sync-state table. It does not change CRM data, tracking events, catalog data, previous activation, or report snapshots.
2. Deploy this full source as usual. No change to existing `CRON_SECRET`, Windsor credentials, worker, sheet, or Vercel schedule is needed. The existing Snapchat 15/45-minute UTC schedule (same minute in Riyadh) handles both tasks. No extra scheduled function invocation is added.
3. The first eligible scheduled cycle after deployment and the migration runs the broad discovery. A successful broad read is repeated on a later Riyadh calendar day; a partial/failed attempt is retried after at least two hours, on the next eligible half-hour cycle. The broad task is deferred if the normal cycle has used its time budget. It has a separate status from normal reporting.

## Scope

- The last-30-day campaign metrics snapshot and current-period identity sync continue every 30 minutes, unchanged. Other platforms are unchanged. The normal view still uses its existing cache and selected period.
- For the 90-day discovery, use a single existing tested nine-field hierarchy request (account, campaign, group, ad IDs/names, Native Leads, Spend). Discard the metrics; do not include them in any overview/report. The range includes the current Riyadh date.
- Add only missing exact identity rows to the existing catalog. Never overwrite names, creative/destination metadata, or refreshed_at on existing rows during the broad scan. Reject ambiguous parents in the wide response or conflicts with the known catalog. The regular current-period sync retains its prior upsert behavior. Old identities are not deleted.
- No customer, request, sale, distribution, or attribution event is created, replayed or edited. The existing resolved view may resolve already-captured forward-only events when a matching identity becomes available.
- Windsor may omit inactive/undelivered entities or restrict available history. Counts describe the actual wide response after verification, not all ads in the account or the number newly inserted. No claim of full account coverage. TikTok missing lead IDs and Google Performance Max asset groups remain separate issues.
- With the migration missing, the 30-day scheduled task still records its own outcome; the new wide task reports `unavailable`. The migration is required for daily state and retry tracking.

## Read-only verification after the next eligible scheduled Snapchat cycle

```sql
SELECT provider, catalog_status, catalog_at, overview_at,
       campaign_count, group_count, ad_count,
       wide_catalog_status, wide_last_attempt_at, wide_catalog_at,
       wide_campaign_count, wide_group_count, wide_ad_count
FROM marketing.ad_tracking_sync_state
WHERE provider = 'snapchat';
```

Use Vercel runtime log `Ad tracking automatic sync` to inspect the independent `wide` result (`success`, `partial`, `skipped`, or `unavailable`). No manual campaign update or test lead is necessary to verify discovery.

## Validation

All 220 repository script checks preceding `tsc -b` passed (resumed after the first run reached test 158). Updated tests exercise 90-day range, nine-field limit, metric isolation, daily gating and failure retry, parent conflicts, and additive-only SQL; other existing assertions remain. These use mocks/static checks, not live Windsor or Neon. Full dependency-based TypeScript/Vite build and production schedule were not run here. Verify Vercel build and actual first wide sync after deployment.
