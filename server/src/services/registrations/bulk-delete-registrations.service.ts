import mongoose, { type Types } from "mongoose";
import ChatAttachmentCleanup from "../../models/ChatAttachmentCleanup.js";
import ChatAuditLog from "../../models/ChatAuditLog.js";
import ChatConversation from "../../models/ChatConversation.js";
import ChatMembership from "../../models/ChatMembership.js";
import ChatMessage from "../../models/ChatMessage.js";
import ChatReadState from "../../models/ChatReadState.js";
import Payment from "../../models/Payment.js";
import Registration from "../../models/Registration.js";
import SeminarPortalOTP from "../../models/SeminarPortalOTP.js";
import Student from "../../models/Student.js";
import StudentLifecycleLock from "../../models/StudentLifecycleLock.js";
import { flagUndeliveredReceipts } from "../notifications/receipt-review.service.js";
import { paymentOrderLock } from "../paymentOrderLock.instance.js";
import { getStudentIdentityHash } from "../students/student-lifecycle-lock.service.js";
import { studentLifecycleLock } from "../students/studentLifecycleLock.instance.js";
import { purgeRegistrationArtifacts } from "./registration-artifacts.service.js";

export const MAX_BULK_DELETE = 100;
const HEARTBEAT_MS = 60 * 1000;

/** An expected failure whose message is safe to show to the administrator. */
export class BulkDeleteError extends Error {
  constructor(readonly status: 404 | 409, message: string) {
    super(message);
    this.name = "BulkDeleteError";
  }
}

const lockLost = () =>
  new BulkDeleteError(
    409,
    "The selected registrations changed while they were being deleted. Nothing was deleted. Please retry."
  );

