import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

// Everything on the streets except the racing cars, each as one mesh so that hundreds can be
// drawn at once. Vehicles and people face +X and stand on y = 0.
//
// Two attributes tell the material in app/city.tsx how to colour a part: "kind" holds its tint
// (see TINT) and how much it glows at night, and "limb" holds the height a limb swings from and
// which way it swings (legs ±1, arms ±2).

/** What colours a part: nothing, or one of the colours each copy has of its own. */
const TINT = { none: 0, main: 1, second: 2, skin: 3 };

type Look = { tint?: number; glow?: number; limb?: [height: number, swing: number] };

function part(shape: THREE.BufferGeometry, color: string, { tint = 0, glow = 0, limb = [0, 0] }: Look = {}) {
  const geometry = shape.index ? shape.toNonIndexed() : shape;
  for (const name of Object.keys(geometry.attributes)) {
    if (name !== "position" && name !== "normal") geometry.deleteAttribute(name);
  }
  geometry.clearGroups();
  const { count } = geometry.getAttribute("position");
  const { r, g, b } = new THREE.Color(color);
  const fill = (name: string, values: number[]) => {
    const data = Array.from({ length: count }, () => values).flat();
    geometry.setAttribute(name, new THREE.Float32BufferAttribute(data, values.length));
  };
  fill("color", [r, g, b]);
  fill("kind", [tint, glow]);
  fill("limb", limb);
  return geometry;
}

const box = (w: number, h: number, d: number, x: number, y: number, z: number) =>
  new THREE.BoxGeometry(w, h, d).translate(x, y, z);

/** A side view given as x, y pairs, pulled out to a width, with its edges rounded off. */
function slab(points: [number, number][], width: number, bevel = 0.06) {
  const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
  return new THREE.ExtrudeGeometry(shape, {
    depth: width - bevel * 2, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2,
  }).translate(0, 0, bevel - width / 2);
}

function wheels(xs: number[], halfWidth: number, radius: number) {
  return xs.flatMap((x) =>
    [-1, 1].flatMap((side) => {
      const disc = (r: number, w: number, out: number) =>
        new THREE.CylinderGeometry(r, r, w, 16).rotateX(Math.PI / 2)
          .translate(x, radius, side * (halfWidth - 0.1 + out));
      return [part(disc(radius, 0.24, 0), "#121317"), part(disc(radius * 0.6, 0.02, 0.13), "#9a9ea8")];
    }),
  );
}

const PAINT = { tint: TINT.main };
const GLASS = "#10151d";
const lights = (front: number, rear: number, y: number, z: number, height = 0.14) =>
  [-z, z].flatMap((side) => [
    part(box(0.06, height, 0.36, front, y, side), "#fff3d6", { glow: 3 }),
    part(box(0.06, height, 0.34, rear, y, side), "#e01022", { glow: 2.4 }),
  ]);

function sedan(taxi: boolean) {
  return mergeGeometries([
    part(slab([
      [-2.2, 0.3], [2.2, 0.3], [2.3, 0.6], [2.15, 0.78], [1.15, 0.92], [-1.6, 0.95], [-2.2, 0.9], [-2.28, 0.6],
    ], 1.84, 0.08), "#ffffff", PAINT),
    part(slab([[-1.75, 0.9], [1.2, 0.9], [0.42, 1.42], [-1.1, 1.44]], 1.58), GLASS),
    part(slab([[-1.12, 1.4], [0.44, 1.38], [0.34, 1.46], [-1, 1.48]], 1.5, 0.04), "#ffffff", PAINT),
    part(box(4.4, 0.12, 1.8, 0, 0.3, 0), "#15161a"),
    ...lights(2.34, -2.32, 0.66, 0.66),
    ...wheels([-1.42, 1.42], 0.92, 0.33),
    ...(taxi ? [part(box(0.3, 0.2, 0.8, -0.3, 1.62, 0), "#fff0c0", { glow: 2 })] : []),
  ]);
}

