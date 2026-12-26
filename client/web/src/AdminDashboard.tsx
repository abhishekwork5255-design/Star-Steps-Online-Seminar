import { API_URL } from "./apiUrl";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  LayoutDashboard, Users, Bell, CreditCard, RefreshCw, Search, LogOut, Video,
  CheckCircle2, XCircle, Mail, MessageCircle, Activity,
  CalendarDays, Save, ShieldCheck, IndianRupee, Menu, ArrowUpRight, Trash2, AlertTriangle, ScrollText, Ticket, UserRound,
} from "lucide-react";
import LiveSeminarPanel from "./LiveSeminarPanel";
import SeminarManager from "./SeminarManager";
import AdminAccess from "./AdminAccess";
import AdminAccount from "./AdminAccount";
import AdminAuditLog from "./AdminAuditLog";
import AdminLogin from "./AdminLogin";
import AdminTeam from "./AdminTeam";
import { mayDo, type AdminIdentity, type Permission } from "./adminTypes";
import "./AdminDashboard.css";


// Matches the server-side limit for one deletion request.
const MAX_BULK_DELETE = 100;

type Registration = {
  _id: string; studentName: string; parentName?: string; phone: string; email: string;
  age?: number; grade?: string; seminarName: string; seminarDate: string; seminarTime: string;
  seminarSlot: string; status?: string; createdAt: string;
};
type EventKey = "registrationConfirmation" | "adminNewRegistration" | "paymentPending" |
  "paymentSuccess" | "paymentFailed" | "paymentReceipt" | "interviewerAssigned" |
  "seminarReminder24h" | "seminarReminder1h" | "seminarStarting" | "seminarCompleted" |
  "feedbackRequest" | "followUp";
type Settings = {
  emailEnabled: boolean; whatsappEnabled: boolean; emailSubject: string;
  emailTemplate: string; whatsappTemplate: string; events: Record<EventKey, boolean>;
};
type Log = {
  _id: string; studentName: string; recipient: string; channel: "email" | "whatsapp";
  status: "sent" | "failed"; message: string; error?: string; createdAt: string;
};
type Automation = {
  _id: string; key: string; name: string; description: string; trigger: string;
  studentStage: string; channel: "email"|"whatsapp"; templateName: string;
  templateLanguage: string; initialDelaySeconds: number; repeatFrequencySeconds: number;
  maxAttempts: number; retryIntervalSeconds: number; active: boolean;
  variableMappings?: { name: string; source: string }[];
  stopConditions: string[]; successCount: number; failureCount: number;
  nextExecutionAt?: string; lastExecutionAt?: string;
};
type FailedMessage = {
  _id: string; kind: "registration_email"|"registration_whatsapp"|"payment_failed_email"|
    "seminar_rescheduled_email"|"seminar_rescheduled_whatsapp"|"seminar_cancelled_email"|"seminar_cancelled_whatsapp";
  status: "pending"|"needs_review"; attempts: number; nextAttemptAt?: string | null;
  lastError: string; createdAt: string;
  registrationId?: { studentName: string; email: string; phone: string } | null;
};
type FailedMessages = { jobs: FailedMessage[]; total: number; automaticRetries: boolean };
const noFailedMessages: FailedMessages = { jobs: [], total: 0, automaticRetries: false };
const messageNames: Record<FailedMessage["kind"], string> = {
  registration_email: "Registration email",
  registration_whatsapp: "Registration WhatsApp",
  payment_failed_email: "Payment failure email",
  seminar_rescheduled_email: "New seminar date (email)",
  seminar_rescheduled_whatsapp: "New seminar date (WhatsApp)",
  seminar_cancelled_email: "Seminar cancelled (email)",
  seminar_cancelled_whatsapp: "Seminar cancelled (WhatsApp)",
};
type Communication = {
  _id: string; automationKey?: string; studentName?: string; recipient?: string;
  channel: "email"|"whatsapp"; templateName: string;
  status: "queued"|"processing"|"submitted"|"sent"|"delivered"|"read"|"failed";
  attempt: number; providerMessageId?: string; error?: string; message?: string;
  manual?: boolean; createdAt: string;
};
type ReceiptReview = {
  _id: string; razorpayOrderId: string; razorpayPaymentId: string;
  amount: number; currency: string; receiptReviewUpdatedAt?: string;
  registrationId?: { studentName: string; seminarName?: string; seminarSlot: string; email: string; phone: string } | null;
  receiptEmailSent?: boolean; receiptWhatsAppSent?: boolean;
  receiptAttempts?: number; receiptNextAttemptAt?: string | null;
};
type ReceiptReviews = { reviews: ReceiptReview[]; automaticRetries: boolean };
const noReceiptReviews: ReceiptReviews = { reviews: [], automaticRetries: false };
type WebhookReview = {
  _id: string; event: string; paymentId?: string; orderId?: string; attempts: number;
  lastError?: string; receivedAt: string; manualRetryCount?: number;
};
type DuplicatePayment = {
  _id: string; razorpayOrderId: string; razorpayPaymentId: string; amount: number; currency: string;
  duplicateFlaggedAt?: string;
  registrationId?: { studentName: string; email: string; phone: string } | null;
  duplicateOfPaymentId?: { razorpayPaymentId: string; amount: number; currency: string } | null;
};
type PaymentReviews = { events: WebhookReview[]; eventTotal: number; duplicates: DuplicatePayment[] };
const noPaymentReviews: PaymentReviews = { events: [], eventTotal: 0, duplicates: [] };
type Tab = "overview" | "seminars" | "registrations" | "notifications" | "payments" | "automations" | "live-seminar" | "student-journey" | "access" | "team" | "audit-log" | "account";

/** "always" and "unavailable" have no effect as switches, so they cannot be changed. */
const eventLabels: { key: EventKey; label: string; detail: string; fixed?: "always" | "unavailable" }[] = [
  { key: "registrationConfirmation", label: "Registration confirmation", detail: "After a student registers" },
  { key: "adminNewRegistration", label: "New registration alert", detail: "Not available yet", fixed: "unavailable" },
  { key: "paymentPending", label: "Payment pending", detail: "Send payment reminders by email too" },
  { key: "paymentSuccess", label: "Payment successful", detail: "Always sent together with the receipt", fixed: "always" },
  { key: "paymentFailed", label: "Payment failed", detail: "Email if a failed payment is not completed" },
  { key: "paymentReceipt", label: "Payment receipt", detail: "Always sent after a payment", fixed: "always" },
  { key: "interviewerAssigned", label: "Interviewer assigned", detail: "Not available yet", fixed: "unavailable" },
  { key: "seminarReminder24h", label: "24-hour reminder", detail: "Not available yet", fixed: "unavailable" },
  { key: "seminarReminder1h", label: "1-hour reminder", detail: "Not available yet", fixed: "unavailable" },
  { key: "seminarStarting", label: "Seminar starting", detail: "Not available yet", fixed: "unavailable" },
  { key: "seminarCompleted", label: "Seminar completed", detail: "Not available yet", fixed: "unavailable" },
  { key: "feedbackRequest", label: "Feedback request", detail: "Not available yet", fixed: "unavailable" },
  { key: "followUp", label: "Follow-up", detail: "Not available yet", fixed: "unavailable" },
];

const emptyEvents = Object.fromEntries(eventLabels.map(e => [e.key, e.key === "registrationConfirmation"])) as Record<EventKey, boolean>;

const descriptions: Partial<Record<Tab, string>> = {
  payments: "Manage your seminar registration fee and payments that need a decision.",
  "student-journey": "Find a student and see every recorded step.",
  access: "Unpaid seats, late payments, refunds and live access.",
  team: "Manage accounts, roles and permissions.",
  "audit-log": "See who changed what.",
  account: "Your profile, password and sessions.",
};

/** These messages fill the template approved in Meta with the variables listed here. */
const hasVariables = ({ key }: Automation) => key === "registration_whatsapp" || /^seminar_(rescheduled|cancelled)_whatsapp$/.test(key);

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");

  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers,
    credentials: "include",
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      data.message || `Request failed (${response.status})`
    ) as Error & { status?: number };

    error.status = response.status;
    throw error;
  }

  return data as T;
}

