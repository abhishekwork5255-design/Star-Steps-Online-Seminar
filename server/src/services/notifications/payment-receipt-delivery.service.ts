import fs from "fs";
import type { Types } from "mongoose";
import CommunicationLog from "../../models/CommunicationLog.js";
import Payment from "../../models/Payment.js";
import {
  createReceiptDeliveryService,
  type ReceiptChannel,
} from "../receiptDelivery.service.js";
import { PermanentDeliveryError } from "./delivery-error.js";
import { sendEmail } from "./email.service.js";
import { isWhatsAppDryRun, sendMetaWhatsAppTemplate } from "./meta-whatsapp.service.js";
import { uploadReceiptToR2 } from "./r2.service.js";
import { generatePaymentReceipt } from "./receipt.service.js";
import { escapeHtml } from "./template.service.js";

// updatedAt is displayed as the paid date, so a later delivery must not move it.
const receiptDelivery = createReceiptDeliveryService({
  findOneAndUpdate: async (filter, update, options) =>
    await Payment.findOneAndUpdate(filter, update, { ...options, timestamps: false }),
  updateOne: async (filter, update) =>
    await Payment.updateOne(filter, update, { timestamps: false }),
});

const claimReceiptChannel = receiptDelivery.claim;
const completeReceiptChannel = receiptDelivery.complete;
const releaseReceiptChannel = receiptDelivery.release;

interface ReceiptDeliveryInput {
  payment: { _id: Types.ObjectId; registrationId: Types.ObjectId; amount: number };
  razorpayPaymentId: string;
  /** Razorpay timestamp, in seconds. */
  paidAt: number;
  method?: string;
  /** A channel without an address is skipped. */
  recipient: {
    studentName: string;
    studentId?: string;
    seminarName: string;
    seminarSlot: string;
    email: string;
    phone: string;
  };
  /** `redact` keeps personal data of deleted registrations out of the logs. */
  log: { registrationId: Types.ObjectId } | { redact: true };
  /** False if the payment arrived after the seat was given to someone else. */
  seatConfirmed?: boolean;
  /** Number shown in the communication history. */
  attempt?: number;
}

type ChannelOutcome = "not_requested" | "sent" | "failed" | "busy";

export interface ReceiptDeliveryResult {
  outcome: Record<ReceiptChannel, ChannelOutcome>;
  /** Something failed, and no failed channel can succeed by trying again. */
  permanentFailure: boolean;
}

const initialOutcome = async (
  paymentId: Types.ObjectId,
  channel: ReceiptChannel,
  address: string,
  claim: string | null
): Promise<ChannelOutcome> => {
  if (!address) return "not_requested";
  if (claim) return "failed"; // Until the send below succeeds.
  const sentField = channel === "email" ? "receiptEmailSent" : "receiptWhatsAppSent";
  return (await Payment.exists({ _id: paymentId, [sentField]: true })) ? "sent" : "busy";
};

/**
 * Sends the receipt over each channel not delivered yet. Claim tokens and
 * leases on the Payment prevent duplicates; a failed channel can be retried.
 */
