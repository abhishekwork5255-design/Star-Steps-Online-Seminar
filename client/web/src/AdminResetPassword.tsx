import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { API_URL } from "./apiUrl";
import { messageOf, MIN_PASSWORD_LENGTH } from "./adminTypes";
import "./AdminDashboard.css";

/** Opened from the emailed link. The token is behind "#", so it reaches no server log. */
export default function AdminResetPassword() {
  const [token] = useState(() => {
    const value = window.location.hash.slice(1);
    // Not kept in the address bar or the browser history.
    if (value) window.history.replaceState(null, "", window.location.pathname);
    return value;
  });
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const valid = /^[a-f0-9]{64}$/.test(token);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (password !== repeat) { setError("The passwords do not match."); return; }
    setBusy(true); setError("");
    try {
      const response = await fetch(`${API_URL}/admin/auth/reset-password`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || "The password could not be saved.");
      setDone(true);
    } catch (e) {
      setError(messageOf(e, "The password could not be saved."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ss-login-shell">
      <div className="ss-login-card">
        <div className="ss-brand"><span className="ss-brand-mark">S</span><span>STAR<span>STEPS</span><small>ADMIN CONSOLE</small></span></div>
        <div className="ss-login-icon"><ShieldCheck size={27}/></div>
        <h1>{done ? "Password saved" : "Choose a password"}</h1>
        {done ? <p className="ss-muted">You can sign in with your new password now. All earlier sessions were signed out.</p>
          : !valid ? <p className="ss-muted">This link is not valid. Open the complete link from the email, or request a new one on the sign-in page.</p> : (
          <form onSubmit={save}>
            <p className="ss-muted">Use at least {MIN_PASSWORD_LENGTH} characters, for example several unrelated words.</p>
            <label className="ss-label">New password<input className="ss-input" type="password" autoComplete="new-password" required minLength={MIN_PASSWORD_LENGTH} value={password} disabled={busy} onChange={e => setPassword(e.target.value)}/></label>
            <label className="ss-label">Repeat the password<input className="ss-input" type="password" autoComplete="new-password" required value={repeat} disabled={busy} onChange={e => setRepeat(e.target.value)}/></label>
            {error && <div className="ss-alert error" role="alert">{error}</div>}
            <button className="ss-primary ss-full" disabled={busy}>{busy ? "Saving…" : "Save password"}</button>
          </form>
        )}
        {(done || !valid) && <a className="ss-primary ss-full" href="/admin">Go to sign-in</a>}
      </div>
    </div>
  );
}
