import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(path, 'utf8');
const backfill = read('server/crm/_sales-agent-backfill.ts');
for (const table of backfill.matchAll(/(?:insert into|delete from|update)\s+((?:crm|core)\.\w+)/g)) assert.equal(table[1], 'crm.sales_agent_idea_backfill');
assert.match(backfill, /BACKFILL_BUDGET_USD = 5;/);
assert.match(backfill, /if \(!canAfford\(spent, inFlight, budget\)\)/);
assert.match(backfill, /status in \('checked','stopped'\) and checked_at is not null/);
assert.doesNotMatch(backfill, /api\.anthropic\.com/);
assert.match(read('server/crm/_sales-agent-ideas.ts'), /not backfill and analyzed_at/);
assert.match(read('server/crm/sales-agent.ts'), /if \(!admin\) return[^\n]*هذا الإجراء[\s\S]*backfill_start/);
assert.match(read('server/internal/sales-agent-backfill-tick.ts'), /CRON_SECRET/);
assert.match(read('api/index.ts'), /internal\/sales-agent-backfill-tick/);
assert.match(read('vercel.json'), /sales-agent-backfill-tick/);
assert.match(read('src/crm/pages/CrmSalesAgentPage.tsx'), /backfill_check[\s\S]*backfill_start/);
console.log('PASS test-crm-sales-agent-backfill-20261224');
