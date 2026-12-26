import crypto from "crypto";
import type { Types } from "mongoose";
import Payment from "../../models/Payment.js";
import Registration, { SEATLESS_STATUSES } from "../../models/Registration.js";
import Automation from "../../models/Automation.js";
import CommunicationLog from "../../models/CommunicationLog.js";
import NotificationSettings from "../../models/NotificationSettings.js";
import { websiteUrl } from "../../config/env.js";
import { UncertainDeliveryError } from "./delivery-error.js";
import { sendEmail } from "./email.service.js";
import { isWhatsAppDryRun, sendMetaWhatsAppTemplate } from "./meta-whatsapp.service.js";
import { renderHtmlTemplate } from "./template.service.js";
import { paymentOrderLock } from "../paymentOrderLock.instance.js";

const PAYMENT_REMINDER_TEMPLATE =
  process.env.PAYMENT_REMINDER_TEMPLATE?.trim() ||
  "starsteps_payment_reminder_2";


const CHECK_INTERVAL_MS = 30 * 1000;
const REMINDER_INTERVAL_MS = 60 * 60 * 1000;
const RETRY_INTERVAL_MS = 5 * 60 * 1000;
const LEASE_DURATION_MS = 2 * 60 * 1000;
const DEFAULT_MAX_ATTEMPTS = 5;
/** Lower stored values would send every reminder within seconds. */
export const MIN_REMINDER_REPEAT_SECONDS = 300;

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let activeRun: Promise<void> | null = null;
let stopping = false;

const getReminderConfig = async () => {
  const automation = await Automation.findOne({ key: "payment_reminder" });
  return {
    active: automation?.active ?? true,
    repeatFrequencySeconds: Math.max(
      automation?.repeatFrequencySeconds ?? 21600,
      MIN_REMINDER_REPEAT_SECONDS
    ),
    retryIntervalSeconds: automation?.retryIntervalSeconds ?? 300,
    // Zero once meant "unlimited". Reminders always have a limit.
    maxAttempts: automation?.maxAttempts || DEFAULT_MAX_ATTEMPTS,
  };
};

const EMAIL_SUBJECT = "Complete your seminar registration - Star Steps";
const EMAIL_TEMPLATE = `
<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:24px;color:#222">
  <h2 style="color:#E31E24">Your registration is waiting for payment</h2>
  <p>Dear {{studentName}},</p>
  <p>You registered for <strong>{{seminarName}}</strong> ({{seminarSlot}}), but the payment is not complete yet.</p>
  <p><a href="{{paymentUrl}}" style="display:inline-block;padding:12px 20px;background:#E31E24;color:#fff;text-decoration:none;border-radius:8px">Complete payment</a></p>
  <p>The link works once and replaces earlier links. If you have already paid, please ignore this email.</p>
  <p>Team Star Steps</p>
</div>`;

/** Channels that can send now. Email follows the "Payment pending" event setting. */
const reminderChannels = async () => {
  const settings = await NotificationSettings.findOne().lean();
  return {
    whatsapp: !isWhatsAppDryRun(),
    email: Boolean(settings?.emailEnabled && settings.events?.paymentPending),
  };
};

interface Reminder {
  registration: { _id: Types.ObjectId; studentName: string; phone: string; email: string; seminarName: string; seminarSlot: string };
  paymentId: Types.ObjectId;
  token: string;
  attempt: number;
}

const sendOver = async (channel: "whatsapp" | "email", { registration, token }: Reminder) => {
  if (channel === "whatsapp") {
    return sendMetaWhatsAppTemplate({
      destination: registration.phone,
      templateName: PAYMENT_REMINDER_TEMPLATE,
      languageCode: "en",
      bodyParameters: [registration.studentName],
      button: { index: 0, suffix: `pay/${token}` },
    });
  }
  await sendEmail({
    to: registration.email,
    subject: EMAIL_SUBJECT,
    html: renderHtmlTemplate(EMAIL_TEMPLATE, {
      studentName: registration.studentName,
      seminarName: registration.seminarName,
      seminarSlot: registration.seminarSlot,
      paymentUrl: `${websiteUrl()}/pay/${token}`,
    }),
  });
  return { destination: registration.email, providerMessageId: "" };
};

/**
 * Sends one reminder over every active channel with the same link. It counts
 * as sent if one channel worked, so the other one is not repeated alone.
 */
