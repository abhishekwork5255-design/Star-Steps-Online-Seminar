import type { ClientSession, Types } from "mongoose";
import AccessGrant from "../../models/AccessGrant.js";
import Payment from "../../models/Payment.js";
import Registration, { type IRegistration } from "../../models/Registration.js";
import RegistrationJourneyEvent from "../../models/RegistrationJourneyEvent.js";
import type { ISeminar } from "../../models/Seminar.js";
import { actorLabel } from "../admin/audit.service.js";
import type { AdminIdentity } from "../../config/permissions.js";
import { paymentOrderLock } from "../paymentOrderLock.instance.js";
import { reconcileSoon } from "../paymentReconciliation.service.js";
import { getRazorpay } from "../razorpayClient.js";
import { createScheduler } from "../scheduler.js";
import { createSchedulerLease } from "../schedulerLease.service.js";
import { inTransaction, isDuplicateKey } from "../transaction.js";
import { SeminarError, assertSeatAvailable, countSeatsTaken, lockSeminar, seminarSnapshot } from "./seminar.service.js";

/** How long an unpaid registration keeps its seat. */
export const SEAT_HOLD_MINUTES = 15;
const MINUTE_MS = 60 * 1000;

export const newHold = () => {
  const end = new Date(Date.now() + SEAT_HOLD_MINUTES * MINUTE_MS);
  return { holdExpiresAt: end, holdCheckAt: end, holdCheckAttempts: 0, holdCheckNote: "" };
};
const noHold = { holdExpiresAt: null, holdCheckAt: null, holdCheckAttempts: 0, holdCheckNote: "" };

const recordJourney = (
  registration: Pick<IRegistration, "_id" | "trackingId" | "studentId">,
  event: { stage: string; event: string; description: string; metadata?: Record<string, unknown> },
  session: ClientSession,
  actor = "system"
) =>
  registration.trackingId
    ? RegistrationJourneyEvent.create([{
        ...event, registrationId: registration._id, trackingId: registration.trackingId,
        studentId: registration.studentId || "", source: actor === "system" ? "system" : "admin", actor,
      }], { session })
    : undefined;

const takeSeat = async (registration: IRegistration, seminar: ISeminar, hold: object, session: ClientSession) => {
  registration.set({
    // The seminar may have been renamed or moved since the seat was released.
    ...seminarSnapshot(seminar), seminarStartsAt: seminar.startsAt,
    status: "registered", expiredAt: null, holdOrderAt: null, ...hold,
  });
  await registration.save({ session });
};

/** Gives an expired registration a new seat and hold. Call after lockSeminar. */
export const reviveRegistration = async (registration: IRegistration, seminar: ISeminar, session: ClientSession) => {
  await assertSeatAvailable(seminar, session);
  await takeSeat(registration, seminar, newHold(), session);
  await recordJourney(registration, {
    stage: "Seat Held Again", event: "seat.held_again",
    description: "The student returned after the seat was released, and a seat was free.",
  }, session);
};

/**
 * Makes sure the student has a seat before a payment starts. Only the caller
 * that owns the payment lock may use it. The first order restarts the hold;
 * later orders within the hold do not, so a seat cannot be held endlessly.
 */
export const holdSeatForPayment = async (registrationId: Types.ObjectId): Promise<void> => {
  const registration = await Registration.findById(registrationId).select("seminar status holdExpiresAt holdOrderAt").lean();
  if (!registration?.seminar) return; // From before managed seminars: there is no seat to hold.
  const { seminar: seminarId, status, holdExpiresAt, holdOrderAt } = registration;
  if (status === "expired") {
    try {
      await inTransaction(async (session) => {
        const seminar = await lockSeminar(seminarId, session);
        const expired = await Registration.findOne({ _id: registrationId, status: "expired" }).session(session);
        if (!seminar || !expired) throw new SeminarError(409, "This registration was changed. Please try again.");
        await reviveRegistration(expired, seminar, session);
      });
    } catch (error) {
      if (isDuplicateKey(error)) throw new SeminarError(409, "This student is already registered for this seminar.");
      throw error;
    }
  } else {
    const running = holdOrderAt && holdExpiresAt && holdExpiresAt > new Date();
    if (running || (await AccessGrant.exists({ registrationId, active: true }))) return;
  }
  await Registration.updateOne(
    { _id: registrationId, status: "registered" }, { $set: { ...newHold(), holdOrderAt: new Date() } }
  );
};

export type SeatOutcome = "confirmed" | "cancelled" | "needs_review" | "none";

/**
 * Confirms the seat after a payment was recorded. A payment that arrives after
 * the seat was released gets a seat only if one is free. Otherwise it is
 * listed for an administrator. Safe to repeat.
 */
