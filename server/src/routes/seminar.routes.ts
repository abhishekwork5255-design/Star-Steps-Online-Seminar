import { Router, type Request, type Response } from "express";
import { z } from "zod";
import type { Types } from "mongoose";
import { currentAdmin, requireAdminSession, requirePermission } from "../middleware/adminAuth.middleware.js";
import { actorLabel, recordAudit } from "../services/admin/audit.service.js";
import { startSeminarNotices } from "../services/notifications/notification-job.service.js";
import { requireAllowedAdminOrigin } from "../middleware/adminOrigin.middleware.js";
import { MAX_SEMINAR_CAPACITY } from "../models/Seminar.js";
import { isTimeZone } from "../services/seminars/seminar-time.js";
import {
  SeminarError,
  cancelSeminar,
  createSeminar,
  deleteSeminar,
  describeForAdmin,
  listAdminSeminars,
  listPublicSeminars,
  listSeminarRegistrations,
  setSeminarVisibility,
  updateSeminar,
} from "../services/seminars/seminar.service.js";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter a valid time.");

const seminarSchema = z.object({
  title: z.string().trim().min(3, "The title needs at least 3 characters.").max(150),
  description: z.string().trim().max(2000),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date."),
  startTime: time,
  endTime: time,
  timezone: z.string().max(64).refine(isTimeZone, "Select a valid timezone."),
  capacity: z.number().int("Capacity must be a whole number.")
    .min(1, "Capacity must be at least 1.")
    .max(MAX_SEMINAR_CAPACITY, `Capacity can be at most ${MAX_SEMINAR_CAPACITY}, the size of the live room.`),
}).strict();

const createSchema = seminarSchema.extend({
  description: seminarSchema.shape.description.default(""),
  timezone: seminarSchema.shape.timezone.default("Asia/Kolkata"),
});
const updateSchema = seminarSchema.partial();
const cancelSchema = z.object({ reason: z.string().trim().max(500).default("") }).strict();

const parse = <T>(schema: z.ZodType<T>, body: unknown): T => {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = String(issue.path[0] ?? "");
  const custom = /^(Enter|Select|Capacity|The title)/.test(issue.message);
  throw new SeminarError(400, custom ? issue.message : field ? `The ${field} is missing or not valid.` : "The request is not valid.");
};

const seminarId = (req: Request) => {
  const id = String(req.params.seminarId);
  if (!/^[a-f0-9]{24}$/i.test(id)) throw new SeminarError(400, "Invalid seminar ID.");
  return id;
};

const handle = (action: (req: Request, res: Response) => Promise<unknown>) =>
  async (req: Request, res: Response) => {
    try {
      await action(req, res);
    } catch (error) {
      if (error instanceof SeminarError) {
        res.status(error.status).json({ success: false, message: error.message });
        return;
      }
      console.error("Seminar request failed:", error);
      res.status(500).json({ success: false, message: "The seminar request could not be completed." });
    }
  };

/** PUBLIC: /api/v1/seminars */
export const publicSeminarRouter = Router();

publicSeminarRouter.get("/", handle(async (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, seminars: await listPublicSeminars() });
}));

/** ADMIN: /api/v1/admin/seminars */
const router = Router();
router.use(requireAdminSession);
router.use(requireAllowedAdminOrigin);
const mayManage = requirePermission("seminars");

const audit = (res: Response, action: string, id: unknown, metadata: Record<string, unknown> = {}) =>
  recordAudit(currentAdmin(res), { action: `seminar.${action}`, targetType: "seminar", targetId: id, metadata });

router.get("/", requirePermission("seminars", "live"), handle(async (_req, res) => {
  res.json({ success: true, seminars: await listAdminSeminars() });
}));

router.post("/", mayManage, handle(async (req, res) => {
  const [seminar] = await describeForAdmin([await createSeminar(parse(createSchema, req.body))]);
  await audit(res, "created", seminar.id, { title: seminar.title, schedule: seminar.schedule, capacity: seminar.capacity });
  res.status(201).json({ success: true, seminar });
}));

router.get("/:seminarId/registrations", requirePermission("seminars", "registrations"), handle(async (req, res) => {
  res.json({ success: true, registrations: await listSeminarRegistrations(seminarId(req)) });
}));

router.patch("/:seminarId", mayManage, handle(async (req, res) => {
  const changes = parse(updateSchema, req.body);
  const { seminar: saved, rescheduled, before, after, notices } =
    await updateSeminar(seminarId(req), changes, actorLabel(currentAdmin(res)));
  if (notices.email + notices.whatsapp) void startSeminarNotices(saved._id as Types.ObjectId);
  await audit(res, rescheduled ? "rescheduled" : "updated", saved._id, {
    title: saved.title, fields: Object.keys(changes),
    ...(rescheduled ? { from: before.seminarSlot, to: after.seminarSlot, notices } : {}),
  });
  const [seminar] = await describeForAdmin([saved]);
  res.json({ success: true, seminar, rescheduled, notices });
}));

const visibilityActions = {
  publish: { change: { published: true }, event: "published" },
  unpublish: { change: { published: false }, event: "unpublished" },
  "open-registration": { change: { registrationOpen: true }, event: "registration_opened" },
  "close-registration": { change: { registrationOpen: false }, event: "registration_closed" },
};
for (const [action, { change, event }] of Object.entries(visibilityActions)) {
  router.post(`/:seminarId/${action}`, mayManage, handle(async (req, res) => {
    const [seminar] = await describeForAdmin([await setSeminarVisibility(seminarId(req), change)]);
    await audit(res, event, seminar.id, { title: seminar.title });
    res.json({ success: true, seminar });
  }));
}

router.post("/:seminarId/cancel", mayManage, handle(async (req, res) => {
  const { reason } = parse(cancelSchema, req.body);
  const { seminar, ...result } = await cancelSeminar(seminarId(req), reason, actorLabel(currentAdmin(res)));
  if (result.notices.email + result.notices.whatsapp) void startSeminarNotices(seminar._id as Types.ObjectId);
  await audit(res, "cancelled", seminar._id, { title: seminar.title, reason, ...result });
  const [described] = await describeForAdmin([seminar]);
  res.json({ success: true, seminar: described, ...result });
}));

router.delete("/:seminarId", mayManage, handle(async (req, res) => {
  await deleteSeminar(seminarId(req));
  await audit(res, "deleted", seminarId(req));
  res.json({ success: true });
}));

export default router;
