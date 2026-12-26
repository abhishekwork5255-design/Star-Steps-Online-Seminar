import {
  formatDuration, formatMoment, groupStudentSeminars, visitsByRun, type StudentSeminar,
} from "../../seminarSessions";

const ACCESS_LABEL = {
  paid: "Paid", granted: "Access granted", refunded: "Payment refunded", unpaid: "Payment pending",
};

function accessNote(item: StudentSeminar) {
  if (item.access === "refunded") {
    return "Your payment was refunded, so live access has ended. Please contact Star Steps if this is not right.";
  }
  return item.access === "unpaid" ? "Register again with the same name and email to pay." : "";
}

/** Why a registration is in none of the main groups. */
function otherNote(item: StudentSeminar) {
  if (item.registrationStatus === "expired") {
    return "Your seat was released. If you have not paid, register again with the same name and email. If you have paid, please contact Star Steps.";
  }
  if (item.state === "cancelled") return "This seminar was cancelled. Please contact Star Steps if you have paid.";
  if (item.registrationStatus === "cancelled") return "Your registration was cancelled. Please contact Star Steps if you have paid.";
  if (item.state === "not_held") return "The scheduled time has passed and the host did not start this seminar. Please contact Star Steps.";
  if (item.state === "live" && item.access === "unpaid") {
    return `This seminar is live now, but your payment is not confirmed. ${accessNote(item)}`;
  }
  return accessNote(item) || "This seminar is not open for joining at the moment. Please contact Star Steps.";
}

function otherLabel(item: StudentSeminar) {
  if (item.registrationStatus === "expired") return "Seat released";
  if (item.state === "cancelled" || item.registrationStatus === "cancelled") return "Cancelled";
  return item.state === "not_held" ? "Not held" : ACCESS_LABEL[item.access];
}

function Details({ item }: { item: StudentSeminar }) {
  return (
    <>
      <strong>{item.seminarName}</strong>
      <small>{item.seminarSlot}</small>
      <small>{item.studentName}{item.studentId && ` · ${item.studentId}`}</small>
    </>
  );
}

function Attendance({ item }: { item: StudentSeminar }) {
  const runs = visitsByRun(item);
  if (runs.length === 0) return null;
  return (
    <div className="seminar-attendance-history">
      <h4>Attendance history</h4>
      {runs.map((run) => (
        <div className="seminar-attendance-entry" key={run.runId}>
          <strong>Run {run.runNumber} · {run.state === "live" ? "Live now" : "Completed"}</strong>
          <small>Started: {formatMoment(run.startedAt, item.timezone)}</small>
          {run.visits.length === 0 && (
            <span>{run.state === "live" ? "Your attendance will appear here after you join." : "You did not attend this run."}</span>
          )}
          {run.visits.map((visit, index) => (
            <div className="seminar-visit" key={`${visit.joinedAt}-${index}`}>
              {run.visits.length > 1 && <b>Visit {index + 1}</b>}
              <small>Joined: {formatMoment(visit.joinedAt, item.timezone)}</small>
              <small>Left: {formatMoment(visit.leftAt, item.timezone)}</small>
              {visit.status === "left"
                ? <small>Duration: {formatDuration(visit.durationSeconds)}</small>
                : run.state === "live" && <span>Attendance active / awaiting leave event</span>}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export default function StudentSeminars({ seminars, busy, onJoin }: {
  seminars: StudentSeminar[];
  busy: boolean;
  onJoin: (seminar: StudentSeminar) => void;
}) {
  const { live, upcoming, completed, other } = groupStudentSeminars(seminars);

  return (
    <>
      <section className={`seminar-group seminar-group-live${live.length ? " active" : ""}`} aria-labelledby="seminars-live">
        <h2 id="seminars-live">Live now {live.length > 0 && <span>{live.length}</span>}</h2>
        {live.length === 0 ? (
          <p className="seminar-group-empty">None of your seminars is live right now. Refresh when your seminar begins.</p>
        ) : (
          <div className="seminar-session-grid">
            {live.map((item) => (
              <article className="seminar-live-session-card live" key={item.registrationId}>
                <span className="seminar-badge live">Live now</span>
                <Details item={item} />
                <button type="button" className="seminar-primary-button" disabled={busy} onClick={() => onJoin(item)}>
                  Join Live Seminar
                </button>
                <Attendance item={item} />
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="seminar-group" aria-labelledby="seminars-upcoming">
        <h2 id="seminars-upcoming">Upcoming seminars {upcoming.length > 0 && <span>{upcoming.length}</span>}</h2>
        {upcoming.length === 0 ? (
          <p className="seminar-group-empty">You have no upcoming seminars.</p>
        ) : (
          <div className="seminar-session-grid">
            {upcoming.map((item) => (
              <article className="seminar-live-session-card" key={item.registrationId}>
                <div className="seminar-badges">
                  <span className="seminar-badge scheduled">Scheduled</span>
                  <span className={`seminar-badge ${item.access}`}>{ACCESS_LABEL[item.access]}</span>
                </div>
                <Details item={item} />
                <p className="seminar-status-note">
                  {accessNote(item) || "Your seat is confirmed. You can join here once the host starts the seminar."}
                </p>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="seminar-group" aria-labelledby="seminars-completed">
        <h2 id="seminars-completed">Completed seminars {completed.length > 0 && <span>{completed.length}</span>}</h2>
        {completed.length === 0 ? (
          <p className="seminar-group-empty">Seminars you were registered for appear here after they end.</p>
        ) : (
          <div className="seminar-session-grid">
            {completed.map((item) => (
              <article className="seminar-live-session-card" key={item.registrationId}>
                <div className="seminar-badges">
                  <span className="seminar-badge">Completed</span>
                  <span className={`seminar-badge ${item.attendance.length ? "paid" : ""}`}>
                    {item.attendance.length ? "Attended" : "Not attended"}
                  </span>
                </div>
                <Details item={item} />
                {accessNote(item) && item.access === "refunded" && <p className="seminar-status-note">{accessNote(item)}</p>}
                <Attendance item={item} />
              </article>
            ))}
          </div>
        )}
      </section>

      {other.length > 0 && (
        <section className="seminar-group" aria-labelledby="seminars-other">
          <h2 id="seminars-other">Cancelled and other registrations <span>{other.length}</span></h2>
          <div className="seminar-session-grid">
            {other.map((item) => (
              <article className="seminar-live-session-card" key={item.registrationId}>
                <span className="seminar-badge cancelled">{otherLabel(item)}</span>
                <Details item={item} />
                <p className="seminar-status-note">{otherNote(item)}</p>
                <Attendance item={item} />
              </article>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
