import { Router, type Request } from "express";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { WebhookReceiver } from "livekit-server-sdk";

import Registration from "../models/Registration.js";
import Payment from "../models/Payment.js";
import SeminarSession from "../models/SeminarSession.js";
import SeminarAttendance from "../models/SeminarAttendance.js";
import RegistrationJourneyEvent from "../models/RegistrationJourneyEvent.js";
import { purgeArtifactsIfRegistrationDeleted } from "../services/registrations/registration-artifacts.service.js";
import { requireAdminSession } from "../middleware/adminAuth.middleware.js";
import { requireSeminarStudent } from "../middleware/seminarPortalAuth.middleware.js";
import {
  createParticipantToken,
  createRoomIfMissing,
  getRoomService,
} from "../services/livekit.service.js";

const router = Router();

function sameSeminar(
  registration: {
    seminarName: string;
    seminarDate: string;
    seminarTime: string;
    seminarSlot: string;
  },
  session: {
    seminarName: string;
    seminarDate: string;
    seminarTime: string;
    seminarSlot: string;
  }
) {
  return (
    registration.seminarName === session.seminarName &&
    registration.seminarDate === session.seminarDate &&
    registration.seminarTime === session.seminarTime &&
    registration.seminarSlot === session.seminarSlot
  );
}


async function recordJourneyEvent(input: {
  registration: {
    _id: mongoose.Types.ObjectId;
    trackingId?: string;
    studentId?: string;
  };
  stage: string;
  event: string;
  description: string;
  idempotencyKey: string;
  occurredAt?: Date;
  metadata?: Record<string, unknown>;
}) {
  if (input.registration.trackingId) await RegistrationJourneyEvent.updateOne(
    { idempotencyKey: input.idempotencyKey },
    {
      $setOnInsert: {
        registrationId: input.registration._id,
        trackingId: input.registration.trackingId,
        studentId: input.registration.studentId || "",
        stage: input.stage,
        event: input.event,
        description: input.description,
        source: "system",
        actor: "system",
        metadata: input.metadata || {},
        occurredAt: input.occurredAt || new Date(),
      },
    },
    { upsert: true }
  );

  // The registration may have been permanently deleted during this request.
  await purgeArtifactsIfRegistrationDeleted(input.registration._id);
}

