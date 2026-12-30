import { BedrockRuntimeClient, ConverseCommand, type Message } from "@aws-sdk/client-bedrock-runtime";
import { playerId } from "@/lib/player";
import { CIRCUITS, type Circuit } from "@/lib/circuits";
import { MAX_CHARS, RACE_EVENTS, SPEAKERS, type CommentaryRequest, type Speaker } from "@/lib/commentary";

// Amplify's Bedrock integration sets the BEDROCK_ variables. AI_MODEL_ID is for an
// integration that isn't tied to one model, and for `npm run dev`. With no model set,
// there is no commentary, so nobody is billed by surprise.
const REGION = process.env.BEDROCK_REGION ?? process.env.AWS_REGION ?? "us-east-1";
const MODEL = process.env.BEDROCK_MODEL_ID ?? process.env.AI_MODEL_ID;

const MIN_INTERVAL_MS = 3000; // per player
const MAX_TRIES = 3; // at a line that fits
const TIMEOUT_MS = 6000; // for the whole answer: a late line is no use

const PERSONAS: Record<Speaker, string> = {
  HANK: "You are HANK, a veteran race commentator: calm, dry and warm, with decades of races behind you. You never shout.",
  PIXEL: "You are PIXEL, a young race commentator and the sport's biggest fan: breathless, playful and thrilled by everything.",
};

const partnerOf = (speaker: Speaker): Speaker => (speaker === "HANK" ? "PIXEL" : "HANK");

const RULES = `You and your partner call AMPRACER, an arcade street race through New York and Las Vegas. The driver races the clock and a target time called the pacer.

Say one spoken line about the moment you are given. It appears as a tiny subtitle, so it must be ${MAX_CHARS} characters or fewer, counting spaces and punctuation. Aim for two or three short words, like "What a lap!", "Solid, no record." or "Boost is lit!", but use your own wording. Use only the facts given: don't invent drivers, positions or numbers. If your partner's last line is given, don't repeat its wording. Reply with the line only: no name, quotation marks, emoji or stage directions.`;

let client: BedrockRuntimeClient | undefined;
const lastCall = new Map<string, number>(); // per server instance, so only a brake on bursts

function parse(body: unknown): (CommentaryRequest & { track: Circuit }) | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Partial<CommentaryRequest>;
  const track = CIRCUITS.find((c) => c.id === b.circuit);
  const valid =
    track && RACE_EVENTS.includes(b.event!) && SPEAKERS.includes(b.speaker!) &&
    Number.isInteger(b.lap) && Number.isFinite(b.lapTime) && Number.isFinite(b.gap) &&
    typeof b.newBest === "boolean" &&
    typeof b.previous === "string" && b.previous.length <= 300;
  return valid ? { ...(b as CommentaryRequest), track } : null;
}

function describe({ event, track, lap, lapTime, gap, newBest, speaker, previous }: NonNullable<ReturnType<typeof parse>>) {
  const toPacer = `${Math.abs(gap).toFixed(1)} seconds ${gap < 0 ? "ahead of" : "behind"} the pacer`;
  const moment = {
    start: "The car has just crossed the start line and the clock is running.",
    boost: "The car has just fired a speed boost.",
    drift: "The car is holding a long slide through a corner.",
    pacer: `The car is neck and neck with the pacer: ${toPacer}, ${lapTime.toFixed(0)} seconds into the lap.`,
    lap: `The driver has just finished a lap. Lap time: ${lapTime.toFixed(2)} seconds, ${toPacer}. New personal best: ${newBest ? "yes" : "no"}.`,
  }[event];
  return [
    `Circuit: ${track.name} in ${track.place}, ${(track.length / 1000).toFixed(1)} km. Lap ${lap} of ${track.laps}.`,
    `Moment: ${moment}`,
    previous && `${partnerOf(speaker)}'s last line: ${previous}`,
  ].filter(Boolean).join("\n");
}

function cleanLine(text: string) {
  return text
    .replace(/\s+/g, " ")
    .replace(/^[\s"“]*((HANK|PIXEL)\s*:)?[\s"“]*/i, "")
    .replace(/[\s"”]+$/, "");
}

// Models are poor at counting characters, so a line that is too long goes back to be
// shortened. One that is still too long isn't shown: cut short, it wouldn't make sense.
async function askForLine(model: string, moment: NonNullable<ReturnType<typeof parse>>, signal: AbortSignal) {
  client ??= new BedrockRuntimeClient({ region: REGION, maxAttempts: 1 });
  const messages: Message[] = [{ role: "user", content: [{ text: describe(moment) }] }];
  for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
    const reply = await client.send(
      new ConverseCommand({
        modelId: model,
        system: [{ text: `${PERSONAS[moment.speaker]}\n\n${RULES}` }],
        messages,
        inferenceConfig: { maxTokens: 1000 }, // includes any thinking
        // Claude thinks before it answers, so ask it to keep that short.
        additionalModelRequestFields: model.includes("anthropic.") ? { output_config: { effort: "low" } } : undefined,
      }),
      { abortSignal: signal },
    );
    const message = reply.output?.message;
    if (reply.stopReason !== "end_turn" || !message?.content) break;
    const line = cleanLine(message.content.map((block) => block.text ?? "").join(""));
    if (!line) break;
    const length = [...line].length;
    if (length <= MAX_CHARS) return line;
    messages.push(
      message,
      { role: "user", content: [{ text: `That is ${length} characters. Say it in two or three short words, ${MAX_CHARS} characters or fewer. Reply with the line only.` }] },
    );
  }
  return null;
}

const refuse = (status: number, error: string) => Response.json({ error }, { status });

export async function POST(request: Request) {
  // A JSON content type means other sites can't send this with a player's cookie.
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return refuse(415, "Send JSON.");
  }
  if (!MODEL) return refuse(503, "Commentary isn't set up.");
  // Each line costs money, so only signed-in players get one.
  const player = await playerId();
  if (!player) return refuse(401, "Sign in first.");
  const moment = parse(await request.json().catch(() => null));
  if (!moment) return refuse(400, "That isn't a race moment.");

  const now = Date.now();
  if (now - (lastCall.get(player) ?? 0) < MIN_INTERVAL_MS) return refuse(429, "Too soon.");
  lastCall.set(player, now);

  try {
    const line = await askForLine(MODEL, moment, AbortSignal.any([request.signal, AbortSignal.timeout(TIMEOUT_MS)]));
    if (!line) return refuse(502, "No line this time.");
    return Response.json({ speaker: moment.speaker, line });
  } catch (error) {
    if (!request.signal.aborted) {
      const reason = error instanceof Error ? `${error.name}: ${error.message}` : error;
      console.error(`Commentary failed (${MODEL} in ${REGION}):`, reason);
    }
    return refuse(502, "No line this time.");
  }
}
