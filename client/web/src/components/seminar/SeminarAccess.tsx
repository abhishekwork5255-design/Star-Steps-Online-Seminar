import { API_URL } from "../../apiUrl";
import { useEffect, useState } from "react";
import "./SeminarAccess.css";
import StudentLiveRoom from "./StudentLiveRoom";
import StudentSeminars from "./StudentSeminars";
import type { StudentSeminar } from "../../seminarSessions";

interface ApiResponse {
  success: boolean;
  message?: string;
}

export default function SeminarAccess() {
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [stage, setStage] = useState<"email" | "otp" | "registrations">("email");
  const [seminars, setSeminars] = useState<StudentSeminar[]>([]);
  const [loadingSeminars, setLoadingSeminars] = useState(false);
  const [joined, setJoined] = useState<StudentSeminar | null>(null);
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

  async function loadSeminars() {
    setLoadingSeminars(true);
    setError("");
    try {
      const response = await fetch(`${API_URL}/seminar-portal/live/student/seminars`, {
        credentials: "include",
      });
      if (response.status === 401) {
        returnToStudentSignIn("Your student sign-in has expired. Please sign in again.");
        return;
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || "Unable to load your seminars.");
      setSeminars(data.seminars || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load your seminars.");
    } finally {
      setLoadingSeminars(false);
    }
  }

  useEffect(() => {
    let active = true;

    void (async () => {
      try {
        const result = await api<{ authenticated: boolean; email: string }>("/me");
        if (!active || !result.authenticated) return;

        setEmail(result.email);
        setStage("registrations");
        await loadSeminars();
      } catch {
        // No active student session; show the email verification screen.
      }
    })();

    return () => {
      active = false;
    };
    // Runs once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

      setStage("registrations");
      await loadSeminars();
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
      setSeminars([]);
      setStage("email");
      setMessage("You have been signed out.");
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to sign out.");
    } finally {
      setLoading(false);
    }
  }

  async function joinSeminar(seminar: StudentSeminar) {
    if (loading || !seminar.sessionId) return;
    setError("");
    setMessage("");
    setLoading(true);
    try {
      // The server confirms the registration here, and again before it opens the room.
      await api<ApiResponse>("/select-registration", "POST", { registrationId: seminar.registrationId });
      setJoined(seminar);
    } catch (err) {
      await loadSeminars();
      setError(err instanceof Error ? err.message : "Unable to verify this registration.");
    } finally {
      setLoading(false);
    }
  }

  function returnToStudentSignIn(reason: string) {
    setJoined(null);
    setStage("email");
    setOtp("");
    setSeminars([]);
    setMessage("");
    setError(reason);
  }

  if (joined?.sessionId) {
    return (
      <StudentLiveRoom
        session={{ ...joined, sessionId: joined.sessionId }}
        registration={joined}
        apiUrl={API_URL}
        onLeave={() => {
          setJoined(null);
          void loadSeminars();
        }}
        onAuthenticationRequired={() =>
          returnToStudentSignIn("Your student sign-in has expired. Sign in again to rejoin the seminar.")
        }
      />
    );
  }

  const feedback = (
    <>
      {message && <div className="seminar-message" role="status">{message}</div>}
      {error && <div className="seminar-error" role="alert">{error}</div>}
    </>
  );

  const help = (
    <div className="seminar-card-footer">
      <span>Need help?</span>
      <a href="mailto:starsteps.in@gmail.com">Contact Star Steps</a>
    </div>
  );

  return (
    <main className="seminar-access-page">
      <header className="seminar-access-header">
        <a href="/" className="seminar-access-brand">
          <span className="seminar-brand-mark">S</span>
          <span>STAR STEPS</span>
        </a>
        <span className="seminar-header-label">LIVE SEMINAR PORTAL</span>
      </header>

      {stage === "registrations" ? (
        <div className="seminar-access-content signed-in">
          <div className="seminar-dashboard-heading">
            <div>
              <h1>Your seminars</h1>
              <p>Signed in as <strong>{email}</strong></p>
            </div>
            <div className="seminar-dashboard-actions">
              <button
                type="button"
                className="seminar-refresh-button"
                onClick={() => void loadSeminars()}
                disabled={loadingSeminars}
              >
                {loadingSeminars ? "Refreshing..." : "Refresh"}
              </button>
              <button type="button" className="seminar-refresh-button" onClick={logout} disabled={loading}>
                Sign out
              </button>
            </div>
          </div>

          {(message || error) && <div>{feedback}</div>}

          {seminars.length > 0 ? (
            <StudentSeminars seminars={seminars} busy={loading} onJoin={(item) => void joinSeminar(item)} />
          ) : loadingSeminars ? (
            <div className="seminar-empty">Loading your seminars and attendance...</div>
          ) : !error && (
            <div className="seminar-empty">
              No seminar registrations were found for this email.
              Please contact Star Steps if you believe this is incorrect.
            </div>
          )}

          {help}
        </div>
      ) : (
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
                <button className="seminar-primary-button" disabled={loading} type="submit">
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
                <button className="seminar-primary-button" disabled={loading || otp.length !== 6} type="submit">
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

          {feedback}
          {help}
        </section>
      </section>
      )}

      <footer className="seminar-access-footer">
        © {new Date().getFullYear()} Star Steps. All rights reserved.
      </footer>
    </main>
  );
}
