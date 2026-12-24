/** إعدادات مدير المبيعات الذكي. التعديل لمدير النظام فقط. */
import { getSql } from "../_db.js";

export type SalesAgentSettings = { apiEnabled: boolean; alertsEnabled: boolean; excludedUserIds: string[]; ideasEnabled: boolean; ideasDailyLimit: number; ideasLookbackDays: number; callsEnabled: boolean; callsDailyLimit: number; coachEnabled: boolean; trainingUserIds: string[]; updatedAt: string | null; updatedByName: string | null };

export function clampInt(value: unknown, min: number, max: number, fallback: number) {
  const number = Math.trunc(Number(value));
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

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
      await sql`alter table crm.sales_agent_settings add column if not exists ideas_enabled boolean not null default false`;
      await sql`alter table crm.sales_agent_settings add column if not exists ideas_daily_limit integer not null default 30`;
      await sql`alter table crm.sales_agent_settings add column if not exists ideas_lookback_days integer not null default 30`;
      await sql`alter table crm.sales_agent_settings add column if not exists calls_enabled boolean not null default true`;
      await sql`alter table crm.sales_agent_settings add column if not exists calls_daily_limit integer not null default 80`;
      await sql`alter table crm.sales_agent_settings add column if not exists coach_enabled boolean not null default true`;
      await sql`alter table crm.sales_agent_settings add column if not exists training_user_ids uuid[]`;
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
    select s.api_enabled,s.alerts_enabled,s.excluded_user_ids::text[] as excluded,s.ideas_enabled,s.ideas_daily_limit,s.ideas_lookback_days,s.calls_enabled,s.calls_daily_limit,s.coach_enabled,s.training_user_ids::text[] as training,s.updated_at,u.full_name
    from crm.sales_agent_settings s left join core.users u on u.id=s.updated_by
    where s.id='default'
  `;
  return {
    apiEnabled: row?.api_enabled === true,
    alertsEnabled: row ? row.alerts_enabled === true : true,
    excludedUserIds: Array.isArray(row?.excluded) ? row.excluded : [],
    ideasEnabled: row?.ideas_enabled === true,
    ideasDailyLimit: clampInt(row?.ideas_daily_limit, 0, 200, 30),
    ideasLookbackDays: clampInt(row?.ideas_lookback_days, 7, 120, 30),
    callsEnabled: row ? row.calls_enabled === true : true,
    callsDailyLimit: clampInt(row?.calls_daily_limit, 0, 500, 80),
    coachEnabled: row ? row.coach_enabled === true : true,
    trainingUserIds: Array.isArray(row?.training) ? row.training : [],
    updatedAt: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
    updatedByName: row?.full_name || null,
  };
}

export async function saveSalesAgentSettings(userId: string, patch: { apiEnabled?: boolean; alertsEnabled?: boolean; excludedUserIds?: string[]; ideasEnabled?: boolean; ideasDailyLimit?: number; ideasLookbackDays?: number; callsEnabled?: boolean; callsDailyLimit?: number; coachEnabled?: boolean; trainingUserIds?: string[] }) {
  await ensureSalesAgentSettings();
  await getSql()`
    update crm.sales_agent_settings set
      api_enabled=coalesce(${patch.apiEnabled ?? null}::boolean,api_enabled),
      alerts_enabled=coalesce(${patch.alertsEnabled ?? null}::boolean,alerts_enabled),
      excluded_user_ids=coalesce(${patch.excludedUserIds ?? null}::uuid[],excluded_user_ids),
      ideas_enabled=coalesce(${patch.ideasEnabled ?? null}::boolean,ideas_enabled),
      ideas_daily_limit=coalesce(${patch.ideasDailyLimit ?? null}::integer,ideas_daily_limit),
      ideas_lookback_days=coalesce(${patch.ideasLookbackDays ?? null}::integer,ideas_lookback_days),
      calls_enabled=coalesce(${patch.callsEnabled ?? null}::boolean,calls_enabled),
      calls_daily_limit=coalesce(${patch.callsDailyLimit ?? null}::integer,calls_daily_limit),
      coach_enabled=coalesce(${patch.coachEnabled ?? null}::boolean,coach_enabled),
      training_user_ids=coalesce(${patch.trainingUserIds ?? null}::uuid[],training_user_ids),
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
