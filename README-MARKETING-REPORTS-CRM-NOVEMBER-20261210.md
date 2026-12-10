# Marketing Reports - CRM historical linking from November 2026

## Deployment order
1. Existing deployments: execute `database/migrations/20261210_marketing_report_crm_links_november.sql` once on Neon, after the previously deployed report merge and CRM-link schema. The migration is transactional and repeatable. It alters only `marketing.report_campaign_crm_links` and its indexes/constraints. It reads CRM to preserve old links when one exact car name is present; no CRM or tracking table is mutated.
2. Deploy this complete source ZIP through the existing deployment process. No worker, scheduler, token, environment variable, or ad-tracking migration is required.
3. Open Marketing > Reports. Select an individual/merged campaign or the independent Website report. Use `ربط الحملات بـ CRM`, choose the actual CRM source, campaign name, and car name, review the count, add one or more exact rules, and save. Old ambiguous pairs are visible but uncounted until confirmed. No historical spreadsheet is imported or embedded in this source.

## Rules
- Customer eligibility: local Saudi registration date from 2026-11-01 through today, falling back to creation date only when registration date is absent. Deleted customers are excluded. The advertising report metrics use the same fixed November start; no date picker.
- Report aliases match the exact stored source/campaign/car tuple, including explicit empty campaign or car values. Aliases are exclusive across reports. Website can be selected independently; all CRM sources are offered for advertising reports even if absent from ad merge membership. A source without advertising data has unknown spend/engagement, not an invented amount.
- Meta Lead rows with the explicit legacy campaign label Facebook/Instagram are classified as the corresponding placement; different car labels remain separate. No fuzzy name matching and no automatic assignment from spreadsheet matches.
- A complete verified tracking event takes precedence across all reports. Unmatched CRM leads remain eligible for manual aliases, even after tracking activation. Verified group/ad attribution is unchanged in the tracking store; aliases count only at the campaign/source level and appear in unresolved group/ad rows.
- Current status is read from CRM; only explicit sold/qualified/unqualified labels enter those categories, other states remain included in the total. CPL = actual report spend / unique CRM lead count; quality = sold / unique CRM lead count. Missing spend is unknown, not zero.
- Existing merged links remain stored; only a single distinct eligible car value can convert an existing pair automatically. Ambiguous pairs remain pending. Creating a merge moves standalone links for its members into that merge; removing a member or unmerging restores its reporting links to the standalone campaign. These operations never change CRM or advertising campaign identities.
- Reports include November activity when recorded in existing Direct Publish metadata or exact CRM name/source evidence for an otherwise undated catalog entry; names alone never assign customers. Prior-period data is not included in totals.

## Validation
- All 223 Node-based checks in the package typecheck script passed, including the new tuple/Website/standalone/verified-priority and existing merge, attribution, CRM, publishing, and synchronization checks.
- Strict TypeScript check for the shared report/link/catalog modules passed; changed TS/TSX files were also syntax-transpiled by tests.
- No production database, production Vercel deployment, or browser was connected. Full TypeScript/Vite build requires the project's dependencies, unavailable in this sandbox; actual PostgreSQL execution and live counts remain to be verified after deployment.
