import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  RefreshCw,
  Search,
  Users,
  UserCheck,
  Clock,
  XCircle,
  Bell,
  Mail,
  MessageCircle,
  Save,
  Shield,
} from "lucide-react";

const API_URL = import.meta.env.VITE_API_URL || "https://star-steps-online-seminar.onrender.com/api/v1";

type Registration = {
  _id: string;
  studentName: string;
  parentName?: string;
  phone: string;
  email: string;
  age?: number;
  grade?: string;
  seminarSlot: string;
  status: "registered" | "pending" | "cancelled";
  createdAt: string;
};

type NotificationEvents = {
  registrationConfirmation: boolean;
  adminNewRegistration: boolean;
  paymentPending: boolean;
  paymentSuccess: boolean;
  paymentFailed: boolean;
  paymentReceipt: boolean;
  interviewerAssigned: boolean;
  seminarReminder24h: boolean;
  seminarReminder1h: boolean;
  seminarStarting: boolean;
  seminarCompleted: boolean;
  feedbackRequest: boolean;
  followUp: boolean;
};

type NotificationSettings = {
  emailEnabled: boolean;
  whatsappEnabled: boolean;
  emailSubject: string;
  emailTemplate: string;
  whatsappTemplate: string;
  whatsappProvider: "meta" | "aisensy";
  events: NotificationEvents;
};

const DEFAULT_NOTIFICATION_EVENTS: NotificationEvents = {
  registrationConfirmation: true,
  adminNewRegistration: false,
  paymentPending: false,
  paymentSuccess: false,
  paymentFailed: false,
  paymentReceipt: false,
  interviewerAssigned: false,
  seminarReminder24h: false,
  seminarReminder1h: false,
  seminarStarting: false,
  seminarCompleted: false,
  feedbackRequest: false,
  followUp: false,
};

const NOTIFICATION_EVENT_LABELS: {
  key: keyof NotificationEvents;
  label: string;
  description: string;
}[] = [
  { key: "registrationConfirmation", label: "Registration confirmation", description: "Send confirmation after a student registers" },
  { key: "adminNewRegistration", label: "New registration alert", description: "Notify the admin when a new registration arrives" },
  { key: "paymentPending", label: "Payment pending", description: "Remind students about incomplete payments" },
  { key: "paymentSuccess", label: "Payment successful", description: "Confirm successful payments" },
  { key: "paymentFailed", label: "Payment failed", description: "Notify students when a payment fails" },
  { key: "paymentReceipt", label: "Payment receipt", description: "Send the payment receipt to the student" },
  { key: "interviewerAssigned", label: "Interviewer assigned", description: "Notify the student when an interviewer is assigned" },
  { key: "seminarReminder24h", label: "Seminar reminder — 24 hours", description: "Send a reminder one day before the seminar" },
  { key: "seminarReminder1h", label: "Seminar reminder — 1 hour", description: "Send a reminder one hour before the seminar" },
  { key: "seminarStarting", label: "Seminar starting", description: "Send the session joining information" },
  { key: "seminarCompleted", label: "Seminar completed", description: "Notify students after the session ends" },
  { key: "feedbackRequest", label: "Feedback request", description: "Ask students to share their feedback" },
  { key: "followUp", label: "Follow-up message", description: "Send a follow-up message after the seminar" },
];

type NotificationLog = {
  _id: string;
  studentName: string;
  recipient: string;
  channel: "email" | "whatsapp";
  status: "sent" | "failed";
  message: string;
  error?: string;
  createdAt: string;
};

