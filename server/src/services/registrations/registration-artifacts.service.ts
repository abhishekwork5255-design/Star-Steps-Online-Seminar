import type mongoose from "mongoose";
import AutomationRun from "../../models/AutomationRun.js";
import CommunicationLog from "../../models/CommunicationLog.js";
import NotificationJob from "../../models/NotificationJob.js";
import NotificationLog from "../../models/NotificationLog.js";
import Payment from "../../models/Payment.js";
import Registration from "../../models/Registration.js";
import RegistrationJourneyEvent from "../../models/RegistrationJourneyEvent.js";
import SeminarAttendance from "../../models/SeminarAttendance.js";

/**
 * Removes every record that belongs exclusively to the given registrations and
 * anonymizes payment-linked communication evidence. Payment documents are only
 * read here. Safe to run repeatedly.
 */
export const purgeRegistrationArtifacts = async (
  registrationIds: mongoose.Types.ObjectId[],
  session: mongoose.ClientSession | null = null
) => {
  const byRegistration = { registrationId: { $in: registrationIds } };
  const options = session ? { session } : {};

  // Operations are sequential: a MongoDB session cannot run them in parallel.
  const journeyEvents = await RegistrationJourneyEvent.deleteMany(byRegistration, options);
  const attendance = await SeminarAttendance.deleteMany(byRegistration, options);
  const notificationLogs = await NotificationLog.deleteMany(byRegistration, options);
  await AutomationRun.deleteMany(byRegistration, options);
  await NotificationJob.deleteMany(byRegistration, options);

  // `paymentId: null` matches both a missing and an explicitly null field.
  const communicationLogs = await CommunicationLog.deleteMany(
    { ...byRegistration, paymentId: null },
    options
  );

  const paymentIds = (
    await Payment.find(byRegistration).select("_id").session(session).lean()
  ).map((payment) => payment._id);

  const anonymizedLogs = await CommunicationLog.updateMany(
    {
      $or: [
        { ...byRegistration, paymentId: { $ne: null } },
        { paymentId: { $in: paymentIds } },
      ],
    },
    {
      $unset: {
        registrationId: "",
        studentName: "",
        recipient: "",
        message: "",
        error: "",
      },
    },
    // Keep the original updatedAt: it is part of the preserved evidence.
    { ...options, timestamps: false }
  );

  return {
    journeyEventsDeleted: journeyEvents.deletedCount,
    attendanceRecordsDeleted: attendance.deletedCount,
    notificationLogsDeleted: notificationLogs.deletedCount,
    communicationLogsDeleted: communicationLogs.deletedCount,
    communicationLogsAnonymized: anonymizedLogs.modifiedCount,
  };
};

/**
 * For code that writes registration-linked records without holding a lock
 * (email logs, attendance webhooks). Call it after the write: if the
 * registration was permanently deleted meanwhile, the late record is removed.
 */
export const purgeArtifactsIfRegistrationDeleted = async (
  registrationId: mongoose.Types.ObjectId
): Promise<void> => {
  if (await Registration.exists({ _id: registrationId })) return;
  await purgeRegistrationArtifacts([registrationId]);
};
