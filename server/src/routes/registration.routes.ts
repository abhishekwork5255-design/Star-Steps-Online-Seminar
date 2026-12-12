import { Router } from "express";
import Registration from "../models/Registration.js";
import { getOrCreateStudent } from "../services/students/student-id.service.js";
import NotificationSettings from "../models/NotificationSettings.js";
import NotificationLog from "../models/NotificationLog.js";
import { sendEmail } from "../services/notifications/email.service.js";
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
      seminarName,
      seminarDate,
      seminarTime,
      seminarSlot,
    } = req.body;

    if (
      !studentName ||
      !phone ||
      !email ||
      !seminarName ||
      !seminarDate ||
      !seminarTime ||
      !seminarSlot
    ) {
      return res.status(400).json({
        success: false,
        message: "Student name, phone, email and seminar slot are required",
      });
    }

    const student = await getOrCreateStudent(studentName, email);

    const registration = await Registration.create({
      student: student._id,
      studentId: student.studentId,
      studentName,
      parentName,
      phone,
      email,
      age,
      grade,
      seminarName,
      seminarDate,
      seminarTime,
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
      studentId: student.studentId,
      studentName,
      parentName: parentName || "Parent",
      phone,
      email,
      age: age ?? "",
      grade: grade || "",
      seminarName,
      seminarDate,
      seminarTime,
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

    return res.status(201).json({
      success: true,
      message: "Seminar registration successful",
      studentId: student.studentId,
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
