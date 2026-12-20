import { lazy, Suspense, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { useAuth } from "./auth/AuthContext";
import { Sidebar } from "./components/Sidebar";
import { ActivityTracker } from "./components/ActivityTracker";
import { MobileTableCards } from "./mobile/MobileTableCards";
import { NotificationsCenterPage } from "./notifications/NotificationsCenterPage";
import { DashboardPage } from "./pages/DashboardPage";
import { DatabaseSetupPage } from "./pages/DatabaseSetupPage";
import { FirstAdminSetupPage } from "./pages/FirstAdminSetupPage";
import { LoginPage } from "./pages/LoginPage";
import { PlatformLoadingPage } from "./pages/PlatformLoadingPage";
import { SettingsPage } from "./pages/SettingsPage";
import { UnifiedReportsPage } from "./pages/UnifiedReportsPage";
import { UnifiedDatabasePage } from "./pages/UnifiedDatabasePage";
import { ActivityPage } from "./pages/ActivityPage";
import { HelpPage } from "./pages/HelpPage";
import { PrivacyPolicyPage } from "./pages/PrivacyPolicyPage";
import { TermsOfServicePage } from "./pages/TermsOfServicePage";
import { canAccessSystem, canOpenSettings, defaultSystemPath, hasPermission, type PlatformSystem } from "./systemAccess";

const CrmLayout = lazy(() => import("./crm/CrmLayout").then((module) => ({ default: module.CrmLayout })));
const CrmDashboardPage = lazy(() => import("./crm/pages/CrmDashboardPage").then((module) => ({ default: module.CrmDashboardPage })));
const CrmDatabasePage = lazy(() => import("./crm/pages/CrmDatabasePage").then((module) => ({ default: module.CrmDatabasePage })));
const CrmManualLeadsPage = lazy(() => import("./crm/pages/CrmManualLeadsPage").then((module) => ({ default: module.CrmManualLeadsPage })));
const CrmFinanceHistoryPage = lazy(() => import("./crm/pages/CrmFinanceHistoryPage").then((module) => ({ default: module.CrmFinanceHistoryPage })));
const CrmInboxAgentPage = lazy(() => import("./crm/pages/CrmInboxAgentPage").then((module) => ({ default: module.CrmInboxAgentPage })));
const CrmReportsPage = lazy(() => import("./crm/pages/CrmReportsPage").then((module) => ({ default: module.CrmReportsPage })));
const CrmKpiPage = lazy(() => import("./crm/pages/CrmKpiPage").then((module) => ({ default: module.CrmKpiPage })));
const CrmSalesAgentPage = lazy(() => import("./crm/pages/CrmSalesAgentPage").then((module) => ({ default: module.CrmSalesAgentPage })));
const CrmExpiringPage = lazy(() => import("./crm/pages/CrmExpiringPage").then((module) => ({ default: module.CrmExpiringPage })));
const CrmInboxPage = lazy(() => import("./crm/pages/CrmInboxPage").then((module) => ({ default: module.CrmInboxPage })));
const CrmContactsPage = lazy(() => import("./crm/pages/CrmContactsPage").then((module) => ({ default: module.CrmContactsPage })));
const CashQrRegistrationPage = lazy(() => import("./crm/pages/CashQrRegistrationPage").then((module) => ({ default: module.CashQrRegistrationPage })));
const TrackingLayout = lazy(() => import("./tracking/TrackingLayout").then((module) => ({ default: module.TrackingLayout })));
const TrackingOrdersPage = lazy(() => import("./tracking/pages/TrackingOrdersPage").then((module) => ({ default: module.TrackingOrdersPage })));
const TrackingDeletePage = lazy(() => import("./tracking/pages/TrackingDeletePage").then((module) => ({ default: module.TrackingDeletePage })));
const PublicTrackingPage = lazy(() => import("./tracking/pages/PublicTrackingPage").then((module) => ({ default: module.PublicTrackingPage })));
const MarketingLeadFormsPage = lazy(() => import("./marketing/lead-forms/LeadFormsPage").then(m => ({default:m.LeadFormsPage})));
const PublicLeadFormPage = lazy(() => import("./marketing/lead-forms/PublicLeadFormPage").then(m => ({default:m.PublicLeadFormPage})));
const MarketingLayout = lazy(() => import("./marketing/MarketingLayout").then((module) => ({ default: module.MarketingLayout })));
const MarketingDashboardPage = lazy(() => import("./marketing/pages/MarketingDashboardPage").then((module) => ({ default: module.MarketingDashboardPage })));
const MarketingReportsPage = lazy(() => import("./marketing/reports/MarketingReportsPage").then((module) => ({ default: module.MarketingReportsPage })));
const AssignmentsPage = lazy(() => import("./marketing/assignments/AssignmentsPage"));
const IdeasPage = lazy(() => import("./marketing/ideas/IdeasPage").then(module => ({ default: module.IdeasPage })));
const AgentPage = lazy(() => import("./marketing/agent/AgentPage").then(module => ({ default: module.AgentPage })));
const MarketingRatingsPage = lazy(() => import("./marketing/pages/MarketingRatingsPage").then(module => ({ default: module.MarketingRatingsPage })));
const MarketingIdeaTrackingPage = lazy(() => import("./marketing/pages/MarketingIdeaTrackingPage").then(module => ({ default: module.MarketingIdeaTrackingPage })));
const MarketingCreatePage = lazy(() => import("./marketing/workflow/CreatePage").then(module => ({ default: module.MarketingCreatePage })));
const ProductsPage = lazy(() => import("./marketing/pages/ProductsPage").then(module => ({ default: module.ProductsPage })));
const MarketingDatabasePage = lazy(() => import("./marketing/pages/MarketingDatabasePage").then((module) => ({ default: module.MarketingDatabasePage })));
const PackagesPage = lazy(() => import("./marketing/pages/PackagesPage").then((module) => ({ default: module.PackagesPage })));
const PublishPrepPage = lazy(() => import("./marketing/pages/PublishPrepPage").then((module) => ({ default: module.PublishPrepPage })));
const EngagementPage = lazy(() => import("./marketing/pages/EngagementPage").then((module) => ({ default: module.EngagementPage })));
const PublisherPage = lazy(() => import("./publisher/PublisherPage").then((module) => ({ default: module.PublisherPage })));
const PublisherPrivacyPage = lazy(() => import("./publisher/PublisherLegalPages").then((module) => ({ default: module.PublisherPrivacyPage })));
const PublisherTermsPage = lazy(() => import("./publisher/PublisherLegalPages").then((module) => ({ default: module.PublisherTermsPage })));
const DirectPublishPage = lazy(() => import("./marketing/pages/DirectPublishPage").then((module) => ({ default: module.DirectPublishPage })));
const DataDeletionPage = lazy(() => import("./pages/DataDeletionPage").then((module) => ({ default: module.DataDeletionPage })));
const ReceiptCalendarPage = lazy(() => import("./marketing/pages/ReceiptCalendarPage").then((module) => ({ default: module.ReceiptCalendarPage })));
const StockPage = lazy(() => import("./marketing/pages/StockPage").then((module) => ({ default: module.StockPage })));
const SubscriptionsPage = lazy(() => import("./marketing/pages/SubscriptionsPage").then((module) => ({ default: module.SubscriptionsPage })));
const AttendancePage = lazy(() => import("./attendance/AttendancePage").then((module) => ({ default: module.AttendancePage })));
const TaskFolderPage = lazy(() => import("./marketing/pages/TaskFolderPage").then((module) => ({ default: module.TaskFolderPage })));
const OwnersCommunityPage = lazy(() => import("./owners/OwnersCommunityPage").then((module) => ({ default: module.OwnersCommunityPage })));
const OwnersMemberPreviewPage = lazy(() => import("./owners/OwnersMemberPreviewPage").then((module) => ({ default: module.OwnersMemberPreviewPage })));
const OwnersPortalPage = lazy(() => import("./owners/OwnersPortalPage").then((module) => ({ default: module.OwnersPortalPage })));
const OwnersInvitePage = lazy(() => import("./owners/OwnersInvitePage").then((module) => ({ default: module.OwnersInvitePage })));
const WebsiteLayout = lazy(() => import("./website/WebsiteLayout").then((module) => ({ default: module.WebsiteLayout })));
const WebsiteStockPage = lazy(() => import("./website/WebsiteStockPage").then((module) => ({ default: module.WebsiteStockPage })));
const WebsiteImagesPage = lazy(() => import("./website/WebsiteImagesPage").then((module) => ({ default: module.WebsiteImagesPage })));

const OperationsLayout = lazy(() => import("./operations/OperationsLayout").then((module) => ({ default: module.OperationsLayout })));
const InventoryPage = lazy(() => import("./operations/pages/InventoryPage").then((module) => ({ default: module.InventoryPage })));
const VehicleManagementPage = lazy(() => import("./operations/pages/VehicleManagementPage").then((module) => ({ default: module.VehicleManagementPage })));
const MovementPage = lazy(() => import("./operations/pages/MovementPage").then((module) => ({ default: module.MovementPage })));
const TransferRequestsPage = lazy(() => import("./operations/pages/TransferRequestsPage").then((module) => ({ default: module.TransferRequestsPage })));
const ApprovalsPage = lazy(() => import("./operations/pages/ApprovalsPage").then((module) => ({ default: module.ApprovalsPage })));
const SalesOrdersFollowupPage = lazy(() => import("./operations/pages/SalesOrdersFollowupPage").then((module) => ({ default: module.SalesOrdersFollowupPage })));
const MovementHistoryPage = lazy(() => import("./operations/pages/MovementHistoryPage").then((module) => ({ default: module.MovementHistoryPage })));


function SystemGuard({ system, children }: { system: PlatformSystem; children: ReactNode }) {
  const { user } = useAuth();
  if (!canAccessSystem(user, system)) return <Navigate to={defaultSystemPath(user)} replace />;
  return <>{children}</>;
}

function PermissionGuard({ permission, children }: { permission: string; children: ReactNode }) {
  const { user } = useAuth();
  if (!hasPermission(user, permission)) return <Navigate to={defaultSystemPath(user)} replace />;
  return <>{children}</>;
}

function HomeRoute() {
  return <PermissionGuard permission="platform.dashboard.view"><DashboardPage /></PermissionGuard>;
}

function NotificationsRoute() {
  const { user } = useAuth();
  const admin = Boolean(user?.permissions?.includes("platform.superadmin") || user?.roleCodes?.some((code) => ["admin", "system_admin"].includes(code)));
  if (!admin) return <Navigate to={defaultSystemPath(user)} replace />;
  return <NotificationsCenterPage />;
}

function SettingsRoute() {
  const { user } = useAuth();
  if (!canOpenSettings(user)) return <Navigate to={defaultSystemPath(user)} replace />;
  return <SettingsPage />;
}

function PlatformRoutes() {
  return (
    <div className="app-shell">
      <ActivityTracker />
      <MobileTableCards />
      <Sidebar />
      <main className="page-shell">
        <Suspense fallback={<div className="crm-loading-panel">جاري تحميل الصفحة...</div>}>
        <Routes>
          <Route path="/" element={<HomeRoute />} />
          <Route path="/crm" element={<SystemGuard system="crm"><CrmLayout /></SystemGuard>}>
            <Route index element={<PermissionGuard permission="crm.dashboard.view"><CrmDashboardPage /></PermissionGuard>} />
            <Route path="database" element={<PermissionGuard permission="crm.database.view"><CrmDatabasePage /></PermissionGuard>} />
            <Route path="manual-leads" element={<PermissionGuard permission="crm.manual_leads.view"><CrmManualLeadsPage /></PermissionGuard>} />
            <Route path="finance-history" element={<PermissionGuard permission="crm.finance_history.view"><CrmFinanceHistoryPage /></PermissionGuard>} />
            <Route path="expiring" element={<PermissionGuard permission="crm.conversation.view"><CrmExpiringPage /></PermissionGuard>} />
            <Route path="inbox" element={<PermissionGuard permission="crm.inbox.view"><CrmInboxPage /></PermissionGuard>} />
            <Route path="contacts" element={<PermissionGuard permission="crm.contacts.view"><CrmContactsPage /></PermissionGuard>} />
            <Route path="inbox-agent" element={<PermissionGuard permission="crm.inbox_agent.view"><CrmInboxAgentPage /></PermissionGuard>} />
            <Route path="reports" element={<PermissionGuard permission="crm.reports.view"><CrmReportsPage /></PermissionGuard>} />
            <Route path="kpi" element={<PermissionGuard permission="crm.kpi.view"><CrmKpiPage /></PermissionGuard>} />
            <Route path="sales-agent" element={<PermissionGuard permission="crm.sales_agent.view"><CrmSalesAgentPage /></PermissionGuard>} />
            <Route path="admin" element={<Navigate to="/settings?section=crm" replace />} />
          </Route>
          <Route path="/marketing" element={<SystemGuard system="marketing"><MarketingLayout /></SystemGuard>}>
            <Route index element={<PermissionGuard permission="marketing.dashboard.view"><MarketingDashboardPage /></PermissionGuard>} />
            <Route path="create-campaign" element={<Navigate to="/marketing/create?mode=campaign" replace />} />
            <Route path="create-agenda" element={<Navigate to="/marketing/create?mode=agenda" replace />} />
            <Route path="create" element={<PermissionGuard permission="marketing.create.view"><MarketingCreatePage /></PermissionGuard>} />
            <Route path="products" element={<PermissionGuard permission="marketing.products.view"><ProductsPage /></PermissionGuard>} />
            <Route path="database" element={<PermissionGuard permission="marketing.database.view"><MarketingDatabasePage /></PermissionGuard>} />
            <Route path="packages" element={<PermissionGuard permission="marketing.packages.view"><PackagesPage /></PermissionGuard>} />
            <Route path="platforms" element={<PermissionGuard permission="marketing.platforms.view"><Navigate to="/settings?section=marketing&tab=platforms" replace /></PermissionGuard>} />
            <Route path="publish-prep" element={<PermissionGuard permission="marketing.publish_prep.view"><PublishPrepPage /></PermissionGuard>} />
            <Route path="engagement" element={<PermissionGuard permission="marketing.engagement.view"><EngagementPage /></PermissionGuard>} />
            <Route path="direct-publish" element={<PermissionGuard permission="marketing.direct_publish.view"><DirectPublishPage /></PermissionGuard>} />
            <Route path="reports" element={<PermissionGuard permission="marketing.campaign_reports.view"><MarketingReportsPage /></PermissionGuard>} />
            <Route path="campaign-reports" element={<Navigate to="/marketing/reports" replace />} />
            <Route path="assignments" element={<PermissionGuard permission="marketing.assignments.view"><AssignmentsPage /></PermissionGuard>} />
            <Route path="ideas" element={<PermissionGuard permission="marketing.ideas.view"><IdeasPage /></PermissionGuard>} />
            <Route path="agent" element={<PermissionGuard permission="marketing.agent.view"><AgentPage /></PermissionGuard>} />
            <Route path="ratings" element={<PermissionGuard permission="marketing.ratings.view"><MarketingRatingsPage /></PermissionGuard>} />
            <Route path="marketing-tracking" element={<PermissionGuard permission="marketing.idea_tracking.view"><MarketingIdeaTrackingPage /></PermissionGuard>} />
            <Route path="monitoring" element={<Navigate to="/marketing" replace />} />
            <Route path="calendar" element={<Navigate to="/marketing/receipt-calendar" replace />} />
            <Route path="receipt-calendar" element={<PermissionGuard permission="marketing.receipt_calendar.view"><ReceiptCalendarPage /></PermissionGuard>} />
            <Route path="stock" element={<PermissionGuard permission="marketing.stock.view"><StockPage /></PermissionGuard>} />
            <Route path="subscriptions" element={<PermissionGuard permission="marketing.subscriptions.view"><SubscriptionsPage /></PermissionGuard>} />
            <Route path="lead-forms" element={<PermissionGuard permission="marketing.lead_forms.view"><MarketingLeadFormsPage /></PermissionGuard>} />
            <Route path="task-folder" element={<TaskFolderPage />} />
            <Route path="departments" element={<Navigate to="/settings?section=marketing&tab=departments" replace />} />
            <Route path="attendance" element={<Navigate to="/attendance" replace />} />
          </Route>
          <Route path="/operations" element={<SystemGuard system="operations"><OperationsLayout /></SystemGuard>}>
            <Route index element={<PermissionGuard permission="operations.inventory.view"><InventoryPage /></PermissionGuard>} />
            <Route path="manage" element={<PermissionGuard permission="operations.manage.view"><VehicleManagementPage /></PermissionGuard>} />
            <Route path="movement" element={<PermissionGuard permission="operations.movement.view"><MovementPage /></PermissionGuard>} />
            <Route path="transfers" element={<PermissionGuard permission="operations.transfers.view"><TransferRequestsPage /></PermissionGuard>} />
            <Route path="photography" element={<Navigate to="/operations/transfers" replace />} />
            <Route path="approvals" element={<PermissionGuard permission="operations.approvals.view"><ApprovalsPage /></PermissionGuard>} />
            <Route path="sales-orders" element={<PermissionGuard permission="operations.sales_orders_followup.view"><SalesOrdersFollowupPage /></PermissionGuard>} />
            <Route path="all" element={<PermissionGuard permission="operations.all.view"><InventoryPage all /></PermissionGuard>} />
            <Route path="movements" element={<PermissionGuard permission="operations.movements.view"><MovementHistoryPage /></PermissionGuard>} />
            <Route path="archive" element={<PermissionGuard permission="operations.archive.view"><InventoryPage archived /></PermissionGuard>} />
          </Route>
          <Route path="/tracking" element={<SystemGuard system="tracking"><TrackingLayout /></SystemGuard>}>
            <Route index element={<PermissionGuard permission="tracking.orders.view"><TrackingOrdersPage /></PermissionGuard>} />
            <Route path="archive" element={<PermissionGuard permission="tracking.archive.view"><TrackingOrdersPage archivedOnly /></PermissionGuard>} />
            <Route path="delete" element={<PermissionGuard permission="tracking.delete.view"><TrackingDeletePage /></PermissionGuard>} />
          </Route>
          <Route path="/website" element={<SystemGuard system="website"><WebsiteLayout /></SystemGuard>}>
            <Route index element={<PermissionGuard permission="website.stock.view"><WebsiteStockPage /></PermissionGuard>} />
            <Route path="images" element={<PermissionGuard permission="website.stock.view"><WebsiteImagesPage /></PermissionGuard>} />
          </Route>
          <Route path="/owners-community/member/:kind/:id" element={<PermissionGuard permission="owners.community.view"><OwnersMemberPreviewPage /></PermissionGuard>} />
          <Route path="/owners-community" element={<PermissionGuard permission="owners.community.view"><OwnersCommunityPage /></PermissionGuard>} />
          <Route path="/attendance" element={<PermissionGuard permission="platform.superadmin"><AttendancePage /></PermissionGuard>} />
          <Route path="/reports" element={<PermissionGuard permission="platform.reports.view"><UnifiedReportsPage /></PermissionGuard>} />
          <Route path="/database" element={<PermissionGuard permission="platform.database.view"><UnifiedDatabasePage /></PermissionGuard>} />
          <Route path="/settings" element={<SettingsRoute />} />
          <Route path="/activity" element={<PermissionGuard permission="platform.activity.view"><ActivityPage /></PermissionGuard>} />
          <Route path="/notifications" element={<NotificationsRoute />} />
          <Route path="/help" element={<HelpPage />} />
        </Routes>
        </Suspense>
      </main>
    </div>
  );
}

export default function App() {
  const { loading, status, user } = useAuth();
  const location = useLocation();
  const isPublicTracking = ["/track", "/track.html", "/Test-Track.html"].includes(location.pathname);
  const isPublicOwners = ["/club", "/club/", "/owners", "/owners/"].includes(location.pathname) || location.pathname.startsWith("/club/invite/") || location.pathname.startsWith("/owners/invite/");
  const isPublicCashQr = location.pathname === "/cash-register" || location.pathname === "/cash-register/";
  const isPublicLegal = ["/privacy", "/privacy/", "/terms", "/terms/", "/data-deletion", "/data-deletion/"].includes(location.pathname);
  const isPublicPublisher = ["/publisher", "/publisher/", "/publisher/privacy", "/publisher/privacy/", "/publisher/terms", "/publisher/terms/"].includes(location.pathname);
  const isPublicLeadForm = /^\/forms\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/.test(location.pathname);

  if (isPublicPublisher) {
    // MZJ Publisher is the public TikTok posting product: its visitors never sign in to the platform.
    return (
      <Suspense fallback={<div className="crm-loading-panel">Loading…</div>}>
        <Routes>
          <Route path="/publisher" element={<PublisherPage />} />
          <Route path="/publisher/privacy" element={<PublisherPrivacyPage />} />
          <Route path="/publisher/terms" element={<PublisherTermsPage />} />
        </Routes>
      </Suspense>
    );
  }
  if (isPublicLegal) {
    return (
      <Routes>
        <Route path="/privacy" element={<PrivacyPolicyPage />} />
        <Route path="/terms" element={<TermsOfServicePage />} />
        <Route path="/data-deletion" element={<Suspense fallback={null}><DataDeletionPage /></Suspense>} />
      </Routes>
    );
  }
  if (isPublicLeadForm) {
    return <Suspense fallback={<div className="crm-loading-panel">جاري تحميل النموذج...</div>}>
      <Routes><Route path="/forms/:slug" element={<PublicLeadFormPage />} /></Routes>
    </Suspense>;
  }
  if (loading) return <PlatformLoadingPage />;
  if (isPublicTracking) {
    return (
      <Suspense fallback={<div className="crm-loading-panel">جاري تحميل صفحة التتبع...</div>}>
        <Routes>
          <Route path="/track" element={<PublicTrackingPage />} />
          <Route path="/track.html" element={<Navigate to={`/track${location.search}`} replace />} />
          <Route path="/Test-Track.html" element={<Navigate to={`/track${location.search}`} replace />} />
        </Routes>
      </Suspense>
    );
  }
  if (isPublicOwners) {
    return (
      <Suspense fallback={<div className="crm-loading-panel">جاري تحميل MZJ Club Community...</div>}>
        <Routes>
          <Route path="/club" element={<OwnersPortalPage />} />
          <Route path="/club/invite/:code" element={<OwnersInvitePage />} />
          <Route path="/owners" element={<OwnersPortalPage />} />
          <Route path="/owners/invite/:code" element={<OwnersInvitePage />} />
        </Routes>
      </Suspense>
    );
  }
  if (isPublicCashQr) {
    return (
      <Suspense fallback={<div className="crm-loading-panel">جاري تحميل نموذج التسجيل...</div>}>
        <Routes><Route path="/cash-register" element={<CashQrRegistrationPage />} /></Routes>
      </Suspense>
    );
  }
  if (!status?.databaseConfigured || !status.databaseReachable) return <DatabaseSetupPage />;
  if (!status.schemaReady || !status.adminExists) return <FirstAdminSetupPage />;
  if (!user) return <LoginPage />;
  return <PlatformRoutes />;
}
