import type { Types } from "mongoose";
import type { AdminIdentity } from "../../config/permissions.js";
import AccessGrant from "../../models/AccessGrant.js";
import Payment from "../../models/Payment.js";
import Registration from "../../models/Registration.js";
import SeminarSession from "../../models/SeminarSession.js";
import { recordAudit } from "../admin/audit.service.js";
import { getRoomService } from "../livekit.service.js";
import { inTransaction, isDuplicateKey } from "../transaction.js";

/** An expected refusal whose message is safe to show to the administrator. */
export class AccessError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 502, message: string) {
    super(message);
    this.name = "AccessError";
  }
}

/** A payment that still counts. A pending or partial refund changes nothing. */
export const VALID_PAYMENT = { status: "paid" as const, refundStatus: { $ne: "refunded" as const } };

export type SeminarAccess = "paid" | "granted" | "refunded" | "unpaid";

/** Which of these registrations may join their live seminar, and why. */
export const seminarAccessOf = async (ids: Types.ObjectId[]): Promise<Map<string, SeminarAccess>> => {
  const [payments, grants] = await Promise.all([
    Payment.find({ registrationId: { $in: ids }, status: "paid" }).select("registrationId refundStatus").lean(),
    AccessGrant.find({ registrationId: { $in: ids }, active: true }).select("registrationId").lean(),
  ]);
  const granted = new Set(grants.map((grant) => String(grant.registrationId)));
  return new Map(ids.map((id) => {
    const own = payments.filter((payment) => String(payment.registrationId) === String(id));
    const access: SeminarAccess = own.some((payment) => payment.refundStatus !== "refunded") ? "paid"
      : granted.has(String(id)) ? "granted"
      : own.length ? "refunded" : "unpaid";
    return [String(id), access];
  }));
};

/** Checked again for every room token, so a refund takes effect at the next request. */
export const getSeminarAccess = async (id: Types.ObjectId): Promise<SeminarAccess> =>
  (await seminarAccessOf([id])).get(String(id))!;

export const mayJoin = (access: SeminarAccess) => access === "paid" || access === "granted";

export const accessRefusal = (access: SeminarAccess) =>
  access === "refunded"
    ? "The payment for this registration was refunded, so live access has ended. Please contact Star Steps if this is not right."
    : "Confirmed payment is required to join.";

/**
 * Disconnects a student from open rooms unless they may still join. Without a
 * connection to LiveKit, access still ends: no new room token is issued.
 */
export const enforceSeminarAccess = async (registrationId: Types.ObjectId): Promise<void> => {
  const registration = await Registration.findById(registrationId)
    .select("seminar seminarName seminarDate seminarTime seminarSlot status").lean();
  if (!registration) return;
  if (registration.status === "registered" && mayJoin(await getSeminarAccess(registrationId))) return;
  const { seminar, seminarName, seminarDate, seminarTime, seminarSlot } = registration;
  const rooms = await SeminarSession.find({
    status: "live",
    ...(seminar ? { seminarId: seminar } : { seminarId: null, seminarName, seminarDate, seminarTime, seminarSlot }),
  }).select("roomName").lean();
  for (const { roomName } of rooms) {
    try {
      const identity = `student-${registrationId}`;
      const present = (await getRoomService().listParticipants(roomName)).some((item) => item.identity === identity);
      if (present) await getRoomService().removeParticipant(roomName, identity);
    } catch (error) {
      console.error(`Removing registration ${registrationId} from its live room failed:`, error);
    }
  }
};

export const grantAccess = async (admin: AdminIdentity, registrationId: Types.ObjectId, reason: string) => {
  try {
    return await inTransaction(async (session) => {
      const registration = await Registration.findOneAndUpdate(
        { _id: registrationId, status: "registered" },
        // An open hold must not take the seat away again.
        { $set: { holdExpiresAt: null, holdCheckAt: null, holdCheckNote: "" } },
        { session, returnDocument: "after" }
      );
      if (!registration) {
        throw (await Registration.exists({ _id: registrationId }).session(session))
          ? new AccessError(409, "This registration has no seat, because it is cancelled or expired.")
          : new AccessError(404, "This registration no longer exists.");
      }
      const [grant] = await AccessGrant.create([{
        registrationId, reason, grantedBy: admin.id ?? "admin", grantedByName: admin.name, grantedAt: new Date(),
      }], { session });
      await recordAudit(admin, {
        action: "access.granted", targetType: "registration", targetId: registrationId, metadata: { reason },
      }, session);
      return grant;
    });
  } catch (error) {
    if (isDuplicateKey(error)) throw new AccessError(409, "This registration already has manual access.");
    throw error;
  }
};

export const revokeAccess = async (admin: AdminIdentity, registrationId: Types.ObjectId, reason: string) => {
  await inTransaction(async (session) => {
    const grant = await AccessGrant.findOneAndUpdate(
      { registrationId, active: true },
      { $set: { active: false, revokedAt: new Date(), revokedBy: admin.id ?? "admin", revokedByName: admin.name, revokeReason: reason } },
      { session }
    );
    if (!grant) throw new AccessError(404, "This registration has no manual access.");
    await recordAudit(admin, {
      action: "access.grant_revoked", targetType: "registration", targetId: registrationId, metadata: { reason },
    }, session);
  });
  await enforceSeminarAccess(registrationId);
};
