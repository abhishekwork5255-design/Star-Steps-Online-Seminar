import { useCallback, useEffect, useState } from "react";
import { formatDateTime, messageOf, MIN_PASSWORD_LENGTH, type AdminIdentity, type AdminRequest } from "./adminTypes";

type Session = { id: string; createdAt: string; lastUsedAt: string; expiresAt: string; ip: string; userAgent: string; current: boolean };

/** The administrator's own name, password and signed-in browsers. */
export default function AdminAccount({ request, me, onChanged }: { request: AdminRequest; me: AdminIdentity; onChanged: () => Promise<void> }) {
  const [name, setName] = useState(me.name);
  const [passwords, setPasswords] = useState({ current: "", next: "", repeat: "" });
  const [sessions, setSessions] = useState<Session[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async (isActive: () => boolean = () => true) => {
    try {
      const result = await request<{ sessions: Session[] }>("/admin/auth/sessions");
      if (isActive()) setSessions(result.sessions);
    } catch (e) {
      if (isActive()) setError(messageOf(e, "Could not load your sessions"));
    }
  }, [request]);
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => load(() => active));
    return () => { active = false; };
  }, [load]);

  const run = async (action: () => Promise<unknown>, message: string) => {
    setBusy(true); setError(""); setNotice("");
    try {
      await action();
      setNotice(message);
      await load();
    } catch (e) {
      setError(messageOf(e, "The change could not be saved"));
    } finally {
      setBusy(false);
    }
  };

  const changePassword = (event: React.FormEvent) => {
    event.preventDefault();
    if (passwords.next !== passwords.repeat) { setNotice(""); setError("The new passwords do not match."); return; }
    void run(async () => {
      await request("/admin/auth/change-password", { method: "POST", body: JSON.stringify({ currentPassword: passwords.current, newPassword: passwords.next }) });
      setPasswords({ current: "", next: "", repeat: "" });
    }, "Password changed. All other sessions were signed out.");
  };
  const passwordField = (key: keyof typeof passwords, label: string, autoComplete: string) => (
    <label className="ss-label">{label}<input className="ss-input" type="password" required minLength={key === "current" ? 1 : MIN_PASSWORD_LENGTH} autoComplete={autoComplete} value={passwords[key]} disabled={busy} onChange={e => setPasswords({ ...passwords, [key]: e.target.value })}/></label>
  );

  return (
    <div className="ss-stack">
      {error && <div className="ss-alert error" role="alert">{error}</div>}
      {notice && <div className="ss-alert success" role="status">{notice}</div>}
      {me.shared ? (
        <section className="ss-panel"><h2>Shared login</h2><p className="ss-muted">The shared password has no profile. Set up a personal Super Admin account as described at the top of this page.</p></section>
      ) : (
        <div className="ss-channel-grid">
          <section className="ss-panel">
            <h2>Profile</h2>
            <p className="ss-muted">{me.email} · {me.role === "super_admin" ? "Super Admin" : "Admin"}. A Super Admin can change your address and permissions.</p>
            <form onSubmit={e => { e.preventDefault(); void run(async () => { await request("/admin/auth/profile", { method: "PATCH", body: JSON.stringify({ name: name.trim() }) }); await onChanged(); }, "Profile saved."); }}>
              <label className="ss-label">Name<input className="ss-input" required maxLength={120} value={name} disabled={busy} onChange={e => setName(e.target.value)}/></label>
              <div className="ss-modal-actions"><button className="ss-primary" disabled={busy || !name.trim() || name.trim() === me.name}>Save name</button></div>
            </form>
          </section>
          <section className="ss-panel">
            <h2>Change password</h2>
            <form onSubmit={changePassword}>
              {passwordField("current", "Current password", "current-password")}
              {passwordField("next", `New password (at least ${MIN_PASSWORD_LENGTH} characters)`, "new-password")}
              {passwordField("repeat", "Repeat the new password", "new-password")}
              <div className="ss-modal-actions"><button className="ss-primary" disabled={busy}>Change password</button></div>
            </form>
          </section>
        </div>
      )}
      <section className="ss-panel">
        <div className="ss-panel-head">
          <div><h2>Signed-in browsers</h2><p>Sessions end after 8 hours, or after 2 hours without use.</p></div>
          {sessions.length > 1 && <button className="ss-secondary" disabled={busy} onClick={() => void run(() => request("/admin/auth/sessions/others", { method: "DELETE" }), "All other sessions were signed out.")}>Sign out all others</button>}
        </div>
        <div className="ss-table-wrap"><table className="ss-table">
          <thead><tr><th>Browser</th><th>Address</th><th>Signed in</th><th>Last used</th><th>Action</th></tr></thead>
          <tbody>{sessions.map(session => (
            <tr key={session.id}>
              <td data-label="Browser" className="ss-error-cell">{session.userAgent || "Unknown browser"}</td>
              <td data-label="Address">{session.ip || "—"}</td>
              <td data-label="Signed in">{formatDateTime(session.createdAt)}</td>
              <td data-label="Last used">{formatDateTime(session.lastUsedAt)}</td>
              <td data-label="Action">{session.current ? <span className="ss-status">This browser</span> : <button className="ss-text-btn ss-live-danger" disabled={busy} onClick={() => void run(() => request(`/admin/auth/sessions/${session.id}`, { method: "DELETE" }), "The session was signed out.")}>Sign out</button>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </section>
    </div>
  );
}