/** Everything here commits or rolls back together. */
const deleteInTransaction = async (
  session: mongoose.ClientSession,
  registrationIds: Types.ObjectId[],
  lifecycleLocks: Map<string, string>,
  paymentLocks: Map<string, string>
) => {
  // Fence: writing the lock documents inside the transaction proves that we
  // still own them and conflicts with anyone trying to take them over.
  const ownedLocks = await StudentLifecycleLock.updateMany(
    {
      $or: [...lifecycleLocks].map(([identityHash, ownerToken]) => ({
        identityHash,
        ownerToken,
      })),
    },
    { $set: { expiresAt: new Date(Date.now() + 5 * 60 * 1000) } },
    { session }
  );
  if (ownedLocks.matchedCount !== lifecycleLocks.size) throw lockLost();

  const registrations = await Registration.find({ _id: { $in: registrationIds } })
    .select("student studentId email")
    .session(session)
    .lean();

  // The payment lock lives on the registration, so matching its token here
  // makes the delete itself the payment-lock fence.
  const removed = await Registration.deleteMany(
    {
      $or: [...paymentLocks].map(([id, paymentOrderLockToken]) => ({
        _id: new mongoose.Types.ObjectId(id),
        paymentOrderLockToken,
      })),
    },
    { session }
  );
  if (removed.deletedCount !== registrationIds.length) throw lockLost();

  const artifacts = await purgeRegistrationArtifacts(registrationIds, session);

  // Reminder scheduling only. Financial fields, and updatedAt (shown as the
  // paid date in the student journey), stay exactly as they were.
  await Payment.updateMany(
    { registrationId: { $in: registrationIds } },
    {
      $set: {
        remindersStopped: true,
        reminderNextAt: null,
        reminderLeaseUntil: null,
        reminderTokenHash: "",
      },
    },
    { session, timestamps: false }
  );

  // The verified recipient disappears with the registration.
  const receiptsNeedingReview = await flagUndeliveredReceipts(
    { registrationId: { $in: registrationIds } },
    session
  );

  const students = await Student.find({
    $or: [
      { _id: { $in: registrations.flatMap((r) => (r.student ? [r.student] : [])) } },
      { studentId: { $in: registrations.flatMap((r) => (r.studentId ? [r.studentId] : [])) } },
    ],
  })
    .session(session)
    .lean();

  const deletedEmails = [...new Set(registrations.map((r) => r.email))];

  // Older registrations may lack the `student` reference, so a student counts
  // as shared if any remaining registration matches by reference, Student ID
  // or normalized identity.
  const remaining = await Registration.find({
    $or: [
      { student: { $in: students.map((s) => s._id) } },
      { studentId: { $in: students.map((s) => s.studentId) } },
      { email: { $in: [...deletedEmails, ...students.map((s) => s.emailNormalized)] } },
    ],
  })
    .select("student studentId studentName email")
    .session(session)
    .lean();

  const usedReferences = new Set(remaining.map((r) => String(r.student ?? "")));
  const usedStudentIds = new Set(remaining.map((r) => r.studentId ?? ""));
  const usedIdentities = new Set(
    remaining.map((r) => getStudentIdentityHash(r.studentName, r.email))
  );
  const orphans = students.filter(
    (s) =>
      !usedReferences.has(String(s._id)) &&
      !usedStudentIds.has(s.studentId) &&
      !usedIdentities.has(
        getStudentIdentityHash(s.studentNameNormalized, s.emailNormalized)
      )
  );
  const orphanIds = orphans.map((s) => s._id);

  const usedEmails = new Set(remaining.map((r) => r.email));
  await SeminarPortalOTP.deleteMany(
    { emailNormalized: { $in: deletedEmails.filter((email) => !usedEmails.has(email)) } },
    { session }
  );

  const conversationIds = (
    await ChatConversation.find({ type: "private", student: { $in: orphanIds } })
      .select("_id")
      .session(session)
      .lean()
  ).map((conversation) => conversation._id);
  const inConversations = { conversation: { $in: conversationIds } };

  let attachmentCleanupsQueued = 0;
  const messagesWithFiles = await ChatMessage.find({
    ...inConversations,
    "attachments.0": { $exists: true },
  })
    .select("attachments conversation")
    .session(session)
    .lean();
  const attachmentMetadataRemoved = messagesWithFiles.reduce(
    (total, message) => total + message.attachments.length,
    0
  );

  await ChatMessage.deleteMany(inConversations, { session });

  // Storage cannot be cleaned up yet (see ChatAttachmentCleanup), so keep the
  // keys, except any that a surviving message uses or that belong to receipts.
  const attachments = messagesWithFiles.flatMap((message) =>
    message.attachments.map(({ storageKey }) => ({
      storageKey,
      conversationId: message.conversation,
      messageId: message._id,
    }))
  );
  if (attachments.length > 0) {
    const stillUsed = new Set(
      (
        await ChatMessage.find({
          "attachments.storageKey": { $in: attachments.map((a) => a.storageKey) },
        })
          .select("attachments.storageKey")
          .session(session)
          .lean()
      ).flatMap((message) => message.attachments.map((a) => a.storageKey))
    );
    const removable = attachments.filter(
      (a) => !stillUsed.has(a.storageKey) && !a.storageKey.startsWith("payment-receipts/")
    );
    await ChatAttachmentCleanup.insertMany(removable, { session });
    attachmentCleanupsQueued = removable.length;
  }

  await ChatMembership.deleteMany(inConversations, { session });
  await ChatReadState.deleteMany(inConversations, { session });
  await ChatAuditLog.deleteMany(inConversations, { session });
  await ChatConversation.deleteMany(
    { _id: { $in: conversationIds }, type: "private" },
    { session }
  );

  // No code writes memberId yet, so its format is not fixed. Both forms are
  // unique to one student and cannot be mistaken for each other.
  const orphanMemberships = {
    memberType: "student" as const,
    memberId: { $in: orphans.flatMap((s) => [String(s._id), s.studentId]) },
  };
  const joinedIds = (
    await ChatMembership.find(orphanMemberships)
      .select("conversation")
      .session(session)
      .lean()
  ).map((membership) => membership.conversation);
  const groupIds = (
    await ChatConversation.find({ _id: { $in: joinedIds }, type: "group" })
      .select("_id")
      .session(session)
      .lean()
  ).map((conversation) => conversation._id);
  const groupMemberships = await ChatMembership.deleteMany(
    { ...orphanMemberships, conversation: { $in: groupIds } },
    { session }
  );

  await Student.deleteMany({ _id: { $in: orphanIds } }, { session });

  return {
    orphanedStudentsDeleted: orphanIds.length,
    preservedSharedStudents: students.length - orphanIds.length,
    cleanup: {
      ...artifacts,
      privateConversationsDeleted: conversationIds.length,
      groupMembershipsDeleted: groupMemberships.deletedCount,
      receiptsNeedingReview,
      attachmentCleanupsQueued,
      attachmentMetadataRemoved,
      // No chat upload/storage service exists in this project, so object
      // ownership cannot be verified and no storage object is touched.
      attachmentStorageObjectsDeleted: 0,
    },
  };
};

