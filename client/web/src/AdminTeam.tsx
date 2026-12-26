import { useCallback, useEffect, useState } from "react";
import { Mail, Pencil, Plus, Save } from "lucide-react";
import { formatDateTime, messageOf, type AdminIdentity, type AdminRequest, type AdminRole, type Permission } from "./adminTypes";

type Account = {
  id: string; name: string; email: string; role: AdminRole; permissions: Permission[]; active: boolean;
  hasPassword: boolean; activeSessions: number; lastLoginAt: string | null; createdAt: string;
};
type AccountForm = Pick<Account, "name" | "email" | "role" | "permissions">;
type PermissionLabels = Partial<Record<Permission, string>>;

/** SUPER ADMIN: accounts, roles and permissions. */
export default function AdminTeam({ request, me, onOwnChange }: { request: AdminRequest; me: AdminIdentity; onOwnChange: () => Promise<void> }) {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [labels, setLabels] = useState<PermissionLabels>({});
  const [editing, setEditing] = useState<Account | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async (isActive: () => boolean = () => true) => {
    try {
      const result = await request<{ accounts: Account[]; permissions: PermissionLabels }>("/admin/accounts");
      if (!isActive()) return;
      setAccounts(result.accounts);
      setLabels(result.permissions);
    } catch (e) {
      if (isActive()) setError(messageOf(e, "Could not load the accounts"));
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
      setError(messageOf(e, "Could not update the account"));
    } finally {
      setBusy(false);
    }
  };
  const post = (account: Account, action: string) => () => request(`/admin/accounts/${account.id}/${action}`, { method: "POST" });
  const setActive = (account: Account, active: boolean) => {
    if (!active && !window.confirm(`Deactivate ${account.name}? All of their sessions end immediately.`)) return;
    void run(
      () => request(`/admin/accounts/${account.id}`, { method: "PATCH", body: JSON.stringify({ active }) }),
      active ? "Account activated." : "Account deactivated and signed out."
    );
  };

  return (
    <div className="ss-stack">
      {error && <div className="ss-alert error" role="alert">{error}</div>}
      {notice && <div className="ss-alert success" role="status">{notice}</div>}
      {editing && (
        <AccountEditor
          key={editing === "new" ? "new" : editing.id}
          account={editing === "new" ? null : editing}
          self={editing !== "new" && editing.id === me.id}
          labels={labels}
          request={request}
          onClose={() => setEditing(null)}
          onSaved={async message => {
            const own = editing !== "new" && editing.id === me.id;
            setEditing(null); setError(""); setNotice(message);
            await (own ? onOwnChange() : load());
          }}
        />
      )}
      <section className="ss-panel">
        <div className="ss-panel-head">
          <div><h2>Administrators</h2><p>Everyone signs in with an own account. Super Admins may do everything.</p></div>
          <button className="ss-primary" onClick={() => { setNotice(""); setEditing("new"); }}><Plus size={15}/> New administrator</button>
        </div>
        {!accounts ? <p className="ss-help">{error ? "The accounts could not be loaded." : "Loading accounts…"}</p> : (
          <div className="ss-table-wrap"><table className="ss-table">
            <thead><tr><th>Name</th><th>Role</th><th>Status</th><th>Last sign-in</th><th>Sessions</th><th>Actions</th></tr></thead>
            <tbody>{accounts.map(account => {
              const self = account.id === me.id;
              return (
                <tr key={account.id}>
                  <td data-label="Name"><b>{account.name}{self && " (you)"}</b><small>{account.email}</small></td>
                  <td data-label="Role">{account.role === "super_admin" ? "Super Admin" : "Admin"}<small title={account.permissions.join(", ")}>{account.role === "super_admin" ? "All permissions" : `${account.permissions.length} permission${account.permissions.length === 1 ? "" : "s"}`}</small></td>
                  <td data-label="Status"><span className={`ss-status ${!account.active ? "failed" : account.hasPassword ? "" : "pending"}`}>{!account.active ? "Deactivated" : account.hasPassword ? "Active" : "Invited"}</span></td>
                  <td data-label="Last sign-in">{formatDateTime(account.lastLoginAt)}</td>
                  <td data-label="Sessions">{account.activeSessions}</td>
                  <td data-label="Actions"><div className="ss-live-actions">
                    <button className="ss-text-btn" disabled={busy} onClick={() => { setNotice(""); setEditing(account); }}><Pencil size={14}/> Edit</button>
                    {account.active && <button className="ss-text-btn" disabled={busy} onClick={() => void run(post(account, "send-link"), `A link to choose a password was sent to ${account.email}.`)}><Mail size={14}/> {account.hasPassword ? "Send password link" : "Send invitation again"}</button>}
                    {!self && account.activeSessions > 0 && <button className="ss-text-btn" disabled={busy} onClick={() => void run(post(account, "sign-out"), `${account.name} was signed out everywhere.`)}>Sign out</button>}
                    {!self && <button className={`ss-text-btn ${account.active ? "ss-live-danger" : ""}`} disabled={busy} onClick={() => setActive(account, !account.active)}>{account.active ? "Deactivate" : "Activate"}</button>}
                  </div></td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
      </section>
    </div>
  );
}

function AccountEditor({ account, self, labels, request, onClose, onSaved }: {
  account: Account | null; self: boolean; labels: PermissionLabels; request: AdminRequest;
  onClose: () => void; onSaved: (message: string) => Promise<void>;
}) {
  const [form, setForm] = useState<AccountForm>(account
    ? { name: account.name, email: account.email, role: account.role, permissions: account.permissions }
    : { name: "", email: "", role: "admin", permissions: [] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const emailChanged = account && form.email.trim().toLowerCase() !== account.email;
    if (emailChanged && !self && !window.confirm("Change the sign-in address? All sessions of this account end.")) return;
    setBusy(true); setError("");
    const details = { ...form, name: form.name.trim(), email: form.email.trim() };
    try {
      if (account) {
        // Nobody can change their own role, so it is not sent.
        const body = self ? { name: details.name, email: details.email } : details;
        await request(`/admin/accounts/${account.id}`, { method: "PATCH", body: JSON.stringify(body) });
        await onSaved("Account updated.");
      } else {
        const { invited } = await request<{ invited: boolean }>("/admin/accounts", { method: "POST", body: JSON.stringify(details) });
        await onSaved(invited
          ? `Account created. A link to choose a password was sent to ${details.email}.`
          : "Account created, but the invitation could not be sent. Check the email settings, then send it again.");
      }
    } catch (e) {
      setError(messageOf(e, "Could not save the account"));
      setBusy(false);
    }
  };

  return (
    <section className="ss-panel">
      <div className="ss-panel-head"><div><h2>{account ? "Edit administrator" : "New administrator"}</h2><p>{account ? "Changes apply immediately, also to open sessions." : "The new administrator receives an email with a link to choose a password."}</p></div></div>
      <form onSubmit={save}>
        <div className="ss-seminar-fields">
          <label className="ss-label">Name<input className="ss-input" required maxLength={120} value={form.name} disabled={busy} onChange={e => setForm({ ...form, name: e.target.value })}/></label>
          <label className="ss-label">Email address<input className="ss-input" type="email" required maxLength={254} value={form.email} disabled={busy} onChange={e => setForm({ ...form, email: e.target.value })}/></label>
          <label className="ss-label">Role
            <select className="ss-input" value={form.role} disabled={busy || self} onChange={e => setForm({ ...form, role: e.target.value as AdminRole })}>
              <option value="admin">Admin</option><option value="super_admin">Super Admin</option>
            </select>
          </label>
        </div>
        {self ? <p className="ss-help">You cannot change your own role. Another Super Admin can.</p> : form.role === "super_admin" ? <p className="ss-help">A Super Admin may do everything, including managing administrators.</p> : (
          <fieldset className="ss-fieldset" disabled={busy}>
            <legend className="ss-label">Permissions</legend>
            {(Object.entries(labels) as [Permission, string][]).map(([permission, label]) => (
              <label className="ss-check-row" key={permission}>
                <input type="checkbox" checked={form.permissions.includes(permission)} onChange={e => setForm({
                  ...form, permissions: e.target.checked ? [...form.permissions, permission] : form.permissions.filter(item => item !== permission),
                })}/> {label}
              </label>
            ))}
          </fieldset>
        )}
        {error && <div className="ss-alert error" role="alert">{error}</div>}
        <div className="ss-modal-actions">
          <button type="button" className="ss-secondary" disabled={busy} onClick={onClose}>Close</button>
          <button className="ss-primary" disabled={busy}><Save size={15}/> {busy ? "Saving…" : account ? "Save changes" : "Create and invite"}</button>
        </div>
      </form>
    </section>
  );
}
