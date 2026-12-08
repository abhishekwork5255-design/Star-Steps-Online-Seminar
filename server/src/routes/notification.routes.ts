import { Router } from "express";
import { z } from "zod";
import NotificationSettings from "../models/NotificationSettings.js";
import NotificationLog from "../models/NotificationLog.js";
import { requireAdminKey } from "../middleware/adminKey.middleware.js";

const router = Router();

router.use(requireAdminKey);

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
  whatsappProvider: z.enum(["meta", "aisensy"]).optional(),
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

export default router;