async function loadReceiptReviews(): Promise<ReceiptReviews> {
  try {
    const result = await api<Partial<ReceiptReviews>>("/payments/receipt-reviews");
    return { reviews: result.reviews || [], automaticRetries: Boolean(result.automaticRetries) };
  } catch (e) {
    // The API may be deployed after the web app; an older one has no such route.
    if ((e as Error & { status?: number }).status === 404) return noReceiptReviews;
    throw e;
  }
}

async function loadFailedMessages(): Promise<FailedMessages> {
  try {
    return { ...noFailedMessages, ...(await api<Partial<FailedMessages>>("/notifications/failed")) };
  } catch (e) {
    if ((e as Error & { status?: number }).status === 404) return noFailedMessages;
    throw e;
  }
}

async function loadPaymentReviews(): Promise<PaymentReviews> {
  try {
    const [events, duplicates] = await Promise.all([
      api<{ events: WebhookReview[]; total: number }>("/payments/webhook-reviews"),
      api<{ duplicates: DuplicatePayment[] }>("/payments/duplicate-payments"),
    ]);
    return { events: events.events || [], eventTotal: events.total || 0, duplicates: duplicates.duplicates || [] };
  } catch (e) {
    // As above: an older API has no such routes.
    if ((e as Error & { status?: number }).status === 404) return noPaymentReviews;
    throw e;
  }
}