const sendReminder = async (
  reminder: Reminder,
  channels: { whatsapp: boolean; email: boolean }
) => {
  const { registration, paymentId, attempt } = reminder;
  const failures: { channel: "whatsapp" | "email"; error: unknown }[] = [];
  let delivered = 0;

  const log = (channel: "whatsapp" | "email", details: Record<string, unknown>) =>
    CommunicationLog.create({
      automationKey: "payment_reminder",
      registrationId: registration._id,
      paymentId,
      studentName: registration.studentName,
      recipient: channel === "email" ? registration.email : registration.phone,
      channel,
      templateName: channel === "email" ? EMAIL_SUBJECT : PAYMENT_REMINDER_TEMPLATE,
      attempt,
      ...details,
    }).catch((logError) => {
      console.error("Payment reminder communication log failed:", logError);
    });

  for (const channel of ["whatsapp", "email"] as const) {
    if (!channels[channel]) continue;
    try {
      const result = await sendOver(channel, reminder);
      delivered++;
      await log(channel, {
        recipient: result.destination,
        status: channel === "email" ? "sent" : "submitted",
        providerMessageId: result.providerMessageId,
        message: channel === "email" ? "Payment reminder accepted by Resend" : "Payment reminder accepted by Meta",
      });
    } catch (error) {
      // The link may have arrived, so it must stay valid.
      if (error instanceof UncertainDeliveryError) delivered++;
      failures.push({ channel, error });
    }
  }

  if (!delivered) throw failures[0].error;
  for (const { channel, error } of failures) {
    console.error(`Payment reminder over ${channel} failed:`, error);
    await log(channel, { status: "failed", error: error instanceof Error ? error.message : "Payment reminder failed" });
  }
};

/**
 * Start of the seminar in Indian time, or null if the stored text is unclear.
 * Without a readable time, the seminar counts as open until the day ends.
 */
export const getSeminarStart = (date: string, time: string): Date | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date?.trim() ?? "")) return null;

  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?$/i.exec(time?.trim() ?? "");
  let clock = "23:59";
  if (match) {
    const half = match[3]?.toLowerCase();
    const hour = half ? (Number(match[1]) % 12) + (half === "pm" ? 12 : 0) : Number(match[1]);
    clock = `${String(hour).padStart(2, "0")}:${match[2]}`;
  }

  const start = new Date(`${date.trim()}T${clock}:00+05:30`);
  return Number.isNaN(start.getTime()) ? null : start;
};

