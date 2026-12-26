import { API_URL } from "./apiUrl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Room,
  RoomEvent,
  Track,
  type Participant,
} from "livekit-client";
import {
  Video,
  VideoOff,
  Mic,
  MicOff,
  Users,
  Play,
  RefreshCw,
  ShieldCheck,
  MonitorUp,
  UserX,
  VolumeX,
  Wifi,
  WifiOff,
} from "lucide-react";
import SessionSections, { type SeminarSlot, type SeminarWithoutSession, type Session } from "./SessionSections";


type Registration = {
  _id: string;
  studentName: string;
  seminarName: string;
  seminarDate: string;
  seminarTime: string;
  seminarSlot: string;
  status?: string;
};

type ParticipantTrack = {
  sid: string;
  type?: string;
  source?: string;
  muted?: boolean;
};

type LiveParticipant = {
  identity: string;
  name: string;
  state?: string;
  tracks: ParticipantTrack[];
  permission?: {
    canPublish?: boolean;
    canPublishData?: boolean;
    canSubscribe?: boolean;
    canPublishSources?: string[];
  } | null;
};

type Overview = { sessions: Session[]; withoutSession: SeminarWithoutSession[] };

const LIVE_REFRESH_MS = 30_000;

type ApiResult<T> = T & { success?: boolean; message?: string };

async function request<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");

  const response = await fetch(`${API_URL}/seminar-portal/live${path}`, {
    ...init,
    headers,
    credentials: "include",
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.message || `Request failed (${response.status})`);
  }

  return data as T;
}

function sourceAllowed(
  participant: LiveParticipant,
  source: "camera" | "microphone" | "screen",
) {
  const permission = participant.permission;

  if (permission?.canPublish !== true) return false;

  const sourceMap: Record<string, string> = {
    "1": "camera",
    "2": "microphone",
    "3": "screen_share",
    "4": "screen_share_audio",
  };

  const sources = (permission.canPublishSources || []).map((value) => {
    const normalized = String(value).toLowerCase();
    return sourceMap[normalized] || normalized;
  });

  if (sources.length === 0) return true;

  if (source === "camera") return sources.includes("camera");
  if (source === "microphone") return sources.includes("microphone");

  return sources.includes("screen_share");
}
function ParticipantVideo({ participant, revision }: { participant: Participant; revision: number }) {
  const elementRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const publication = [...participant.videoTrackPublications.values()]
      .find((item) => item.track?.kind === Track.Kind.Video);

    const track = publication?.track;
    const element = elementRef.current;

    if (!track || track.kind !== Track.Kind.Video || !element) return;

    track.attach(element);
    return () => {
      track.detach(element);
    };
  }, [participant, revision]);

  return (
    <video
      ref={elementRef}
      autoPlay
      playsInline
      muted={participant.isLocal}
      className="ss-live-video"
    />
  );
}