export const bulkDeleteRegistrations = async (requestedIds: string[]) => {
  const found = await Registration.find({ _id: { $in: requestedIds } })
    .select("student studentId studentName email")
    .lean();

  if (found.length === 0) {
    throw new BulkDeleteError(
      404,
      "No matching registrations were found. They may already have been deleted."
    );
  }

  const linkedStudents = await Student.find({
    $or: [
      { _id: { $in: found.flatMap((r) => (r.student ? [r.student] : [])) } },
      { studentId: { $in: found.flatMap((r) => (r.studentId ? [r.studentId] : [])) } },
    ],
  })
    .select("studentNameNormalized emailNormalized")
    .lean();

  const identityHashes = [
    ...new Set([
      ...found.map((r) => getStudentIdentityHash(r.studentName, r.email)),
      ...linkedStudents.map((s) =>
        getStudentIdentityHash(s.studentNameNormalized, s.emailNormalized)
      ),
    ]),
  ].sort();
  const registrationIds = found
    .map((registration) => registration._id)
    .sort((a, b) => String(a).localeCompare(String(b)));

  const lifecycleLocks = new Map<string, string>();
  const paymentLocks = new Map<string, string>();

  const heartbeat = setInterval(() => {
    const logFailure = (error: unknown) =>
      console.error("Bulk delete lock renewal failed:", error);
    for (const [hash, token] of lifecycleLocks) {
      void studentLifecycleLock.renew(hash, token).catch(logFailure);
    }
    for (const [id, token] of paymentLocks) {
      void paymentOrderLock.renew(id, token).catch(logFailure);
    }
  }, HEARTBEAT_MS);

  try {
    for (const hash of identityHashes) {
      const token = await studentLifecycleLock.acquire(hash);
      if (!token) {
        throw new BulkDeleteError(
          409,
          "A selected student is being registered or deleted right now. Nothing was deleted. Please retry shortly."
        );
      }
      lifecycleLocks.set(hash, token);
    }

    for (const id of registrationIds) {
      const token = await paymentOrderLock.acquire(id);
      if (!token) {
        throw new BulkDeleteError(
          409,
          "A payment or reminder is being processed for a selected registration. Nothing was deleted. Please retry in a few minutes."
        );
      }
      paymentLocks.set(String(id), token);
    }

    const session = await mongoose.startSession();
    let result: Awaited<ReturnType<typeof deleteInTransaction>>;
    try {
      result = await session.withTransaction(
        () => deleteInTransaction(session, registrationIds, lifecycleLocks, paymentLocks),
        {
          readPreference: "primary",
          readConcern: { level: "snapshot" },
          writeConcern: { w: "majority" },
        }
      );
    } finally {
      await session.endSession();
    }

    // Remove records an unlocked writer inserted while the transaction ran.
    // Writers clean up after themselves once the commit is visible to them.
    let lateRecordSweepCompleted = true;
    try {
      await purgeRegistrationArtifacts(registrationIds);
    } catch (error) {
      lateRecordSweepCompleted = false;
      console.error("Bulk delete late-record sweep failed:", error);
    }

    const deletedRegistrationIds = registrationIds.map(String);
    return {
      deletedCount: deletedRegistrationIds.length,
      deletedRegistrationIds,
      notFoundRegistrationIds: requestedIds.filter(
        (id) => !deletedRegistrationIds.includes(id)
      ),
      orphanedStudentsDeleted: result.orphanedStudentsDeleted,
      preservedSharedStudents: result.preservedSharedStudents,
      cleanup: { ...result.cleanup, lateRecordSweepCompleted },
    };
  } finally {
    clearInterval(heartbeat);
    const releases = await Promise.allSettled([
      ...[...paymentLocks].map(([id, token]) => paymentOrderLock.release(id, token)),
      ...[...lifecycleLocks].map(([hash, token]) =>
        studentLifecycleLock.release(hash, token)
      ),
    ]);
    for (const release of releases) {
      if (release.status === "rejected") {
        // The lease expires on its own, so the lock is not held permanently.
        console.error("Bulk delete lock release failed:", release.reason);
      }
    }
  }
};
