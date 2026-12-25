import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  LayoutDashboard, Users, Bell, CreditCard, RefreshCw, Search, LogOut, Video,
  CheckCircle2, XCircle, Mail, MessageCircle, Activity,
  Save, ShieldCheck, IndianRupee, Menu, ArrowUpRight, Trash2, AlertTriangle,
} from "lucide-react";
import LiveSeminarPanel from "./LiveSeminarPanel";
import "./AdminDashboard.css";

const API_URL = import.meta.env.VITE_API_URL || "https://star-steps-online-seminar.onrender.com/api/v1";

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
  stopConditions: string[]; successCount: number; failureCount: number;
  nextExecutionAt?: string; lastExecutionAt?: string;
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
};
type Tab = "overview" | "registrations" | "notifications" | "payments" | "automations" | "live-seminar" | "student-journey";

const eventLabels: { key: EventKey; label: string; detail: string }[] = [
  { key: "registrationConfirmation", label: "Registration confirmation", detail: "After a student registers" },
  { key: "adminNewRegistration", label: "New registration alert", detail: "Notify the admin about a new registration" },
  { key: "paymentPending", label: "Payment pending", detail: "Incomplete payment follow-up" },
  { key: "paymentSuccess", label: "Payment successful", detail: "After successful payment" },
  { key: "paymentFailed", label: "Payment failed", detail: "When payment verification fails" },
  { key: "paymentReceipt", label: "Payment receipt", detail: "Send payment receipt" },
  { key: "interviewerAssigned", label: "Interviewer assigned", detail: "When an interviewer is assigned" },
  { key: "seminarReminder24h", label: "24-hour reminder", detail: "One day before the seminar" },
  { key: "seminarReminder1h", label: "1-hour reminder", detail: "One hour before the seminar" },
  { key: "seminarStarting", label: "Seminar starting", detail: "Session joining information" },
  { key: "seminarCompleted", label: "Seminar completed", detail: "After the session ends" },
  { key: "feedbackRequest", label: "Feedback request", detail: "Ask students for feedback" },
  { key: "followUp", label: "Follow-up", detail: "Post-seminar follow-up" },
];

const emptyEvents = Object.fromEntries(eventLabels.map(e => [e.key, e.key === "registrationConfirmation"])) as Record<EventKey, boolean>;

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

async function loadReceiptReviews(): Promise<ReceiptReview[]> {
  try {
    return (await api<{ reviews: ReceiptReview[] }>("/payments/receipt-reviews")).reviews || [];
  } catch (e) {
    // The API may be deployed after the web app; an older one has no such route.
    if ((e as Error & { status?: number }).status === 404) return [];
    throw e;
  }
}

