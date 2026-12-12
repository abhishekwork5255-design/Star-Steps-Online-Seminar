import crypto from "crypto";
import Payment from "../../models/Payment.js";
import Registration from "../../models/Registration.js";
import { sendMetaWhatsAppTemplate } from "./meta-whatsapp.service.js";

const CHECK_INTERVAL_MS = 30 * 1000;
const REMINDER_INTERVAL_MS = 60 * 60 * 1000;
const RETRY_INTERVAL_MS = 5 * 60 * 1000;
const LEASE_DURATION_MS = 2 * 60 * 1000;

let schedulerStarted = false;
let processing = false;

const processDueReminder = async () => {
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

  try {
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

    await sendMetaWhatsAppTemplate({
      destination: registration.phone,
      templateName: "starsteps_payment_reminder_2",
      languageCode: "en",
      bodyParameters: [registration.studentName],
      button: {
        index: 0,
        suffix: `pay/${token}`,
      },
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
          reminderNextAt: new Date(Date.now() + REMINDER_INTERVAL_MS),
          reminderLeaseUntil: null,
        },
      }
    );

    console.log(
      `Payment reminder sent for registration ${payment.registrationId}. Next reminder scheduled in 1 hour.`
    );
    return true;
  } catch (error) {
    console.error("Payment reminder failed:", error);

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
          reminderNextAt: new Date(Date.now() + RETRY_INTERVAL_MS),
          reminderLeaseUntil: null,
        },
      }
    );
    return true;
  }
};

const processReminders = async () => {
  if (processing) return;
  processing = true;

  try {
    // Process a small batch on each polling cycle.
    for (let i = 0; i < 10; i++) {
      const processed = await processDueReminder();
      if (!processed) break;
    }
  } catch (error) {
    console.error("Payment reminder scheduler error:", error);
  } finally {
    processing = false;
  }
};

export const startPaymentReminderScheduler = () => {
  if (schedulerStarted) return;

  schedulerStarted = true;
  console.log("Payment reminder scheduler started.");

  void processReminders();
  setInterval(() => {
    void processReminders();
  }, CHECK_INTERVAL_MS);
};
