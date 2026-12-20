import { useEffect, useRef, useState } from "react";
import {
  AddressBook,
  ArrowClockwise,
  ArrowRight,
  Buildings,
  Car,
  CaretDown,
  CaretUp,
  ChatCircleDots,
  CheckCircle,
  ClockCounterClockwise,
  CurrencyCircleDollar,
  IdentificationCard,
  MagnifyingGlass,
  NotePencil,
  Phone,
  Plus,
  Receipt,
  Storefront,
  Trash,
  UserCircle,
  UsersThree,
  X,
} from "@phosphor-icons/react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useEscapeToClose } from "../../components/useEscapeToClose";
import { financeProfileValue } from "../../../shared/lead-form-crm-fields";
import { LeadDrawer } from "../components/LeadDrawer";
import { crmFetch, departmentLabel, formatDate, queryString } from "../api";
import { sourceLabel } from "../sourceCatalog";
import type { CrmLead, CrmMeta, CrmUserOption } from "../types";

type ContactRow = {
  id: string;
  display_name?: string | null;
  primary_phone?: string | null;
  primary_phone_normalized?: string | null;
  all_phones?: string[];
  customer_name?: string | null;
  status_label?: string | null;
  department_code?: string | null;
  branch_code?: string | null;
  source_code?: string | null;
  source_name?: string | null;
  assigned_name?: string | null;
  leads_count?: number;
  requests_count?: number;
  open_requests_count?: number;
  conversations_count?: number;
  sales_orders_count?: number;
  sold_vehicles_count?: number;
  total_sales_amount?: number;
  last_sale_at?: string | null;
  last_activity_at?: string | null;
  other_names?: string | null;
  all_lead_names?: string | null;
};

type SalesVehicle = {
  id: string;
  itemNo?: string | null;
  vin?: string | null;
  itemType?: string | null;
  itemCategory?: string | null;
  itemModel?: string | null;
  interiorColor?: string | null;
  exteriorColor?: string | null;
  dealer?: string | null;
  qty?: number;
  unitPrice?: number;
  itemValue?: number;
  totalInclVat?: number;
  operationsStatusCode?: string | null;
  isCancelled?: boolean;
};

type SalesOrder = {
  id: string;
  sales_order_no: string;
  erp_status?: string | null;
  erp_event?: string | null;
  erp_sales_person?: string | null;
  order_date?: string | null;
  delivery_date?: string | null;
  platform_user_id?: string | null;
  platform_user_name?: string | null;
  platform_department_name?: string | null;
  platform_department_code?: string | null;
  platform_branch_name?: string | null;
  platform_branch_code?: string | null;
  erp_branch?: string | null;
  subtotal_before_tax?: number;
  tax_value?: number;
  total_incl_vat?: number;
  registration_fee?: number;
  is_cancelled?: boolean;
  cancelled_at?: string | null;
  cancellation_reason?: string | null;
  vehicle_qty?: number;
  vehicles?: SalesVehicle[];
  received_at?: string | null;
};

type ContactProfile = {
  contact: any;
  identities: any[];
  leads: any[];
  requests: any[];
  conversations: any[];
  messages: any[];
  events: any[];
  ownership: any[];
  notes: any[];
  salesOrders: SalesOrder[];
  salesSummary: {
    ordersCount: number;
    allOrdersCount: number;
    cancelledOrdersCount: number;
    soldVehiclesCount: number;
    subtotalBeforeTax: number;
    taxValue: number;
    registrationFee: number;
    totalSalesAmount: number;
    lastSaleAt?: string | null;
  };
  aliases?: string[];
  mergeHistory?: Array<{merged_contact_id:string;merged_at:string;note:string}>;
  canPurge: boolean;
  canManageSalesOrders: boolean;
};

type SalesOrderVehicleDraft = {
  id: string;
  label: string;
  qty: string;
  unitPrice: string;
  itemValue: string;
  totalInclVat: string;
};

type SalesOrderEditDraft = {
  salespersonId: string;
  orderDate: string;
  deliveryDate: string;
  subtotalBeforeTax: string;
  taxValue: string;
  registrationFee: string;
  totalInclVat: string;
  vehicles: SalesOrderVehicleDraft[];
};

type SalesOrderCreateDraft = {
  salespersonId: string;
  orderDate: string;
  deliveryDate: string;
  vehicleQty: string;
  vehicleDescription: string;
  vehicleModel: string;
  vin: string;
  subtotalBeforeTax: string;
  taxValue: string;
  registrationFee: string;
  totalInclVat: string;
};

const pageSize = 50;
const salesDepartmentCodes = new Set(["cash_sales", "finance_sales", "wholesale", "wholesale_sales"]);
const money = new Intl.NumberFormat("ar-SA-u-nu-latn", { style: "currency", currency: "SAR", maximumFractionDigits: 2 });
const number = new Intl.NumberFormat("ar-SA-u-nu-latn");

function text(value: unknown) {
  return String(value ?? "").trim() || "—";
}

function dateInput(value: unknown) {
  const raw = String(value ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : "";
}

function numberInput(value: unknown) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? String(parsed) : "0";
}

function riyadhDateInput() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function isSalesperson(user: CrmUserOption) {
  const primary = String(user.primary_department_code || "").trim();
  const departments = Array.isArray(user.department_codes) ? user.department_codes : [];
  return user.can_receive_leads !== false && (salesDepartmentCodes.has(primary) || (!primary && departments.some((code) => salesDepartmentCodes.has(code))));
}

function salespersonOptionLabel(user: CrmUserOption) {
  const department = user.primary_department_name || user.departments?.[0] || "";
  const branch = user.primary_branch_name || user.branches?.[0] || "";
  return [user.full_name, department, branch].filter(Boolean).join(" - ");
}

function latestLead(profile: ContactProfile | null) {
  return profile?.leads?.find((lead) => !lead.is_deleted) || profile?.leads?.[0] || null;
}

function contactStatusTone(value?: string | null) {
  switch (String(value || "").trim()) {
    case "تم البيع": return "sold";
    case "غير مؤهل": return "unqualified";
    case "عميل جديد": return "new";
    case "مؤهل": return "qualified";
    default: return "default";
  }
}

function contactBranchName(value?: string | null) {
  const branch = String(value || "").trim();
  const names: Record<string, string> = {
    hall: "الصالة", multaqa: "الملتقى", qadisiyah: "القادسية",
    wholesale: "الجملة", wholesale_sales: "الجملة", online: "أونلاين",
  };
  return names[branch.toLowerCase()] || text(branch);
}


function SummaryCard({ icon: Icon, label, value, sub }: { icon: typeof AddressBook; label: string; value: string; sub?: string }) {
  return <article className="crm-contact-summary-card"><span><Icon size={21} weight="duotone" /></span><div><small>{label}</small><strong>{value}</strong>{sub ? <p>{sub}</p> : null}</div></article>;
}

