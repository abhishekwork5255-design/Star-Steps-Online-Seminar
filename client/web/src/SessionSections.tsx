import type { ReactNode } from "react";
import { Play, Radio, RefreshCw, SlidersHorizontal, Square, Video } from "lucide-react";
import { formatDuration, formatMoment, type AttendanceTotals, type SessionState } from "./seminarSessions";

export interface SeminarSlot {
  seminarName: string;
  seminarDate: string;
  seminarTime: string;
  seminarSlot: string;
}

interface Schedule extends SeminarSlot {
  state: SessionState;
  timezone: string;
  startsAt: string | null;
  /** Seats for students. Unknown for sessions from before managed seminars. */
  seats: number | null;
  published: boolean | null;
  registrationOpen: boolean | null;
  registered: number;
}

export interface Session extends Schedule {
  _id: string;
  roomName: string;
  status: "scheduled" | "live" | "ended";
  /** Everyone in the room, with the host. */
  capacity: number;
  currentRunId?: string;
  /** Null if LiveKit gave no answer. */
  participantCount: number | null;
  attendance: AttendanceTotals;
  runs: Array<{
    runId: string;
    runNumber: number;
    startedAt: string;
    endedAt: string | null;
    state: "live" | "completed";
    attendance: AttendanceTotals;
  }>;
  history: Array<{ action: string; actorName: string; at: string }>;
}

export interface SeminarWithoutSession extends Schedule {
  seminarId: string;
  cancelReason: string;
}

interface Props {
  sessions: Session[];
  withoutSession: SeminarWithoutSession[];
  loading: boolean;
  busy: boolean;
  activeId?: string;
  onRefresh: () => void;
  onCreate: (slot: SeminarSlot) => void;
  onStart: (session: Session) => void;
  onEnd: (session: Session) => void;
  onJoin: (session: Session) => void;
  onControl: (session: Session) => void;
  /** Controls of the live room, directly below the live sessions. */
  roomControls: ReactNode;
  createForm: ReactNode;
}

const HISTORY_LABEL: Record<string, string> = { "live.started": "Started", "live.ended": "Ended" };

const capacityOf = (item: Schedule & { capacity?: number }) =>
  item.seats !== null ? `${item.seats} students` : `${item.capacity ?? 101}, with the host`;

const attended = ({ students }: AttendanceTotals) => `${students} ${students === 1 ? "student" : "students"}`;

function registrationStatus(item: Schedule) {
  if (item.published === null) return { label: "Not tracked", tone: "neutral" };
  if (!item.published) return { label: "Not published", tone: "pending" };
  if (!item.registrationOpen) return { label: "Closed", tone: "pending" };
  if (item.startsAt && new Date(item.startsAt) <= new Date()) return { label: "Closed, start time passed", tone: "pending" };
  if (item.seats !== null && item.registered >= item.seats) return { label: "Full", tone: "pending" };
  return { label: "Open", tone: "" };
}

/** Earlier runs, and who started and ended the session. */
function RunHistory({ session }: { session: Session }) {
  const earlier = session.runs.filter((run) => run.state === "completed").reverse();
  if (earlier.length === 0 && session.history.length === 0) return <>No runs recorded</>;
  return (
    <details className="ss-run-history">
      <summary>{earlier.length} completed {earlier.length === 1 ? "run" : "runs"}</summary>
      {earlier.map((run) => (
        <p key={run.runId}>
          <b>Run {run.runNumber}</b>
          {formatMoment(run.startedAt, session.timezone)} to {run.endedAt ? formatMoment(run.endedAt, session.timezone) : "an unrecorded end"}
          <span>{attended(run.attendance)} attended</span>
        </p>
      ))}
      {session.history.length > 0 && (
        <p>
          <b>Administrative history</b>
          {session.history.map((entry, index) => (
            <span key={`${entry.at}-${index}`}>
              {HISTORY_LABEL[entry.action] ?? entry.action} by {entry.actorName || "an administrator"}, {formatMoment(entry.at, session.timezone)}
            </span>
          ))}
        </p>
      )}
    </details>
  );
}

