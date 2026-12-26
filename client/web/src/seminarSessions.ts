/** Decided by the server from the host's actions and the seminar, not from the clock. */
export type SessionState = "live" | "scheduled" | "completed" | "cancelled" | "not_held";

export interface AttendanceTotals {
  students: number;
  visits: number;
  seconds: number;
}

export interface StudentVisit {
  runId: string;
  runNumber: number;
  joinedAt: string;
  leftAt: string | null;
  durationSeconds: number;
  status: "joined" | "left";
}

export interface StudentRun {
  runId: string;
  runNumber: number;
  startedAt: string;
  endedAt: string | null;
  state: "live" | "completed";
}

export interface StudentSeminar {
  registrationId: string;
  studentId: string;
  studentName: string;
  seminarName: string;
  seminarDate: string;
  seminarTime: string;
  seminarSlot: string;
  timezone: string;
  startsAt: string | null;
  registrationStatus: string;
  access: "paid" | "granted" | "refunded" | "unpaid";
  state: SessionState;
  canJoin: boolean;
  sessionId: string | null;
  runs: StudentRun[];
  attendance: StudentVisit[];
}

const time = (value: string | null | undefined) => (value ? new Date(value).getTime() : Infinity);
const lastRun = (item: StudentSeminar) => item.runs.at(-1)?.startedAt ?? item.startsAt;

/** Each registration appears in exactly one group. */
export function groupStudentSeminars(items: StudentSeminar[]) {
  const groups = {
    live: [] as StudentSeminar[],
    upcoming: [] as StudentSeminar[],
    completed: [] as StudentSeminar[],
    other: [] as StudentSeminar[],
  };
  for (const item of items) {
    const hasSeat = item.registrationStatus === "registered";
    if (item.state === "live" && item.canJoin) groups.live.push(item);
    else if (item.state === "scheduled" && hasSeat) groups.upcoming.push(item);
    else if (item.state === "completed" && (hasSeat || item.attendance.length > 0)) groups.completed.push(item);
    else groups.other.push(item);
  }
  groups.upcoming.sort((a, b) => time(a.startsAt) - time(b.startsAt) || 0);
  groups.completed.sort((a, b) => time(lastRun(b)) - time(lastRun(a)) || 0);
  return groups;
}

/** The newest run first, each with the visits of this student. */
export function visitsByRun(item: StudentSeminar) {
  const runs = new Map(item.runs.map((run) => [run.runId, { ...run, visits: [] as StudentVisit[] }]));
  for (const visit of item.attendance) {
    const run = runs.get(visit.runId) ?? {
      runId: visit.runId, runNumber: visit.runNumber, startedAt: visit.joinedAt, endedAt: null,
      state: "completed" as const, visits: [],
    };
    run.visits.push(visit);
    runs.set(visit.runId, run);
  }
  return [...runs.values()].sort((a, b) => b.runNumber - a.runNumber);
}

/** A moment on the clock of the seminar, with its timezone, like the schedule. */
export function formatMoment(value: string | null | undefined, timeZone: string) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "Not recorded";
  return date
    .toLocaleString("en-IN", {
      timeZone, day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short",
    })
    .replace(/\b[ap]m\b/, (part) => part.toUpperCase());
}

export function formatDuration(seconds: number) {
  const safeSeconds = Math.max(0, Math.floor(seconds || 0));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${safeSeconds % 60}s`;
  return `${safeSeconds % 60}s`;
}
