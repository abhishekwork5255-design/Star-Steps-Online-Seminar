import { Router } from "express";
import type { Types } from "mongoose";
import { z } from "zod";
import NotificationSettings from "../models/NotificationSettings.js";
import NotificationLog from "../models/NotificationLog.js";
import { currentAdmin, requireAdminSession, requirePermission } from "../middleware/adminAuth.middleware.js";
import { actorLabel, recordAudit } from "../services/admin/audit.service.js";
import { requireAllowedAdminOrigin } from "../middleware/adminOrigin.middleware.js";
import Automation from "../models/Automation.js";
import AutomationAudit from "../models/AutomationAudit.js";
import CommunicationLog from "../models/CommunicationLog.js";
import Registration, { type IRegistration } from "../models/Registration.js";
import { seedAutomations } from "../services/notifications/automation-defaults.service.js";
import {
  dismissNotification,
  isNotificationRetryEnabled,
  listFailedNotifications,
  resendRegistrationMessage,
  retryNotification,
} from "../services/notifications/notification-job.service.js";
import {
  MIN_REMINDER_REPEAT_SECONDS,
  sendPaymentReminderNow,
} from "../services/notifications/payment-reminder.service.js";
import { isWhatsAppDryRun } from "../services/notifications/meta-whatsapp.service.js";

const router = Router();

router.use(requireAdminSession);
router.use(requireAllowedAdminOrigin);
const mayRead = requirePermission("messages", "settings");
const maySend = requirePermission("messages");
const mayConfigure = requirePermission("settings");

const automationSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(1000).optional(),
  trigger: z.string().trim().min(1).max(120).optional(),
  studentStage: z.string().trim().min(1).max(120).optional(),
  channel: z.enum(["email", "whatsapp"]).optional(),
  templateName: z.string().trim().max(200).optional(),
  templateLanguage: z.string().trim().max(20).optional(),
  variableMappings: z.array(z.object({
    name: z.string().trim().min(1).max(100),
    source: z.string().trim().min(1).max(100),
  })).optional(),
  initialDelaySeconds: z.number().int().min(0).max(31536000).optional(),
  repeatFrequencySeconds: z.number().int().min(0).max(31536000).optional(),
  maxAttempts: z.number().int().min(0).max(100000).optional(),
  retryIntervalSeconds: z.number().int().min(0).max(31536000).optional(),
  active: z.boolean().optional(),
  stopConditions: z.array(z.string().trim().min(1).max(100)).optional(),
}).strict();

const eventsSchema = z.object({
  registrationConfirmation: z.boolean().optional(),
  adminNewRegistration: z.boolean().optional(),
  paymentPending: z.boolean().optional(),
  paymentSuccess: z.boolean().optional(),
  paymentFailed: z.boolean().optional(),
  paymentReceipt: z.boolean().optional(),
  interviewerAssigned: z.boolean().optional(),
  seminarReminder24h: z.boolean().optional(),
  seminarReminder1h: z.boolean().optional(),
  seminarStarting: z.boolean().optional(),
  seminarCompleted: z.boolean().optional(),
  feedbackRequest: z.boolean().optional(),
  followUp: z.boolean().optional(),
}).strict();

const settingsSchema = z.object({
  emailEnabled: z.boolean().optional(),
  whatsappEnabled: z.boolean().optional(),
  emailSubject: z.string().max(200).optional(),
  emailTemplate: z.string().max(10000).optional(),
  whatsappTemplate: z.string().max(10000).optional(),
  events: eventsSchema.optional(),
}).strict();

// GET notification settings
router.get("/settings", mayRead, async (_req, res) => {
  try {
    let settings = await NotificationSettings.findOne();

    if (!settings) {
      settings = await NotificationSettings.create({});
    }

    res.json({ success: true, settings });
  } catch (error) {
    console.error("Load notification settings error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load settings",
    });
  }
});

// UPDATE notification settings
router.put("/settings", mayConfigure, async (req, res) => {
  try {
    const validation = settingsSchema.safeParse(req.body);

    if (!validation.success) {
      return res.status(400).json({
        success: false,
        message: "Invalid notification settings",
        errors: validation.error.issues,
      });
    }

    const updates = validation.data;

    let settings = await NotificationSettings.findOne();

    if (!settings) {
      settings = await NotificationSettings.create({});
    }

    const { events, ...generalUpdates } = updates;

    Object.entries(generalUpdates).forEach(([key, value]) => {
      settings.set(key, value);
    });

    if (events) {
      settings.set("events", {
        ...(settings.get("events") ?? {}),
        ...events,
      });
    }

    await settings.save();
    await recordAudit(currentAdmin(res), {
      action: "notifications.settings_changed",
      metadata: {
        fields: Object.keys(generalUpdates), events,
        emailEnabled: settings.emailEnabled, whatsappEnabled: settings.whatsappEnabled,
      },
    });

    res.json({
      success: true,
      message: "Notification settings updated successfully",
      settings,
    });
  } catch (error) {
    console.error("Update notification settings error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to update settings",
    });
  }
});

