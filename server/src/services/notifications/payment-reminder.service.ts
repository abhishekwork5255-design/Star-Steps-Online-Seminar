import crypto from "crypto";
import Payment from "../../models/Payment.js";
import Registration from "../../models/Registration.js";
import Automation from "../../models/Automation.js";
import CommunicationLog from "../../models/CommunicationLog.js";
import { sendMetaWhatsAppTemplate } from "./meta-whatsapp.service.js";
import { paymentOrderLock } from "../paymentOrderLock.instance.js";

const PAYMENT_REMINDER_TEMPLATE =
  process.env.PAYMENT_REMINDER_TEMPLATE?.trim() ||
  "starsteps_payment_reminder_2";


const CHECK_INTERVAL_MS = 30 * 1000;
const REMINDER_INTERVAL_MS = 60 * 60 * 1000;
const RETRY_INTERVAL_MS = 5 * 60 * 1000;
const LEASE_DURATION_MS = 2 * 60 * 1000;

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let activeRun: Promise<void> | null = null;
let stopping = false;

const getReminderConfig = async () => {
  const automation = await Automation.findOne({ key: "payment_reminder" });
  return {
    active: automation?.active ?? true,
    repeatFrequencySeconds: automation?.repeatFrequencySeconds ?? 21600,
    retryIntervalSeconds: automation?.retryIntervalSeconds ?? 300,
    maxAttempts: automation?.maxAttempts ?? 5,
  };
};

export const processDueReminder = async () => {
  // Pause means hold pending reminders without deleting their schedule.
  const config = await getReminderConfig();
  if (!config.active) return false;

  const now = new Date();

  const payment = await Payment.findOneAndUpdate(
    {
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

  let generatedTokenHash = "";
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

    if (!registration) {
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

    const token = crypto.randomBytes(32).toString("hex");
    generatedTokenHash = crypto.createHash("sha256").update(token).digest("hex");

    const tokenUpdate = await Payment.updateOne(
      {
        _id: payment._id,
        status: "created",
        remindersStopped: { $ne: true },
        reminderLeaseUntil: payment.reminderLeaseUntil,
      },
      { $set: { reminderTokenHash: generatedTokenHash } }
    );

    if (tokenUpdate.modifiedCount === 0) return true;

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
        }
      );
      return true;
    }

    // Recheck immediately before contacting Meta.
    const latestConfig = await getReminderConfig();
    if (!latestConfig.active) {
      await Payment.updateOne(
        {
          _id: payment._id,
          status: "created",
          remindersStopped: { $ne: true },
          ...(generatedTokenHash ? { reminderTokenHash: generatedTokenHash } : {}),
        },
        {
          $set: {
            reminderTokenHash: "",
            reminderLeaseUntil: null,
          },
        }
      );
      return true;
    }

    const sendResult = await sendMetaWhatsAppTemplate({
      destination: registration.phone,
      templateName: PAYMENT_REMINDER_TEMPLATE,
      languageCode: "en",
      bodyParameters: [registration.studentName],
      button: {
        index: 0,
        suffix: `pay/${token}`,
      },
    });

    await CommunicationLog.create({
      automationKey: "payment_reminder",
      registrationId: registration._id,
      paymentId: payment._id,
      studentName: registration.studentName,
      recipient: sendResult.destination || registration.phone,
      channel: "whatsapp",
      templateName: PAYMENT_REMINDER_TEMPLATE,
      status: "submitted",
      providerMessageId: sendResult.providerMessageId,
      attempt: payment.reminderCount + 1,
      message: "Payment reminder accepted by Meta",
    }).catch((logError) => {
      console.error("Payment reminder communication log failed:", logError);
    });

    await Payment.updateOne(
      {
        _id: payment._id,
        status: "created",
        remindersStopped: { $ne: true },
        reminderLeaseUntil: payment.reminderLeaseUntil,
      },
      {
        $inc: { reminderCount: 1 },
        $set: {
          reminderNextAt: new Date(
            Date.now() + config.repeatFrequencySeconds * 1000
          ),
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
          nextExecutionAt: new Date(Date.now() + config.repeatFrequencySeconds * 1000),
        },
      }
    );

    console.log(
      `Payment reminder sent for registration ${payment.registrationId}. Next reminder in ${config.repeatFrequencySeconds} seconds.`
    );
    return true;
  } catch (error) {
    console.error("Payment reminder failed:", error);
    const config = await getReminderConfig();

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
          $set: {
            reminderTokenHash: "",
            reminderLeaseUntil: null,
          },
        }
      );
      return true;
    }

    const failureAttempt = (payment.reminderFailureCount ?? 0) + 1;
    const shouldStop =
      config.maxAttempts > 0 && failureAttempt >= config.maxAttempts;

    await CommunicationLog.create({
      automationKey: "payment_reminder",
      paymentId: payment._id,
      registrationId: payment.registrationId,
      studentName: studentNameForLog,
      recipient: recipientForLog,
      channel: "whatsapp",
      templateName: PAYMENT_REMINDER_TEMPLATE,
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
        $inc: { reminderFailureCount: 1 },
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
