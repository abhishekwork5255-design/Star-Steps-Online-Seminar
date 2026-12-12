import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  LayoutDashboard, Users, Bell, CreditCard, RefreshCw, Search, LogOut,
  CheckCircle2, XCircle, Mail, MessageCircle,
  Save, ShieldCheck, IndianRupee, Menu, ArrowUpRight,
} from "lucide-react";
import "./AdminDashboard.css";

const API_URL = import.meta.env.VITE_API_URL || "https://star-steps-online-seminar.onrender.com/api/v1";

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
type Tab = "overview" | "registrations" | "notifications" | "payments";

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

async function api<T>(path: string, key?: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");
  if (key) headers.set("x-admin-api-key", key);
  const response = await fetch(`${API_URL}${path}`, { ...init, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || `Request failed (${response.status})`);
  return data as T;
}

export default function AdminDashboard() {
  const [tab, setTab] = useState<Tab>("overview");
  const [mobileNav, setMobileNav] = useState(false);
  const [key, setKey] = useState(() => sessionStorage.getItem("starsteps_admin_key") || "");
  const [keyDraft, setKeyDraft] = useState("");
  const [connected, setConnected] = useState(false);
  const [registrations, setRegistrations] = useState<Registration[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [logs, setLogs] = useState<Log[]>([]);
  const [fee, setFee] = useState("99");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadPublicData = useCallback(async () => {
    const result = await api<{ registrations: Registration[] }>("/registrations");
    setRegistrations(result.registrations || []);
  }, []);

  const loadAdminData = useCallback(async (adminKey: string) => {
    const [s, l, p] = await Promise.all([
      api<{ settings: Settings }>("/notifications/settings", adminKey),
      api<{ logs: Log[] }>("/notifications/logs", adminKey),
      api<{ settings: { seminarFee: number } }>("/payments/settings", adminKey),
    ]);
    setSettings({ ...s.settings, events: { ...emptyEvents, ...(s.settings.events || {}) } });
    setLogs(l.logs || []);
    setFee(String(p.settings.seminarFee ?? 99));
    setConnected(true);
    sessionStorage.setItem("starsteps_admin_key", adminKey);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true); setError("");
    try {
      await loadPublicData();
      const stored = key || sessionStorage.getItem("starsteps_admin_key") || "";
      if (stored) await loadAdminData(stored);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load dashboard");
      if (key) { setConnected(false); setSettings(null); }
    } finally { setLoading(false); }
  }, [key, loadPublicData, loadAdminData]);

  useEffect(() => { void refresh(); }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return registrations;
    return registrations.filter(r => [r.studentName, r.parentName, r.phone, r.email, r.seminarName].some(v => v?.toLowerCase().includes(q)));
  }, [registrations, search]);

  const logsFailed = logs.filter(l => l.status === "failed").length;
  const logsSent = logs.filter(l => l.status === "sent").length;

  const connect = async () => {
    setLoading(true); setError("");
    try { await loadAdminData(keyDraft.trim()); setKey(keyDraft.trim()); setKeyDraft(""); setNotice("Admin access connected."); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not connect"); setConnected(false); }
    finally { setLoading(false); }
  };

  const disconnect = () => {
    sessionStorage.removeItem("starsteps_admin_key"); setKey(""); setConnected(false);
    setSettings(null); setLogs([]); setNotice("Admin access disconnected.");
  };

  const saveSettings = async () => {
    if (!settings || !key) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const result = await api<{ settings: Settings }>("/notifications/settings", key, { method: "PUT", body: JSON.stringify({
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
      const result = await api<{ settings: { seminarFee: number } }>("/payments/settings", key, { method: "PUT", body: JSON.stringify({ seminarFee: Number(fee) }) });
      setFee(String(result.settings.seminarFee)); setNotice("Seminar fee updated.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not update fee"); }
    finally { setSaving(false); }
  };

  const nav: { id: Tab; label: string; icon: typeof LayoutDashboard }[] = [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    { id: "registrations", label: "Registrations", icon: Users },
    { id: "notifications", label: "Notifications", icon: Bell },
    { id: "payments", label: "Payments", icon: CreditCard },
  ];

  if (!connected) return (
    <div className="ss-login-shell">
      <div className="ss-login-card">
        <div className="ss-brand"><span className="ss-brand-mark">S</span><span>STAR<span>STEPS</span><small>ADMIN CONSOLE</small></span></div>
        <div className="ss-login-icon"><ShieldCheck size={27}/></div>
        <p className="ss-kicker">SECURE ADMIN ACCESS</p>
        <h1>Welcome back</h1>
        <p className="ss-muted">Connect to your Star Steps administration workspace.</p>
        <label className="ss-label" htmlFor="admin-key">Admin API key</label>
        <input id="admin-key" className="ss-input" type="password" autoComplete="current-password" value={keyDraft} onChange={e => setKeyDraft(e.target.value)} onKeyDown={e => e.key === "Enter" && void connect()} placeholder="Enter your admin API key"/>
        {error && <div className="ss-alert error">{error}</div>}
        <button className="ss-primary ss-full" disabled={!keyDraft.trim() || loading} onClick={() => void connect()}>{loading ? "Connecting…" : "Connect securely"}</button>
        <p className="ss-login-foot">Your key is stored only in this browser session.</p>
      </div>
    </div>
  );

  return (
    <div className="ss-admin">
      <aside className={`ss-sidebar ${mobileNav ? "open" : ""}`}>
        <div className="ss-brand"><span className="ss-brand-mark">S</span><span>STAR<span>STEPS</span><small>ADMIN CONSOLE</small></span></div>
        <div className="ss-nav-label">WORKSPACE</div>
        <nav>{nav.map(item => { const Icon = item.icon; return <button key={item.id} className={`ss-nav-item ${tab === item.id ? "active" : ""}`} onClick={() => { setTab(item.id); setMobileNav(false); }}><Icon size={18}/>{item.label}{item.id === "notifications" && logsFailed > 0 && <i>{logsFailed}</i>}</button>; })}</nav>
        <div className="ss-sidebar-bottom"><div className="ss-user-chip"><span>SS</span><div><b>Star Steps Admin</b><small>Administrator</small></div><span className="ss-online"/></div><button className="ss-logout" onClick={disconnect}><LogOut size={16}/> Disconnect</button></div>
      </aside>
      {mobileNav && <button className="ss-scrim" aria-label="Close menu" onClick={() => setMobileNav(false)}/>}
      <main className="ss-main">
        <header className="ss-topbar"><button className="ss-menu" onClick={() => setMobileNav(true)} aria-label="Open menu"><Menu/></button><div className="ss-breadcrumb">Workspace <span>/</span> <b>{nav.find(n => n.id === tab)?.label}</b></div><div className="ss-top-actions"><span className="ss-live"><i/> API connected</span><button className="ss-icon-btn" onClick={() => void refresh()} title="Refresh"><RefreshCw size={17}/></button></div></header>
        <div className="ss-content">
          <div className="ss-page-heading"><div><p className="ss-kicker">STAR STEPS / ADMINISTRATION</p><h1>{tab === "overview" ? "Dashboard overview" : nav.find(n => n.id === tab)?.label}</h1><p className="ss-muted">{tab === "overview" ? "Your seminar operations at a glance." : tab === "registrations" ? "View and search student registrations." : tab === "notifications" ? "Manage Meta WhatsApp and email notifications." : "Manage your seminar registration fee."}</p></div><button className="ss-secondary" onClick={() => void refresh()} disabled={loading}><RefreshCw size={16} className={loading ? "ss-spin" : ""}/> Refresh</button></div>
          {error && <div className="ss-alert error">{error}</div>}{notice && <div className="ss-alert success"><CheckCircle2 size={16}/>{notice}</div>}
          {tab === "overview" && <>
            <div className="ss-stats">
              <Stat icon={<Users/>} label="Total registrations" value={registrations.length} tone="green"/>
              <Stat icon={<CheckCircle2/>} label="Registered" value={registrations.filter(r => r.status === "registered" || !r.status).length} tone="blue"/>
              <Stat icon={<MessageCircle/>} label="WhatsApp sent" value={logs.filter(l => l.channel === "whatsapp" && l.status === "sent").length} tone="violet"/>
              <Stat icon={<XCircle/>} label="Failed notifications" value={logsFailed} tone="amber"/>
            </div>
            <div className="ss-two-col">
              <section className="ss-panel"><div className="ss-panel-head"><div><h2>Recent registrations</h2><p>Latest student sign-ups</p></div><button className="ss-text-btn" onClick={() => setTab("registrations")}>View all <ArrowUpRight size={15}/></button></div><RegistrationTable rows={registrations.slice(0,6)}/></section>
              <section className="ss-panel"><div className="ss-panel-head"><div><h2>Notification health</h2><p>Delivery attempts recorded by backend</p></div><Bell size={19}/></div><div className="ss-health-row"><span className="ss-health-icon green"><CheckCircle2/></span><div><b>{logsSent} successful</b><small>Sent notifications</small></div></div><div className="ss-health-row"><span className="ss-health-icon red"><XCircle/></span><div><b>{logsFailed} failed</b><small>Failed delivery attempts</small></div></div><div className="ss-health-note">Direct Meta template tests are separate from registration-triggered delivery. Use the latest log entry to verify the live flow.</div><button className="ss-secondary ss-full" onClick={() => setTab("notifications")}>Open notification centre</button></section>
            </div>
          </>}
          {tab === "registrations" && <section className="ss-panel"><div className="ss-panel-head ss-table-head"><div><h2>All registrations</h2><p>{filtered.length} records found</p></div><div className="ss-search"><Search size={16}/><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name, phone or email"/></div></div><RegistrationTable rows={filtered}/></section>}
          {tab === "notifications" && settings && <div className="ss-stack">
            <div className="ss-channel-grid">
              <section className="ss-panel ss-channel"><div className="ss-channel-title"><span className="ss-channel-icon email"><Mail/></span><div><h2>Email notifications</h2><p>Registration confirmation emails</p></div></div><Toggle label="Enable automatic email" checked={settings.emailEnabled} onChange={v => setSettings({...settings,emailEnabled:v})}/><label className="ss-label">Email subject</label><input className="ss-input" value={settings.emailSubject || ""} onChange={e => setSettings({...settings,emailSubject:e.target.value})}/><label className="ss-label">Email template</label><textarea className="ss-textarea" rows={5} value={settings.emailTemplate || ""} onChange={e => setSettings({...settings,emailTemplate:e.target.value})} placeholder="Leave blank to use the default email template."/></section>
              <section className="ss-panel ss-channel"><div className="ss-channel-title"><span className="ss-channel-icon whatsapp"><MessageCircle/></span><div><h2>WhatsApp via Meta</h2><p>Meta WhatsApp Cloud API</p></div></div><Toggle label="Enable automatic WhatsApp" checked={settings.whatsappEnabled} onChange={v => setSettings({...settings,whatsappEnabled:v})}/><div className="ss-meta-info"><CheckCircle2 size={16}/> Registration uses approved template <b>starsteps_registration_success</b> (English).</div><label className="ss-label">Dashboard message preview template</label><textarea className="ss-textarea" rows={5} value={settings.whatsappTemplate || ""} onChange={e => setSettings({...settings,whatsappTemplate:e.target.value})}/><p className="ss-help">The actual Meta template and its six parameters are configured in the backend registration route. This field controls the saved log preview text.</p></section>
            </div>
            <section className="ss-panel"><div className="ss-panel-head"><div><h2>Notification event controls</h2><p>Switch event categories on or off in settings.</p></div></div><div className="ss-event-grid">{eventLabels.map(ev => <Toggle key={ev.key} label={ev.label} detail={ev.detail} checked={Boolean(settings.events?.[ev.key])} onChange={v => setSettings({...settings,events:{...settings.events,[ev.key]:v}})}/>)}</div><div className="ss-panel-footer"><span>Changes apply after saving.</span><button className="ss-primary" disabled={saving} onClick={() => void saveSettings()}><Save size={16}/>{saving ? "Saving…" : "Save notification settings"}</button></div></section>
            <section className="ss-panel"><div className="ss-panel-head"><div><h2>Notification history</h2><p>Latest 100 backend delivery attempts</p></div><span className="ss-log-summary">{logsSent} sent · {logsFailed} failed</span></div><LogTable rows={logs}/></section>
          </div>}
          {tab === "payments" && <section className="ss-panel ss-fee-panel"><span className="ss-channel-icon payment"><IndianRupee/></span><h2>Seminar registration fee</h2><p className="ss-muted">Update the fee shown on the public registration page.</p><label className="ss-label" htmlFor="seminar-fee">Fee amount (INR)</label><div className="ss-fee-input"><span>₹</span><input id="seminar-fee" type="number" min="1" max="100000" value={fee} onChange={e => setFee(e.target.value)}/></div><button className="ss-primary" disabled={saving || Number(fee) < 1} onClick={() => void saveFee()}><Save size={16}/>{saving ? "Saving…" : "Save seminar fee"}</button></section>}
          <footer className="ss-footer">Star Steps Admin Console <span>•</span> Connected to Star Steps API</footer>
        </div>
      </main>
    </div>
  );
}

function Stat({icon,label,value,tone}:{icon:ReactNode;label:string;value:number;tone:string}) {
  return <div className="ss-stat"><span className={`ss-stat-icon ${tone}`}>{icon}</span><div><small>{label}</small><strong>{value}</strong></div></div>;
}
function Toggle({label,detail,checked,onChange}:{label:string;detail?:string;checked:boolean;onChange:(v:boolean)=>void}) {
  return <label className="ss-toggle-row"><span><b>{label}</b>{detail && <small>{detail}</small>}</span><input type="checkbox" checked={checked} onChange={e=>onChange(e.target.checked)}/><i/></label>;
}
function RegistrationTable({rows}:{rows:Registration[]}) {
  if (!rows.length) return <div className="ss-empty"><Users size={24}/><b>No registrations found</b><span>New registrations will appear here.</span></div>;
  return <div className="ss-table-wrap"><table className="ss-table"><thead><tr><th>Student</th><th>Contact</th><th>Seminar / slot</th><th>Status</th><th>Date</th></tr></thead><tbody>{rows.map(r=><tr key={r._id}><td><b>{r.studentName}</b><small>{r.parentName || r.grade || "Student"}</small></td><td>{r.phone}<small>{r.email}</small></td><td><b>{r.seminarName || "—"}</b><small>{r.seminarSlot || `${r.seminarDate || ""} ${r.seminarTime || ""}`}</small></td><td><span className={`ss-status ${(r.status || "registered").toLowerCase()}`}>{r.status || "registered"}</span></td><td>{r.createdAt ? new Date(r.createdAt).toLocaleDateString("en-IN") : "—"}</td></tr>)}</tbody></table></div>;
}
function LogTable({rows}:{rows:Log[]}) {
  if (!rows.length) return <div className="ss-empty"><Bell size={24}/><b>No notification attempts yet</b><span>Delivery logs will appear after a registration or payment event.</span></div>;
  return <div className="ss-table-wrap"><table className="ss-table"><thead><tr><th>Student</th><th>Channel</th><th>Recipient</th><th>Status</th><th>Error / message</th><th>Date</th></tr></thead><tbody>{rows.map(l=><tr key={l._id}><td><b>{l.studentName}</b></td><td><span className="ss-channel-cell">{l.channel === "email" ? <Mail size={15}/> : <MessageCircle size={15}/>} {l.channel}</span></td><td>{l.recipient}</td><td><span className={`ss-status ${l.status}`}>{l.status}</span></td><td className="ss-error-cell">{l.error || l.message || "—"}</td><td>{new Date(l.createdAt).toLocaleString("en-IN")}</td></tr>)}</tbody></table></div>;
}
