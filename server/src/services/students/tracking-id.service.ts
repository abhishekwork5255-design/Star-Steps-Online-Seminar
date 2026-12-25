import { randomBytes } from "node:crypto";

export function generateTrackingId(): string {
  const year = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    year: "2-digit",
  }).format(new Date());

  const token = randomBytes(4).toString("hex").toUpperCase();

  return `SS-T-${year}-${token}`;
}
