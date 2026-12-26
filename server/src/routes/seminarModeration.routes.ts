import { Router } from "express";
import mongoose from "mongoose";
import { TrackSource } from "livekit-server-sdk";

import SeminarSession from "../models/SeminarSession.js";
import { currentAdmin, requireAdminSession, requirePermission } from "../middleware/adminAuth.middleware.js";
import { requireAllowedAdminOrigin } from "../middleware/adminOrigin.middleware.js";
import { recordAudit } from "../services/admin/audit.service.js";
import { getRoomService } from "../services/livekit.service.js";

const router = Router();

async function getLiveSession(sessionId: string) {
  if (!mongoose.isValidObjectId(sessionId)) return null;

  const session = await SeminarSession.findById(sessionId).lean();
  if (!session || session.status !== "live") return null;

  return session;
}

function validStudentIdentity(identity: string) {
  return identity.startsWith("student-") && identity.length <= 128;
}

// List student participants and their published tracks
router.get(
  "/admin/sessions/:sessionId/participants",
  requireAdminSession,
  requirePermission("live"),
  requireAllowedAdminOrigin,
  async (req, res) => {
    try {
      const session = await getLiveSession(String(req.params.sessionId));
      if (!session) {
        return res.status(404).json({
          success: false,
          message: "Live seminar session not found.",
        });
      }

      const participants = await getRoomService().listParticipants(session.roomName);

      return res.json({
        success: true,
        participants: participants
          .filter((p) => validStudentIdentity(p.identity))
          .map((p) => ({
            identity: p.identity,
            name: p.name || "Student",
            state: p.state,
            joinedAt: typeof p.joinedAt === "bigint" ? p.joinedAt.toString() : p.joinedAt,
            tracks: (p.tracks || []).map((t) => ({
              sid: t.sid,
              type: t.type,
              source: t.source,
              muted: t.muted,
            })),
            permission: p.permission
              ? {
                  canPublish: p.permission.canPublish,
                  canPublishData: p.permission.canPublishData,
                  canSubscribe: p.permission.canSubscribe,
                  canPublishSources: p.permission.canPublishSources,
                }
              : null,
          })),
      });
    } catch (error) {
      console.error("Unable to list seminar participants:", error);
      return res.status(502).json({
        success: false,
        message: "Unable to load seminar participants.",
      });
    }
  },
);

// Grant/revoke camera, microphone and screen-share permissions separately
router.patch(
  "/admin/sessions/:sessionId/participants/:identity/permissions",
  requireAdminSession,
  requirePermission("live"),
  requireAllowedAdminOrigin,
  async (req, res) => {
    try {
      const session = await getLiveSession(String(req.params.sessionId));
      if (!session) {
        return res.status(404).json({
          success: false,
          message: "Live seminar session not found.",
        });
      }

      const identity = String(req.params.identity || "");
      if (!validStudentIdentity(identity)) {
        return res.status(400).json({
          success: false,
          message: "Invalid student identity.",
        });
      }

      const { allowCamera, allowMicrophone, allowScreenShare } = req.body || {};
      if (
        typeof allowCamera !== "boolean" ||
        typeof allowMicrophone !== "boolean" ||
        typeof allowScreenShare !== "boolean"
      ) {
        return res.status(400).json({
          success: false,
          message: "All three permission values must be boolean.",
        });
      }

      const service = getRoomService();
      const current = await service.getParticipant(session.roomName, identity);

      if (!validStudentIdentity(current.identity)) {
        return res.status(403).json({
          success: false,
          message: "Only student permissions can be changed.",
        });
      }

      const sources = [];
      if (allowCamera) sources.push(TrackSource.CAMERA);
      if (allowMicrophone) sources.push(TrackSource.MICROPHONE);
      if (allowScreenShare) {
        sources.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO);
      }

      const updated = await service.updateParticipant(
        session.roomName,
        identity,
        undefined,
        {
          canPublish: sources.length > 0,
          canPublishSources: sources,
          canPublishData: true,
          canSubscribe: true,
        },
      );

      return res.json({
        success: true,
        message: "Student permissions updated.",
        participant: {
          identity: updated.identity,
          name: updated.name,
          permission: updated.permission,
        },
      });
    } catch (error) {
      console.error("Unable to update student permissions:", error);
      return res.status(502).json({
        success: false,
        message: "Unable to update student permissions.",
      });
    }
  },
);

// Host can mute a currently published student microphone track
router.post(
  "/admin/sessions/:sessionId/participants/:identity/mute",
  requireAdminSession,
  requirePermission("live"),
  requireAllowedAdminOrigin,
  async (req, res) => {
    try {
      const session = await getLiveSession(String(req.params.sessionId));
      if (!session) {
        return res.status(404).json({
          success: false,
          message: "Live seminar session not found.",
        });
      }

      const identity = String(req.params.identity || "");
      const trackSid = typeof req.body?.trackSid === "string"
        ? req.body.trackSid
        : "";

      if (!validStudentIdentity(identity) || !trackSid) {
        return res.status(400).json({
          success: false,
          message: "Valid student identity and microphone trackSid are required.",
        });
      }

      const service = getRoomService();
      const participant = await service.getParticipant(session.roomName, identity);

      const microphone = (participant.tracks || []).find(
        (track) =>
          track.sid === trackSid &&
          track.source === TrackSource.MICROPHONE,
      );

      if (!microphone) {
        return res.status(404).json({
          success: false,
          message: "Student microphone track not found.",
        });
      }

      await service.mutePublishedTrack(
        session.roomName,
        identity,
        trackSid,
        true,
      );

      return res.json({
        success: true,
        message: "Student microphone muted.",
      });
    } catch (error) {
      console.error("Unable to mute student microphone:", error);
      return res.status(502).json({
        success: false,
        message: "Unable to mute student microphone.",
      });
    }
  },
);

// Remove a student from the live room
router.delete(
  "/admin/sessions/:sessionId/participants/:identity",
  requireAdminSession,
  requirePermission("live"),
  requireAllowedAdminOrigin,
  async (req, res) => {
    try {
      const session = await getLiveSession(String(req.params.sessionId));
      if (!session) {
        return res.status(404).json({
          success: false,
          message: "Live seminar session not found.",
        });
      }

      const identity = String(req.params.identity || "");
      if (!validStudentIdentity(identity)) {
        return res.status(400).json({
          success: false,
          message: "Invalid student identity.",
        });
      }

      await getRoomService().removeParticipant(session.roomName, identity);
      await recordAudit(currentAdmin(res), {
        action: "live.participant_removed", targetType: "registration", targetId: identity.slice("student-".length),
        metadata: { sessionId: String(session._id) },
      });

      return res.json({
        success: true,
        message: "Student removed from the seminar.",
      });
    } catch (error) {
      console.error("Unable to remove seminar participant:", error);
      return res.status(502).json({
        success: false,
        message: "Unable to remove student from the seminar.",
      });
    }
  },
);

export default router;