export default function AdminDashboard() {
  const [tab, setTab] = useState<Tab>("overview");
  const [mobileNav, setMobileNav] = useState(false);
  const [passwordDraft, setPasswordDraft] = useState("");
  const [connected, setConnected] = useState(false);
  const [registrations, setRegistrations] = useState<Registration[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [logs, setLogs] = useState<Log[]>([]);
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [communication, setCommunication] = useState<Communication[]>([]);
  const [receiptReviews, setReceiptReviews] = useState<ReceiptReview[]>([]);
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

  const loadAdminData = useCallback(async (
    isActive: () => boolean = () => true
  ) => {
    const [s, l, p, a, c, reviews] = await Promise.all([
      api<{ settings: Settings }>("/notifications/settings"),
      api<{ logs: Log[] }>("/notifications/logs"),
      api<{ settings: { seminarFee: number } }>("/payments/settings"),
      api<{ automations: Automation[] }>("/notifications/automations"),
      api<{ logs: Communication[] }>("/notifications/communication"),
      loadReceiptReviews(),
    ]);

    if (!isActive()) return;

    setSettings({ ...s.settings, events: { ...emptyEvents, ...(s.settings.events || {}) } });
    setLogs(l.logs || []);
    setFee(String(p.settings.seminarFee ?? 99));
    setAutomations(a.automations || []);
    setCommunication(c.logs || []);
    setReceiptReviews(reviews);
    setConnected(true);
  }, []);


  const refresh = useCallback(async (isActive: () => boolean = () => true) => {
    if (!isActive()) return;

    setLoading(true);
    setError("");

    try {
      await api<{ authenticated: boolean }>("/admin/auth/me");

      if (!isActive()) return;

      await Promise.all([
        loadPublicData(isActive),
        loadAdminData(isActive),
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
      setReceiptReviews([]);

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

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return registrations;
    return registrations.filter(r => [r.studentName, r.parentName, r.phone, r.email, r.seminarName].some(v => v?.toLowerCase().includes(q)));
  }, [registrations, search]);

  const logsFailed = logs.filter(l => l.status === "failed").length;
  const logsSent = logs.filter(l => l.status === "sent").length;

  const connect = async () => {
    setLoading(true);
    setError("");

    try {
      await api<{ success: boolean }>("/admin/auth/login", {
        method: "POST",
        body: JSON.stringify({ password: passwordDraft }),
      });

      await Promise.all([
        loadPublicData(),
        loadAdminData(),
      ]);

      setPasswordDraft("");
      setNotice("Admin access connected.");
    } catch (e) {
      setConnected(false);
      setError(e instanceof Error ? e.message : "Could not log in");
    } finally {
      setLoading(false);
    }
  };

  const disconnect = async () => {
    setLoading(true);

    try {
      await api<{ success: boolean }>("/admin/auth/logout", {
        method: "POST",
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Logout request failed");
    } finally {
      setConnected(false);
      setRegistrations([]);
      setSettings(null);
      setLogs([]);
      setAutomations([]);
      setCommunication([]);
      setReceiptReviews([]);
      setSelectedRegistrationIds(new Set());
      setPasswordDraft("");
      setNotice("Admin access disconnected.");
      setLoading(false);
    }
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

  const nav: { id: Tab; label: string; icon: typeof LayoutDashboard }[] = [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    { id: "registrations", label: "Registrations", icon: Users },
    { id: "notifications", label: "Notifications", icon: Bell },
    { id: "payments", label: "Payments", icon: CreditCard },
    { id: "automations", label: "Automations", icon: RefreshCw },
    { id: "live-seminar", label: "Live Seminar", icon: Video },
    { id: "student-journey", label: "Student Journey", icon: Activity },
  ];

  if (!connected) return (
    <div className="ss-login-shell">
      <div className="ss-login-card">
        <div className="ss-brand"><span className="ss-brand-mark">S</span><span>STAR<span>STEPS</span><small>ADMIN CONSOLE</small></span></div>
        <div className="ss-login-icon"><ShieldCheck size={27}/></div>
        <p className="ss-kicker">SECURE ADMIN ACCESS</p>
        <h1>Welcome back</h1>
        <p className="ss-muted">Connect to your Star Steps administration workspace.</p>
        <label className="ss-label" htmlFor="admin-password">Admin password</label>
        <input id="admin-password" className="ss-input" type="password" autoComplete="current-password" value={passwordDraft} onChange={e => setPasswordDraft(e.target.value)} onKeyDown={e => e.key === "Enter" && void connect()} placeholder="Enter your admin password"/>
        {error && <div className="ss-alert error">{error}</div>}
        <button className="ss-primary ss-full" disabled={!passwordDraft.trim() || loading} onClick={() => void connect()}>{loading ? "Signing in…" : "Sign in"}</button>
        <p className="ss-login-foot">Your session is protected by an HttpOnly cookie.</p>
      </div>
    </div>
  );

  return (
    <div className="ss-admin">
      <aside className={`ss-sidebar ${mobileNav ? "open" : ""}`}>
        <div className="ss-brand"><span className="ss-brand-mark">S</span><span>STAR<span>STEPS</span><small>ADMIN CONSOLE</small></span></div>
        <div className="ss-nav-label">WORKSPACE</div>
        <nav>{nav.map(item => { const Icon = item.icon; return <button key={item.id} className={`ss-nav-item ${tab === item.id ? "active" : ""}`} onClick={() => { setTab(item.id); setMobileNav(false); }}><Icon size={18}/>{item.label}{item.id === "notifications" && logsFailed > 0 && <i>{logsFailed}</i>}{item.id === "payments" && receiptReviews.length > 0 && <i>{receiptReviews.length}</i>}</button>; })}</nav>
        <div className="ss-sidebar-bottom"><div className="ss-user-chip"><span>SS</span><div><b>Star Steps Admin</b><small>Administrator</small></div><span className="ss-online"/></div><button className="ss-logout" onClick={disconnect}><LogOut size={16}/> Disconnect</button></div>
      </aside>
      {mobileNav && <button className="ss-scrim" aria-label="Close menu" onClick={() => setMobileNav(false)}/>}
      <main className="ss-main">
        <header className="ss-topbar"><button className="ss-menu" onClick={() => setMobileNav(true)} aria-label="Open menu"><Menu/></button><div className="ss-breadcrumb">Workspace <span>/</span> <b>{nav.find(n => n.id === tab)?.label}</b></div><div className="ss-top-actions"><span className="ss-live"><i/> API connected</span><button className="ss-icon-btn" onClick={() => void refresh()} title="Refresh"><RefreshCw size={17}/></button></div></header>
        <div className="ss-content">
          <div className="ss-page-heading"><div><p className="ss-kicker">STAR STEPS / ADMINISTRATION</p><h1>{tab === "overview" ? "Dashboard overview" : nav.find(n => n.id === tab)?.label}</h1><p className="ss-muted">{tab === "overview" ? "Your seminar operations at a glance." : tab === "registrations" ? "View and search student registrations." : tab === "notifications" ? "Manage Meta WhatsApp and email notifications." : tab === "automations" ? "Configure timing, retries, templates and pause/resume controls." : tab === "live-seminar" ? "Schedule and host interactive live seminars." : "Manage your seminar registration fee."}</p></div><button className="ss-secondary" onClick={() => void refresh()} disabled={loading}><RefreshCw size={16} className={loading ? "ss-spin" : ""}/> Refresh</button></div>
          {error && <div className="ss-alert error">{error}</div>}{notice && <div className="ss-alert success"><CheckCircle2 size={16}/>{notice}</div>}
          {tab === "overview" && <>
            <div className="ss-stats">
              <Stat icon={<Users/>} label="Total registrations" value={registrations.length} tone="green"/>
              <Stat icon={<CheckCircle2/>} label="Registered" value={registrations.filter(r => r.status === "registered" || !r.status).length} tone="blue"/>
              <Stat icon={<MessageCircle/>} label="WhatsApp sent" value={logs.filter(l => l.channel === "whatsapp" && l.status === "sent").length} tone="violet"/>
              <Stat icon={<XCircle/>} label="Failed notifications" value={logsFailed} tone="amber"/>
            </div>
            <div className="ss-two-col">
              <section className="ss-panel"><div className="ss-panel-head"><div><h2>Recent registrations</h2><p>Latest student sign-ups</p></div><button className="ss-text-btn" onClick={() => setTab("registrations")}>View all <ArrowUpRight size={15}/></button></div><RegistrationTable rows={registrations.slice(0,6)} onResendEmail={resendRegistrationEmail}/></section>
              <section className="ss-panel"><div className="ss-panel-head"><div><h2>Notification health</h2><p>Delivery attempts recorded by backend</p></div><Bell size={19}/></div><div className="ss-health-row"><span className="ss-health-icon green"><CheckCircle2/></span><div><b>{logsSent} successful</b><small>Sent notifications</small></div></div><div className="ss-health-row"><span className="ss-health-icon red"><XCircle/></span><div><b>{logsFailed} failed</b><small>Failed delivery attempts</small></div></div><div className="ss-health-note">Direct Meta template tests are separate from registration-triggered delivery. Use the latest log entry to verify the live flow.</div><button className="ss-secondary ss-full" onClick={() => setTab("notifications")}>Open notification centre</button></section>
            </div>
          </>}
          {tab === "registrations" && <section className="ss-panel"><div className="ss-panel-head ss-table-head"><div><h2>All registrations</h2><p>{filtered.length} records found</p></div><div className="ss-search"><Search size={16}/><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name, phone or email"/></div></div><div className="ss-bulk-actions"><span aria-live="polite"><b>{selectedRegistrations.length} selected</b>{hiddenSelectedCount > 0 && ` · ${hiddenSelectedCount} hidden by search`}{tooManySelected && ` · Select up to ${MAX_BULK_DELETE} at a time`}</span><button className="ss-danger" disabled={selectedRegistrations.length === 0 || tooManySelected || deletingRegistrations} onClick={() => { setDeleteError(""); setDeleteModalOpen(true); }}><Trash2 size={15}/> Permanently Delete Selected</button></div><RegistrationTable rows={filtered} onResendEmail={resendRegistrationEmail} selection={{ selectedIds: selectedRegistrationIds, onToggleSelected: toggleRegistrationSelection, onToggleVisible: toggleVisibleRegistrationSelection }}/></section>}
          {tab === "notifications" && settings && <div className="ss-stack">
            <div className="ss-channel-grid">
              <section className="ss-panel ss-channel"><div className="ss-channel-title"><span className="ss-channel-icon email"><Mail/></span><div><h2>Email notifications</h2><p>Registration confirmation emails</p></div></div><Toggle label="Enable automatic email" checked={settings.emailEnabled} onChange={v => setSettings({...settings,emailEnabled:v})}/><label className="ss-label">Email subject</label><input className="ss-input" value={settings.emailSubject || ""} onChange={e => setSettings({...settings,emailSubject:e.target.value})}/><label className="ss-label">Email template</label><textarea className="ss-textarea" rows={5} value={settings.emailTemplate || ""} onChange={e => setSettings({...settings,emailTemplate:e.target.value})} placeholder="Leave blank to use the default email template."/></section>
              <section className="ss-panel ss-channel"><div className="ss-channel-title"><span className="ss-channel-icon whatsapp"><MessageCircle/></span><div><h2>WhatsApp via Meta</h2><p>Meta WhatsApp Cloud API</p></div></div><Toggle label="Enable automatic WhatsApp" checked={settings.whatsappEnabled} onChange={v => setSettings({...settings,whatsappEnabled:v})}/><div className="ss-meta-info"><CheckCircle2 size={16}/> Registration uses approved template <b>starsteps_registration_success</b> (English).</div><label className="ss-label">Dashboard message preview template</label><textarea className="ss-textarea" rows={5} value={settings.whatsappTemplate || ""} onChange={e => setSettings({...settings,whatsappTemplate:e.target.value})}/><p className="ss-help">The actual Meta template and its six parameters are configured in the backend registration route. This field controls the saved log preview text.</p></section>
            </div>
            <section className="ss-panel"><div className="ss-panel-head"><div><h2>Notification event controls</h2><p>Switch event categories on or off in settings.</p></div></div><div className="ss-event-grid">{eventLabels.map(ev => <Toggle key={ev.key} label={ev.label} detail={ev.detail} checked={Boolean(settings.events?.[ev.key])} onChange={v => setSettings({...settings,events:{...settings.events,[ev.key]:v}})}/>)}</div><div className="ss-panel-footer"><span>Changes apply after saving.</span><button className="ss-primary" disabled={saving} onClick={() => void saveSettings()}><Save size={16}/>{saving ? "Saving…" : "Save notification settings"}</button></div></section>
            <section className="ss-panel"><div className="ss-panel-head"><div><h2>Notification history</h2><p>Latest 100 backend delivery attempts</p></div><span className="ss-log-summary">{logsSent} sent · {logsFailed} failed</span></div><LogTable rows={logs}/></section>
          </div>}
          {tab === "automations" && <div className="ss-stack">
            {automations.map((automation) => (
              <section className="ss-panel" key={automation.key}>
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
                    <label className="ss-label">Maximum attempts (0 = unlimited)</label>
                    <input
                      type="number"
                      min="0"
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
              </section>
            ))}
            {automations.length === 0 && (
              <section className="ss-panel ss-empty">
                <b>No automations configured</b>
                <span>Load the dashboard again to seed default automation definitions.</span>
              </section>
            )}
            <section className="ss-panel">
              <div className="ss-panel-head"><div><h2>Communication history</h2><p>Latest 200 automation attempts</p></div></div>
              <div className="ss-table-wrap"><table className="ss-table">
                <thead><tr><th>Student</th><th>Channel</th><th>Template</th><th>Status</th><th>Attempt</th><th>Date</th></tr></thead>
                <tbody>{communication.map((log) => (
                  <tr key={log._id}>
                    <td><b>{log.studentName || "Deleted registration"}</b><small>{log.manual ? "Manual resend" : "Automated"}</small></td>
                    <td>{log.channel}</td><td>{log.templateName || "—"}</td>
                    <td><span className={`ss-status ${log.status}`} title={log.error || log.providerMessageId || undefined}>{log.status}</span>{log.error && <small>{log.error}</small>}</td>
                    <td>{log.attempt}</td>
                    <td>{new Date(log.createdAt).toLocaleString("en-IN")}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            </section>
          </div>}
          {tab === "live-seminar" && <LiveSeminarPanel registrations={registrations} />}
          {tab === "student-journey" && <StudentJourneyPanel />}
          {tab === "payments" && receiptReviews.length > 0 && <ReceiptReviewPanel reviews={receiptReviews} onDone={async message => { await refresh(); setNotice(message); }}/>}
          {tab === "payments" && <section className="ss-panel ss-fee-panel"><span className="ss-channel-icon payment"><IndianRupee/></span><h2>Seminar registration fee</h2><p className="ss-muted">Update the fee shown on the public registration page.</p><label className="ss-label" htmlFor="seminar-fee">Fee amount (INR)</label><div className="ss-fee-input"><span>₹</span><input id="seminar-fee" type="number" min="1" max="100000" value={fee} onChange={e => setFee(e.target.value)}/></div><button className="ss-primary" disabled={saving || Number(fee) < 1} onClick={() => void saveFee()}><Save size={16}/>{saving ? "Saving…" : "Save seminar fee"}</button></section>}
          <footer className="ss-footer">Star Steps Admin Console <span>•</span> Connected to Star Steps API</footer>
        </div>
      </main>
      {deleteModalOpen && <DeleteRegistrationsModal rows={selectedRegistrations} hiddenCount={hiddenSelectedCount} busy={deletingRegistrations} error={deleteError} onCancel={() => setDeleteModalOpen(false)} onConfirm={() => void permanentlyDeleteSelected()}/>}
    </div>
  );
}

function ReceiptReviewPanel({reviews,onDone}:{reviews:ReceiptReview[];onDone:(message:string)=>Promise<void>}) {
  return (
    <section className="ss-panel ss-receipt-reviews">
      <div className="ss-panel-head"><div><h2>Undelivered receipts ({reviews.length})</h2><p>These payments were received, but the registration was permanently deleted, so there is no verified recipient. Look up the payer in Razorpay before sending. No refund is issued from here.</p></div><AlertTriangle size={19}/></div>
      {reviews.map(review => <ReceiptReviewForm key={review._id} review={review} onDone={onDone}/>)}
    </section>
  );
}

function ReceiptReviewForm({review,onDone}:{review:ReceiptReview;onDone:(message:string)=>Promise<void>}) {
  const [form, setForm] = useState({ studentName: "", seminar: "", email: "", phone: "" });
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
                        <td><b>₹{(payment.amount / 100).toFixed(2)}</b></td>
                        <td><span className={`ss-status ${payment.status}`}>{payment.status}</span></td>
                        <td>{payment.razorpayOrderId || "—"}</td>
                        <td>{payment.razorpayPaymentId || "—"}</td>
                        <td>{formatDate(payment.createdAt)}</td>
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
                        <td>Run {item.runNumber}</td>
                        <td>{formatDate(item.joinedAt)}</td>
                        <td>{formatDate(item.leftAt)}</td>
                        <td>{duration(item.durationSeconds)}</td>
                        <td><span className={`ss-status ${item.status}`}>{item.status}</span></td>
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
function Toggle({label,detail,checked,onChange}:{label:string;detail?:string;checked:boolean;onChange:(v:boolean)=>void}) {
  return <label className="ss-toggle-row"><span><b>{label}</b>{detail && <small>{detail}</small>}</span><input type="checkbox" checked={checked} onChange={e=>onChange(e.target.checked)}/><i/></label>;
}
type RegistrationSelection = { selectedIds: Set<string>; onToggleSelected: (registrationId:string)=>void; onToggleVisible: (rows:Registration[])=>void };
function RegistrationTable({rows,onResendEmail,selection}:{rows:Registration[];onResendEmail?: (registrationId:string)=>void;selection?:RegistrationSelection}) {
  const selectedCount = selection ? rows.filter(r => selection.selectedIds.has(r._id)).length : 0;
  if (!rows.length) return <div className="ss-empty"><Users size={24}/><b>No registrations found</b><span>New registrations will appear here.</span></div>;
  return <div className="ss-table-wrap"><table className="ss-table"><thead><tr>{selection && <th className="ss-check-cell"><input type="checkbox" aria-label="Select all shown registrations" checked={selectedCount === rows.length} ref={el => { if (el) el.indeterminate = selectedCount > 0 && selectedCount < rows.length; }} onChange={() => selection.onToggleVisible(rows)}/></th>}<th>Student</th><th>Contact</th><th>Seminar / slot</th><th>Status</th><th>Date</th><th>Action</th></tr></thead><tbody>{rows.map(r=><tr key={r._id} className={selection?.selectedIds.has(r._id) ? "ss-row-selected" : undefined}>{selection && <td className="ss-check-cell"><input type="checkbox" aria-label={`Select ${r.studentName}`} checked={selection.selectedIds.has(r._id)} onChange={() => selection.onToggleSelected(r._id)}/></td>}<td><b>{r.studentName}</b><small>{r.parentName || r.grade || "Student"}</small></td><td>{r.phone}<small>{r.email}</small></td><td><b>{r.seminarName || "—"}</b><small>{r.seminarSlot || `${r.seminarDate || ""} ${r.seminarTime || ""}`}</small></td><td><span className={`ss-status ${(r.status || "registered").toLowerCase()}`}>{r.status || "registered"}</span></td><td>{r.createdAt ? new Date(r.createdAt).toLocaleDateString("en-IN") : "—"}</td><td>{onResendEmail && <button className="ss-text-btn" onClick={() => onResendEmail(r._id)}>Resend email</button>}</td></tr>)}</tbody></table></div>;
}
function LogTable({rows}:{rows:Log[]}) {
  if (!rows.length) return <div className="ss-empty"><Bell size={24}/><b>No notification attempts yet</b><span>Delivery logs will appear after a registration or payment event.</span></div>;
  return <div className="ss-table-wrap"><table className="ss-table"><thead><tr><th>Student</th><th>Channel</th><th>Recipient</th><th>Status</th><th>Error / message</th><th>Date</th></tr></thead><tbody>{rows.map(l=><tr key={l._id}><td><b>{l.studentName}</b></td><td><span className="ss-channel-cell">{l.channel === "email" ? <Mail size={15}/> : <MessageCircle size={15}/>} {l.channel}</span></td><td>{l.recipient}</td><td><span className={`ss-status ${l.status}`}>{l.status}</span></td><td className="ss-error-cell">{l.error || l.message || "—"}</td><td>{new Date(l.createdAt).toLocaleString("en-IN")}</td></tr>)}</tbody></table></div>;
}
