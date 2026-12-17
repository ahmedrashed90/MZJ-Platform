/** إعدادات مدير المبيعات الذكي. التعديل لمدير النظام فقط. */
import { getSql } from "../_db.js";

export type SalesAgentSettings = { apiEnabled: boolean; alertsEnabled: boolean; excludedUserIds: string[]; updatedAt: string | null; updatedByName: string | null };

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
      // العمود يُنشأ فارغاً (null) ثم يُملأ مرة واحدة بمن استقال قبل إضافته؛ بعدها القائمة بيد مدير النظام.
      await sql`alter table crm.sales_agent_settings add column if not exists excluded_user_ids uuid[]`;
      await sql`
        update crm.sales_agent_settings set excluded_user_ids=coalesce(
          (select array_agg(id) from core.users where btrim(full_name) like 'عادل جلال%'), '{}'::uuid[]
        ) where id='default' and excluded_user_ids is null
      `;
    })().catch((error) => { schemaPromise = null; throw error; });
  }
  return schemaPromise;
}

export async function readSalesAgentSettings(): Promise<SalesAgentSettings> {
  await ensureSalesAgentSettings();
  const [row] = await getSql()<any[]>`
    select s.api_enabled,s.alerts_enabled,s.excluded_user_ids::text[] as excluded,s.updated_at,u.full_name
    from crm.sales_agent_settings s left join core.users u on u.id=s.updated_by
    where s.id='default'
  `;
  return {
    apiEnabled: row?.api_enabled === true,
    alertsEnabled: row ? row.alerts_enabled === true : true,
    excludedUserIds: Array.isArray(row?.excluded) ? row.excluded : [],
    updatedAt: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
    updatedByName: row?.full_name || null,
  };
}

export async function saveSalesAgentSettings(userId: string, patch: { apiEnabled?: boolean; alertsEnabled?: boolean; excludedUserIds?: string[] }) {
  await ensureSalesAgentSettings();
  await getSql()`
    update crm.sales_agent_settings set
      api_enabled=coalesce(${patch.apiEnabled ?? null}::boolean,api_enabled),
      alerts_enabled=coalesce(${patch.alertsEnabled ?? null}::boolean,alerts_enabled),
      excluded_user_ids=coalesce(${patch.excludedUserIds ?? null}::uuid[],excluded_user_ids),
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