/** Handles one due reminder, or only the one of the given payment. */
export const processDueReminder = async (onlyPaymentId?: Types.ObjectId) => {
  // Pause means hold pending reminders without deleting their schedule.
  const config = await getReminderConfig();
  if (!config.active) return false;

  // With no channel to send over, reminders wait and use up no attempts.
  const channels = await reminderChannels();
  if (!channels.whatsapp && !channels.email) return false;

  const now = new Date();

  const payment = await Payment.findOneAndUpdate(
    {
      ...(onlyPaymentId ? { _id: onlyPaymentId } : {}),
      status: "created",
      remindersStopped: { $ne: true },
      reminderNextAt: { $ne: null, $lte: now },
      $or: [
        { reminderLeaseUntil: null },
        { reminderLeaseUntil: { $lte: now } },
      ],
    },
    {
      $set: {
        reminderLeaseUntil: new Date(now.getTime() + LEASE_DURATION_MS),
      },
    },
    {
      returnDocument: "after",
      sort: { reminderNextAt: 1 },
    }
  );

  if (!payment) return false;

  // Set once this reminder is counted, directly before it is sent.
  let generatedTokenHash = "";
  let sent = false;
  let studentNameForLog = "Unknown";
  let recipientForLog = "Unknown";
  let reminderLockToken: string | null = null;
  let reminderLockHeartbeat: ReturnType<typeof setInterval> | null = null;

  try {
    reminderLockToken = await paymentOrderLock.acquire(payment.registrationId);

    if (!reminderLockToken) {
      await Payment.updateOne(
        {
          _id: payment._id,
          reminderLeaseUntil: payment.reminderLeaseUntil,
        },
        {
          $set: (await Registration.exists({ _id: payment.registrationId }))
            ? { reminderLeaseUntil: null }
            : {
                // Registration permanently deleted: never pick this up again.
                remindersStopped: true,
                reminderNextAt: null,
                reminderLeaseUntil: null,
                reminderTokenHash: "",
              },
        }
      );
      return true;
    }

    reminderLockHeartbeat = setInterval(() => {
      if (reminderLockToken) {
        void paymentOrderLock.renew(
          payment.registrationId,
          reminderLockToken
        ).catch((error) =>
          console.error("Reminder payment lock renewal failed:", error)
        );
      }
    }, 60 * 1000);

    const paidPayment = await Payment.findOne({
      registrationId: payment.registrationId,
      status: "paid",
    });

    if (paidPayment) {
      await Payment.updateOne(
        { _id: payment._id },
        {
          $set: {
            remindersStopped: true,
            reminderNextAt: null,
            reminderLeaseUntil: null,
            reminderTokenHash: "",
          },
        }
      );
      return true;
    }

    const latestPendingPayment = await Payment.findOne({
      registrationId: payment.registrationId,
      status: "created",
    }).sort({ createdAt: -1 });

    if (
      !latestPendingPayment ||
      String(latestPendingPayment._id) !== String(payment._id)
    ) {
      await Payment.updateOne(
        { _id: payment._id },
        {
          $set: {
            remindersStopped: true,
            reminderNextAt: null,
            reminderLeaseUntil: null,
            reminderTokenHash: "",
          },
        }
      );
      return true;
    }

    const registration = await Registration.findById(payment.registrationId);

    if (registration) {
      studentNameForLog = registration.studentName || "Unknown";
      recipientForLog = registration.phone || "Unknown";
    }

    const seminarStart = registration
      ? registration.seminarStartsAt ?? getSeminarStart(registration.seminarDate, registration.seminarTime)
      : null;

    if (
      !registration ||
      SEATLESS_STATUSES.includes(registration.status) ||
      (seminarStart && seminarStart <= now)
    ) {
      await Payment.updateOne(
        { _id: payment._id },
        {
          $set: {
            remindersStopped: true,
            reminderNextAt: null,
            reminderLeaseUntil: null,
            reminderTokenHash: "",
          },
        }
      );
      return true;
    }

    const paidBeforeSend = await Payment.findOne({
      registrationId: payment.registrationId,
      status: "paid",
    });

    if (paidBeforeSend) {
      await Payment.updateMany(
        { registrationId: payment.registrationId },
        {
          $set: {
            remindersStopped: true,
            reminderNextAt: null,
            reminderLeaseUntil: null,
            reminderTokenHash: "",
          },
        },
        { timestamps: false } // updatedAt is the displayed paid date.
      );
      return true;
    }

    // Recheck immediately before contacting Meta.
    const latestConfig = await getReminderConfig();
    const limitReached = payment.reminderCount >= latestConfig.maxAttempts;
    if (!latestConfig.active || limitReached) {
      await Payment.updateOne(
        { _id: payment._id, reminderLeaseUntil: payment.reminderLeaseUntil },
        {
          $set: {
            reminderLeaseUntil: null,
            // Only the schedule ends: the link already sent must keep working.
            ...(limitReached ? { reminderNextAt: null } : {}),
          },
        }
      );
      return true;
    }

    const isLastReminder = payment.reminderCount + 1 >= latestConfig.maxAttempts;
    const nextReminderAt = () =>
      isLastReminder
        ? null
        : new Date(Date.now() + latestConfig.repeatFrequencySeconds * 1000);

    const token = crypto.randomBytes(32).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");

    // Count the reminder and plan the next one before sending. If the server
    // stops in between, a reminder may be missing but is never repeated.
    const reserved = await Payment.updateOne(
      {
        _id: payment._id,
        status: "created",
        remindersStopped: { $ne: true },
        reminderLeaseUntil: payment.reminderLeaseUntil,
      },
      {
        $inc: { reminderCount: 1 },
        $set: { reminderTokenHash: tokenHash, reminderNextAt: nextReminderAt() },
      }
    );
    if (reserved.modifiedCount === 0) return true;
    generatedTokenHash = tokenHash;

    await sendReminder(
      { registration, paymentId: payment._id, token, attempt: payment.reminderCount + 1 },
      channels
    );
    sent = true;

    await Payment.updateOne(
      {
        _id: payment._id,
        status: "created",
        remindersStopped: { $ne: true },
        reminderLeaseUntil: payment.reminderLeaseUntil,
      },
      {
        $set: {
          reminderNextAt: nextReminderAt(),
          reminderLeaseUntil: null,
        },
      }
    );
    await Automation.updateOne(
      { key: "payment_reminder" },
      {
        $inc: { successCount: 1 },
        $set: {
          lastExecutionAt: new Date(),
          nextExecutionAt: nextReminderAt(),
        },
      }
    );

    console.log(
      `Payment reminder ${payment.reminderCount + 1} of ${latestConfig.maxAttempts} sent for registration ${payment.registrationId}.`
    );
    return true;
  } catch (error) {
    console.error("Payment reminder failed:", error);
    // Already sent and counted; only saving the result failed. Not a failed send.
    if (sent) return true;

    const config = await getReminderConfig();
    // Take back the count of a reminder that was not sent.
    const uncount = generatedTokenHash ? { reminderCount: -1 } : {};

    // If automation was paused during processing, release the lease
    // without recording a failed send or scheduling another retry.
    if (!config.active) {
      await Payment.updateOne(
        {
          _id: payment._id,
          status: "created",
          remindersStopped: { $ne: true },
          ...(generatedTokenHash ? { reminderTokenHash: generatedTokenHash } : {}),
        },
        {
          $inc: uncount,
          $set: {
            reminderTokenHash: "",
            reminderNextAt: payment.reminderNextAt,
            reminderLeaseUntil: null,
          },
        }
      );
      return true;
    }

    const failureAttempt = (payment.reminderFailureCount ?? 0) + 1;
    const shouldStop = failureAttempt >= config.maxAttempts;

    await CommunicationLog.create({
      automationKey: "payment_reminder",
      paymentId: payment._id,
      registrationId: payment.registrationId,
      studentName: studentNameForLog,
      recipient: recipientForLog,
      channel: channels.whatsapp ? "whatsapp" : "email",
      templateName: channels.whatsapp ? PAYMENT_REMINDER_TEMPLATE : EMAIL_SUBJECT,
      status: "failed",
      attempt: payment.reminderCount + failureAttempt,
      error: error instanceof Error ? error.message : "Payment reminder failed",
    }).catch((logError) => {
      console.error("Payment reminder failure log failed:", logError);
    });

    await Automation.updateOne(
      { key: "payment_reminder" },
      {
        $inc: { failureCount: 1 },
        $set: {
          lastExecutionAt: new Date(),
          nextExecutionAt: shouldStop
            ? null
            : new Date(Date.now() + config.retryIntervalSeconds * 1000),
        },
      }
    );

    await Payment.updateOne(
      {
        _id: payment._id,
        status: "created",
        remindersStopped: { $ne: true },
        ...(generatedTokenHash ? { reminderTokenHash: generatedTokenHash } : {}),
      },
      {
        $inc: { reminderFailureCount: 1, ...uncount },
        $set: {
          remindersStopped: shouldStop,
          reminderTokenHash: "",
          reminderNextAt: shouldStop
            ? null
            : new Date(Date.now() + config.retryIntervalSeconds * 1000),
          reminderLeaseUntil: null,
        },
      }
    );

    if (shouldStop) {
      console.warn(
        `Payment reminders stopped after ${failureAttempt} failed attempts for payment ${payment._id}.`
      );
    }

    return true;
  } finally {
    if (reminderLockHeartbeat) clearInterval(reminderLockHeartbeat);
    if (reminderLockToken) {
      await paymentOrderLock.release(
        payment.registrationId,
        reminderLockToken
      ).catch((error) =>
        console.error("Reminder payment lock release failed:", error)
      );
    }
  }
};

