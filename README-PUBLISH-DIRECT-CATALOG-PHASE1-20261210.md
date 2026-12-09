# Phase 1 — Direct Publish catalog for publish preparation

Base: MZJ-Platform-Full-20261209-Windsor-Catalog-90D.zip.

- Marketing dashboard > publishing > approved campaign > prepare publishing: campaign, group and exact ad selection uses the synchronized `marketing.ad_tracking_catalog`. No campaign-report date range or report request is required to select an identity.
- Campaign search is by name, account or identifier. Existing saved links remain visible; already fully linked posts are not selected automatically. Media previews are optional, loaded only on request from Direct Publish.
- Both native and Strategy campaign save handlers validate provider/account/campaign/group/ad and post platform on the server; conflicting or duplicate ad IDs are rejected. Existing first link dates are preserved. Only explicitly selected posts are saved.
- Meta covers Facebook/Instagram; Google Ads covers Google/YouTube ad campaigns. Google Performance Max has no verified conventional ad identity in the existing catalog, so such ads cannot be selected. Windsor can only supply identities returned by its API. No fabricated identity or fallback to the old report source.
- No additional schema, cron, worker, CRM customer or production changes. Requires the existing tracking catalog and the already-installed marketing link schemas 25/26. Existing links outside the catalog remain saved, but new selections must be verified.
- Validation: all 221 configured script checks completed (163 in original sequence, remaining 58 in batches), plus the separate ad idea picker test. New tests exercise all four providers, invalid relationships, conflicts, and TypeScript syntax. Full `tsc -b` and Vite build not run because the project dependencies are not installed locally; verify on Vercel before accepting production.

Review: open an approved campaign, select a platform, choose a campaign from Direct Publish, choose group/ad for one post, save, reopen to verify the link. Check another platform and an existing saved link. No stage 2 features are included.