export const deliverPaymentReceipt = async ({
  payment,
  razorpayPaymentId,
  paidAt,
  method,
  recipient,
  log,
  attempt = 1,
  seatConfirmed = true,
}: ReceiptDeliveryInput): Promise<ReceiptDeliveryResult> => {
  const redact = "redact" in log;
  const logOwner = redact
    ? { manual: true, actor: "admin" }
    : { registrationId: log.registrationId };
  const logName = redact ? "Deleted registration" : recipient.studentName;
  const logRecipient = (address: string) => (redact ? "Redacted" : address);
  const logError = (error: unknown, fallback: string) =>
    !redact && error instanceof Error ? error.message : fallback;
  const outcome: Record<ReceiptChannel, ChannelOutcome> = {
    email: "failed",
    whatsapp: "failed",
  };

  const rejected = new Set<ReceiptChannel>();

  let emailClaim: string | null = null;
  let whatsappClaim: string | null = null;
  let receiptPath: string | undefined;

  try {
    emailClaim = recipient.email
      ? await claimReceiptChannel(payment._id, "email")
      : null;
    // In dry-run mode nothing is uploaded or sent, and it is not a failure.
    const whatsappAddress = isWhatsAppDryRun() ? "" : recipient.phone;
    whatsappClaim = whatsappAddress
      ? await claimReceiptChannel(payment._id, "whatsapp")
      : null;

    outcome.email = await initialOutcome(payment._id, "email", recipient.email, emailClaim);
    outcome.whatsapp = await initialOutcome(payment._id, "whatsapp", whatsappAddress, whatsappClaim);

    if (emailClaim || whatsappClaim) {
      receiptPath = await generatePaymentReceipt({
        studentName: recipient.studentName,
        seminarName: recipient.seminarName,
        seminarSlot: recipient.seminarSlot,
        amount: payment.amount,
        paymentId: razorpayPaymentId,
        registrationId: String(payment.registrationId),
        studentId: recipient.studentId || "",
        email: recipient.email || "-",
        paidAt: new Date(paidAt * 1000),
        seatConfirmed,
      });

      const receiptHtml = `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:24px;color:#222">
          <h2 style="color:#1677d2">Star Steps - Payment Receipt</h2>
          <p>Dear ${escapeHtml(recipient.studentName)},</p>
          <p>Your seminar registration payment has been successfully received.</p>
          <table style="border-collapse:collapse;width:100%">
            <tr><td style="padding:10px;border:1px solid #ddd"><b>Student</b></td><td style="padding:10px;border:1px solid #ddd">${escapeHtml(recipient.studentName)}</td></tr>
            <tr><td style="padding:10px;border:1px solid #ddd"><b>Student ID</b></td><td style="padding:10px;border:1px solid #ddd">${escapeHtml(recipient.studentId || "Not assigned")}</td></tr>
            <tr><td style="padding:10px;border:1px solid #ddd"><b>Seminar</b></td><td style="padding:10px;border:1px solid #ddd">${escapeHtml(recipient.seminarName)}${recipient.seminarSlot ? `<br>${escapeHtml(recipient.seminarSlot)}` : ""}</td></tr>
            <tr><td style="padding:10px;border:1px solid #ddd"><b>Amount</b></td><td style="padding:10px;border:1px solid #ddd">₹${escapeHtml(payment.amount)}</td></tr>
            <tr><td style="padding:10px;border:1px solid #ddd"><b>Payment ID</b></td><td style="padding:10px;border:1px solid #ddd">${escapeHtml(razorpayPaymentId)}</td></tr>
            <tr><td style="padding:10px;border:1px solid #ddd"><b>Status</b></td><td style="padding:10px;border:1px solid #ddd">Paid</td></tr>
          </table>
          <p>Your PDF receipt is attached to this email.</p>
          ${seatConfirmed
            ? "<p>Thank you for registering with Star Steps!</p>"
            : "<p><b>Your seat is not confirmed.</b> Your payment arrived after your seat was released. Star Steps will contact you about it. Please do not pay again.</p>"}
        </div>
      `;

      if (emailClaim) {
        try {
          await sendEmail({
            to: recipient.email,
            subject: "Star Steps Seminar - Payment Receipt",
            html: receiptHtml,
            idempotencyKey: `receipt:${payment._id}`,
            attachments: [{
              filename: `StarSteps-Receipt-${razorpayPaymentId}.pdf`,
              path: receiptPath,
            }],
          });

          await completeReceiptChannel(payment._id, "email", emailClaim);
          outcome.email = "sent";

          await CommunicationLog.create({
            automationKey: "payment_success_receipt",
            ...logOwner,
            paymentId: payment._id,
            studentName: logName,
            recipient: logRecipient(recipient.email),
            channel: "email",
            templateName: "Star Steps Seminar - Payment Receipt",
            status: "sent",
            attempt,
          }).catch((createError) =>
            console.error("Payment receipt email log failed:", createError)
          );
        } catch (emailError) {
          console.error("Payment receipt email failed:", emailError);
          if (emailError instanceof PermanentDeliveryError) rejected.add("email");
          await releaseReceiptChannel(payment._id, "email", emailClaim)
            .catch((releaseError) =>
              console.error("Email receipt claim release failed:", releaseError)
            );

          await CommunicationLog.create({
            automationKey: "payment_success_receipt",
            ...logOwner,
            paymentId: payment._id,
            studentName: logName,
            recipient: logRecipient(recipient.email),
            channel: "email",
            templateName: "Star Steps Seminar - Payment Receipt",
            status: "failed",
            attempt,
            error: logError(emailError, "Email send failed"),
          }).catch(() => undefined);
        }
      }

      if (whatsappClaim) {
        try {
          const uploadedReceipt = await uploadReceiptToR2(
            receiptPath,
            razorpayPaymentId
          );

          const paymentDate = new Intl.DateTimeFormat("en-IN", {
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            timeZone: "Asia/Kolkata",
          }).format(new Date(paidAt * 1000));

          const whatsappResult = await sendMetaWhatsAppTemplate({
            destination: recipient.phone,
            templateName: "starsteps_payment_success",
            languageCode: "en",
            bodyParameters: [
              recipient.studentName,
              String(payment.amount),
              paymentDate,
              razorpayPaymentId,
              method || "Online",
              "Star Steps",
              recipient.seminarName,
            ],
            documentHeader: {
              url: uploadedReceipt.url,
              filename: `StarSteps-Receipt-${razorpayPaymentId}.pdf`,
            },
          });

          await completeReceiptChannel(payment._id, "whatsapp", whatsappClaim);
          outcome.whatsapp = "sent";

          await CommunicationLog.create({
            automationKey: "payment_success_receipt",
            ...logOwner,
            paymentId: payment._id,
            studentName: logName,
            recipient: logRecipient(whatsappResult.destination || recipient.phone),
            channel: "whatsapp",
            templateName: "starsteps_payment_success",
            status: "submitted",
            providerMessageId: whatsappResult.providerMessageId,
            attempt,
            message: "Payment receipt accepted by Meta",
          }).catch((createError) =>
            console.error("Payment receipt WhatsApp log failed:", createError)
          );
        } catch (whatsappError) {
          console.error("Payment receipt WhatsApp failed:", whatsappError);
          if (whatsappError instanceof PermanentDeliveryError) rejected.add("whatsapp");
          await releaseReceiptChannel(payment._id, "whatsapp", whatsappClaim)
            .catch((releaseError) =>
              console.error("WhatsApp receipt claim release failed:", releaseError)
            );

          await CommunicationLog.create({
            automationKey: "payment_success_receipt",
            ...logOwner,
            paymentId: payment._id,
            studentName: logName,
            recipient: logRecipient(recipient.phone),
            channel: "whatsapp",
            templateName: "starsteps_payment_success",
            status: "failed",
            attempt,
            error: logError(whatsappError, "WhatsApp send failed"),
          }).catch(() => undefined);
        }
      }
    }
  } catch (receiptError) {
    console.error("Receipt generation/processing failed:", receiptError);

    if (emailClaim) {
      await releaseReceiptChannel(payment._id, "email", emailClaim)
        .catch((error) => console.error("Email claim release failed:", error));
    }
    if (whatsappClaim) {
      await releaseReceiptChannel(payment._id, "whatsapp", whatsappClaim)
        .catch((error) => console.error("WhatsApp claim release failed:", error));
    }
  } finally {
    if (receiptPath) {
      try {
        fs.unlinkSync(receiptPath);
      } catch (cleanupError) {
        console.error("Receipt cleanup failed:", cleanupError);
      }
    }
  }

  const failed = (Object.keys(outcome) as ReceiptChannel[]).filter(
    (channel) => outcome[channel] === "failed"
  );
  return {
    outcome,
    permanentFailure: failed.length > 0 && failed.every((channel) => rejected.has(channel)),
  };
};