function van() {
  return mergeGeometries([
    part(slab([
      [-2.6, 0.4], [2.5, 0.4], [2.6, 0.95], [2.3, 1.15], [1.6, 2.1], [1.3, 2.25], [-2.55, 2.25], [-2.65, 1],
    ], 1.95, 0.08), "#ffffff", PAINT),
    part(slab([[1.2, 1.22], [2.36, 1.22], [1.68, 2.02], [1.2, 2.02]], 1.99, 0.02), GLASS),
    ...lights(2.66, -2.68, 0.8, 0.72),
    ...wheels([-1.7, 1.65], 0.98, 0.38),
  ]);
}

function bus() {
  const windows = [-1, 1].map((side) => part(box(9.6, 0.95, 0.04, -0.2, 2.1, side * 1.27), "#2b3a4a", { glow: 1.5 }));
  return mergeGeometries([
    part(slab([[-5.6, 0.45], [5.6, 0.45], [5.7, 2.9], [5.5, 3.1], [-5.6, 3.1], [-5.7, 2.9]], 2.5, 0.1), "#eef1f4"),
    part(box(11.3, 0.4, 2.54, 0, 1.05, 0), "#ffffff", PAINT),
    part(box(0.05, 1.35, 2.2, 5.78, 1.95, 0), GLASS),
    part(box(0.06, 0.3, 1.7, 5.8, 2.82, 0), "#ffb02e", { glow: 2 }),
    ...windows,
    ...lights(5.82, -5.82, 0.8, 0.95),
    ...wheels([-3.5, 3.6], 1.26, 0.48),
  ]);
}

function person() {
  const capsule = (r: number, length: number, x: number, y: number, z: number) =>
    new THREE.CapsuleGeometry(r, length, 3, 8).translate(x, y, z);
  const limbs = [-1, 1].flatMap((side) => {
    const leg: Look["limb"] = [0.88, side];
    const arm: Look["limb"] = [1.38, side * -2];
    return [
      part(capsule(0.085, 0.62, 0, 0.47, side * 0.1), "#ffffff", { tint: TINT.second, limb: leg }),
      part(box(0.26, 0.09, 0.11, 0.05, 0.05, side * 0.1), "#1b1b20", { limb: leg }),
      part(capsule(0.06, 0.26, 0, 1.2, side * 0.25), "#ffffff", { tint: TINT.main, limb: arm }),
      part(capsule(0.045, 0.22, 0.02, 0.94, side * 0.26), "#ffffff", { tint: TINT.skin, limb: arm }),
    ];
  });
  return mergeGeometries([
    ...limbs,
    part(capsule(0.17, 0.34, 0, 1.17, 0).scale(0.8, 1, 1.15), "#ffffff", { tint: TINT.main }),
    part(new THREE.SphereGeometry(0.115, 10, 8).scale(1, 1.2, 0.95).translate(0.01, 1.64, 0), "#ffffff", { tint: TINT.skin }),
    part(
      new THREE.SphereGeometry(0.13, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.55).translate(-0.02, 1.68, 0), "#2a1c14",
    ),
  ]);
}

/** Pushes a shape's corners about, so it doesn't look machined. */
function rough(shape: THREE.BufferGeometry, amount: number, seed: number) {
  const at = shape.getAttribute("position");
  const p = new THREE.Vector3();
  for (let i = 0; i < at.count; i++) {
    p.fromBufferAttribute(at, i);
    // The same corner moves the same way in every triangle that shares it.
    const n = Math.sin(p.x * 12.9 + p.y * 78.2 + p.z * 37.7 + seed) * 43758.5;
    p.multiplyScalar(1 + (n - Math.floor(n) - 0.5) * amount);
    at.setXYZ(i, p.x, p.y, p.z);
  }
  return shape;
}

