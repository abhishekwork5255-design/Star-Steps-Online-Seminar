import type { ClientSession, Types } from "mongoose";
import { websiteUrl } from "../../config/env.js";
import Automation from "../../models/Automation.js";
import CommunicationLog from "../../models/CommunicationLog.js";
import NotificationJob, {
  NOTIFICATION_KINDS,
  type INotificationJob,
  type NotificationKind,
} from "../../models/NotificationJob.js";
import NotificationLog from "../../models/NotificationLog.js";
import NotificationSettings from "../../models/NotificationSettings.js";
import Payment from "../../models/Payment.js";
import Registration, { type IRegistration } from "../../models/Registration.js";
import { purgeArtifactsIfRegistrationDeleted } from "../registrations/registration-artifacts.service.js";
import { createScheduler } from "../scheduler.js";
import { paymentRefusal } from "../seminars/seminar.service.js";
import { getRetryPolicy, retryDelayMs } from "./automation-defaults.service.js";
import { PermanentDeliveryError } from "./delivery-error.js";
import { sendEmail } from "./email.service.js";
import { isWhatsAppDryRun, sendMetaWhatsAppTemplate } from "./meta-whatsapp.service.js";
import {
  defaultEmailSubject,
  defaultEmailTemplate,
  renderHtmlTemplate,
  renderTemplate,
} from "./template.service.js";

// Each message is stored before it is sent. A failed one is therefore visible
// to administrators and can be repeated without sending it twice.

const DEFAULT_MAX_ATTEMPTS = 5;
/** Longer than any request below, so an interrupted attempt is free again. */
const CLAIM_MS = 5 * 60 * 1000;
/** Picks up a message whose first attempt never ran because the server stopped. */
const FIRST_ATTEMPT_GRACE_MS = 10 * 60 * 1000;

const AUTOMATION_KEY: Record<NotificationKind, string> = {
  registration_email: "registration_confirmation",
  registration_whatsapp: "registration_whatsapp",
  payment_failed_email: "payment_failed",
  seminar_rescheduled_email: "seminar_rescheduled",
  seminar_rescheduled_whatsapp: "seminar_rescheduled_whatsapp",
  seminar_cancelled_email: "seminar_cancelled",
  seminar_cancelled_whatsapp: "seminar_cancelled_whatsapp",
};

const isWhatsApp = (kind: NotificationKind) => kind.endsWith("_whatsapp");
const NOTICE_KINDS = NOTIFICATION_KINDS.filter((kind) => kind.startsWith("seminar_"));

const isDuplicateKey = (error: unknown) =>
  typeof error === "object" && error !== null && (error as { code?: number }).code === 11000;

/** The messages that the current settings ask for after a registration. */
export const wantedRegistrationMessages = async (): Promise<NotificationKind[]> => {
  try {
    const [settings, email, whatsapp] = await Promise.all([
      NotificationSettings.findOne().lean(),
      Automation.findOne({ key: "registration_confirmation" }).lean(),
      Automation.findOne({ key: "registration_whatsapp" }).lean(),
    ]);
    if (settings?.events?.registrationConfirmation === false) return [];
    return [
      ...((settings?.emailEnabled ?? true) && (email?.active ?? true) ? ["registration_email" as const] : []),
      // Needs an approved template, so it is off until an administrator starts it.
      ...(settings?.whatsappEnabled && whatsapp?.active && !isWhatsAppDryRun() ? ["registration_whatsapp" as const] : []),
    ];
  } catch (error) {
    console.error("Settings load error:", error);
    return ["registration_email"];
  }
};

/** Call inside the booking transaction, so no registration is left without its messages. */
export const queueRegistrationMessages = async (
  registrationId: Types.ObjectId,
  kinds: NotificationKind[],
  session: ClientSession
) => {
  if (!kinds.length) return;
  await NotificationJob.insertMany(
    kinds.map((kind) => ({
      key: `${kind}:${registrationId}`,
      kind,
      registrationId,
      nextAttemptAt: new Date(Date.now() + FIRST_ATTEMPT_GRACE_MS),
    })),
    { session }
  );
};

/**
 * Plans one email per failed order. It waits, because most students try again
 * at once, and is dropped if the registration is paid by then.
 */
