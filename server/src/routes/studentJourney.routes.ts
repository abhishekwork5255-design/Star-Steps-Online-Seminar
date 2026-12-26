import { Router } from "express";
import Registration from "../models/Registration.js";
import RegistrationJourneyEvent from "../models/RegistrationJourneyEvent.js";
import Payment from "../models/Payment.js";
import SeminarAttendance from "../models/SeminarAttendance.js";
import { requireAdminSession, requirePermission } from "../middleware/adminAuth.middleware.js";

const router = Router();

router.use(requireAdminSession);
router.use(requirePermission("registrations"));

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

router.get("/", async (req, res) => {
  try {
    const search = String(req.query.search || "").trim();

    if (search.length < 2) {
      return res.status(400).json({
        success: false,
        message: "Enter at least 2 characters to search.",
      });
    }

    if (search.length > 120) {
      return res.status(400).json({
        success: false,
        message: "Search query is too long.",
      });
    }

    const exact = search;
    const partial = new RegExp(escapeRegex(search), "i");

    const registrations = await Registration.find({
      $or: [
        { studentId: exact },
        { trackingId: exact },
        { studentName: partial },
        { email: partial },
        { phone: partial },
      ],
    })
      .sort({ createdAt: -1 })
      .limit(25)
      .lean();

    const journeys = await Promise.all(
      registrations.map(async (registration) => {
        const [events, payments, attendance] = await Promise.all([
          RegistrationJourneyEvent.find({
            registrationId: registration._id,
          }).sort({ occurredAt: 1 }).lean(),

          Payment.find({
            registrationId: registration._id,
          }).sort({ createdAt: 1 }).lean(),

          SeminarAttendance.find({
            registrationId: registration._id,
          }).sort({ joinedAt: 1 }).lean(),
        ]);

        const timeline: Array<{
          type: string;
          title: string;
          description: string;
          occurredAt: Date;
          metadata?: Record<string, unknown>;
        }> = [];

        for (const event of events) {
          timeline.push({
            type: "event",
            title: event.stage,
            description: event.description || event.event,
            occurredAt: event.occurredAt,
            metadata: {
              event: event.event,
              source: event.source,
              ...(event.metadata || {}),
            },
          });
        }

        for (const payment of payments) {
          const paymentDate =
            payment.status === "paid"
              ? payment.updatedAt || payment.createdAt
              : payment.createdAt;

          if (paymentDate) {
            timeline.push({
              type: "payment",
              title: `Payment ${payment.status}`,
              description:
                `₹${payment.amount.toFixed(2)} ${payment.currency || "INR"}`,
              occurredAt: paymentDate,
              metadata: {
                paymentId: String(payment._id),
                orderId: payment.razorpayOrderId,
                razorpayPaymentId: payment.razorpayPaymentId,
              },
            });
          }
        }

        for (const item of attendance) {
          timeline.push({
            type: "attendance",
            title: "Seminar joined",
            description: `Run ${item.runNumber}`,
            occurredAt: item.joinedAt,
            metadata: {
              sessionId: String(item.sessionId),
              runId: item.runId,
              status: item.status,
            },
          });

          if (item.leftAt) {
            timeline.push({
              type: "attendance",
              title: "Seminar left",
              description:
                `Duration: ${Math.floor((item.durationSeconds || 0) / 60)} min ${(item.durationSeconds || 0) % 60} sec`,
              occurredAt: item.leftAt,
              metadata: {
                sessionId: String(item.sessionId),
                runId: item.runId,
                durationSeconds: item.durationSeconds,
              },
            });
          }
        }

        timeline.sort(
          (a, b) =>
            new Date(a.occurredAt).getTime() -
            new Date(b.occurredAt).getTime(),
        );

        return {
          registration: {
            _id: String(registration._id),
            studentId: registration.studentId || "",
            trackingId: registration.trackingId || "",
            studentName: registration.studentName,
            parentName: registration.parentName || "",
            email: registration.email,
            phone: registration.phone,
            grade: registration.grade || "",
            seminarName: registration.seminarName,
            seminarDate: registration.seminarDate,
            seminarTime: registration.seminarTime,
            seminarSlot: registration.seminarSlot,
            status: registration.status,
            createdAt: registration.createdAt,
          },
          payments: payments.map((payment) => ({
            _id: String(payment._id),
            amount: payment.amount,
            currency: payment.currency,
            status: payment.status,
            razorpayOrderId: payment.razorpayOrderId,
            razorpayPaymentId: payment.razorpayPaymentId,
            refundStatus: payment.refundStatus || "",
            createdAt: payment.createdAt,
            updatedAt: payment.updatedAt,
          })),
          attendance: attendance.map((item) => ({
            _id: String(item._id),
            sessionId: String(item.sessionId),
            runId: item.runId,
            runNumber: item.runNumber,
            joinedAt: item.joinedAt,
            leftAt: item.leftAt || null,
            durationSeconds: item.durationSeconds || 0,
            status: item.status,
          })),
          timeline,
        };
      }),
    );

    return res.json({
      success: true,
      count: journeys.length,
      journeys,
    });
  } catch (error) {
    console.error("Student journey lookup failed:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to load student journey.",
    });
  }
});

export default router;
