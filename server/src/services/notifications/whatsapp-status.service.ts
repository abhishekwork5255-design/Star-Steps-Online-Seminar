import CommunicationLog from "../../models/CommunicationLog.js";
import NotificationJob from "../../models/NotificationJob.js";
import Payment from "../../models/Payment.js";
import { flagUndeliveredReceipts } from "./receipt-review.service.js";

// Meta may deliver these events out of order, so a status only moves forward.
const EARLIER = {
  sent: ["queued", "processing", "submitted"],
  delivered: ["queued", "processing", "submitted", "sent"],
  read: ["queued", "processing", "submitted", "sent", "delivered"],
  failed: ["queued", "processing", "submitted", "sent"],
} as const;

interface MetaStatus {
  id?: unknown;
  status?: unknown;
  errors?: Array<{ code?: number; title?: string; message?: string }>;
}

const statusesOf = (body: any): MetaStatus[] =>
  (Array.isArray(body?.entry) ? body.entry : []).flatMap((entry: any) =>
    (Array.isArray(entry?.changes) ? entry.changes : []).flatMap((change: any) =>
      Array.isArray(change?.value?.statuses) ? change.value.statuses : []
    )
  );

/** Meta accepted the message earlier, but could not deliver it. */
const reopenFailedMessage = async (
  log: { automationKey?: string; paymentId?: unknown; registrationId?: unknown; jobId?: unknown },
  reason: string
) => {
  if (log.automationKey === "payment_success_receipt" && log.paymentId) {
    const payment = await Payment.findOneAndUpdate(
      { _id: log.paymentId, status: "paid" },
      { $set: { receiptWhatsAppSent: false, receiptSent: false } },
      { timestamps: false, returnDocument: "after" }
    );
    if (!payment || payment.receiptEmailSent) return;
    await Payment.updateOne(
      { _id: payment._id, receiptReviewStatus: "resolved", receiptReviewResolution: "receipt_sent" },
      { $set: { receiptReviewStatus: "", receiptReviewResolution: "" } },
      { timestamps: false }
    );
    await flagUndeliveredReceipts({ _id: payment._id });
  }
  if (log.jobId) {
    await NotificationJob.updateOne(
      { _id: log.jobId, status: "sent" }, { $set: { status: "needs_review", lastError: reason } }
    );
  } else if (log.automationKey === "registration_whatsapp" && log.registrationId) {
    await NotificationJob.updateOne(
      { registrationId: log.registrationId, kind: "registration_whatsapp", status: "sent" },
      { $set: { status: "needs_review", lastError: reason } }
    );
  }
};

/** Records the delivery statuses of a verified Meta webhook. */
export const recordWhatsAppStatuses = async (body: unknown) => {
  for (const event of statusesOf(body)) {
    const status = String(event.status) as keyof typeof EARLIER;
    if (typeof event.id !== "string" || !event.id || !Object.hasOwn(EARLIER, status)) continue;

    const error = event.errors?.[0];
    const reason = status === "failed"
      ? `${error?.code ? `Meta ${error.code}: ` : ""}${error?.title || error?.message || "WhatsApp delivery failed"}`
      : "";
    const log = await CommunicationLog.findOneAndUpdate(
      { providerMessageId: event.id, status: { $in: [...EARLIER[status]] } },
      { $set: { status, ...(reason ? { error: reason } : {}) } },
      { returnDocument: "after" }
    );
    if (log && status === "failed") await reopenFailedMessage(log, reason);
  }
};