export const queuePaymentFailedEmail = async (payment: { _id: Types.ObjectId; registrationId: Types.ObjectId }) => {
  const [settings, automation] = await Promise.all([
    NotificationSettings.findOne().lean(),
    Automation.findOne({ key: "payment_failed" }).lean(),
  ]);
  if (!settings?.events?.paymentFailed || !settings.emailEnabled || automation?.active === false) return;
  await NotificationJob.create({
    key: `payment_failed_email:${payment._id}`,
    kind: "payment_failed_email",
    registrationId: payment.registrationId,
    paymentId: payment._id,
    nextAttemptAt: new Date(Date.now() + (automation?.initialDelaySeconds ?? 600) * 1000),
  }).catch((error) => {
    if (!isDuplicateKey(error)) throw error;
  });
};

const variablesOf = (registration: IRegistration) => ({
  studentId: registration.studentId ?? "",
  trackingId: registration.trackingId ?? "",
  studentName: registration.studentName,
  parentName: registration.parentName || "Parent",
  phone: registration.phone,
  email: registration.email,
  age: registration.age ?? "",
  grade: registration.grade || "",
  seminarName: registration.seminarName,
  seminarDate: registration.seminarDate,
  seminarTime: registration.seminarTime,
  seminarSlot: registration.seminarSlot,
  registrationDate: (registration.createdAt ?? new Date()).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" }),
});

const PAYMENT_FAILED_TEMPLATE = `
<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:24px;color:#222">
  <h2 style="color:#E31E24">Your payment was not completed</h2>
  <p>Dear {{studentName}},</p>
  <p>The payment for <strong>{{seminarName}}</strong> ({{seminarSlot}}) did not go through.</p>
  <p>To try again, open <a href="{{retryUrl}}">{{retryUrl}}</a>, choose the same seminar and enter the same name and email address. You will not be registered twice.</p>
  <p>If money left your account, please do not pay again. Reply to Star Steps with the payment reference from your bank.</p>
  <p>Team Star Steps</p>
</div>`;

const RESCHEDULED_TEMPLATE = `
<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:24px;color:#222">
  <h2 style="color:#1677d2">Your seminar has a new date or time</h2>
  <p>Dear {{studentName}},</p>
  <p>The schedule of <strong>{{seminarName}}</strong> has changed.</p>
  <table style="border-collapse:collapse;width:100%">
    <tr><td style="padding:10px;border:1px solid #ddd"><b>Before</b></td><td style="padding:10px;border:1px solid #ddd"><s>{{previousSchedule}}</s></td></tr>
    <tr><td style="padding:10px;border:1px solid #ddd"><b>New</b></td><td style="padding:10px;border:1px solid #ddd"><strong>{{newSchedule}}</strong></td></tr>
  </table>
  <p>Your registration stays valid for the new date. You do not need to register again. Join with your registered email address at <a href="{{portalUrl}}">{{portalUrl}}</a>.</p>
  <p>Student ID: {{studentId}}</p>
  <p>If the new date does not suit you, please contact Star Steps.</p>
  <p>Team Star Steps</p>
</div>`;

const CANCELLED_TEMPLATE = `
<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:24px;color:#222">
  <h2 style="color:#E31E24">Your seminar was cancelled</h2>
  <p>Dear {{studentName}},</p>
  <p>We are sorry: <strong>{{seminarName}}</strong> on {{previousSchedule}} has been <strong>cancelled</strong> and will not take place.</p>
  <p>{{reason}}</p>
  <p>{{nextSteps}}</p>
  <p>Other seminars are listed at <a href="{{websiteUrl}}">{{websiteUrl}}</a>.</p>
  <p>Team Star Steps</p>
</div>`;

interface Message {
  recipient: string;
  templateName: string;
  text: string;
  send: () => Promise<{ providerMessageId?: string }>;
}

