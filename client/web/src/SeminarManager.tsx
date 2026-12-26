import { useCallback, useEffect, useRef, useState } from "react";
import ReasonDialog from "./ReasonDialog";
import { describeNotices, mayDo, messageOf, type AdminIdentity, type AdminRequest as Request, type NoticeResult } from "./adminTypes";
import { AlertTriangle, CalendarDays, Pencil, Plus, RefreshCw, Save, Trash2, Users, X } from "lucide-react";

type Seminar = {
  id: string; title: string; description: string; date: string; startTime: string; endTime: string;
  timezone: string; startsAt: string; endsAt: string; schedule: string; capacity: number;
  published: boolean; registrationOpen: boolean; status: "scheduled" | "cancelled"; cancelReason: string;
  registered: number; cancelledRegistrations: number; expiredRegistrations: number; paid: number; held: boolean; sessionStatus: string | null;
  notices: { pending: number; sent: number; needs_review: number };
};
type SeminarStudent = {
  id: string; studentName: string; studentId: string; email: string; phone: string; status: string;
  registeredAt: string; paymentStatus: string; attended: boolean; firstJoinedAt: string | null; attendedSeconds: number;
  refundStatus: string; seatHeldUntil: string | null; manualAccess: boolean; liveAccess: boolean;
};
type SeminarForm = Pick<Seminar, "title" | "description" | "date" | "startTime" | "endTime" | "timezone"> & { capacity: string };

const DEFAULT_TIMEZONE = "Asia/Kolkata";
// Browsers may list India only under its older name.
const timezones = [...new Set([DEFAULT_TIMEZONE, "UTC", ...Intl.supportedValuesOf("timeZone").filter(zone => zone !== "Asia/Calcutta")])];
const MAX_CAPACITY = 100;
const emptyForm: SeminarForm = { title: "", description: "", date: "", startTime: "", endTime: "", timezone: DEFAULT_TIMEZONE, capacity: "100" };

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

const validate = (form: SeminarForm) => {
  const errors: Partial<Record<keyof SeminarForm, string>> = {};
  if (form.title.trim().length < 3) errors.title = "Enter a title of at least 3 characters.";
  if (!form.date) errors.date = "Select a date.";
  if (!form.startTime) errors.startTime = "Select a start time.";
  if (!form.endTime) errors.endTime = "Select an end time.";
  else if (form.startTime && form.endTime <= form.startTime) errors.endTime = "The end time must be after the start time.";
  const capacity = Number(form.capacity);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > MAX_CAPACITY) errors.capacity = `Enter a whole number from 1 to ${MAX_CAPACITY}.`;
  return errors;
};

