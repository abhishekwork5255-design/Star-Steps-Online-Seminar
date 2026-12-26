import { API_URL } from "../../apiUrl";
import { useEffect, useState } from "react";
import "./SeminarAccess.css";
import StudentLiveRoom from "./StudentLiveRoom";


interface SeminarRegistration {
  registrationId: string;
  studentId?: string;
  studentName: string;
  seminarName: string;
  seminarDate: string;
  seminarTime: string;
  seminarSlot: string;
}

/** Without access: shown for information only. */
interface OtherRegistration {
  registrationId: string;
  studentName: string;
  seminarName: string;
  seminarSlot: string;
  status: "payment pending" | "cancelled" | "seat released" | "refunded";
}

interface ApiResponse {
  success: boolean;
  message?: string;
}

interface SeminarAttendanceEntry {
  runId: string;
  runNumber: number;
  joinedAt: string;
  leftAt: string | null;
  durationSeconds: number;
  status: "joined" | "left";
}

interface LiveSeminarSession {
  sessionId: string;
  seminarName: string;
  seminarDate: string;
  seminarTime: string;
  seminarSlot: string;
  status: "scheduled" | "live" | "ended";
  runs: Array<{
    runId: string;
    runNumber: number;
    startedAt: string;
    endedAt?: string;
    status: "live" | "ended";
  }>;
  attendance: SeminarAttendanceEntry[];
}

function formatAttendanceDate(value: string | null) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Not recorded"
    : date.toLocaleString();
}

