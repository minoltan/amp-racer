// Shared by the game and /api/commentary.

/** Every line is shorter than 22 characters, spaces included. */
export const MAX_CHARS = 21;

export type Speaker = "HANK" | "PIXEL";
export const SPEAKERS: readonly Speaker[] = ["HANK", "PIXEL"];

export const RACE_EVENTS = ["start", "boost", "drift", "pacer", "lap"] as const;

/** Something worth talking about, and where the race stood at that moment. */
export type Moment = {
  event: (typeof RACE_EVENTS)[number];
  lap: number;
  lapTime: number; // seconds
  gap: number; // seconds behind the pacer, negative when ahead
  newBest: boolean; // only a finished lap can be one
};

export type CommentaryRequest = Moment & { circuit: string; speaker: Speaker; previous: string };