// GET notification logs
router.get("/logs", mayRead, async (_req, res) => {
  try {
    const logs = await NotificationLog.find()
      .sort({ createdAt: -1 })
      .limit(100);

    res.json({ success: true, logs });
  } catch (error) {
    console.error("Load notification logs error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load logs",
    });
  }
});

router.get("/automations", mayRead, async (_req, res) => {
  try {
    await seedAutomations();
    const automations = await Automation.find().sort({ key: 1 });
    res.json({ success: true, automations });
  } catch (error) {
    console.error("Load automations error:", error);
    res.status(500).json({ success: false, message: "Failed to load automations" });
  }
});

router.post("/automations/:key/preview", mayConfigure, async (req, res) => {
  const validation = automationSchema.safeParse(req.body);
  if (!validation.success) {
    return res.status(400).json({
      success: false,
      message: "Invalid automation preview",
      errors: validation.error.issues,
    });
  }
  res.json({
    success: true,
    preview: {
      ...validation.data,
      note: "Preview only; no message will be sent.",
    },
  });
});

router.put("/automations/:key", mayConfigure, async (req, res) => {
  try {
    await seedAutomations();
    const validation = automationSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({
        success: false,
        message: "Invalid automation settings",
        errors: validation.error.issues,
      });
    }

    if (
      req.params.key === "payment_reminder" &&
      (validation.data.repeatFrequencySeconds ?? MIN_REMINDER_REPEAT_SECONDS) < MIN_REMINDER_REPEAT_SECONDS
    ) {
      return res.status(400).json({
        success: false,
        message: `Payment reminders must be at least ${MIN_REMINDER_REPEAT_SECONDS} seconds apart`,
      });
    }

    const automation = await Automation.findOne({ key: req.params.key });
    if (!automation) {
      return res.status(404).json({ success: false, message: "Automation not found" });
    }

    const before = automation.toObject();
    Object.entries(validation.data).forEach(([key, value]) => {
      automation.set(key, value);
    });
    automation.updatedBy = actorLabel(currentAdmin(res));
    await automation.save();

    await AutomationAudit.create({
      automationKey: automation.key,
      action: "update",
      actor: actorLabel(currentAdmin(res)),
      before: before as unknown as Record<string, unknown>,
      after: automation.toObject() as unknown as Record<string, unknown>,
    });
    await recordAudit(currentAdmin(res), {
      action: "automation.updated", targetType: "automation", targetId: automation.key, metadata: { fields: Object.keys(validation.data) },
    });

    res.json({ success: true, automation });
  } catch (error) {
    console.error("Update automation error:", error);
    res.status(500).json({ success: false, message: "Failed to update automation" });
  }
});

router.post("/automations/:key/:action", mayConfigure, async (req, res) => {
  try {
    await seedAutomations();
    const action = req.params.action;
    if (!["pause", "resume"].includes(action)) {
      return res.status(400).json({ success: false, message: "Invalid automation action" });
    }
    const automation = await Automation.findOne({ key: req.params.key });
    if (!automation) {
      return res.status(404).json({ success: false, message: "Automation not found" });
    }
    const before = automation.toObject();
    automation.active = action === "resume";
    automation.updatedBy = actorLabel(currentAdmin(res));
    await automation.save();
    await AutomationAudit.create({
      automationKey: automation.key,
      action: action as "pause" | "resume",
      actor: actorLabel(currentAdmin(res)),
      before: before as unknown as Record<string, unknown>,
      after: automation.toObject() as unknown as Record<string, unknown>,
    });
    await recordAudit(currentAdmin(res), {
      action: action === "resume" ? "automation.resumed" : "automation.paused", targetType: "automation", targetId: automation.key,
    });
    res.json({ success: true, automation });
  } catch (error) {
    console.error("Automation action error:", error);
    res.status(500).json({ success: false, message: "Failed to change automation" });
  }
});

const isId = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{24}$/i.test(value);

