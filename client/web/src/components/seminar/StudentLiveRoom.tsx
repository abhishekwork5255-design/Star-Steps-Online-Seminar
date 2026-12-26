import { useEffect, useRef, useState } from "react";
import {
  ConnectionState,
  DisconnectReason,
  Room,
  RoomEvent,
  Track,
  type RemoteTrack,
} from "livekit-client";

interface Registration {
  registrationId: string;
  studentName: string;
}

interface Session {
  sessionId: string;
  seminarName: string;
  seminarDate: string;
  seminarTime: string;
  seminarSlot: string;
}

interface Props {
  session: Session;
  registration: Registration;
  apiUrl: string;
  onLeave: () => void;
  onAuthenticationRequired: () => void;
}

interface MediaPermissions {
  camera: boolean;
  microphone: boolean;
  screen: boolean;
}

const NO_PERMISSIONS: MediaPermissions = {
  camera: false,
  microphone: false,
  screen: false,
};

function readPermissions(room: Room): MediaPermissions {
  const permissions = room.localParticipant.permissions;

  console.log("[STAR STEPS] LiveKit permission snapshot:", {
    canPublish: permissions?.canPublish,
    canSubscribe: permissions?.canSubscribe,
    canPublishSources: permissions?.canPublishSources,
    localIdentity: room.localParticipant.identity,
  });

  const sourceMap: Record<string, string> = {
    "1": "camera",
    "2": "microphone",
    "3": "screen_share",
    "4": "screen_share_audio",
  };

  const sources = (permissions?.canPublishSources || []).map((source) => {
    const value = String(source).toLowerCase();
    return sourceMap[value] || value;
  });

  const canPublish = permissions?.canPublish === true;

  const allows = (source: "camera" | "microphone" | "screen") => {
    if (!canPublish) return false;
    if (sources.length === 0) return true;

    if (source === "camera") return sources.includes("camera");
    if (source === "microphone") return sources.includes("microphone");

    return sources.includes("screen_share");
  };

  return {
    camera: allows("camera"),
    microphone: allows("microphone"),
    screen: allows("screen"),
  };
}

