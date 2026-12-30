import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { ModelId } from "./garage";

// Car bodies, built from a few curves per model. Units are metres: +X is forward, +Y is up and
// the car is centred on Z. A body is a skin stretched over cross-sections along its length.

export const WHEEL_RADIUS = 0.35;
const ARCH = 0.395; // radius of the wheel arches

type Knots = [x: number, value: number][]; // from back to front

type Spec = {
  front: number; // x of the nose
  rear: number; // x of the tail
  axles: [front: number, rear: number];
  width: Knots; // half width
  shoulder: Knots; // height where the side turns into the top
  deck: Knots; // height along the middle: bonnet, then boot
  sill: number; // height of the bottom edge
  scoop: number; // how far the side is hollowed out between the wheels
  sweep: [front: number, rear: number]; // how far the corners sit behind the nose and tail
  cabin: {
    front: number; // x of the bottom of the windscreen
    roofFront: number;
    roofRear: number;
    rear: number; // x of the bottom of the rear window
    height: number;
    tuck: number; // how far the windows sit inside the shoulders
    lean: number; // how much narrower the roof is than the windows' base, per side
    pillars: [middle: number, back: number];
  };
};

export const SPECS: Record<ModelId, Spec> = {
  vesper: {
    front: 2.26, rear: -2.2, axles: [1.38, -1.3],
    width: [[-2.2, 0.9], [-1.3, 0.985], [-0.2, 0.93], [1.38, 0.965], [2.26, 0.86]],
    shoulder: [[-2.2, 0.83], [-1.35, 0.9], [-0.4, 0.8], [0.5, 0.77], [1.35, 0.79], [1.9, 0.69], [2.26, 0.57]],
    deck: [[-2.2, 0.88], [-1.7, 0.92], [-1, 0.9], [0.3, 0.84], [1, 0.82], [1.6, 0.74], [2.26, 0.56]],
    sill: 0.2, scoop: 0.035, sweep: [0.3, 0.14],
    cabin: {
      front: 1.02, roofFront: 0.12, roofRear: -0.55, rear: -1.8,
      height: 1.27, tuck: 0.13, lean: 0.25, pillars: [-0.42, -1.12],
    },
  },
  falcata: {
    front: 2.28, rear: -2.12, axles: [1.34, -1.28],
    width: [[-2.12, 0.93], [-1.28, 1.01], [-0.1, 0.93], [1.34, 0.985], [2.28, 0.84]],
    shoulder: [[-2.12, 0.82], [-1.35, 0.87], [-0.4, 0.75], [0.6, 0.69], [1.3, 0.72], [1.85, 0.58], [2.28, 0.42]],
    deck: [[-2.12, 0.85], [-1.5, 0.89], [-0.8, 0.86], [0.4, 0.76], [1.1, 0.67], [1.7, 0.56], [2.28, 0.42]],
    sill: 0.17, scoop: 0.07, sweep: [0.42, 0.16],
    cabin: {
      front: 1.32, roofFront: 0.28, roofRear: -0.25, rear: -1.75,
      height: 1.14, tuck: 0.15, lean: 0.26, pillars: [-0.3, -0.62],
    },
  },
  broadway: {
    front: 2.38, rear: -2.36, axles: [1.48, -1.34],
    width: [[-2.36, 0.91], [-1.34, 0.975], [0, 0.945], [1.48, 0.965], [2.38, 0.92]],
    shoulder: [[-2.36, 0.9], [-1.4, 0.96], [-0.5, 0.88], [0.6, 0.87], [1.5, 0.89], [2.38, 0.82]],
    deck: [[-2.36, 0.93], [-1.2, 0.97], [0, 0.94], [0.9, 0.95], [1.6, 0.93], [2.38, 0.84]],
    sill: 0.24, scoop: 0.015, sweep: [0.1, 0.06],
    cabin: {
      front: 0.78, roofFront: 0.02, roofRear: -0.85, rear: -1.95,
      height: 1.36, tuck: 0.12, lean: 0.2, pillars: [-0.55, -1.1],
    },
  },
};

const { clamp, lerp, smoothstep } = THREE.MathUtils;

