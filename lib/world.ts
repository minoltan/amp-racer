import * as THREE from "three";
import {
  SAMPLES, beside, nearestOnTrack, type Circuit, type CircuitId, type District,
} from "./circuits";

// Where everything in a circuit's city stands. Nothing here is random between visits: the same
// circuit always gives the same city, so every player sees, and can hit, the same things.

export const ROAD_W = 14;
export const CURB_W = 1.2;
export const LIMIT_X = 300; // the car can't drive further out than this
export const LIMIT_Z = 250;
const EDGE = ROAD_W / 2 + CURB_W; // from the middle of the road to the pavement
export const POST_OFFSET = EDGE + 1.2;

export const PAD = {
  length: 10, // metres
  halfWidth: 3.4,
  boost: 0.7, // seconds
  color: "#ffd21a",
};

// Colours above 1 are what the bloom pass picks up.
export const glow = (hex: string, strength: number) =>
  new THREE.Color(hex).multiplyScalar(strength);

const makeRandom = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const pick = <T,>(list: readonly T[], at: number) => list[Math.floor(at * list.length)];
const colors = (...list: string[]) => list.map((c) => new THREE.Color(c));

// ---------------------------------------------------------------- road

// Strips running along the track, merged into one mesh with a colour per vertex.
type Strip = {
  from: number; fromY: number;
  to: number; toY: number;
  color: (i: number) => THREE.Color | null; // null leaves a gap
};
function stripGeometry(circuit: Circuit, strips: Strip[]) {
  const positions: number[] = [];
  const shades: number[] = [];
  for (const s of strips) {
    for (let i = 0; i < SAMPLES; i++) {
      const color = s.color(i);
      if (!color) continue;
      const a = beside(circuit, i, s.from, s.fromY);
      const b = beside(circuit, i, s.to, s.toY);
      const c = beside(circuit, i + 1, s.from, s.fromY);
      const d = beside(circuit, i + 1, s.to, s.toY);
      for (const v of [a, b, c, c, b, d]) {
        positions.push(v.x, v.y, v.z);
        shades.push(color.r, color.g, color.b);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(shades, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function buildRoad(circuit: Circuit) {
  const half = ROAD_W / 2;
  const square = ROAD_W / 10;
  const plain = new THREE.Color("#ffffff");
  const white = new THREE.Color("#f2f0ea");
  const black = new THREE.Color("#101018");
  const neon = glow("#12d8ff", 2.6);
  const curbWhite = new THREE.Color("#d9d9e2");
  const curbRed = new THREE.Color("#d8121f");
  const curb = (i: number) => (i % 4 < 2 ? curbRed : curbWhite);
  return {
    // Its material gives it a colour, which depends on the time of day.
    asphalt: stripGeometry(circuit, [{ from: -half, fromY: 0.04, to: half, toY: 0.04, color: () => plain }]),
    markings: stripGeometry(circuit, [
      { from: -0.12, fromY: 0.07, to: 0.12, toY: 0.07, color: (i) => (i % 6 < 2 ? white : null) },
      // Chequered start/finish line
      ...Array.from({ length: 10 }, (_, col) => ({
        from: -half + col * square, fromY: 0.09,
        to: -half + (col + 1) * square, toY: 0.09,
        color: (i: number) => (i > 1 ? null : (i + col) % 2 ? black : white),
      })),
    ]),
    curbs: stripGeometry(circuit, [-1, 1].map((side) => (
      { from: side * half, fromY: 0.04, to: side * EDGE, toY: 0.22, color: curb }
    ))),
    neon: stripGeometry(circuit, [-1, 1].flatMap((side) => [
      { from: side * half - 0.13, fromY: 0.08, to: side * half + 0.13, toY: 0.08, color: () => neon },
      { from: side * EDGE, fromY: 0.1, to: side * EDGE, toY: 0.5, color: () => neon },
    ])),
  };
}

// ---------------------------------------------------------------- city

export type Placed = {
  at: [number, number, number];
  size: [number, number, number];
  spin?: number;
  color?: THREE.Color;
};
type Footprint = { x: number; z: number; hw: number; hd: number }; // half width, half depth

/** A flat rectangle on a wall or roof, facing (nx, nz) and showing one picture of the sign sheet. */
export type Board = { at: [number, number, number]; nx: number; nz: number; w: number; h: number; picture: number };
export const SHOPS = 16; // pictures before this are shop signs, and the rest are billboards
export const BILLBOARDS = 4;

const LOT = 27;
const COLUMNS = Array.from({ length: 25 }, (_, i) => -324 + i * LOT);
const ROWS = Array.from({ length: 23 }, (_, i) => -297 + i * LOT);
// Every fifth line of lots is a street instead. Avenues run along Z, and cross streets along X.
const isStreet = (i: number) => i % 5 === 3;
const AVENUES = COLUMNS.filter((_, i) => isStreet(i));
const STREETS = ROWS.filter((_, i) => isStreet(i));
export const STREET_W = 12;

const STYLES: Record<District, {
  height: (r: number, gap: number) => number;
  setbacks: boolean;
  waterfront: boolean; // no buildings on the south side, which is by the water
  tree: "tree" | "palm";
  trees: number; // the share of places for a tree that have one
  neon: number; // the share of buildings by the road with a neon blade sign
}> = {
  midtown: {
    height: (r, gap) => 20 + r ** 2 * 80 + Math.min(35, gap * 0.35),
    setbacks: true, waterfront: false, tree: "tree", trees: 0.62, neon: 0.5,
  },
  harbour: {
    height: (r, gap) => 8 + r ** 2 * 20 + Math.min(30, gap * 0.22),
    setbacks: false, waterfront: true, tree: "tree", trees: 0.16, neon: 0.5,
  },
  beach: {
    height: (r, gap) => 9 + r ** 2 * 24 + Math.min(45, gap * 0.4),
    setbacks: false, waterfront: true, tree: "palm", trees: 0.75, neon: 0.5,
  },
  vegas: {
    // Low casinos, so the landmarks stand out
    height: (r, gap) => 7 + r ** 2 * 18 + Math.min(12, gap * 0.12),
    setbacks: false, waterfront: false, tree: "palm", trees: 0.7, neon: 0.9,
  },
};

// ---------------------------------------------------------------- Las Vegas landmarks

/** Where the Neon Strip's landmarks stand. app/city.tsx draws the parts that aren't hotels. */
export const VEGAS = {
  sphere: { x: 60, z: 0, radius: 34 },
  wheel: { x: 250, z: 40, radius: 38 }, // the High Roller
  campanile: { x: -38, z: -80 }, // the Venetian's bell tower
  colonnade: { x: -82, from: -140, to: -60 }, // Caesars Palace's columns along the Strip
  pool: { x: -110, z: -100, w: 24, d: 56 }, // and its fountain pool behind them
  signs: [
    // High on the hotels, facing the track: where, the way it faces, how wide, and the name
    { x: 35, z: -151.6, y: 76, nx: 0, nz: 1, width: 40, text: "THE VENETIAN" },
    { x: -176.6, z: -110, y: 66, nx: 1, nz: 0, width: 40, text: "CAESARS PALACE" },
    { x: 80, z: 150.4, y: 59.5, nx: 0, nz: 1, width: 30, text: "MGM GRAND" }, // on the roof's front edge
  ],
};

/** The landmarks' hotel towers, drawn with windows in their own colours, and what they take up. */
function buildLandmarks(circuit: Circuit) {
  const hotels: Placed[] = [];
  const solid: Footprint[] = []; // what the car bounces off
  const reserved: Footprint[] = []; // where no other building or street goes
  if (circuit.district !== "vegas") return { hotels, solid, reserved };
  const hotel = (x: number, z: number, w: number, d: number, height: number, color: string, from = 0) => {
    hotels.push({ at: [x, from + height / 2, z], size: [w, height, d], color: new THREE.Color(color) });
    if (!from) solid.push({ x, z, hw: w / 2, hd: d / 2 });
  };
  // The Venetian: a cross-shaped tower, and the pink palace in front of it on the Strip
  hotel(35, -160, 64, 16, 82, "#e8d5ab");
  hotel(35, -160, 16, 44, 82, "#e8d5ab");
  hotel(35, -160, 22, 22, 7, "#d6bd8c", 82);
  hotel(-25, -110, 40, 22, 17, "#eab8a6");
  // Caesars Palace: three white towers behind the colonnade
  hotel(-150, -150, 56, 16, 66, "#f2ede0");
  hotel(-185, -110, 16, 56, 74, "#efe9da");
  hotel(-140, -60, 40, 16, 50, "#ede6d4");
  // The MGM Grand: emerald glass, in a cross
  hotel(80, 120, 80, 16, 56, "#1c9a62");
  hotel(80, 120, 16, 60, 56, "#1c9a62");
  hotel(80, 120, 26, 26, 6, "#167a4e", 56);

  const { sphere, wheel, campanile, colonnade, pool } = VEGAS;
  solid.push(
    { x: sphere.x, z: sphere.z, hw: sphere.radius * 0.88, hd: sphere.radius * 0.88 },
    { x: wheel.x, z: wheel.z - 11, hw: 8.5, hd: 2 }, // the feet of its legs
    { x: campanile.x, z: campanile.z, hw: 3.8, hd: 3.8 },
    { x: colonnade.x, z: (colonnade.from + colonnade.to) / 2, hw: 1.6, hd: (colonnade.to - colonnade.from) / 2 + 2 },
  );
  reserved.push(
    ...solid,
    { x: wheel.x, z: wheel.z - 4, hw: wheel.radius + 5, hd: 9 }, // the wheel itself, in the air
    { x: pool.x, z: pool.z, hw: pool.w / 2 + 3, hd: pool.d / 2 + 3 },
  );
  return { hotels, solid, reserved };
}

const overlaps = (list: Footprint[], x: number, z: number, hw: number, hd: number, margin = 1) =>
  list.some((f) => Math.abs(x - f.x) < hw + f.hw + margin && Math.abs(z - f.z) < hd + f.hd + margin);
export const SHORE_Z = 254; // where the water starts, in districts that have it
const WATERFRONT_Z = 205; // and where the buildings stop

/** Distance from the middle of the road to the nearest part of a rectangle. */
function roadGap(circuit: Circuit, x: number, z: number, hw: number, hd: number) {
  let best = Infinity;
  for (const p of circuit.track) {
    const dx = Math.max(0, Math.abs(p.x - x) - hw);
    const dz = Math.max(0, Math.abs(p.z - z) - hd);
    best = Math.min(best, dx * dx + dz * dz);
  }
  return Math.sqrt(best);
}

function buildCity(circuit: Circuit, landmarks: ReturnType<typeof buildLandmarks>) {
  const random = makeRandom(41);
  const style = STYLES[circuit.district];
  const footprints: Footprint[] = [...landmarks.solid];
  const blocks: Placed[] = []; // every box drawn with windows
  const tanks: Placed[] = []; // rooftop water towers
  const roofs: Placed[] = []; // air conditioning and billboard legs
  const signs: Placed[] = []; // neon blades
  const awnings: Placed[] = [];
  const boards: Board[] = [];
  const signColors = ["#ff2f7d", "#ffb02e", "#19d3ff", "#ff5a36", "#8b5cff"];
  const awningColors = colors("#b3202c", "#1f5f3f", "#22427c", "#c98a1b", "#6b2b52", "#e6e1d4");

  const block = (x: number, z: number, w: number, d: number, from: number, height: number) =>
    blocks.push({ at: [x, from + height / 2, z], size: [w, height, d] });

  // A stepped skyscraper with a spire, straight ahead of the start line.
  const tower = { x: circuit.tower[0], z: circuit.tower[1], hw: 20, hd: 20 };
  footprints.push(tower);
  block(tower.x, tower.z, 40, 40, 0, 42);
  block(tower.x, tower.z, 30, 30, 42, 46);
  block(tower.x, tower.z, 21, 21, 88, 46);
  block(tower.x, tower.z, 12, 12, 134, 14);
  const spire = {
    at: [tower.x, 168, tower.z] as const,
    size: [1.2, 40, 1.2] as const,
    color: glow("#ff3b5c", 2.2),
  };

  // One building per lot. Lots beside the road try smaller, shifted footprints
  // until one fits.
  COLUMNS.forEach((lx, i) => ROWS.forEach((lz, j) => {
    if (isStreet(i) || isStreet(j) || (style.waterfront && lz > WATERFRONT_Z)) return;
    for (let attempt = 0; attempt < 12; attempt++) {
      const shrink = 1 - attempt * 0.045;
      const hw = (10 + random() * 2.2) * shrink;
      const hd = (10 + random() * 2.2) * shrink;
      const x = lx + (random() - 0.5) * 2 * (LOT / 2 - 0.6 - hw);
      const z = lz + (random() - 0.5) * 2 * (LOT / 2 - 0.6 - hd);
      const gap = roadGap(circuit, x, z, hw, hd);
      if (gap < EDGE + 3.6) continue;
      if (
        Math.abs(x - tower.x) < hw + tower.hw + 1 &&
        Math.abs(z - tower.z) < hd + tower.hd + 1
      ) continue;
      if (overlaps(landmarks.reserved, x, z, hw, hd)) continue;

      footprints.push({ x, z, hw, hd });
      const height = style.height(random(), gap);
      let top = height;
      if (style.setbacks && height > 52 && random() < 0.65) {
        // Setbacks, the classic New York silhouette
        block(x, z, hw * 2, hd * 2, 0, height * 0.6);
        block(x, z, hw * 1.45, hd * 1.45, height * 0.6, height * 0.27);
        block(x, z, hw * 0.85, hd * 0.85, height * 0.87, height * 0.13);
        top = 0;
      } else {
        block(x, z, hw * 2, hd * 2, 0, height);
      }

      // The wall that faces the race, and how wide it is either side of its middle
      const near = circuit.track[nearestOnTrack(circuit, x, z).index];
      const alongX = Math.abs(near.x - x) / hw > Math.abs(near.z - z) / hd;
      const nx = alongX ? Math.sign(near.x - x) : 0;
      const nz = alongX ? 0 : Math.sign(near.z - z);
      const reach = alongX ? hd : hw;
      const onWall = (out: number, y: number, along = 0): [number, number, number] =>
        [x + nx * (hw + out) + nz * along, y, z + nz * (hd + out) - nx * along];

      if (gap < 24) {
        // Two shops on the ground floor, each with its sign and often an awning
        for (const side of [-1, 1]) {
          const along = side * reach * 0.5;
          const w = Math.min(7.6, reach * 0.9);
          boards.push({ at: onWall(0.16, 4.5, along), nx, nz, w, h: w / 8, picture: Math.floor(random() * SHOPS) });
          if (random() < 0.7) {
            awnings.push({
              at: onWall(0.75, 3.35, along), size: [1.5, 0.5, w], spin: -Math.atan2(nz, nx),
              color: pick(awningColors, random()),
            });
          }
        }
      }
      if (gap < 22 && random() < style.neon) {
        // Neon blade signs on the street-facing wall
        const tall = Math.min(5 + random() * 8, height - 9);
        const at = onWall(0.8, 8 + tall / 2, (random() - 0.5) * 1.4 * reach);
        const color = glow(pick(signColors, random()), 1.7);
        if (tall > 3) signs.push({ at, size: alongX ? [1.5, tall, 0.3] : [0.3, tall, 1.5], color });
      }
      if (!top) break;
      if (gap < 45 && top < 48 && random() < 0.4) {
        const picture = SHOPS + Math.floor(random() * BILLBOARDS);
        boards.push({ at: onWall(-1, top + 4.6), nx, nz, w: 12, h: 6, picture });
        // The back of the board, and its legs
        const thick: Placed["size"] = alongX ? [0.3, 6.3, 12.3] : [12.3, 6.3, 0.3];
        roofs.push({ at: onWall(-1.2, top + 4.6), size: thick });
        for (const along of [-4.5, 4.5]) roofs.push({ at: onWall(-1.3, top + 1, along), size: [0.3, 2, 0.3] });
      } else if (circuit.district === "midtown" && top < 50 && random() < 0.6) {
        tanks.push({ at: [x + hw * 0.4, top + 3.2, z - hd * 0.3], size: [1, 1, 1] });
      }
      for (let k = 0; k < 2; k++) {
        roofs.push({
          at: [x + (random() - 0.5) * hw, top + 0.7, z + (random() - 0.5) * hd],
          size: [1.5 + random() * 2, 1.4, 1.5 + random() * 1.5],
        });
      }
      break;
    }
  }));
  const tankRoofs = tanks.map<Placed>((t) => ({ ...t, at: [t.at[0], t.at[1] + 2.4, t.at[2]] }));
  return { footprints, blocks, tanks, tankRoofs, roofs, signs, awnings, boards, spire, tower };
}

// ---------------------------------------------------------------- side streets

/** Cars going up one side of an avenue and back down the other, round and round. */
export type TrafficLoop = {
  x: number; from: number; to: number; // along Z
  speed: number;
  cars: { kind: VehicleKind; color: THREE.Color; at: number }[]; // at is metres round the loop
};
export type VehicleKind = "taxi" | "sedan" | "van" | "bus";
export type Vehicle = Placed & { kind: VehicleKind };
export const LANE = 3; // metres from the middle of an avenue

const CAR_COLORS = colors("#c9ccd2", "#16181d", "#f1f1ee", "#7a1420", "#20406e", "#5c636d", "#2c4a3a");
const TAXI = new THREE.Color("#f5a800");

function vehicle(random: () => number): { kind: VehicleKind; color: THREE.Color } {
  const r = random();
  if (r < 0.38) return { kind: "taxi", color: TAXI };
  if (r < 0.84) return { kind: "sedan", color: pick(CAR_COLORS, random()) };
  return { kind: r < 0.95 ? "van" : "bus", color: pick(CAR_COLORS, random()) };
}

// Streets run wherever the race leaves room, and end in a row of barriers beside it.
function buildStreets(circuit: Circuit, tower: Footprint, reserved: Footprint[]) {
  const random = makeRandom(97);
  const asphalt: Placed[] = [];
  const sidewalks: Placed[] = [];
  const lines: Placed[] = [];
  const barriers: Placed[] = [];
  const parked: Vehicle[] = [];
  const traffic: TrafficLoop[] = [];
  const walls: Footprint[] = [];
  const ends: { x: number; z: number; facing: number }[] = []; // where crowds gather
  const barrierColors = colors("#c5141f", "#e9e7e0");
  const south = STYLES[circuit.district].waterfront ? WATERFRONT_Z : 330;
  const STEP = 3;

  const streets = [
    ...AVENUES.map((at) => ({ avenue: true, at, from: -330, to: south })),
    ...STREETS.filter((at) => at < south).map((at) => ({ avenue: false, at, from: -350, to: 350 })),
  ];
  for (const { avenue, at, from, to } of streets) {
    const spot = (along: number, across = 0) =>
      avenue ? { x: at + across, z: along } : { x: along, z: at + across };
    const clear = (along: number) => {
      const { x, z } = spot(along);
      const [hw, hd] = avenue ? [LOT / 2, STEP / 2] : [STEP / 2, LOT / 2];
      if (Math.abs(x - tower.x) < hw + tower.hw + 2 && Math.abs(z - tower.z) < hd + tower.hd + 2) return false;
      if (overlaps(reserved, x, z, hw, hd, 2)) return false;
      return roadGap(circuit, x, z, hw, hd) > EDGE + 4.6;
    };
    let start: number | null = null;
    for (let along = from; along <= to + STEP; along += STEP) {
      const open = along <= to && clear(along);
      if (open) start ??= along;
      if (open || start === null) continue;
      const [a, b] = [start, along - STEP];
      start = null;
      if (b - a < 18) continue;

      const { x, z } = spot((a + b) / 2);
      const flat = (wide: number, y: number, long: number): Placed => (
        { at: [x, y, z], size: avenue ? [wide, 1, long] : [long, 1, wide] }
      );
      sidewalks.push(flat(STREET_W + 0.5, avenue ? 0.015 : 0.02, b - a));
      asphalt.push(flat(STREET_W, avenue ? 0.03 : 0.04, b - a));
      for (let k = a + 3; k < b - 3; k += 7) {
        const dash = spot(k);
        lines.push({ at: [dash.x, 0.055, dash.z], size: avenue ? [0.16, 1, 3] : [3, 1, 0.16] });
      }

      for (const [end, out] of [[a, -1], [b, 1]]) {
        if (end <= from || end + STEP > to) continue; // out of sight, at the edge of the map
        for (let k = -4; k <= 4; k++) {
          const p = spot(end, k * 2.95);
          barriers.push({
            at: [p.x, 0, p.z], size: [1, 1, 1], spin: avenue ? Math.PI / 2 : 0, color: barrierColors[(k + 4) % 2],
          });
        }
        const p = spot(end);
        walls.push(avenue ? { ...p, hw: 13.3, hd: 0.3 } : { ...p, hw: 0.3, hd: 13.3 });
        ends.push({ ...spot(end - out * 1.4), facing: avenue ? (out * Math.PI) / 2 : out > 0 ? 0 : Math.PI });
      }

      if (avenue && b - a > 60) {
        const length = 2 * (b - a - 12) + 2 * Math.PI * LANE;
        const count = Math.floor(length / 30);
        traffic.push({
          x: at, from: a + 6, to: b - 6, speed: 8 + random() * 4,
          cars: Array.from({ length: count }, (_, k) => (
            { ...vehicle(random), at: ((k + random() * 0.4) * length) / count }
          )),
        });
      } else if (!avenue) {
        for (let k = a + 6; k < b - 6; k += 6.5) {
          if (AVENUES.some((x) => Math.abs(x - k) < 13)) continue; // keep the junctions free
          for (const side of [-1, 1]) {
            const { kind, color } = vehicle(random);
            if (random() < 0.4 || kind === "bus") continue;
            const p = spot(k, side * 4.7);
            parked.push({ kind, color, at: [p.x, 0.04, p.z], size: [1, 1, 1], spin: side > 0 ? 0 : Math.PI });
          }
        }
      }
    }
  }
  return { asphalt, sidewalks, lines, barriers, parked, traffic, walls, ends };
}

// ---------------------------------------------------------------- beside the track

const LAMP_COLOR = glow("#ffc27a", 2.4);

// Street lamps on alternating sides, each leaning over the road.
function buildLamps(circuit: Circuit) {
  const lamps = Array.from({ length: 50 }, (_, k) => {
    const i = k * 20 + 10;
    const side = k % 2 ? 1 : -1;
    const t = circuit.tangents[i];
    return {
      post: beside(circuit, i, side * POST_OFFSET),
      arm: beside(circuit, i, side * (POST_OFFSET - 1.5), 7.4),
      head: beside(circuit, i, side * (POST_OFFSET - 3), 7.3),
      spin: -Math.atan2(t.z, t.x),
    };
  }).filter(
    // On the inside of a hairpin a post could land on the other side's road.
    ({ post }) => nearestOnTrack(circuit, post.x, post.z).distance > EDGE + 0.5,
  );
  return {
    centres: lamps.map(({ post }) => post),
    posts: lamps.map<Placed>(({ post }) => ({ at: [post.x, 3.7, post.z], size: [0.2, 7.4, 0.2] })),
    arms: lamps.map<Placed>(({ arm, spin }) => ({
      at: [arm.x, arm.y, arm.z], size: [0.16, 0.16, 3], spin,
    })),
    heads: lamps.map<Placed>(({ head, spin }) => ({
      at: [head.x, head.y, head.z], size: [0.4, 0.14, 1], spin, color: LAMP_COLOR,
    })),
    pools: lamps.map<Placed>(({ head }) => ({ at: [head.x, 0.06, head.z], size: [24, 1, 24] })),
  };
}

// Three chevrons per boost pad, each made of two bars meeting at a point.
function buildChevrons(circuit: Circuit) {
  const metre = SAMPLES / circuit.length;
  return circuit.pads.flatMap((pad) =>
    [2, 5, 8].flatMap((along) =>
      [-1, 1].map<Placed>((side) => {
        const i = Math.round(pad * SAMPLES + along * metre);
        const t = circuit.tangents[i];
        const p = beside(circuit, i, side * 1.3);
        return {
          at: [p.x, 0.1, p.z],
          size: [3.7, 0.06, 0.8],
          spin: -Math.atan2(t.z, t.x) + (side * Math.PI) / 4,
        };
      }),
    ),
  );
}

export type Person = {
  x: number; z: number; facing: number; // where they stand, or start walking
  range: number; // metres walked before turning back, or 0 to stand
  speed: number;
  phase: number;
  shirt: THREE.Color; trousers: THREE.Color; skin: THREE.Color;
};
export type Prop = { kind: "bin" | "newsBox" | "cone"; x: number; z: number; spin: number; color: THREE.Color };

const SHIRTS = colors("#b7302c", "#2c5fa8", "#e8e5dc", "#22252b", "#d99a1e", "#3a7d55", "#8a5aa8", "#e07a9a", "#6d7683");
const TROUSERS = colors("#23314d", "#2b2b30", "#6b5d48", "#4a5668", "#8f8a7c");
const SKIN = colors("#f0c9a4", "#d9a273", "#a86f45", "#6f4528", "#4a2d1c");
const NEWS_BOXES = colors("#1f5fa8", "#b5202b", "#d8a017");
const LEAVES = {
  tree: colors("#4b7a35", "#5c8a3c", "#3f6b33", "#74953f"),
  palm: colors("#4f8a3a", "#5f9740", "#457a38"),
};

function buildPavement(circuit: Circuit, solid: Footprint[], ends: { x: number; z: number; facing: number }[]) {
  const random = makeRandom(7);
  const style = STYLES[circuit.district];
  const metre = SAMPLES / circuit.length;
  // Whether something this wide fits here, off the road and clear of the walls
  const fits = (p: { x: number; z: number }, radius: number) =>
    nearestOnTrack(circuit, p.x, p.z).distance > EDGE + radius &&
    !solid.some((b) => Math.abs(p.x - b.x) < b.hw + radius && Math.abs(p.z - b.z) < b.hd + radius);

  const trees: Placed[] = [];
  const addTree = (p: { x: number; z: number }) => {
    const size = 0.85 + random() * 0.35;
    trees.push({
      at: [p.x, 0, p.z], size: [size, size, size], spin: random() * Math.PI * 2,
      color: pick(LEAVES[style.tree], random()),
    });
  };
  for (let i = 5; i < SAMPLES; i += 10) {
    for (const side of [-1, 1]) {
      const p = beside(circuit, i, side * (POST_OFFSET + 0.5));
      if (i > 15 && i < SAMPLES - 15 && random() < style.trees && fits(p, 0.8)) addTree(p);
    }
  }

  const props: Prop[] = [];
  for (let i = 8; i < SAMPLES; i += 7) {
    const side = random() < 0.5 ? -1 : 1;
    const p = beside(circuit, i, side * (EDGE + 2.5));
    if (random() < 0.6 || !fits(p, 0.6)) continue;
    const t = circuit.tangents[i];
    props.push({
      kind: random() < 0.6 ? "bin" : "newsBox", x: p.x, z: p.z,
      spin: -Math.atan2(t.z, t.x) + (side * Math.PI) / 2, color: pick(NEWS_BOXES, random()),
    });
  }

  const people: Person[] = [];
  const someone = () => ({
    speed: 1.1 + random() * 0.6, phase: random() * 20,
    shirt: pick(SHIRTS, random()), trousers: pick(TROUSERS, random()), skin: pick(SKIN, random()),
  });
  for (const end of ends) {
    // Race fans behind the barriers, and cones in front
    const across = { x: -Math.sin(end.facing), z: Math.cos(end.facing) };
    const ahead = { x: Math.cos(end.facing), z: Math.sin(end.facing) };
    for (let k = -5; k <= 5; k++) {
      if (random() < 0.35) continue;
      const along = k * 1.1 + (random() - 0.5) * 0.6;
      const back = random() * 1.6;
      people.push({
        ...someone(), range: 0, facing: end.facing + (random() - 0.5) * 0.5,
        x: end.x + across.x * along - ahead.x * back, z: end.z + across.z * along - ahead.z * back,
      });
    }
    for (const k of [-9, -4.5, 0, 4.5, 9]) {
      const p = { x: end.x + across.x * k + ahead.x * 2.6, z: end.z + across.z * k + ahead.z * 2.6 };
      if (fits(p, 0.3)) props.push({ kind: "cone", ...p, spin: 0, color: NEWS_BOXES[0] });
    }
  }
  for (let i = 0; i < SAMPLES; i += 12) {
    // Walkers go up and down a straight stretch of pavement.
    const side = random() < 0.5 ? -1 : 1;
    const offset = side * (EDGE + 1.9 + random() * 1.2);
    const length = 10 + random() * 14;
    const a = beside(circuit, i, offset);
    const b = beside(circuit, i + Math.round(length * metre), offset);
    const clear = [0, 0.25, 0.5, 0.75, 1].every((t) => fits(a.clone().lerp(b, t), 0.4));
    if (!clear || random() < 0.15) continue;
    const pair = random() < 0.4 ? 2 : 1;
    for (let k = 0; k < pair; k++) {
      const who = someone();
      people.push({
        ...who, speed: 1.3, phase: i + k * 0.5, x: a.x, z: a.z,
        facing: Math.atan2(b.z - a.z, b.x - a.x), range: a.distanceTo(b),
      });
    }
  }
  return { trees, props, people, fits, addTree, random };
}

// ---------------------------------------------------------------- waterfront

function buildWaterfront(circuit: Circuit, pavement: ReturnType<typeof buildPavement>) {
  const { fits, addTree, random } = pavement;
  const solid: Footprint[] = [];
  const containers: Placed[] = [];
  const cranes: Placed[] = [];
  const umbrellas: Placed[] = [];
  const free = (x: number, z: number, hw: number, hd: number, tower = 24) =>
    roadGap(circuit, x, z, hw, hd) > EDGE + 4 &&
    (Math.abs(x - circuit.tower[0]) > hw + tower || Math.abs(z - circuit.tower[1]) > hd + tower);

  if (circuit.district === "harbour") {
    const paints = colors("#a8321f", "#1f5c8f", "#2f7a4d", "#c98a1a", "#8a8f98", "#6a2c3c", "#d4d0c4");
    for (const x of [-215, -95, 25, 125]) {
      if (!free(x, 243, 8, 7)) continue;
      cranes.push({ at: [x, 0, 243], size: [1, 1, 1], color: new THREE.Color(x % 2 ? "#d8541c" : "#2a62a8") });
      for (const side of [-7, 7]) solid.push({ x: x + side, z: 243, hw: 0.6, hd: 6.6 });
    }
    for (let x = -285; x < 290; x += 13.4) {
      for (const z of [219, 222.2, 231, 234.2]) {
        if (random() < 0.28 || !free(x, z, 6.1, 1.25)) continue;
        if (cranes.some((c) => Math.abs(c.at[0] - x) < 15 && z > 230)) continue;
        const high = 1 + Math.floor(random() * 3.6);
        for (let k = 0; k < high; k++) {
          containers.push({ at: [x + (random() - 0.5) * 0.4, 1.3 + k * 2.6, z], size: [12.2, 2.58, 2.44], color: pick(paints, random()) });
        }
        solid.push({ x, z, hw: 6.3, hd: 1.3 });
      }
    }
    // The load of the ship, which is drawn with the water
    for (let x = -95; x < 40; x += 12.6) {
      for (let z = 274; z < 296; z += 2.6) {
        const high = 1 + Math.floor(random() * 4);
        for (let k = 0; k < high; k++) {
          containers.push({ at: [x, 10.4 + k * 2.6, z], size: [12.2, 2.58, 2.44], color: pick(paints, random()) });
        }
      }
    }
  }
  if (circuit.district === "beach") {
    solid.push({ x: WHEEL.x, z: WHEEL.z, hw: 8, hd: 4 });
    const clear = (x: number, z: number) => free(x, z, 1, 1) && Math.hypot(x - WHEEL.x, z - WHEEL.z) > 14;
    for (let x = -290; x < 290; x += 13) {
      if (clear(x, 217)) addTree({ x: x + random() * 3, z: 217 });
      if (random() < 0.4 && clear(x, 238)) addTree({ x: x + random() * 8, z: 232 + random() * 10 });
    }
    const shades = colors("#e2383f", "#f2b632", "#2a8fc4", "#f4efe2", "#e96a9c", "#37a37a");
    for (let k = 0; k < 110; k++) {
      const x = -280 + random() * 560;
      const z = 224 + random() * 24;
      if (clear(x, z) && fits({ x, z }, 1)) {
        umbrellas.push({ at: [x, 0.03, z], size: [1, 1, 1], spin: random() * 6, color: pick(shades, random()) });
      }
    }
  }
  return { solid, containers, cranes, umbrellas };
}

/** The big wheel on the beach. */
export const WHEEL = { x: -62, z: 236, radius: 21 };
/** The container ship, as the middle of its deck and its size. */
export const SHIP = { x: -32, z: 285, length: 150, width: 26, deck: 9 };

// ---------------------------------------------------------------- all of it

function buildWorld(circuit: Circuit) {
  const landmarks = buildLandmarks(circuit);
  const city = buildCity(circuit, landmarks);
  const lamps = buildLamps(circuit);
  const streets = buildStreets(circuit, city.tower, landmarks.reserved);
  // Trees and people keep out of the pool too.
  const solid = [...city.footprints, ...streets.walls, ...landmarks.reserved];
  const pavement = buildPavement(circuit, solid, streets.ends);
  const waterfront = buildWaterfront(circuit, pavement);
  return {
    city, lamps, streets, waterfront,
    hotels: landmarks.hotels,
    trees: pavement.trees,
    props: pavement.props,
    people: pavement.people,
    chevrons: buildChevrons(circuit),
    road: buildRoad(circuit),
    // Round things the car bounces off: lamp posts, trees and the start gantry.
    posts: [
      ...lamps.centres,
      ...pavement.trees.map(({ at: [x, , z] }) => ({ x, z })),
      beside(circuit, 0, -POST_OFFSET), beside(circuit, 0, POST_OFFSET),
    ],
    // And square ones
    walls: [...city.footprints, ...streets.walls, ...waterfront.solid],
  };
}
export type World = ReturnType<typeof buildWorld>;

// Built on the first visit to a circuit and kept, so it is only ever built once.
const worlds = new Map<CircuitId, World>();
export function worldFor(circuit: Circuit) {
  let world = worlds.get(circuit.id);
  if (!world) worlds.set(circuit.id, (world = buildWorld(circuit)));
  return world;
}
