# MZJ Forward Attribution - build compatibility, 2026-12-09

Root cause of Vercel Owners Community 82/83: the new attribution check preceded the existing mandatory Owners check. Restored the original order and placed the attribution test immediately before tsc -b. No existing check was removed or disabled.

The CRM import runtime test now loads the real attribution module through its isolated dependency adapter; existing phone-lock, source, status, assignment and request assertions are unchanged. The form profile test verifies both readiness checks include all six original required columns and the new tracking_ref, and verifies the visit tracking column. Existing runtime application code, SQL migrations and Worker are byte-identical to the previous Forward Attribution delivery.

Local verification: 217/217 individual Node check/test scripts passed across the verification runs (including reruns after the three fixes and removal of empty, incomplete local @types directories). Owners Community: 83/83. Full tsc -b and Vite build cannot be verified because dependencies cannot be downloaded (DNS resolution to registry.npmjs.org fails in this environment). The original full build pipeline remains enabled. No deployment, SQL execution, CRM/customer changes, Sheets changes or KV resets were performed.