export default function StudentLiveRoom({
  session,
  registration,
  apiUrl,
  onLeave,
  onAuthenticationRequired,
}: Props) {
  const mediaRef = useRef<HTMLDivElement>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const roomRef = useRef<Room | null>(null);
  const intentionalLeaveRef = useRef(false);
  const rejoinBlockedRef = useRef(false);
  const rejoinRef = useRef<(() => Promise<void>) | null>(null);
  const onAuthenticationRequiredRef = useRef(onAuthenticationRequired);

  const [status, setStatus] = useState("Connecting to seminar...");
  const [error, setError] = useState("");
  const [connected, setConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [rejoinAvailable, setRejoinAvailable] = useState(false);
  const [rejoinBlocked, setRejoinBlocked] = useState(false);
  const [joining, setJoining] = useState(false);
  const [permissions, setPermissions] =
    useState<MediaPermissions>(NO_PERMISSIONS);
  const [cameraOn, setCameraOn] = useState(false);
  const [microphoneOn, setMicrophoneOn] = useState(false);
  const [screenOn, setScreenOn] = useState(false);
  const [mediaBusy, setMediaBusy] = useState(false);

  useEffect(() => {
    onAuthenticationRequiredRef.current = onAuthenticationRequired;
  }, [onAuthenticationRequired]);

  useEffect(() => {
    let active = true;
    let joinInProgress = false;
    const roomDisposers = new Map<Room, () => Promise<void>>();

    const isCurrentRoom = (room: Room) => active && roomRef.current === room;

    const disposeRoom = async (room: Room) => {
      const dispose = roomDisposers.get(room);
      if (dispose) {
        await dispose();
      } else {
        await room.disconnect();
      }
    };

    const connectToSeminar = async (manualRejoin = false) => {
      if (!active || joinInProgress || rejoinBlockedRef.current) {
        return;
      }

      joinInProgress = true;
      setJoining(true);
      setError("");
      setConnected(false);
      setReconnecting(false);
      setRejoinAvailable(false);
      setStatus(
        manualRejoin ? "Rejoining seminar..." : "Connecting to seminar...",
      );
      setPermissions(NO_PERMISSIONS);
      setCameraOn(false);
      setMicrophoneOn(false);
      setScreenOn(false);

      const previousRoom = roomRef.current;
      roomRef.current = null;
      let attemptedRoom: Room | null = null;

      try {
        if (previousRoom) await disposeRoom(previousRoom);

        const response = await fetch(
          `${apiUrl}/seminar-portal/live/student/token`,
          {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              registrationId: registration.registrationId,
              sessionId: session.sessionId,
            }),
          },
        );
        const credentials = await response.json().catch(() => ({}));

        if (!active) return;

        if (response.status === 401) {
          onAuthenticationRequiredRef.current();
          return;
        }

        if (!response.ok) {
          throw new Error(
            typeof credentials.message === "string"
              ? credentials.message
              : `Unable to get seminar access (HTTP ${response.status}).`,
          );
        }

        if (!credentials.serverUrl || !credentials.token) {
          throw new Error(
            "The seminar server did not return valid room credentials.",
          );
        }

        const room = new Room({
          adaptiveStream: true,
          dynacast: true,
        });
        attemptedRoom = room;
        const attachedTracks = new Set<RemoteTrack>();
        roomRef.current = room;

        const attachTrack = (track: RemoteTrack) => {
          if (
            !isCurrentRoom(room) ||
            !mediaRef.current ||
            attachedTracks.has(track)
          ) {
            return;
          }

          const element = track.attach();

          if (element instanceof HTMLVideoElement) {
            element.autoplay = true;
            element.playsInline = true;
            element.className = "student-live-video";
          } else if (element instanceof HTMLAudioElement) {
            element.autoplay = true;
          }

          mediaRef.current.appendChild(element);
          attachedTracks.add(track);
        };

        const detachTrack = (track: RemoteTrack) => {
          attachedTracks.delete(track);
          for (const element of track.detach()) {
            element.remove();
          }
        };

        const detachAllTracks = () => {
          for (const track of attachedTracks) detachTrack(track);
        };

        const syncPermissions = async () => {
          if (!isCurrentRoom(room)) return;

          const next = readPermissions(room);
          setPermissions(next);

          const stopPublishedTrack = async (
            source: Track.Source.Camera | Track.Source.Microphone,
          ) => {
            const publication =
              room.localParticipant.getTrackPublication(source);
            if (publication?.track) {
              await room.localParticipant.unpublishTrack(publication.track);
            }
          };

          try {
            const revokeTasks: Promise<unknown>[] = [];

            if (!next.camera) {
              setCameraOn(false);
              revokeTasks.push(
                (async () => {
                  await room.localParticipant.setCameraEnabled(false);
                  await stopPublishedTrack(Track.Source.Camera);
                })(),
              );
            }

            if (!next.microphone) {
              setMicrophoneOn(false);
              revokeTasks.push(
                (async () => {
                  await room.localParticipant.setMicrophoneEnabled(false);
                  await stopPublishedTrack(Track.Source.Microphone);
                })(),
              );
            }

            if (!next.screen) {
              setScreenOn(false);
              revokeTasks.push(
                room.localParticipant.setScreenShareEnabled(false),
              );
            }

            await Promise.all(revokeTasks);
          } catch (err) {
            if (isCurrentRoom(room)) {
              setError(
                err instanceof Error
                  ? `Unable to stop revoked media: ${err.message}`
                  : "Unable to stop revoked media.",
              );
            }
          }
        };

        const onTrackSubscribed = (track: RemoteTrack) => attachTrack(track);
        const onTrackUnsubscribed = (track: RemoteTrack) => detachTrack(track);
        const onPermissionsChanged = () => {
          console.log(
            "[STAR STEPS] Participant permissions changed event received.",
          );
          void syncPermissions();
        };
        const onReconnecting = () => {
          if (!isCurrentRoom(room)) return;
          setConnected(false);
          setReconnecting(true);
          setRejoinAvailable(false);
          setStatus("Connection interrupted. Reconnecting to the seminar...");
        };
        const onReconnected = () => {
          if (!isCurrentRoom(room)) return;
          setConnected(true);
          setReconnecting(false);
          setRejoinAvailable(false);
          setStatus("Reconnected.");
          void syncPermissions();
          for (const participant of room.remoteParticipants.values()) {
            for (const publication of participant.trackPublications.values()) {
              if (publication.track && publication.isSubscribed) {
                attachTrack(publication.track as RemoteTrack);
              }
            }
          }
        };
        const onConnectionStateChanged = (state: ConnectionState) => {
          if (!isCurrentRoom(room)) return;

          if (
            state === ConnectionState.Reconnecting ||
            state === ConnectionState.SignalReconnecting
          ) {
            setConnected(false);
            setReconnecting(true);
            setRejoinAvailable(false);
            setStatus("Connection interrupted. Reconnecting to the seminar...");
          } else if (state === ConnectionState.Connected) {
            setConnected(true);
            setReconnecting(false);
          } else if (state === ConnectionState.Disconnected) {
            setConnected(false);
          }
        };
        const onDisconnected = (reason?: DisconnectReason) => {
          if (!isCurrentRoom(room)) return;

          setConnected(false);
          setReconnecting(false);
          setCameraOn(false);
          setMicrophoneOn(false);
          setScreenOn(false);
          detachAllTracks();

          if (intentionalLeaveRef.current) {
            setRejoinAvailable(false);
            setStatus("Leaving seminar...");
          } else if (reason === DisconnectReason.PARTICIPANT_REMOVED) {
            rejoinBlockedRef.current = true;
            setRejoinBlocked(true);
            setRejoinAvailable(false);
            setStatus("You were removed from the seminar by the host.");
            setError("Contact the host if you believe this was a mistake.");
          } else if (reason === DisconnectReason.ROOM_DELETED) {
            rejoinBlockedRef.current = true;
            setRejoinBlocked(true);
            setRejoinAvailable(false);
            setStatus("The host has ended this seminar.");
          } else {
            setStatus("Disconnected from seminar.");
            setRejoinAvailable(true);
          }
        };

        room.on(RoomEvent.TrackSubscribed, onTrackSubscribed);
        room.on(RoomEvent.TrackUnsubscribed, onTrackUnsubscribed);
        room.on(RoomEvent.Disconnected, onDisconnected);
        room.on(RoomEvent.Reconnecting, onReconnecting);
        room.on(RoomEvent.Reconnected, onReconnected);
        room.on(RoomEvent.ConnectionStateChanged, onConnectionStateChanged);
        room.on(RoomEvent.ParticipantPermissionsChanged, onPermissionsChanged);

        roomDisposers.set(room, async () => {
          room.off(RoomEvent.TrackSubscribed, onTrackSubscribed);
          room.off(RoomEvent.TrackUnsubscribed, onTrackUnsubscribed);
          room.off(RoomEvent.Disconnected, onDisconnected);
          room.off(RoomEvent.Reconnecting, onReconnecting);
          room.off(RoomEvent.Reconnected, onReconnected);
          room.off(RoomEvent.ConnectionStateChanged, onConnectionStateChanged);
          room.off(
            RoomEvent.ParticipantPermissionsChanged,
            onPermissionsChanged,
          );
          detachAllTracks();
          roomDisposers.delete(room);
          if (roomRef.current === room) roomRef.current = null;
          await room.disconnect();
        });

        await room.connect(credentials.serverUrl, credentials.token);

        if (!isCurrentRoom(room)) {
          await disposeRoom(room);
          return;
        }

        setConnected(true);
        setReconnecting(false);
        setStatus("Connected.");
        void syncPermissions();

        for (const participant of room.remoteParticipants.values()) {
          for (const publication of participant.trackPublications.values()) {
            if (publication.track && publication.isSubscribed) {
              attachTrack(publication.track as RemoteTrack);
            }
          }
        }
      } catch (err) {
        if (attemptedRoom) await disposeRoom(attemptedRoom);

        if (active && !rejoinBlockedRef.current) {
          setConnected(false);
          setReconnecting(false);
          setError(
            err instanceof Error ? err.message : "Unable to join seminar.",
          );
          setStatus(
            manualRejoin
              ? "Unable to rejoin the seminar."
              : "Connection failed.",
          );
          setRejoinAvailable(true);
        }
      } finally {
        joinInProgress = false;
        if (active) setJoining(false);
      }
    };

    rejoinRef.current = () => connectToSeminar(true);
    void connectToSeminar();

    return () => {
      active = false;
      rejoinRef.current = null;
      const rooms = [...roomDisposers.keys()];
      roomRef.current = null;
      for (const room of rooms) void disposeRoom(room);
    };
  }, [apiUrl, registration.registrationId, session.sessionId]);

  useEffect(() => {
    const room = roomRef.current;
    const video = localVideoRef.current;

    if (!room || !video || !cameraOn) return;

    const publication = room.localParticipant.getTrackPublication(
      Track.Source.Camera,
    );

    const track = publication?.track;

    if (!track) return;

    track.attach(video);

    return () => {
      track.detach(video);
    };
  }, [cameraOn, connected]);

  async function runMediaAction(action: () => Promise<unknown>) {
    setMediaBusy(true);
    setError("");

    try {
      await action();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to change your media device. Please try again.",
      );
    } finally {
      setMediaBusy(false);
    }
  }

  async function toggleCamera() {
    const room = roomRef.current;
    if (!room || !permissions.camera) return;

    await runMediaAction(async () => {
      const enabled = !cameraOn;
      await room.localParticipant.setCameraEnabled(enabled);
      setCameraOn(enabled);
    });
  }

  async function toggleMicrophone() {
    const room = roomRef.current;
    if (!room || !permissions.microphone) return;

    await runMediaAction(async () => {
      const enabled = !microphoneOn;
      await room.localParticipant.setMicrophoneEnabled(enabled);
      setMicrophoneOn(enabled);
    });
  }

  async function toggleScreenShare() {
    const room = roomRef.current;
    if (!room || !permissions.screen) return;

    await runMediaAction(async () => {
      const enabled = !screenOn;
      await room.localParticipant.setScreenShareEnabled(enabled);
      setScreenOn(enabled);
    });
  }

  async function leaveRoom() {
    intentionalLeaveRef.current = true;
    setRejoinAvailable(false);
    setStatus("Leaving seminar...");

    try {
      await roomRef.current?.disconnect();
    } finally {
      roomRef.current = null;
      onLeave();
    }
  }

  return (
    <main className="seminar-access-page student-room-page">
      <header className="seminar-access-header">
        <a href="/" className="seminar-access-brand">
          <span className="seminar-brand-mark">S</span>
          <span>STAR STEPS</span>
        </a>
        <span className="seminar-header-label">LIVE SEMINAR</span>
      </header>

      <section className="student-room-content">
        <div className="student-room-heading">
          <span className="seminar-live-indicator">
            {connected
              ? "CONNECTED"
              : reconnecting
                ? "RECONNECTING"
                : rejoinBlocked
                  ? "DISCONNECTED"
                  : "CONNECTING"}
          </span>

          <h1>{session.seminarName}</h1>

          <p>
            {session.seminarDate} · {session.seminarTime} ·{" "}
            {session.seminarSlot}
          </p>

          <p>Welcome, {registration.studentName}</p>
        </div>

        <div className="student-room-stage">
          <div ref={mediaRef} className="student-room-media">
            {!connected && <p>{status}</p>}
          </div>
        </div>

        {cameraOn && (
          <div className="student-local-preview-wrap">
            <span>Your camera preview</span>
            <video
              ref={localVideoRef}
              autoPlay
              muted
              playsInline
              className="student-local-preview"
            />
          </div>
        )}

        <p className="student-room-status" role="status">
          {status}
        </p>

        {error && (
          <div className="seminar-error" role="alert">
            {error}
          </div>
        )}

        {reconnecting && (
          <div className="student-reconnect-panel" role="status">
            Your connection was interrupted. The portal is trying to reconnect.
          </div>
        )}

        {rejoinAvailable && !rejoinBlocked && (
          <div className="student-reconnect-panel" role="status">
            <span>You are disconnected from the seminar.</span>
            <button
              type="button"
              disabled={joining}
              onClick={() => void rejoinRef.current?.()}
            >
              {joining ? "Rejoining..." : "Rejoin seminar"}
            </button>
          </div>
        )}

        <div className="student-room-permissions">
          <strong>Host media permissions</strong>
          <span>Camera: {permissions.camera ? "Allowed" : "Not allowed"}</span>
          <span>
            Microphone: {permissions.microphone ? "Allowed" : "Not allowed"}
          </span>
          <span>
            Screen share: {permissions.screen ? "Allowed" : "Not allowed"}
          </span>
        </div>

        <div className="student-room-controls">
          <div className="student-media-actions">
            {permissions.camera && (
              <button
                type="button"
                disabled={!connected || mediaBusy}
                onClick={() => void toggleCamera()}
              >
                {cameraOn ? "Turn camera off" : "Turn camera on"}
              </button>
            )}

            {permissions.microphone && (
              <button
                type="button"
                disabled={!connected || mediaBusy}
                onClick={() => void toggleMicrophone()}
              >
                {microphoneOn ? "Mute microphone" : "Unmute microphone"}
              </button>
            )}

            {permissions.screen && (
              <button
                type="button"
                disabled={!connected || mediaBusy}
                onClick={() => void toggleScreenShare()}
              >
                {screenOn ? "Stop screen sharing" : "Share screen"}
              </button>
            )}
          </div>

          <span>
            {!permissions.camera &&
            !permissions.microphone &&
            !permissions.screen
              ? "You can watch and listen. Ask the host to grant speaking or camera access."
              : "Use the controls granted by your host."}
          </span>

          <button
            type="button"
            disabled={joining}
            onClick={() => void leaveRoom()}
          >
            Leave Seminar
          </button>
        </div>
      </section>
    </main>
  );
}