export function CrmContactsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const contactId = searchParams.get("contact") || "";
  const [rows, setRows] = useState<ContactRow[]>([]);
  const [summary, setSummary] = useState<any>({});
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState(searchParams.get("q") || "");
  const [appliedQ, setAppliedQ] = useState(searchParams.get("q") || "");
  const [page, setPage] = useState(Math.max(1, Number(searchParams.get("page") || 1)));
  const [loading, setLoading] = useState(true);
  const [statsLoading, setStatsLoading] = useState(false);
  const [statsReady, setStatsReady] = useState(false);
  const [statsError, setStatsError] = useState("");
  const [error, setError] = useState("");
  const [profile, setProfile] = useState<ContactProfile | null>(null);
  const [conversationLead, setConversationLead] = useState<CrmLead | null>(null);
  const [conversationMeta, setConversationMeta] = useState<CrmMeta | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [confirmPhone, setConfirmPhone] = useState("");
  const [purgeError, setPurgeError] = useState("");
  const [purging, setPurging] = useState(false);
  const [editingOrder, setEditingOrder] = useState<SalesOrder | null>(null);
  const [orderDraft, setOrderDraft] = useState<SalesOrderEditDraft | null>(null);
  const [orderEditError, setOrderEditError] = useState("");
  const [savingOrder, setSavingOrder] = useState(false);
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [createOrderDraft, setCreateOrderDraft] = useState<SalesOrderCreateDraft | null>(null);
  const [createOrderError, setCreateOrderError] = useState("");
  const [creatingSalesOrder, setCreatingSalesOrder] = useState(false);
  const [salesUsers, setSalesUsers] = useState<CrmUserOption[] | null>(null);
  const [salesUsersLoading, setSalesUsersLoading] = useState(false);
  const [salesUsersError, setSalesUsersError] = useState("");
  const [deletingOrder, setDeletingOrder] = useState<SalesOrder | null>(null);
  const [deleteOrderConfirmation, setDeleteOrderConfirmation] = useState("");
  const [deleteOrderError, setDeleteOrderError] = useState("");
  const [deletingSalesOrder, setDeletingSalesOrder] = useState(false);
  const openedFromList = useRef(false);
  const listScroll = useRef(0);
  const listRequestSequence = useRef(0);
  const statsRequestSequence = useRef(0);
  const listAbort = useRef<AbortController | null>(null);
  const statsAbort = useRef<AbortController | null>(null);

  useEscapeToClose(Boolean(contactId && !conversationLead && !purgeOpen && !editingOrder && !creatingOrder && !deletingOrder), () => closeProfile());
  useEscapeToClose(purgeOpen, () => setPurgeOpen(false));
  useEscapeToClose(Boolean(editingOrder), () => { setEditingOrder(null); setOrderDraft(null); setOrderEditError(""); });
  useEscapeToClose(creatingOrder, () => { setCreatingOrder(false); setCreateOrderDraft(null); setCreateOrderError(""); });
  useEscapeToClose(Boolean(deletingOrder), () => { setDeletingOrder(null); setDeleteOrderConfirmation(""); setDeleteOrderError(""); });

  async function loadStats() {
    const requestId = ++statsRequestSequence.current;
    statsAbort.current?.abort();
    const controller = new AbortController();
    statsAbort.current = controller;
    setStatsLoading(true);
    setStatsError("");
    try {
      const result = await crmFetch<{ total: number; summary: any }>(`/api/crm/contacts${queryString({ q: appliedQ, mode: "stats" })}`, { signal: controller.signal });
      if (requestId !== statsRequestSequence.current) return;
      setTotal(Number(result.total || 0));
      setSummary(result.summary || {});
      setStatsReady(true);
    } catch (failure) {
      if (requestId === statsRequestSequence.current) {
        setStatsError(failure instanceof Error ? failure.message : "تعذر تحديث عدادات جهات الاتصال");
      }
    } finally {
      if (requestId === statsRequestSequence.current) { statsAbort.current = null; setStatsLoading(false); }
    }
  }

  async function loadList(refreshStats = false) {
    // Only fetch the visible page. Counts run independently, so the table never
    // waits for the six global CRM statistics or a whole-database count.
    if (refreshStats && statsReady) void loadStats();
    const requestId = ++listRequestSequence.current;
    listAbort.current?.abort();
    const controller = new AbortController();
    listAbort.current = controller;
    setLoading(true);
    setError("");
    try {
      const result = await crmFetch<{ rows: ContactRow[] }>(`/api/crm/contacts${queryString({ q: appliedQ, limit: pageSize, offset: (page - 1) * pageSize, mode: "rows" })}`, { signal: controller.signal });
      if (requestId === listRequestSequence.current) setRows(result.rows || []);
    } catch (failure) {
      if (requestId === listRequestSequence.current) {
        setError(failure instanceof Error ? failure.message : "تعذر تحميل جهات الاتصال");
      }
    } finally {
      if (requestId === listRequestSequence.current) { listAbort.current = null; setLoading(false); }
    }
  }

  async function loadProfile(id: string) {
    setProfileLoading(true);
    setError("");
    try {
      const result = await crmFetch<ContactProfile>(`/api/crm/contacts${queryString({ id })}`);
      setProfile(result);
      setExpandedOrderId(result.salesOrders?.[0]?.id || null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "تعذر تحميل ملف جهة الاتصال");
      setProfile(null);
    } finally {
      setProfileLoading(false);
    }
  }

  useEffect(() => {
    setRows([]);
    void loadList();
    return () => { ++listRequestSequence.current; listAbort.current?.abort(); };
  }, [appliedQ, page]);
  useEffect(() => {
    // Counters are heavy (whole-database count + six global statistics), so they
    // never run on their own: only when the user presses «تحميل الإحصائيات».
    setStatsReady(false);
    setStatsLoading(false);
    setStatsError("");
    return () => { ++statsRequestSequence.current; statsAbort.current?.abort(); };
  }, [appliedQ]);
  useEffect(() => {
    setConversationLead(null);
    if (contactId) void loadProfile(contactId);
    else {
      setProfile(null);
      window.requestAnimationFrame(() => window.scrollTo({ top: listScroll.current, behavior: "auto" }));
    }
  }, [contactId]);
  useEffect(() => {
    if (!contactId) return;
    const root = document.documentElement;
    const body = document.body;
    const previousRootOverflow = root.style.overflow;
    const previousBodyOverflow = body.style.overflow;
    root.style.overflow = "hidden";
    body.style.overflow = "hidden";
    return () => {
      root.style.overflow = previousRootOverflow;
      body.style.overflow = previousBodyOverflow;
    };
  }, [contactId]);

  function applySearch() {
    const next = new URLSearchParams(searchParams);
    const value = q.trim();
    if (value) next.set("q", value); else next.delete("q");
    next.set("page", "1");
    next.delete("contact");
    setSearchParams(next, { replace: true });
    setAppliedQ(value);
    setPage(1);
  }

  function changePage(nextPage: number) {
    const maxPage = statsReady && !statsLoading ? Math.max(1, Math.ceil(total / pageSize)) : page + (rows.length === pageSize ? 1 : 0);
    const safe = Math.max(1, Math.min(maxPage, nextPage));
    const next = new URLSearchParams(searchParams);
    next.set("page", String(safe));
    next.delete("contact");
    setSearchParams(next, { replace: true });
    setPage(safe);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openProfile(id: string) {
    listScroll.current = window.scrollY;
    openedFromList.current = true;
    const next = new URLSearchParams(searchParams);
    next.set("contact", id);
    setSearchParams(next, { replace: false });
  }

  function closeProfile() {
    if (!contactId) return;
    if (openedFromList.current) {
      openedFromList.current = false;
      navigate(-1);
      return;
    }
    const next = new URLSearchParams(searchParams);
    next.delete("contact");
    setSearchParams(next, { replace: true });
  }

  async function loadSalesUsers(force = false) {
    if (!force && (salesUsers !== null || salesUsersLoading)) return;
    setSalesUsersLoading(true);
    setSalesUsersError("");
    try {
      const result = await crmFetch<CrmMeta>("/api/crm/meta");
      setSalesUsers((result.users || []).filter(isSalesperson).sort((a, b) => a.full_name.localeCompare(b.full_name, "ar")));
    } catch (failure) {
      setSalesUsers(null);
      setSalesUsersError(failure instanceof Error ? failure.message : "تعذر تحميل قائمة المناديب");
    } finally {
      setSalesUsersLoading(false);
    }
  }

  function openOrderCreator() {
    setCreatingOrder(true);
    setCreateOrderError("");
    setSalesUsersError("");
    setCreateOrderDraft({
      salespersonId: "",
      orderDate: riyadhDateInput(),
      deliveryDate: "",
      vehicleQty: "1",
      vehicleDescription: "",
      vehicleModel: "",
      vin: "",
      subtotalBeforeTax: "0",
      taxValue: "0",
      registrationFee: "0",
      totalInclVat: "",
    });
    void loadSalesUsers();
  }

  function updateCreateOrderDraft(field: keyof SalesOrderCreateDraft, value: string) {
    setCreateOrderDraft((current) => current ? { ...current, [field]: value } : current);
    if (createOrderError) setCreateOrderError("");
  }

  async function createSalesOrder() {
    if (!profile || !createOrderDraft) return;
    if (!createOrderDraft.salespersonId) {
      setCreateOrderError("اختر المندوب المسؤول عن طلب البيع");
      return;
    }
    if (!createOrderDraft.orderDate) {
      setCreateOrderError("اختر تاريخ طلب البيع");
      return;
    }
    const qty = Number(createOrderDraft.vehicleQty);
    if (!Number.isInteger(qty) || qty < 1) {
      setCreateOrderError("عدد السيارات يجب أن يكون عددًا صحيحًا واحدًا أو أكثر");
      return;
    }
    setCreatingSalesOrder(true);
    setCreateOrderError("");
    try {
      const result = await crmFetch<{ orderId: string; salesOrderNo: string; message: string }>("/api/crm/contacts", {
        method: "POST",
        body: JSON.stringify({
          action: "create_sales_order",
          contactId: profile.contact.id,
          order: createOrderDraft,
        }),
      });
      setCreatingOrder(false);
      setCreateOrderDraft(null);
      await Promise.all([loadProfile(profile.contact.id), loadList(true)]);
      setExpandedOrderId(result.orderId);
    } catch (failure) {
      setCreateOrderError(failure instanceof Error ? failure.message : "تعذر إنشاء طلب البيع");
    } finally {
      setCreatingSalesOrder(false);
    }
  }

  async function purgeContact() {
    if (!profile) return;
    const confirmation = confirmPhone.trim();
    setPurging(true);
    setError("");
    setPurgeError("");
    try {
      await crmFetch(`/api/crm/contacts${queryString({ id: profile.contact.id })}`, {
        method: "DELETE",
        headers: { "x-mzj-contact-purge-confirmation": confirmation },
        body: JSON.stringify({ id: profile.contact.id, confirmPhone: confirmation }),
      });
      setPurgeOpen(false);
      setConfirmPhone("");
      setPurgeError("");
      setProfile(null);
      openedFromList.current = false;
      const next = new URLSearchParams(searchParams);
      next.delete("contact");
      setSearchParams(next, { replace: true });
      await loadList(true);
    } catch (failure) {
      setPurgeError(failure instanceof Error ? failure.message : "تعذر حذف الملف");
    } finally {
      setPurging(false);
    }
  }

  function openOrderEditor(order: SalesOrder) {
    setEditingOrder(order);
    setOrderEditError("");
    setSalesUsersError("");
    setOrderDraft({
      salespersonId: String(order.platform_user_id || ""),
      orderDate: dateInput(order.order_date),
      deliveryDate: dateInput(order.delivery_date),
      subtotalBeforeTax: numberInput(order.subtotal_before_tax),
      taxValue: numberInput(order.tax_value),
      registrationFee: numberInput(order.registration_fee),
      totalInclVat: numberInput(order.total_incl_vat),
      vehicles: (order.vehicles || []).map((vehicle, index) => ({
        id: vehicle.id,
        label: [vehicle.vin, vehicle.itemType || vehicle.itemCategory || vehicle.itemNo, vehicle.itemModel].filter(Boolean).join(" · ") || `السيارة رقم ${index + 1}`,
        qty: numberInput(vehicle.qty || 1),
        unitPrice: numberInput(vehicle.unitPrice),
        itemValue: numberInput(vehicle.itemValue),
        totalInclVat: numberInput(vehicle.totalInclVat),
      })),
    });
    void loadSalesUsers();
  }

  function updateOrderDraft(field: keyof Omit<SalesOrderEditDraft, "vehicles">, value: string) {
    setOrderDraft((current) => current ? { ...current, [field]: value } : current);
    if (orderEditError) setOrderEditError("");
  }

  function updateVehicleDraft(id: string, field: keyof Omit<SalesOrderVehicleDraft, "id" | "label">, value: string) {
    setOrderDraft((current) => current ? {
      ...current,
      vehicles: current.vehicles.map((vehicle) => vehicle.id === id ? { ...vehicle, [field]: value } : vehicle),
    } : current);
    if (orderEditError) setOrderEditError("");
  }

  async function saveSalesOrder() {
    if (!profile || !editingOrder || !orderDraft) return;
    if (!orderDraft.salespersonId) {
      setOrderEditError("اختر المندوب المسؤول عن طلب البيع");
      return;
    }
    setSavingOrder(true);
    setOrderEditError("");
    try {
      await crmFetch("/api/crm/contacts", {
        method: "PATCH",
        body: JSON.stringify({
          action: "update_sales_order",
          contactId: profile.contact.id,
          orderId: editingOrder.id,
          order: {
            salespersonId: orderDraft.salespersonId,
            orderDate: orderDraft.orderDate,
            deliveryDate: orderDraft.deliveryDate,
            subtotalBeforeTax: orderDraft.subtotalBeforeTax,
            taxValue: orderDraft.taxValue,
            registrationFee: orderDraft.registrationFee,
            totalInclVat: orderDraft.totalInclVat,
          },
          vehicles: orderDraft.vehicles.map((vehicle) => ({
            id: vehicle.id,
            qty: vehicle.qty,
            unitPrice: vehicle.unitPrice,
            itemValue: vehicle.itemValue,
            totalInclVat: vehicle.totalInclVat,
          })),
        }),
      });
      const updatedOrderId = editingOrder.id;
      setEditingOrder(null);
      setOrderDraft(null);
      await Promise.all([loadProfile(profile.contact.id), loadList(true)]);
      setExpandedOrderId(updatedOrderId);
    } catch (failure) {
      setOrderEditError(failure instanceof Error ? failure.message : "تعذر تعديل طلب البيع");
    } finally {
      setSavingOrder(false);
    }
  }

  function openOrderDelete(order: SalesOrder) {
    setDeletingOrder(order);
    setDeleteOrderConfirmation("");
    setDeleteOrderError("");
  }

  async function deleteSalesOrder() {
    if (!profile || !deletingOrder) return;
    const confirmation = deleteOrderConfirmation.trim();
    setDeletingSalesOrder(true);
    setDeleteOrderError("");
    try {
      await crmFetch(`/api/crm/contacts${queryString({ resource: "sales_order", id: deletingOrder.id, contactId: profile.contact.id })}`, {
        method: "DELETE",
        headers: { "x-mzj-sales-order-delete-confirmation": confirmation },
        body: JSON.stringify({
          contactId: profile.contact.id,
          orderId: deletingOrder.id,
          confirmation,
        }),
      });
      setDeletingOrder(null);
      setDeleteOrderConfirmation("");
      await Promise.all([loadProfile(profile.contact.id), loadList(true)]);
    } catch (failure) {
      setDeleteOrderError(failure instanceof Error ? failure.message : "تعذر حذف طلب البيع");
    } finally {
      setDeletingSalesOrder(false);
    }
  }

  function openContactConversation(lead: CrmLead) {
    // Open the existing conversation drawer directly: sold leads are not in the dashboard list.
    setConversationLead(lead);
    if (!conversationMeta) {
      void crmFetch<CrmMeta>("/api/crm/meta").then(setConversationMeta).catch((failure) => {
        console.warn("تعذر تحميل إعدادات محادثة العميل", failure);
      });
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const firstVisible = rows.length ? (page - 1) * pageSize + 1 : 0;
  const lastVisible = rows.length ? (page - 1) * pageSize + rows.length : 0;
  const nextPageAvailable = statsReady && !statsLoading ? page < totalPages : rows.length === pageSize;
  const lead = latestLead(profile);
  const contactName = profile ? text(profile.contact.display_name || lead?.customer_name) : "";

  return <div className="crm-page crm-contacts-page-v2">
    {error ? <div className="crm-error-banner">{error}</div> : null}
    {statsError ? <div className="crm-error-banner">تعذر تحميل الإحصائيات: {statsError} <button type="button" className="crm-secondary-button compact" onClick={() => void loadStats()}>إعادة المحاولة</button></div> : null}

    {!statsReady ? <div className="crm-contact-stats-lazy"><button type="button" className="crm-secondary-button compact" disabled={statsLoading} onClick={() => void loadStats()}>{statsLoading ? "جاري تحميل الإحصائيات…" : "تحميل الإحصائيات والإجمالي"}</button></div> : null}
    <section className="crm-contact-overview-grid" aria-busy={statsLoading}>
      <SummaryCard icon={AddressBook} label="إجمالي جهات الاتصال" value={statsReady ? number.format(Number(summary.total_contacts || 0)) : "—"} />
      <SummaryCard icon={ClockCounterClockwise} label="لديها طلبات مفتوحة" value={statsReady ? number.format(Number(summary.open_contacts || 0)) : "—"} />
      <SummaryCard icon={CheckCircle} label="لديها طلبات منتهية" value={statsReady ? number.format(Number(summary.completed_contacts || 0)) : "—"} />
      <SummaryCard icon={ChatCircleDots} label="لديها محادثات" value={statsReady ? number.format(Number(summary.contacts_with_conversations || 0)) : "—"} />
      <SummaryCard icon={Car} label="إجمالي السيارات المباعة" value={statsReady ? number.format(Number(summary.total_sold_vehicles || 0)) : "—"} />
      <SummaryCard icon={Receipt} label="إجمالي طلبات البيع" value={statsReady ? number.format(Number(summary.total_sales_orders || 0)) : "—"} />
    </section>

    <section className="crm-contact-list-shell">
      <form className="crm-contact-search-v2" onSubmit={(event) => { event.preventDefault(); applySearch(); }}>
        <label><MagnifyingGlass size={20} /><input value={q} onChange={(event) => setQ(event.target.value)} aria-label="بحث عن جهة اتصال" placeholder="ابحث بالاسم، رقم الجوال، الحالة، طلب البيع أو الملاحظات" /></label>
        <button type="submit" className="crm-primary-button"><MagnifyingGlass size={17} /> بحث</button>
        <button type="button" className="crm-secondary-button" onClick={() => void loadList(true)} disabled={loading}><ArrowClockwise size={18} className={loading ? "crm-contacts-spin" : ""} />تحديث</button>
        <span className="crm-contact-result-count">النتائج <strong>{statsReady && !statsLoading ? number.format(total) : "—"}</strong></span>
      </form>

      <div className="crm-contact-list-heading">
        <div className="crm-contact-list-label"><span><UsersThree size={19} weight="duotone" /></span><div><strong>سجل العملاء</strong><small>اختر أي عميل لعرض ملفه الكامل</small></div></div>
        <span className="crm-contact-list-range" aria-live="polite">{loading ? "جاري تجهيز العملاء الظاهرين…" : rows.length ? `عرض ${number.format(firstVisible)}–${number.format(lastVisible)}${statsReady && !statsLoading ? ` من ${number.format(total)}` : " · جاري حساب الإجمالي"}` : "لا توجد نتائج مطابقة"}</span>
      </div>

      <div className="crm-table-wrap crm-contacts-table-wrap" aria-busy={loading}>
        <table className="crm-table crm-contacts-table">
          <thead><tr><th scope="col">العميل</th><th scope="col">رقم الجوال</th><th scope="col">الحالة الحالية</th><th scope="col">القسم / الفرع</th><th scope="col">المسؤول</th><th scope="col">آخر نشاط</th><th scope="col" className="crm-contact-open-column">الملف</th></tr></thead>
          <tbody>
            {rows.map((row) => <tr key={row.id} role="button" aria-label={`فتح ملف ${text(row.display_name || row.customer_name)}`} tabIndex={0} onClick={() => openProfile(row.id)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openProfile(row.id); } }}>
              <td><div className="crm-contact-table-name"><span className="crm-contact-row-avatar"><UserCircle size={24} weight="duotone" /></span><div><strong title={text(row.display_name || row.customer_name)}>{text(row.display_name || row.customer_name)}</strong><small>{sourceLabel(row.source_code, row.source_name)}</small></div></div></td>
              <td><span className="crm-contact-phone-value"><Phone size={15} /><bdi dir="ltr">{text(row.primary_phone || row.primary_phone_normalized)}</bdi></span>{(row.all_phones || []).filter(phone=>phone!==row.primary_phone_normalized).map(phone=><small className="crm-linked-phone" dir="ltr" key={phone}>{phone} · رقم مرتبط</small>)}</td>
              <td><span className={`crm-contact-status-pill crm-contact-status-${contactStatusTone(row.status_label)}`}>{text(row.status_label)}</span></td>
              <td><div className="crm-contact-department"><strong>{departmentLabel(row.department_code)}</strong><small><Storefront size={13} />{contactBranchName(row.branch_code)}</small></div></td>
              <td><span className={`crm-contact-assignee ${row.assigned_name ? "" : "is-empty"}`}><span className="crm-contact-assignee-dot" />{text(row.assigned_name)}</span></td>
              <td><span className="crm-contact-activity"><ClockCounterClockwise size={15} />{formatDate(row.last_activity_at)}</span></td>
              <td className="crm-contact-open-cell"><span aria-hidden="true" className="crm-contact-row-open"><ArrowRight size={18} /></span></td>
            </tr>)}
            {loading && !rows.length ? Array.from({length: 7}, (_, index) => <tr key={`skeleton-${index}`} className="crm-contact-skeleton-row"><td colSpan={7}><span className="crm-contact-skeleton-bar" /></td></tr>) : null}
            {!loading && !rows.length ? <tr><td colSpan={7} className="crm-empty-cell">لا توجد جهات اتصال مطابقة. جرب تغيير كلمة البحث أو تحديث القائمة.</td></tr> : null}
          </tbody>
        </table>
      </div>

      <footer className="crm-contact-pagination"><button type="button" disabled={page <= 1 || loading} onClick={() => changePage(page - 1)}>السابق</button><span>{statsLoading ? `صفحة ${number.format(page)} · جاري حساب الإجمالي…` : statsReady ? `صفحة ${number.format(page)} من ${number.format(totalPages)}` : `صفحة ${number.format(page)}`}</span><button type="button" disabled={!nextPageAvailable || loading} onClick={() => changePage(page + 1)}>التالي</button></footer>
    </section>

    {contactId ? <div className="crm-contact-profile-backdrop">
      <article className="crm-contact-profile-v2">
        <header className="crm-contact-profile-hero">
          <div className="crm-contact-profile-actions"><button type="button" className="crm-contact-back-button" onClick={closeProfile}><ArrowRight size={19} />الرجوع إلى العملاء</button>{profile && lead ? <button type="button" className="crm-secondary-button compact crm-contact-open-conversation-button" onClick={() => openContactConversation({ ...lead, phone: lead.phone || profile.contact.primary_phone || "", phone_normalized: lead.phone_normalized || profile.contact.primary_phone_normalized || "" } as CrmLead)}><ChatCircleDots size={18} />فتح محادثة العميل</button> : null}{profile?.canPurge ? <button type="button" className="crm-danger-button ghost" onClick={() => { setConfirmPhone(""); setPurgeError(""); setPurgeOpen(true); }}><Trash size={17} />حذف الملف بالكامل</button> : null}</div>
          {profileLoading && !profile ? <div className="crm-contact-profile-loading">جاري تحميل ملف العميل...</div> : null}
          {profile ? <div className="crm-contact-profile-identity">
            <span className="crm-contact-avatar"><IdentificationCard size={34} weight="duotone" /></span>
            <div><small>ملف جهة الاتصال</small><h2>{contactName}</h2><p><Phone size={15} /> <bdi>{text(profile.contact.primary_phone || profile.contact.primary_phone_normalized)}</bdi></p>{(profile.aliases?.length || 0)>1&&<p className="crm-contact-linked-phones">الأرقام المرتبطة: {profile.aliases?.map(phone=><bdi dir="ltr" key={phone}>{phone} </bdi>)} · تم دمج السجلات مع الاحتفاظ بالتاريخ</p>}</div>
            <div className="crm-contact-hero-badges"><span>{text(lead?.status_label)}</span><span>{departmentLabel(lead?.department_code)}</span><span>{text(lead?.branch_name || lead?.branch_code)}</span></div>
          </div> : null}
        </header>

        {profile ? <div className="crm-contact-profile-body">
          <section className="crm-contact-sales-summary">
            <SummaryCard icon={Receipt} label="طلبات البيع" value={number.format(profile.salesSummary.ordersCount)} sub={`${number.format(profile.salesSummary.cancelledOrdersCount)} ملغي`} />
            <SummaryCard icon={Car} label="إجمالي السيارات المباعة" value={number.format(profile.salesSummary.soldVehiclesCount)} />
            <SummaryCard icon={CurrencyCircleDollar} label="إجمالي المبيعات" value={money.format(profile.salesSummary.totalSalesAmount)} sub="بدون الطلبات الملغاة" />
            <SummaryCard icon={ClockCounterClockwise} label="آخر عملية بيع" value={formatDate(profile.salesSummary.lastSaleAt)} />
          </section>

          <section className="crm-contact-info-panel crm-contact-primary-info">
            <div className="crm-contact-section-title"><div><h3>بيانات العميل</h3><p>كل الملفات والبيانات المرتبطة بجهة الاتصال ({profile.leads.length} ملف).</p></div><IdentificationCard size={23} /></div>
            <div className="crm-contact-info-grid">
              <article><small>رقم الجوال</small><strong dir="ltr">{text(profile.contact.primary_phone || profile.contact.primary_phone_normalized)}</strong></article>
              <article><small>تاريخ دخول النظام</small><strong>{formatDate(profile.contact.created_at)}</strong></article>
            </div>
            {profile.leads.map((l: any) => (
              <div key={l.id} className={`crm-contact-lead-card ${l.is_deleted ? "crm-contact-lead-deleted" : ""}`}>
                <div className="crm-contact-lead-header">
                  <strong>{text(l.customer_name) || "بدون اسم"}</strong>
                  <span className="crm-contact-status-pill">{text(l.status_label)}</span>
                  {l.is_deleted ? <span className="crm-contact-lead-deleted-badge">محذوف</span> : null}
                </div>
                <div className="crm-contact-info-grid crm-contact-lead-details">
                  <article><small>المصدر</small><strong>{sourceLabel(l.source_code, l.catalog_source_name || l.source_name)}</strong></article>
                  <article><small>المسؤول</small><strong>{text(l.assigned_name)}</strong></article>
                  <article><small>القسم</small><strong>{departmentLabel(l.department_code)}</strong></article>
                  <article><small>الفرع</small><strong>{text(l.branch_name || l.branch_code)}</strong></article>
                  {l.car_name || l.car_type ? <article><small>السيارة</small><strong>{text(l.car_name || l.car_type)}</strong></article> : null}
                  {l.car_category ? <article><small>الفئة</small><strong>{text(l.car_category)}</strong></article> : null}
                  {l.car_model ? <article><small>الموديل</small><strong>{text(l.car_model)}</strong></article> : null}
                  {l.color ? <article><small>اللون</small><strong>{text(l.color)}</strong></article> : null}
                  {l.location ? <article><small>المكان</small><strong>{text(l.location)}</strong></article> : null}
                  {l.payment_type ? <article><small>الدفع</small><strong>{text(l.payment_type)}</strong></article> : null}
                  {l.finance_type ? <article><small>التمويل</small><strong>{text(l.finance_type)}</strong></article> : null}
                  {financeProfileValue(l.salary,l.extra_data,"salary") ? <article><small>الراتب</small><strong>{text(financeProfileValue(l.salary,l.extra_data,"salary"))}</strong></article> : null}
                  {l.salary_bank ? <article><small>بنك الراتب</small><strong>{text(l.salary_bank)}</strong></article> : null}
                  {financeProfileValue(l.obligation,l.extra_data,"obligation") ? <article><small>الالتزام</small><strong>{text(financeProfileValue(l.obligation,l.extra_data,"obligation"))}</strong></article> : null}
                  {l.sold_at ? <article><small>تاريخ البيع</small><strong>{formatDate(l.sold_at)}</strong></article> : null}
                  <article><small>آخر تحديث</small><strong>{formatDate(l.updated_at || l.created_at)}</strong></article>
                </div>
              </div>
            ))}
          </section>

          <section className="crm-contact-sales-orders-panel">
            <div className="crm-contact-section-title">
              <div><h3>طلبات البيع</h3><p>كل طلب بيع مستقل بمندوبه وفرعه وسياراته وقيمته، مع بقاء العميل سجلًا واحدًا.</p></div>
              <div className="crm-contact-section-actions">
                <span>{number.format(profile.salesOrders.length)} طلب</span>
                {profile.canManageSalesOrders ? <button type="button" className="crm-primary-button compact crm-contact-add-order-button" onClick={openOrderCreator}><Plus size={16} />إضافة طلب بيع جديد</button> : null}
              </div>
            </div>
            <div className="crm-contact-sales-orders-list">
              {profile.salesOrders.map((order) => {
                const open = expandedOrderId === order.id;
                return <article key={order.id} className={`crm-sales-order-card ${order.is_cancelled ? "cancelled" : ""}`}>
                  <button type="button" className="crm-sales-order-head" onClick={() => setExpandedOrderId(open ? null : order.id)}>
                    <div className="crm-sales-order-number"><span><Receipt size={22} weight="duotone" /></span><div><small>طلب البيع</small><strong dir="ltr">{order.sales_order_no}</strong></div></div>
                    <div><small>التاريخ</small><strong>{formatDate(order.order_date || order.received_at)}</strong></div>
                    <div><small>المندوب</small><strong>{text(order.platform_user_name || order.erp_sales_person)}</strong></div>
                    <div><small>الفرع</small><strong>{text(order.platform_branch_name || order.platform_branch_code || order.erp_branch)}</strong></div>
                    <div><small>السيارات</small><strong>{number.format(Number(order.vehicle_qty || 1))}</strong></div>
                    <div><small>إجمالي الطلب</small><strong className="crm-contact-money">{money.format(Number(order.total_incl_vat || 0))}</strong></div>
                    <span className={`crm-sales-order-state ${order.is_cancelled ? "cancelled" : "active"}`}>{order.is_cancelled ? "ملغي" : text(order.erp_status || "نشط")}</span>
                    {open ? <CaretUp size={19} /> : <CaretDown size={19} />}
                  </button>
                  {profile.canManageSalesOrders ? <div className="crm-sales-order-actions">
                    {!order.is_cancelled ? <button type="button" className="crm-secondary-button compact" onClick={() => openOrderEditor(order)}><NotePencil size={16} />تعديل طلب البيع</button> : null}
                    <button type="button" className="crm-danger-button ghost compact" onClick={() => openOrderDelete(order)}><Trash size={16} />حذف طلب البيع</button>
                  </div> : null}
                  {open ? <div className="crm-sales-order-details">
                    <div className="crm-sales-order-financials">
                      <article><small>قبل الضريبة</small><strong>{money.format(Number(order.subtotal_before_tax || 0))}</strong></article>
                      <article><small>الضريبة</small><strong>{money.format(Number(order.tax_value || 0))}</strong></article>
                      <article><small>رسوم التسجيل</small><strong>{money.format(Number(order.registration_fee || 0))}</strong></article>
                      <article><small>الإجمالي شامل الضريبة</small><strong>{money.format(Number(order.total_incl_vat || 0))}</strong></article>
                    </div>
                    <div className="crm-sales-order-meta"><span><UsersThree size={16} />{text(order.platform_department_name || order.platform_department_code)}</span><span><Storefront size={16} />{text(order.platform_branch_name || order.platform_branch_code || order.erp_branch)}</span><span><Buildings size={16} />التسليم: {formatDate(order.delivery_date)}</span></div>
                    {order.is_cancelled ? <div className="crm-sales-order-cancel-note"><strong>تم إلغاء الطلب</strong><span>{text(order.cancellation_reason)}</span><small>{formatDate(order.cancelled_at)}</small></div> : null}
                    <div className="crm-table-wrap crm-sales-vehicles-table"><table className="crm-table"><thead><tr><th>رقم الهيكل</th><th>السيارة</th><th>الموديل</th><th>الألوان</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th><th>حالة العمليات</th></tr></thead><tbody>
                      {(order.vehicles || []).map((vehicle) => <tr key={vehicle.id}><td dir="ltr"><strong>{text(vehicle.vin)}</strong></td><td>{text(vehicle.itemType || vehicle.itemCategory || vehicle.itemNo)}</td><td>{text(vehicle.itemModel)}</td><td>{[vehicle.exteriorColor, vehicle.interiorColor].filter(Boolean).join(" / ") || "—"}</td><td>{number.format(Number(vehicle.qty || 1))}</td><td>{money.format(Number(vehicle.unitPrice || 0))}</td><td>{money.format(Number(vehicle.totalInclVat || vehicle.itemValue || 0))}</td><td>{text(vehicle.operationsStatusCode)}</td></tr>)}
                      {!order.vehicles?.length ? <tr><td colSpan={8} className="crm-empty-cell">لا توجد تفاصيل سيارات محفوظة لهذا الطلب</td></tr> : null}
                    </tbody></table></div>
                  </div> : null}
                </article>;
              })}
              {!profile.salesOrders.length ? <div className="crm-contact-empty-section">لا توجد طلبات بيع مرتبطة بهذا العميل حتى الآن.</div> : null}
            </div>
          </section>

          <div className="crm-contact-secondary-grid">
            <section className="crm-contact-info-panel"><div className="crm-contact-section-title"><div><h3>الملاحظات</h3><p>الملاحظات المحفوظة في كل ملفات العميل.</p></div><NotePencil size={22} /></div><div className="crm-contact-timeline">{profile.notes.map((note, index) => <article key={`${note.leadId}-${index}`}><strong>{text(note.customerName)}</strong><p>{text(note.text)}</p><small>{formatDate(note.updatedAt)}</small></article>)}{!profile.notes.length ? <div className="crm-contact-empty-section">لا توجد ملاحظات.</div> : null}</div></section>
            <section className="crm-contact-info-panel"><div className="crm-contact-section-title"><div><h3>طلبات الخدمة</h3><p>الطلبات المفتوحة والمنتهية.</p></div><ClockCounterClockwise size={22} /></div><div className="crm-contact-timeline">{profile.requests.slice(0, 20).map((request) => <article key={request.id}><strong>{text(request.status_label)}</strong><p>{departmentLabel(request.department_code)} · {text(request.assigned_name)}</p><small>{formatDate(request.opened_at)}</small></article>)}{!profile.requests.length ? <div className="crm-contact-empty-section">لا توجد طلبات خدمة.</div> : null}</div></section>
            <section className="crm-contact-info-panel"><div className="crm-contact-section-title"><div><h3>المحادثات</h3><p>آخر المحادثات المسجلة.</p></div><ChatCircleDots size={22} /></div><div className="crm-contact-timeline">{profile.conversations.slice(0, 20).map((conversation) => <article key={conversation.id}><strong>{text(conversation.channel_code || conversation.platform_code)}</strong><p>{text(conversation.preview_text)}</p><small>{formatDate(conversation.last_message_at || conversation.updated_at)}</small></article>)}{!profile.conversations.length ? <div className="crm-contact-empty-section">لا توجد محادثات.</div> : null}</div></section>
            <section className="crm-contact-info-panel"><div className="crm-contact-section-title"><div><h3>سجل الحركات</h3><p>أحدث تغييرات الحالة والملكية والبيانات.</p></div><ClockCounterClockwise size={22} /></div><div className="crm-contact-timeline">{profile.events.slice(0, 30).map((event) => {
              const eventTypeLabels: Record<string, string> = {
                status_change: "تغيير حالة",
                department_transfer: "نقل قسم",
                branch_transfer: "نقل فرع",
                ownership_change: "تغيير مسؤول",
                field_change: "تعديل بيانات",
              };
              const typeLabel = eventTypeLabels[event.event_type] || event.event_type;

              if (event.event_type === "field_change") {
                let changes: Array<{ label: string; oldValue: string; newValue: string }> = [];
                try {
                  const details = typeof event.details === "string" ? JSON.parse(event.details) : event.details;
                  if (details?.changes) changes = details.changes;
                } catch { /* use note fallback */ }

                return <article key={event.id} className="crm-contact-event-field-change">
                  <strong>{typeLabel}</strong>
                  {changes.length > 0 ? <div className="crm-field-changes">{changes.map((c, i) => (
                    <p key={i} className="crm-field-change-row"><span className="crm-field-change-label">{c.label}:</span> <span className="crm-field-change-old">{c.oldValue || "—"}</span> ← <span className="crm-field-change-new">{c.newValue || "—"}</span></p>
                  ))}</div> : <p>{text(event.note || "تعديل بيانات")}</p>}
                  <small>{text(event.actor_name)} · {formatDate(event.created_at)}</small>
                </article>;
              }

              return <article key={event.id}>
                <strong>{typeLabel}</strong>
                <p>{text(event.note || `${event.old_status || "—"} ← ${event.new_status || "—"}`)}</p>
                <small>{text(event.actor_name)} · {formatDate(event.created_at)}</small>
              </article>;
            })}{!profile.events.length ? <div className="crm-contact-empty-section">لا توجد حركات.</div> : null}</div></section>
          </div>
        </div> : null}
      </article>
    </div> : null}

    {conversationLead ? <LeadDrawer
      lead={conversationLead}
      meta={conversationMeta}
      onClose={() => setConversationLead(null)}
      onSaved={(updated) => { setConversationLead(updated); if (contactId) void loadProfile(contactId); }}
    /> : null}

    {purgeOpen && profile ? <div className="crm-modal-backdrop crm-contact-purge-backdrop" onMouseDown={() => { setPurgeOpen(false); setPurgeError(""); }}><div className="crm-modal-card crm-contact-purge-modal" onMouseDown={(event) => event.stopPropagation()}><header><div><h2>حذف ملف العميل بالكامل</h2><p>سيتم حذف جهة الاتصال والعميل وطلبات الخدمة والمحادثات والرسائل نهائيًا.</p></div><button className="crm-icon-button" type="button" onClick={() => { setPurgeOpen(false); setPurgeError(""); }}><X size={18} /></button></header><div className="crm-contact-purge-warning"><Trash size={28} /><div><strong>هذا الإجراء غير قابل للتراجع</strong><span>{profile.contact.primary_phone || profile.contact.primary_phone_normalized ? `اكتب رقم الجوال المسجل للتأكيد: ${profile.contact.primary_phone || profile.contact.primary_phone_normalized}` : "لا يوجد رقم جوال مسجل. اكتب كلمة التأكيد الأساسية 2106"}</span></div></div>{purgeError ? <div className="crm-alert error">{purgeError}</div> : null}<label className="crm-form-label"><span>التأكيد</span><input value={confirmPhone} onChange={(event) => { setConfirmPhone(event.target.value); if (purgeError) setPurgeError(""); }} /></label><div className="crm-modal-actions"><button type="button" className="crm-secondary-button" onClick={() => { setPurgeOpen(false); setPurgeError(""); }}>إلغاء</button><button type="button" className="crm-danger-button" disabled={purging || !confirmPhone.trim()} onClick={() => void purgeContact()}><Trash size={17} />{purging ? "جاري الحذف..." : "حذف الملف بالكامل"}</button></div></div></div> : null}

    {creatingOrder && createOrderDraft && profile ? <div className="crm-modal-backdrop crm-contact-purge-backdrop" onMouseDown={() => { setCreatingOrder(false); setCreateOrderDraft(null); setCreateOrderError(""); }}>
      <div className="crm-modal-card crm-sales-order-edit-modal crm-sales-order-create-modal" onMouseDown={(event) => event.stopPropagation()}>
        <header><div><h2>إضافة طلب بيع جديد</h2><p>لـ {contactName}</p></div><button className="crm-icon-button" type="button" onClick={() => { setCreatingOrder(false); setCreateOrderDraft(null); setCreateOrderError(""); }}><X size={18} /></button></header>
        <div className="crm-sales-order-create-note"><Receipt size={22} weight="duotone" /><div><strong>البيعة تُحسب للمندوب المختار هنا</strong><span>قسم وفرع ومسؤول العميل الحالي لا يتغيروا. التقارير وKPI تعتمد على مندوب وقسم وفرع طلب البيع نفسه، وتاريخ البيع هو تاريخ الطلب المحدد.</span></div></div>
        {createOrderError ? <div className="crm-alert error">{createOrderError}</div> : null}
        {salesUsersError ? <div className="crm-alert error">{salesUsersError}<button type="button" className="crm-secondary-button compact" onClick={() => void loadSalesUsers(true)}>إعادة المحاولة</button></div> : null}
        <div className="crm-sales-order-edit-grid">
          <label className="crm-form-label"><span>مندوب البيع</span><select value={createOrderDraft.salespersonId} disabled={salesUsersLoading} onChange={(event) => updateCreateOrderDraft("salespersonId", event.target.value)}><option value="">{salesUsersLoading ? "جاري تحميل المناديب..." : "اختر المندوب"}</option>{(salesUsers || []).map((item) => <option key={item.id} value={item.id}>{salespersonOptionLabel(item)}</option>)}</select></label>
          <label className="crm-form-label"><span>تاريخ طلب البيع / البيع</span><input type="date" value={createOrderDraft.orderDate} onChange={(event) => updateCreateOrderDraft("orderDate", event.target.value)} /></label>
          <label className="crm-form-label"><span>تاريخ التسليم</span><input type="date" value={createOrderDraft.deliveryDate} onChange={(event) => updateCreateOrderDraft("deliveryDate", event.target.value)} /></label>
          <label className="crm-form-label"><span>عدد السيارات</span><input type="number" min="1" step="1" value={createOrderDraft.vehicleQty} onChange={(event) => updateCreateOrderDraft("vehicleQty", event.target.value)} /></label>
          <label className="crm-form-label"><span>السيارة / الوصف</span><input value={createOrderDraft.vehicleDescription} onChange={(event) => updateCreateOrderDraft("vehicleDescription", event.target.value)} placeholder="اختياري" /></label>
          <label className="crm-form-label"><span>الموديل</span><input value={createOrderDraft.vehicleModel} onChange={(event) => updateCreateOrderDraft("vehicleModel", event.target.value)} placeholder="اختياري" /></label>
          <label className="crm-form-label"><span>رقم الهيكل</span><input dir="ltr" value={createOrderDraft.vin} onChange={(event) => updateCreateOrderDraft("vin", event.target.value)} placeholder="اختياري" /></label>
          <label className="crm-form-label"><span>القيمة قبل الضريبة</span><input type="number" min="0" step="0.01" value={createOrderDraft.subtotalBeforeTax} onChange={(event) => updateCreateOrderDraft("subtotalBeforeTax", event.target.value)} /></label>
          <label className="crm-form-label"><span>قيمة الضريبة</span><input type="number" min="0" step="0.01" value={createOrderDraft.taxValue} onChange={(event) => updateCreateOrderDraft("taxValue", event.target.value)} /></label>
          <label className="crm-form-label"><span>رسوم التسجيل</span><input type="number" min="0" step="0.01" value={createOrderDraft.registrationFee} onChange={(event) => updateCreateOrderDraft("registrationFee", event.target.value)} /></label>
          <label className="crm-form-label crm-sales-order-total-field"><span>الإجمالي شامل الضريبة</span><input type="number" min="0" step="0.01" value={createOrderDraft.totalInclVat} onChange={(event) => updateCreateOrderDraft("totalInclVat", event.target.value)} placeholder="يُحسب تلقائيًا إذا تُرك فارغًا" /></label>
        </div>
        <div className="crm-modal-actions"><button type="button" className="crm-secondary-button" onClick={() => { setCreatingOrder(false); setCreateOrderDraft(null); setCreateOrderError(""); }}>إلغاء</button><button type="button" className="crm-primary-button" disabled={creatingSalesOrder || salesUsersLoading} onClick={() => void createSalesOrder()}><CheckCircle size={17} />{creatingSalesOrder ? "جاري إنشاء الطلب..." : "إنشاء طلب البيع"}</button></div>
      </div>
    </div> : null}

    {editingOrder && orderDraft && profile ? <div className="crm-modal-backdrop crm-contact-purge-backdrop" onMouseDown={() => { setEditingOrder(null); setOrderDraft(null); setOrderEditError(""); }}>
      <div className="crm-modal-card crm-sales-order-edit-modal" onMouseDown={(event) => event.stopPropagation()}>
        <header><div><h2>تعديل طلب البيع</h2><p dir="ltr">{editingOrder.sales_order_no}</p></div><button className="crm-icon-button" type="button" onClick={() => { setEditingOrder(null); setOrderDraft(null); setOrderEditError(""); }}><X size={18} /></button></header>
        {orderEditError ? <div className="crm-alert error">{orderEditError}</div> : null}
        {salesUsersError ? <div className="crm-alert error">{salesUsersError}<button type="button" className="crm-secondary-button compact" onClick={() => void loadSalesUsers(true)}>إعادة المحاولة</button></div> : null}
        <div className="crm-sales-order-edit-grid">
          <label className="crm-form-label"><span>المندوب</span><select value={orderDraft.salespersonId} disabled={salesUsersLoading} onChange={(event) => updateOrderDraft("salespersonId", event.target.value)}><option value="">{salesUsersLoading ? "جاري تحميل المناديب..." : "اختر المندوب"}</option>{editingOrder.platform_user_id && !salesUsers?.some((item) => item.id === editingOrder.platform_user_id) ? <option value={editingOrder.platform_user_id}>{editingOrder.platform_user_name || "المندوب الحالي"}</option> : null}{(salesUsers || []).map((item) => <option key={item.id} value={item.id}>{salespersonOptionLabel(item)}</option>)}</select></label>
          <label className="crm-form-label"><span>تاريخ الطلب</span><input type="date" value={orderDraft.orderDate} onChange={(event) => updateOrderDraft("orderDate", event.target.value)} /></label>
          <label className="crm-form-label"><span>تاريخ التسليم</span><input type="date" value={orderDraft.deliveryDate} onChange={(event) => updateOrderDraft("deliveryDate", event.target.value)} /></label>
          <label className="crm-form-label"><span>القيمة قبل الضريبة</span><input type="number" min="0" step="0.01" value={orderDraft.subtotalBeforeTax} onChange={(event) => updateOrderDraft("subtotalBeforeTax", event.target.value)} /></label>
          <label className="crm-form-label"><span>قيمة الضريبة</span><input type="number" min="0" step="0.01" value={orderDraft.taxValue} onChange={(event) => updateOrderDraft("taxValue", event.target.value)} /></label>
          <label className="crm-form-label"><span>رسوم التسجيل</span><input type="number" min="0" step="0.01" value={orderDraft.registrationFee} onChange={(event) => updateOrderDraft("registrationFee", event.target.value)} /></label>
          <label className="crm-form-label"><span>الإجمالي شامل الضريبة</span><input type="number" min="0" step="0.01" value={orderDraft.totalInclVat} onChange={(event) => updateOrderDraft("totalInclVat", event.target.value)} /></label>
        </div>
        {orderDraft.vehicles.length ? <section className="crm-sales-order-edit-vehicles">
          <div><h3>السيارات داخل الطلب</h3><p>تعديل الكمية والقيم فقط بدون تغيير ربط السيارة أو رقم الهيكل.</p></div>
          {orderDraft.vehicles.map((vehicle) => <article key={vehicle.id}>
            <strong>{vehicle.label}</strong>
            <div className="crm-sales-order-vehicle-edit-grid">
              <label className="crm-form-label"><span>الكمية</span><input type="number" min="1" step="0.01" value={vehicle.qty} onChange={(event) => updateVehicleDraft(vehicle.id, "qty", event.target.value)} /></label>
              <label className="crm-form-label"><span>سعر الوحدة</span><input type="number" min="0" step="0.01" value={vehicle.unitPrice} onChange={(event) => updateVehicleDraft(vehicle.id, "unitPrice", event.target.value)} /></label>
              <label className="crm-form-label"><span>القيمة</span><input type="number" min="0" step="0.01" value={vehicle.itemValue} onChange={(event) => updateVehicleDraft(vehicle.id, "itemValue", event.target.value)} /></label>
              <label className="crm-form-label"><span>الإجمالي شامل الضريبة</span><input type="number" min="0" step="0.01" value={vehicle.totalInclVat} onChange={(event) => updateVehicleDraft(vehicle.id, "totalInclVat", event.target.value)} /></label>
            </div>
          </article>)}
        </section> : null}
        <div className="crm-modal-actions"><button type="button" className="crm-secondary-button" onClick={() => { setEditingOrder(null); setOrderDraft(null); setOrderEditError(""); }}>إلغاء</button><button type="button" className="crm-primary-button" disabled={savingOrder || salesUsersLoading} onClick={() => void saveSalesOrder()}><CheckCircle size={17} />{savingOrder ? "جاري الحفظ..." : "حفظ التعديل"}</button></div>
      </div>
    </div> : null}

    {deletingOrder && profile ? <div className="crm-modal-backdrop crm-contact-purge-backdrop" onMouseDown={() => { setDeletingOrder(null); setDeleteOrderConfirmation(""); setDeleteOrderError(""); }}>
      <div className="crm-modal-card crm-contact-purge-modal" onMouseDown={(event) => event.stopPropagation()}>
        <header><div><h2>حذف طلب البيع</h2><p dir="ltr">{deletingOrder.sales_order_no}</p></div><button className="crm-icon-button" type="button" onClick={() => { setDeletingOrder(null); setDeleteOrderConfirmation(""); setDeleteOrderError(""); }}><X size={18} /></button></header>
        <div className="crm-contact-purge-warning"><Trash size={28} /><div><strong>سيتم حذف هذا الطلب من ملف العميل</strong><span>سينخفض عدد طلبات البيع والسيارات وإجمالي المبيعات في جهات الاتصال والتقارير وKPI حسب بيانات الطلب المحذوف.</span></div></div>
        {deleteOrderError ? <div className="crm-alert error">{deleteOrderError}</div> : null}
        <label className="crm-form-label"><span>اكتب رقم طلب البيع كاملًا للتأكيد</span><input dir="ltr" value={deleteOrderConfirmation} onChange={(event) => { setDeleteOrderConfirmation(event.target.value); if (deleteOrderError) setDeleteOrderError(""); }} placeholder={deletingOrder.sales_order_no} /></label>
        <div className="crm-modal-actions"><button type="button" className="crm-secondary-button" onClick={() => { setDeletingOrder(null); setDeleteOrderConfirmation(""); setDeleteOrderError(""); }}>إلغاء</button><button type="button" className="crm-danger-button" disabled={deletingSalesOrder || deleteOrderConfirmation.trim() !== deletingOrder.sales_order_no} onClick={() => void deleteSalesOrder()}><Trash size={17} />{deletingSalesOrder ? "جاري الحذف..." : "حذف طلب البيع"}</button></div>
      </div>
    </div> : null}
  </div>;
}