// LIVEKIT: signed webhook for reliable student attendance
router.post("/webhook", async (req: Request & { rawBody?: Buffer }, res) => {
  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;
  const rawBody = req.rawBody;

  if (!apiKey || !apiSecret || !rawBody?.length) {
    return res.status(400).json({
      success: false,
      message: "Webhook configuration or raw request body is missing.",
    });
  }

  let event;
  try {
    const receiver = new WebhookReceiver(apiKey, apiSecret);
    event = await receiver.receive(
      rawBody.toString("utf8"),
      // Not the SDK's authorizeHeader constant: that is "Authorize", which LiveKit does not send.
      req.get("Authorization"),
    );
  } catch (error) {
    console.warn("Rejected invalid LiveKit webhook:", error instanceof Error ? error.message : "verification failed");
    return res.status(401).json({
      success: false,
      message: "Invalid LiveKit webhook signature.",
    });
  }

  if (
    event.event !== "participant_joined" &&
    event.event !== "participant_left" &&
    event.event !== "participant_connection_aborted"
  ) {
    return res.status(200).json({ success: true, ignored: true });
  }

  const roomName = event.room?.name;
  const participant = event.participant;

  if (!roomName || !participant?.identity || !participant.metadata || !event.id) {
    return res.status(200).json({ success: true, ignored: true });
  }

  let metadata: Record<string, unknown>;
  try {
    metadata = JSON.parse(participant.metadata);
  } catch {
    return res.status(200).json({ success: true, ignored: true });
  }

  const sessionId = String(metadata.sessionId || "");
  const runId = String(metadata.runId || "");
  const registrationId = String(metadata.registrationId || "");

  if (
    metadata.role !== "student" ||
    !mongoose.isValidObjectId(sessionId) ||
    !mongoose.isValidObjectId(registrationId) ||
    !runId ||
    participant.identity !== `student-${registrationId}`
  ) {
    return res.status(200).json({ success: true, ignored: true });
  }

  try {
    const session = await SeminarSession.findOne({
      _id: sessionId,
      roomName,
      "runs.runId": runId,
    }).lean();

    if (!session) {
      return res.status(200).json({ success: true, ignored: true });
    }

    const registration = await Registration.findOne({
      _id: registrationId,
      status: "registered",
    }).lean();

    if (!registration || !sameSeminar(registration, session)) {
      return res.status(200).json({ success: true, ignored: true });
    }

    const payment = await Payment.findOne({
      registrationId: registration._id,
      status: "paid",
    }).select("_id").lean();

    if (!payment) {
      return res.status(200).json({ success: true, ignored: true });
    }

    const eventTime = event.createdAt
      ? new Date(Number(event.createdAt) * 1000)
      : new Date();

    if (event.event === "participant_joined") {
      const run = session.runs.find((item) => item.runId === runId);
      if (!run) {
        return res.status(200).json({ success: true, ignored: true });
      }

      const joinedAt = participant.joinedAtMs && participant.joinedAtMs > 0n
        ? new Date(Number(participant.joinedAtMs))
        : eventTime;

      try {
        await SeminarAttendance.create({
          sessionId: session._id,
          runId,
          runNumber: run.runNumber,
          registrationId: registration._id,
          studentId: registration.studentId || "",
          studentName: registration.studentName,
          participantIdentity: participant.identity,
          joinedAt,
          status: "joined",
          joinEventId: event.id,
        });
      } catch (error) {
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          (error as { code?: number }).code === 11000
        ) {
          try {
            await recordJourneyEvent({
              registration,
              stage: "Seminar Joined",
              event: "seminar.participant_joined",
              description: "Student joined the live seminar.",
              idempotencyKey: `livekit-join:${event.id}`,
              occurredAt: joinedAt,
              metadata: { sessionId, runId, livekitEventId: event.id },
            });
          } catch (journeyError) {
            console.error("Join journey event recording failed:", journeyError);
          }
          return res.status(200).json({ success: true, duplicate: true });
        }
        throw error;
      }

      try {
        await recordJourneyEvent({
          registration,
          stage: "Seminar Joined",
          event: "seminar.participant_joined",
          description: "Student joined the live seminar.",
          idempotencyKey: `livekit-join:${event.id}`,
          occurredAt: joinedAt,
          metadata: { sessionId, runId, livekitEventId: event.id },
        });
      } catch (journeyError) {
        console.error("Join journey event recording failed:", journeyError);
      }

      return res.status(200).json({ success: true, recorded: "joined" });
    }

    const leftAt = eventTime;
    const participantJoinedAt = participant.joinedAtMs && participant.joinedAtMs > 0n
      ? new Date(Number(participant.joinedAtMs))
      : undefined;
    const openAttendance = await SeminarAttendance.findOne({
      sessionId: session._id,
      runId,
      registrationId: registration._id,
      participantIdentity: participant.identity,
      status: "joined",
      leftAt: { $exists: false },
      ...(participantJoinedAt ? { joinedAt: participantJoinedAt } : {}),
    }).sort({ joinedAt: -1 });

    if (!openAttendance) {
      return res.status(200).json({ success: true, ignored: true });
    }

    const durationSeconds = Math.max(
      0,
      Math.floor((leftAt.getTime() - openAttendance.joinedAt.getTime()) / 1000),
    );

    const updated = await SeminarAttendance.findOneAndUpdate(
      {
        _id: openAttendance._id,
        status: "joined",
        leftAt: { $exists: false },
      },
      {
        $set: {
          leftAt,
          durationSeconds,
          status: "left",
          leaveEventId: event.id,
        },
      },
      { returnDocument: "after" },
    );

    if (updated) {
      try {
        await recordJourneyEvent({
          registration,
          stage: "Seminar Left",
          event: "seminar.participant_left",
          description: "Student left the live seminar.",
          idempotencyKey: `livekit-leave:${event.id}`,
          occurredAt: leftAt,
          metadata: {
            sessionId,
            runId,
            durationSeconds,
            livekitEventId: event.id,
          },
        });
      } catch (journeyError) {
        console.error("Leave journey event recording failed:", journeyError);
      }
    }

    return res.status(200).json({
      success: true,
      recorded: updated ? "left" : "already_closed",
    });
  } catch (error) {
    console.error("Unable to process LiveKit attendance webhook:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to process attendance event.",
    });
  }
});

// ADMIN: list sessions
router.get("/admin/sessions", requireAdminSession, async (_req, res) => {
  try {
    const sessions = await SeminarSession.find()
      .sort({ seminarDate: 1, seminarTime: 1 })
      .lean();

    return res.json({ success: true, sessions });
  } catch (error) {
    console.error("Unable to list seminar sessions:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to load seminar sessions.",
    });
  }
});

