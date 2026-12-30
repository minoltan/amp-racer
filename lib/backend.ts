import { createClient } from "@aws-amplifygen3/backend-client-js";
import type { CircuitId } from "./circuits";
import type { Group } from "./groups";

type LapTime = {
  id: number;
  owner_id: string;
  player: string;
  circuit: CircuitId;
  lap_time_ms: number;
  path: number[] | null;
  created_at: string;
};

type Database = {
  public: {
    Tables: {
      lap_times: {
        Row: LapTime;
        Insert: Pick<LapTime, "circuit" | "lap_time_ms" | "path">;
        Update: Partial<Pick<LapTime, "player" | "lap_time_ms">>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      leaderboard: {
        Args: { on_circuit: CircuitId; in_group: string | null };
        Returns: Pick<LapTime, "player" | "lap_time_ms" | "created_at">[];
      };
      ghosts: {
        Args: { on_circuit: CircuitId; in_group: string | null };
        Returns: (Pick<LapTime, "player" | "lap_time_ms" | "created_at"> & { path: number[] })[];
      };
      my_groups: { Args: Record<never, never>; Returns: Group[] };
      create_group: { Args: { group_name: string }; Returns: string | null };
      invited_group: { Args: { code: string }; Returns: string | null };
      join_group: { Args: { code: string }; Returns: string | null };
      leave_group: { Args: { from_group: string }; Returns: undefined };
      create_race: {
        Args: { on_circuit: CircuitId; in_daytime: boolean; my_car: string };
        Returns: { code: string; player: string }[];
      };
      join_race: {
        Args: { race_code: string; my_car: string; old_player: string | null };
        Returns: { player: string | null; problem: string | null }[];
      };
      sync_race: {
        Args: { me: string; my_car: string; outbox: { to: string; data: string }[] };
        Returns: Record<string, unknown> | null;
      };
      update_race: {
        Args: { me: string; on_circuit: CircuitId; in_daytime: boolean; is_open: boolean };
        Returns: boolean;
      };
      leave_race: { Args: { me: string }; Returns: undefined };
    };
  };
};

export type BackendFunctions = Database["public"]["Functions"];

// Amplify sets both, and next.config.ts puts them in the browser bundle. The
// publishable key is meant to be public: row level security protects the data.
const url = process.env.AMPLIFY_BACKEND_URL;
const key = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY;

export const hasBackend = Boolean(url && key);

let client: ReturnType<typeof createClient<Database>> | undefined;

// Browser only: call it from effects and event handlers, never while rendering.
export function backend() {
  // The session goes in a cookie so that /api/commentary can tell who is signed in.
  client ??= createClient<Database>(url!, key!, { auth: { sessionStore: "cookie" } });
  return client;
}
