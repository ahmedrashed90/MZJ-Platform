/** إعدادات مدير المبيعات الذكي. التعديل لمدير النظام فقط. */
import { getSql } from "../_db.js";

export type SalesAgentSettings = { apiEnabled: boolean; alertsEnabled: boolean; updatedAt: string | null; updatedByName: string | null };

let schemaPromise: Promise<void> | null = null;

export function ensureSalesAgentSettings() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      const sql = getSql();
      await sql`
        create table if not exists crm.sales_agent_settings (
          id text primary key default 'default',
          api_enabled boolean not null default false,
          alerts_enabled boolean not null default true,
          updated_by uuid references core.users(id) on delete set null,
          updated_at timestamptz not null default now()
        )
      `;
      await sql`insert into crm.sales_agent_settings(id) values ('default') on conflict do nothing`;
    })().catch((error) => { schemaPromise = null; throw error; });
  }
  return schemaPromise;
}

export async function readSalesAgentSettings(): Promise<SalesAgentSettings> {
  await ensureSalesAgentSettings();
  const [row] = await getSql()<any[]>`
    select s.api_enabled,s.alerts_enabled,s.updated_at,u.full_name
    from crm.sales_agent_settings s left join core.users u on u.id=s.updated_by
    where s.id='default'
  `;
  return {
    apiEnabled: row?.api_enabled === true,
    alertsEnabled: row ? row.alerts_enabled === true : true,
    updatedAt: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
    updatedByName: row?.full_name || null,
  };
}

export async function saveSalesAgentSettings(userId: string, patch: { apiEnabled?: boolean; alertsEnabled?: boolean }) {
  await ensureSalesAgentSettings();
  await getSql()`
    update crm.sales_agent_settings set
      api_enabled=coalesce(${patch.apiEnabled ?? null}::boolean,api_enabled),
      alerts_enabled=coalesce(${patch.alertsEnabled ?? null}::boolean,alerts_enabled),
      updated_by=${userId}::uuid,updated_at=now()
    where id='default'
  `;
  return readSalesAgentSettings();
}

/**
 * البوابة الوحيدة لأي طلب إلى Claude من هذا الوكيل. تُقرأ من القاعدة في كل مرة،
 * فالإيقاف يسري فوراً. عند تعذر القراءة تكون النتيجة «مقفول».
 */
export async function isSalesAgentApiEnabled() {
  try { return (await readSalesAgentSettings()).apiEnabled; } catch { return false; }
}
