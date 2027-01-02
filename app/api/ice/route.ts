import { createHmac } from "node:crypto";
import { GetSignalingChannelEndpointCommand, KinesisVideoClient } from "@aws-sdk/client-kinesis-video";
import { GetIceServerConfigCommand, KinesisVideoSignalingClient } from "@aws-sdk/client-kinesis-video-signaling";
import { playerId } from "@/lib/player";

// The servers a racer's browser uses to reach the others (lib/race.ts). STUN tells it its own
// public address, which is enough on most home networks. Company and mobile networks often block
// a direct connection, and then a TURN server passes the traffic on instead.
//
// A TURN server's password can't go in the page, or anyone could use the relay at your cost. So
// this route hands each signed-in player credentials that expire, from whichever is set up:
//
// - Amazon Kinesis Video Streams' managed TURN: TURN_KVS_CHANNEL_ARN, the ARN of a signaling
//   channel. Amplify's scoped permissions don't cover Kinesis Video Streams, so the calls use an
//   IAM user's keys, TURN_KVS_ACCESS_KEY_ID and TURN_KVS_SECRET_ACCESS_KEY, allowed only
//   kinesisvideo:GetSignalingChannelEndpoint and kinesisvideo:GetIceServerConfig on that channel.
//   Without the keys, the server's own AWS credentials are used.
// - Your own coturn, run with `use-auth-secret`: TURN_URLS (comma-separated) and TURN_SECRET.
// - RACE_ICE_SERVERS: a JSON list added as it is, for any other server.
//
// With none of them, players get STUN only, and some won't be able to connect.

const STUN: RTCIceServer = { urls: "stun:stun.cloudflare.com:3478" };
const COTURN_TTL_S = 6 * 60 * 60;
const TIMEOUT_MS = 5000;

// ------------------------------------------------------------ Kinesis Video Streams

let kvs: { signaling: KinesisVideoSignalingClient; channel: string } | undefined;

async function kvsClient(channel: string) {
  if (kvs?.channel === channel) return kvs.signaling;
  const region = channel.split(":")[3];
  const { TURN_KVS_ACCESS_KEY_ID: accessKeyId, TURN_KVS_SECRET_ACCESS_KEY: secretAccessKey } = process.env;
  const credentials = accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : undefined;
  // The channel's own address for its HTTPS calls. It doesn't change, so it's asked for once.
  const { ResourceEndpointList } = await new KinesisVideoClient({ region, credentials, maxAttempts: 2 }).send(
    new GetSignalingChannelEndpointCommand({
      ChannelARN: channel,
      SingleMasterChannelEndpointConfiguration: { Protocols: ["HTTPS"], Role: "VIEWER" },
    }),
    { abortSignal: AbortSignal.timeout(TIMEOUT_MS) },
  );
  const endpoint = ResourceEndpointList?.find((e) => e.Protocol === "HTTPS")?.ResourceEndpoint;
  if (!endpoint) throw new Error("The signaling channel has no HTTPS endpoint.");
  const signaling = new KinesisVideoSignalingClient({ region, endpoint, credentials, maxAttempts: 2 });
  kvs = { signaling, channel };
  return signaling;
}

async function kinesis(channel: string): Promise<{ servers: RTCIceServer[]; ttl: number }> {
  const signaling = await kvsClient(channel);
  const { IceServerList = [] } = await signaling.send(
    new GetIceServerConfigCommand({ ChannelARN: channel, Service: "TURN" }),
    { abortSignal: AbortSignal.timeout(TIMEOUT_MS) },
  );
  const servers = IceServerList.filter((s) => s.Uris?.length).map((s) => ({
    urls: s.Uris!, username: s.Username, credential: s.Password,
  }));
  // These last minutes, not hours, so the browser has to ask again sooner.
  const ttl = Math.min(...IceServerList.map((s) => s.Ttl ?? Infinity));
  return { servers, ttl };
}

// ------------------------------------------------------------ the others

// coturn's `use-auth-secret`: the username says when it expires, signed with the shared secret.
function coturn(urls: string, secret: string, player: string): RTCIceServer {
  const username = `${Math.floor(Date.now() / 1000) + COTURN_TTL_S}:${player}`;
  return {
    urls: urls.split(",").map((url) => url.trim()).filter(Boolean),
    username,
    credential: createHmac("sha1", secret).update(username).digest("base64"),
  };
}

function extra(): RTCIceServer[] {
  const listed = process.env.RACE_ICE_SERVERS;
  if (!listed) return [];
  try {
    return [JSON.parse(listed)].flat();
  } catch {
    console.error("RACE_ICE_SERVERS isn't a JSON list.");
    return [];
  }
}

// ------------------------------------------------------------ the route

export async function POST(request: Request) {
  // A JSON content type means other sites can't send this with a player's cookie.
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return Response.json({ error: "Send JSON." }, { status: 415 });
  }
  const player = await playerId();
  if (!player) return Response.json({ error: "Sign in first." }, { status: 401 });

  const iceServers: RTCIceServer[] = [STUN, ...extra()];
  let ttl = COTURN_TTL_S; // seconds until the first credentials expire
  const { TURN_KVS_CHANNEL_ARN, TURN_URLS, TURN_SECRET } = process.env;
  if (TURN_URLS && TURN_SECRET) iceServers.push(coturn(TURN_URLS, TURN_SECRET, player));
  if (TURN_KVS_CHANNEL_ARN) {
    try {
      const got = await kinesis(TURN_KVS_CHANNEL_ARN);
      iceServers.push(...got.servers);
      ttl = Math.min(ttl, got.ttl);
    } catch (error) {
      kvs = undefined; // look the endpoint up again next time
      // Players can still connect directly, where their networks allow it.
      console.error("Could not get TURN credentials:", error instanceof Error ? `${error.name}: ${error.message}` : error);
    }
  }
  return Response.json({ iceServers, ttl }, { headers: { "Cache-Control": "no-store" } });
}
