import type { VercelRequest, VercelResponse } from "@vercel/node";

import dashboardHandler from "../server/dashboard.js";
import metaHandler from "../server/meta.js";
import usersHandler from "../server/users.js";
import accessControlHandler from "../server/access-control.js";
import { requireUser } from "../server/_auth.js";
import { requirePermissionForUser } from "../server/_access-control.js";
import { resolveApiPermission } from "../server/_api-permissions.js";
import loginHandler from "../server/auth/login.js";
import logoutHandler from "../server/auth/logout.js";
import meHandler from "../server/auth/me.js";
import setupStatusHandler from "../server/setup/status.js";
import setupInitializeHandler from "../server/setup/initialize.js";
import integrationHandler from "../server/integrations/[source].js";
import leadSourcesIntegrationHandler from "../server/integrations/lead-sources.js";
import integrationMediaHandler from "../server/integrations/media.js";
import crmMetaHandler from "../server/crm/meta.js";
import crmDashboardHandler from "../server/crm/dashboard.js";
import crmLeadsHandler from "../server/crm/leads.js";
import crmHistoryHandler from "../server/crm/history.js";
import crmConversationsHandler from "../server/crm/conversations.js";
import crmManualLeadsHandler from "../server/crm/manual-leads.js";
import crmSheetLeadsHandler from "../server/crm/sheet-leads.js";
import crmReportsHandler from "../server/crm/reports.js";
import representativeCampaignReportHandler from "../server/crm/representative-campaign-report.js";
import campaignInsightsHandler from "../server/campaign-insights.js";
import marketingUnifiedReportsHandler from "../server/marketing/unified-reports.js";
import campaignAdLinksHandler from "../server/campaign-ad-links.js";
import crmDataReviewHandler from "../server/crm/data-review.js";
import crmKpiHandler from "../server/crm/kpi.js";
import crmSalesAgentHandler from "../server/crm/sales-agent.js";
import internalSalesAgentAlertsTickHandler from "../server/internal/sales-agent-alerts-tick.js";
import internalSalesAgentBackfillTickHandler from "../server/internal/sales-agent-backfill-tick.js";
import internalPbxIngestHandler from "../server/internal/pbx-ingest.js";
import internalPbxCdrHandler from "../server/internal/pbx-cdr.js";
import internalPbxTranscriptHandler from "../server/internal/pbx-transcript.js";
import internalPbxLeadsTickHandler from "../server/internal/pbx-leads-tick.js";
import crmTransferHandler from "../server/crm/transfer.js";
import crmSettingsHandler from "../server/crm/settings.js";
import crmInboxAgentHandler from "../server/crm/inbox-agent.js";
import crmUnreadHandler from "../server/crm/unread.js";
import crmMersalTemplatesHandler from "../server/crm/mersal-templates.js";
import crmMersalUsersHandler from "../server/crm/mersal-users.js";
import crmEntryRoutingHandler from "../server/crm/entry-routing.js";
import crmExpiringWindowsHandler from "../server/crm/expiring-windows.js";
import crmConversationAgentHandler from "../server/crm/conversation-agent.js";
import crmAutomationSettingsHandler from "../server/crm/automation-settings.js";
import crmCashQrHandler from "../server/crm/cash-qr.js";
import crmInboxHandler from "../server/crm/inbox.js";
import crmMediaHandler from "../server/crm/media.js";
import crmContactsHandler from "../server/crm/contacts.js";
import crmMergeContactsHandler from "../server/crm/merge-contacts.js";
import crmSalesHandler from "../server/crm/sales.js";
import internalAutomationJobHandler from "../server/internal/automation-job.js";
import { adTrackingCron } from "../server/internal/ad-tracking-sync.js";
import internalAttendanceTickHandler from "../server/internal/attendance-tick.js";
import internalMetaEngagementSyncHandler from "../server/internal/meta-engagement-sync.js";
import internalMarketingPublishTickHandler from "../server/internal/marketing-publish-tick.js";
import marketingSmsSettingsHandler from "../server/marketing/sms-settings.js";
import internalMarketingSmsTickHandler from "../server/internal/marketing-sms-tick.js";
import internalInboxAgentTickHandler from "../server/internal/inbox-agent-tick.js";
import internalInboxAutoAssignTickHandler from "../server/internal/inbox-auto-assign-tick.js";
import internalAgentAlertsTickHandler from "../server/internal/agent-alerts-tick.js";
import internalAgentIdeaTickHandler from "../server/internal/agent-idea-tick.js";
import internalCrmWindowReminderTickHandler from "../server/internal/crm-window-reminder-tick.js";
import attendanceHandler from "../server/attendance.js";
import deviceAgentHandler from "../server/device-agent.js";
import trackingOrdersHandler from "../server/tracking/orders.js";
import trackingPublicHandler from "../server/tracking/public.js";
import trackingSmsHandler from "../server/tracking/sms.js";
import trackingDeleteHandler from "../server/tracking/delete.js";
import trackingSettingsHandler from "../server/tracking/settings.js";
import trackingIntegrationHandler from "../server/integrations/tracking-orders.js";
import erpNextSalesOrderIntegrationHandler from "../server/integrations/erpnext-sales-order.js";
import erpNextVehicleStatusIntegrationHandler from "../server/integrations/erpnext-vehicle-status.js";
import erpNextPurchaseReceiptStockHandler from "../server/integrations/erpnext-purchase-receipt-stock.js";
import zohoIntegrationHandler from "../server/integrations/zoho.js";
import googleDriveIntegrationHandler from "../server/integrations/google-drive.js";
import operationsHandler from "../server/operations/index.js";
import legacyOperationsHistoryHandler from "../server/operations/legacy-history.js";
import marketingHandler from "../server/marketing/index.js";
import strategyIntegrationHandler from "../server/strategy-integration.js";
import agentHandler from "../server/agent/index.js";
import strategyIdeasHandler from "../server/strategy-ideas.js";
import strategyAssignmentsHandler from "../server/strategy-assignments.js";
import marketingLeadFormsHandler from "../server/marketing/lead-forms.js";
import platformConnectionsHandler from "../server/marketing/platform-connections.js";
import directPublishHandler, { directSocialCallback, metaDataDeletionHandler } from "../server/marketing/direct-publish.js";
import { publisherCallbackHandler, publisherHandler } from "../server/_publisher.js";
import internalPublisherCleanupHandler from "../server/internal/publisher-cleanup.js";
import instagramMediaHandler from "../server/marketing/instagram-media.js";
import googleDriveMediaHandler from "../server/marketing/google-drive-media.js";
import activityHandler from "../server/activity.js";
import notificationsHandler from "../server/notifications.js";
import notificationSettingsHandler from "../server/notification-settings.js";
import dataManagementHandler from "../server/data-management.js";
import ownersHandler from "../server/owners.js";
import ownersPublicHandler from "../server/owners-public.js";
import websiteHandler from "../server/website.js";
import { ensureRequestId, logApiWriteIfMissing } from "../server/_activity.js";
import { getSessionUser } from "../server/_auth.js";
import type { PermissionUser } from "../server/_access-control.js";