function formatAttendanceDuration(seconds: number) {
  const safeSeconds = Math.max(0, Math.floor(seconds || 0));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const remainingSeconds = safeSeconds % 60;

  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${remainingSeconds}s`;
  return `${remainingSeconds}s`;
}

export default function SeminarAccess() {
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [stage, setStage] = useState<"email" | "otp" | "registrations">("email");
  const [registrations, setRegistrations] = useState<SeminarRegistration[]>([]);
  const [others, setOthers] = useState<OtherRegistration[]>([]);
  const [selected, setSelected] = useState<string>("");
  const [selectedRegistration, setSelectedRegistration] =
    useState<SeminarRegistration | null>(null);
  const [liveSessions, setLiveSessions] = useState<LiveSeminarSession[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [joinedSession, setJoinedSession] = useState<LiveSeminarSession | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const response = await fetch(`${API_URL}/seminar-portal/auth${path}`, {
      method,
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(
        (data as ApiResponse).message || "Something went wrong."
      );
    }

    return data as T;
  }

  async function loadLiveSessions(registration: SeminarRegistration) {
    setLoadingSessions(true);
    setLiveSessions([]);

    try {
      const response = await fetch(
        `${API_URL}/seminar-portal/live/student/sessions?registrationId=${encodeURIComponent(registration.registrationId)}`,
        { credentials: "include" },
      );

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(data.message || "Unable to load live seminars.");
      }

      const sessions = (data.sessions || []) as LiveSeminarSession[];

      const matching = sessions.filter((session) =>
        session.seminarName === registration.seminarName &&
        session.seminarDate === registration.seminarDate &&
        session.seminarTime === registration.seminarTime &&
        session.seminarSlot === registration.seminarSlot
      );

      setLiveSessions(matching);
      setMessage(
        matching.some((session) => session.status === "live")
          ? "Your seminar is live. You can join now."
          : "Your registration is verified. Check the seminar status and attendance history below."
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load live seminars."
      );
    } finally {
      setLoadingSessions(false);
    }
  }

  async function loadRegistrations() {
    const result = await api<{
      success: boolean;
      registrations: SeminarRegistration[];
      others?: OtherRegistration[];
    }>("/registrations");

    setRegistrations(result.registrations || []);
    setOthers(result.others || []);
    setStage("registrations");
  }

  useEffect(() => {
    let active = true;

    void (async () => {
      try {
        const result = await api<{ authenticated: boolean; email: string }>("/me");
        if (!active || !result.authenticated) return;

        setEmail(result.email);

        const registrationResult = await api<{
          success: boolean;
          registrations: SeminarRegistration[];
          others?: OtherRegistration[];
        }>("/registrations");

        if (!active) return;
        setRegistrations(registrationResult.registrations || []);
        setOthers(registrationResult.others || []);
        setStage("registrations");
      } catch {
        // No active student session; show the email verification screen.
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  async function requestOtp(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setMessage("");
    setLoading(true);

    try {
      const result = await api<ApiResponse>("/request-otp", "POST", {
        email: email.trim(),
      });

      setStage("otp");
      setMessage(
        result.message ||
          "If this email is eligible, a verification code will be sent."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to send OTP.");
    } finally {
      setLoading(false);
    }
  }

  async function verifyOtp(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setMessage("");
    setLoading(true);

    try {
      await api<ApiResponse>("/verify-otp", "POST", {
        email: email.trim(),
        otp,
      });

      await loadRegistrations();
    } catch (err) {
      setError(err instanceof Error ? err.message : "OTP verification failed.");
    } finally {
      setLoading(false);
    }
  }

  async function logout() {
    setLoading(true);
    try {
      await api<ApiResponse>("/logout", "POST");
      setEmail("");
      setOtp("");
      setRegistrations([]);
      setOthers([]);
      setSelected("");
      setStage("email");
      setMessage("You have been signed out.");
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to sign out.");
    } finally {
      setLoading(false);
    }
  }

  async function continueToSeminar() {
    if (!selected || loading) return;

    setError("");
    setMessage("");
    setLiveSessions([]);
    setLoading(true);

    try {
      await api<ApiResponse>(
        "/select-registration",
        "POST",
        { registrationId: selected }
      );

      const registration = registrations.find(
        (item) => item.registrationId === selected
      );

      if (!registration) {
        throw new Error("Selected registration could not be found.");
      }

      setSelectedRegistration(registration);
      await loadLiveSessions(registration);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to verify this registration."
      );
    } finally {
      setLoading(false);
    }
  }

  function returnToStudentSignIn() {
    setJoinedSession(null);
    setStage("email");
    setOtp("");
    setRegistrations([]);
    setOthers([]);
    setSelected("");
    setSelectedRegistration(null);
    setMessage("");
    setError("Your student sign-in has expired. Sign in again to rejoin the seminar.");
  }

  if (joinedSession && selectedRegistration) {
    return (
      <StudentLiveRoom
        session={joinedSession}
        registration={selectedRegistration}
        apiUrl={API_URL}
        onLeave={() => setJoinedSession(null)}
        onAuthenticationRequired={returnToStudentSignIn}
      />
    );
  }

  return (
    <main className="seminar-access-page">
      <header className="seminar-access-header">
        <a href="/" className="seminar-access-brand">
          <span className="seminar-brand-mark">S</span>
          <span>STAR STEPS</span>
        </a>
        <span className="seminar-header-label">LIVE SEMINAR PORTAL</span>
      </header>

      <section className="seminar-access-content">
        <div className="seminar-access-intro">
          <span className="seminar-eyebrow">WELCOME TO STAR STEPS</span>
          <h1>Learning begins when you join.</h1>
          <p>
            Sign in using the email address associated with your seminar
            registration.
          </p>
          <div className="seminar-security-note">
            <span>✓</span>
            Secure access for registered students
          </div>
        </div>

        <section className="seminar-access-card">
          {stage === "email" && (
            <>
              <div className="seminar-card-icon">✉</div>
              <h2>Student verification</h2>
              <p>Enter your registered email to receive a verification code.</p>

              <form onSubmit={requestOtp}>
                <label htmlFor="seminar-email">Registered email address</label>
                <input
                  id="seminar-email"
                  type="email"
                  autoComplete="email"
                  required
                  maxLength={254}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="student@example.com"
                />
                <button disabled={loading} type="submit">
                  {loading ? "Sending..." : "Send verification code"}
                </button>
              </form>
            </>
          )}

          {stage === "otp" && (
            <>
              <div className="seminar-card-icon">✓</div>
              <h2>Verify your email</h2>
              <p>
                Enter the six-digit code sent to <strong>{email}</strong>.
              </p>

              <form onSubmit={verifyOtp}>
                <label htmlFor="seminar-otp">Verification code</label>
                <input
                  id="seminar-otp"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                  value={otp}
                  onChange={(event) =>
                    setOtp(event.target.value.replace(/\D/g, "").slice(0, 6))
                  }
                  placeholder="000000"
                  className="seminar-otp-input"
                />
                <button disabled={loading || otp.length !== 6} type="submit">
                  {loading ? "Verifying..." : "Verify and continue"}
                </button>
              </form>

              <button
                className="seminar-back-button"
                type="button"
                onClick={() => {
                  setStage("email");
                  setOtp("");
                  setError("");
                  setMessage("");
                }}
              >
                Change email address
              </button>
            </>
          )}

          {stage === "registrations" && (
            <>
              <div className="seminar-card-icon">✓</div>
              <h2>Your registrations</h2>
              <p>
                Signed in as <strong>{email}</strong>. Select your eligible
                seminar registration.
              </p>

              {registrations.length === 0 ? (
                <div className="seminar-empty">
                  No paid seminar registrations were found for this email.
                  Please contact Star Steps if you believe this is incorrect.
                </div>
              ) : (
                <div className="seminar-registration-list">
                  {registrations.map((registration) => (
                    <button
                      type="button"
                      key={registration.registrationId}
                      className={`seminar-registration-option ${
                        selected === registration.registrationId
                          ? "selected"
                          : ""
                      }`}
                      onClick={() => setSelected(registration.registrationId)}
                    >
                      <span className="seminar-option-check">
                        {selected === registration.registrationId ? "✓" : ""}
                      </span>
                      <span>
                        <strong>{registration.studentName}</strong>
                        <small>{registration.studentId || "Student"}</small>
                        <small>{registration.seminarName}</small>
                        <small>
                          {registration.seminarDate} · {registration.seminarTime}
                        </small>
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {others.length > 0 && (
                <div className="seminar-empty">
                  {others.map((item) => (
                    <div key={item.registrationId}>
                      <strong>{item.seminarName}</strong> · {item.seminarSlot} · {item.studentName}:{" "}
                      {item.status === "cancelled"
                        ? "cancelled. Please contact Star Steps if you have paid."
                        : item.status === "refunded"
                        ? "your payment was refunded, so live access has ended. Please contact Star Steps if this is not right."
                        : item.status === "seat released"
                        ? "your seat was released. If you have not paid, register again with the same name and email. If you have paid, please contact Star Steps."
                        : "payment pending. Register again with the same name and email to pay."}
                    </div>
                  ))}
                </div>
              )}

              <button
                type="button"
                disabled={!selected || loading}
                onClick={continueToSeminar}
              >
                {loading ? "Verifying registration..." : "Continue to seminar"}
              </button>

              {selectedRegistration && (
                <section className="seminar-live-sessions">
                  <div className="seminar-session-heading">
                    <h3>My seminar and attendance</h3>
                    <button
                      type="button"
                      className="seminar-refresh-button"
                      onClick={() => loadLiveSessions(selectedRegistration)}
                      disabled={loadingSessions}
                    >
                      {loadingSessions ? "Refreshing..." : "Refresh"}
                    </button>
                  </div>

                  {loadingSessions ? (
                    <div className="seminar-empty">
                      Loading your seminar and attendance...
                    </div>
                  ) : liveSessions.length === 0 ? (
                    <div className="seminar-empty">
                      No seminar session has been scheduled for this registration yet.
                    </div>
                  ) : (
                    liveSessions.map((session) => (
                      <article
                        className="seminar-live-session-card"
                        key={session.sessionId}
                      >
                        <span className={`seminar-session-status seminar-status-${session.status}`}>
                          {session.status === "live"
                            ? "LIVE NOW"
                            : session.status === "scheduled"
                              ? "SCHEDULED"
                              : "ENDED"}
                        </span>

                        <strong>{session.seminarName}</strong>
                        <small>
                          {session.seminarDate} · {session.seminarTime}
                        </small>
                        <small>{session.seminarSlot}</small>

                        <p>Your paid registration has been verified.</p>

                        {session.status === "live" && (
                          <button
                            type="button"
                            onClick={() => setJoinedSession(session)}
                          >
                            Join Seminar
                          </button>
                        )}

                        {session.status === "scheduled" && (
                          <p className="seminar-status-note">
                            The host has not started this seminar yet. Refresh this page when the seminar begins.
                          </p>
                        )}

                        {session.status === "ended" && (
                          <p className="seminar-status-note">
                            This seminar run has ended. Your attendance history is shown below.
                          </p>
                        )}

                        <div className="seminar-attendance-history">
                          <h4>Attendance history</h4>

                          {session.attendance.length === 0 ? (
                            <p className="seminar-no-attendance">
                              {session.status === "ended"
                                ? "No attendance was recorded for this seminar."
                                : "Your attendance will appear here after you join."}
                            </p>
                          ) : (
                            session.attendance.map((entry, index) => (
                              <div
                                className="seminar-attendance-entry"
                                key={`${entry.runId}-${entry.joinedAt}-${index}`}
                              >
                                <strong>Run {entry.runNumber} · Attempt {index + 1}</strong>
                                <small>Joined: {formatAttendanceDate(entry.joinedAt)}</small>
                                <small>Left: {formatAttendanceDate(entry.leftAt)}</small>
                                <small>
                                  Duration: {formatAttendanceDuration(entry.durationSeconds)}
                                </small>
                                <span>
                                  {entry.status === "left"
                                    ? "Attendance completed"
                                    : "Attendance active / awaiting leave event"}
                                </span>
                              </div>
                            ))
                          )}
                        </div>
                      </article>
                    ))
                  )}
                </section>
              )}

              <button
                type="button"
                className="seminar-back-button"
                onClick={logout}
                disabled={loading}
              >
                Sign out
              </button>
            </>
          )}

          {message && <div className="seminar-message">{message}</div>}
          {error && <div className="seminar-error">{error}</div>}

          <div className="seminar-card-footer">
            <span>Need help?</span>
            <a href="mailto:starsteps.in@gmail.com">Contact Star Steps</a>
          </div>
        </section>
      </section>

      <footer className="seminar-access-footer">
        © {new Date().getFullYear()} Star Steps. All rights reserved.
      </footer>
    </main>
  );
}
