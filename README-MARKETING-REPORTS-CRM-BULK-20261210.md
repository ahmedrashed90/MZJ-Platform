# Marketing Reports - CRM bulk selection (2026-12-10)

- Based on the full CRM November release. No new database schema or migration.
- Three selection modes: by source + campaign name, by source + car name, or exact source/campaign/car combination. A group selection expands only to the exact available tuples shown in the dialog. It does not create wildcard rules, does not add future names automatically, and excludes occupied and already selected tuples.
- Existing saved rules are loaded unchanged. The selected section groups them visually by source and car, with expandable campaign rows, counts, search and per-rule removal. No implicit migration or deletion is performed.
- Previously unconfirmed pairs stay saved and uncounted unless the operator explicitly selects the correct exact tuples and confirms their replacement. All changes require Save.
- The preview is based on the existing read-only CRM options API and its current unmatched-customer counts. The CRM November reporting engine, date scope, verified attribution priority, merge handling, CRM records and tracking/worker code remain unchanged.
- Deployment: upload the source; the previous CRM November SQL must already be installed. No additional SQL.
- Local verification: CRM bulk selection simulation (55 existing rules and 74 existing customers, 26 additional, no overlap), CRM links, unified marketing reports, direct catalog and automatic ad tracking scripts passed. Shared selection module strict TypeScript check passed. Full Vercel build and live UI/database counts not verified.