type ApiHandler = (request: VercelRequest, response: VercelResponse) => unknown | Promise<unknown>;

function platformConnectionCallback(provider: "meta" | "tiktok" | "youtube" | "google_ads"): ApiHandler {
  return (request, response) => {
    request.query.provider = provider;
    return platformConnectionsHandler(request, response);
  };
}

function googleDriveRoute(action: "connect" | "callback" | "status"): ApiHandler {
  return (request, response) => {
    request.query.googleDriveAction = action;
    return googleDriveIntegrationHandler(request, response);
  };
}

const routes = new Map<string, ApiHandler>([
  ["dashboard", dashboardHandler],
  ["meta", metaHandler],
  ["users", usersHandler],
  ["access-control", accessControlHandler],
  ["auth/login", loginHandler],
  ["auth/logout", logoutHandler],
  ["auth/me", meHandler],
  ["setup/status", setupStatusHandler],
  ["setup/initialize", setupInitializeHandler],
  ["crm/meta", crmMetaHandler],
  ["crm/dashboard", crmDashboardHandler],
  ["crm/leads", crmLeadsHandler],
  ["crm/history", crmHistoryHandler],
  ["crm/conversations", crmConversationsHandler],
  ["crm/manual-leads", crmManualLeadsHandler],
  ["crm/sheet-leads", crmSheetLeadsHandler],
  ["crm/reports", crmReportsHandler],
  ["crm/representative-campaign-report", representativeCampaignReportHandler],
  ["campaign-insights", campaignInsightsHandler],
  ["marketing/unified-reports", marketingUnifiedReportsHandler],
  ["campaign-ad-links", campaignAdLinksHandler],
  ["crm/data-review", crmDataReviewHandler],
  ["crm/kpi", crmKpiHandler],
  ["crm/sales-agent", crmSalesAgentHandler],
  ["crm/transfer", crmTransferHandler],
  ["crm/settings", crmSettingsHandler],
  ["crm/inbox-agent", crmInboxAgentHandler],
  ["crm/unread", crmUnreadHandler],
  ["crm/mersal-templates", crmMersalTemplatesHandler],
  ["crm/mersal-users", crmMersalUsersHandler],
  ["crm/entry-routing", crmEntryRoutingHandler],
  ["crm/expiring-windows", crmExpiringWindowsHandler],
  ["crm/conversation-agent", crmConversationAgentHandler],
  ["crm/automation-settings", crmAutomationSettingsHandler],
  ["crm/cash-qr", crmCashQrHandler],
  ["crm/inbox", crmInboxHandler],
  ["crm/media", crmMediaHandler],
  ["crm/contacts", crmContactsHandler],
  ["crm/merge-contacts",crmMergeContactsHandler],
  ["crm/sales", crmSalesHandler],
  ["integrations/media", integrationMediaHandler],
  ["integrations/lead-sources", leadSourcesIntegrationHandler],
  ["internal/automation-job", internalAutomationJobHandler],
  ["internal/attendance-tick", internalAttendanceTickHandler],
  ["internal/ad-tracking-sync/meta", adTrackingCron("meta")],
  ["internal/ad-tracking-sync/tiktok", adTrackingCron("tiktok")],
  ["internal/ad-tracking-sync/google", adTrackingCron("google")],
  ["internal/ad-tracking-sync/snapchat", adTrackingCron("snapchat")],
  ["internal/meta-engagement-sync", internalMetaEngagementSyncHandler],
  ["internal/marketing-publish-tick", internalMarketingPublishTickHandler],
  ["internal/marketing-sms-tick",internalMarketingSmsTickHandler],
  ["marketing/sms-settings",marketingSmsSettingsHandler],
  ["internal/crm-window-reminder-tick", internalCrmWindowReminderTickHandler],
  ["internal/inbox-agent-tick", internalInboxAgentTickHandler],
  ["internal/agent-alerts-tick", internalAgentAlertsTickHandler],
  ["internal/sales-agent-alerts-tick", internalSalesAgentAlertsTickHandler],
  ["internal/sales-agent-backfill-tick", internalSalesAgentBackfillTickHandler],
  ["internal/pbx-ingest", internalPbxIngestHandler],
  ["internal/pbx-cdr", internalPbxCdrHandler],
  ["internal/pbx-transcript", internalPbxTranscriptHandler],
  ["internal/pbx-leads-tick", internalPbxLeadsTickHandler],
  ["internal/agent-idea-tick", internalAgentIdeaTickHandler],
  ["internal/inbox-auto-assign-tick", internalInboxAutoAssignTickHandler],
  ["attendance", attendanceHandler],
  ["device-agent", deviceAgentHandler],
  ["tracking/orders", trackingOrdersHandler],
  ["tracking/public", trackingPublicHandler],
  ["tracking/sms", trackingSmsHandler],
  ["tracking/delete", trackingDeleteHandler],
  ["tracking/settings", trackingSettingsHandler],
  ["integrations/tracking/orders", trackingIntegrationHandler],
  ["integrations/erpnext/sales-order", erpNextSalesOrderIntegrationHandler],
  ["integrations/erpnext/serial-no-status", erpNextVehicleStatusIntegrationHandler],
  ["integrations/erpnext/purchase-receipt-stock", erpNextPurchaseReceiptStockHandler],
  ["operations", operationsHandler],
  ["operations/legacy-history", legacyOperationsHistoryHandler],
  ["marketing", marketingHandler],
  ["agent", agentHandler],
  ["strategy-ideas", strategyIdeasHandler],
  ["strategy-assignments", strategyAssignmentsHandler],
  ["marketing/lead-forms", marketingLeadFormsHandler],
  ["marketing/instagram-media", instagramMediaHandler],
  ["marketing/google-drive-media", googleDriveMediaHandler],
  ["google-drive/connect", googleDriveRoute("connect")],
  ["google-drive/callback", googleDriveRoute("callback")],
  ["google-drive/status", googleDriveRoute("status")],
  ["marketing/platform-connections", platformConnectionsHandler],
  ["marketing/platform-connections/callback/meta", platformConnectionCallback("meta")],
  ["marketing/platform-connections/callback/tiktok", platformConnectionCallback("tiktok")],
  ["marketing/platform-connections/callback/youtube", platformConnectionCallback("youtube")],
  ["marketing/platform-connections/callback/google_ads", platformConnectionCallback("google_ads")],
  ["marketing/direct-publish", directPublishHandler],
  ["tiktok/callback", directSocialCallback("tiktok")],
  ["snapchat/callback", directSocialCallback("snapchat")],
  ["meta/callback", directSocialCallback("meta")],
  ["tiktok-ads/callback", directSocialCallback("tiktok_ads")],
  ["youtube/callback", directSocialCallback("youtube")],
  ["google-ads/callback", directSocialCallback("google_ads")],
  ["x-ads-callback", directSocialCallback("x_ads")],
  // MZJ Publisher (public multi-user TikTok posting): visitors authenticate with TikTok inside the handler, not with a platform account.
  ["publisher", publisherHandler],
  ["publisher/callback", publisherCallbackHandler],
  ["internal/publisher-cleanup", internalPublisherCleanupHandler],
  ["meta/data-deletion", metaDataDeletionHandler],
  ["activity", activityHandler],
  ["notifications", notificationsHandler],
  ["notification-settings", notificationSettingsHandler],
  ["data-management", dataManagementHandler],
  ["owners", ownersHandler],
  ["owners/public", ownersPublicHandler],
  ["website", websiteHandler],
]);

