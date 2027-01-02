// Recording a lap, and playing it back as a ghost. A path is a flat list with four
// whole numbers per frame, each the change since the frame before: time (ms), x (cm),
// z (cm) and heading (milliradians).

const MAX_FRAMES = 20000; // the database refuses longer paths

export type Recording = { path: number[]; last: [number, number, number, number] };

export const newRecording = (): Recording => ({ path: [], last: [0, 0, 0, 0] });

export function recordFrame(r: Recording, seconds: number, x: number, z: number, heading: number) {
  if (r.path.length > MAX_FRAMES * 4) return;
  const next = [seconds * 1000, x * 100, z * 100, heading * 1000].map(Math.round) as Recording["last"];
  // Rounding before taking the difference keeps errors from adding up.
  next.forEach((value, i) => r.path.push(value - r.last[i]));
  r.last = next;
}

const MIN_FRAMES = 8; // fewer than this means saveLap fired before the car was moving

/** The finished path, or null if it is too short or too long to be a valid lap. */
export const finishedPath = (r: Recording) =>
  r.path.length < MIN_FRAMES * 4 || r.path.length > MAX_FRAMES * 4 ? null : r.path;

export type Lap = { player: string; lap_time_ms: number; created_at: string };
export type Ghost = {
  key: string;
  player: string;
  seconds: number; // lap time
  frames: Float32Array; // time, x, z and heading per frame, in seconds, metres and radians
};

export const lapKey = (lap: Lap) => `${lap.player} ${lap.lap_time_ms} ${lap.created_at}`;

export function toGhost(lap: Lap & { path: number[] }): Ghost {
  const frames = new Float32Array(lap.path.length);
  const at = [0, 0, 0, 0];
  const scale = [1000, 100, 100, 1000];
  lap.path.forEach((change, i) => {
    at[i % 4] += change;
    frames[i] = at[i % 4] / scale[i % 4];
  });
  return { key: lapKey(lap), player: lap.player, seconds: lap.lap_time_ms / 1000, frames };
}

/** Where a ghost is, and how fast, at a time in its lap. It stops at either end. */
export function ghostAt({ frames }: Ghost, seconds: number) {
  let low = 0;
  let high = frames.length / 4 - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (frames[middle * 4] <= seconds) low = middle;
    else high = middle;
  }
  const a = low * 4;
  const b = high * 4;
  const span = frames[b] - frames[a] || 1;
  const k = Math.min(1, Math.max(0, (seconds - frames[a]) / span));
  const mix = (i: number) => frames[a + i] + (frames[b + i] - frames[a + i]) * k;
  return {
    x: mix(1), z: mix(2), heading: mix(3),
    speed: Math.hypot(frames[b + 1] - frames[a + 1], frames[b + 2] - frames[a + 2]) / span,
  };
}
