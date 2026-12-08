import { Router } from "express";
import Registration from "../models/Registration.js";
import NotificationSettings from "../models/NotificationSettings.js";
import NotificationLog from "../models/NotificationLog.js";
import { sendEmail } from "../services/notifications/email.service.js";
import { sendWhatsApp } from "../services/notifications/whatsapp.service.js";
import {
  renderTemplate,
  defaultEmailSubject,
  defaultEmailTemplate,
} from "../services/notifications/template.service.js";

const router = Router();

router.post("/", async (req, res) => {
  try {
    const {
      studentName,
      parentName,
      phone,
      email,
      age,
      grade,
      seminarSlot,
    } = req.body;

    if (!studentName || !phone || !email || !seminarSlot) {
      return res.status(400).json({
        success: false,
        message: "Student name, phone, email and seminar slot are required",
      });
    }

    const registration = await Registration.create({
      studentName,
      parentName,
      phone,
      email,
      age,
      grade,
      seminarSlot,
    });

    // Load notification settings
    let settings = null;

    try {
      settings = await NotificationSettings.findOne();
    } catch (error) {
      console.error("Settings load error:", error);
    }

    const variables = {
      studentName,
      parentName: parentName || "Parent",
      phone,
      email,
      age: age ?? "",
      grade: grade || "",
      seminarSlot,
      registrationDate: new Date().toLocaleDateString("en-IN"),
    };

    // EMAIL NOTIFICATION
    if (settings?.emailEnabled ?? true) {
      const emailSubject = renderTemplate(
        settings?.emailSubject || defaultEmailSubject,
        variables
      );

      const emailHTML = renderTemplate(
        settings?.emailTemplate || defaultEmailTemplate,
        variables
      );

      try {
        await sendEmail({
          to: email,
          subject: emailSubject,
          html: emailHTML,
        });

        await NotificationLog.create({
          registrationId: registration._id,
          studentName,
          recipient: email,
          channel: "email",
          status: "sent",
          message: emailSubject,
          error: "",
        });
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : "Email sending failed";

        console.error("Email notification error:", errorMessage);

        try {
          await NotificationLog.create({
            registrationId: registration._id,
            studentName,
            recipient: email,
            channel: "email",
            status: "failed",
            message: emailSubject,
            error: errorMessage,
          });
        } catch (logError) {
          console.error("Email log save error:", logError);
        }
      }
    }

    // WHATSAPP NOTIFICATION
    if (settings?.whatsappEnabled ?? false) {
      const whatsappTemplate =
        settings?.whatsappTemplate ||
        "Hello {{parentName}}, registration for {{studentName}} is confirmed! Seminar Slot: {{seminarSlot}}. Team Star Steps";

      const renderedWhatsApp = renderTemplate(
        whatsappTemplate,
        variables
      );

      try {
        await sendWhatsApp({
          destination: phone,
          userName: parentName || studentName,
          templateParams: [
            parentName || "Parent",
            studentName,
            seminarSlot,
          ],
        });

        await NotificationLog.create({
          registrationId: registration._id,
          studentName,
          recipient: phone,
          channel: "whatsapp",
          status: "sent",
          message: renderedWhatsApp,
          error: "",
        });
      } catch (error) {
        const errorMessage =
          error instanceof Error
            ? error.message
            : "WhatsApp sending failed";

        console.error("WhatsApp notification error:", errorMessage);

        try {
          await NotificationLog.create({
            registrationId: registration._id,
            studentName,
            recipient: phone,
            channel: "whatsapp",
            status: "failed",
            message: renderedWhatsApp,
            error: errorMessage,
          });
        } catch (logError) {
          console.error("WhatsApp log save error:", logError);
        }
      }
    }

    return res.status(201).json({
      success: true,
      message: "Seminar registration successful",
      registration,
    });
  } catch (error) {
    console.error("Registration error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to complete registration",
    });
  }
});

router.get("/", async (_req, res) => {
  try {
    const registrations = await Registration.find().sort({
      createdAt: -1,
    });

    return res.json({
      success: true,
      count: registrations.length,
      registrations,
    });
  } catch {
    return res.status(500).json({
      success: false,
      message: "Unable to fetch registrations",
    });
  }
});

export default router;
