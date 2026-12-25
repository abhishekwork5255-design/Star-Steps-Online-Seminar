import { Router } from "express";
import mongoose from "mongoose";
import Registration from "../models/Registration.js";
import RegistrationJourneyEvent from "../models/RegistrationJourneyEvent.js";
import { generateTrackingId } from "../services/students/tracking-id.service.js";
import { getOrCreateStudent } from "../services/students/student-id.service.js";
import NotificationSettings from "../models/NotificationSettings.js";
import NotificationLog from "../models/NotificationLog.js";
import { sendEmail } from "../services/notifications/email.service.js";
import {
  renderTemplate,
  defaultEmailSubject,
  defaultEmailTemplate,
} from "../services/notifications/template.service.js";
import Automation from "../models/Automation.js";
import CommunicationLog from "../models/CommunicationLog.js";
import { requireAdminSession } from "../middleware/adminAuth.middleware.js";
import {
  getStudentIdentityHash,
  normalizeStudentIdentity,
} from "../services/students/student-lifecycle-lock.service.js";
import { studentLifecycleLock } from "../services/students/studentLifecycleLock.instance.js";
import { requireAllowedAdminOrigin } from "../middleware/adminOrigin.middleware.js";
import {
  BulkDeleteError,
  MAX_BULK_DELETE,
  bulkDeleteRegistrations,
} from "../services/registrations/bulk-delete-registrations.service.js";
import { purgeArtifactsIfRegistrationDeleted } from "../services/registrations/registration-artifacts.service.js";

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

    const identity = normalizeStudentIdentity(studentName, email);
    if (!identity.emailNormalized || !identity.studentNameNormalized) {
      return res.status(400).json({
        success: false,
        message: "Student name and email are required",
      });
    }

    const identityHash = getStudentIdentityHash(studentName, email);
    const lifecycleToken = await studentLifecycleLock.acquireWithRetry(identityHash);
    if (!lifecycleToken) {
      return res.status(409).json({
        success: false,
        message: "Student registration is currently being updated. Please retry.",
      });
    }

    const { student, registration, trackingId } = await (async () => {
      const session = await mongoose.startSession();
      try {
        return await session.withTransaction(async () => {
          const student = await getOrCreateStudent(studentName, email, session);
          const trackingId = generateTrackingId();
          const [registration] = await Registration.create(
            [{
              trackingId,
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
            }],
            { session }
          );
          await RegistrationJourneyEvent.create(
            [{
              registrationId: registration._id,
              trackingId,
              studentId: student.studentId,
              stage: "Registration Completed",
              event: "registration.created",
              description: "Seminar registration was successfully submitted.",
              source: "system",
              actor: "system",
              metadata: { seminarName, seminarDate, seminarSlot },
            }],
            { session }
          );
          return { student, registration, trackingId };
        });
      } finally {
        await session.endSession();
      }
    })().finally(() =>
      // Released before any email is sent.
      studentLifecycleLock.release(identityHash, lifecycleToken).catch(
        (releaseError) =>
          console.error("Student lifecycle lock release failed:", releaseError)
      )
    );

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

    const registrationAutomation = await Automation.findOne({
      key: "registration_confirmation",
    });
    const registrationEmailActive =
      registrationAutomation?.active ?? true;

    // EMAIL NOTIFICATION
    if ((settings?.emailEnabled ?? true) && registrationEmailActive) {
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
        await CommunicationLog.create({
          automationKey: "registration_confirmation",
          registrationId: registration._id,
          studentName,
          recipient: email,
          channel: "email",
          templateName: "Registration Confirmed - Star Steps",
          status: "sent",
          attempt: 1,
          message: emailSubject,
        }).catch((logError) =>
          console.error("Registration communication log error:", logError)
        );
        await Automation.updateOne(
          { key: "registration_confirmation" },
          { $inc: { successCount: 1 }, $set: { lastExecutionAt: new Date() } }
        );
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
          await CommunicationLog.create({
            automationKey: "registration_confirmation",
            registrationId: registration._id,
            studentName,
            recipient: email,
            channel: "email",
            templateName: "Registration Confirmed - Star Steps",
            status: "failed",
            attempt: 1,
            error: errorMessage,
          });
          await Automation.updateOne(
            { key: "registration_confirmation" },
            { $inc: { failureCount: 1 }, $set: { lastExecutionAt: new Date() } }
          );
        } catch (logError) {
          console.error("Email log save error:", logError);
        }
      }

      // An admin may have deleted this registration while the email was sending.
      await purgeArtifactsIfRegistrationDeleted(registration._id).catch(
        (cleanupError) =>
          console.error("Late registration log cleanup failed:", cleanupError)
      );
    }

    return res.status(201).json({
      success: true,
      message: "Seminar registration successful",
      studentId: student.studentId,
      trackingId,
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

router.post(
  "/bulk-delete",
  requireAdminSession,
  requireAllowedAdminOrigin,
  async (req, res) => {
    const registrationIds: unknown = req.body?.registrationIds;

    if (!Array.isArray(registrationIds) || registrationIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: "registrationIds must be a non-empty array",
      });
    }

    if (registrationIds.length > MAX_BULK_DELETE) {
      return res.status(400).json({
        success: false,
        message: `A maximum of ${MAX_BULK_DELETE} registrations can be deleted at once`,
      });
    }

    if (
      !registrationIds.every(
        (id): id is string => typeof id === "string" && /^[a-f0-9]{24}$/i.test(id)
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "One or more registration IDs are invalid",
      });
    }

    try {
      const result = await bulkDeleteRegistrations([
        ...new Set(registrationIds.map((id) => id.toLowerCase())),
      ]);
      return res.json({ success: true, ...result });
    } catch (error) {
      if (error instanceof BulkDeleteError) {
        return res
          .status(error.status)
          .json({ success: false, message: error.message });
      }

      console.error("Bulk registration deletion failed:", error);
      return res.status(500).json({
        success: false,
        message:
          "The deletion could not be completed. Refresh the list before trying again.",
      });
    }
  }
);

router.get("/", requireAdminSession, async (_req, res) => {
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
