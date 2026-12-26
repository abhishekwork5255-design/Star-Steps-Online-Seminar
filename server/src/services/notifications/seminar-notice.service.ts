import type { ClientSession, Types } from "mongoose";
import Automation from "../../models/Automation.js";
import NotificationJob, { type NotificationKind, type SeminarNotice } from "../../models/NotificationJob.js";
import NotificationSettings from "../../models/NotificationSettings.js";
import { isWhatsAppDryRun } from "./meta-whatsapp.service.js";

export type SeminarChange = "rescheduled" | "cancelled";

export interface NoticeChannels {
  email: boolean;
  whatsapp: boolean;
  /** Why a channel is not used, for the administrator. */
  notes: string[];
}

/** Read before the transaction, so that the seminar is locked only briefly. */
export const wantedNoticeChannels = async (change: SeminarChange): Promise<NoticeChannels> => {
  const [settings, email, whatsapp] = await Promise.all([
    NotificationSettings.findOne().lean(),
    Automation.findOne({ key: `seminar_${change}` }).lean(),
    Automation.findOne({ key: `seminar_${change}_whatsapp` }).lean(),
  ]);
  const notes: string[] = [];
  const emailOff = settings?.emailEnabled === false ? "email is switched off" : email?.active === false ? "the email automation is paused" : "";
  const whatsappOff = isWhatsAppDryRun() ? "the server is in WhatsApp dry-run mode"
    : !settings?.whatsappEnabled ? "WhatsApp is switched off"
    : !whatsapp?.active ? "the WhatsApp automation is paused" : "";
  if (emailOff) notes.push(`No emails: ${emailOff}.`);
  if (whatsappOff) notes.push(`No WhatsApp messages: ${whatsappOff}.`);
  return { email: !emailOff, whatsapp: !whatsappOff, notes };
};

/**
 * Plans one message per student and channel in the transaction that changes
 * the seminar. The key contains the change, so it cannot be planned twice.
 * Messages not delivered yet are replaced: students hear only the latest date.
 */
export const queueSeminarNotices = async (
  change: SeminarChange,
  input: {
    seminarId: Types.ObjectId;
    /** Different for every saved change of the seminar. */
    version: number;
    registrations: { _id: Types.ObjectId }[];
    notice: SeminarNotice;
    channels: NoticeChannels;
  },
  session: ClientSession
) => {
  const { seminarId, version, registrations, notice, channels } = input;
  const undelivered = {
    seminarId,
    kind: { $in: ["seminar_rescheduled_email", "seminar_rescheduled_whatsapp"] as NotificationKind[] },
    $or: [{ status: "needs_review" as const }, { status: "pending" as const, $or: [{ attempts: 0 }, { lastError: { $ne: "" } }] }],
  };
  const replaced = await NotificationJob.find(undelivered).select("kind registrationId notice").session(session).lean();
  if (replaced.length) {
    await NotificationJob.updateMany(
      { _id: { $in: replaced.map((job) => job._id) } },
      { $set: { status: "closed", nextAttemptAt: null, lastError: "Replaced by a newer change of the seminar" } },
      { session }
    );
  }

  const planned = { email: 0, whatsapp: 0 };
  const jobs = (["email", "whatsapp"] as const).filter((channel) => channels[channel]).flatMap((channel) =>
    registrations.flatMap(({ _id }) => {
      const kind = `seminar_${change}_${channel}` as NotificationKind;
      const earlier = replaced.find((job) => job.kind === kind && String(job.registrationId) === String(_id))?.notice;
      const own = { ...notice, previousSchedule: earlier?.previousSchedule || notice.previousSchedule };
      // Moved back before the student was told: there is nothing to say.
      if (change === "rescheduled" && own.previousSchedule === own.newSchedule) return [];
      planned[channel]++;
      return [{
        key: `${kind}:${seminarId}:${version}:${_id}`, kind, seminarId, registrationId: _id, notice: own,
        // The delivery that follows the change comes first. This is for a server that stopped.
        nextAttemptAt: new Date(Date.now() + 10 * 60 * 1000),
      }];
    })
  );
  if (jobs.length) await NotificationJob.insertMany(jobs, { session });
  return planned;
};