function valueAsPath(value: string | string[] | undefined) {
  if (Array.isArray(value)) return value.join("/");
  return String(value || "");
}

function resolveRoute(request: VercelRequest) {
  const rewrittenPath = valueAsPath(request.query.path);
  if (rewrittenPath) return rewrittenPath.replace(/^\/+|\/+$/g, "");

  const pathname = new URL(request.url || "/", "https://mzj.local").pathname;
  return pathname.replace(/^\/api\/?/, "").replace(/^\/+|\/+$/g, "");
}

export default async function handler(request: VercelRequest, response: VercelResponse) {
  const route = resolveRoute(request);
  ensureRequestId(request);

  if (!route || route === "index") {
    return response.status(200).json({ ok: true, service: "mzj-platform-api", version: "1.19.0" });
  }

  if (route.startsWith("strategy-integration/")) {
    return strategyIntegrationHandler(request, response, route.slice("strategy-integration/".length));
  }

  if (route === "integrations/media") {
    return integrationMediaHandler(request, response);
  }

  if (route === "integrations/tracking/orders") {
    return trackingIntegrationHandler(request, response);
  }

  if (route === "integrations/erpnext/sales-order") {
    return erpNextSalesOrderIntegrationHandler(request, response);
  }

  if (route === "integrations/erpnext/serial-no-status") {
    return erpNextVehicleStatusIntegrationHandler(request, response);
  }

  if (route === "integrations/erpnext/purchase-receipt-stock") {
    return erpNextPurchaseReceiptStockHandler(request, response);
  }

  if (route.startsWith("integrations/zoho/")) {
    request.query.zohoAction = route.slice("integrations/zoho/".length).split("/")[0];
    return zohoIntegrationHandler(request, response);
  }

  if (route === "integrations/lead-sources") return leadSourcesIntegrationHandler(request, response);
  if (route.startsWith("integrations/")) {
    const source = route.slice("integrations/".length).split("/")[0];
    request.query.source = source;
    return integrationHandler(request, response);
  }

  const routeHandler = routes.get(route);
  if (!routeHandler) {
    return response.status(404).json({ ok: false, error: "API route not found", route });
  }

  try {
    const requirement = resolveApiPermission(route, request);
    let authenticatedUser: PermissionUser | null = null;
    if (requirement) {
      const user = await requireUser(request, response);
      if (!user) return;
      authenticatedUser = user;
      const allowed = await requirePermissionForUser(request, response, user, requirement.code, requirement);
      if (!allowed) return;
    }
    const startedAt = Date.now();
    const result = await routeHandler(request, response);
    if (request.method && request.method !== "GET" && !["auth/login", "auth/logout", "setup/initialize", "activity"].includes(route)) {
      const user = authenticatedUser || await getSessionUser(request).catch(() => null);
      if (user) {
        const payload = request.body && typeof request.body === "object" ? request.body as Record<string, unknown> : {};
        await logApiWriteIfMissing({
          request,
          user,
          route,
          systemCode: requirement?.systemCode || route.split("/")[0] || "core",
          pageCode: requirement?.pageCode || null,
          permissionCode: requirement?.code || null,
          action: String(payload.action || requirement?.action || "").trim() || null,
          statusCode: response.statusCode,
          durationMs: Date.now() - startedAt,
        }).catch(() => undefined);
      }
    }
    return result;
  } catch (error) {
    console.error("Unhandled API route error", { route, error });
    if (response.headersSent) return;
    return response.status(500).json({ ok: false, error: "حدث خطأ غير متوقع في الخادم" });
  }
}