/** An administrator's request. All limits and stop conditions still apply. */
export const sendPaymentReminderNow = async (registrationId: Types.ObjectId): Promise<string | null> => {
  const config = await getReminderConfig();
  if (!config.active) return "Payment reminders are paused under Automations.";
  const channels = await reminderChannels();
  if (!channels.whatsapp && !channels.email) {
    return "WhatsApp is in dry-run mode and reminder emails are off, so nothing was sent.";
  }
  if (await Registration.exists({ _id: registrationId, status: "expired" })) {
    return "The seat of this registration was released. The student can register again with the same name and email.";
  }
  const payment = await Payment.findOneAndUpdate(
    {
      registrationId, status: "created", orderSuperseded: { $ne: true }, remindersStopped: { $ne: true },
      reminderCount: { $lt: config.maxAttempts },
      $or: [{ reminderLeaseUntil: null }, { reminderLeaseUntil: { $lte: new Date() } }],
    },
    { $set: { reminderNextAt: new Date() } },
    { sort: { createdAt: -1 }, returnDocument: "after" }
  );
  if (!payment) return "No open payment can be reminded: it is paid, was never started, or the limit is reached.";

  await processDueReminder(payment._id);
  const after = await Payment.findById(payment._id).select("reminderCount").lean();
  return (after?.reminderCount ?? 0) > payment.reminderCount
    ? null
    : "The reminder was not sent. The reason is in the communication history.";
};

const processBatch = async () => {
  try {
    // Process a small batch on each polling cycle.
    for (let i = 0; i < 10 && !stopping; i++) {
      const processed = await processDueReminder();
      if (!processed) break;
    }
  } catch (error) {
    console.error("Payment reminder scheduler error:", error);
  }
};

const processReminders = async () => {
  if (activeRun || stopping) return;

  activeRun = processBatch();
  await activeRun;
  activeRun = null;
};

export const startPaymentReminderScheduler = () => {
  if (schedulerTimer) return;

  stopping = false;
  console.log("Payment reminder scheduler started.");

  void processReminders();
  schedulerTimer = setInterval(() => {
    void processReminders();
  }, CHECK_INTERVAL_MS);
};

/** Starts no further reminders and waits for the current one to be recorded. */
export const stopPaymentReminderScheduler = async () => {
  stopping = true;

  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
    console.log("Payment reminder scheduler stopped.");
  }

  await activeRun;
};
