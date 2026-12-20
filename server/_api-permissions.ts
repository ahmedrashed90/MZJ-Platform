import type { VercelRequest } from "@vercel/node";

export type ApiPermissionRequirement = { code: string; systemCode: string; pageCode?: string; action?: string };

function clean(value: unknown) { return String(value ?? "").trim(); }
function bool(value: unknown) { return value === true || value === 1 || String(value ?? "").toLowerCase() === "true"; }
function body(request: VercelRequest) {
  if (request.body && typeof request.body === "object") return request.body as Record<string, any>;
  if (typeof request.body === "string") { try { return JSON.parse(request.body || "{}"); } catch { return {}; } }
  return {};
}
function req(code: string, systemCode: string, pageCode?: string, action?: string): ApiPermissionRequirement { return { code, systemCode, pageCode, action }; }

function crmRequirement(route: string, request: VercelRequest): ApiPermissionRequirement {
  const method = request.method || "GET";
  const payload = body(request);
  if (route === "crm/dashboard") return req("crm.dashboard.view", "crm", "dashboard", "view");
  if (route === "crm/meta") return req("system.crm.access", "crm", "dashboard", "meta");
  if (route === "crm/leads") {
    if (method === "GET") return req("crm.database.view", "crm", "database", "list");
    if (method === "POST") return req("crm.customer.create", "crm", "manual_leads", "create");
    if (method === "DELETE") return req("crm.customer.delete", "crm", "database", "delete");
    // Updates can contain more than one independently-authorized change (for example status + note).
    // The gateway verifies access to the customer, then the CRM handler checks every changed field
    // against its exact permission after comparing the request with the stored row.
    return req("crm.customer.view", "crm", "database", "update");
  }
  if (route === "crm/history") return req("crm.finance_history.view", "crm", "finance_history", "view");
  if (route === "crm/sales") return req(method === "GET" ? "crm.customer.view" : "crm.customer.status.update", "crm", "database", method === "GET" ? "sales_history" : "record_sale");
  if (route === "crm/contacts") return method === "DELETE" ? req("crm.contacts.purge", "crm", "contacts", "purge") : req("crm.contacts.view", "crm", "contacts", "view");
  if (route === "crm/sheet-leads") return req("platform.superadmin", "core", "settings", "crm_sheet_import");
  if (route === "crm/manual-leads") {
    if (method === "GET") return req("crm.manual_leads.view", "crm", "manual_leads", "view");
    if (method === "POST") return req("crm.manual_lead.request", "crm", "manual_leads", "request");
    if (method === "DELETE") return req("crm.manual_lead.delete", "crm", "manual_leads", "delete");
    const action = clean(payload.action);
    if (action === "reject") return req("crm.manual_lead.reject", "crm", "manual_leads", "reject");
    if (action === "edit") return req("crm.customer.update", "crm", "manual_leads", "edit");
    return req("crm.manual_lead.duplicate.approve", "crm", "manual_leads", "approve");
  }
  if (route === "crm/conversations") {
    if (method === "GET") return req("crm.conversation.view", "crm", "inbox_agent", "view");
    const kind = clean(payload.messageType || payload.type || payload.kind);
    if (["image", "video", "file", "audio", "document"].includes(kind) || payload.attachmentUrl || payload.fileId) return req("crm.conversation.send_media", "crm", "inbox_agent", "send_media");
    if (payload.templateName || payload.templateCode || payload.template) return req("crm.conversation.send_template", "crm", "inbox_agent", "send_template");
    return req("crm.conversation.send_text", "crm", "inbox_agent", "send_text");
  }
  if (route === "crm/expiring-windows") return method === "GET" ? req("crm.conversation.view", "crm", "inbox_agent", "view") : req("crm.conversation.send_text", "crm", "inbox_agent", "send_text");
  if (route === "crm/conversation-agent") return req("crm.conversation.send_text", "crm", "inbox_agent", "send_text");
  if (route === "crm/inbox") return method === "GET" ? req("crm.inbox.view", "crm", "inbox", "view") : req("crm.conversation.classify", "crm", "inbox", "classify");
  if (route === "crm/inbox-agent") {
    if (method === "GET") return req("crm.inbox_agent.view", "crm", "inbox_agent", "view");
    if (method === "DELETE") return req("crm.conversation.mark_read", "crm", "inbox_agent", "delete_local");
    return req("crm.conversation.send_text", "crm", "inbox_agent", "send");
  }
  if (route === "crm/unread") return clean(payload.action) === "mark_unread" ? req("crm.conversation.mark_unread", "crm", "inbox_agent", "mark_unread") : req("crm.conversation.mark_read", "crm", "inbox_agent", "mark_read");
  if (route === "crm/reports" || route === "crm/representative-campaign-report") return req("crm.reports.view", "crm", "reports", "view");
  if (route === "crm/data-review") return req(method === "POST" && clean(payload.action) === "execute" ? "crm.data_review.execute" : "crm.data_review.view", "crm", "reports", clean(payload.action) || "view");
  if (route === "crm/kpi") {
    if (method === "GET") return req("crm.kpi.view", "crm", "kpi", "view");
    return req(method === "POST" ? "crm.kpi.rating.create" : "crm.kpi.rating.update", "crm", "kpi", "rating");
  }
  if (route === "crm/sales-agent") {
    // Tab permissions and the system-admin-only settings are enforced again inside the handler.
    return req("crm.sales_agent.view", "crm", "sales_agent", method === "GET" ? "view" : "settings");
  }
  if (route === "crm/transfer") return req("crm.customer.bulk_transfer", "crm", "database", "bulk_transfer");
  if (route === "crm/settings" || route === "crm/entry-routing" || route === "crm/automation-settings") {
    if (method === "GET") return req("settings.crm.view", "core", "settings", "crm_settings_view");
    return req("settings.crm.manage", "core", "settings", "crm_settings_manage");
  }
  if (route === "crm/media") return method === "GET" ? req("crm.conversation.download", "crm", "inbox_agent", "download") : req("crm.conversation.send_media", "crm", "inbox_agent", "upload");
  if (route === "crm/mersal-templates") return req(method === "GET" ? "settings.crm.view" : "settings.crm.manage", "core", "settings", "crm_templates");
  return req("system.crm.access", "crm", "dashboard", "access");
}