export default function SeminarManager({ request, me, onChanged }: { request: Request; me: AdminIdentity; onChanged: () => Promise<void> }) {
  const [seminars, setSeminars] = useState<Seminar[] | null>(null);
  const [editing, setEditing] = useState<Seminar | "new" | null>(null);
  const [viewingId, setViewingId] = useState("");
  const [cancelling, setCancelling] = useState<Seminar | null>(null);
  const [now, setNow] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const viewing = seminars?.find(seminar => seminar.id === viewingId);

  const load = useCallback(async (isActive: () => boolean = () => true) => {
    try {
      const result = await request<{ seminars: Seminar[] }>("/admin/seminars");
      if (!isActive()) return;
      setSeminars(result.seminars);
      setNow(Date.now());
    } catch (e) {
      if (isActive()) setError(messageOf(e, "Could not load the seminars"));
    }
  }, [request]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => load(() => active));
    return () => { active = false; };
  }, [load]);

  const finish = async (message: string) => {
    setNotice(message);
    // Registrations show the seminar's name, schedule and status.
    await Promise.all([load(), onChanged().catch(() => undefined)]);
  };

  const run = async (seminar: Seminar, action: string, message: string, method = "POST") => {
    setBusy(true); setError(""); setNotice("");
    try {
      await request(`/admin/seminars/${seminar.id}${action}`, { method, ...(method === "POST" ? { body: "{}" } : {}) });
      await finish(message);
    } catch (e) {
      setError(messageOf(e, "Could not update the seminar"));
    } finally {
      setBusy(false);
    }
  };

  const remove = (seminar: Seminar) => {
    if (window.confirm(`Delete "${seminar.title}"? It has no registrations or payments.`)) void run(seminar, "", "Seminar deleted.", "DELETE");
  };

  return (
    <div className="ss-stack">
      {error && <div className="ss-alert error" role="alert">{error}</div>}
      {notice && <div className="ss-alert success" role="status">{notice}</div>}

      {editing && (
        <SeminarEditor
          key={editing === "new" ? "new" : `edit-${editing.id}`}
          seminar={editing === "new" ? null : editing}
          request={request}
          onClose={() => setEditing(null)}
          onSaved={async message => { setEditing(null); setError(""); await finish(message); }}
        />
      )}

      <section className="ss-panel">
        <div className="ss-panel-head">
          <div><h2>Seminars</h2><p>Students can register only for published seminars with open registration.</p></div>
          <div className="ss-live-actions">
            <button className="ss-secondary" onClick={() => { setError(""); void load(); }}><RefreshCw size={15}/> Refresh</button>
            <button className="ss-primary" onClick={() => { setNotice(""); setEditing("new"); }}><Plus size={15}/> New seminar</button>
          </div>
        </div>
        {!seminars ? <p className="ss-help">{error ? "The seminars could not be loaded." : "Loading seminars…"}</p> : seminars.length === 0 ? (
          <div className="ss-empty"><CalendarDays size={25}/><b>No seminars yet</b><span>Create a seminar and publish it to open registration.</span></div>
        ) : (
          <div className="ss-table-wrap"><table className="ss-table">
            <thead><tr><th>Seminar</th><th>Date and time</th><th>Status</th><th>Registration</th><th>Registered</th><th>Paid</th><th>Actions</th></tr></thead>
            <tbody>{seminars.map(seminar => {
              const cancelled = seminar.status === "cancelled";
              const started = new Date(seminar.startsAt).getTime() <= now;
              const count = seminar.registered + seminar.cancelledRegistrations + seminar.expiredRegistrations;
              return (
                <tr key={seminar.id}>
                  <td data-label="Seminar"><b>{seminar.title}</b>{cancelled && seminar.cancelReason && <small title={seminar.cancelReason}>{seminar.cancelReason}</small>}{seminar.notices.pending + seminar.notices.sent + seminar.notices.needs_review > 0 && <small>Change notices: {seminar.notices.sent} sent{seminar.notices.pending > 0 && `, ${seminar.notices.pending} waiting`}{seminar.notices.needs_review > 0 && `, ${seminar.notices.needs_review} failed (see Notifications)`}</small>}</td>
                  <td data-label="Date and time">{seminar.schedule}{started && !cancelled && <small>{seminar.held ? "Held" : "Start time has passed"}</small>}</td>
                  <td data-label="Status"><span className={`ss-status ${cancelled ? "cancelled" : seminar.published ? "" : "pending"}`}>{cancelled ? "Cancelled" : seminar.published ? "Published" : "Draft"}</span></td>
                  <td data-label="Registration">{cancelled ? "—" : <span className={`ss-status ${seminar.registrationOpen && !started ? "" : "pending"}`}>{started ? "Ended" : !seminar.registrationOpen ? "Closed" : seminar.registered >= seminar.capacity ? "Full" : "Open"}</span>}</td>
                  <td data-label="Registered"><b>{seminar.registered} / {seminar.capacity}</b>{seminar.cancelledRegistrations > 0 && <small>{seminar.cancelledRegistrations} cancelled</small>}{seminar.expiredRegistrations > 0 && <small>{seminar.expiredRegistrations} not paid in time</small>}</td>
                  <td data-label="Paid">{seminar.paid}{cancelled && seminar.paid > 0 && <small>Check refunds</small>}</td>
                  <td data-label="Actions"><div className="ss-live-actions">
                    <button className="ss-text-btn" onClick={() => setViewingId(seminar.id)}><Users size={14}/> Students</button>
                    {!cancelled && <>
                      <button className="ss-text-btn" disabled={busy} onClick={() => { setNotice(""); setEditing(seminar); }}><Pencil size={14}/> Edit</button>
                      {seminar.published
                        ? <button className="ss-text-btn" disabled={busy} onClick={() => void run(seminar, "/unpublish", "Seminar hidden from the website. Existing registrations are kept.")}>Unpublish</button>
                        : <button className="ss-text-btn" disabled={busy || started} onClick={() => void run(seminar, "/publish", "Seminar published.")}>Publish</button>}
                      {!started && (seminar.registrationOpen
                        ? <button className="ss-text-btn" disabled={busy} onClick={() => void run(seminar, "/close-registration", "Registration closed.")}>Close registration</button>
                        : <button className="ss-text-btn" disabled={busy} onClick={() => void run(seminar, "/open-registration", "Registration opened.")}>Open registration</button>)}
                      {!seminar.held && <button className="ss-text-btn ss-live-danger" disabled={busy} onClick={() => setCancelling(seminar)}><X size={14}/> Cancel</button>}
                    </>}
                    {count === 0 && seminar.paid === 0 && !seminar.held && <button className="ss-text-btn ss-live-danger" disabled={busy} onClick={() => remove(seminar)}><Trash2 size={14}/> Delete</button>}
                  </div></td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
      </section>

      {viewing && <SeminarStudents key={`students-${viewing.id}-${viewing.status}-${viewing.registered}-${viewing.paid}`} seminar={viewing} request={request} me={me} onClose={() => setViewingId("")}/>}
      {cancelling && (
        <CancelSeminarModal
          seminar={cancelling}
          request={request}
          onClose={() => setCancelling(null)}
          onCancelled={async message => { setCancelling(null); setError(""); await finish(message); }}
        />
      )}
    </div>
  );
}

function SeminarEditor({ seminar, request, onClose, onSaved }: { seminar: Seminar | null; request: Request; onClose: () => void; onSaved: (message: string) => Promise<void> }) {
  const [form, setForm] = useState<SeminarForm>(seminar ? {
    title: seminar.title, description: seminar.description, date: seminar.date, startTime: seminar.startTime,
    endTime: seminar.endTime, timezone: seminar.timezone, capacity: String(seminar.capacity),
  } : emptyForm);
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const errors = showErrors ? validate(form) : {};
  const rescheduled = Boolean(seminar && (["date", "startTime", "endTime", "timezone"] as const).some(key => form[key] !== seminar[key]));

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setShowErrors(true);
    if (busy || Object.keys(validate(form)).length) return;
    if (seminar && rescheduled && seminar.registered > 0 &&
      !window.confirm(`Reschedule this seminar for ${plural(seminar.registered, "registered student")}? They receive a message with the old and the new time.`)) return;
    setBusy(true); setError("");
    const details = { ...form, title: form.title.trim(), description: form.description.trim(), capacity: Number(form.capacity) };
    // Only what changed: a seminar that was held still accepts a new description.
    const body = seminar
      ? Object.fromEntries(Object.entries(details).filter(([key, value]) => value !== seminar[key as keyof typeof details]))
      : details;
    try {
      const result = await request<{ rescheduled?: boolean; notices?: NoticeResult }>(`/admin/seminars${seminar ? `/${seminar.id}` : ""}`, { method: seminar ? "PATCH" : "POST", body: JSON.stringify(body) });
      await onSaved(seminar ? result.rescheduled && result.notices ? `Seminar rescheduled. ${describeNotices(result.notices)}` : "Seminar updated." : "Seminar created as a draft. Publish it to open registration.");
    } catch (e) {
      setError(messageOf(e, "Could not save the seminar"));
      setBusy(false);
    }
  };

  const field = (key: Exclude<keyof SeminarForm, "description" | "timezone">, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="ss-label">{label}
      <input className="ss-input" value={form[key]} disabled={busy} aria-invalid={Boolean(errors[key])} onChange={e => setForm({ ...form, [key]: e.target.value })} {...props}/>
      {errors[key] && <span className="ss-field-error" role="alert">{errors[key]}</span>}
    </label>
  );

  return (
    <section className="ss-panel">
      <div className="ss-panel-head"><div><h2>{seminar ? "Edit seminar" : "New seminar"}</h2><p>{seminar ? "Changes also apply to students who are already registered." : "A new seminar is a draft until you publish it."}</p></div></div>
      {seminar?.held && <p className="ss-help">This seminar was already held, so its title and schedule can no longer be changed.</p>}
      <form onSubmit={save} noValidate>
        {field("title", "Title", { maxLength: 150 })}
        <label className="ss-label">Description
          <textarea className="ss-input" rows={4} maxLength={2000} value={form.description} disabled={busy} onChange={e => setForm({ ...form, description: e.target.value })}/>
        </label>
        <div className="ss-seminar-fields">
          {field("date", "Date", { type: "date" })}
          {field("startTime", "Start time", { type: "time" })}
          {field("endTime", "End time", { type: "time" })}
          <label className="ss-label">Timezone
            <select className="ss-input" value={form.timezone} disabled={busy} onChange={e => setForm({ ...form, timezone: e.target.value })}>
              {!timezones.includes(form.timezone) && <option>{form.timezone}</option>}
              {timezones.map(zone => <option key={zone}>{zone}</option>)}
            </select>
          </label>
          {field("capacity", "Capacity (students)", { type: "number", min: 1, max: MAX_CAPACITY })}
        </div>
        {error && <div className="ss-alert error" role="alert">{error}</div>}
        <div className="ss-modal-actions">
          <button type="button" className="ss-secondary" disabled={busy} onClick={onClose}>Close</button>
          <button className="ss-primary" disabled={busy}><Save size={15}/> {busy ? "Saving…" : seminar ? "Save changes" : "Create draft"}</button>
        </div>
      </form>
    </section>
  );
}

function SeminarStudents({ seminar, request, me, onClose }: { seminar: Seminar; request: Request; me: AdminIdentity; onClose: () => void }) {
  const [students, setStudents] = useState<SeminarStudent[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [version, setVersion] = useState(0);
  const [changing, setChanging] = useState<SeminarStudent | null>(null);
  const [checkingId, setCheckingId] = useState("");
  const panel = useRef<HTMLElement>(null);
  const mayGrant = mayDo(me, "access");
  const mayCheck = mayDo(me, "access", "payments");

  const checkRefund = async (student: SeminarStudent) => {
    setCheckingId(student.id); setError(""); setNotice("");
    try {
      const { access } = await request<{ access: string }>(`/admin/access/registrations/${student.id}/check-refund`, { method: "POST" });
      setNotice(`${student.studentName}: ${access === "refunded" ? "the payment was refunded, so live access has ended." : "Razorpay reports no completed full refund, or access was granted by hand."}`);
      setVersion(value => value + 1);
    } catch (e) {
      setError(messageOf(e, "Could not check the refund"));
    } finally {
      setCheckingId("");
    }
  };

  useEffect(() => { panel.current?.scrollIntoView({ block: "nearest" }); }, []);
  useEffect(() => {
    let active = true;
    request<{ registrations: SeminarStudent[] }>(`/admin/seminars/${seminar.id}/registrations`)
      .then(result => { if (active) setStudents(result.registrations); })
      .catch(e => { if (active) setError(messageOf(e, "Could not load the students")); });
    return () => { active = false; };
  }, [request, seminar.id, version]);

  return (
    <section className="ss-panel" ref={panel}>
      <div className="ss-panel-head">
        <div><h2>{seminar.title}</h2><p>{seminar.schedule}{students && ` · ${plural(students.length, "registration")} · ${students.filter(s => s.attended).length} attended`}</p></div>
        <button className="ss-secondary" onClick={onClose}>Close</button>
      </div>
      {error && <div className="ss-alert error" role="alert">{error}</div>}
      {notice && <div className="ss-alert success" role="status">{notice}</div>}
      {!students && !error && <p className="ss-help">Loading students…</p>}
      {students?.length === 0 && <div className="ss-empty"><Users size={22}/><b>No registrations yet</b></div>}
      {students && students.length > 0 && (
        <div className="ss-table-wrap"><table className="ss-table">
          <thead><tr><th>Student</th><th>Contact</th><th>Registration</th><th>Payment</th><th>Live access</th><th>Attendance</th></tr></thead>
          <tbody>{students.map(student => (
            <tr key={student.id}>
              <td data-label="Student"><b>{student.studentName}</b><small>{student.studentId || "—"}</small></td>
              <td data-label="Contact">{student.phone}<small>{student.email}</small></td>
              <td data-label="Registration"><span className={`ss-status ${student.status}`}>{student.status}</span><small>{new Date(student.registeredAt).toLocaleString("en-IN")}</small>{student.seatHeldUntil && <small>Seat held until {new Date(student.seatHeldUntil).toLocaleString("en-IN")}</small>}</td>
              <td data-label="Payment"><span className={`ss-status ${student.paymentStatus === "paid" ? "" : student.paymentStatus === "failed" ? "failed" : "pending"}`}>{student.paymentStatus}</span>{student.refundStatus && <small>Refund: {student.refundStatus}</small>}{mayCheck && student.paymentStatus === "paid" && <button className="ss-text-btn" disabled={Boolean(checkingId)} onClick={() => void checkRefund(student)}>{checkingId === student.id ? "Checking…" : "Check refund"}</button>}</td>
              <td data-label="Live access">{student.liveAccess ? "Yes" : "No"}{student.manualAccess && <small>Granted by hand</small>}{mayGrant && student.status === "registered" && (student.manualAccess || !student.liveAccess) && <button className={`ss-text-btn ${student.manualAccess ? "ss-live-danger" : ""}`} onClick={() => setChanging(student)}>{student.manualAccess ? "Withdraw" : "Give access"}</button>}</td>
              <td data-label="Attendance">{student.attended ? <>Attended<small>{Math.round(student.attendedSeconds / 60)} min · joined {student.firstJoinedAt ? new Date(student.firstJoinedAt).toLocaleString("en-IN") : "—"}</small></> : "—"}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {changing && (
        <ReasonDialog
          title={changing.manualAccess ? `Withdraw the access of ${changing.studentName}?` : `Give ${changing.studentName} live access?`}
          label="Reason"
          action={changing.manualAccess ? "Withdraw access" : "Give access"}
          onClose={() => setChanging(null)}
          onConfirm={async reason => {
            await request(`/admin/access/registrations/${changing.id}/${changing.manualAccess ? "revoke" : "grant"}`, { method: "POST", body: JSON.stringify({ reason }) });
            setNotice(changing.manualAccess ? "Manual access withdrawn." : "Live access granted.");
            setError(""); setChanging(null); setVersion(value => value + 1);
          }}
        >
          <p>{changing.manualAccess ? "Without another valid payment, the student is removed from the live room." : "The student can join the live seminar without a valid payment. Payment and refund records do not change."}</p>
        </ReasonDialog>
      )}
    </section>
  );
}

function CancelSeminarModal({ seminar, request, onClose, onCancelled }: { seminar: Seminar; request: Request; onClose: () => void; onCancelled: (message: string) => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // showModal() traps focus and makes the page behind the dialog inert.
  useEffect(() => { dialog.current?.showModal(); }, []);

  const confirm = async () => {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const result = await request<{ cancelledRegistrations: number; paidRegistrations: number; notices: NoticeResult }>(
        `/admin/seminars/${seminar.id}/cancel`, { method: "POST", body: JSON.stringify({ reason: reason.trim() }) });
      await onCancelled(`Seminar cancelled with ${plural(result.cancelledRegistrations, "registration")}, ${result.paidRegistrations} of them paid. ${describeNotices(result.notices)}${result.paidRegistrations ? " Decide about refunds in Razorpay." : ""}`);
    } catch (e) {
      setError(messageOf(e, "Could not cancel the seminar"));
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialog} className="ss-modal" aria-labelledby="cancel-seminar-title" onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
      <span className="ss-modal-icon"><AlertTriangle size={22}/></span>
      <h2 id="cancel-seminar-title">Cancel "{seminar.title}"?</h2>
      <p>{seminar.schedule}. This cannot be undone. To move the seminar, edit its date instead.</p>
      <ul className="ss-modal-facts">
        <li><b>Registrations:</b> {plural(seminar.registered, "registration")} will be cancelled, and unpaid students can no longer pay.</li>
        <li><b>Payments:</b> {seminar.paid} paid. Payment records are kept and nothing is refunded automatically.</li>
        <li><b>Messages:</b> students are informed about the cancellation and the reason.</li>
      </ul>
      <label className="ss-label">Reason (optional, students see it)<input className="ss-input" value={reason} maxLength={500} disabled={busy} onChange={e => setReason(e.target.value)}/></label>
      {error && <div className="ss-alert error" role="alert">{error}</div>}
      <div className="ss-modal-actions">
        <button className="ss-secondary" autoFocus disabled={busy} onClick={onClose}>Keep seminar</button>
        <button className="ss-danger" disabled={busy} onClick={() => void confirm()}>{busy ? "Cancelling…" : "Cancel seminar"}</button>
      </div>
    </dialog>
  );
}
