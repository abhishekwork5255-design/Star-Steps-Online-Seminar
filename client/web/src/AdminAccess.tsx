import { useCallback, useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import ReasonDialog from "./ReasonDialog";
import { formatDateTime, mayDo, messageOf, type AdminIdentity, type AdminRequest } from "./adminTypes";

type Student = { _id: string; studentName: string; studentId?: string; email: string; phone: string; seminarName: string; seminarSlot: string; status: string };
type Overview = {
  seatExpiry: { enabled: boolean; pollSeconds: number; holdMinutes: number; openHolds: number; endedHolds: number; expiredTotal: number };
  holds: (Student & { holdExpiresAt: string; holdCheckNote?: string })[];
  expired: (Student & { expiredAt?: string })[];
  latePayments: { _id: string; registrationId: Student | null; amount: number; currency: string; razorpayPaymentId: string; lateFlaggedAt?: string; lateReviewReason?: string }[];
  refunds: { _id: string; registrationId: Student | null; amount: number; currency: string; razorpayPaymentId: string; refundStatus: string; refundedAmount?: number; refundedAt?: string; access: string | null }[];
  grants: { _id: string; registrationId: Student | null; reason: string; grantedByName: string; grantedAt: string }[];
};
type Question = { title: string; text: string; label: string; action: string; confirm: (reason: string) => Promise<string> };

const accessLabels: Record<string, string> = { paid: "Open (another payment)", granted: "Open (granted by hand)", refunded: "Ended", unpaid: "None" };
const refundLabels: Record<string, string> = { pending: "Refund pending", partial: "Partly refunded", refunded: "Refunded", failed: "Refund failed" };

function StudentCell({ student }: { student: Student | null }) {
  return student ? <td data-label="Student"><b>{student.studentName}</b><small>{student.email}</small></td> : <td data-label="Student"><b>Deleted registration</b></td>;
}
function SeminarCell({ student }: { student: Student | null }) {
  return <td data-label="Seminar">{student?.seminarName || "—"}<small>{student?.seminarSlot}</small></td>;
}

/** Seat holds, late payments, refunds and manual live access. */
export default function AdminAccess({ request, me }: { request: AdminRequest; me: AdminIdentity }) {
  const [data, setData] = useState<Overview | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async (isActive: () => boolean = () => true) => {
    try {
      const result = await request<Overview>("/admin/access");
      if (isActive()) setData(result);
    } catch (e) {
      if (isActive()) setError(messageOf(e, "Could not load the access overview"));
    }
  }, [request]);
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => load(() => active));
    return () => { active = false; };
  }, [load]);

  const run = async (id: string, action: () => Promise<string>) => {
    setBusyId(id); setError(""); setNotice("");
    try {
      setNotice(await action());
    } catch (e) {
      setError(messageOf(e, "The change could not be saved"));
    } finally {
      setBusyId("");
      await load();
    }
  };
  const post = (path: string, body: object = {}) => request<{ access?: string }>(path, { method: "POST", body: JSON.stringify(body) });

  const mayGrant = mayDo(me, "access");
  const mayHandlePayments = mayDo(me, "payments");
  const grant = (student: Student): Question => ({
    title: `Give ${student.studentName} live access?`, action: "Give access", label: "Reason",
    text: "The student can join the live seminar without a valid payment. Payment and refund records do not change.",
    confirm: async reason => { await post(`/admin/access/registrations/${student._id}/grant`, { reason }); return "Live access granted."; },
  });

  if (!data) return error ? <div className="ss-alert error" role="alert">{error}</div> : <p className="ss-help">Loading…</p>;
  const { seatExpiry } = data;
  return (
    <div className="ss-stack">
      {error && <div className="ss-alert error" role="alert">{error}</div>}
      {notice && <div className="ss-alert success" role="status">{notice}</div>}

      {data.latePayments.length > 0 && (
        <section className="ss-panel ss-receipt-reviews">
          <div className="ss-panel-head"><div><h2>Payments without a seat ({data.latePayments.length})</h2><p>These payments arrived after the seat was released, and the seminar could not take the student back. Give them a seat if one is free, or refund in Razorpay and record it here. Nothing is refunded from here.</p></div><AlertTriangle size={19}/></div>
          {data.latePayments.map(payment => (
            <div className="ss-receipt-review" key={payment._id}>
              <p><b>{payment.registrationId?.studentName ?? "Deleted registration"}</b>{payment.registrationId && <> · {payment.registrationId.email} · {payment.registrationId.phone} · {payment.registrationId.seminarName}</>}</p>
              <p>{payment.currency} {payment.amount} · {payment.razorpayPaymentId} · {formatDateTime(payment.lateFlaggedAt)} · {payment.lateReviewReason}</p>
              {mayHandlePayments && <div className="ss-modal-actions">
                <button className="ss-secondary" disabled={Boolean(busyId)} onClick={() => setQuestion({
                  title: "Record the outcome", action: "Record", label: "Note, such as the Razorpay refund ID",
                  text: "Use this after you have settled the payment yourself. It does not send a refund.",
                  confirm: async note => { await post(`/payments/late-payments/${payment._id}/resolve`, { note }); return "Outcome recorded."; },
                })}>Settled another way</button>
                <button className="ss-primary" disabled={Boolean(busyId) || !payment.registrationId} onClick={() => void run(payment._id, async () => { await post(`/payments/late-payments/${payment._id}/confirm`); return "The student has a seat again."; })}>{busyId === payment._id ? "Working…" : "Give a seat"}</button>
              </div>}
            </div>
          ))}
        </section>
      )}

      <section className="ss-panel">
        <div className="ss-panel-head"><div><h2>Unpaid seats</h2><p>A seat is held for {seatExpiry.holdMinutes} minutes without payment.</p></div><span className={`ss-status ${seatExpiry.enabled ? "" : "pending"}`}>{seatExpiry.enabled ? "Automatic release on" : "Automatic release off"}</span></div>
        {!seatExpiry.enabled && <p className="ss-help">Unpaid seats stay taken, because automatic release is switched off on the server (ENABLE_SEAT_EXPIRY_SCHEDULER).</p>}
        <p className="ss-help">{seatExpiry.openHolds} unpaid seat{seatExpiry.openHolds === 1 ? "" : "s"} held, {seatExpiry.endedHolds} of them past their time · {seatExpiry.expiredTotal} released so far. Lists show at most 100 entries.</p>
        {data.holds.length > 0 && <div className="ss-table-wrap"><table className="ss-table">
          <thead><tr><th>Student</th><th>Seminar</th><th>Held until</th><th>Note</th></tr></thead>
          <tbody>{data.holds.map(item => <tr key={item._id}><StudentCell student={item}/><SeminarCell student={item}/><td data-label="Held until">{formatDateTime(item.holdExpiresAt)}</td><td data-label="Note" className="ss-error-cell">{item.holdCheckNote || "—"}</td></tr>)}</tbody>
        </table></div>}
      </section>

      {data.expired.length > 0 && (
        <section className="ss-panel">
          <div className="ss-panel-head"><div><h2>Released seats</h2><p>These registrations are kept. A student who returns and pays gets a seat while one is free.</p></div></div>
          <div className="ss-table-wrap"><table className="ss-table">
            <thead><tr><th>Student</th><th>Seminar</th><th>Released</th></tr></thead>
            <tbody>{data.expired.map(item => <tr key={item._id}><StudentCell student={item}/><SeminarCell student={item}/><td data-label="Released">{formatDateTime(item.expiredAt)}</td></tr>)}</tbody>
          </table></div>
        </section>
      )}

      <section className="ss-panel">
        <div className="ss-panel-head"><div><h2>Refunds and live access</h2><p>Live access ends when Razorpay reports the full refund as completed. The registration itself is kept.</p></div></div>
        {data.refunds.length === 0 ? <div className="ss-empty"><b>No refunds recorded</b><span>For a refund that is missing here, open the student list of the seminar and choose Check refund.</span></div> : (
          <div className="ss-table-wrap"><table className="ss-table">
            <thead><tr><th>Student</th><th>Seminar</th><th>Payment</th><th>Refund</th><th>Live access</th><th>Action</th></tr></thead>
            <tbody>{data.refunds.map(item => {
              const student = item.registrationId;
              return (
                <tr key={item._id}>
                  <StudentCell student={student}/><SeminarCell student={student}/>
                  <td data-label="Payment">{item.currency} {item.amount}<small>{item.razorpayPaymentId}</small></td>
                  <td data-label="Refund"><span className={`ss-status ${item.refundStatus === "refunded" ? "cancelled" : "pending"}`}>{refundLabels[item.refundStatus] ?? item.refundStatus}</span><small>{item.refundedAmount ? `${item.currency} ${item.refundedAmount}` : ""} {item.refundedAt && formatDateTime(item.refundedAt)}</small></td>
                  <td data-label="Live access">{student?.status !== "registered" ? "None" : accessLabels[item.access ?? "unpaid"]}</td>
                  <td data-label="Action">{student && <div className="ss-live-actions">
                    {(mayHandlePayments || mayGrant) && <button className="ss-text-btn" disabled={Boolean(busyId)} onClick={() => void run(item._id, async () => { await post(`/admin/access/registrations/${student._id}/check-refund`); return "Refund status updated from Razorpay."; })}>{busyId === item._id ? "Checking…" : "Check again"}</button>}
                    {mayGrant && student.status === "registered" && item.access === "refunded" && <button className="ss-text-btn" disabled={Boolean(busyId)} onClick={() => setQuestion(grant(student))}>Give access</button>}
                  </div>}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
      </section>

      <section className="ss-panel">
        <div className="ss-panel-head"><div><h2>Live access granted by hand</h2><p>To grant access, open the student list of a seminar.</p></div></div>
        {data.grants.length === 0 ? <div className="ss-empty"><b>No manual access</b></div> : (
          <div className="ss-table-wrap"><table className="ss-table">
            <thead><tr><th>Student</th><th>Seminar</th><th>Reason</th><th>Granted</th><th>Action</th></tr></thead>
            <tbody>{data.grants.map(item => (
              <tr key={item._id}>
                <StudentCell student={item.registrationId}/><SeminarCell student={item.registrationId}/>
                <td data-label="Reason" className="ss-error-cell">{item.reason}</td>
                <td data-label="Granted">{item.grantedByName}<small>{formatDateTime(item.grantedAt)}</small></td>
                <td data-label="Action">{mayGrant && item.registrationId ? <button className="ss-text-btn ss-live-danger" onClick={() => {
                  const student = item.registrationId!;
                  setQuestion({
                    title: `Withdraw the access of ${student.studentName}?`, action: "Withdraw access", label: "Reason",
                    text: "Without another valid payment, the student is removed from the live room.",
                    confirm: async reason => { await post(`/admin/access/registrations/${student._id}/revoke`, { reason }); return "Manual access withdrawn."; },
                  });
                }}>Withdraw</button> : "—"}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </section>

      {question && <ReasonDialog title={question.title} label={question.label} action={question.action} onClose={() => setQuestion(null)} onConfirm={async reason => {
        const message = await question.confirm(reason);
        setQuestion(null); setError(""); setNotice(message);
        await load();
      }}><p>{question.text}</p></ReasonDialog>}
    </div>
  );
}
