import { useEffect, useState } from "react";
import { formatDateTime, messageOf, type AdminRequest } from "./adminTypes";

type Entry = {
  id: string; action: string; actorType: string; actorId: string; actorName: string;
  targetType: string; targetId: string; metadata?: Record<string, unknown>; createdAt: string;
};
type Page = { entries: Entry[]; more: boolean };

const groups: [string, string][] = [
  ["", "All actions"], ["auth", "Sign-in and sessions"], ["admin", "Administrators"], ["seminar", "Seminars"],
  ["registration", "Registrations"], ["payment", "Payments"], ["refund", "Refunds"], ["access", "Manual access"],
  ["live", "Live seminars"], ["message", "Messages sent by hand"], ["notifications", "Notification settings"], ["automation", "Automations"],
];
const readable = (action: string) => action.replace(/[._]/g, " ");
const details = (metadata: Entry["metadata"]) =>
  Object.entries(metadata ?? {}).map(([key, value]) => `${key}: ${typeof value === "object" ? JSON.stringify(value) : String(value)}`).join(" · ");

/** SUPER ADMIN: read only, like the log itself. */
export default function AdminAuditLog({ request }: { request: AdminRequest }) {
  const [group, setGroup] = useState("");
  const [page, setPage] = useState<Page | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    request<Page>(`/admin/audit-log${group ? `?action=${group}` : ""}`)
      .then(result => { if (active) { setPage(result); setError(""); } })
      .catch(e => { if (active) setError(messageOf(e, "Could not load the audit log")); });
    return () => { active = false; };
  }, [request, group]);

  const loadMore = async () => {
    if (!page?.entries.length || busy) return;
    setBusy(true);
    try {
      const next = await request<Page>(`/admin/audit-log?before=${page.entries[page.entries.length - 1].id}${group ? `&action=${group}` : ""}`);
      setPage({ entries: [...page.entries, ...next.entries], more: next.more });
    } catch (e) {
      setError(messageOf(e, "Could not load more entries"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="ss-panel">
      <div className="ss-panel-head">
        <div><h2>Audit log</h2><p>Who changed what, and when. Entries cannot be changed or deleted here.</p></div>
        <select className="ss-input ss-filter" aria-label="Show actions" value={group} onChange={e => { setPage(null); setGroup(e.target.value); }}>
          {groups.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      {error && <div className="ss-alert error" role="alert">{error}</div>}
      {!page ? !error && <p className="ss-help">Loading…</p> : page.entries.length === 0 ? <div className="ss-empty"><b>No entries</b></div> : (
        <div className="ss-table-wrap"><table className="ss-table">
          <thead><tr><th>Date</th><th>Administrator</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
          <tbody>{page.entries.map(entry => (
            <tr key={entry.id}>
              <td data-label="Date">{formatDateTime(entry.createdAt)}</td>
              <td data-label="Administrator"><b>{entry.actorName || entry.actorType}</b><small>{entry.actorId}</small></td>
              <td data-label="Action">{readable(entry.action)}</td>
              <td data-label="Target">{entry.targetType || "—"}<small>{entry.targetId}</small></td>
              <td data-label="Details" className="ss-error-cell">{details(entry.metadata) || "—"}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {page?.more && <button className="ss-secondary ss-full" disabled={busy} onClick={() => void loadMore()}>{busy ? "Loading…" : "Show older entries"}</button>}
    </section>
  );
}