export default function AdminDashboard() {
  const [tab, setTab] = useState<Tab>("overview");
  const [mobileNav, setMobileNav] = useState(false);
  const [me, setMe] = useState<AdminIdentity | null>(null);
  const [connected, setConnected] = useState(false);
  const [registrations, setRegistrations] = useState<Registration[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [logs, setLogs] = useState<Log[]>([]);
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [communication, setCommunication] = useState<Communication[]>([]);
  const [receiptReviews, setReceiptReviews] = useState<ReceiptReviews>(noReceiptReviews);
  const [paymentReviews, setPaymentReviews] = useState<PaymentReviews>(noPaymentReviews);
  const [failedMessages, setFailedMessages] = useState<FailedMessages>(noFailedMessages);
  const [fee, setFee] = useState("99");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selectedRegistrationIds, setSelectedRegistrationIds] = useState<Set<string>>(new Set());
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deletingRegistrations, setDeletingRegistrations] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const deleteInFlight = useRef(false);

  const loadPublicData = useCallback(async (isActive: () => boolean = () => true) => {
    const result = await api<{ registrations: Registration[] }>("/registrations");
    if (isActive()) setRegistrations(result.registrations || []);
  }, []);

  // Asks only for what this administrator may see; the API refuses the rest.
  const loadAdminData = useCallback(async (
    admin: AdminIdentity,
    isActive: () => boolean = () => true
  ) => {
    const readsMessages = mayDo(admin, "messages", "settings");
    const mayPayments = mayDo(admin, "payments");
    const mayMessages = mayDo(admin, "messages");
    const [s, l, p, a, c, reviews, moneyReviews, failures] = await Promise.all([
      readsMessages ? api<{ settings: Settings }>("/notifications/settings") : null,
      readsMessages ? api<{ logs: Log[] }>("/notifications/logs") : null,
      mayDo(admin, "payments", "settings") ? api<{ settings: { seminarFee: number } }>("/payments/settings") : null,
      readsMessages ? api<{ automations: Automation[] }>("/notifications/automations") : null,
      mayMessages ? api<{ logs: Communication[] }>("/notifications/communication") : null,
      mayPayments ? loadReceiptReviews() : noReceiptReviews,
      mayPayments ? loadPaymentReviews() : noPaymentReviews,
      mayMessages ? loadFailedMessages() : noFailedMessages,
    ]);

    if (!isActive()) return;

    setSettings(s && { ...s.settings, events: { ...emptyEvents, ...(s.settings.events || {}) } });
    setLogs(l?.logs || []);
    setFee(String(p?.settings.seminarFee ?? 99));
    setAutomations(a?.automations || []);
    setCommunication(c?.logs || []);
    setReceiptReviews(reviews);
    setPaymentReviews(moneyReviews);
    setFailedMessages(failures);
    setConnected(true);
  }, []);


  const refresh = useCallback(async (isActive: () => boolean = () => true) => {
    if (!isActive()) return;

    setLoading(true);
    setError("");

    try {
      const { admin } = await api<{ admin: AdminIdentity }>("/admin/auth/me");

      if (!isActive()) return;
      setMe(admin);

      await Promise.all([
        mayDo(admin, "registrations", "live") ? loadPublicData(isActive) : undefined,
        loadAdminData(admin, isActive),
      ]);
    } catch (e) {
      if (!isActive()) return;

      const status = (e as Error & { status?: number }).status;

      setConnected(false);
      setRegistrations([]);
      setSettings(null);
      setLogs([]);
      setAutomations([]);
      setCommunication([]);
      setReceiptReviews(noReceiptReviews);
      setPaymentReviews(noPaymentReviews);
      setFailedMessages(noFailedMessages);
      setMe(null);

      if (status !== 401) {
        setError(e instanceof Error ? e.message : "Unable to load dashboard");
      }
    } finally {
      if (isActive()) setLoading(false);
    }
  }, [loadPublicData, loadAdminData]);


  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void refresh(() => active);
    });
    return () => { active = false; };
  }, [refresh]);

  useEffect(() => {
    if (!mobileNav) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setMobileNav(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [mobileNav]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return registrations;
    return registrations.filter(r => [r.studentName, r.parentName, r.phone, r.email, r.seminarName].some(v => v?.toLowerCase().includes(q)));
  }, [registrations, search]);

  const logsFailed = logs.filter(l => l.status === "failed").length;
  const paymentsToReview = receiptReviews.reviews.length + paymentReviews.eventTotal + paymentReviews.duplicates.length;
  const logsSent = logs.filter(l => l.status === "sent").length;

  const disconnect = async () => {
    setLoading(true);

    try {
      await api<{ success: boolean }>("/admin/auth/logout", {
        method: "POST",
      });
      setError("");
    } catch (e) {
      // The session would stay valid on the server, so the dashboard stays open.
      setError(`You are still signed in: ${e instanceof Error ? e.message : "the logout request failed"}`);
      setLoading(false);
      return;
    }
    setMe(null);
    setNotice("");
    setConnected(false);
    setRegistrations([]);
    setSettings(null);
    setLogs([]);
    setAutomations([]);
    setCommunication([]);
    setReceiptReviews(noReceiptReviews);
    setPaymentReviews(noPaymentReviews);
    setFailedMessages(noFailedMessages);
    setSelectedRegistrationIds(new Set());
    setLoading(false);
  };

  const saveSettings = async () => {
    if (!settings) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const result = await api<{ settings: Settings }>("/notifications/settings", { method: "PUT", body: JSON.stringify({
        emailEnabled: settings.emailEnabled,
        whatsappEnabled: settings.whatsappEnabled,
        emailSubject: settings.emailSubject,
        emailTemplate: settings.emailTemplate,
        whatsappTemplate: settings.whatsappTemplate,
        events: settings.events,
      }) });
      setSettings({ ...result.settings, events: { ...emptyEvents, ...(result.settings.events || {}) } });
      setNotice("Notification settings saved successfully.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save settings"); }
    finally { setSaving(false); }
  };

  const saveFee = async () => {
    setSaving(true); setError(""); setNotice("");
    try {
      const result = await api<{ settings: { seminarFee: number } }>("/payments/settings", { method: "PUT", body: JSON.stringify({ seminarFee: Number(fee) }) });
      setFee(String(result.settings.seminarFee)); setNotice("Seminar fee updated.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not update fee"); }
    finally { setSaving(false); }
  };

  const saveAutomation = async (automation: Automation) => {
    setSaving(true); setError(""); setNotice("");
    try {
      const result = await api<{ automation: Automation }>(
        `/notifications/automations/${encodeURIComponent(automation.key)}`,
        
        {
          method: "PUT",
          body: JSON.stringify({
            name: automation.name,
            description: automation.description,
            trigger: automation.trigger,
            studentStage: automation.studentStage,
            channel: automation.channel,
            templateName: automation.templateName,
            templateLanguage: automation.templateLanguage,
            initialDelaySeconds: Number(automation.initialDelaySeconds),
            repeatFrequencySeconds: Number(automation.repeatFrequencySeconds),
            maxAttempts: Number(automation.maxAttempts),
            retryIntervalSeconds: Number(automation.retryIntervalSeconds),
            active: automation.active,
            stopConditions: automation.stopConditions,
            ...(hasVariables(automation) && {
              variableMappings: (automation.variableMappings || [])
                .filter(({ source }) => source.trim())
                .map(({ source }) => ({ name: source.trim().replace(/^registration\./, ""), source: source.trim() })),
            }),
          }),
        }
      );
      setAutomations((current) =>
        current.map((item) => item.key === automation.key ? result.automation : item)
      );
      setNotice("Automation settings saved successfully.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save automation");
    } finally {
      setSaving(false);
    }
  };

  const toggleAutomation = async (automation: Automation) => {
    setSaving(true); setError(""); setNotice("");
    try {
      const action = automation.active ? "pause" : "resume";
      const result = await api<{ automation: Automation }>(
        `/notifications/automations/${encodeURIComponent(automation.key)}/${action}`,
        
        { method: "POST" }
      );
      setAutomations((current) =>
        current.map((item) => item.key === automation.key ? result.automation : item)
      );
      setNotice(`Automation ${action}d successfully.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not change automation");
    } finally {
      setSaving(false);
    }
  };

  const resendRegistrationEmail = async (registrationId: string) => {
    setSaving(true); setError(""); setNotice("");
    try {
      await api<{ success: boolean }>(
        `/notifications/automations/registration_confirmation/send/${registrationId}`,
        
        { method: "POST" }
      );
      setNotice("Registration confirmation email resent.");
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not resend email");
    } finally {
      setSaving(false);
    }
  };

  const toggleRegistrationSelection = (registrationId: string) => {
    setSelectedRegistrationIds((current) => {
      const next = new Set(current);
      if (next.has(registrationId)) next.delete(registrationId);
      else next.add(registrationId);
      return next;
    });
  };

  const toggleVisibleRegistrationSelection = (rows: Registration[]) => {
    setSelectedRegistrationIds((current) => {
      const next = new Set(current);
      const allVisibleSelected = rows.length > 0 && rows.every((row) => next.has(row._id));
      for (const row of rows) {
        if (allVisibleSelected) next.delete(row._id);
        else next.add(row._id);
      }
      return next;
    });
  };

  // Derived from loaded rows, so IDs that no longer exist are never submitted.
  const selectedRegistrations = registrations.filter(r => selectedRegistrationIds.has(r._id));
  const hiddenSelectedCount = selectedRegistrations.filter(r => !filtered.includes(r)).length;
  const tooManySelected = selectedRegistrations.length > MAX_BULK_DELETE;

  const removeDeletedRegistrations = (ids: string[]) => {
    const deleted = new Set(ids);
    setRegistrations((current) => current.filter(r => !deleted.has(r._id)));
    setSelectedRegistrationIds((current) => new Set([...current].filter(id => !deleted.has(id))));
    setDeleteModalOpen(false);
  };

  const permanentlyDeleteSelected = async () => {
    // The ref blocks a second click before React re-renders the disabled button.
    if (deleteInFlight.current || selectedRegistrations.length === 0 || tooManySelected) return;
    deleteInFlight.current = true;
    const registrationIds = selectedRegistrations.map(r => r._id);
    setDeletingRegistrations(true);
    setDeleteError("");
    setError("");
    setNotice("");
    try {
      const result = await api<{ deletedCount: number }>("/registrations/bulk-delete", {
        method: "POST",
        body: JSON.stringify({ registrationIds }),
      });
      removeDeletedRegistrations(registrationIds);
      setNotice(`${result.deletedCount} registration${result.deletedCount === 1 ? "" : "s"} permanently deleted. Payment records were preserved.`);
      await refresh();
    } catch (e) {
      const status = (e as Error & { status?: number }).status;
      if (status === 404) {
        // Already gone, for example deleted in another tab.
        removeDeletedRegistrations(registrationIds);
        setNotice("The selected registrations had already been deleted.");
        await refresh();
      } else if (status === 401) {
        setDeleteError("Your admin session has expired. Nothing was deleted. Refresh the page and sign in again.");
      } else if (status === 403) {
        setDeleteError("You are not allowed to delete registrations from this address. Nothing was deleted.");
      } else if (status) {
        setDeleteError(e instanceof Error ? e.message : "Could not delete the registrations.");
      } else {
        setDeleteError("The server could not be reached, so the result is unknown. Refresh the list before trying again.");
      }
    } finally {
      deleteInFlight.current = false;
      setDeletingRegistrations(false);
    }
  };

  const allTabs: { id: Tab; label: string; icon: typeof LayoutDashboard }[] = [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    { id: "seminars", label: "Seminars", icon: CalendarDays },
    { id: "registrations", label: "Registrations", icon: Users },
    { id: "notifications", label: "Notifications", icon: Bell },
    { id: "payments", label: "Payments", icon: CreditCard },
    { id: "automations", label: "Automations", icon: RefreshCw },
    { id: "live-seminar", label: "Live Seminar", icon: Video },
    { id: "student-journey", label: "Student Journey", icon: Activity },
    { id: "access", label: "Access & Seats", icon: Ticket },
    { id: "team", label: "Administrators", icon: ShieldCheck },
    { id: "audit-log", label: "Audit Log", icon: ScrollText },
    { id: "account", label: "My Account", icon: UserRound },
  ];
  const can = (...anyOf: Permission[]) => me !== null && mayDo(me, ...anyOf);
  const visible: Record<Tab, boolean> = {
    overview: true, seminars: can("seminars"), registrations: can("registrations"),
    notifications: can("messages", "settings"), payments: can("payments", "settings"), automations: can("messages", "settings"),
    "live-seminar": can("live"), "student-journey": can("registrations"), access: can("registrations", "payments", "access"),
    team: me?.role === "super_admin", "audit-log": me?.role === "super_admin", account: true,
  };
  const nav = allTabs.filter(item => visible[item.id]);

  if (!connected || !me) return (
    <AdminLogin request={api} checking={loading} connectionError={error} onSignedIn={async () => { setTab("overview"); await refresh(); }}/>
  );

  return (
    <div className="ss-admin">
      <aside className={`ss-sidebar ${mobileNav ? "open" : ""}`}>
        <div className="ss-brand"><span className="ss-brand-mark">S</span><span>STAR<span>STEPS</span><small>ADMIN CONSOLE</small></span></div>
        <div className="ss-nav-label">WORKSPACE</div>
        <nav>{nav.map(item => { const Icon = item.icon; return <button key={item.id} className={`ss-nav-item ${tab === item.id ? "active" : ""}`} onClick={() => { setTab(item.id); setMobileNav(false); }}><Icon size={18}/>{item.label}{item.id === "notifications" && failedMessages.total > 0 && <i>{failedMessages.total}</i>}{item.id === "payments" && paymentsToReview > 0 && <i>{paymentsToReview}</i>}</button>; })}</nav>
        <div className="ss-sidebar-bottom"><div className="ss-user-chip"><span>{me.name.slice(0, 2).toUpperCase()}</span><div><b>{me.name}</b><small>{me.role === "super_admin" ? "Super Admin" : "Administrator"}</small></div><span className="ss-online"/></div><button className="ss-logout" onClick={() => void disconnect()}><LogOut size={16}/> Sign out</button></div>
      </aside>
      {mobileNav && <button className="ss-scrim" aria-label="Close menu" onClick={() => setMobileNav(false)}/>}
      <main className="ss-main">
        <header className="ss-topbar"><button className="ss-menu" onClick={() => setMobileNav(true)} aria-label="Open menu" aria-expanded={mobileNav}><Menu/></button><div className="ss-breadcrumb">Workspace <span>/</span> <b>{nav.find(n => n.id === tab)?.label}</b></div><div className="ss-top-actions"><span className="ss-live"><i/> API connected</span><button className="ss-icon-btn" onClick={() => void refresh()} title="Refresh" aria-label="Refresh"><RefreshCw size={17}/></button></div></header>
        <div className="ss-content">
          <div className="ss-page-heading"><div><p className="ss-kicker">STAR STEPS / ADMINISTRATION</p><h1>{tab === "overview" ? "Dashboard overview" : nav.find(n => n.id === tab)?.label}</h1><p className="ss-muted">{tab === "overview" ? "Your seminar operations at a glance." : tab === "seminars" ? "Create, publish and reschedule seminars, and see who is registered." : tab === "registrations" ? "View and search student registrations." : tab === "notifications" ? "Manage Meta WhatsApp and email notifications." : tab === "automations" ? "Configure timing, retries, templates and pause/resume controls." : descriptions[tab] ?? "Schedule and host interactive live seminars."}</p></div><button className="ss-secondary" onClick={() => void refresh()} disabled={loading}><RefreshCw size={16} className={loading ? "ss-spin" : ""}/> Refresh</button></div>
          {error && <div className="ss-alert error">{error}</div>}{notice && <div className="ss-alert success"><CheckCircle2 size={16}/>{notice}</div>}
          {me.shared && <div className="ss-alert error"><span><b>Shared password in use.</b> Set up a personal Super Admin on the server with <code>npm run admin:setup</code>. The shared password then stops working, and everyone can get an own account.</span></div>}
          {tab === "overview" && <>
            {!can("registrations") && !can("messages", "settings") && <section className="ss-panel"><p className="ss-help">Choose an area in the menu. A Super Admin decides which areas you can use.</p></section>}
            {can("registrations") && <div className="ss-stats">
              <Stat icon={<Users/>} label="Total registrations" value={registrations.length} tone="green"/>
              <Stat icon={<CheckCircle2/>} label="Registered" value={registrations.filter(r => r.status === "registered" || !r.status).length} tone="blue"/>
              <Stat icon={<MessageCircle/>} label="WhatsApp sent" value={logs.filter(l => l.channel === "whatsapp" && l.status === "sent").length} tone="violet"/>
              <Stat icon={<XCircle/>} label="Failed notifications" value={logsFailed} tone="amber"/>
            </div>}
            <div className="ss-two-col">
              {can("registrations") && <section className="ss-panel"><div className="ss-panel-head"><div><h2>Recent registrations</h2><p>Latest student sign-ups</p></div><button className="ss-text-btn" onClick={() => setTab("registrations")}>View all <ArrowUpRight size={15}/></button></div><RegistrationTable rows={registrations.slice(0,6)} onResendEmail={can("messages") ? resendRegistrationEmail : undefined}/></section>}
              {can("messages", "settings") && <section className="ss-panel"><div className="ss-panel-head"><div><h2>Notification health</h2><p>Delivery attempts recorded by backend</p></div><Bell size={19}/></div><div className="ss-health-row"><span className="ss-health-icon green"><CheckCircle2/></span><div><b>{logsSent} successful</b><small>Sent notifications</small></div></div><div className="ss-health-row"><span className="ss-health-icon red"><XCircle/></span><div><b>{logsFailed} failed</b><small>Failed delivery attempts</small></div></div><div className="ss-health-note">Direct Meta template tests are separate from registration-triggered delivery. Use the latest log entry to verify the live flow.</div><button className="ss-secondary ss-full" onClick={() => setTab("notifications")}>Open notification centre</button></section>}
            </div>
          </>}
          {tab === "registrations" && <section className="ss-panel"><div className="ss-panel-head ss-table-head"><div><h2>All registrations</h2><p>{filtered.length} records found</p></div><div className="ss-search"><Search size={16}/><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name, phone or email"/></div></div>{can("registrations.delete") && <div className="ss-bulk-actions"><span aria-live="polite"><b>{selectedRegistrations.length} selected</b>{hiddenSelectedCount > 0 && ` · ${hiddenSelectedCount} hidden by search`}{tooManySelected && ` · Select up to ${MAX_BULK_DELETE} at a time`}</span><button className="ss-danger" disabled={selectedRegistrations.length === 0 || tooManySelected || deletingRegistrations} onClick={() => { setDeleteError(""); setDeleteModalOpen(true); }}><Trash2 size={15}/> Permanently Delete Selected</button></div>}<RegistrationTable rows={filtered} onResendEmail={can("messages") ? resendRegistrationEmail : undefined} selection={!can("registrations.delete") ? undefined : { selectedIds: selectedRegistrationIds, onToggleSelected: toggleRegistrationSelection, onToggleVisible: toggleVisibleRegistrationSelection }}/></section>}
          {tab === "notifications" && settings && <div className="ss-stack">
            <fieldset className="ss-fieldset ss-stack" disabled={!can("settings")}>
            <div className="ss-channel-grid">
              <section className="ss-panel ss-channel"><div className="ss-channel-title"><span className="ss-channel-icon email"><Mail/></span><div><h2>Email notifications</h2><p>Registration confirmation emails</p></div></div><Toggle label="Enable automatic email" checked={settings.emailEnabled} onChange={v => setSettings({...settings,emailEnabled:v})}/><label className="ss-label">Email subject</label><input className="ss-input" value={settings.emailSubject || ""} onChange={e => setSettings({...settings,emailSubject:e.target.value})}/><label className="ss-label">Email template</label><textarea className="ss-textarea" rows={5} value={settings.emailTemplate || ""} onChange={e => setSettings({...settings,emailTemplate:e.target.value})} placeholder="Leave blank to use the default email template."/></section>
              <section className="ss-panel ss-channel"><div className="ss-channel-title"><span className="ss-channel-icon whatsapp"><MessageCircle/></span><div><h2>WhatsApp via Meta</h2><p>Meta WhatsApp Cloud API</p></div></div><Toggle label="Enable automatic WhatsApp" checked={settings.whatsappEnabled} onChange={v => setSettings({...settings,whatsappEnabled:v})}/><div className="ss-meta-info"><CheckCircle2 size={16}/> Also start <b>Registration confirmation (WhatsApp)</b> under Automations. Nothing is sent while the server is in dry-run mode.</div><label className="ss-label">Dashboard message preview template</label><textarea className="ss-textarea" rows={5} value={settings.whatsappTemplate || ""} onChange={e => setSettings({...settings,whatsappTemplate:e.target.value})}/><p className="ss-help">This text is for reference only. Students receive the template approved in Meta, filled with the variables set under Automations.</p></section>
            </div>
            <section className="ss-panel"><div className="ss-panel-head"><div><h2>Notification event controls</h2><p>Switch event categories on or off in settings.</p></div></div><div className="ss-event-grid">{eventLabels.map(ev => <Toggle key={ev.key} label={ev.label} detail={ev.detail} disabled={Boolean(ev.fixed)} checked={ev.fixed ? ev.fixed === "always" : Boolean(settings.events?.[ev.key])} onChange={v => setSettings({...settings,events:{...settings.events,[ev.key]:v}})}/>)}</div><div className="ss-panel-footer"><span>Changes apply after saving.</span><button className="ss-primary" disabled={saving} onClick={() => void saveSettings()}><Save size={16}/>{saving ? "Saving…" : "Save notification settings"}</button></div></section>
            </fieldset>
            {failedMessages.jobs.length > 0 && <FailedMessagePanel {...failedMessages} onDone={async message => { await refresh(); setNotice(message); }}/>}
            <section className="ss-panel"><div className="ss-panel-head"><div><h2>Notification history</h2><p>Latest 100 backend delivery attempts</p></div><span className="ss-log-summary">{logsSent} sent · {logsFailed} failed</span></div><LogTable rows={logs}/></section>
          </div>}
          {tab === "automations" && <div className="ss-stack">
            {automations.map((automation) => (
              <section className="ss-panel" key={automation.key}>
                <fieldset className="ss-fieldset" disabled={!can("settings")}>
                <div className="ss-panel-head">
                  <div>
                    <h2>{automation.name}</h2>
                    <p>{automation.description}</p>
                  </div>
                  <Toggle
                    label={automation.active ? "Active" : "Paused"}
                    checked={automation.active}
                    onChange={() => void toggleAutomation(automation)}
                  />
                </div>
                <div className="ss-channel-grid">
                  <div>
                    <label className="ss-label">Channel</label>
                    <select
                      className="ss-input"
                      value={automation.channel}
                      onChange={(event) => setAutomations((current) =>
                        current.map((item) => item.key === automation.key
                          ? { ...item, channel: event.target.value as "email"|"whatsapp" }
                          : item)
                      )}
                    >
                      <option value="email">Email</option>
                      <option value="whatsapp">WhatsApp</option>
                    </select>
                    <label className="ss-label">Template</label>
                    <input
                      className="ss-input"
                      value={automation.templateName}
                      onChange={(event) => setAutomations((current) =>
                        current.map((item) => item.key === automation.key
                          ? { ...item, templateName: event.target.value }
                          : item)
                      )}
                    />
                    <label className="ss-label">Template language</label>
                    <input
                      className="ss-input"
                      value={automation.templateLanguage}
                      onChange={(event) => setAutomations((current) =>
                        current.map((item) => item.key === automation.key
                          ? { ...item, templateLanguage: event.target.value }
                          : item)
                      )}
                    />
                  </div>
                  <div>
                    <label className="ss-label">Initial delay (seconds)</label>
                    <input
                      type="number"
                      min="0"
                      className="ss-input"
                      value={automation.initialDelaySeconds}
                      onChange={(event) => setAutomations((current) =>
                        current.map((item) => item.key === automation.key
                          ? { ...item, initialDelaySeconds: Number(event.target.value) }
                          : item)
                      )}
                    />
                    <label className="ss-label">Repeat frequency (seconds)</label>
                    <input
                      type="number"
                      min="0"
                      className="ss-input"
                      value={automation.repeatFrequencySeconds}
                      onChange={(event) => setAutomations((current) =>
                        current.map((item) => item.key === automation.key
                          ? { ...item, repeatFrequencySeconds: Number(event.target.value) }
                          : item)
                      )}
                    />
                    <label className="ss-label">Maximum attempts</label>
                    <input
                      type="number"
                      min="1"
                      className="ss-input"
                      value={automation.maxAttempts}
                      onChange={(event) => setAutomations((current) =>
                        current.map((item) => item.key === automation.key
                          ? { ...item, maxAttempts: Number(event.target.value) }
                          : item)
                      )}
                    />
                    <label className="ss-label">Retry interval (seconds)</label>
                    <input
                      type="number"
                      min="0"
                      className="ss-input"
                      value={automation.retryIntervalSeconds}
                      onChange={(event) => setAutomations((current) =>
                        current.map((item) => item.key === automation.key
                          ? { ...item, retryIntervalSeconds: Number(event.target.value) }
                          : item)
                      )}
                    />
                  </div>
                </div>
                {hasVariables(automation) && (
                  <div>
                    <label className="ss-label" htmlFor={`${automation.key}-variables`}>Template variables, in the order of the template approved in Meta</label>
                    <textarea
                      id={`${automation.key}-variables`}
                      className="ss-textarea"
                      rows={6}
                      value={(automation.variableMappings || []).map(({ source }) => source).join("\n")}
                      onChange={(event) => setAutomations((current) =>
                        current.map((item) => item.key === automation.key
                          ? { ...item, variableMappings: event.target.value.split("\n").map((source) => ({ name: source, source })) }
                          : item)
                      )}
                    />
                    <p className="ss-help">One per line: registration.studentName, studentId, parentName, seminarName, seminarDate, seminarTime, seminarSlot, registrationDate or trackingId{automation.key.startsWith("seminar_") && "; for this message also notice.previousSchedule, notice.newSchedule or notice.reason"}. The number of lines must equal the number of variables in Meta.</p>
                  </div>
                )}
                <div className="ss-meta-info">
                  Trigger: <b>{automation.trigger}</b> · Stage: <b>{automation.studentStage}</b>
                  <br />Stop conditions: <b>{automation.stopConditions.join(", ") || "None"}</b>
                </div>
                <div className="ss-panel-footer">
                  <span>{automation.successCount} successes · {automation.failureCount} failures</span>
                  <button className="ss-primary" disabled={saving} onClick={() => void saveAutomation(automation)}>
                    <Save size={16} /> Save automation
                  </button>
                </div>
                </fieldset>
              </section>
            ))}
            {automations.length === 0 && (
              <section className="ss-panel ss-empty">
                <b>No automations configured</b>
                <span>Load the dashboard again to seed default automation definitions.</span>
              </section>
            )}
            {can("messages") && <section className="ss-panel">
              <div className="ss-panel-head"><div><h2>Communication history</h2><p>Latest 200 automation attempts</p></div></div>
              <div className="ss-table-wrap"><table className="ss-table">
                <thead><tr><th>Student</th><th>Channel</th><th>Template</th><th>Status</th><th>Attempt</th><th>Date</th></tr></thead>
                <tbody>{communication.map((log) => (
                  <tr key={log._id}>
                    <td data-label="Student"><b>{log.studentName || "Deleted registration"}</b><small>{log.manual ? "Manual resend" : "Automated"}</small></td>
                    <td data-label="Channel">{log.channel}</td><td data-label="Template">{log.templateName || "—"}</td>
                    <td data-label="Status"><span className={`ss-status ${log.status}`} title={log.error || log.providerMessageId || undefined}>{log.status}</span>{log.error && <small>{log.error}</small>}</td>
                    <td data-label="Attempt">{log.attempt}</td>
                    <td data-label="Date">{new Date(log.createdAt).toLocaleString("en-IN")}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            </section>}
          </div>}
          {tab === "seminars" && <SeminarManager request={api} me={me} onChanged={async () => { if (can("registrations", "live")) await loadPublicData(); }}/>}
          {tab === "access" && <AdminAccess request={api} me={me}/>}
          {tab === "team" && <AdminTeam request={api} me={me} onOwnChange={refresh}/>}
          {tab === "audit-log" && <AdminAuditLog request={api}/>}
          {tab === "account" && <AdminAccount key={me.id ?? "shared"} request={api} me={me} onChanged={refresh}/>}
          {tab === "live-seminar" && <LiveSeminarPanel registrations={registrations} />}
          {tab === "student-journey" && <StudentJourneyPanel />}
          {tab === "payments" && paymentReviews.duplicates.length > 0 && <DuplicatePaymentPanel duplicates={paymentReviews.duplicates} onDone={async message => { await refresh(); setNotice(message); }}/>}
          {tab === "payments" && paymentReviews.events.length > 0 && <WebhookReviewPanel events={paymentReviews.events} total={paymentReviews.eventTotal} onDone={async message => { await refresh(); setNotice(message); }}/>}
          {tab === "payments" && receiptReviews.reviews.length > 0 && <ReceiptReviewPanel {...receiptReviews} onDone={async message => { await refresh(); setNotice(message); }}/>}
          {tab === "payments" && <section className="ss-panel ss-fee-panel"><span className="ss-channel-icon payment"><IndianRupee/></span><h2>Seminar registration fee</h2><p className="ss-muted">Update the fee shown on the public registration page.</p><label className="ss-label" htmlFor="seminar-fee">Fee amount (INR)</label><div className="ss-fee-input"><span>₹</span><input id="seminar-fee" type="number" min="1" max="100000" value={fee} disabled={!can("settings")} onChange={e => setFee(e.target.value)}/></div><button className="ss-primary" disabled={saving || !can("settings") || Number(fee) < 1} onClick={() => void saveFee()}><Save size={16}/>{saving ? "Saving…" : "Save seminar fee"}</button></section>}
          <footer className="ss-footer">Star Steps Admin Console <span>•</span> Connected to Star Steps API</footer>
        </div>
      </main>
      {deleteModalOpen && <DeleteRegistrationsModal rows={selectedRegistrations} hiddenCount={hiddenSelectedCount} busy={deletingRegistrations} error={deleteError} onCancel={() => setDeleteModalOpen(false)} onConfirm={() => void permanentlyDeleteSelected()}/>}
    </div>
  );
}

function DuplicatePaymentPanel({duplicates,onDone}:{duplicates:DuplicatePayment[];onDone:(message:string)=>Promise<void>}) {
  return (
    <section className="ss-panel ss-receipt-reviews">
      <div className="ss-panel-head"><div><h2>Duplicate payments ({duplicates.length})</h2><p>These registrations were paid more than once. Check both payments in Razorpay and refund there if needed, then record the outcome here. No refund is issued from here.</p></div><AlertTriangle size={19}/></div>
      {duplicates.map(duplicate => <DuplicatePaymentForm key={duplicate._id} duplicate={duplicate} onDone={onDone}/>)}
    </section>
  );
}

function DuplicatePaymentForm({duplicate,onDone}:{duplicate:DuplicatePayment;onDone:(message:string)=>Promise<void>}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const student = duplicate.registrationId;
  const original = duplicate.duplicateOfPaymentId;

  const resolve = async (resolution: "refunded_manually" | "no_refund_needed") => {
    if (inFlight.current) return;
    if (!window.confirm(resolution === "refunded_manually" ? "Record that you have already refunded this payment in Razorpay? This does not send a refund." : "Record that no refund is needed for this payment?")) return;
    inFlight.current = true;
    setBusy(true); setError("");
    try {
      await api(`/payments/duplicate-payments/${duplicate._id}/resolve`, {
        method: "POST",
        body: JSON.stringify({ resolution, note: note.trim() }),
      });
      await onDone("Duplicate payment outcome recorded.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the duplicate payment");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="ss-receipt-review">
      <p><b>{student?.studentName || "Deleted registration"}</b>{student && <> · {student.email} · {student.phone}</>}</p>
      <p>Second payment: <b>{duplicate.currency} {duplicate.amount}</b> · {duplicate.razorpayPaymentId} · Order {duplicate.razorpayOrderId}</p>
      {original && <p>First payment: {original.currency} {original.amount} · {original.razorpayPaymentId}</p>}
      <label className="ss-label">Note, such as the Razorpay refund ID<input className="ss-input" value={note} maxLength={500} disabled={busy} onChange={e => setNote(e.target.value)}/></label>
      {error && <div className="ss-alert error" role="alert">{error}</div>}
      <div className="ss-modal-actions"><button className="ss-secondary" disabled={busy || !note.trim()} onClick={() => void resolve("no_refund_needed")}>No refund needed</button><button className="ss-primary" disabled={busy || !note.trim()} onClick={() => void resolve("refunded_manually")}>{busy ? "Working…" : "Refunded in Razorpay"}</button></div>
    </div>
  );
}

function FailedMessagePanel({jobs,total,automaticRetries,onDone}:FailedMessages & {onDone:(message:string)=>Promise<void>}) {
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const act = async (id: string, action: "retry" | "dismiss") => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusyId(id); setError("");
    try {
      await api(`/notifications/failed/${id}/${action}`, { method: "POST" });
      await onDone(action === "retry" ? "Message sent." : "Message removed from the list.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the message");
    } finally {
      inFlight.current = false;
      setBusyId("");
    }
  };

  return (
    <section className="ss-panel ss-receipt-reviews">
      <div className="ss-panel-head"><div><h2>Messages not delivered ({total})</h2><p>{automaticRetries ? "Messages with a next attempt are sent again automatically." : "Automatic retries are switched off, so send them from here."} Fix the cause first, for example a wrong address.{total > jobs.length && ` The latest ${jobs.length} are shown.`}</p></div><AlertTriangle size={19}/></div>
      {error && <div className="ss-alert error" role="alert">{error}</div>}
      {jobs.map(job => (
        <div className="ss-receipt-review" key={job._id}>
          <p><b>{messageNames[job.kind]}</b> · {job.registrationId ? `${job.registrationId.studentName} · ${job.kind.endsWith("whatsapp") ? job.registrationId.phone : job.registrationId.email}` : "Deleted registration"} · {new Date(job.createdAt).toLocaleString("en-IN")}</p>
          <p>{job.attempts} attempt{job.attempts === 1 ? "" : "s"} · {job.lastError || "No error recorded"}{automaticRetries && job.nextAttemptAt && ` · Next attempt ${new Date(job.nextAttemptAt).toLocaleString("en-IN")}`}</p>
          <div className="ss-modal-actions">
            <button className="ss-secondary" disabled={Boolean(busyId)} onClick={() => void act(job._id, "dismiss")}>Dismiss</button>
            <button className="ss-secondary" disabled={Boolean(busyId)} onClick={() => void act(job._id, "retry")}><RefreshCw size={15} className={busyId === job._id ? "ss-spin" : ""}/>{busyId === job._id ? "Working…" : "Send again"}</button>
          </div>
        </div>
      ))}
    </section>
  );
}

function WebhookReviewPanel({events,total,onDone}:{events:WebhookReview[];total:number;onDone:(message:string)=>Promise<void>}) {
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  const retry = async (id: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusyId(id); setError("");
    try {
      await api(`/payments/webhook-reviews/${id}/retry`, { method: "POST" });
      await onDone("Payment event queued. Refresh in a few seconds to see the result.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not retry the payment event");
    } finally {
      inFlight.current = false;
      setBusyId("");
    }
  };

  return (
    <section className="ss-panel ss-receipt-reviews">
      <div className="ss-panel-head"><div><h2>Payment events needing review ({total})</h2><p>Razorpay reported these events, but they could not be processed automatically. Look up the payment in Razorpay, fix the cause, then retry.{total > events.length && ` The latest ${events.length} are shown.`}</p></div><AlertTriangle size={19}/></div>
      {error && <div className="ss-alert error" role="alert">{error}</div>}
      {events.map(event => (
        <div className="ss-receipt-review" key={event._id}>
          <p><b>{event.event}</b> · Payment {event.paymentId || "—"} · Order {event.orderId || "—"} · {new Date(event.receivedAt).toLocaleString("en-IN")}</p>
          <p>{event.attempts} attempt{event.attempts === 1 ? "" : "s"}{event.manualRetryCount ? ` · retried by an admin ${event.manualRetryCount} time${event.manualRetryCount === 1 ? "" : "s"}` : ""} · {event.lastError || "No error recorded"}</p>
          <div className="ss-modal-actions"><button className="ss-secondary" disabled={Boolean(busyId)} onClick={() => void retry(event._id)}><RefreshCw size={15} className={busyId === event._id ? "ss-spin" : ""}/>{busyId === event._id ? "Working…" : "Retry"}</button></div>
        </div>
      ))}
    </section>
  );
}

function ReceiptReviewPanel({reviews,automaticRetries,onDone}:ReceiptReviews & {onDone:(message:string)=>Promise<void>}) {
  return (
    <section className="ss-panel ss-receipt-reviews">
      <div className="ss-panel-head"><div><h2>Undelivered receipts ({reviews.length})</h2><p>These payments were received, but no receipt was delivered. {automaticRetries ? "Receipts with a next attempt are sent again automatically." : "Automatic retries are switched off, so send them from here."} If the registration was permanently deleted, look up the payer in Razorpay before sending. No refund is issued from here.</p></div><AlertTriangle size={19}/></div>
      {reviews.map(review => <ReceiptReviewForm key={review._id} review={review} automaticRetries={automaticRetries} onDone={onDone}/>)}
    </section>
  );
}

function ReceiptReviewForm({review,automaticRetries,onDone}:{review:ReceiptReview;automaticRetries:boolean;onDone:(message:string)=>Promise<void>}) {
  const student = review.registrationId;
  const [form, setForm] = useState({ studentName: student?.studentName || "", seminar: student?.seminarName || student?.seminarSlot || "", email: student?.email || "", phone: student?.phone || "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const complete = Boolean(form.studentName.trim() && form.seminar.trim() && (form.email.trim() || form.phone.trim()));

  const submit = async (action: "send" | "resolve") => {
    if (inFlight.current) return;
    if (action === "resolve" && !window.confirm("Mark this as handled without sending a receipt?")) return;
    inFlight.current = true;
    setBusy(true); setError("");
    try {
      await api(`/payments/receipt-reviews/${review._id}/${action}`, {
        method: "POST",
        body: JSON.stringify(action === "send" ? { ...form, email: form.email.trim(), phone: form.phone.trim() } : {}),
      });
      await onDone(action === "send" ? "Receipt sent." : "Receipt marked as handled.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the receipt");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const field = (key: keyof typeof form, label: string, type = "text") => (
    <label className="ss-label">{label}<input className="ss-input" type={type} value={form[key]} disabled={busy} onChange={e => setForm({ ...form, [key]: e.target.value })}/></label>
  );

  return (
    <form className="ss-receipt-review" onSubmit={e => { e.preventDefault(); void submit("send"); }}>
      <p><b>{review.currency} {review.amount}</b> · Payment {review.razorpayPaymentId} · Order {review.razorpayOrderId}</p>
      <p>{student ? "Registered student" : "Registration deleted"} · Email {review.receiptEmailSent ? "sent" : "not sent"} · WhatsApp {review.receiptWhatsAppSent ? "sent" : "not sent"}{review.receiptAttempts ? ` · ${review.receiptAttempts} attempt${review.receiptAttempts === 1 ? "" : "s"}` : ""}{automaticRetries && review.receiptNextAttemptAt ? ` · Next attempt ${new Date(review.receiptNextAttemptAt).toLocaleString("en-IN")}` : ""}</p>
      <div className="ss-receipt-fields">{field("studentName", "Student name")}{field("seminar", "Seminar")}{field("email", "Payer email", "email")}{field("phone", "Payer WhatsApp number", "tel")}</div>
      {error && <div className="ss-alert error" role="alert">{error}</div>}
      <div className="ss-modal-actions"><button type="button" className="ss-secondary" disabled={busy} onClick={() => void submit("resolve")}>Mark as handled</button><button className="ss-primary" disabled={busy || !complete}><Mail size={15}/>{busy ? "Working…" : "Send receipt"}</button></div>
    </form>
  );
}

function DeleteRegistrationsModal({rows,hiddenCount,busy,error,onCancel,onConfirm}:{rows:Registration[];hiddenCount:number;busy:boolean;error:string;onCancel:()=>void;onConfirm:()=>void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // showModal() traps focus and makes the page behind the dialog inert.
  useEffect(() => { dialog.current?.showModal(); }, []);
  const count = `${rows.length} registration${rows.length === 1 ? "" : "s"}`;
  return (
    <dialog ref={dialog} className="ss-modal" aria-labelledby="delete-registrations-title" onCancel={e => { e.preventDefault(); if (!busy) onCancel(); }}>
      <span className="ss-modal-icon"><AlertTriangle size={22}/></span>
      <h2 id="delete-registrations-title">Permanently delete {count}?</h2>
      <p>This is permanent and cannot be undone.</p>
      <ul className="ss-modal-names">{rows.map(r => <li key={r._id}><b>{r.studentName}</b><small>{r.email}</small></li>)}</ul>
      {hiddenCount > 0 && <p className="ss-modal-warning">{hiddenCount} of these {hiddenCount === 1 ? "is" : "are"} hidden by your current search.</p>}
      <ul className="ss-modal-facts">
        <li><b>Removed:</b> registration details, journey history, attendance and notification logs. A student with no other registration also loses their profile and private chat.</li>
        <li><b>Preserved:</b> financial Payment records and payment receipts.</li>
        <li><b>No refunds:</b> this action does not refund or reverse any payment.</li>
      </ul>
      {error && <div className="ss-alert error" role="alert">{error}</div>}
      <div className="ss-modal-actions">
        <button className="ss-secondary" autoFocus disabled={busy} onClick={onCancel}>Cancel</button>
        <button className="ss-danger" disabled={busy || rows.length === 0} onClick={onConfirm}>{busy ? <><RefreshCw size={15} className="ss-spin"/> Deleting…</> : <><Trash2 size={15}/> Permanently Delete</>}</button>
      </div>
    </dialog>
  );
}

type JourneyTimelineItem = {
  type: string;
  title: string;
  description: string;
  occurredAt: string;
  metadata?: Record<string, unknown>;
};

type StudentJourney = {
  registration: {
    _id: string;
    studentId: string;
    trackingId: string;
    studentName: string;
    parentName: string;
    email: string;
    phone: string;
    grade: string;
    seminarName: string;
    seminarDate: string;
    seminarTime: string;
    seminarSlot: string;
    status: string;
    createdAt: string;
  };
  payments: Array<{
    _id: string;
    amount: number;
    currency: string;
    status: string;
    refundStatus?: string;
    razorpayOrderId: string;
    razorpayPaymentId: string;
    createdAt: string;
    updatedAt: string;
  }>;
  attendance: Array<{
    _id: string;
    runNumber: number;
    joinedAt: string;
    leftAt: string | null;
    durationSeconds: number;
    status: string;
  }>;
  timeline: JourneyTimelineItem[];
};

function StudentJourneyPanel() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<StudentJourney[]>([]);
  const [selected, setSelected] = useState<StudentJourney | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const searchStudents = async () => {
    if (query.trim().length < 2) {
      setMessage("Enter at least 2 characters.");
      return;
    }

    setBusy(true);
    setMessage("");
    setSelected(null);

    try {
      const response = await api<{
        success: boolean;
        count: number;
        journeys: StudentJourney[];
      }>(`/admin/student-journey?search=${encodeURIComponent(query.trim())}`);

      setResults(response.journeys || []);
      setMessage(
        response.journeys.length
          ? `${response.count} matching registration(s) found.`
          : "No matching student records found."
      );
    } catch (error) {
      setResults([]);
      setMessage(
        error instanceof Error ? error.message : "Student search failed."
      );
    } finally {
      setBusy(false);
    }
  };

  const formatDate = (value?: string | null) =>
    value ? new Date(value).toLocaleString("en-IN") : "Not recorded";

  const duration = (seconds: number) => {
    const minutes = Math.floor(seconds / 60);
    const remaining = seconds % 60;
    return `${minutes}m ${remaining}s`;
  };

  return (
    <div className="ss-journey">
      <section className="ss-panel">
        <div className="ss-panel-head">
          <div>
            <h2>Find student journey</h2>
            <p>Search using Student ID, Tracking ID, name, email or phone.</p>
          </div>
          <Activity size={22} />
        </div>
        <div className="ss-journey-search">
          <input
            className="ss-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void searchStudents();
            }}
            placeholder="Enter student ID, tracking ID, name, email or phone"
          />
          <button
            className="ss-primary"
            disabled={busy || query.trim().length < 2}
            onClick={() => void searchStudents()}
          >
            <Search size={16} />
            {busy ? "Searching…" : "Search"}
          </button>
        </div>
        {message && <p className="ss-journey-message">{message}</p>}
      </section>

      {results.length > 0 && (
        <section className="ss-panel">
          <div className="ss-panel-head">
            <div>
              <h2>Search results</h2>
              <p>Select a registration to view its journey.</p>
            </div>
          </div>
          <div className="ss-journey-results">
            {results.map((item) => (
              <button
                type="button"
                key={item.registration._id}
                className={`ss-journey-result ${
                  selected?.registration._id === item.registration._id
                    ? "active"
                    : ""
                }`}
                onClick={() => setSelected(item)}
              >
                <span>
                  <b>{item.registration.studentName}</b>
                  <small>{item.registration.studentId || "Student ID unavailable"}</small>
                  <small>{item.registration.email}</small>
                </span>
                <span>
                  <small>{item.registration.trackingId || "No tracking ID"}</small>
                  <small>{item.registration.seminarName}</small>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {selected && (
        <>
          <section className="ss-panel">
            <div className="ss-panel-head">
              <div>
                <h2>{selected.registration.studentName}</h2>
                <p>Student registration profile</p>
              </div>
              <span className={`ss-status ${selected.registration.status}`}>
                {selected.registration.status}
              </span>
            </div>
            <div className="ss-journey-profile">
              <div><small>Student ID</small><b>{selected.registration.studentId || "—"}</b></div>
              <div><small>Tracking ID</small><b>{selected.registration.trackingId || "—"}</b></div>
              <div><small>Email</small><b>{selected.registration.email}</b></div>
              <div><small>Phone</small><b>{selected.registration.phone}</b></div>
              <div><small>Grade</small><b>{selected.registration.grade || "—"}</b></div>
              <div><small>Registered</small><b>{formatDate(selected.registration.createdAt)}</b></div>
              <div><small>Seminar</small><b>{selected.registration.seminarName}</b></div>
              <div><small>Seminar slot</small><b>{selected.registration.seminarSlot}</b></div>
            </div>
          </section>

          <section className="ss-panel">
            <div className="ss-panel-head">
              <div>
                <h2>Payment history</h2>
                <p>{selected.payments.length} payment record(s)</p>
              </div>
              <CreditCard size={20} />
            </div>
            {selected.payments.length === 0 ? (
              <div className="ss-empty">No payment records found.</div>
            ) : (
              <div className="ss-table-wrap">
                <table className="ss-table">
                  <thead>
                    <tr><th>Amount</th><th>Status</th><th>Order ID</th><th>Payment ID</th><th>Created</th></tr>
                  </thead>
                  <tbody>
                    {selected.payments.map((payment) => (
                      <tr key={payment._id}>
                        <td data-label="Amount"><b>₹{payment.amount.toFixed(2)}</b></td>
                        <td data-label="Status"><span className={`ss-status ${payment.status}`}>{payment.status}</span>{payment.refundStatus && <small>Refund: {payment.refundStatus}</small>}</td>
                        <td data-label="Order ID">{payment.razorpayOrderId || "—"}</td>
                        <td data-label="Payment ID">{payment.razorpayPaymentId || "—"}</td>
                        <td data-label="Created">{formatDate(payment.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="ss-panel">
            <div className="ss-panel-head">
              <div>
                <h2>Live seminar attendance</h2>
                <p>{selected.attendance.length} attendance record(s)</p>
              </div>
              <Video size={20} />
            </div>
            {selected.attendance.length === 0 ? (
              <div className="ss-empty">No attendance records found.</div>
            ) : (
              <div className="ss-table-wrap">
                <table className="ss-table">
                  <thead>
                    <tr><th>Run</th><th>Joined</th><th>Left</th><th>Duration</th><th>Status</th></tr>
                  </thead>
                  <tbody>
                    {selected.attendance.map((item) => (
                      <tr key={item._id}>
                        <td data-label="Run">Run {item.runNumber}</td>
                        <td data-label="Joined">{formatDate(item.joinedAt)}</td>
                        <td data-label="Left">{formatDate(item.leftAt)}</td>
                        <td data-label="Duration">{duration(item.durationSeconds)}</td>
                        <td data-label="Status"><span className={`ss-status ${item.status}`}>{item.status}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="ss-panel">
            <div className="ss-panel-head">
              <div>
                <h2>Journey timeline</h2>
                <p>Chronological records from the database.</p>
              </div>
              <Activity size={20} />
            </div>
            {selected.timeline.length === 0 ? (
              <div className="ss-empty">No journey events recorded.</div>
            ) : (
              <div className="ss-journey-timeline">
                {selected.timeline.map((event, index) => (
                  <div className="ss-journey-event" key={`${event.type}-${event.occurredAt}-${index}`}>
                    <span className="ss-journey-dot" />
                    <div>
                      <b>{event.title}</b>
                      <p>{event.description}</p>
                      <small>{formatDate(event.occurredAt)}</small>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}


function Stat({icon,label,value,tone}:{icon:ReactNode;label:string;value:number;tone:string}) {
  return <div className="ss-stat"><span className={`ss-stat-icon ${tone}`}>{icon}</span><div><small>{label}</small><strong>{value}</strong></div></div>;
}
function Toggle({label,detail,checked,disabled,onChange}:{label:string;detail?:string;checked:boolean;disabled?:boolean;onChange:(v:boolean)=>void}) {
  return <label className="ss-toggle-row"><span><b>{label}</b>{detail && <small>{detail}</small>}</span><input type="checkbox" checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/><i/></label>;
}
type RegistrationSelection = { selectedIds: Set<string>; onToggleSelected: (registrationId:string)=>void; onToggleVisible: (rows:Registration[])=>void };
function RegistrationTable({rows,onResendEmail,selection}:{rows:Registration[];onResendEmail?: (registrationId:string)=>void;selection?:RegistrationSelection}) {
  const selectedCount = selection ? rows.filter(r => selection.selectedIds.has(r._id)).length : 0;
  if (!rows.length) return <div className="ss-empty"><Users size={24}/><b>No registrations found</b><span>New registrations will appear here.</span></div>;
  return <div className="ss-table-wrap"><table className="ss-table"><thead><tr>{selection && <th className="ss-check-cell"><label><input type="checkbox" aria-label="Select all shown registrations" checked={selectedCount === rows.length} ref={el => { if (el) el.indeterminate = selectedCount > 0 && selectedCount < rows.length; }} onChange={() => selection.onToggleVisible(rows)}/><span>Select all shown</span></label></th>}<th>Student</th><th>Contact</th><th>Seminar / slot</th><th>Status</th><th>Date</th><th>Action</th></tr></thead><tbody>{rows.map(r=><tr key={r._id} className={selection?.selectedIds.has(r._id) ? "ss-row-selected" : undefined}>{selection && <td className="ss-check-cell"><label><input type="checkbox" aria-label={`Select ${r.studentName}`} checked={selection.selectedIds.has(r._id)} onChange={() => selection.onToggleSelected(r._id)}/></label></td>}<td data-label="Student"><b>{r.studentName}</b><small>{r.parentName || r.grade || "Student"}</small></td><td data-label="Contact">{r.phone}<small>{r.email}</small></td><td data-label="Seminar / slot"><b>{r.seminarName || "—"}</b><small>{r.seminarSlot || `${r.seminarDate || ""} ${r.seminarTime || ""}`}</small></td><td data-label="Status"><span className={`ss-status ${(r.status || "registered").toLowerCase()}`}>{r.status || "registered"}</span></td><td data-label="Date">{r.createdAt ? new Date(r.createdAt).toLocaleDateString("en-IN") : "—"}</td><td data-label="Action">{onResendEmail && <button className="ss-text-btn" onClick={() => onResendEmail(r._id)}>Resend email</button>}</td></tr>)}</tbody></table></div>;
}
function LogTable({rows}:{rows:Log[]}) {
  if (!rows.length) return <div className="ss-empty"><Bell size={24}/><b>No notification attempts yet</b><span>Delivery logs will appear after a registration or payment event.</span></div>;
  return <div className="ss-table-wrap"><table className="ss-table"><thead><tr><th>Student</th><th>Channel</th><th>Recipient</th><th>Status</th><th>Error / message</th><th>Date</th></tr></thead><tbody>{rows.map(l=><tr key={l._id}><td data-label="Student"><b>{l.studentName}</b></td><td data-label="Channel"><span className="ss-channel-cell">{l.channel === "email" ? <Mail size={15}/> : <MessageCircle size={15}/>} {l.channel}</span></td><td data-label="Recipient">{l.recipient}</td><td data-label="Status"><span className={`ss-status ${l.status}`}>{l.status}</span></td><td data-label="Error / message" className="ss-error-cell">{l.error || l.message || "—"}</td><td data-label="Date">{new Date(l.createdAt).toLocaleString("en-IN")}</td></tr>)}</tbody></table></div>;
}