function operationsRequirement(request: VercelRequest): ApiPermissionRequirement {
  const method = request.method || "GET";
  const resource = clean(request.query.resource) || "meta";
  if (method === "GET") {
    const map: Record<string, string> = {
      meta: "system.operations.access", vehicles: "operations.inventory.view", vehicle: "operations.vehicle.view",
      movements: "operations.movements.view", transfers: "operations.transfers.view", approvals: "operations.approvals.view", sales_orders_followup: "operations.sales_orders_followup.view",
      sales_followup_approval_candidates: "platform.superadmin",
      dashboard_vehicles: "operations.inventory.view", dashboard_requests: "operations.transfers.view", dashboard_shortages: "operations.inventory.view",
    };
    return req(map[resource] || "system.operations.access", "operations", resource, "view");
  }
  const payload = body(request);
  const action = clean(payload.action);
  const map: Record<string, string> = {
    create_vehicle: "operations.vehicle.create", update_vehicle: "operations.vehicle.edit", delete_vehicle: "operations.vehicle.delete",
    archive_vehicle: "operations.vehicle.archive", import_vehicles: "operations.vehicle.import", move_vehicles: "operations.movement.create",
    create_transfer: "operations.transfer.create", transfer_action: "operations.request.receive_order", approval_action: "operations.approval.financial",
    save_setting: "settings.operations.manage", sales_followup_approval_action: "platform.superadmin",
  };
  if (action === "approval_action" && clean(payload.type) === "administrative") return req("operations.approval.administrative", "operations", "approvals", action);
  if (action === "move_vehicles" && clean(payload.newStatus) === "delivered") return req("operations.movement.delivered", "operations", "movement", action);
  if (action === "transfer_action") {
    const workflow = clean(payload.workflowAction || payload.transferAction || payload.status || payload.nextStatus);
    const workflowMap: Record<string, string> = {
      receive_order: "operations.request.receive_order", received: "operations.request.receive_order",
      send_car: "operations.request.send_car", sent: "operations.request.send_car",
      receive_car: "operations.request.receive_car", car_received: "operations.request.receive_car",
      finish_order: "operations.request.finish_order", completed: "operations.request.finish_order",
      delete: "operations.transfer.delete", cancel: "operations.transfer.cancel", reopen: "operations.transfer.reopen", rollback: "operations.request.rollback", skip: "operations.request.skip",
    };
    return req(workflowMap[workflow] || "operations.request.receive_order", "operations", "transfers", workflow || action);
  }
  return req(map[action] || "system.operations.access", "operations", resource, action || "write");
}