export default function LiveSeminarPanel({
  registrations,
}: {
  registrations: Registration[];
}) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [withoutSession, setWithoutSession] = useState<SeminarWithoutSession[]>([]);
  /** Of one room only, so that no action reaches the students of another. */
  const [loaded, setLoaded] = useState<{ sessionId: string; participants: LiveParticipant[] } | null>(null);
  const [controlledId, setControlledId] = useState("");
  const [hostSessionId, setHostSessionId] = useState("");
  const [selectedSlot, setSelectedSlot] = useState("");
  const [room, setRoom] = useState<Room | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [cameraOn, setCameraOn] = useState(false);
  const [microphoneOn, setMicrophoneOn] = useState(false);
  const [roomRevision, setRoomRevision] = useState(0);

  const slots = useMemo(() => {
    const active = registrations.filter(
      (item) => !item.status || item.status === "registered",
    );

    const unique = new Map<string, Registration>();
    for (const item of active) {
      const key = [
        item.seminarName,
        item.seminarDate,
        item.seminarTime,
        item.seminarSlot,
      ].join("|");
      if (!unique.has(key)) unique.set(key, item);
    }

    return [...unique.entries()].map(([key, item]) => ({ key, item }));
  }, [registrations]);

  const loadSessions = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await request<ApiResult<Overview>>("/admin/sessions");
      setSessions(result.sessions || []);
      setWithoutSession(result.withoutSession || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load sessions.");
    } finally {
      setLoading(false);
    }
  }, []);

  const loadParticipants = useCallback(async (sessionId: string) => {
    try {
      const result = await request<ApiResult<{
        participants: LiveParticipant[];
      }>>(`/admin/sessions/${sessionId}/participants`);
      setLoaded({ sessionId, participants: result.participants || [] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load participants.");
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    const fetchInitialSessions = async () => {
      try {
        const result = await request<ApiResult<Overview>>("/admin/sessions");
        if (!cancelled) {
          setSessions(result.sessions || []);
          setWithoutSession(result.withoutSession || []);
        }
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "Unable to load sessions.");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void fetchInitialSessions();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!room) return;

    const update = () => setRoomRevision((value) => value + 1);
    room.on(RoomEvent.ParticipantConnected, update);
    room.on(RoomEvent.ParticipantDisconnected, update);
    room.on(RoomEvent.TrackSubscribed, update);
    room.on(RoomEvent.TrackUnsubscribed, update);
    room.on(RoomEvent.TrackMuted, update);
    room.on(RoomEvent.TrackUnmuted, update);
    room.on(RoomEvent.ParticipantPermissionsChanged, update);

    return () => {
      room.off(RoomEvent.ParticipantConnected, update);
      room.off(RoomEvent.ParticipantDisconnected, update);
      room.off(RoomEvent.TrackSubscribed, update);
      room.off(RoomEvent.TrackUnsubscribed, update);
      room.off(RoomEvent.TrackMuted, update);
      room.off(RoomEvent.TrackUnmuted, update);
      room.off(RoomEvent.ParticipantPermissionsChanged, update);
    };
  }, [room]);

  useEffect(() => {
    return () => {
      if (room) void room.disconnect();
    };
  }, [room]);

  const live = sessions.filter((item) => item.state === "live");
  const activeSession =
    live.find((item) => item._id === controlledId) ??
    live.find((item) => item._id === hostSessionId) ??
    live[0];
  const activeId = activeSession?._id;
  const participants = loaded && loaded.sessionId === activeId ? loaded.participants : null;
  // The room of the host, if its session is the one on screen.
  const activeRoom = hostSessionId === activeId ? room : null;

  useEffect(() => {
    if (!activeId) return;
    const refresh = () => void loadParticipants(activeId);
    const first = setTimeout(refresh, 0);
    // Keeps the number of students current while a session is live.
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      refresh();
      request<ApiResult<Overview>>("/admin/sessions")
        .then((result) => {
          setSessions(result.sessions || []);
          setWithoutSession(result.withoutSession || []);
        })
        // An old number must not look current.
        .catch(() => setSessions((items) => items.map((item) => ({ ...item, participantCount: null }))));
    }, LIVE_REFRESH_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [activeId, loadParticipants]);

  const runAction = async (action: () => Promise<void>, success: string) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      setNotice(success);
      await loadSessions();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed.");
    } finally {
      setBusy(false);
    }
  };

  const createSession = async ({ seminarName, seminarDate, seminarTime, seminarSlot }: SeminarSlot) => {
    await runAction(async () => {
      await request("/admin/sessions", {
        method: "POST",
        body: JSON.stringify({ seminarName, seminarDate, seminarTime, seminarSlot }),
      });
    }, "Seminar session created.");
  };

  const createSelected = async () => {
    const selected = slots.find((slot) => slot.key === selectedSlot)?.item;
    if (!selected) {
      setError("Please select a registered seminar slot.");
      return;
    }
    await createSession(selected);
  };

  const startSession = async (session: Session) => {
    await runAction(async () => {
      await request(`/admin/sessions/${session._id}/start`, {
        method: "POST",
      });
    }, "Seminar room started.");
  };

  const endSession = async (session: Session) => {
    if (!window.confirm(`End "${session.seminarName}" (${session.seminarSlot}) and disconnect all participants?`)) {
      return;
    }

    await runAction(async () => {
      await request(`/admin/sessions/${session._id}/end`, {
        method: "POST",
      });
      // The host may be in the room of another live session.
      if (room && hostSessionId === session._id) {
        await room.disconnect();
        setRoom(null);
        setHostSessionId("");
        setCameraOn(false);
        setMicrophoneOn(false);
      }
    }, "Seminar ended.");
  };

  const joinAsHost = async (session: Session) => {
    await runAction(async () => {
      if (room) {
        await room.disconnect();
        setRoom(null);
      }

      const credentials = await request<{
        serverUrl: string;
        token: string;
        roomName: string;
      }>(`/admin/sessions/${session._id}/host-token`);

      const nextRoom = new Room({
        adaptiveStream: true,
        dynacast: true,
      });

      await nextRoom.connect(credentials.serverUrl, credentials.token);
      setRoom(nextRoom);
      setHostSessionId(session._id);
      setControlledId(session._id);

      try {
        await nextRoom.localParticipant.setCameraEnabled(true);
        setCameraOn(true);
      } catch {
        setCameraOn(false);
        setNotice("Joined as host. Camera permission/device is unavailable.");
      }

      try {
        await nextRoom.localParticipant.setMicrophoneEnabled(true);
        setMicrophoneOn(true);
      } catch {
        setMicrophoneOn(false);
        setNotice("Joined as host. Microphone permission/device is unavailable.");
      }

      await loadParticipants(session._id);
    }, "Connected to the seminar as host.");
  };

  const toggleCamera = async () => {
    if (!room) return;
    setBusy(true);
    try {
      await room.localParticipant.setCameraEnabled(!cameraOn);
      setCameraOn(!cameraOn);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to change camera.");
    } finally {
      setBusy(false);
    }
  };

  const toggleMicrophone = async () => {
    if (!room) return;
    setBusy(true);
    try {
      await room.localParticipant.setMicrophoneEnabled(!microphoneOn);
      setMicrophoneOn(!microphoneOn);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to change microphone.");
    } finally {
      setBusy(false);
    }
  };

  const leaveRoom = async () => {
    if (!room) return;
    await room.disconnect();
    setRoom(null);
    setCameraOn(false);
    setMicrophoneOn(false);
    setHostSessionId("");
    setNotice("You left the seminar room. The seminar is still live.");
  };

  const updatePermissions = async (
    participant: LiveParticipant,
    source: "camera" | "microphone" | "screen",
  ) => {
    const allowCamera = source === "camera"
      ? !sourceAllowed(participant, "camera")
      : sourceAllowed(participant, "camera");
    const allowMicrophone = source === "microphone"
      ? !sourceAllowed(participant, "microphone")
      : sourceAllowed(participant, "microphone");
    const allowScreenShare = source === "screen"
      ? !sourceAllowed(participant, "screen")
      : sourceAllowed(participant, "screen");

    await runAction(async () => {
      await request(
        `/admin/sessions/${activeSession?._id}/participants/${encodeURIComponent(participant.identity)}/permissions`,
        {
          method: "PATCH",
          body: JSON.stringify({
            allowCamera,
            allowMicrophone,
            allowScreenShare,
          }),
        },
      );
      if (activeSession) await loadParticipants(activeSession._id);
    }, "Participant permissions updated.");
  };

  const muteParticipant = async (participant: LiveParticipant) => {
    const microphone = participant.tracks.find((track) =>
      String(track.source || "").toLowerCase().includes("microphone"),
    );

    if (!microphone) {
      setError("This participant has no published microphone track.");
      return;
    }

    await runAction(async () => {
      await request(
        `/admin/sessions/${activeSession?._id}/participants/${encodeURIComponent(participant.identity)}/mute`,
        {
          method: "POST",
          body: JSON.stringify({ trackSid: microphone.sid }),
        },
      );
      if (activeSession) await loadParticipants(activeSession._id);
    }, "Participant microphone muted.");
  };

  const removeParticipant = async (participant: LiveParticipant) => {
    if (!window.confirm(`Remove ${participant.name} from this seminar?`)) return;

    await runAction(async () => {
      await request(
        `/admin/sessions/${activeSession?._id}/participants/${encodeURIComponent(participant.identity)}`,
        { method: "DELETE" },
      );
      if (activeSession) await loadParticipants(activeSession._id);
    }, "Participant removed.");
  };

  const refreshParticipants = () => {
    if (activeSession) void loadParticipants(activeSession._id);
  };

  const remoteParticipants = activeRoom
    ? [...activeRoom.remoteParticipants.values()]
    : [];

  const createForm = (
    <>
      <div className="ss-live-create">
        <div>
          <label className="ss-label" htmlFor="live-seminar-slot">
            Create a session for a registered seminar slot
          </label>
          <select
            id="live-seminar-slot"
            className="ss-input"
            value={selectedSlot}
            onChange={(event) => setSelectedSlot(event.target.value)}
          >
            <option value="">Select a registered seminar slot</option>
            {slots.map(({ key, item }) => (
              <option key={key} value={key}>
                {item.seminarName} · {item.seminarDate} · {item.seminarTime} · {item.seminarSlot}
              </option>
            ))}
          </select>
        </div>
        <button className="ss-primary" disabled={busy || !selectedSlot} onClick={() => void createSelected()}>
          <Play size={15} /> Create session
        </button>
      </div>
      <p className="ss-help">
        Session creation requires an existing registered seminar slot.
        Student room access still requires a paid registration.
      </p>
    </>
  );

  const roomControls = activeSession && (
    <section className="ss-panel">
      <div className="ss-panel-head">
        <div>
          <h2><Users size={18} /> Live room controls</h2>
          <p>{activeSession.seminarName} · {activeSession.seminarSlot}<br />{activeSession.roomName}</p>
        </div>
        <button className="ss-secondary" onClick={refreshParticipants}>
          <RefreshCw size={14} /> Refresh participants
        </button>
      </div>

      <div className="ss-live-host-bar">
        <span className={activeRoom ? "ss-live-connected" : "ss-live-disconnected"}>
          {activeRoom ? <Wifi size={15} /> : <WifiOff size={15} />}
          {activeRoom ? "Host connected" : "Host not joined"}
        </span>
        {activeRoom && (
          <>
            <button className="ss-secondary" disabled={busy} onClick={() => void toggleCamera()}>
              {cameraOn ? <Video size={15} /> : <VideoOff size={15} />}
              {cameraOn ? "Camera on" : "Camera off"}
            </button>
            <button className="ss-secondary" disabled={busy} onClick={() => void toggleMicrophone()}>
              {microphoneOn ? <Mic size={15} /> : <MicOff size={15} />}
              {microphoneOn ? "Mic on" : "Mic off"}
            </button>
            <button className="ss-secondary" onClick={() => void leaveRoom()}>
              Leave room
            </button>
          </>
        )}
      </div>

      {activeRoom && (
        <div className="ss-live-video-grid">
          <div className="ss-live-video-card">
            {[...activeRoom.localParticipant.videoTrackPublications.values()].some(
              (publication) => publication.track?.kind === Track.Kind.Video,
            ) ? (
              <ParticipantVideo participant={activeRoom.localParticipant} revision={roomRevision} />
            ) : (
              <div className="ss-live-video-placeholder"><VideoOff size={25} /> Camera is off</div>
            )}
            <b>You · Host</b>
          </div>
          {remoteParticipants.map((participant) => (
            <div className="ss-live-video-card" key={participant.identity}>
              <ParticipantVideo participant={participant} revision={roomRevision} />
              <b>{participant.name || participant.identity}</b>
            </div>
          ))}
        </div>
      )}

      <div className="ss-live-participant-heading">
        <b>Student participants</b>
        <span>{participants ? `${participants.length} connected` : "Loading"}</span>
      </div>

      {!participants ? null : participants.length === 0 ? (
        <div className="ss-empty">
          <Users size={22} />
          <b>No students currently connected</b>
          <span>Participants appear after they join the live seminar.</span>
        </div>
      ) : (
        <div className="ss-table-wrap">
          <table className="ss-table">
            <thead>
              <tr>
                <th>Student</th>
                <th>Camera</th>
                <th>Microphone</th>
                <th>Screen share</th>
                <th>Moderation</th>
              </tr>
            </thead>
            <tbody>
              {participants.map((participant) => (
                <tr key={participant.identity}>
                  <td data-label="Student">
                    <b>{participant.name}</b>
                    <small>{participant.identity}</small>
                  </td>
                  <td data-label="Camera">
                    <button className="ss-text-btn" disabled={busy} onClick={() => void updatePermissions(participant, "camera")}>
                      {sourceAllowed(participant, "camera") ? "Revoke" : "Allow"}
                    </button>
                  </td>
                  <td data-label="Microphone">
                    <button className="ss-text-btn" disabled={busy} onClick={() => void updatePermissions(participant, "microphone")}>
                      {sourceAllowed(participant, "microphone") ? "Revoke" : "Allow"}
                    </button>
                  </td>
                  <td data-label="Screen share">
                    <button className="ss-text-btn" disabled={busy} onClick={() => void updatePermissions(participant, "screen")}>
                      <MonitorUp size={14} />
                      {sourceAllowed(participant, "screen") ? "Revoke" : "Allow"}
                    </button>
                  </td>
                  <td data-label="Moderation">
                    <div className="ss-live-actions">
                      <button className="ss-secondary" disabled={busy} title="Mute microphone" onClick={() => void muteParticipant(participant)}>
                        <VolumeX size={14} /> Mute
                      </button>
                      <button className="ss-secondary ss-live-danger" disabled={busy} title="Remove participant" onClick={() => void removeParticipant(participant)}>
                        <UserX size={14} /> Remove
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="ss-meta-info">
        <ShieldCheck size={15} />
        Students initially join with media publishing disabled. Host permissions control camera,
        microphone and screen sharing. Recording controls are not enabled in this panel yet.
      </div>
    </section>
  );

  return (
    <div className="ss-stack ss-live-seminar">
      {error && <div className="ss-alert error">{error}</div>}
      {notice && <div className="ss-alert success">{notice}</div>}

      <SessionSections
        sessions={sessions}
        withoutSession={withoutSession}
        loading={loading}
        busy={busy}
        activeId={activeId}
        onRefresh={() => {
          void loadSessions();
          refreshParticipants();
        }}
        onCreate={(slot) => void createSession(slot)}
        onStart={(session) => void startSession(session)}
        onEnd={(session) => void endSession(session)}
        onJoin={(session) => void joinAsHost(session)}
        onControl={(session) => setControlledId(session._id)}
        createForm={createForm}
        roomControls={roomControls}
      />
    </div>
  );
}