export const confirmSeat = async (paymentId: Types.ObjectId, admin?: AdminIdentity): Promise<SeatOutcome> => {
  const payment = await Payment.findOne({ _id: paymentId, status: "paid" })
    .select("registrationId lateReviewStatus refundStatus").lean();
  if (!payment) return "none";
  const registrationId = payment.registrationId as Types.ObjectId;
  const registration = await Registration.findById(registrationId).select("seminar status holdExpiresAt").lean();
  if (!registration) return "none";
  if (registration.status === "cancelled") return "cancelled";
  if (registration.status !== "expired") {
    if (registration.holdExpiresAt) await Registration.updateOne({ _id: registrationId, status: "registered" }, { $set: noHold });
    return "confirmed";
  }
  // Decided by an administrator, or paid back: a repeated webhook must not book a seat.
  if (payment.lateReviewStatus === "resolved" || payment.refundStatus === "refunded") return "needs_review";

  const flag = (reason: string, session?: ClientSession) =>
    Payment.updateOne(
      { _id: paymentId, lateReviewStatus: { $ne: "resolved" } },
      [{ $set: { lateReviewStatus: "pending", lateReviewReason: reason, lateFlaggedAt: { $ifNull: ["$lateFlaggedAt", "$$NOW"] } } }],
      { session, timestamps: false, updatePipeline: true }
    );
  try {
    return await inTransaction(async (session) => {
      const seminar = await lockSeminar(registration.seminar!, session);
      const current = await Registration.findById(registrationId).session(session);
      if (!current || current.status === "cancelled") return current ? "cancelled" as const : "none" as const;
      if (current.status !== "expired") return "confirmed" as const;

      const reason = !seminar || seminar.status === "cancelled" ? "The seminar was cancelled."
        : seminar.endsAt <= new Date() ? "The seminar has already ended."
        : (await countSeatsTaken(seminar._id as Types.ObjectId, session)) >= seminar.capacity ? "The seminar is full."
        : null;
      if (reason || !seminar) {
        await flag(reason ?? "", session);
        return "needs_review" as const;
      }
      await takeSeat(current, seminar, noHold, session);
      await recordJourney(current, {
        stage: "Seat Confirmed", event: "seat.confirmed_late",
        description: "The payment arrived after the seat was released. A seat was free, so the registration is confirmed.",
        metadata: { paymentId: String(paymentId) },
      }, session, admin ? actorLabel(admin) : "system");
      await Payment.updateOne(
        { _id: paymentId, lateReviewStatus: "pending" },
        { $set: { lateReviewStatus: "resolved", lateResolution: "seat_confirmed", lateResolvedAt: new Date(), lateResolvedBy: admin ? actorLabel(admin) : "system" } },
        { session, timestamps: false }
      );
      return "confirmed" as const;
    });
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    await flag("The student has another registration for this seminar.");
    return "needs_review";
  }
};

type RemotePayment = { status: string; created_at?: number };
type FetchOrderPayments = (orderId: string) => Promise<{ items?: RemotePayment[] }>;

const fetchFromRazorpay: FetchOrderPayments = async (orderId) =>
  (await getRazorpay().instance.orders.fetchPayments(orderId)) as unknown as { items?: RemotePayment[] };

/** Why the seat must be kept a little longer, or null. */
const openPayment = async (registrationId: Types.ObjectId, fetchOrderPayments: FetchOrderPayments) => {
  const orders = await Payment.find({ registrationId, status: { $in: ["created", "failed"] } }).select("razorpayOrderId").lean();
  const remote = await Promise.all(orders.map(async (order) => ({
    order, items: (await fetchOrderPayments(order.razorpayOrderId)).items ?? [],
  })));
  const paid = remote.find(({ items }) => items.some((item) => item.status === "captured"));
  if (paid) {
    // The webhook may be lost. The payment worker records the payment and confirms the seat.
    await reconcileSoon(paid.order._id);
    return { note: "Razorpay received a payment that is being recorded.", waitMs: MINUTE_MS };
  }
  const items = remote.flatMap((entry) => entry.items);
  if (items.some((item) => item.status === "authorized")) {
    return { note: "A payment is authorized at Razorpay, but not captured yet.", waitMs: 5 * MINUTE_MS };
  }
  const recent = Date.now() / 1000 - 10 * 60;
  if (items.some((item) => item.status === "created" && (item.created_at ?? 0) > recent)) {
    return { note: "The student is completing a payment.", waitMs: 2 * MINUTE_MS };
  }
  return null;
};

