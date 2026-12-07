import { W } from "../../shared/marketing-workflow-labels";
import "./workflow/workflow.css";
import { NavLink, Outlet } from "react-router-dom";
import {
  CalendarBlank,
  CalendarCheck,
  Car,
  ChartLineUp,
  Star,
  CreditCard,
  ChatCircleDots,
  CirclesFour,
  Database,
  Megaphone,
  Package,
  PaperPlaneTilt,
  PlusCircle,
  ClipboardText,
  Robot,
  RocketLaunch,
  Lightbulb,
  Target,
} from "@phosphor-icons/react";
import { useAuth } from "../auth/AuthContext";
import { hasPermission } from "../systemAccess";
import "./marketing.css";
import { AgentStrip } from "./agent/AgentStrip";

const links = [
  { to: "/marketing", label: W.dashboard, icon: CirclesFour, end: true, permission: "marketing.dashboard.view" },
  { to: "/marketing/agent", label: "مدير التسويق الذكي", icon: Robot, permission: "marketing.agent.view" },
  { to: "/marketing/assignments", label: "إنشاء التكليفات", icon: ClipboardText, permission: "marketing.assignments.view" },
  { to: "/marketing/ideas", label: "الأفكار", icon: Lightbulb, permission: "marketing.ideas.view" },
  { to: "/marketing/database", label: W.database, icon: Database, permission: "marketing.database.view" },
  { to: "/marketing/create", label: W.create, icon: PlusCircle, permission: "marketing.create.view" },
  { to: "/marketing/marketing-tracking", label: "التراكينج", icon: Target, permission: "marketing.idea_tracking.view" },
  { to: "/marketing/products", label: W.products, icon: Package, permission: "marketing.products.view" },
  { to: "/marketing/packages", label: "الباقات", icon: CreditCard, permission: "marketing.packages.view" },
  { to: "/marketing/receipt-calendar", label: W.calendar, icon: CalendarCheck, permission: "marketing.receipt_calendar.view" },
  { to: "/marketing/publish-prep", label: W.publishing, icon: PaperPlaneTilt, permission: "marketing.publish_prep.view" },
  { to: "/marketing/campaign-reports", label: "تقارير الحملات", icon: ChartLineUp, permission: "marketing.campaign_reports.view" },
  { to: "/marketing/engagement", label: "\u062a\u0641\u0627\u0639\u0644 \u0627\u0644\u0646\u0634\u0631", icon: ChatCircleDots, permission: "marketing.engagement.view" },
  { to: "/marketing/direct-publish", label: "النشر المباشر", icon: RocketLaunch, permission: "marketing.direct_publish.view" },
  { to: "/marketing/ratings", label: "تقييمات المنفذين", icon: Star, permission: "marketing.ratings.view" },
  { to: "/marketing/stock", label: "\u0627\u0644\u0627\u0633\u062a\u0648\u0643", icon: Car, permission: "marketing.stock.view" },
  { to: "/marketing/subscriptions", label: "\u0627\u0644\u0627\u0634\u062a\u0631\u0627\u0643\u0627\u062a", icon: CreditCard, permission: "marketing.subscriptions.view" },
  { to: "/marketing/lead-forms", label: "فورم المنصات", icon: ClipboardText, permission: "marketing.lead_forms.view" },
];

export function MarketingLayout() {
  const { user } = useAuth();
  const visibleLinks = links.filter((item) => hasPermission(user, item.permission));
  return (
    <div className="marketing-shell">
      <nav className="marketing-nav" aria-label="صفحات سيستم التسويق">
        {visibleLinks.map(({ to, label, icon: Icon, end }) => (
          <NavLink key={to} to={to} end={end} className={({ isActive }) => isActive ? "active" : ""}>
            <Icon size={18} weight="duotone" />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>
      <section className="marketing-content">
        {hasPermission(user, "marketing.agent.view") ? <AgentStrip /> : null}
        <Outlet />
      </section>
    </div>
  );
}