/** Builds the message from the current registration, which may have been rescheduled. */
const composeMessage = async (
  kind: NotificationKind,
  registration: IRegistration,
  { key: idempotencyKey, notice }: Partial<Pick<INotificationJob, "key" | "notice">> = {}
): Promise<Message> => {
  const variables = {
    ...variablesOf(registration),
    ...(kind.startsWith("seminar_")
      ? { previousSchedule: notice?.previousSchedule ?? "", newSchedule: notice?.newSchedule ?? "", reason: notice?.reason ?? "" }
      : {}),
  };

  if (isWhatsApp(kind)) {
    const automation = await Automation.findOne({ key: AUTOMATION_KEY[kind] }).lean();
    const templateName = automation?.templateName || (kind === "registration_whatsapp" ? "starsteps_registration_success" : "");
    if (!templateName) throw new PermanentDeliveryError("No WhatsApp template is set for this automation");
    // Meta rejects empty values, and line breaks are not allowed in a parameter.
    const bodyParameters = (automation?.variableMappings ?? []).map(({ source }) => {
      const name = source.replace(/^(registration|notice)\./, "");
      if (!Object.hasOwn(variables, name)) {
        throw new PermanentDeliveryError(`Unknown template variable "${source}" in the automation`);
      }
      return String(variables[name as keyof typeof variables]).replace(/\s+/g, " ").trim() || "-";
    });
    return {
      recipient: registration.phone,
      templateName,
      text: `Template ${templateName}`,
      send: () => sendMetaWhatsAppTemplate({
        destination: registration.phone,
        templateName,
        languageCode: automation?.templateLanguage || "en",
        bodyParameters,
      }),
    };
  }

  let subject = "Payment not completed - Star Steps";
  let html = renderHtmlTemplate(PAYMENT_FAILED_TEMPLATE, { ...variables, retryUrl: `${websiteUrl()}/#register` });
  if (kind === "registration_email") {
    const settings = await NotificationSettings.findOne().lean();
    subject = renderTemplate(settings?.emailSubject || defaultEmailSubject, variables);
    html = renderHtmlTemplate(settings?.emailTemplate || defaultEmailTemplate, variables);
  } else if (kind === "seminar_rescheduled_email") {
    subject = `New date: ${registration.seminarName} - Star Steps`;
    html = renderHtmlTemplate(RESCHEDULED_TEMPLATE, { ...variables, portalUrl: `${websiteUrl()}/seminar/access` });
  } else if (kind === "seminar_cancelled_email") {
    const paid = await Payment.exists({ registrationId: registration._id, status: "paid", refundStatus: { $ne: "refunded" } });
    subject = `Cancelled: ${registration.seminarName} - Star Steps`;
    html = renderHtmlTemplate(CANCELLED_TEMPLATE, {
      ...variables,
      reason: notice?.reason ? `Reason: ${notice.reason}` : "",
      nextSteps: paid
        ? "We have your payment on record. Star Steps will contact you about it. Please do not pay again."
        : "You do not need to do anything. Please do not pay for this seminar any more.",
      websiteUrl: websiteUrl(),
    });
  }
  return {
    recipient: registration.email,
    templateName: kind === "registration_email" ? "Registration Confirmed - Star Steps" : subject,
    text: subject,
    send: async () => {
      await sendEmail({ to: registration.email, subject, html, idempotencyKey });
      return {};
    },
  };
};

const record = async (
  kind: NotificationKind,
  registration: IRegistration,
  message: Pick<Message, "recipient" | "templateName" | "text">,
  result: {
    attempt: number; error?: string; providerMessageId?: string; manual?: boolean;
    paymentId?: Types.ObjectId | null; jobId?: unknown;
  }
) => {
  const channel = isWhatsApp(kind) ? "whatsapp" as const : "email" as const;
  const failed = result.error !== undefined;
  try {
    await NotificationLog.create({
      registrationId: registration._id,
      studentName: registration.studentName,
      recipient: message.recipient,
      channel,
      status: failed ? "failed" : "sent",
      message: message.text,
      error: result.error ?? "",
    });
    await CommunicationLog.create({
      automationKey: AUTOMATION_KEY[kind],
      registrationId: registration._id,
      ...(result.paymentId ? { paymentId: result.paymentId } : {}),
      ...(result.jobId ? { jobId: result.jobId as Types.ObjectId } : {}),
      studentName: registration.studentName,
      recipient: message.recipient,
      channel,
      templateName: message.templateName,
      status: failed ? "failed" : channel === "whatsapp" ? "submitted" : "sent",
      providerMessageId: result.providerMessageId ?? "",
      attempt: result.attempt,
      message: message.text,
      error: result.error ?? "",
      ...(result.manual ? { manual: true, actor: "admin" } : {}),
    });
    await Automation.updateOne(
      { key: AUTOMATION_KEY[kind] },
      { $inc: failed ? { failureCount: 1 } : { successCount: 1 }, $set: { lastExecutionAt: new Date() } }
    );
  } catch (error) {
    console.error("Notification log save error:", error);
  }
  // An admin may have deleted this registration while the message was sending.
  await purgeArtifactsIfRegistrationDeleted(registration._id as Types.ObjectId).catch((error) =>
    console.error("Late notification log cleanup failed:", error)
  );
};