function marketingRequirement(request: VercelRequest): ApiPermissionRequirement {
  const method = request.method || "GET";
  const resource = clean(request.query.resource) || "dashboard";
  if (method === "GET") {
    const map: Record<string, string> = {
      meta: "system.marketing.access", dashboard: "marketing.dashboard.view", dashboard_version: "marketing.dashboard.view", database: "marketing.database.view", entity: "marketing.database.view",
      task: "marketing.task.view_assigned", packages: "marketing.packages.view", publish_prep: "marketing.publish_prep.view", youtube_publish_options: "marketing.publish_prep.view", engagement: "marketing.engagement.view", meta_ads: "marketing.engagement.view", campaign_report: "marketing.engagement.view", google_ads: "marketing.engagement.view", tiktok_ads: "marketing.engagement.view", tiktok_ads_builder: "marketing.campaign.create", monitoring: "marketing.monitoring.view",
      calendar: "marketing.calendar.view", receipt_calendar: "marketing.receipt_calendar.view", stock: "marketing.stock.view", subscriptions: "marketing.subscriptions.view", subscription_settings: "marketing.subscriptions.manage", subscription_history: "marketing.subscriptions.view",
      user_colors: "settings.marketing.view", platform_connections: "marketing.platforms.view", file: "marketing.file.download", campaign_code: "marketing.campaign.create",
      work_schema_status: "system.marketing.access", work_marketing_tracking: "marketing.idea_tracking.view",
    };
    return req(map[resource] || "system.marketing.access", "marketing", resource, "view");
  }
  const payload = body(request); const action = clean(payload.action);
  const map: Record<string, string> = {
    create_campaign: "marketing.campaign.create", create_funnel: "system.marketing.access", create_agenda: "marketing.agenda.create", receive_task: "marketing.task.receive",
    upload_template: "system.marketing.access", review_template: "marketing.task_template.approve", toggle_task_action: "system.marketing.access", complete_task: "system.marketing.access",
    attach_final_file: "system.marketing.access", prepare_final_upload: "system.marketing.access", commit_final_file_upload: "system.marketing.access", cancel_final_upload: "system.marketing.access", attach_final_media_group: "system.marketing.access", delete_first_file: "marketing.task.final_file.upload",
    move_to_publishing: "system.marketing.access", save_publish_prep: "marketing.publish_prep.manage", create_manual_publish_entry: "marketing.publish_prep.manage", discard_manual_publish_entry: "marketing.publish_prep.manage", publish_now: "marketing.publish.now", save_result_file: "marketing.file.upload", refresh_engagement: "marketing.engagement.refresh", refresh_meta_engagement_metrics: "marketing.engagement.refresh", sync_meta_engagement: "marketing.engagement.refresh", subscribe_engagement_webhooks: "marketing.engagement.subscribe", manage_engagement_item: "marketing.publish.now",
    google_ads_create_search: "marketing.campaign.create", google_ads_campaign_status: "marketing.campaign.edit",
    tiktok_ads_link: "marketing.campaign.edit", tiktok_ads_disconnect: "marketing.campaign.edit", tiktok_ads_campaign_status: "marketing.campaign.edit", tiktok_ads_create_campaign: "marketing.campaign.create", tiktok_ads_create_adgroup: "marketing.campaign.create", tiktok_ads_create_ad: "marketing.campaign.create",
    archive_entity: "marketing.campaign.archive", delete_entity: "marketing.campaign.delete",
    create_photo_request: "marketing.photo_request.create", delete_photo_request: "marketing.photo_request.create", complete_photo_request: "marketing.photo_request.complete", mark_stock_photographed: "marketing.photo_request.complete", create_raw_folders: "marketing.campaign.create",
    save_department: "settings.marketing.manage", save_assignment_action: "settings.marketing.manage", save_creative_type: "settings.marketing.manage",
    save_campaign_type: "settings.marketing.manage", save_platform: "settings.marketing.manage", delete_setting: "settings.marketing.manage", save_package: "settings.marketing.manage",
    save_subscription: "marketing.subscriptions.manage", delete_subscription: "marketing.subscriptions.manage", renew_subscription: "marketing.subscriptions.renew",
    save_user_colors: "settings.marketing.manage", migrate_r2_storage_names: "platform.superadmin", work_upgrade_schema: "platform.superadmin", work_remove_item_format: "marketing.task.review",
    work_save_campaign_goal: "settings.marketing.manage", work_delete_campaign_goal: "settings.marketing.manage",
    work_save_campaign_platform_goals: "system.marketing.access", work_approve_plan_executor_dates: "system.marketing.access",
  };
  if (action === "prepare_upload" || action === "mark_file_ready") {
    const category = clean(payload.category);
    if (category === "task-template") return req("system.marketing.access", "marketing", "dashboard", action);
    if (category === "final-file" || category === "first-file") return req("marketing.task.final_file.upload", "marketing", "dashboard", action);
    return req("marketing.file.upload", "marketing", resource, action);
  }
  if (action === "review_template") {
    const review = clean(payload.reviewAction);
    return req(review === "approve" ? "marketing.task_template.approve" : "marketing.task_template.reject", "marketing", "dashboard", review);
  }
  if (action === "delete_entity") {
    return req(clean(payload.sourceType) === "agenda" ? "marketing.agenda.delete" : "marketing.campaign.delete", "marketing", "database", action);
  }
  if (action === "save_links") {
    return req(clean(payload.sourceType) === "agenda" ? "marketing.agenda.edit" : "marketing.campaign.edit", "marketing", "database", action);
  }
  if (action === "save_campaign_budgets") {
    return req("marketing.campaign.edit", "marketing", "database", action);
  }
  return req(map[action] || "system.marketing.access", "marketing", resource, action || "write");
}