/** A clump of leaves: light and dark by turns, and lit as if it were round. */
function leaves(r: number, seed: number, [x, y, z]: [number, number, number], color: string) {
  const ball = rough(new THREE.IcosahedronGeometry(r, 3), 0.34, seed);
  const geometry = part(ball, color, { tint: TINT.main });
  const at = geometry.getAttribute("position");
  const colors = geometry.getAttribute("color");
  for (let i = 0; i < at.count; i++) {
    const n = Math.sin(Math.floor(i / 3) * 91.7 + seed) * 43758.5;
    // Each triangle is a spray of leaves, and the underside is in its own shade.
    const shade = (0.62 + 0.55 * (n - Math.floor(n))) * (0.8 + (0.25 * at.getY(i)) / r);
    colors.setXYZ(i, colors.getX(i) * shade, colors.getY(i) * shade, colors.getZ(i) * shade);
  }
  return geometry.translate(x, y, z);
}

function tree() {
  const clumps: [x: number, y: number, z: number, r: number, color: string][] = [
    [0, 5.3, 0, 1.5, "#ffffff"], [0.9, 4.7, 0.4, 1.1, "#d8e0cc"], [-0.8, 4.6, 0.6, 1.15, "#c4cfb6"],
    [-0.3, 4.5, -0.9, 1.15, "#dbe4cf"], [0.5, 6.2, -0.3, 1, "#ffffff"], [-0.6, 6, 0.3, 0.95, "#eef4e6"],
  ];
  return mergeGeometries([
    part(new THREE.CylinderGeometry(0.1, 0.17, 4.2, 7).translate(0, 2.1, 0), "#4a382b"),
    part(box(1.3, 0.06, 1.3, 0, 0.03, 0), "#54463a"),
    ...clumps.map(([x, y, z, r, color], i) =>
      leaves(r, i, [x, y, z], color),
    ),
  ]);
}

function palm() {
  const parts: THREE.BufferGeometry[] = [];
  const bend = (y: number) => 0.012 * y * y; // the trunk leans more towards the top
  for (let i = 0; i < 16; i++) {
    const ring = new THREE.CylinderGeometry(0.15 - i * 0.003, 0.2 - i * 0.004, 0.5, 8).translate(0, i / 2 + 0.25, 0);
    const at = ring.getAttribute("position");
    for (let k = 0; k < at.count; k++) at.setX(k, at.getX(k) + bend(at.getY(k)));
    parts.push(part(ring, i % 2 ? "#8a7458" : "#7f6b50"));
  }
  const top = new THREE.Vector3(bend(8), 8, 0);
  for (let f = 0; f < 11; f++) {
    const turn = (f / 11) * Math.PI * 2;
    const droop = 0.55 + (f % 3) * 0.22;
    // A frond is a strip folded along its spine, arching out and down.
    const spine = Array.from({ length: 7 }, (_, k) => {
      const t = k / 6;
      return { out: t * 3.1, up: Math.sin(t * 1.5) * 0.9 - t * t * 2.6 * droop, half: 0.5 * Math.sin(Math.PI * (0.12 + t * 0.86)) };
    });
    const at: number[] = [];
    for (let k = 0; k < 6; k++) {
      for (const side of [-1, 1]) {
        const a = spine[k];
        const b = spine[k + 1];
        const corners = [
          [a.out, a.up, 0], [a.out, a.up - a.half * 0.45, side * a.half], [b.out, b.up, 0],
          [b.out, b.up, 0], [a.out, a.up - a.half * 0.45, side * a.half], [b.out, b.up - b.half * 0.45, side * b.half],
        ];
        at.push(...(side > 0 ? corners : corners.reverse()).flat());
      }
    }
    const frond = new THREE.BufferGeometry();
    frond.setAttribute("position", new THREE.Float32BufferAttribute(at, 3));
    frond.computeVertexNormals();
    frond.rotateY(turn).translate(top.x, top.y, top.z);
    parts.push(part(frond, f % 2 ? "#ffffff" : "#d5dfc4", { tint: TINT.main }));
  }
  return mergeGeometries(parts);
}

