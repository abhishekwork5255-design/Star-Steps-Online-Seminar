import { useEffect, useRef, useState, type ReactNode } from "react";
import { messageOf } from "./adminTypes";

/** Asks for a reason, which is stored with the change. */
export default function ReasonDialog({ title, children, label, action, onConfirm, onClose }: {
  title: string; children: ReactNode; label: string; action: string;
  onConfirm: (reason: string) => Promise<void>; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // showModal() traps focus and makes the page behind the dialog inert.
  useEffect(() => { dialog.current?.showModal(); }, []);

  const confirm = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || reason.trim().length < 5) return;
    setBusy(true); setError("");
    try {
      await onConfirm(reason.trim());
    } catch (e) {
      setError(messageOf(e, "The change could not be saved"));
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialog} className="ss-modal" aria-labelledby="reason-dialog-title" onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
      <form onSubmit={confirm}>
        <h2 id="reason-dialog-title">{title}</h2>
        {children}
        <label className="ss-label">{label}<input className="ss-input" value={reason} minLength={5} maxLength={500} required disabled={busy} onChange={e => setReason(e.target.value)}/></label>
        {error && <div className="ss-alert error" role="alert">{error}</div>}
        <div className="ss-modal-actions">
          <button type="button" className="ss-secondary" disabled={busy} onClick={onClose}>Close</button>
          <button className="ss-primary" disabled={busy || reason.trim().length < 5}>{busy ? "Saving…" : action}</button>
        </div>
      </form>
    </dialog>
  );
}