// ADMIN: create a scheduled session for an existing registered seminar slot
router.post("/admin/sessions", requireAdminSession, async (req, res) => {
  try {
    const { seminarName, seminarDate, seminarTime, seminarSlot } = req.body || {};

    if (
      ![seminarName, seminarDate, seminarTime, seminarSlot].every(
        (value) => typeof value === "string" && value.trim().length > 0
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "Seminar name, date, time and slot are required.",
      });
    }

    const details = {
      seminarName: seminarName.trim(),
      seminarDate: seminarDate.trim(),
      seminarTime: seminarTime.trim(),
      seminarSlot: seminarSlot.trim(),
    };

    const matchingRegistration = await Registration.findOne({
      ...details,
      status: "registered",
    }).select("_id");

    if (!matchingRegistration) {
      return res.status(404).json({
        success: false,
        message: "No active registration exists for this seminar slot.",
      });
    }

    const existing = await SeminarSession.findOne(details);
    if (existing) {
      return res.status(409).json({
        success: false,
        message: "A session already exists for this seminar slot.",
        session: existing,
      });
    }

    const session = await SeminarSession.create({
      ...details,
      roomName: `starsteps-${randomUUID()}`,
      capacity: 101,
      status: "scheduled",
    });

    return res.status(201).json({ success: true, session });
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: number }).code === 11000
    ) {
      return res.status(409).json({
        success: false,
        message: "A session already exists for this seminar slot.",
      });
    }

    console.error("Unable to create seminar session:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to create seminar session.",
    });
  }
});

// ADMIN: start a session and create its LiveKit room
router.post("/admin/sessions/:sessionId/start", requireAdminSession, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.sessionId)) {
      return res.status(400).json({ success: false, message: "Invalid session ID." });
    }

    const session = await SeminarSession.findById(req.params.sessionId);
    if (!session) {
      return res.status(404).json({ success: false, message: "Session not found." });
    }

    if (session.status !== "live") {
      await createRoomIfMissing(session.roomName, session.capacity || 101);

      const now = new Date();
      const runId = randomUUID();
      const nextRunNumber = (session.runs?.length || 0) + 1;

      session.runs = session.runs || [];
      session.runs.push({
        runId,
        runNumber: nextRunNumber,
        startedAt: now,
        status: "live",
      });
      session.currentRunId = runId;
      session.status = "live";
      session.startedAt = now;
      session.endedAt = undefined;
      session.capacity = 101;
      await session.save();
    } else {
      await createRoomIfMissing(session.roomName, session.capacity || 101);
    }

    return res.json({
      success: true,
      message: "Seminar session is live.",
      session,
    });
  } catch (error) {
    console.error("Unable to start seminar session:", error);
    return res.status(502).json({
      success: false,
      message: "Unable to start the LiveKit room. Check server configuration.",
    });
  }
});

// ADMIN: issue a host token only after the session is live
router.get(
  "/admin/sessions/:sessionId/host-token",
  requireAdminSession,
  async (req, res) => {
    try {
      if (!mongoose.isValidObjectId(req.params.sessionId)) {
        return res.status(400).json({ success: false, message: "Invalid session ID." });
      }

      const session = await SeminarSession.findById(req.params.sessionId);
      if (!session) {
        return res.status(404).json({ success: false, message: "Session not found." });
      }

      if (session.status !== "live") {
        return res.status(409).json({
          success: false,
          message: "Start the seminar before joining as host.",
        });
      }

      const token = await createParticipantToken({
        identity: "starsteps-host",
        name: "Star Steps Host",
        roomName: session.roomName,
        role: "host",
        metadata: {
          role: "host",
          sessionId: String(session._id),
          runId: session.currentRunId || "",
        },
      });

      return res.json({
        success: true,
        serverUrl: process.env.LIVEKIT_URL,
        token,
        roomName: session.roomName,
      });
    } catch (error) {
      console.error("Unable to issue host token:", error);
      return res.status(500).json({
        success: false,
        message: "Unable to create host access token.",
      });
    }
  }
);

// ADMIN: end the room and disconnect participants
router.post("/admin/sessions/:sessionId/end", requireAdminSession, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.sessionId)) {
      return res.status(400).json({ success: false, message: "Invalid session ID." });
    }

    const session = await SeminarSession.findById(req.params.sessionId);
    if (!session) {
      return res.status(404).json({ success: false, message: "Session not found." });
    }

    if (session.status === "ended") {
      return res.json({ success: true, message: "Session has already ended." });
    }

    const endedAt = new Date();

    if (session.status === "live") {
      try {
        await getRoomService().deleteRoom(session.roomName);
      } catch (error) {
        console.error("LiveKit room deletion failed while ending session:", error);
        return res.status(502).json({
          success: false,
          message: "Unable to disconnect the LiveKit room. Session remains live.",
        });
      }
    }

    session.status = "ended";
    session.endedAt = endedAt;

    if (session.currentRunId && session.runs?.length) {
      const currentRun = session.runs.find(
        (run) => run.runId === session.currentRunId
      );
      if (currentRun && currentRun.status === "live") {
        currentRun.status = "ended";
        currentRun.endedAt = endedAt;
      }
    }

    await session.save();

    try {
      const registrations = await Registration.find({
        status: "registered",
        seminarName: session.seminarName,
        seminarDate: session.seminarDate,
        seminarTime: session.seminarTime,
        seminarSlot: session.seminarSlot,
      }).select("_id trackingId studentId");

      for (const registration of registrations) {
        try {
          await recordJourneyEvent({
            registration,
            stage: "Seminar Completed",
            event: "seminar.session_ended",
            description: "The seminar session was completed.",
            idempotencyKey: `seminar-ended:${String(session._id)}:${String(registration._id)}`,
            occurredAt: endedAt,
            metadata: { sessionId: String(session._id) },
          });
        } catch (journeyError) {
          console.error(
            "Seminar completion journey event recording failed:",
            String(registration._id),
            journeyError
          );
        }
      }
    } catch (journeyError) {
      console.error("Seminar completion journey lookup failed:", journeyError);
    }

    return res.json({ success: true, message: "Seminar session ended.", session });
  } catch (error) {
    console.error("Unable to end seminar session:", error);
    return res.status(502).json({
      success: false,
      message: "Unable to end the LiveKit room.",
    });
  }
});