export default function AdminDashboard() {
  const [registrations, setRegistrations] = useState<Registration[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeTab, setActiveTab] = useState<"registrations" | "notifications">("registrations");

  const [adminKey, setAdminKey] = useState(() => sessionStorage.getItem("starsteps_admin_key") || "");
  const [keyInput, setKeyInput] = useState("");
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [logs, setLogs] = useState<NotificationLog[]>([]);
  const [notificationLoading, setNotificationLoading] = useState(false);
  const [notificationError, setNotificationError] = useState("");
  const [notificationSuccess, setNotificationSuccess] = useState("");

  const fetchRegistrations = async () => {
    setLoading(true);
    setError("");

    try {
      const response = await fetch(`${API_URL}/registrations`);
      const data = await response.json();

      if (!response.ok) throw new Error(data.message || "Unable to load registrations");
      setRegistrations(data.registrations || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchRegistrations();
  }, []);

  const fetchNotifications = async (key: string) => {
    setNotificationLoading(true);
    setNotificationError("");
    setNotificationSuccess("");

    try {
      const headers = { "x-admin-api-key": key };

      const [settingsResponse, logsResponse] = await Promise.all([
        fetch(`${API_URL}/notifications/settings`, { headers }),
        fetch(`${API_URL}/notifications/logs`, { headers }),
      ]);

      const settingsData = await settingsResponse.json();
      const logsData = await logsResponse.json();

      if (!settingsResponse.ok) {
        throw new Error(settingsData.message || "Unable to load notification settings");
      }

      if (!logsResponse.ok) {
        throw new Error(logsData.message || "Unable to load notification logs");
      }

      setSettings({
        ...settingsData.settings,
        whatsappProvider: settingsData.settings.whatsappProvider || "aisensy",
        events: {
          ...DEFAULT_NOTIFICATION_EVENTS,
          ...(settingsData.settings.events || {}),
        },
      });
      setLogs(logsData.logs || []);
      sessionStorage.setItem("starsteps_admin_key", key);
      setAdminKey(key);
    } catch (err) {
      sessionStorage.removeItem("starsteps_admin_key");
      setAdminKey("");
      setSettings(null);
      setLogs([]);
      setNotificationError(err instanceof Error ? err.message : "Unable to connect");
    } finally {
      setNotificationLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === "notifications" && adminKey && !settings) {
      fetchNotifications(adminKey);
    }
  }, [activeTab, adminKey]);

  const saveSettings = async () => {
    if (!settings || !adminKey) return;

    setNotificationLoading(true);
    setNotificationError("");
    setNotificationSuccess("");

    try {
      const response = await fetch(`${API_URL}/notifications/settings`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "x-admin-api-key": adminKey,
        },
        body: JSON.stringify(settings),
      });

      const data = await response.json();

      if (!response.ok) throw new Error(data.message || "Unable to save settings");

      setSettings(data.settings);
      setNotificationSuccess("Notification settings saved successfully.");
    } catch (err) {
      setNotificationError(err instanceof Error ? err.message : "Failed to save settings");
    } finally {
      setNotificationLoading(false);
    }
  };

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();

    if (!q) return registrations;

    return registrations.filter((r) =>
      [r.studentName, r.parentName, r.phone, r.email, r.grade, r.seminarSlot]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(q))
    );
  }, [registrations, search]);

  const registered = registrations.filter((r) => r.status === "registered").length;
  const pending = registrations.filter((r) => r.status === "pending").length;
  const cancelled = registrations.filter((r) => r.status === "cancelled").length;

  return (
    <div className="admin-shell">
      <aside className="admin-sidebar">
        <div className="admin-logo">
          <img src="/logo.png" alt="Star Steps" />
        </div>

        <div className="admin-side-label">MANAGEMENT</div>

        <button
          className={`admin-side-link ${activeTab === "registrations" ? "active" : ""}`}
          onClick={() => setActiveTab("registrations")}
        >
          <Users size={18} /> Registrations
        </button>

        <button
          className={`admin-side-link ${activeTab === "notifications" ? "active" : ""}`}
          onClick={() => setActiveTab("notifications")}
        >
          <Bell size={18} /> Notifications
        </button>

        <a className="admin-back-link" href="/">
          <ArrowLeft size={18} /> Back to website
        </a>
      </aside>

      <main className="admin-main">
        {activeTab === "registrations" ? (
          <>
            <div className="admin-topbar">
              <div>
                <span className="admin-eyebrow">STAR STEPS ADMIN</span>
                <h1>Registrations</h1>
                <p>Manage and review seminar registrations.</p>
              </div>

              <button className="admin-refresh" onClick={fetchRegistrations}>
                <RefreshCw size={16} /> Refresh
              </button>
            </div>

            <div className="admin-stats">
              <div className="admin-stat-card">
                <div className="admin-stat-icon total"><Users /></div>
                <div><span>Total registrations</span><strong>{registrations.length}</strong></div>
              </div>

              <div className="admin-stat-card">
                <div className="admin-stat-icon registered"><UserCheck /></div>
                <div><span>Registered</span><strong>{registered}</strong></div>
              </div>

              <div className="admin-stat-card">
                <div className="admin-stat-icon pending"><Clock /></div>
                <div><span>Pending</span><strong>{pending}</strong></div>
              </div>

              <div className="admin-stat-card">
                <div className="admin-stat-icon cancelled"><XCircle /></div>
                <div><span>Cancelled</span><strong>{cancelled}</strong></div>
              </div>
            </div>

            <section className="admin-table-card">
              <div className="admin-table-heading">
                <div>
                  <h2>All students</h2>
                  <p>{filtered.length} registration(s) found</p>
                </div>

                <div className="admin-search">
                  <Search size={18} />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search name, phone, email..."
                  />
                </div>
              </div>

              {error && <div className="admin-error">{error}</div>}

              {loading ? (
                <div className="admin-empty">Loading registrations...</div>
              ) : filtered.length === 0 ? (
                <div className="admin-empty">
                  {search ? "No matching registrations found." : "No registrations yet."}
                </div>
              ) : (
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Student</th>
                        <th>Parent</th>
                        <th>Contact</th>
                        <th>Grade / Age</th>
                        <th>Seminar</th>
                        <th>Status</th>
                        <th>Date</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((r) => (
                        <tr key={r._id}>
                          <td>
                            <strong>{r.studentName}</strong>
                            <small>{r.email}</small>
                          </td>
                          <td>{r.parentName || "—"}</td>
                          <td>{r.phone}<small>{r.email}</small></td>
                          <td>{r.grade || "—"}{r.age ? ` / ${r.age} yrs` : ""}</td>
                          <td>{r.seminarSlot}</td>
                          <td>
                            <span className={`admin-status ${r.status}`}>
                              {r.status}
                            </span>
                          </td>
                          <td>{new Date(r.createdAt).toLocaleDateString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        ) : (
          <>
            <div className="admin-topbar">
              <div>
                <span className="admin-eyebrow">STAR STEPS ADMIN</span>
                <h1>Notifications</h1>
                <p>Manage automatic email and WhatsApp registration notifications.</p>
              </div>

              <button className="admin-refresh" onClick={() => adminKey && fetchNotifications(adminKey)}>
                <RefreshCw size={16} /> Refresh
              </button>
            </div>

            {!adminKey || !settings ? (
              <section className="admin-table-card notification-key-card">
                <div className="notification-key-icon"><Shield size={30} /></div>
                <h2>Admin access required</h2>
                <p>Enter your Admin API key to manage notification settings and logs.</p>

                <input
                  className="notification-key-input"
                  type="password"
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  placeholder="Enter Admin API key"
                />

                <button
                  className="notification-save-btn"
                  disabled={!keyInput.trim() || notificationLoading}
                  onClick={() => fetchNotifications(keyInput.trim())}
                >
                  <Shield size={16} /> {notificationLoading ? "Verifying..." : "Connect"}
                </button>

                {notificationError && <div className="admin-error">{notificationError}</div>}
              </section>
            ) : (
              <>
                {notificationError && <div className="admin-error">{notificationError}</div>}
                {notificationSuccess && <div className="notification-success">{notificationSuccess}</div>}

                <div className="notification-settings-grid">
                  <section className="admin-table-card notification-panel">
                    <div className="notification-panel-heading">
                      <div className="notification-panel-icon email"><Mail /></div>
                      <div>
                        <h2>Email notifications</h2>
                        <p>Confirmation emails to registered families.</p>
                      </div>
                    </div>

                    <label className="notification-toggle-row">
                      <span>Enable automatic email</span>
                      <input
                        type="checkbox"
                        checked={settings.emailEnabled}
                        onChange={(e) => setSettings({ ...settings, emailEnabled: e.target.checked })}
                      />
                    </label>

                    <label className="notification-field">
                      <span>Email subject</span>
                      <input
                        value={settings.emailSubject}
                        onChange={(e) => setSettings({ ...settings, emailSubject: e.target.value })}
                      />
                    </label>

                    <label className="notification-field">
                      <span>Email message template</span>
                      <textarea
                        rows={10}
                        value={settings.emailTemplate}
                        onChange={(e) => setSettings({ ...settings, emailTemplate: e.target.value })}
                        placeholder="Leave blank to use the default email template."
                      />
                    </label>
                  </section>

                  <section className="admin-table-card notification-panel">
                    <div className="notification-panel-heading">
                      <div className="notification-panel-icon whatsapp"><MessageCircle /></div>
                      <div>
                        <h2>WhatsApp notifications</h2>
                        <p>Choose your WhatsApp delivery provider.</p>
                      </div>
                    </div>

                    <label className="notification-toggle-row">
                      <span>Enable automatic WhatsApp</span>
                      <input
                        type="checkbox"
                        checked={settings.whatsappEnabled}
                        onChange={(e) => setSettings({ ...settings, whatsappEnabled: e.target.checked })}
                      />
                    </label>

                    <label className="notification-field">
                      <span>WhatsApp provider</span>
                      <select
                        value={settings.whatsappProvider}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            whatsappProvider: e.target.value as "meta" | "aisensy",
                          })
                        }
                      >
                        <option value="aisensy">AiSensy</option>
                        <option value="meta">Meta WhatsApp Cloud API</option>
                      </select>
                    </label>

                    <label className="notification-field">
                      <span>WhatsApp message template</span>
                      <textarea
                        rows={10}
                        value={settings.whatsappTemplate}
                        onChange={(e) => setSettings({ ...settings, whatsappTemplate: e.target.value })}
                      />
                    </label>

                    <p className="notification-provider-note">
                      Meta Cloud API requires valid credentials and approved WhatsApp message templates.
                      Selecting a provider here does not configure or activate its API.
                    </p>
                  </section>
                </div>

                <section className="admin-table-card notification-panel notification-events-panel">
                  <div className="notification-panel-heading">
                    <div className="notification-panel-icon"><Bell /></div>
                    <div>
                      <h2>Notification event controls</h2>
                      <p>Choose which events can trigger automatic notifications.</p>
                    </div>
                  </div>

                  <div className="notification-events-list">
                    {NOTIFICATION_EVENT_LABELS.map((event) => (
                      <label className="notification-toggle-row" key={event.key}>
                        <span>
                          <strong>{event.label}</strong>
                          <small>{event.description}</small>
                        </span>
                        <input
                          type="checkbox"
                          checked={settings.events[event.key]}
                          onChange={(e) =>
                            setSettings({
                              ...settings,
                              events: {
                                ...settings.events,
                                [event.key]: e.target.checked,
                              },
                            })
                          }
                        />
                      </label>
                    ))}
                  </div>
                </section>

                <section className="admin-table-card notification-help-card">
                  <h3>Available template variables</h3>
                  <p>
                    <code>{"{{studentName}}"}</code>, <code>{"{{parentName}}"}</code>,
                    <code>{"{{phone}}"}</code>, <code>{"{{email}}"}</code>,
                    <code>{"{{age}}"}</code>, <code>{"{{grade}}"}</code> and
                    <code>{"{{seminarSlot}}"}</code>
                  </p>
                  <p>Use these placeholders in your message templates.</p>

                  <button
                    className="notification-save-btn"
                    disabled={notificationLoading}
                    onClick={saveSettings}
                  >
                    <Save size={16} /> {notificationLoading ? "Saving..." : "Save notification settings"}
                  </button>
                </section>

                <section className="admin-table-card notification-logs-card">
                  <div className="admin-table-heading">
                    <div>
                      <h2>Notification history</h2>
                      <p>Latest delivery attempts</p>
                    </div>
                  </div>

                  {logs.length === 0 ? (
                    <div className="admin-empty">No notification logs found.</div>
                  ) : (
                    <div className="admin-table-wrap">
                      <table className="admin-table">
                        <thead>
                          <tr>
                            <th>Student</th>
                            <th>Channel</th>
                            <th>Recipient</th>
                            <th>Status</th>
                            <th>Message</th>
                            <th>Date</th>
                          </tr>
                        </thead>
                        <tbody>
                          {logs.map((log) => (
                            <tr key={log._id}>
                              <td><strong>{log.studentName}</strong></td>
                              <td>
                                {log.channel === "email" ? <Mail size={16} /> : <MessageCircle size={16} />}
                                {" "}{log.channel}
                              </td>
                              <td>{log.recipient}</td>
                              <td>
                                <span className={`admin-status ${log.status === "sent" ? "registered" : "cancelled"}`}>
                                  {log.status}
                                </span>
                              </td>
                              <td>
                                {log.message}
                                {log.error && <small>{log.error}</small>}
                              </td>
                              <td>{new Date(log.createdAt).toLocaleString()}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                <button
                  className="notification-disconnect-btn"
                  onClick={() => {
                    sessionStorage.removeItem("starsteps_admin_key");
                    setAdminKey("");
                    setSettings(null);
                    setLogs([]);
                    setKeyInput("");
                    setNotificationError("");
                    setNotificationSuccess("");
                  }}
                >
                  Disconnect admin key
                </button>
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}
