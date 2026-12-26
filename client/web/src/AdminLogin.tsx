import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { messageOf, type AdminRequest } from "./adminTypes";

export default function AdminLogin({ request, checking, connectionError, onSignedIn }: {
  request: AdminRequest; checking: boolean; connectionError: string; onSignedIn: () => Promise<void>;
}) {
  const [forgot, setForgot] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      if (forgot) {
        const { message } = await request<{ message: string }>("/admin/auth/request-reset", { method: "POST", body: JSON.stringify({ email: email.trim() }) });
        setNotice(message);
        setForgot(false);
      } else {
        await request("/admin/auth/login", { method: "POST", body: JSON.stringify({ email: email.trim(), password }) });
        setPassword("");
        await onSignedIn();
      }
    } catch (e) {
      setError(messageOf(e, "Could not sign in"));
    } finally {
      setBusy(false);
    }
  };
  const waiting = busy || checking;

  return (
    <div className="ss-login-shell">
      <div className="ss-login-card">
        <div className="ss-brand"><span className="ss-brand-mark">S</span><span>STAR<span>STEPS</span><small>ADMIN CONSOLE</small></span></div>
        <div className="ss-login-icon"><ShieldCheck size={27}/></div>
        <p className="ss-kicker">SECURE ADMIN ACCESS</p>
        <h1>{forgot ? "Reset password" : "Welcome back"}</h1>
        <p className="ss-muted">{forgot ? "Enter the address of your account. You receive a link to choose a new password." : "Sign in to your Star Steps administration workspace."}</p>
        <form onSubmit={submit}>
          <label className="ss-label" htmlFor="admin-email">Email address</label>
          <input id="admin-email" className="ss-input" type="email" autoComplete="username" required={forgot} value={email} onChange={e => setEmail(e.target.value)}/>
          {!forgot && <>
            <label className="ss-label" htmlFor="admin-password">Password</label>
            <input id="admin-password" className="ss-input" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)}/>
          </>}
          {(error || connectionError) && <div className="ss-alert error" role="alert">{error || connectionError}</div>}
          {notice && <div className="ss-alert success" role="status">{notice}</div>}
          <button className="ss-primary ss-full" disabled={waiting}>{waiting ? "Please wait…" : forgot ? "Send link" : "Sign in"}</button>
        </form>
        <button type="button" className="ss-text-btn" onClick={() => { setForgot(!forgot); setError(""); setNotice(""); }}>{forgot ? "Back to sign-in" : "Forgot password?"}</button>
        <p className="ss-login-foot">Before the first Super Admin is set up, leave the email address empty and use the shared password.</p>
      </div>
    </div>
  );
}
