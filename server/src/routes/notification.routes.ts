import { Router } from "express";
import { z } from "zod";
import NotificationSettings from "../models/NotificationSettings.js";
import NotificationLog from "../models/NotificationLog.js";
import { requireAdminSession } from "../middleware/adminAuth.middleware.js";
import { requireAllowedAdminOrigin } from "../middleware/adminOrigin.middleware.js";
import Automation from "../models/Automation.js";
import AutomationAudit from "../models/AutomationAudit.js";
import CommunicationLog from "../models/CommunicationLog.js";
import Registration from "../models/Registration.js";
import { purgeArtifactsIfRegistrationDeleted } from "../services/registrations/registration-artifacts.service.js";
import { sendEmail } from "../services/notifications/email.service.js";
import { sendMetaWhatsAppTemplate } from "../services/notifications/meta-whatsapp.service.js";

const router = Router();

router.use(requireAdminSession);
router.use(requireAllowedAdminOrigin);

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
router.get("/settings", async (_req, res) => {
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
router.put("/settings", async (req, res) => {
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
router.get("/logs", async (_req, res) => {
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

async function seedAutomations() {
  const defaults = [
    {
      key: "registration_confirmation",
      name: "Registration confirmation",
      description: "Email sent immediately after a registration is created.",
      trigger: "registration.created",
      studentStage: "Registration Completed",
      channel: "email",
      templateName: "Registration Confirmed - Star Steps",
      templateLanguage: "en",
      variableMappings: [
        { name: "studentName", source: "registration.studentName" },
        { name: "studentId", source: "registration.studentId" },
        { name: "seminarSlot", source: "registration.seminarSlot" },
      ],
      initialDelaySeconds: 0,
      repeatFrequencySeconds: 0,
      maxAttempts: 1,
      retryIntervalSeconds: 0,
      active: true,
      stopConditions: ["registration.cancelled", "student.archived"],
    },
    {
      key: "payment_reminder",
      name: "Payment reminder",
      description: "Meta WhatsApp reminder with a single-use payment resume link.",
      trigger: "payment.created",
      studentStage: "Payment Pending",
      channel: "whatsapp",
      templateName: "starsteps_payment_reminder_2",
      templateLanguage: "en",
      variableMappings: [
        { name: "studentName", source: "registration.studentName" },
        { name: "paymentResumeUrl", source: "payment.secureResumeUrl" },
      ],
      initialDelaySeconds: 300,
      repeatFrequencySeconds: 21600,
      maxAttempts: 5,
      retryIntervalSeconds: 300,
      active: true,
      stopConditions: ["payment.paid", "registration.cancelled", "student.archived", "payment.replaced"],
    },
    {
      key: "payment_success_receipt",
      name: "Payment success receipt",
      description: "Email and WhatsApp receipt delivery after payment verification.",
      trigger: "payment.paid",
      studentStage: "Payment Successful",
      channel: "whatsapp",
      templateName: "starsteps_payment_success",
      templateLanguage: "en",
      variableMappings: [
        { name: "studentName", source: "registration.studentName" },
        { name: "seminarName", source: "registration.seminarName" },
      ],
      initialDelaySeconds: 0,
      repeatFrequencySeconds: 0,
      maxAttempts: 1,
      retryIntervalSeconds: 300,
      active: true,
      stopConditions: ["receipt.sent"],
    },
  ];

  for (const automation of defaults) {
    await Automation.updateOne(
      { key: automation.key },
      { $setOnInsert: automation },
      { upsert: true }
    );
  }

  // Migrate only the previous built-in defaults.
  // Preserve administrator-customized timing values.
  await Automation.updateOne(
    {
      key: "payment_reminder",
      initialDelaySeconds: 120,
      repeatFrequencySeconds: 10800,
    },
    {
      $set: {
        initialDelaySeconds: 300,
        repeatFrequencySeconds: 21600,
      },
    }
  );

  // Migrate the older one-hour repeat default as well.
  await Automation.updateOne(
    {
      key: "payment_reminder",
      initialDelaySeconds: 120,
      repeatFrequencySeconds: 3600,
    },
    {
      $set: {
        initialDelaySeconds: 300,
        repeatFrequencySeconds: 21600,
      },
    }
  );

  // Migrate only the previous unlimited built-in failure limit.
  // Preserve administrator-customized values and active status.
  await Automation.updateOne(
    { key: "payment_reminder", maxAttempts: 0 },
    { $set: { maxAttempts: 5 } }
  );
}

router.get("/automations", async (_req, res) => {
  try {
    await seedAutomations();
    const automations = await Automation.find().sort({ key: 1 });
    res.json({ success: true, automations });
  } catch (error) {
    console.error("Load automations error:", error);
    res.status(500).json({ success: false, message: "Failed to load automations" });
  }
});

router.post("/automations/:key/preview", async (req, res) => {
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

router.put("/automations/:key", async (req, res) => {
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

    const automation = await Automation.findOne({ key: req.params.key });
    if (!automation) {
      return res.status(404).json({ success: false, message: "Automation not found" });
    }

    const before = automation.toObject();
    Object.entries(validation.data).forEach(([key, value]) => {
      automation.set(key, value);
    });
    automation.updatedBy = "admin";
    await automation.save();

    await AutomationAudit.create({
      automationKey: automation.key,
      action: "update",
      actor: "admin",
      before: before as unknown as Record<string, unknown>,
      after: automation.toObject() as unknown as Record<string, unknown>,
    });

    res.json({ success: true, automation });
  } catch (error) {
    console.error("Update automation error:", error);
    res.status(500).json({ success: false, message: "Failed to update automation" });
  }
});

router.post("/automations/:key/:action", async (req, res) => {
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
    automation.updatedBy = "admin";
    await automation.save();
    await AutomationAudit.create({
      automationKey: automation.key,
      action: action as "pause" | "resume",
      actor: "admin",
      before: before as unknown as Record<string, unknown>,
      after: automation.toObject() as unknown as Record<string, unknown>,
    });
    res.json({ success: true, automation });
  } catch (error) {
    console.error("Automation action error:", error);
    res.status(500).json({ success: false, message: "Failed to change automation" });
  }
});

router.post("/automations/:key/send/:registrationId", async (req, res) => {
  try {
    await seedAutomations();
    const automation = await Automation.findOne({ key: req.params.key });
    if (!automation) {
      return res.status(404).json({ success: false, message: "Automation not found" });
    }
    const registration = await Registration.findById(req.params.registrationId);
    if (!registration) {
      return res.status(404).json({ success: false, message: "Registration not found" });
    }

    let whatsappRecipient = registration.phone;
    let providerMessageId: string | undefined;

    if (automation.channel === "email") {
      await sendEmail({
        to: registration.email,
        subject: automation.templateName || "Star Steps Notification",
        html: `<p>Hello ${registration.parentName || "Student"},</p><p>Student: ${registration.studentName}</p><p>Seminar: ${registration.seminarSlot}</p>`,
      });
    } else {
      const whatsappResult = await sendMetaWhatsAppTemplate({
        destination: registration.phone,
        templateName: automation.templateName || "starsteps_payment_reminder_2",
        languageCode: automation.templateLanguage || "en",
        bodyParameters: [registration.studentName],
      });
      providerMessageId = whatsappResult.providerMessageId;
      whatsappRecipient = whatsappResult.destination || registration.phone;
    }

    await CommunicationLog.create({
      automationKey: automation.key,
      registrationId: registration._id,
      studentName: registration.studentName,
      recipient: automation.channel === "email" ? registration.email : whatsappRecipient,
      channel: automation.channel,
      templateName: automation.templateName,
      status: automation.channel === "whatsapp" ? "submitted" : "sent",
      providerMessageId: automation.channel === "whatsapp" ? providerMessageId : undefined,
      attempt: 1,
      manual: true,
      actor: "admin",
      message: "Manual resend completed",
    });
    // An admin may have deleted this registration while the message was sending.
    await purgeArtifactsIfRegistrationDeleted(registration._id).catch((cleanupError) =>
      console.error("Late manual-send log cleanup failed:", cleanupError)
    );
    await AutomationAudit.create({
      automationKey: automation.key,
      action: "manual-send",
      actor: "admin",
      after: { registrationId: String(registration._id) },
    });

    res.json({ success: true, message: "Manual send completed" });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "Manual send failed";
    await CommunicationLog.create({
      automationKey: req.params.key,
      studentName: "Unknown",
      recipient: "Unknown",
      channel: "email",
      templateName: req.params.key,
      status: "failed",
      attempt: 1,
      manual: true,
      actor: "admin",
      error: errorMessage,
    }).catch(() => undefined);
    res.status(500).json({ success: false, message: errorMessage });
  }
});

router.get("/communication", async (req, res) => {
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

router.get("/automations/:key/audit", async (req, res) => {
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
