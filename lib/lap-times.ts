import { backend, hasBackend } from "./backend";
import type { CircuitId } from "./circuits";
import { toGhost, type Ghost, type Lap } from "./ghosts";

/** Fired on window when a lap has been saved. */
export const LAP_SAVED = "amp-racer:lap-saved";

export function formatTime(seconds: number) {
  const ms = Math.round(seconds * 1000);
  const pad = (n: number, size: number) => String(n).padStart(size, "0");
  return `${Math.floor(ms / 60000)}:${pad(Math.floor(ms / 1000) % 60, 2)}.${pad(ms % 1000, 3)}`;
}

// Without a backend (plain `npm run dev`), only the best lap is kept, in this browser.
type LocalLap = Lap & { path: number[] | null };
const localKey = (circuit: CircuitId) => `amp-racer:lap:${circuit}`;

function localLap(circuit: CircuitId): LocalLap | null {
  try {
    return JSON.parse(localStorage.getItem(localKey(circuit)) ?? "null");
  } catch {
    return null;
  }
}

/** The signed-in player's best lap on a circuit in seconds, or null if there isn't one. */
export async function loadBestLap(circuit: CircuitId): Promise<number | null> {
  if (!hasBackend) {
    const lap = localLap(circuit);
    return lap && lap.lap_time_ms / 1000;
  }
  const { data, error } = await backend()
    .from("lap_times")
    .select("lap_time_ms")
    .eq("circuit", circuit)
    .order("lap_time_ms")
    .limit(1);
  if (error) console.error("Could not load the best lap:", error.code, error.message);
  return data?.length ? data[0].lap_time_ms / 1000 : null;
}

/** Saves a finished lap and its path. Returns false if it couldn't be saved. */
export async function saveLap(
  circuit: CircuitId, seconds: number, path: number[] | null,
): Promise<boolean> {
  const lap_time_ms = Math.round(seconds * 1000);
  if (hasBackend) {
    const { error } = await backend().from("lap_times").insert({ circuit, lap_time_ms, path });
    if (error) {
      console.error("Could not save the lap:", error.code, error.message);
      return false;
    }
  } else {
    const best = localLap(circuit);
    if (best && best.lap_time_ms <= lap_time_ms) return true;
    const lap: LocalLap = { player: "You", lap_time_ms, created_at: new Date().toISOString(), path };
    try {
      localStorage.setItem(localKey(circuit), JSON.stringify(lap));
    } catch {
      return false;
    }
  }
  window.dispatchEvent(new Event(LAP_SAVED));
  return true;
}

/**
 * The ten fastest players on a circuit, or null if the list couldn't be loaded. With a group's id,
 * only its players. Without one, it works signed out.
 */
export async function loadLeaderboard(
  circuit: CircuitId, group: string | null,
): Promise<Lap[] | null> {
  if (!hasBackend) {
    const lap = localLap(circuit);
    return lap ? [lap] : [];
  }
  const { data, error } = await backend().rpc("leaderboard", { on_circuit: circuit, in_group: group });
  if (error) console.error("Could not load the leaderboard:", error.code, error.message);
  return error ? null : data;
}

/** The fastest recorded laps on a circuit. The group works as in loadLeaderboard. */
export async function loadGhosts(circuit: CircuitId, group: string | null): Promise<Ghost[] | null> {
  if (!hasBackend) {
    const lap = localLap(circuit);
    return lap?.path ? [toGhost({ ...lap, path: lap.path })] : [];
  }
  const { data, error } = await backend().rpc("ghosts", { on_circuit: circuit, in_group: group });
  if (error) console.error("Could not load the ghosts:", error.code, error.message);
  return error ? null : data.map(toGhost);
}