function trackingRequirement(route: string, request: VercelRequest): ApiPermissionRequirement | null {
  if (route === "tracking/public") return null;
  const method = request.method || "GET"; const payload = body(request);
  if (route === "tracking/orders") {
    if (method === "GET") return req(clean(request.query.archived) === "true" ? "tracking.archive.view" : "tracking.orders.view", "tracking", "orders", "view");
    const action = clean(payload.action);
    if (action === "archive_order") return req(bool(payload.archived) ? "tracking.order.archive" : "tracking.order.restore", "tracking", "orders", action);
    return req("tracking.order.open", "tracking", "orders", action || "write");
  }
  if (route === "tracking/sms") return req("tracking.sms.send", "tracking", "orders", "sms");
  if (route === "tracking/delete") return req(method === "GET" ? "tracking.delete.view" : clean(payload.action) === "delete_deleted_record" ? "tracking.order.deleted.restore" : "tracking.order.delete", "tracking", "delete", "delete");
  if (route === "tracking/settings") return req(method === "GET" ? "settings.tracking.view" : "settings.tracking.manage", "core", "settings", method === "GET" ? "tracking_view" : "tracking_manage");
  return req("system.tracking.access", "tracking", "orders", "access");
}

export function resolveApiPermission(route: string, request: VercelRequest): ApiPermissionRequirement | null {
  if (route === "marketing/unified-reports") return req(request.method === "GET" ? "marketing.campaign_reports.view" : "marketing.campaign.edit", "marketing", "campaign_reports", request.method === "GET" ? "view" : "merge");
  if (route === "campaign-insights") return clean(request.query.view) === "crm"
    ? req("crm.reports.view", "crm", "reports", "campaign_insights")
    : req("marketing.dashboard.view", "marketing", "campaign_reports", "campaign_insights");
  if (route === "data-management") return req("platform.superadmin", "core", "settings", "data_management");
  if (["auth/login", "auth/logout", "auth/me", "setup/status", "setup/initialize", "tracking/public", "owners/public", "crm/cash-qr"].includes(route)) return null;
  if (route === "owners") {
    const payload = body(request);
    const ownersAction = clean(payload.action);
    if (["lookup_redemption", "confirm_redemption"].includes(ownersAction)) {
      return req("owners.community.manage", "core", "owners_community", ownersAction);
    }
    const settingsScope = clean(request.query.scope) === "settings" || ["save_settings", "save_points_settings"].includes(ownersAction);
    if (settingsScope) {
      return req(
        request.method === "GET" ? "settings.owners.view" : "settings.owners.manage",
        "core",
        "settings",
        request.method === "GET" ? "owners_view" : "owners_manage",
      );
    }
    return req(
      request.method === "GET" ? "owners.community.view" : "owners.community.manage",
      "core",
      "owners_community",
      request.method === "GET" ? "view" : "manage",
    );
  }
  if (route === "agent") {
    if (request.method === "GET") return req("marketing.agent.view", "marketing", "agent", "view");
    const agentAction = clean(body(request).action);
    if (agentAction === "decide" || agentAction === "platformfit_apply" || agentAction === "suggest_cars" || agentAction === "submit_taskdraft" || agentAction === "taskdraft_step") return req("marketing.agent.decide", "marketing", "agent", agentAction);
    if (agentAction.startsWith("experience_") || agentAction === "knowledge_save" || agentAction === "knowledge_reset") return req("marketing.agent.train", "marketing", "agent", agentAction);
    return req("marketing.agent.chat", "marketing", "agent", "chat");
  }
  if (route === "strategy-assignments") {
    return request.method === "GET"
      ? req("marketing.assignments.view", "marketing", "assignments", "view")
      : req("marketing.assignments.create", "marketing", "assignments", clean(body(request).action) || "create");
  }
  if (route === "strategy-ideas") {
    return request.method === "GET"
      ? req("marketing.ideas.view", "marketing", "ideas", "view")
      : req("marketing.ideas.review", "marketing", "ideas", "review");
  }
  if (route === "website") return req("website.stock.view", "website", "stock", "view");
  if (route === "access-control" || route === "users" || route === "meta") return null;
  if (route === "dashboard") return req("platform.dashboard.view", "core", "dashboard", "view");
  if (route === "activity" && request.method === "GET") return req("platform.activity.view", "core", "activity", "view");
  if (route === "crm/mersal-users") return null;
  if (route.startsWith("crm/")) return crmRequirement(route, request);
  if (route === "operations") return operationsRequirement(request);
  if (route === "marketing/instagram-media") return null;
  if (route === "marketing") return marketingRequirement(request);
  if (route === "marketing/platform-connections") return req(request.method === "GET" ? "marketing.platforms.view" : "marketing.connections.manage", "marketing", "platforms", request.method === "GET" ? "view" : "manage");
  if (route.startsWith("marketing/platform-connections/callback/")) return null;
  if (route === "marketing/direct-publish") {
    const action = clean(body(request).action);
    if (request.method === "GET") return req("marketing.platforms.view", "marketing", "platforms", "direct_publish_view");
    if (["start_oauth", "disconnect", "meta_select_page", "tiktok_ads_connect", "tiktok_ads_disconnect"].includes(action)) return req("marketing.connections.manage", "marketing", "platforms", "direct_publish_connect");
    if (["prepare_media", "cancel_draft", "tiktok_creator_info", "publish", "continue_upload"].includes(action)) return req("marketing.publish.now", "marketing", "publish_prep", "direct_publish");
    return req("marketing.platforms.view", "marketing", "platforms", "direct_publish_view");
  }
  // OAuth return URLs and Meta's signed data-deletion callback authenticate inside their handlers.
  if (route === "tiktok/callback" || route === "tiktok-ads/callback" || route === "snapchat/callback" || route === "youtube/callback" || route === "google-ads/callback" || route === "x-ads-callback" || route === "meta/callback" || route === "meta/data-deletion") return null;
  // MZJ Publisher is the public TikTok posting product: visitors authenticate with TikTok inside its own handler, never with a platform account.
  if (route === "publisher" || route === "publisher/callback") return null;
  if (route.startsWith("tracking/")) return trackingRequirement(route, request);
  return null;
}