// STUDENT: show session status and attendance for an owned paid registration
router.get("/student/sessions", requireSeminarStudent, async (req, res) => {
  try {
    const email = String(res.locals.studentPortalEmail || "").trim().toLowerCase();
    const registrationId = String(req.query.registrationId || "");

    if (!mongoose.isValidObjectId(registrationId)) {
      return res.status(400).json({
        success: false,
        message: "A valid registrationId query parameter is required.",
      });
    }

    const registration = await Registration.findOne({
      _id: registrationId,
      email,
      status: "registered",
    }).lean();

    if (!registration) {
      return res.status(404).json({
        success: false,
        message: "Eligible registration not found.",
      });
    }

    const payment = await Payment.findOne({
      registrationId: registration._id,
      status: "paid",
    }).select("_id").lean();

    if (!payment) {
      return res.status(403).json({
        success: false,
        message: "Confirmed payment is required.",
      });
    }

    const sessions = await SeminarSession.find().lean();
    const matching = sessions.filter((session) => sameSeminar(registration, session));

    const eligible = await Promise.all(matching.map(async (session) => {
      const attendance = await SeminarAttendance.find({
        sessionId: session._id,
        registrationId: registration._id,
      }).sort({ joinedAt: 1 }).lean();

      return {
        sessionId: String(session._id),
        seminarName: session.seminarName,
        seminarDate: session.seminarDate,
        seminarTime: session.seminarTime,
        seminarSlot: session.seminarSlot,
        status: session.status,
        runs: session.runs || [],
        attendance: attendance.map((item) => ({
          runId: item.runId,
          runNumber: item.runNumber,
          joinedAt: item.joinedAt,
          leftAt: item.leftAt || null,
          durationSeconds: item.durationSeconds || 0,
          status: item.status,
        })),
      };
    }));

    return res.json({ success: true, sessions: eligible });
  } catch (error) {
    console.error("Unable to load student seminar sessions:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to load seminar attendance history.",
    });
  }
});

// STUDENT: verify ownership + payment again before issuing a room token
router.post("/student/token", requireSeminarStudent, async (req, res) => {
  try {
    const { registrationId, sessionId } = req.body || {};

    if (
      !mongoose.isValidObjectId(registrationId) ||
      !mongoose.isValidObjectId(sessionId)
    ) {
      return res.status(400).json({
        success: false,
        message: "A valid registration ID and session ID are required.",
      });
    }

    const email = String(res.locals.studentPortalEmail || "").trim().toLowerCase();

    const registration = await Registration.findOne({
      _id: registrationId,
      email,
      status: "registered",
    }).lean();

    if (!registration) {
      return res.status(404).json({
        success: false,
        message: "Eligible registration not found.",
      });
    }

    const payment = await Payment.findOne({
      registrationId: registration._id,
      status: "paid",
    }).select("_id").lean();

    if (!payment) {
      return res.status(403).json({
        success: false,
        message: "Confirmed payment is required to join.",
      });
    }

    const session = await SeminarSession.findOne({
      _id: sessionId,
      status: "live",
    }).lean();

    if (!session || !sameSeminar(registration, session)) {
      return res.status(404).json({
        success: false,
        message: "No live session is available for this registration.",
      });
    }

    const token = await createParticipantToken({
      identity: `student-${String(registration._id)}`,
      name: registration.studentName,
      roomName: session.roomName,
      role: "student",
      metadata: {
        role: "student",
        registrationId: String(registration._id),
        studentId: registration.studentId || "",
        sessionId: String(session._id),
        runId: session.currentRunId || "",
      },
    });

    return res.json({
      success: true,
      serverUrl: process.env.LIVEKIT_URL,
      token,
      roomName: session.roomName,
      permissions: {
        canPublishMedia: false,
        canPublishData: true,
        canSubscribe: true,
      },
    });
  } catch (error) {
    console.error("Unable to issue student LiveKit token:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to create seminar room access.",
    });
  }
});

export default router;