// A smooth line through the knots that never overshoots them.
function curve(knots: Knots) {
  const slope = (i: number) => (knots[i + 1][1] - knots[i][1]) / (knots[i + 1][0] - knots[i][0]);
  const tangents = knots.map((_, i) => {
    if (i === 0) return slope(0);
    if (i === knots.length - 1) return slope(i - 1);
    const [a, b] = [slope(i - 1), slope(i)];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  return (x: number) => {
    const at = clamp(x, knots[0][0], knots[knots.length - 1][0]);
    let i = 0;
    while (i < knots.length - 2 && at > knots[i + 1][0]) i++;
    const span = knots[i + 1][0] - knots[i][0];
    const t = (at - knots[i][0]) / span;
    const [a, b] = [knots[i][1], knots[i + 1][1]];
    return (
      a * (1 + 2 * t) * (1 - t) ** 2 + span * tangents[i] * t * (1 - t) ** 2 +
      b * t * t * (3 - 2 * t) + span * tangents[i + 1] * t * t * (t - 1)
    );
  };
}

const range = (count: number, from: number, to: number) =>
  Array.from({ length: count }, (_, i) => lerp(from, to, i / (count - 1)));
const sorted = (xs: number[]) =>
  xs.sort((a, b) => a - b).filter((x, i, all) => i === 0 || x - all[i - 1] > 1e-4);

type Point = [x: number, y: number, z: number];

// A skin through rows of points. Each square gets the material that pick returns.
function skin(rows: Point[][], pick: (row: number, column: number) => number = () => 0) {
  const columns = rows[0].length;
  const faces: number[][] = [];
  for (let i = 0; i < rows.length - 1; i++) {
    for (let j = 0; j < columns - 1; j++) {
      const a = i * columns + j;
      const b = a + columns;
      (faces[pick(i, j)] ??= []).push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(rows.flat(2), 3));
  geometry.setIndex(Array.from(faces, (f) => f ?? []).flat());
  let start = 0;
  Array.from(faces, (f) => f ?? []).forEach((f, material) => {
    if (f.length) geometry.addGroup(start, f.length, material);
    start += f.length;
  });
  geometry.computeVertexNormals();
  return geometry;
}

/** Glass, paint and black trim, in the order of the cabin's material groups. */
export const CABIN = { paint: 0, glass: 1, trim: 2 };

function shapeOf(spec: Spec) {
  const width = curve(spec.width);
  const shoulder = curve(spec.shoulder);
  const deck = curve(spec.deck);
  const [frontAxle, rearAxle] = spec.axles;

  const halfWidth = (x: number) =>
    width(x) +
    0.022 * (Math.exp(-(((x - frontAxle) / 0.4) ** 2)) + Math.exp(-(((x - rearAxle) / 0.45) ** 2)));

  // The bottom edge, which rises over the wheels.
  const bottom = (x: number) => {
    const out = Math.min(Math.abs(x - frontAxle), Math.abs(x - rearAxle));
    const overhang = x < rearAxle - ARCH ? 0.08 * smoothstep(rearAxle - x, ARCH, 0.9) : 0;
    const sill = spec.sill + overhang;
    return out < ARCH ? Math.max(sill, WHEEL_RADIUS + Math.sqrt(ARCH ** 2 - out ** 2)) : sill;
  };

  // How far out the side is at a height.
  const side = (x: number, y: number) => {
    const middle = 0.52;
    const top = shoulder(x);
    const below = Math.max(0, (middle - y) / middle);
    const above = Math.max(0, (y - middle) / Math.max(0.05, top - middle));
    const between =
      smoothstep(x, rearAxle + 0.3, rearAxle + 0.75) * (1 - smoothstep(x, frontAxle - 1, frontAxle - 0.4));
    const hollow = spec.scoop * between * Math.exp(-(((y - 0.46) / 0.13) ** 2));
    return halfWidth(x) - 0.13 * below ** 2 - 0.055 * above ** 2 - hollow;
  };

  // The height of the top at a distance from the middle.
  const top = (x: number, z: number) => {
    const edge = side(x, shoulder(x));
    const across = Math.min(1, Math.abs(z) / edge);
    return shoulder(x) + (deck(x) - shoulder(x)) * (1 - across ** 3) + 0.012 * (1 - across ** 2);
  };

  // Nose and tail curve back towards the corners.
  const bend = (x: number, z: number) => {
    const across = (z / 0.95) ** 2;
    const toNose = smoothstep(x, frontAxle + ARCH, spec.front);
    const toTail = smoothstep(-x, -rearAxle + ARCH, -spec.rear);
    return x - spec.sweep[0] * across * toNose + spec.sweep[1] * across * toTail;
  };
  return { spec, halfWidth, shoulder, bottom, side, top, bend };
}
type Shape = ReturnType<typeof shapeOf>;

const ROUND = 0.13; // radius of the nose's and tail's edges

// One slice of the body, from the left sill over the top to the right sill.
function bodySlice({ spec, bottom, shoulder, side, top }: Shape, x: number, detail: number): [number, number][] {
  const low = bottom(x);
  const high = shoulder(x);
  const half: [number, number][] = [[side(x, low) - 0.11, low]];
  for (const t of range(detail, 0, 1)) {
    const y = lerp(low, high, t);
    half.push([side(x, y), y]);
  }
  const edge = side(x, high);
  for (const t of range(detail, 0.015, 1)) half.push([edge * (1 - t), top(x, edge * (1 - t))]);
  // Round the ends off by shrinking the last slices.
  const past = Math.max(0, x - (spec.front - ROUND), spec.rear + ROUND - x) / ROUND;
  const shrink = ROUND * 0.75 * (1 - Math.sqrt(Math.max(0, 1 - past ** 2)));
  const middle = (low + top(x, 0)) / 2;
  const rounded = half.map(([z, y]): [number, number] => [
    z * (1 - shrink / edge),
    y + Math.sign(middle - y) * Math.min(Math.abs(middle - y), shrink * Math.min(1, Math.abs(middle - y) / 0.1)),
  ]);
  const left = rounded.map(([z, y]): [number, number] => [-z, y]);
  return [...left, ...rounded.slice(0, -1).reverse()];
}

// Exact directions for the shell's paint. Averaging its uneven triangles would leave ripples in
// the reflections. The rounded ends keep their averages.
function smoothPaint(shell: THREE.BufferGeometry, shape: Shape, xs: number[], detail: number) {
  const { spec, side, top, bend, bottom, shoulder } = shape;
  const normals = shell.getAttribute("normal");
  const columns = normals.count / xs.length;
  const step = 0.004;
  const across = (a: Point, b: Point, c: Point, d: Point) =>
    new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2])
      .cross(new THREE.Vector3(d[0] - c[0], d[1] - c[1], d[2] - c[2]))
      .normalize();
  const onSide = (x: number, y: number) => {
    const at = (px: number, py: number): Point => [bend(px, side(px, py)), py, side(px, py)];
    return across(at(x - step, y), at(x + step, y), at(x, y - step), at(x, y + step));
  };
  const onTop = (x: number, z: number) => {
    const at = (px: number, pz: number): Point => [bend(px, pz), top(px, pz), pz];
    return across(at(x, z - step), at(x, z + step), at(x - step, z), at(x + step, z));
  };
  xs.forEach((x, i) => {
    if (x > spec.front - ROUND - 0.02 || x < spec.rear + ROUND + 0.02) return;
    const [low, high] = [bottom(x), shoulder(x)];
    const edge = side(x, high);
    const set = (j: number, n: THREE.Vector3) => {
      normals.setXYZ(i * columns + j, n.x, n.y, -n.z); // the left side comes first
      normals.setXYZ(i * columns + columns - 1 - j, n.x, n.y, n.z);
    };
    range(detail, 0, 1).forEach((t, k) => {
      const n = onSide(x, Math.min(lerp(low, high, t), high - step));
      set(1 + k, k === detail - 1 ? n.add(onTop(x, edge * 0.985)).normalize() : n);
    });
    range(detail, 0.015, 1).forEach((t, k) => set(1 + detail + k, onTop(x, edge * (1 - t))));
  });
}

function bodyGeometry(shape: Shape, detail: number) {
  const { spec, bend } = shape;
  const arches = spec.axles.flatMap((axle) => [
    axle - ARCH - 0.003, axle + ARCH + 0.003,
    ...range(detail * 2, 0, Math.PI).map((angle) => axle + ARCH * Math.cos(angle)),
  ]);
  const ends = range(detail, 0, Math.PI / 2).flatMap((angle) => [
    spec.front - ROUND + ROUND * Math.sin(angle),
    spec.rear + ROUND - ROUND * Math.sin(angle),
  ]);
  const xs = sorted([...range(detail * 6, spec.rear, spec.front), ...arches, ...ends]);
  const shell = skin(
    xs.map((x) => bodySlice(shape, x, detail).map(([z, y]): Point => [bend(x, z), y, z])),
  );
  smoothPaint(shell, shape, xs, detail);
  // Flat-ish faces close the nose and tail. Each is a sheet between the slice's two sides.
  const cap = (x: number, forward: boolean) => {
    const slice = bodySlice(shape, x, detail);
    const half = slice.slice(0, (slice.length + 1) / 2);
    const across = range(13, forward ? -1 : 1, forward ? 1 : -1);
    return skin(half.map(([z, y]) => across.map((s): Point => [bend(x, z * s), y, z * s])));
  };
  return merge([shell, cap(spec.front, true), cap(spec.rear, false)]);
}

function cabinGeometry({ shoulder, side, top }: Shape, spec: Spec, detail: number) {
  const { cabin } = spec;
  const belt = (x: number) => shoulder(x) - 0.02;
  const roof = curve([
    [cabin.rear, top(cabin.rear, 0) - 0.02],
    [lerp(cabin.rear, cabin.roofRear, 0.5), lerp(top(cabin.rear, 0), cabin.height, 0.62)],
    [cabin.roofRear, cabin.height - 0.015],
    [lerp(cabin.roofRear, cabin.roofFront, 0.55), cabin.height],
    [cabin.roofFront, cabin.height - 0.025],
    [lerp(cabin.roofFront, cabin.front, 0.5), lerp(top(cabin.front, 0), cabin.height, 0.56)],
    [cabin.front, top(cabin.front, 0) - 0.02],
  ]);
  const [middle, back] = cabin.pillars;
  const xs = sorted([
    ...range(detail * 5, cabin.rear, cabin.front),
    cabin.roofFront, cabin.roofRear, middle - 0.035, middle + 0.035, back, back - 0.03,
  ]);
  const up = [0, 0.05, 0.2, 0.4, 0.6, 0.78, 0.86, 0.94, 1]; // along the side windows
  const across = [0.99, 0.95, 0.91, 0.75, 0.55, 0.35, 0.15, 0]; // from the roof's edge to the middle
  const rows = xs.map((x) => {
    const low = belt(x);
    const high = Math.max(low + 0.004, roof(x));
    const base = side(x, shoulder(x)) - cabin.tuck;
    const out = (y: number) => base - cabin.lean * ((y - low) / (cabin.height - low)) ** 1.15;
    const edge = low + (high - low) * 0.9;
    const half: [number, number][] = up.map((t) => {
      const y = lerp(low, edge, t);
      return [out(y), y];
    });
    for (const s of across) {
      half.push([out(edge) * s, edge + (high - edge) * (1 - s ** 2.6) ** 0.8]);
    }
    // The windscreen and rear window bulge towards the ends.
    const bulge = (z: number) =>
      0.16 * (1 - (z / base) ** 2) *
      (smoothstep(x, cabin.roofFront, cabin.front) - smoothstep(-x, -cabin.roofRear, -cabin.rear));
    const left = half.map(([z, y]): Point => [x + bulge(z), y, -z]);
    const right = half.slice(0, -1).reverse().map(([z, y]): Point => [x + bulge(z), y, z]);
    return [...left, ...right];
  });
  const columns = rows[0].length - 1;
  return skin(rows, (i, j) => {
    const x = (xs[i] + xs[i + 1]) / 2;
    const c = Math.min(j, columns - 1 - j); // both sides alike
    if (c < up.length - 1) {
      if (c === 0) return CABIN.trim;
      if (c >= up.length - 3) return c === up.length - 3 && x > back ? CABIN.trim : CABIN.paint;
      if (x < back - 0.03) return CABIN.paint;
      return x < back || Math.abs(x - middle) < 0.035 ? CABIN.trim : CABIN.glass;
    }
    if (x < cabin.roofFront && x > cabin.roofRear) return CABIN.paint;
    const in_ = c - up.length;
    return in_ < 1 ? CABIN.paint : in_ < 2 ? CABIN.trim : CABIN.glass;
  });
}

function merge(parts: THREE.BufferGeometry[]) {
  const geometry = mergeGeometries(
    parts.map((part) => {
      const plain = part.index ? part.toNonIndexed() : part;
      plain.deleteAttribute("uv");
      plain.clearGroups();
      return plain;
    }),
  );
  parts.forEach((part) => part.dispose());
  // Squashed triangles have no direction, which the lighting turns into a black screen.
  const normals = geometry.getAttribute("normal");
  for (let i = 0; i < normals.count; i++) {
    const length = Math.hypot(normals.getX(i), normals.getY(i), normals.getZ(i));
    if (!(length > 0.5)) normals.setXYZ(i, 0, 1, 0);
  }
  return geometry;
}

// ------------------------------------------------------------ details

const mirrored = (outline: [number, number][]) => outline.map(([z, y]): [number, number] => [-z, y]);

// A panel with this outline (z, y), bent to lie on the nose or tail. The outline has to be convex.
function plate(shape: Shape, end: "front" | "rear", outline: [number, number][], lift = 0.008, depth = 0.02) {
  const out = end === "front" ? 1 : -1;
  const heights = outline.map(([, y]) => y);
  const [low, high] = [Math.min(...heights), Math.max(...heights)];
  const at = (z: number, y: number, deep: number): Point =>
    [shape.bend(shape.spec[end], z) + out * (lift - deep), y, z];
  const rows = range(13, 0, 1).map((t) => {
    const y = lerp(low, high, clamp(t, 1e-3, 1 - 1e-3));
    const crossings = outline.flatMap(([z, from], k) => {
      const [nextZ, to] = outline[(k + 1) % outline.length];
      return from < y !== to < y ? [lerp(z, nextZ, (y - from) / (to - from))] : [];
    });
    const [left, right] = [Math.min(...crossings), Math.max(...crossings)];
    // The first and last points go inwards, for the panel's edge.
    return [at(left, y, depth), ...range(17, left, right).map((z) => at(z, y, 0)), at(right, y, depth)];
  });
  const inwards = (row: Point[]) => row.map(([x, y, z], k): Point => [k % 18 ? x - out * depth : x, y, z]);
  const all = [inwards(rows[0]), ...rows, inwards(rows[rows.length - 1])];
  return skin(end === "front" ? all.reverse() : all);
}

// A thin ribbon along a line on the side (x, y) or top (x, z), for the gaps between panels.
function seam(shape: Shape, on: "side" | "top", line: [number, number][], sign: number, thickness = 0.007) {
  const points: Point[] = line.slice(0, -1).flatMap((from, i) =>
    range(9, 0, 1).map((t): Point => {
      const [x, v] = [lerp(from[0], line[i + 1][0], t), lerp(from[1], line[i + 1][1], t)];
      if (on === "side") return [shape.bend(x, shape.side(x, v)), v, sign * shape.side(x, v)];
      return [shape.bend(x, v), shape.top(x, v), sign * v];
    }),
  );
  const path = new THREE.CurvePath<THREE.Vector3>();
  points.slice(1).forEach((p, i) => {
    const from = new THREE.Vector3(...points[i]);
    const to = new THREE.Vector3(...p);
    if (from.distanceTo(to) > 1e-5) path.add(new THREE.LineCurve3(from, to));
  });
  return new THREE.TubeGeometry(path, points.length * 2, thickness, 4);
}

// A dark opening on the side, following its curve.
function vent(shape: Shape, outline: (t: number) => [x: number, low: number, high: number], sign: number) {
  const rows = range(12, 0, 1).map((t) => {
    const [x, low, high] = outline(t);
    return range(5, 0, 1).map((s): Point => {
      const y = lerp(low, high, s);
      return [x, y, sign * (shape.side(x, y) + 0.006)];
    });
  });
  return skin(sign > 0 ? rows : rows.reverse());
}

const box = (size: Point, at: Point) => new THREE.BoxGeometry(...size).translate(...at);
const both = (make: (sign: number) => THREE.BufferGeometry) => [make(-1), make(1)];

function wing(span: number, chord: number, at: Point, tilt: number) {
  const outline = new THREE.Shape();
  outline.moveTo(chord / 2, 0);
  outline.bezierCurveTo(chord / 2, 0.035, 0, 0.035, -chord / 2, 0.012);
  outline.bezierCurveTo(0, 0.005, chord / 3, -0.012, chord / 2, 0);
  return new THREE.ExtrudeGeometry(outline, { depth: span, bevelEnabled: false, curveSegments: 8 })
    .translate(0, 0, -span / 2)
    .rotateZ(-tilt)
    .translate(...at);
}

// Everything that tells the models apart besides the body's curves.
function detailsOf(id: ModelId, shape: Shape) {
  const { spec } = shape;
  const { cabin } = spec;
  const paint: THREE.BufferGeometry[] = [];
  const dark: THREE.BufferGeometry[] = [];
  const metal: THREE.BufferGeometry[] = [];
  const head: THREE.BufferGeometry[] = [];
  const tail: THREE.BufferGeometry[] = [];
  const [frontAxle, rearAxle] = spec.axles;

  // Underbody and side skirts
  dark.push(
    box([frontAxle - spec.rear, 0.34, 1.2], [(frontAxle + 0.15 + spec.rear + 0.15) / 2, 0.34, 0]),
    box([frontAxle - rearAxle - ARCH * 2 - 0.02, 0.07, 1.74], [(frontAxle + rearAxle) / 2, spec.sill - 0.01, 0]),
  );
  // Door mirrors
  const mirrorX = cabin.front - 0.42;
  const mirrorY = shape.shoulder(mirrorX) + 0.1;
  const mirrorZ = shape.side(mirrorX, shape.shoulder(mirrorX)) + 0.06;
  paint.push(...both((s) =>
    new THREE.SphereGeometry(1, 16, 10).scale(0.075, 0.065, 0.115).translate(mirrorX, mirrorY, s * mirrorZ)));
  dark.push(...both((s) => box([0.05, 0.03, 0.16], [mirrorX, mirrorY - 0.06, s * (mirrorZ - 0.1)])));

  // Doors, with handles, and the bonnet
  const doorFront = Math.min(cabin.front - 0.3, frontAxle - ARCH - 0.14);
  const doorRear = cabin.pillars[0] - 0.12;
  dark.push(
    ...both((s) => seam(shape, "side", [
      [doorFront, shape.shoulder(doorFront)], [doorFront + 0.04, 0.5], [doorFront - 0.05, spec.sill + 0.08],
      [doorRear + 0.12, spec.sill + 0.08], [doorRear, 0.5], [doorRear, shape.shoulder(doorRear)],
    ], s)),
    ...both((s) => {
      const [x, y] = [doorRear + 0.2, shape.shoulder(doorRear) - 0.13];
      return box([0.17, 0.025, 0.02], [x, y, s * (shape.side(x, y) + 0.006)]);
    }),
    ...both((s) => seam(shape, "top", [[cabin.front - 0.1, 0.74], [spec.front - 0.35, 0.6]], s)),
    seam(shape, "top", [[spec.front - 0.35, 0.6], [spec.front - 0.33, -0.6]], 1),
  );

  if (id === "vesper") {
    head.push(...[0, 1].map((m) => {
      const lamp: [number, number][] = [[0.42, 0.5], [0.74, 0.5], [0.76, 0.53], [0.44, 0.525]];
      return plate(shape, "front", m ? mirrored(lamp) : lamp);
    }));
    dark.push(
      plate(shape, "front", [[-0.5, 0.24], [0.5, 0.24], [0.58, 0.44], [-0.58, 0.44]]),
      ...[0, 1].map((m) => {
        const duct: [number, number][] = [[0.6, 0.25], [0.74, 0.27], [0.74, 0.42], [0.66, 0.42]];
        return plate(shape, "front", m ? mirrored(duct) : duct);
      }),
      plate(shape, "rear", [[-0.72, 0.31], [0.72, 0.31], [0.62, 0.46], [-0.62, 0.46]]),
      ...[-0.36, -0.12, 0.12, 0.36].map((z) => box([0.2, 0.12, 0.014], [spec.rear + 0.03, 0.34, z])),
    );
    metal.push(...range(5, 0.27, 0.41).map((y) => plate(shape, "front", [[-0.5, y], [0.5, y], [0.5, y + 0.007], [-0.5, y + 0.007]], 0.014)));
    tail.push(plate(shape, "rear", [[-0.78, 0.7], [0.78, 0.7], [0.78, 0.735], [-0.78, 0.735]], 0.014));
    for (const m of [0, 1]) {
      const lamp: [number, number][] = [[0.5, 0.66], [0.77, 0.67], [0.78, 0.7], [0.48, 0.7]];
      tail.push(plate(shape, "rear", m ? mirrored(lamp) : lamp, 0.014));
    }
    paint.push(wing(1.5, 0.26, [spec.rear + 0.17, 0.915, 0], 0.16));
  } else if (id === "falcata") {
    for (const m of [0, 1]) {
      const lamp: [number, number][] = [[0.4, 0.36], [0.75, 0.365], [0.76, 0.385], [0.42, 0.378]];
      head.push(plate(shape, "front", m ? mirrored(lamp) : lamp));
      const duct: [number, number][] = [[0.14, 0.2], [0.72, 0.2], [0.74, 0.33], [0.3, 0.31]];
      dark.push(plate(shape, "front", m ? mirrored(duct) : duct));
      const ring: [number, number][] = [[0.34, 0.69], [0.78, 0.7], [0.8, 0.72], [0.6, 0.735], [0.36, 0.71]];
      tail.push(plate(shape, "rear", m ? mirrored(ring) : ring, 0.016));
    }
    dark.push(
      plate(shape, "rear", [[-0.8, 0.28], [0.8, 0.28], [0.76, 0.5], [-0.76, 0.5]]),
      plate(shape, "rear", [[-0.74, 0.63], [0.74, 0.63], [0.78, 0.755], [-0.78, 0.755]]),
      ...[-0.5, -0.25, 0, 0.25, 0.5].map((z) => box([0.3, 0.16, 0.014], [spec.rear + 0.05, 0.3, z])),
      // Air intakes behind the doors, and slats over the engine
      ...both((s) => vent(shape, (t) => [lerp(-0.86, -0.3, t), lerp(0.36, 0.5, t), lerp(0.7, 0.53, t)], s)),
      ...both((s) => box([0.06, 0.24, 0.03], [spec.rear + 0.2, 0.97, s * 0.6])),
      wing(1.78, 0.34, [spec.rear + 0.14, 1.09, 0], 0.14),
      ...both((s) => box([0.36, 0.12, 0.016], [spec.rear + 0.14, 1.09, s * 0.89])),
    );
  } else {
    for (const m of [0, 1]) {
      for (const z of [0.46, 0.68]) {
        const ring = (r: number) =>
          range(17, 0, Math.PI * 2).slice(0, -1).map((a): [number, number] => [(m ? -z : z) + r * Math.cos(a), 0.64 + r * Math.sin(a)]);
        metal.push(plate(shape, "front", ring(0.098), 0.02));
        head.push(plate(shape, "front", ring(0.08), 0.026));
      }
      for (const z of [0.36, 0.52, 0.68]) {
        const lamp: [number, number][] = [[z - 0.065, 0.65], [z + 0.065, 0.65], [z + 0.065, 0.77], [z - 0.065, 0.77]];
        tail.push(plate(shape, "rear", m ? mirrored(lamp) : lamp, 0.02));
      }
    }
    dark.push(
      plate(shape, "front", [[-0.82, 0.53], [0.82, 0.53], [0.82, 0.755], [-0.82, 0.755]]),
      plate(shape, "rear", [[-0.8, 0.62], [0.8, 0.62], [0.8, 0.8], [-0.8, 0.8]]),
      // Bonnet scoop
      box([0.02, 0.05, 0.5], [1.37, shape.top(1.36, 0) + 0.035, 0]),
    );
    paint.push(
      wing(0.56, 0.8, [0.98, shape.top(0.98, 0) + 0.03, 0], -0.02).scale(1, 1.9, 1).translate(0, -(shape.top(0.98, 0) + 0.03) * 0.9, 0),
      wing(1.66, 0.22, [spec.rear + 0.15, 0.965, 0], 0.2),
    );
    // Chrome bumpers
    metal.push(
      plate(shape, "front", [[-0.84, 0.4], [0.84, 0.4], [0.84, 0.5], [-0.84, 0.5]], 0.07, 0.08),
      plate(shape, "rear", [[-0.84, 0.43], [0.84, 0.43], [0.84, 0.54], [-0.84, 0.54]], 0.07, 0.08),
      ...range(6, 0.56, 0.73).map((y) => plate(shape, "front", [[-0.34, y], [0.34, y], [0.34, y + 0.008], [-0.34, y + 0.008]], 0.014)),
    );
  }
  // Exhausts
  const pipes = id === "falcata" ? [0.13] : id === "vesper" ? [0.5, 0.64] : [0.56];
  for (const z of pipes) {
    metal.push(...both((s) =>
      new THREE.CylinderGeometry(0.05, 0.05, 0.2, 18, 1, true).rotateZ(Math.PI / 2)
        .translate(spec.rear + 0.02, id === "falcata" ? 0.42 : 0.32, s * z)));
    dark.push(...both((s) =>
      new THREE.CylinderGeometry(0.047, 0.047, 0.16, 18).rotateZ(Math.PI / 2)
        .translate(spec.rear + 0.02, id === "falcata" ? 0.42 : 0.32, s * z)));
  }
  return { paint: merge(paint), dark: merge(dark), metal: merge(metal), head: merge(head), tail: merge(tail) };
}

// ------------------------------------------------------------ wheels

const TYRE_WIDTH = 0.27;

function tyreGeometry(segments: number) {
  const half = TYRE_WIDTH / 2;
  const outline = [
    [0.27, -half + 0.02], [0.295, -half], [0.325, -half + 0.006], [0.344, -half + 0.03], [WHEEL_RADIUS, -half + 0.06],
    [WHEEL_RADIUS, half - 0.06], [0.344, half - 0.03], [0.325, half - 0.006], [0.295, half], [0.27, half - 0.02],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  return new THREE.LatheGeometry(outline, segments).rotateX(Math.PI / 2);
}

// Faces +Z, which is outwards on the right of the car.
function wheelGeometry(id: ModelId) {
  const face = TYRE_WIDTH / 2 - 0.03;
  const barrel = new THREE.LatheGeometry(
    [[0.225, -face], [0.24, 0], [0.25, face - 0.02], [0.273, face + 0.008], [0.278, face - 0.01]]
      .map(([r, y]) => new THREE.Vector2(r, y)), 48,
  ).rotateX(Math.PI / 2);
  const count = { vesper: 10, falcata: 5, broadway: 5 }[id];
  const [inner, outer] = { vesper: [0.016, 0.011], falcata: [0.03, 0.018], broadway: [0.04, 0.052] }[id];
  const spoke = new THREE.Shape([
    new THREE.Vector2(0.03, -inner), new THREE.Vector2(0.261, -outer),
    new THREE.Vector2(0.261, outer), new THREE.Vector2(0.03, inner),
  ]);
  const pairs = id === "falcata" ? [-0.13, 0.13] : [0];
  const spokes = range(count + 1, 0, Math.PI * 2).slice(0, -1).flatMap((angle) =>
    pairs.map((offset) =>
      new THREE.ExtrudeGeometry(spoke, { depth: 0.024, bevelThickness: 0.006, bevelSize: 0.005, bevelSegments: 2 })
        .rotateZ(angle + offset)
        .translate(0, 0, face - 0.045)));
  const hub = new THREE.CylinderGeometry(0.036, 0.044, 0.05, 20).rotateX(Math.PI / 2).translate(0, 0, face - 0.02);
  const disc = new THREE.CylinderGeometry(0.17, 0.17, 0.02, 36).rotateX(Math.PI / 2).translate(0, 0, 0.005);
  const caliper = new THREE.RingGeometry(0.105, 0.185, 14, 1, 0.4, 1.1).translate(0, 0, 0.03);
  return {
    tyre: merge([tyreGeometry(48)]),
    rim: merge([barrel, ...spokes, hub]),
    disc: merge([disc]),
    caliper: merge([caliper]),
  };
}

const wheelsOf = (shape: Shape) =>
  shape.spec.axles.flatMap((x, i) =>
    [-1, 1].map((sign) => ({
      x, z: sign * (shape.halfWidth(x) - 0.04 - TYRE_WIDTH / 2), front: i === 0, right: sign > 0,
    })));

function build(id: ModelId) {
  const shape = shapeOf(SPECS[id]);
  return {
    body: bodyGeometry(shape, 14),
    cabin: cabinGeometry(shape, SPECS[id], 14),
    details: detailsOf(id, shape),
    wheel: wheelGeometry(id),
    wheels: wheelsOf(shape),
    rear: SPECS[id].rear,
    front: SPECS[id].front,
  };
}

// Built the first time a model is shown, and kept.
const built = new Map<ModelId, ReturnType<typeof build>>();
export function carParts(id: ModelId) {
  let parts = built.get(id);
  if (!parts) built.set(id, (parts = build(id)));
  return parts;
}
