import { NavLink, Outlet, useLocation } from "react-router-dom";
import {
  Brain,
  ChartBar,
  ChatCircleDots,
  Database,
  Gauge,
  PlusCircle,
  Robot,
  ChatsCircle,
  AddressBook,
} from "@phosphor-icons/react";
import { useAuth } from "../auth/AuthContext";
import { hasPermission } from "../systemAccess";
import "./crm-light.css";

// التقارير وتقييم المناديب بيفضلوا بشكلهم الحالي.
const KEEP_AS_IS = ["/crm/reports", "/crm/kpi"];

const items = [
  { href: "/crm", label: "الداش بورد", icon: Gauge, end: true, permission: "crm.dashboard.view" },
  { href: "/crm/database", label: "قاعدة البيانات", icon: Database, permission: "crm.database.view" },
  { href: "/crm/manual-leads", label: "إضافة العملاء", icon: PlusCircle, permission: "crm.manual_leads.view" },
  { href: "/crm/inbox", label: "رسائل غير مصنفة", icon: ChatsCircle, permission: "crm.inbox.view" },
  { href: "/crm/contacts", label: "جهات الاتصال", icon: AddressBook, permission: "crm.contacts.view" },
  { href: "/crm/inbox-agent", label: "وكيل صندوق الوارد", icon: Robot, permission: "crm.inbox_agent.view" },
  { href: "/crm/reports", label: "التقارير", icon: ChartBar, permission: "crm.reports.view" },
  { href: "/crm/kpi", label: "تقييم المناديب KPI", icon: ChatCircleDots, permission: "crm.kpi.view" },
  { href: "/crm/sales-agent", label: "مدير المبيعات الذكي", icon: Brain, permission: "crm.sales_agent.view" },
];

export function CrmLayout() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const light = !KEEP_AS_IS.some((path) => pathname.startsWith(path));
  const visibleItems = items.filter((item) => hasPermission(user, item.permission));
  return (
    <section className={light ? "crm-module crm-light" : "crm-module"}>
      <nav className="crm-system-nav" aria-label="صفحات CRM">
        {visibleItems.map(({ href, label, icon: Icon, end }) => (
          <NavLink key={href} to={href} end={end} className={({ isActive }) => `crm-system-link ${isActive ? "active" : ""}`}>
            <Icon size={18} weight="duotone" />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </section>
  );
}