/** Sends one message by hand. Returns why nothing was sent, or null. */
const sendByHand = async (key: string, registration: IRegistration): Promise<string | null> => {
  switch (key) {
    case "registration_confirmation":
      await resendRegistrationMessage("registration_email", registration);
      return null;
    case "registration_whatsapp":
      if (isWhatsAppDryRun()) return "WhatsApp is in dry-run mode, so nothing was sent.";
      await resendRegistrationMessage("registration_whatsapp", registration);
      return null;
    case "payment_reminder":
      return sendPaymentReminderNow(registration._id as Types.ObjectId);
    default:
      return "Send receipts from the Payments tab. Other messages cannot be sent by hand.";
  }
};

router.post("/automations/:key/send/:registrationId", maySend, async (req, res) => {
  try {
    await seedAutomations();
    const { key, registrationId } = req.params;
    if (!isId(registrationId)) {
      return res.status(400).json({ success: false, message: "Invalid registration ID" });
    }
    if (!(await Automation.exists({ key }))) {
      return res.status(404).json({ success: false, message: "Automation not found" });
    }
    const registration = await Registration.findById(registrationId);
    if (!registration) {
      return res.status(404).json({ success: false, message: "Registration not found" });
    }
    if (registration.status === "cancelled") {
      return res.status(409).json({ success: false, message: "This registration has been cancelled" });
    }
    if (registration.status === "expired") {
      return res.status(409).json({ success: false, message: "The seat of this registration was released" });
    }

    const refusal = await sendByHand(key, registration);
    if (refusal) return res.status(409).json({ success: false, message: refusal });

    await AutomationAudit.create({
      automationKey: key,
      action: "manual-send",
      actor: actorLabel(currentAdmin(res)),
      after: { registrationId: String(registration._id) },
    });
    await recordAudit(currentAdmin(res), {
      action: "message.sent_by_hand", targetType: "registration", targetId: registration._id, metadata: { automation: key },
    });
    return res.json({ success: true, message: "Manual send completed" });
  } catch (error) {
    console.error("Manual send failed:", error);
    return res.status(502).json({
      success: false,
      message: error instanceof Error ? error.message : "Manual send failed",
    });
  }
});

// Messages that failed and were not delivered since
router.get("/failed", maySend, async (_req, res) => {
  try {
    return res.json({
      success: true,
      automaticRetries: isNotificationRetryEnabled(),
      ...(await listFailedNotifications()),
    });
  } catch (error) {
    console.error("Load failed notifications error:", error);
    return res.status(500).json({ success: false, message: "Unable to load failed messages" });
  }
});

router.post("/failed/:id/retry", maySend, async (req, res) => {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid message ID" });
    const result = await retryNotification(req.params.id);
    if (!result) {
      return res.status(404).json({ success: false, message: "This message has already been handled." });
    }
    if (result.status === "sent") return res.json({ success: true, message: "Message sent." });
    return res.status(result.status === "closed" ? 409 : 502).json({
      success: false,
      message: `Message not sent: ${result.lastError || "unknown reason"}`,
    });
  } catch (error) {
    console.error("Retry notification error:", error);
    return res.status(500).json({ success: false, message: "Unable to send the message" });
  }
});

router.post("/failed/:id/dismiss", maySend, async (req, res) => {
  try {
    if (!isId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid message ID" });
    if (!(await dismissNotification(req.params.id))) {
      return res.status(404).json({ success: false, message: "This message has already been handled." });
    }
    return res.json({ success: true });
  } catch (error) {
    console.error("Dismiss notification error:", error);
    return res.status(500).json({ success: false, message: "Unable to update the message" });
  }
});

router.get("/communication", maySend, async (req, res) => {
  try {
    const channel = req.query.channel;
    const status = req.query.status;
    const filter: Record<string, unknown> = {};
    if (channel === "email" || channel === "whatsapp") filter.channel = channel;
    if (typeof status === "string" && status) filter.status = status;
    const logs = await CommunicationLog.find(filter).sort({ createdAt: -1 }).limit(200);
    res.json({ success: true, logs });
  } catch (error) {
    console.error("Load communication history error:", error);
    res.status(500).json({ success: false, message: "Failed to load communication history" });
  }
});

router.get("/automations/:key/audit", mayRead, async (req, res) => {
  try {
    const audit = await AutomationAudit.find({ automationKey: req.params.key })
      .sort({ createdAt: -1 })
      .limit(100);
    res.json({ success: true, audit });
  } catch (error) {
    console.error("Load automation audit error:", error);
    res.status(500).json({ success: false, message: "Failed to load automation audit" });
  }
});

export default router;
