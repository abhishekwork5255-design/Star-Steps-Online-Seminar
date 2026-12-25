import { AccessToken, RoomServiceClient } from "livekit-server-sdk";

function liveKitConfig() {
  const rawUrl = process.env.LIVEKIT_URL;
  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;

  if (!rawUrl || !apiKey || !apiSecret) {
    throw new Error("LiveKit server configuration is incomplete.");
  }

  const host = rawUrl.replace(/^wss:/i, "https:").replace(/^ws:/i, "http:");

  return { host, apiKey, apiSecret };
}

export function getRoomService() {
  const { host, apiKey, apiSecret } = liveKitConfig();
  return new RoomServiceClient(host, apiKey, apiSecret);
}

export async function createRoomIfMissing(roomName: string, capacity = 100) {
  const service = getRoomService();
  const existing = await service.listRooms([roomName]);

  if (existing.length > 0) return existing[0];

  return service.createRoom({
    name: roomName,
    maxParticipants: Math.min(101, Math.max(1, capacity)),
    emptyTimeout: 300,
    departureTimeout: 30,
  });
}

export async function createParticipantToken(input: {
  identity: string;
  name: string;
  roomName: string;
  role: "host" | "student";
  metadata?: Record<string, string>;
}) {
  const { apiKey, apiSecret } = liveKitConfig();

  const token = new AccessToken(apiKey, apiSecret, {
    identity: input.identity,
    name: input.name,
    ttl: "10m",
  });

  token.metadata = JSON.stringify(input.metadata || {});

  if (input.role === "host") {
    token.addGrant({
      roomJoin: true,
      room: input.roomName,
      roomAdmin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });
  } else {
    token.addGrant({
      roomJoin: true,
      room: input.roomName,
      canPublish: false,
      canSubscribe: true,
      canPublishData: true,
    });
  }

  return token.toJwt();
}