/** Why this message should no longer be sent, or null. */
const obsoleteReason = async (job: INotificationJob, registration: IRegistration | null) => {
  if (!registration) return "Registration deleted";
  if (job.kind.startsWith("seminar_cancelled")) {
    return registration.status === "cancelled" ? null : "Registration is active again";
  }
  if (registration.status === "cancelled") return "Registration cancelled";
  if (registration.status === "expired" && job.kind !== "payment_failed_email") return "Seat released";
  if (job.kind.startsWith("seminar_rescheduled")) {
    if (registration.seminarSlot !== job.notice?.newSchedule) return "Rescheduled again";
    return registration.seminarStartsAt && registration.seminarStartsAt <= new Date() ? "The seminar has started" : null;
  }
  if (job.kind !== "payment_failed_email") return null;
  if (await Payment.exists({ registrationId: registration._id, status: "paid" })) return "Paid meanwhile";
  if (await Payment.exists({ registrationId: registration._id, status: "created" })) return "A newer payment attempt is open";
  return paymentRefusal(registration);
};

const deliver = async (job: INotificationJob): Promise<void> => {
  const update = (change: Partial<INotificationJob>) =>
    NotificationJob.updateOne({ _id: job._id, status: "pending" }, { $set: change });

  const registration = await Registration.findById(job.registrationId);
  const obsolete = await obsoleteReason(job, registration);
  if (obsolete || !registration) {
    await update({ status: "closed", nextAttemptAt: null, lastError: obsolete ?? "" });
    return;
  }

  const { maxAttempts, retryIntervalSeconds } = await getRetryPolicy(AUTOMATION_KEY[job.kind], DEFAULT_MAX_ATTEMPTS);
  let message: Message | undefined;
  try {
    message = await composeMessage(job.kind, registration, job);
    const { providerMessageId } = await message.send();
    await update({ status: "sent", nextAttemptAt: null, lastError: "" });
    await record(job.kind, registration, message, {
      attempt: job.attempts, providerMessageId, paymentId: job.paymentId, jobId: job._id,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Sending failed";
    console.error(`Notification ${job.key} failed:`, reason);
    const finished = error instanceof PermanentDeliveryError || job.attempts >= maxAttempts;
    await update({
      status: finished ? "needs_review" : "pending",
      nextAttemptAt: finished ? null : new Date(Date.now() + retryDelayMs(job.attempts, retryIntervalSeconds)),
      lastError: reason.slice(0, 1000),
    });
    await record(job.kind, registration, message ?? {
      recipient: isWhatsApp(job.kind) ? registration.phone : registration.email,
      templateName: AUTOMATION_KEY[job.kind],
      text: "Message could not be prepared",
    }, { attempt: job.attempts, error: reason, paymentId: job.paymentId, jobId: job._id });
  }
};

/** Counted before sending, so a crash cannot cause endless attempts. */
const claim = (filter: Record<string, unknown>) =>
  NotificationJob.findOneAndUpdate(
    { status: "pending", ...filter },
    { $set: { nextAttemptAt: new Date(Date.now() + CLAIM_MS) }, $inc: { attempts: 1 } },
    { returnDocument: "after", sort: { nextAttemptAt: 1 } }
  );

/** First attempt, directly after the registration was saved. Never throws. */
export const sendRegistrationMessages = async (registrationId: Types.ObjectId) => {
  try {
    for (;;) {
      const job = await claim({
        registrationId, attempts: 0, kind: { $in: ["registration_email", "registration_whatsapp"] },
      });
      if (!job) return;
      await deliver(job);
    }
  } catch (error) {
    console.error("Registration message delivery failed:", error);
  }
};

/** Resend accepts only a few requests per second. */
const NOTICE_PAUSE_MS = 600;
let stopping = false;
const noticeRuns = new Set<Promise<void>>();

/** Informs the students of a changed seminar, one after the other. */
const deliverSeminarNotices = async (seminarId: Types.ObjectId) => {
  for (let first = true; !stopping; first = false) {
    const job = await claim({ seminarId, attempts: 0, kind: { $in: NOTICE_KINDS } });
    if (!job) return;
    if (!first) await new Promise((resolve) => setTimeout(resolve, NOTICE_PAUSE_MS));
    await deliver(job);
  }
};

/** Continues in the background, so that the administrator does not wait for up to 100 messages. */
export const startSeminarNotices = (seminarId: Types.ObjectId) => {
  const run = deliverSeminarNotices(seminarId)
    .catch((error) => console.error("Seminar notice delivery failed:", error))
    .finally(() => noticeRuns.delete(run));
  noticeRuns.add(run);
  return run;
};

/** Finishes the current message. The others stay stored and are listed as waiting. */
export const stopSeminarNotices = async () => {
  stopping = true;
  await Promise.all(noticeRuns);
};

/** Handles one due message. Returns false when none is due. */
export const processDueNotification = async (): Promise<boolean> => {
  // A paused automation holds its messages without using up attempts.
  const paused = await Automation.find({ key: { $in: Object.values(AUTOMATION_KEY) }, active: false }).distinct("key");
  const kinds = (Object.keys(AUTOMATION_KEY) as NotificationKind[]).filter(
    (kind) => !paused.includes(AUTOMATION_KEY[kind]) && !(isWhatsApp(kind) && isWhatsAppDryRun())
  );
  const job = await claim({ kind: { $in: kinds }, nextAttemptAt: { $ne: null, $lte: new Date() } });
  if (!job) return false;
  await deliver(job);
  return true;
};

/** Failed, or planned but never tried because the server stopped. */
const failedFilter = () => ({
  $or: [
    { status: "needs_review" as const },
    { status: "pending" as const, lastError: { $ne: "" } },
    { status: "pending" as const, kind: { $in: NOTICE_KINDS }, nextAttemptAt: { $lte: new Date() } },
  ],
});

export const listFailedNotifications = async () => {
  const failed = failedFilter();
  const [total, jobs] = await Promise.all([
    NotificationJob.countDocuments(failed),
    NotificationJob.find(failed)
      .select("kind status attempts nextAttemptAt lastError createdAt registrationId seminarId")
      .populate("registrationId", "studentName email phone")
      .sort({ createdAt: -1 }).limit(100).lean(),
  ]);
  return { total, jobs };
};

/** An administrator's request to try again now. Returns the new status, or null if it is not waiting. */
export const retryNotification = async (id: string) => {
  const job = await NotificationJob.findOneAndUpdate(
    { _id: id, ...failedFilter() },
    {
      $set: { status: "pending", attempts: 1, nextAttemptAt: new Date(Date.now() + CLAIM_MS), lastError: "" },
      $inc: { manualRetryCount: 1 },
    },
    { returnDocument: "after" }
  );
  if (!job) return null;
  await deliver(job);
  return NotificationJob.findById(job._id).select("status lastError").lean();
};

export const dismissNotification = async (id: string) =>
  (await NotificationJob.updateOne(
    { _id: id, ...failedFilter() },
    { $set: { status: "closed", nextAttemptAt: null } }
  )).modifiedCount > 0;

/** Sends a registration message again, although it may have arrived before. */
export const resendRegistrationMessage = async (
  kind: "registration_email" | "registration_whatsapp",
  registration: IRegistration
) => {
  const message = await composeMessage(kind, registration);
  try {
    const { providerMessageId } = await message.send();
    await record(kind, registration, message, { attempt: 1, providerMessageId, manual: true });
  } catch (error) {
    await record(kind, registration, message, {
      attempt: 1, manual: true, error: error instanceof Error ? error.message : "Sending failed",
    });
    throw error;
  }
  // An earlier failure of the same message is settled.
  await NotificationJob.updateOne(
    { registrationId: registration._id, kind, ...failedFilter() },
    { $set: { status: "sent", nextAttemptAt: null, lastError: "" } }
  );
};

export const isNotificationRetryEnabled = () =>
  process.env.ENABLE_NOTIFICATION_RETRY_SCHEDULER === "true";

export const notificationRetryScheduler =
  createScheduler("Notification retry scheduler", processDueNotification);
