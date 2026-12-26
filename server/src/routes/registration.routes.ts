import { Router, type Request, type Response } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import Payment from "../models/Payment.js";
import Registration from "../models/Registration.js";
import RegistrationJourneyEvent from "../models/RegistrationJourneyEvent.js";
import { generateTrackingId } from "../services/students/tracking-id.service.js";
import { getOrCreateStudent } from "../services/students/student-id.service.js";
import {
  queueRegistrationMessages,
  sendRegistrationMessages,
  wantedRegistrationMessages,
} from "../services/notifications/notification-job.service.js";
import { registrationLimiters } from "../middleware/publicRateLimit.middleware.js";
import { currentAdmin, requireAdminSession, requirePermission } from "../middleware/adminAuth.middleware.js";
import { recordAudit } from "../services/admin/audit.service.js";
import { getStudentIdentityHash } from "../services/students/student-lifecycle-lock.service.js";
import { studentLifecycleLock } from "../services/students/studentLifecycleLock.instance.js";
import {
  SeminarError,
  assertSeatAvailable,
  lockSeminar,
  seminarSnapshot,
} from "../services/seminars/seminar.service.js";
import { SEAT_HOLD_MINUTES, newHold, reviveRegistration } from "../services/seminars/seat-hold.service.js";
import { requireAllowedAdminOrigin } from "../middleware/adminOrigin.middleware.js";
import {
  BulkDeleteError,
  MAX_BULK_DELETE,
  bulkDeleteRegistrations,
} from "../services/registrations/bulk-delete-registrations.service.js";

const router = Router();

const registrationSchema = z.object({
  seminarId: z.string().regex(/^[a-f0-9]{24}$/i),
  studentName: z.string().trim().min(1).max(120),
  parentName: z.string().trim().max(120).nullish(),
  phone: z.string().trim().regex(/^\+?[\d\s()-]{8,20}$/),
  email: z.string().trim().max(254).pipe(z.email()),
  age: z.number().int().min(5).max(120).nullish(),
  grade: z.string().trim().max(120).nullish(),
});

const invalidField: Record<string, string> = {
  seminarId: "Select a seminar from the list. If no list is shown, refresh the page.",
  studentName: "Enter the student's full name (at most 120 characters).",
  phone: "Enter a valid phone number.",
  email: "Enter a valid email address.",
  age: "Enter a valid age.",
};

router.post("/", registrationLimiters, async (req: Request, res: Response) => {
  try {
    const input = registrationSchema.safeParse(req.body ?? {});
    if (!input.success) {
      return res.status(400).json({
        success: false,
        message: invalidField[String(input.error.issues[0].path[0])] ?? "The registration details are not valid.",
      });
    }
    const { seminarId, studentName, phone, email } = input.data;
    const parentName = input.data.parentName ?? undefined;
    const age = input.data.age ?? undefined;
    const grade = input.data.grade ?? undefined;

    const identityHash = getStudentIdentityHash(studentName, email);
    const lifecycleToken = await studentLifecycleLock.acquireWithRetry(identityHash);
    if (!lifecycleToken) {
      return res.status(409).json({
        success: false,
        message: "Student registration is currently being updated. Please retry.",
      });
    }

    const messages = await wantedRegistrationMessages();

    const booking = await (async () => {
      const session = await mongoose.startSession();
      try {
        return await session.withTransaction(async () => {
          const seminar = await lockSeminar(seminarId, session);
          if (!seminar) throw new SeminarError(404, "This seminar is not available.");

          const student = await getOrCreateStudent(studentName, email, session);
          const existing = await Registration.findOne({
            seminar: seminar._id,
            student: student._id,
            status: { $ne: "cancelled" },
          }).session(session).sort({ status: -1 }); // "registered" before "expired"
          if (existing?.status === "expired") {
            // A payment that arrived too late is decided by an administrator.
            if (!(await Payment.exists({ registrationId: existing._id, status: "paid" }).session(session))) {
              await reviveRegistration(existing, seminar, session);
            }
          }
          if (existing) return { existing };

          await assertSeatAvailable(seminar, session);

          const trackingId = generateTrackingId();
          const details = seminarSnapshot(seminar);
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
              seminar: seminar._id as mongoose.Types.ObjectId,
              seminarStartsAt: seminar.startsAt,
              ...details,
              ...newHold(),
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
              metadata: { seminarId, ...details },
            }],
            { session }
          );
          await queueRegistrationMessages(registration._id as mongoose.Types.ObjectId, messages, session);
          return { student, registration, trackingId };
        }, {
          readPreference: "primary",
          readConcern: { level: "snapshot" },
          writeConcern: { w: "majority" },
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

    if (booking.existing) {
      const { existing } = booking;
      if (await Payment.exists({ registrationId: existing._id, status: "paid" })) {
        return res.status(409).json({
          success: false,
          message: existing.status === "expired"
            ? "We received a payment for this student after the seat was released. Please contact Star Steps, and do not pay again."
            : "This student is already registered and paid for this seminar.",
        });
      }
      // Lets a student who left before paying continue. The visitor has not
      // proved who they are, so no stored contact details are returned.
      return res.json({
        success: true,
        alreadyRegistered: true,
        message: "This student is already registered. Please complete the payment.",
        holdMinutes: SEAT_HOLD_MINUTES,
        registration: {
          _id: existing._id,
          seminarName: existing.seminarName,
          seminarSlot: existing.seminarSlot,
        },
      });
    }

    const { student, registration, trackingId } = booking;

    // Failures are stored and can be repeated, so they do not affect the answer.
    await sendRegistrationMessages(registration._id as mongoose.Types.ObjectId);

    return res.status(201).json({
      success: true,
      message: "Seminar registration successful",
      studentId: student.studentId,
      trackingId,
      registration,
      holdMinutes: SEAT_HOLD_MINUTES,
    });
  } catch (error) {
    if (error instanceof SeminarError) {
      return res.status(error.status).json({ success: false, message: error.message });
    }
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
  requirePermission("registrations.delete"),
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
      await recordAudit(currentAdmin(res), {
        action: "registration.deleted", targetType: "registration",
        targetId: result.deletedCount === 1 ? result.deletedRegistrationIds[0] : "",
        metadata: { count: result.deletedCount, registrationIds: result.deletedRegistrationIds },
      });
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

router.get("/", requireAdminSession, requirePermission("registrations", "live"), async (_req, res) => {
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
