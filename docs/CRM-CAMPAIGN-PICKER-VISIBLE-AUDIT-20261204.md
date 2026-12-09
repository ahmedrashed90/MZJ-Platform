# CRM representative campaign picker - visible list and read-only audit

## Changed application files

- `src/crm/components/CrmCampaignPerformance.tsx`
  - Replaces the clipped floating `<details>` dropdown with a permanently visible, in-flow campaign list.
  - Existing options API, campaign IDs, agent filter, reporting URL, PDF export, and sales calculations are unchanged.
  - Search is optional; all returned campaigns appear when the search field is empty.
  - Selection is limited to 30 campaigns without silently evicting earlier selections.
  - Changing the selection clears any stale previously generated report.
- `src/crm/components/CrmCampaignPerformance.css`
  - Scoped, responsive, scrollable, two-column campaign list; one column on narrow screens.
  - The picker is `position: static` rather than an absolutely positioned overlay that can be clipped by report-page containers.

## Data review only - NO database change

- `docs/audits/MZJ-Meta-Unlinked-CRM-Audit-SELECT-ONLY-20261204.sql`
  - Two SELECT queries to classify Meta events by the immutable campaign evidence present, and list CRM customer identifiers for human review.
  - A missing campaign ID in an event is not proof the customer came from one of the selected campaigns. This query intentionally does not automatically assign a campaign.
  - The result is not necessarily the same as the dashboard's source-only total because the report also checks campaign catalogue/account collisions and name ambiguity.
- `docs/audits/MZJ-TikTok-Evidence-Audit-SELECT-ONLY-20261204.sql`
  - Two SELECT queries to inspect TikTok lead IDs, whether real campaign/ad IDs exist, and which original sheets they came from.
  - Missing campaign/ad IDs need a verified TikTok-side match, not source or car-name inference.

## Database and import safety

- No changes to `server`, `api`, `workers`, `cloudflare-worker`, or `database/migrations` compared to the previously published TypeSafe full source.
- No INSERT, UPDATE, DELETE, ALTER, CREATE or customer/CRM mutations in the audit queries.
- No change to customer statuses, service requests, sales, agent ownership, department, branch, CRM distribution, car choice, or historical imports.
- Do NOT run the previous optional migration or re-import old sheets solely for these audits.
- These SQL files are manual read-only diagnostics and are not wired to the application startup or deployment pipeline.

## Tests run locally

- `node scripts/test-crm-campaign-picker-visible-20261204.mjs`
- Targeted TypeScript type check of the changed TSX and imported campaign types (with stubbed external libraries, no full dependency install).
- `node scripts/test-campaign-source-nov-20261204.mjs`
- `node scripts/test-campaign-insights-20261204.mjs`
- `node scripts/test-campaign-report-provider-source-20261204.mjs`
- `node scripts/test-campaign-pdf-provider-20261204.mjs`
- `node scripts/test-crm-service-status-isolation-20261107.mjs`
- `node scripts/test-crm-import-phone-lock-runtime-20261107.mjs`
- `node scripts/check-crm-sales-report-attribution-20261026.mjs`
- `node scripts/test-campaign-worker-safe-20261204.mjs`

The full `pnpm run build` was **not** executed in this environment; npm/pnpm dependencies are not locally installed and the package registry is not reachable. Confirm the complete build in Vercel before considering release successful.
