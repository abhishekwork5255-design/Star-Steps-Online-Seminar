import type { ClientSession } from "mongoose";
import type { AdminIdentity } from "../../config/permissions.js";
import AuditLog from "../../models/AuditLog.js";
import { redact } from "../../utils/safeLogging.js";

type Actor = Pick<AdminIdentity, "id" | "name" | "shared"> | "system" | "visitor";

export interface AuditEntry {
  action: string;
  targetType?: string;
  targetId?: unknown;
  metadata?: Record<string, unknown>;
}

const SENSITIVE_KEY = /pass(word|code)|otp|token|secret|hash|cookie|authorization|signature|api.?key|card|cvv/i;
const MAX_TEXT = 500;

/** Drops fields that may hold credentials, and personal data inside texts. */
export const safeMetadata = (value: unknown, depth = 0): unknown => {
  if (typeof value === "string") return redact(value).slice(0, MAX_TEXT);
  if (value === null || ["number", "boolean", "undefined"].includes(typeof value)) return value;
  if (value instanceof Date) return value;
  if (depth >= 4) return "[shortened]";
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => safeMetadata(item, depth + 1));
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !SENSITIVE_KEY.test(key))
        .map(([key, item]) => [key, safeMetadata(item, depth + 1)])
    );
  }
  return redact(String(value)).slice(0, MAX_TEXT);
};

const describeActor = (actor: Actor) =>
  typeof actor === "string"
    ? { actorType: actor, actorId: "", actorName: "" }
    : { actorType: actor.shared ? "shared" as const : "admin" as const, actorId: actor.id ?? "", actorName: actor.name };

/**
 * Inside a transaction, the change and its entry are saved together. Without
 * one, the change is already saved, so a problem here is only reported.
 */
export const recordAudit = async (
  actor: Actor,
  { action, targetType = "", targetId, metadata = {} }: AuditEntry,
  session?: ClientSession
) => {
  const entry = {
    ...describeActor(actor),
    action,
    targetType,
    targetId: targetId === undefined || targetId === null ? "" : String(targetId),
    metadata: safeMetadata(metadata) as Record<string, unknown>,
  };
  if (session) {
    await AuditLog.create([entry], { session });
    return;
  }
  await AuditLog.create(entry).catch((error) =>
    console.error(`Audit entry ${action} could not be saved:`, error)
  );
};

/** Text stored next to a change in older history fields. */
export const actorLabel = (admin?: Pick<AdminIdentity, "id">) => (admin?.id ? `admin:${admin.id}` : "admin");