function SectionHead({ title, text, count, children }: { title: ReactNode; text: string; count: number; children?: ReactNode }) {
  return (
    <div className="ss-panel-head">
      <div>
        <h2>{title} <span className="ss-count">{count}</span></h2>
        <p>{text}</p>
      </div>
      {children}
    </div>
  );
}

export default function SessionSections({
  sessions, withoutSession, loading, busy, activeId, onRefresh, onCreate, onStart, onEnd, onJoin, onControl, roomControls, createForm,
}: Props) {
  const inState = (...states: SessionState[]) => ({
    ready: sessions.filter((item) => states.includes(item.state)),
    missing: withoutSession.filter((item) => states.includes(item.state)),
  });
  const live = inState("live").ready;
  const upcoming = inState("scheduled");
  const completed = inState("completed").ready
    .sort((a, b) => (b.runs.at(-1)?.startedAt ?? "").localeCompare(a.runs.at(-1)?.startedAt ?? ""));
  const closed = inState("cancelled", "not_held");

  // The server refuses these too. The reason is shown instead of an error.
  const startButton = (session: Session, label: string) => (
    <>
      <button
        className="ss-primary"
        disabled={busy || session.published === false}
        onClick={() => onStart(session)}
        title={label === "Restart" ? "Start a new run in the same seminar room" : undefined}
      >
        <Play size={14} /> {label}
      </button>
      {session.published === false && <small>Publish the seminar first.</small>}
    </>
  );
  const createButton = (item: SeminarWithoutSession) => (
    <>
      <button className="ss-secondary" disabled={busy || item.registered === 0} onClick={() => onCreate(item)}>
        <Video size={14} /> Create session
      </button>
      {item.registered === 0 && <small>Needs a registered student.</small>}
    </>
  );
  const dateCell = (item: Schedule) => (
    <td data-label="Date / Time">{item.seminarSlot}{!item.startsAt && <small>{item.seminarDate} · {item.seminarTime}</small>}</td>
  );

  return (
    <>
      <section className={`ss-panel${live.length ? " ss-live-now" : ""}`}>
        <SectionHead
          title={<><Radio size={18} /> Live now</>} count={live.length}
          text="Sessions a host has started and not ended."
        >
          <button className="ss-secondary" onClick={onRefresh} disabled={loading}>
            <RefreshCw size={15} className={loading ? "ss-spin" : ""} /> Refresh
          </button>
        </SectionHead>
        {live.length === 0 ? (
          <div className="ss-empty"><Radio size={22} /><b>{loading ? "Loading sessions" : "No session is live"}</b></div>
        ) : (
          <div className="ss-live-cards">
            {live.map((session) => {
              const run = session.runs.find((item) => item.state === "live");
              return (
                <article key={session._id} className={activeId === session._id && live.length > 1 ? "active" : ""}>
                  <div className="ss-live-card-head">
                    <h3>{session.seminarName}</h3>
                    <span className="ss-status live">Live</span>
                  </div>
                  <small>{session.seminarSlot}</small>
                  <dl>
                    <div><dt>Started</dt><dd>{formatMoment(run?.startedAt, session.timezone)}{run && ` · Run ${run.runNumber}`}</dd></div>
                    <div><dt>Students in the room</dt><dd>{session.participantCount ?? "Not available"}</dd></div>
                    <div><dt>Capacity</dt><dd>{capacityOf(session)}</dd></div>
                    <div><dt>Attended this run</dt><dd>{run ? attended(run.attendance) : "Not recorded"}</dd></div>
                  </dl>
                  <div className="ss-live-actions">
                    <button className="ss-primary" disabled={busy} onClick={() => onJoin(session)}><Video size={14} /> Join host</button>
                    <button className="ss-secondary" disabled={busy} onClick={() => onEnd(session)}><Square size={14} /> End</button>
                    {live.length > 1 && (
                      <button className="ss-secondary" aria-pressed={activeId === session._id} onClick={() => onControl(session)}>
                        <SlidersHorizontal size={14} /> {activeId === session._id ? "Controls shown below" : "Show controls"}
                      </button>
                    )}
                  </div>
                  {session.runs.length > 1 && <RunHistory session={session} />}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {roomControls}

      <section className="ss-panel">
        <SectionHead
          title="Upcoming sessions" count={upcoming.ready.length + upcoming.missing.length}
          text="Not started yet. A session becomes live only when a host starts it."
        />
        {upcoming.ready.length + upcoming.missing.length === 0 ? (
          <div className="ss-empty"><Video size={22} /><b>No upcoming sessions</b></div>
        ) : (
          <div className="ss-table-wrap">
            <table className="ss-table">
              <thead><tr><th>Seminar</th><th>Date / Time</th><th>Capacity</th><th>Registration</th><th>Actions</th></tr></thead>
              <tbody>
                {[...upcoming.ready, ...upcoming.missing]
                  .sort((a, b) => (a.startsAt ?? "9").localeCompare(b.startsAt ?? "9"))
                  .map((item) => {
                    const registration = registrationStatus(item);
                    return (
                      <tr key={"_id" in item ? item._id : item.seminarId}>
                        <td data-label="Seminar"><b>{item.seminarName}</b><small>{"_id" in item ? "Room ready to start" : "No session created yet"}</small></td>
                        {dateCell(item)}
                        <td data-label="Capacity">{capacityOf(item)}</td>
                        <td data-label="Registration"><span className={`ss-status ${registration.tone}`}>{registration.label}</span><small>{item.registered} registered</small></td>
                        <td data-label="Actions">{"_id" in item ? startButton(item, "Start") : createButton(item)}</td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        )}
        {createForm}
      </section>

      <section className="ss-panel">
        <SectionHead title="Completed sessions" count={completed.length} text="Ended by a host. Attendance and earlier runs are kept." />
        {completed.length === 0 ? (
          <div className="ss-empty"><b>No completed sessions</b></div>
        ) : (
          <div className="ss-table-wrap">
            <table className="ss-table">
              <thead><tr><th>Seminar</th><th>Date / Time</th><th>Participants</th><th>Attendance</th><th>Runs and history</th><th>Actions</th></tr></thead>
              <tbody>
                {completed.map((session) => {
                  const { students, visits, seconds } = session.attendance;
                  return (
                    <tr key={session._id}>
                      <td data-label="Seminar"><b>{session.seminarName}</b><span className="ss-status neutral">Completed</span></td>
                      {dateCell(session)}
                      <td data-label="Participants">{attended(session.attendance)}<small>{session.registered} registered</small></td>
                      <td data-label="Attendance">
                        {students === 0 ? "None recorded" : <>{formatDuration(seconds / students)} on average<small>{visits} {visits === 1 ? "visit" : "visits"}</small></>}
                      </td>
                      <td data-label="Runs and history"><RunHistory session={session} /></td>
                      <td data-label="Actions">{startButton(session, "Restart")}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {closed.ready.length + closed.missing.length > 0 && (
        <section className="ss-panel">
          <SectionHead
            title="Cancelled and not held" count={closed.ready.length + closed.missing.length}
            text="Cancelled seminars, and seminars whose time passed without a host starting them."
          />
          <div className="ss-table-wrap">
            <table className="ss-table">
              <thead><tr><th>Seminar</th><th>Date / Time</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                {[...closed.ready, ...closed.missing].map((item) => (
                  <tr key={"_id" in item ? item._id : item.seminarId}>
                    <td data-label="Seminar"><b>{item.seminarName}</b></td>
                    {dateCell(item)}
                    <td data-label="Status">
                      <span className={`ss-status ${item.state === "cancelled" ? "cancelled" : "pending"}`}>{item.state === "cancelled" ? "Cancelled" : "Not held"}</span>
                      {"cancelReason" in item && item.cancelReason && <small>{item.cancelReason}</small>}
                    </td>
                    <td data-label="Actions">
                      {item.state === "cancelled" ? "None" : "_id" in item ? startButton(item, "Start") : createButton(item)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
