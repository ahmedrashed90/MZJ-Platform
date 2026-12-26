import type { ComponentType } from "react";

type RailIcon = ComponentType<{ size?: number; weight?: "regular" | "fill" | "duotone" | "bold" }>;

export type CrmRailItem<K extends string> = { key: K; label: string; icon: RailIcon; badge?: number };

/** تبويبات الصفحة بنفس شكل أقسام مدير المبيعات: أيقونة في دايرة واسم تحتها. */
export function CrmTabRail<K extends string>({ items, active, onSelect, label }: { items: readonly CrmRailItem<K>[]; active: K; onSelect: (key: K) => void; label: string }) {
  return (
    <div className="crm-rail" role="tablist" aria-label={label}>
      {items.map(({ key, label: text, icon: Icon, badge }) => (
        <button key={key} type="button" role="tab" aria-selected={key === active} className={key === active ? "active" : ""} onClick={() => onSelect(key)}>
          <i><Icon size={22} weight={key === active ? "fill" : "duotone"} /></i>
          <b>{text}</b>
          {badge ? <em>{badge}</em> : null}
        </button>
      ))}
    </div>
  );
}