const release = (registrationId: Types.ObjectId, seminarId: Types.ObjectId, lockToken: string) =>
  inTransaction(async (session) => {
    await lockSeminar(seminarId, session);
    if (await Payment.exists({ registrationId, status: "paid" }).session(session)) return;
    const registration = await Registration.findOneAndUpdate(
      // Without our lock, a payment may have started meanwhile.
      { _id: registrationId, status: "registered", holdExpiresAt: { $lte: new Date() }, paymentOrderLockToken: lockToken },
      { $set: { ...noHold, status: "expired", expiredAt: new Date(), holdOrderAt: null } },
      { session, returnDocument: "after" }
    );
    if (!registration) return;
    // A link already sent keeps working: it books a new seat if one is free.
    await Payment.updateMany(
      { registrationId, status: { $ne: "paid" } }, { $set: { reminderNextAt: null, reminderLeaseUntil: null } },
      { session, timestamps: false }
    );
    await recordJourney(registration, {
      stage: "Seat Released", event: "seat.released",
      description: `No payment was completed within ${SEAT_HOLD_MINUTES} minutes, so the seat was released.`,
    }, session);
  });

/** Handles one ended seat hold. Returns false when none is due. */
export const processEndedHold = async (fetchOrderPayments = fetchFromRazorpay): Promise<boolean> => {
  const now = new Date();
  // Moved ahead first, so a problem with one registration cannot block the others.
  const registration = await Registration.findOneAndUpdate(
    { status: "registered", holdCheckAt: { $gt: new Date(0), $lte: now } },
    { $set: { holdCheckAt: new Date(now.getTime() + 2 * MINUTE_MS) }, $inc: { holdCheckAttempts: 1 } },
    { sort: { holdCheckAt: 1 }, returnDocument: "after", timestamps: false }
  ).select("seminar holdCheckAttempts").lean();
  if (!registration) return false;

  const id = registration._id as Types.ObjectId;
  const checkAgain = (note: string, at: Date) =>
    Registration.updateOne(
      { _id: id, status: "registered", holdExpiresAt: { $ne: null } },
      { $set: { holdCheckAt: at, holdCheckNote: note } }, { timestamps: false }
    );
  const lockToken = await paymentOrderLock.acquire(id);
  if (!lockToken) {
    await checkAgain("A payment request is being processed.", new Date(Date.now() + MINUTE_MS));
    return true;
  }
  try {
    const current = await Registration.findById(id).select("holdExpiresAt").lean();
    if (!current?.holdExpiresAt) return true;
    if (
      !registration.seminar ||
      (await Payment.exists({ registrationId: id, status: "paid" })) ||
      (await AccessGrant.exists({ registrationId: id, active: true }))
    ) {
      await Registration.updateOne({ _id: id, status: "registered" }, { $set: noHold }, { timestamps: false });
    } else if (current.holdExpiresAt > new Date()) {
      await checkAgain("", current.holdExpiresAt); // A new order restarted the hold.
    } else {
      const open = await openPayment(id, fetchOrderPayments);
      if (open) await checkAgain(open.note, new Date(Date.now() + open.waitMs));
      else await release(id, registration.seminar, lockToken);
    }
  } catch (error) {
    // Unknown payment status: the seat stays with the student.
    console.error(`Checking the seat hold of registration ${id} failed:`, error);
    const waitMs = Math.min(30 * MINUTE_MS, MINUTE_MS * 2 ** Math.min(10, (registration.holdCheckAttempts ?? 1) - 1));
    await checkAgain("The payment status could not be checked with Razorpay.", new Date(Date.now() + waitMs));
  } finally {
    await paymentOrderLock.release(id, lockToken).catch((error) => console.error("Seat hold lock release failed:", error));
  }
  return true;
};

export const isSeatExpiryEnabled = () => process.env.ENABLE_SEAT_EXPIRY_SCHEDULER === "true";

export const seatExpiryPollSeconds = () => {
  const seconds = Number(process.env.SEAT_EXPIRY_POLL_SECONDS || 30);
  return Number.isInteger(seconds) && seconds >= 10 && seconds <= 600 ? seconds : 30;
};

let scheduler: ReturnType<typeof createScheduler> | null = null;
// Longer than one check can take, including slow answers from Razorpay.
const lease = createSchedulerLease("seat-expiry", 5 * MINUTE_MS);

/** Off unless switched on. Of several server processes, only one releases seats. */
export const startSeatExpiryScheduler = () => {
  scheduler ??= createScheduler(
    "Seat expiry scheduler",
    async () => (await lease.hold()) && processEndedHold(),
    { intervalMs: seatExpiryPollSeconds() * 1000, batchSize: 25 }
  );
  scheduler.start();
};

export const stopSeatExpiryScheduler = async () => {
  if (!scheduler) return;
  await scheduler.stop();
  scheduler = null;
  await lease.release().catch((error) => console.error("Seat expiry lease release failed:", error));
};