function barrier() {
  const concrete = slab([[-0.3, 0], [0.3, 0], [0.26, 0.16], [0.1, 0.4], [0.07, 0.85], [-0.07, 0.85], [-0.1, 0.4], [-0.26, 0.16]], 2.9, 0.02);
  return mergeGeometries([
    part(concrete, "#ffffff", { tint: TINT.main }),
    ...[-0.95, 0, 0.95].map((z) => part(box(0.05, 0.9, 0.05, 0, 1.25, z), "#8f96a5")),
    part(box(0.05, 0.06, 2.9, 0, 1.68, 0), "#8f96a5"),
  ]);
}

const bin = () => mergeGeometries([
  part(new THREE.CylinderGeometry(0.32, 0.26, 0.85, 10).translate(0, 0.43, 0), "#2f4a3c"),
  part(new THREE.CylinderGeometry(0.35, 0.35, 0.08, 10).translate(0, 0.88, 0), "#1c2c25"),
]);

const newsBox = () => mergeGeometries([
  part(box(0.45, 0.75, 0.5, 0, 0.75, 0), "#ffffff", { tint: TINT.main }),
  part(box(0.02, 0.36, 0.38, 0.235, 0.85, 0), "#dfe6ea"),
  part(box(0.12, 0.4, 0.12, 0, 0.2, 0), "#22252c"),
]);

const cone = () => mergeGeometries([
  part(box(0.42, 0.05, 0.42, 0, 0.025, 0), "#22242a"),
  part(new THREE.CylinderGeometry(0.04, 0.16, 0.68, 10).translate(0, 0.38, 0), "#ff5a14"),
  part(new THREE.CylinderGeometry(0.085, 0.115, 0.16, 10).translate(0, 0.42, 0), "#f4f4f0"),
]);

function umbrella() {
  const shade = new THREE.ConeGeometry(1.5, 0.6, 8).translate(0, 2.2, 0);
  return mergeGeometries([
    part(new THREE.CylinderGeometry(0.03, 0.03, 2.4, 5).translate(0, 1.2, 0), "#e8e4da"),
    part(shade, "#ffffff", { tint: TINT.main }),
    part(box(1.9, 0.03, 0.85, 0.3, 0.03, 1.1), "#f3efe4"),
    part(box(1.9, 0.035, 0.28, 0.3, 0.03, 1.1), "#ffffff", { tint: TINT.main }),
  ]);
}

/** A dockside crane, reaching out over +Z. */
function crane() {
  const beam = (w: number, h: number, d: number, x: number, y: number, z: number) =>
    part(box(w, h, d, x, y, z), "#ffffff", { tint: TINT.main });
  return mergeGeometries([
    ...[-7, 7].flatMap((x) => [-6, 6].map((z) => beam(1, 30, 1, x, 15, z))),
    ...[-7, 7].flatMap((x) => [beam(0.8, 0.8, 12, x, 12, 0), beam(1, 1, 12, x, 29.5, 0)]),
    beam(14, 1, 1, 0, 29.5, -6), beam(14, 1, 1, 0, 29.5, 6),
    beam(1.2, 1.6, 62, -2, 31, 12), beam(1.2, 1.6, 62, 2, 31, 12),
    beam(1, 14, 1, 0, 38, 2), beam(0.5, 0.5, 34, 0, 38.5, 18),
    part(box(5, 4, 6, 0, 33.5, -10), "#d7dbe2"),
    part(box(3, 2.6, 3, 0, 28.6, 26), "#2a3340", { glow: 1.5 }),
    part(box(0.12, 16, 0.12, 0, 22, 20), "#15161a"),
    part(box(0.8, 0.8, 0.8, 0, 46, 2), "#ff2030", { glow: 4 }),
  ]);
}

const BUILDERS = {
  taxi: () => sedan(true), sedan: () => sedan(false), van, bus, person, tree, palm, barrier, bin,
  newsBox, cone, umbrella, crane,
};
export type StreetShape = keyof typeof BUILDERS;

// Built the first time each is needed, and kept.
const built = new Map<StreetShape, THREE.BufferGeometry>();
export function streetShape(name: StreetShape) {
  let geometry = built.get(name);
  if (!geometry) built.set(name, (geometry = BUILDERS[name]()));
  return geometry;
}
