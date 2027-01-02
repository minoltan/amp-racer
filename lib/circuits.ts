import * as THREE from "three";

// Units are metres. The ground is the XZ plane, with -Z at the top of the map.

export const SAMPLES = 1000; // points along each track, at equal distances

/** The part of town a circuit runs through. Each has its own buildings and streets. */
export type District = "midtown" | "harbour" | "beach" | "vegas";

/** Whether the district has water along its south side. */
export const hasWater = (district: District) => district === "harbour" || district === "beach";

type Corner = [x: number, z: number, radius: number];
type Definition = {
  id: string; // in the URL, and in the database's check constraint
  number: string;
  name: string;
  district: District;
  place: string; // the district, for players
  laps: number;
  pacer: number; // seconds to beat for one lap
  start: [x: number, z: number];
  corners: Corner[]; // clockwise on the map, in driving order from the start line
  pads: number[]; // boost pads, as fractions of the lap
  tower: [x: number, z: number]; // the skyscraper ahead of the start line
};

const DEFINITIONS = [
  {
    // The Amplify mark: a peak, with a slot cut between its foot and its right-hand bar.
    id: "amplify",
    number: "01",
    name: "Amplify",
    district: "midtown",
    place: "Midtown",
    laps: 3,
    pacer: 44,
    start: [-172, 105],
    corners: [
      [0, -195, 26], [215, 180, 24], [110, 180, 18], [-5, -20, 18],
      [-70, 95, 16], [15, 95, 18], [60, 180, 16], [-215, 180, 24],
    ],
    pads: [0.04, 0.31, 0.86],
    tower: [34, -254],
  },
  {
    // The outline of a λ: one long stroke with a leg branching off its left side.
    id: "lambda",
    number: "02",
    name: "Lambda Sprint",
    district: "harbour",
    place: "Harbour",
    laps: 1,
    pacer: 42,
    start: [-14, -123],
    corners: [
      [180, 200, 17], [100, 200, 20], [-1, 31, 16], [-120, 200, 18],
      [-200, 200, 17], [-38, -30, 20], [-140, -200, 17], [-60, -200, 20],
    ],
    pads: [0.05, 0.15, 0.33, 0.65, 0.83],
    tower: [216, 260],
  },
  {
    // A bucket from the side: a wide rim with a lip, and sides that taper to a round base.
    id: "s3",
    number: "03",
    name: "S3 Bucket",
    district: "beach",
    place: "Beachfront",
    laps: 2,
    pacer: 36,
    start: [-110, -170],
    corners: [
      [215, -170, 22], [215, -115, 20], [170, -115, 20], [118, 175, 45], [0, 205, 200],
      [-118, 175, 45], [-170, -115, 20], [-215, -115, 20], [-215, -170, 22],
    ],
    pads: [0.06, 0.32, 0.7],
    tower: [285, -170],
  },
  {
    // Up the Las Vegas Strip, round the Venetian and the Sphere, and back past the MGM Grand.
    // The landmarks stand where lib/world.ts's VEGAS puts them.
    id: "strip",
    number: "04",
    name: "Neon Strip",
    district: "vegas",
    place: "Las Vegas",
    laps: 2,
    pacer: 37,
    start: [-60, 20],
    corners: [
      [-60, -205, 24], [110, -205, 22], [110, -60, 18], [200, -60, 18],
      [200, 190, 26], [-150, 190, 24], [-150, 60, 18], [-60, 60, 18],
    ],
    pads: [0.05, 0.47, 0.68],
    tower: [-60, -258],
  },
] as const satisfies readonly Definition[];

export type CircuitId = (typeof DEFINITIONS)[number]["id"];

// Straight lines joined by true arcs, resampled at equal distances.
function traceTrack({ start, corners }: Pick<Definition, "start" | "corners">) {
  const line = new THREE.Vector2(...start);
  const points = corners.map(([x, z]) => new THREE.Vector2(x, z));
  const outline = [line];
  points.forEach((corner, i) => {
    const before = points[(i + points.length - 1) % points.length];
    const after = points[(i + 1) % points.length];
    const into = corner.clone().sub(before).normalize();
    const out = after.clone().sub(corner).normalize();
    const turn = Math.atan2(into.cross(out), into.dot(out));
    const radius = corners[i][2];
    const from = corner.clone().addScaledVector(into, -radius * Math.tan(Math.abs(turn) / 2));
    const toCentre = new THREE.Vector2(-into.y, into.x).multiplyScalar(Math.sign(turn) * radius);
    const centre = from.clone().add(toCentre);
    for (let k = 0; k <= 24; k++) {
      outline.push(from.clone().rotateAround(centre, (turn * k) / 24));
    }
  });
  outline.push(line);

  const lengths = [0];
  for (let i = 1; i < outline.length; i++) {
    lengths.push(lengths[i - 1] + outline[i].distanceTo(outline[i - 1]));
  }
  const length = lengths[lengths.length - 1];
  let k = 1;
  const track = Array.from({ length: SAMPLES }, (_, i) => {
    const at = (i / SAMPLES) * length;
    while (lengths[k] < at) k++;
    const p = outline[k - 1]
      .clone()
      .lerp(outline[k], (at - lengths[k - 1]) / (lengths[k] - lengths[k - 1] || 1));
    return new THREE.Vector3(p.x, 0, p.y);
  });
  const tangents = track.map((_, i) =>
    track[(i + 1) % SAMPLES].clone().sub(track[(i + SAMPLES - 1) % SAMPLES]).normalize(),
  );
  return { track, tangents, length };
}

export const CIRCUITS = DEFINITIONS.map((d) => ({
  ...(d as Definition),
  id: d.id as CircuitId,
  ...traceTrack(d as Definition),
}));
export type Circuit = (typeof CIRCUITS)[number];

/** The circuit named in ?circuit=, by id or number. Anything else gives the first one. */
export function findCircuit(param: string | null): Circuit {
  const wanted = param?.trim().toLowerCase().padStart(2, "0");
  return CIRCUITS.find((c) => c.id === wanted || c.number === wanted) ?? CIRCUITS[0];
}

/** A point beside the track; negative offsets are on the left. */
export function beside({ track, tangents }: Circuit, i: number, offset: number, y = 0) {
  const p = track[i % SAMPLES];
  const t = tangents[i % SAMPLES];
  return new THREE.Vector3(p.x - t.z * offset, y, p.z + t.x * offset);
}

export function nearestOnTrack({ track }: Circuit, x: number, z: number) {
  let index = 0;
  let best = Infinity;
  for (let i = 0; i < SAMPLES; i++) {
    const d = (track[i].x - x) ** 2 + (track[i].z - z) ** 2;
    if (d < best) {
      best = d;
      index = i;
    }
  }
  return { index, distance: Math.sqrt(best) };
}
