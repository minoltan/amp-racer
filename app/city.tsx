"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import { useFrame } from "@react-three/fiber";
import { Stars } from "@react-three/drei";
import * as THREE from "three";
import { hasWater, type Circuit, type District } from "@/lib/circuits";
import { streetShape, type StreetShape } from "@/lib/street-shapes";
import {
  BILLBOARDS, LANE, PAD, POST_OFFSET, SHIP, SHOPS, SHORE_Z, VEGAS, WHEEL, glow, worldFor,
  type Board, type Person, type Placed, type Prop, type TrafficLoop, type VehicleKind, type World,
} from "@/lib/world";

// ---------------------------------------------------------------- day and night

const SUN = new THREE.Vector3(-0.42, 0.78, 0.46).normalize(); // the way to it

type Look = {
  day: boolean;
  fog: string; near: number; far: number;
  zenith: string;
  hemisphere: [sky: string, ground: string, intensity: number];
  sun: [color: string, intensity: number];
  asphalt: string; street: string; kerb: string;
  neon: number; // brightness of everything that glows, where 1 is a full night-time glow
  lamps: number;
  water: string;
  bloom: { intensity: number; threshold: number };
  vignette: number;
};

const NIGHT: Look = {
  day: false,
  fog: "#171a3d", near: 25, far: 400,
  zenith: "#04050f",
  hemisphere: ["#7d8fe0", "#3a3058", 1.5],
  sun: ["#a9b8ff", 1.3],
  asphalt: "#34374a", street: "#272a3a", kerb: "#555a72",
  neon: 1, lamps: 1,
  water: "#0a1230",
  bloom: { intensity: 0.9, threshold: 0.9 },
  vignette: 0.6,
};
const DAY: Look = {
  day: true,
  fog: "#c2d6e8", near: 110, far: 900,
  zenith: "#2f76c4",
  hemisphere: ["#cfe2ff", "#a39a88", 1.75],
  sun: ["#fff0d2", 2.9],
  asphalt: "#6f7176", street: "#63656a", kerb: "#b9b6ae",
  neon: 0.3, lamps: 0.22,
  water: "#1f6f93",
  bloom: { intensity: 0.35, threshold: 1.15 },
  vignette: 0.3,
};
export const lookFor = (daytime: boolean) => (daytime ? DAY : NIGHT);

const GROUND: Record<District, { day: string; night: string; walls: [string, string, string, string] }> = {
  midtown: { day: "#9b978f", night: "#2c2f44", walls: ["#8e4a38", "#b9a88c", "#7d858f", "#a5653f"] },
  harbour: { day: "#8f908e", night: "#292d40", walls: ["#7c4536", "#8b9198", "#5f7480", "#a09683"] },
  beach: { day: "#c4b497", night: "#34344a", walls: ["#e8b7a4", "#a9d4c6", "#efe0b6", "#b7cbe3"] },
  vegas: { day: "#cdb38a", night: "#2f2a40", walls: ["#e9d6b2", "#d9a96f", "#cc8f86", "#a9c0d4"] },
};

// Lit windows, and the glass they turn into by day, are computed in the shader, so the whole
// skyline is one draw call with no textures. Distant windows fade to their average to avoid
// shimmer. A building given its own colour (the landmark hotels) uses that for its walls.
function buildingMaterial(look: Look, district: District) {
  return new THREE.ShaderMaterial({
    defines: look.day ? { DAY: 1 } : {},
    uniforms: {
      fogColor: { value: new THREE.Color(look.fog) },
      fogNear: { value: look.near },
      fogFar: { value: look.far },
      sun: { value: SUN },
      walls: { value: GROUND[district].walls.map((c) => new THREE.Color(c)) },
    },
    vertexShader: /* glsl */ `
      flat varying float vSeed;
      flat varying vec3 vFace;
      flat varying vec3 vTint;
      varying vec2 vGrid;
      varying float vY;
      varying float vFromTop;
      varying float vDepth;
      void main() {
        vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vec3 size = vec3(instanceMatrix[0][0], instanceMatrix[1][1], instanceMatrix[2][2]);
        vSeed = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
        vFace = normal;
        #ifdef USE_INSTANCING_COLOR
          vTint = instanceColor;
        #else
          vTint = vec3(-1.0);
        #endif
        bool faceX = abs(normal.x) > 0.5;
        float across = faceX ? position.z : position.x;
        float columns = floor((faceX ? size.z : size.x) / mix(2.0, 3.2, vSeed));
        vGrid = vec2((across + 0.5) * columns, world.y / 3.3);
        vY = world.y;
        vFromTop = (0.5 - position.y) * size.y;
        vec4 view = viewMatrix * world;
        vDepth = -view.z;
        gl_Position = projectionMatrix * view;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 fogColor;
      uniform float fogNear;
      uniform float fogFar;
      uniform vec3 sun;
      uniform vec3 walls[4];
      flat varying float vSeed;
      flat varying vec3 vFace;
      flat varying vec3 vTint;
      varying vec2 vGrid;
      varying float vY;
      varying float vFromTop;
      varying float vDepth;
      float hash(vec2 p) {
        vec3 q = fract(vec3(p.xyx) * 0.1031);
        q += dot(q, q.yzx + 33.33);
        return fract((q.x + q.y) * q.z);
      }
      void main() {
        float other = fract(vSeed * 91.7);
        vec2 edge = 0.5 - vec2(mix(0.16, 0.30, other), 0.24);
        vec2 px = fwidth(vGrid);
        vec2 fromMiddle = abs(fract(vGrid) - 0.5);
        vec2 inside = 1.0 - smoothstep(edge - px * 0.5, edge + px * 0.5, fromMiddle);
        float pane = inside.x * inside.y;
        float far = smoothstep(0.35, 1.0, max(px.x, px.y));
        float r = hash(floor(vGrid) + floor(vSeed * 977.0) + vFace.xz * 37.0);
        float shop = hash(vec2(floor(vGrid.x / 3.0), vSeed * 500.0));
        vec3 front = shop < 0.3 ? vec3(1.0, 0.18, 0.42)
                   : shop < 0.65 ? vec3(1.0, 0.62, 0.25) : vec3(0.12, 0.7, 0.95);
        float band = step(0.8, vY) * step(vY, 3.6) * step(0.06, fract(vGrid.x / 3.0));
        vec3 color;

        #ifdef DAY
          vec3 paint = vTint.x >= 0.0 ? vTint : walls[int(mod(floor(vSeed * 997.0), 4.0))] * (0.78 + 0.34 * fract(vSeed * 41.3));
          vec3 light = vec3(0.50, 0.56, 0.66) + vec3(1.0, 0.89, 0.72) * max(dot(vFace, sun), 0.0) * 0.95;
          if (abs(vFace.y) < 0.5) {
            light *= mix(0.7, 1.0, smoothstep(0.0, 16.0, vY));
            vec3 wall = paint * light;
            // A ledge under each row of windows, and a cornice along the top
            float ledge = smoothstep(0.43, 0.47, fromMiddle.y) * (1.0 - far);
            wall *= 1.0 - 0.16 * ledge;
            wall *= vFromTop < 0.9 ? 1.18 : vFromTop < 1.1 ? 0.6 : 1.0;
            // Glass shows the sky, with a blind drawn here and there
            vec3 sky = mix(vec3(0.20, 0.30, 0.42), vec3(0.62, 0.76, 0.90), clamp(r * 0.7 + vY * 0.006, 0.0, 1.0));
            vec3 glass = mix(vec3(0.07, 0.09, 0.12), sky, 0.62) * (0.45 + light * 0.5);
            glass = mix(glass, paint * light * 1.1 + 0.06, step(0.86, fract(r * 91.3)) * 0.7);
            // The top of the frame shades the glass
            glass *= 1.0 - 0.45 * smoothstep(0.12, 0.26, fract(vGrid.y) - 0.5) * (1.0 - far);
            color = mix(mix(wall, glass, pane), mix(wall, glass, edge.x * edge.y * 4.0), far);
            // Shop windows: a painted panel below, then panes with the street reflected in them
            float paneEdge = step(0.07, fract(vGrid.x)) * step(fract(vGrid.x), 0.93) * step(1.25, vY) * step(vY, 3.1);
            float streak = smoothstep(0.35, 0.65, sin(vGrid.x * 2.4 + vY * 1.9 + vSeed * 20.0) * 0.5 + 0.5);
            vec3 inShop = mix(vec3(0.045, 0.05, 0.06), vec3(0.30, 0.36, 0.42), streak * 0.55) + front * 0.05;
            vec3 trim = mix(front * 0.28, vec3(0.10), 0.35) * light;
            color = mix(color, mix(trim, inShop, paneEdge), band);
          } else {
            color = mix(vec3(0.36, 0.35, 0.34), paint, 0.25) * light;
          }
        #else
          vec3 wall = mix(vec3(0.016, 0.022, 0.060), vec3(0.045, 0.028, 0.065), vSeed);
          wall *= 1.0 + 0.5 * vFace.x + 0.3 * vFace.z;
          if (vTint.x >= 0.0) wall = mix(wall, vTint * 0.22, 0.7); // floodlit in its own colour
          color = wall;
          if (abs(vFace.y) < 0.5) {
            float density = mix(0.22, 0.62, other);
            float on = step(1.0 - density, r);
            float shade = fract(r * 57.3);
            vec3 warm = vec3(1.0, 0.60, 0.22);
            vec3 cool = vec3(0.50, 0.78, 1.0);
            vec3 tone = mix(warm, cool, step(0.72, fract(vSeed * 13.3)) * 0.85);
            vec3 lit = tone * mix(0.5, 2.1, shade * shade);
            vec3 sharp = mix(wall, mix(wall * 0.5, lit, on), pane);
            vec3 average = wall + tone * density * edge.x * edge.y * 4.0 * 0.95;
            color = mix(sharp, average, far);
            color = mix(color, front * 0.7, band * step(0.25, fract(shop * 7.7)));
            // Some buildings carry a glowing crown
            float crown = step(0.72, fract(vSeed * 29.1)) * step(vFromTop, 0.7) * step(20.0, vY);
            color += crown * mix(vec3(0.1, 1.4, 1.8), vec3(1.9, 0.25, 0.9), step(0.5, other));
          }
        #endif
        color = mix(color, fogColor, smoothstep(fogNear, fogFar, vDepth));
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

const NOISE = /* glsl */ `
  float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }`;

function skyMaterial(look: Look) {
  return new THREE.ShaderMaterial({
    defines: look.day ? { DAY: 1 } : {},
    side: THREE.BackSide, depthWrite: false, depthTest: false,
    uniforms: {
      horizon: { value: new THREE.Color(look.fog) },
      top: { value: new THREE.Color(look.zenith) },
      sun: { value: SUN },
      time: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDirection;
      void main() {
        vDirection = position;
        gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 horizon;
      uniform vec3 top;
      uniform vec3 sun;
      uniform float time;
      varying vec3 vDirection;
      ${NOISE}
      void main() {
        vec3 way = normalize(vDirection);
        vec3 color = mix(horizon, top, smoothstep(0.0, 0.55, way.y));
        #ifdef DAY
          if (way.y > 0.02) {
            vec2 p = way.xz / (way.y + 0.12) * 1.5 + time * 0.004;
            float cloud = noise(p) * 0.5 + noise(p * 2.1 + 7.0) * 0.27 + noise(p * 4.3) * 0.14 + noise(p * 9.0) * 0.09;
            float thick = smoothstep(0.50, 0.78, cloud) * smoothstep(0.02, 0.2, way.y);
            color = mix(color, mix(vec3(0.97), vec3(0.74, 0.79, 0.86), smoothstep(0.62, 0.9, cloud)), thick * 0.9);
          }
          float near = max(dot(way, sun), 0.0);
          color += vec3(1.0, 0.85, 0.6) * (pow(near, 24.0) * 0.22 + smoothstep(0.9993, 0.9997, near) * 3.0);
        #endif
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

function waterMaterial(look: Look) {
  return new THREE.ShaderMaterial({
    uniforms: {
      deep: { value: new THREE.Color(look.water) },
      sky: { value: new THREE.Color(look.fog) },
      spark: { value: look.day ? 0.5 : 0.22 },
      foam: { value: look.day ? 0.85 : 0.2 },
      near: { value: look.near },
      far: { value: look.far },
      time: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying float vDepth;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xyz;
        vec4 view = viewMatrix * world;
        vDepth = -view.z;
        gl_Position = projectionMatrix * view;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 deep;
      uniform vec3 sky;
      uniform float spark;
      uniform float foam;
      uniform float near;
      uniform float far;
      uniform float time;
      varying vec3 vWorld;
      varying float vDepth;
      ${NOISE}
      void main() {
        vec2 p = vWorld.xz;
        float waves = noise(p * vec2(0.12, 0.35) + time * vec2(0.25, 0.5)) * 0.6
                    + noise(p * vec2(0.5, 1.1) - time * vec2(0.3, 0.7)) * 0.4;
        vec3 way = normalize(cameraPosition - vWorld);
        float skim = pow(1.0 - max(way.y, 0.0), 4.0);
        vec3 color = mix(deep, sky, clamp(skim * 0.75 + (waves - 0.5) * 0.35, 0.0, 1.0));
        color += spark * smoothstep(0.72, 0.85, waves) * (1.0 - smoothstep(60.0, 260.0, vDepth));
        // Surf along the shore
        float shore = vWorld.z - ${SHORE_Z.toFixed(1)} - sin(time * 0.6 + p.x * 0.05) * 1.2;
        color = mix(color, vec3(foam), smoothstep(2.2, 0.4, shore + waves * 1.5));
        color = mix(color, sky, smoothstep(near, far, vDepth));
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

/** Tarmac, with its grain, patches and the darker line that cars leave. */
function roadMaterial(color: string) {
  const material = new THREE.MeshLambertMaterial({ color });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vGround;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        vec4 ground = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          ground = instanceMatrix * ground;
        #endif
        vGround = (modelMatrix * ground).xz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec2 vGround;\n${NOISE}`)
      .replace("#include <color_fragment>", /* glsl */ `#include <color_fragment>
        // The finest grain fades out before it can shimmer.
        float fine = 1.0 - smoothstep(0.02, 0.12, length(fwidth(vGround)));
        float grain = (noise(vGround * 14.0) - 0.5) * 0.3 * fine;
        float patches = (noise(vGround * 0.16) - 0.5) * 0.28 + (noise(vGround * 0.9) - 0.5) * 0.12;
        float seam = smoothstep(0.025, 0.0, abs(noise(vGround * 0.22 + 40.0) - 0.5)) * 0.1 * fine;
        diffuseColor.rgb *= 1.0 + grain + patches - seam;`);
  };
  return material;
}

/** For the shapes in lib/street-shapes.ts. People have limbs, which swing as they walk. */
function streetMaterial(look: Look, limbs = false) {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  if (limbs) material.defines = { LIMBS: 1 };
  const shine = { value: look.day ? 0.12 : 1 };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.shine = shine;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", /* glsl */ `#include <common>
        attribute vec2 kind;
        varying float vShine;
        #ifdef LIMBS
          attribute vec2 limb;
          attribute vec3 second;
          attribute vec3 skin;
          attribute vec2 walk; // where they are in a stride, and its length; below 0 is cheering
        #endif`)
      .replace("#include <color_vertex>", /* glsl */ `
        vColor = vec4(color, 1.0);
        vShine = kind.y;
        #ifdef USE_INSTANCING_COLOR
          if (kind.x > 0.5 && kind.x < 1.5) vColor.rgb *= instanceColor.rgb;
        #endif
        #ifdef LIMBS
          if (kind.x > 1.5) vColor.rgb *= kind.x > 2.5 ? skin : second;
        #endif`)
      .replace("#include <begin_vertex>", /* glsl */ `#include <begin_vertex>
        #ifdef LIMBS
          if (limb.y != 0.0) {
            bool arm = abs(limb.y) > 1.5;
            float turn = walk.y >= 0.0 ? sin(walk.x) * walk.y * sign(limb.y)
                       : arm ? 2.7 + 0.35 * sin(walk.x + limb.y) : 0.0;
            vec2 hang = transformed.xy - vec2(0.0, limb.x);
            transformed.xy = vec2(cos(turn) * hang.x - sin(turn) * hang.y,
                                  sin(turn) * hang.x + cos(turn) * hang.y) + vec2(0.0, limb.x);
          }
        #endif`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vShine;\nuniform float shine;")
      .replace(
        "#include <emissivemap_fragment>",
        "#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vShine * shine;",
      );
  };
  return material;
}

// ---------------------------------------------------------------- drawing many things at once

function place(mesh: THREE.InstancedMesh, items: Placed[]) {
  const dummy = new THREE.Object3D();
  items.forEach((item, i) => {
    dummy.position.set(...item.at);
    dummy.rotation.y = item.spin ?? 0;
    dummy.scale.set(...item.size);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    if (item.color) mesh.setColorAt(i, item.color);
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
}

// Many copies of one shape in a single draw call. Children are geometry and material.
function Instances({ items, shadow, children }: { items: Placed[]; shadow?: boolean | "receive"; children: ReactNode }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    if (ref.current) place(ref.current, items);
  }, [items]);
  if (items.length === 0) return null;
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, items.length]} castShadow={shadow === true} receiveShadow={!!shadow}>
      {children}
    </instancedMesh>
  );
}

/** Copies of one of the street shapes. */
function Shapes({ shape, items, material }: { shape: StreetShape; items: Placed[]; material: THREE.Material }) {
  return (
    <Instances items={items} shadow>
      <primitive object={streetShape(shape)} attach="geometry" />
      <primitive object={material} attach="material" />
    </Instances>
  );
}

// ---------------------------------------------------------------- textures

// Fills a small square texture pixel by pixel.
function pixelTexture(size: number, pixel: (x: number, y: number) => number[]) {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) data.set(pixel(i % size, Math.floor(i / size)), i * 4);
  const texture = new THREE.DataTexture(data, size, size);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

// A soft round spot, for pools of light on the ground.
export function spotTexture() {
  return pixelTexture(64, (x, y) => {
    const fade = Math.max(0, 1 - Math.hypot(x - 31.5, y - 31.5) / 31);
    return [255, 255, 255, 255 * fade * fade];
  });
}

function pavingTexture() {
  const texture = pixelTexture(64, (x, y) => {
    if (x < 2 || y < 2) return [176, 176, 182, 255];
    const speck = 238 + ((x * 7 + y * 13 + ((x * y) % 5)) % 14);
    return [speck, speck, speck, 255];
  });
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(400, 400);
  texture.anisotropy = 8;
  return texture;
}

// The ribs of a shipping container
function ribTexture() {
  const texture = pixelTexture(32, (x) => {
    const shade = x % 8 < 4 ? 255 : 196;
    return [shade, shade, shade, 255];
  });
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(6, 1);
  return texture;
}

function bannerTexture(text: string) {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 96;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#0b0d1c";
  ctx.fillRect(0, 0, 1024, 96);
  ctx.fillStyle = "#ffffff";
  for (let i = 0; i < 6; i++) {
    for (const x of [0, 880]) ctx.fillRect(x + i * 24, (i % 2) * 48, 24, 48);
  }
  ctx.font = "800 74px Arial, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 512, 52);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

// All made up, like everything else in this city.
const SHOP_NAMES: [name: string, back: string, front: string][] = [
  ["LUCKY NOODLE", "#a3141f", "#ffe9b0"], ["HUDSON DELI", "#154d36", "#f6f0dc"],
  ["PIZZA BY TONY", "#f3ead6", "#b3121c"], ["CORNER BOOKS", "#1d2f55", "#f2d58a"],
  ["BAGEL BAY", "#e9a23b", "#2a1a0c"], ["VINYL ROOM", "#17171c", "#ff4d8d"],
  ["24H LAUNDRY", "#e8f3f8", "#1769a5"], ["RIVER PHARMACY", "#0f7a4c", "#ffffff"],
  ["NEON KARAOKE", "#2a0f45", "#5df0ff"], ["GOLDEN WOK", "#7c1010", "#ffcf3f"],
  ["FLOWERS", "#f4dfe6", "#a1295c"], ["HOTEL ASTER", "#23262f", "#f1e3c0"],
  ["PAWN & LOAN", "#e2b90d", "#191919"], ["COFFEE", "#4a2e1e", "#fbeed8"],
  ["GYM 99", "#101217", "#c8ff3d"], ["BARBER", "#f5f5f2", "#1a3f86"],
];
const ADVERTS: [title: string, line: string, back: [string, string], front: string][] = [
  ["DRIFT COLA", "Shake it sideways", ["#d4141f", "#7d0712"], "#ffffff"],
  ["VESPER GT", "Built for after midnight", ["#1a2036", "#54628f"], "#ffd21a"],
  ["HANK & PIXEL", "Live from the booth, 99.1 FM", ["#ff8a1f", "#c2186a"], "#ffffff"],
  ["SUNNY AIR", "Leave the city. Come back faster.", ["#1c86c9", "#8fd3f0"], "#ffffff"],
];
const SHEET = 1024;

// Shop signs in the top half, 512 x 64 each, and adverts in the bottom half, 512 x 256.
function pictureSpot(picture: number): [x: number, y: number, w: number, h: number] {
  if (picture < SHOPS) return [(picture % 2) * 512, Math.floor(picture / 2) * 64, 512, 64];
  const k = (picture - SHOPS) % BILLBOARDS;
  return [(k % 2) * 512, 512 + Math.floor(k / 2) * 256, 512, 256];
}

function signSheet() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SHEET;
  const ctx = canvas.getContext("2d")!;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  SHOP_NAMES.forEach(([name, back, front], i) => {
    const [x, y, w, h] = pictureSpot(i);
    ctx.fillStyle = back;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = front;
    ctx.fillRect(x, y + h - 6, w, 3);
    ctx.font = i % 3 ? "800 42px Arial, sans-serif" : "700 42px Georgia, serif";
    ctx.fillText(name, x + w / 2, y + h / 2 + 1, w - 30);
  });
  ADVERTS.forEach(([title, line, back, front], i) => {
    const [x, y, w, h] = pictureSpot(SHOPS + i);
    const fade = ctx.createLinearGradient(x, y, x + w, y + h);
    fade.addColorStop(0, back[0]);
    fade.addColorStop(1, back[1]);
    ctx.fillStyle = fade;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "rgba(255, 255, 255, 0.12)";
    ctx.beginPath();
    ctx.arc(x + w * 0.82, y + h * 0.3, 90, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = front;
    ctx.font = "italic 900 76px Arial, sans-serif";
    ctx.fillText(title, x + w / 2, y + 108, w - 40);
    ctx.font = "600 28px Arial, sans-serif";
    ctx.fillText(line, x + w / 2, y + 182, w - 40);
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function boardGeometry(boards: Board[]) {
  const positions: number[] = [];
  const uvs: number[] = [];
  for (const { at: [x, y, z], nx, nz, w, h, picture } of boards) {
    const [px, py, pw, ph] = pictureSpot(picture);
    const corner = (right: number, up: number) => {
      positions.push(x + (nz * right * w) / 2, y + (up * h) / 2, z - (nx * right * w) / 2);
      uvs.push((px + (pw * (right + 1)) / 2) / SHEET, 1 - (py + (ph * (1 - up)) / 2) / SHEET);
    };
    for (const [right, up] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) corner(right, up);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  return geometry;
}

// ---------------------------------------------------------------- sky, light and ground

/** The sun or the moonlight. By day its shadows follow the camera. */
function Light({ look }: { look: Look }) {
  const ref = useRef<THREE.DirectionalLight>(null);
  const ahead = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera }) => {
    const light = ref.current!;
    camera.getWorldDirection(ahead).setY(0).normalize().multiplyScalar(55).add(camera.position);
    // Moving in whole steps keeps the edges of the shadows still.
    const step = 4;
    light.target.position.set(Math.round(ahead.x / step) * step, 0, Math.round(ahead.z / step) * step);
    light.position.copy(look.day ? SUN : MOONLIGHT).multiplyScalar(260).add(light.target.position);
    light.target.updateMatrixWorld();
  });
  const [color, intensity] = look.sun;
  return (
    <directionalLight
      ref={ref} color={color} intensity={intensity} castShadow={look.day}
      shadow-mapSize={[2048, 2048]} shadow-bias={-0.0006} shadow-normalBias={0.06}
      shadow-camera-left={-85} shadow-camera-right={85} shadow-camera-top={85}
      shadow-camera-bottom={-85} shadow-camera-near={20} shadow-camera-far={420}
    />
  );
}
const MOONLIGHT = new THREE.Vector3(-40, 60, 50).normalize();

function Moon() {
  return (
    <>
      <Stars radius={500} depth={60} count={1400} factor={9} saturation={0} fade speed={0} />
      <mesh position={[420, 330, -420]}>
        <icosahedronGeometry args={[24, 3]} />
        <meshBasicMaterial color={glow("#fff1d0", 1.15)} fog={false} />
      </mesh>
    </>
  );
}

// The sky, the light and the ground.
export function Backdrop({ daytime, district }: { daytime: boolean; district: District }) {
  const look = lookFor(daytime);
  const paving = useMemo(() => pavingTexture(), []);
  const sky = useMemo(() => skyMaterial(look), [look]);
  const skyRef = useRef<THREE.Mesh>(null);
  useFrame((_, delta) => {
    (skyRef.current!.material as THREE.ShaderMaterial).uniforms.time.value += delta;
  });
  return (
    <>
      <fog attach="fog" args={[look.fog, look.near, look.far]} />
      <hemisphereLight args={look.hemisphere} />
      <Light key={`light-${daytime}`} look={look} />
      <mesh ref={skyRef} renderOrder={-10} frustumCulled={false} material={sky}>
        <sphereGeometry args={[500, 24, 16]} />
      </mesh>
      {!daytime && <Moon />}
      {district === "vegas" && <Mountains look={look} />}
      <mesh rotation-x={-Math.PI / 2} receiveShadow>
        <planeGeometry args={[1600, 1600]} />
        <meshLambertMaterial map={paving} color={GROUND[district][daytime ? "day" : "night"]} />
      </mesh>
    </>
  );
}

// ---------------------------------------------------------------- things that move

/** Where the player's car is and how fast it goes, for the street to react to. Round counts restarts. */
export type Intruder = RefObject<{
  x: number; z: number; heading: number; vx: number; vz: number; round: number;
} | null>;

const KINDS: VehicleKind[] = ["taxi", "sedan", "van", "bus"];

function trafficSpot({ x, from, to }: TrafficLoop, metres: number) {
  const straight = to - from;
  const half = Math.PI * LANE;
  const s = metres % (2 * (straight + half));
  // Up one side, round the end, and back down the other
  if (s < straight) return { x: x - LANE, z: from + s, heading: Math.PI / 2 };
  if (s < straight + half) {
    const a = (s - straight) / LANE;
    return { x: x - LANE * Math.cos(a), z: to + LANE * Math.sin(a), heading: Math.PI / 2 - a };
  }
  const back = s - straight - half;
  if (back < straight) return { x: x + LANE, z: to - back, heading: -Math.PI / 2 };
  const a = (back - straight) / LANE;
  return { x: x + LANE * Math.cos(a), z: from - LANE * Math.sin(a), heading: -Math.PI / 2 - a };
}

function Traffic({ streets, material }: { streets: World["streets"]; material: THREE.Material }) {
  return KINDS.map((kind) => (
    <TrafficKind key={kind} kind={kind} streets={streets} material={material} />
  ));
}

function TrafficKind({ kind, streets, material }: {
  kind: VehicleKind; streets: World["streets"]; material: THREE.Material;
}) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const moving = useMemo(
    () => streets.traffic.flatMap((loop) => loop.cars.filter((c) => c.kind === kind).map((car) => ({ loop, car }))),
    [streets, kind],
  );
  const items = useMemo<Placed[]>(() => [
    ...moving.map(({ car }): Placed => ({ at: [0, 0, 0], size: [1, 1, 1], color: car.color })),
    ...streets.parked.filter((p) => p.kind === kind),
  ], [moving, streets, kind]);
  useLayoutEffect(() => {
    if (ref.current) place(ref.current, items);
  }, [items]);

  const clock = useRef({ seconds: 0, dummy: new THREE.Object3D() });
  useFrame((_, delta) => {
    const mesh = ref.current;
    if (!mesh) return;
    const { dummy } = clock.current;
    clock.current.seconds += Math.min(delta, 0.1);
    moving.forEach(({ loop, car }, i) => {
      const spot = trafficSpot(loop, car.at + clock.current.seconds * loop.speed);
      dummy.position.set(spot.x, 0.04, spot.z);
      dummy.rotation.y = -spot.heading;
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
  });
  if (items.length === 0) return null;
  return (
    <instancedMesh
      ref={ref} args={[streetShape(kind), material, items.length]} frustumCulled={false} castShadow receiveShadow
      name={`traffic-${kind}`}
    />
  );
}

/** People out walking, who jump clear of the car, and race fans, who cheer it on. */
function People({ people, material, intruder }: {
  people: Person[]; material: THREE.Material; intruder: Intruder;
}) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const geometry = useMemo(() => {
    const copy = streetShape("person").clone();
    const each = (name: string, size: number, value: (p: Person) => number[]) =>
      copy.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(people.flatMap(value)), size));
    each("second", 3, (p) => p.trousers.toArray());
    each("skin", 3, (p) => p.skin.toArray());
    each("walk", 2, () => [0, 0]);
    return copy;
  }, [people]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useLayoutEffect(() => {
    people.forEach((p, i) => ref.current!.setColorAt(i, p.shirt));
    ref.current!.instanceColor!.needsUpdate = true;
  }, [people]);

  const state = useRef({ seconds: 0, dummy: new THREE.Object3D(), dodge: new Float32Array(people.length * 2) });
  useFrame((_, delta) => {
    const mesh = ref.current!;
    const { dummy, dodge } = state.current;
    const dt = Math.min(delta, 0.1);
    const t = (state.current.seconds += dt);
    const car = intruder.current;
    const walk = mesh.geometry.getAttribute("walk") as THREE.InstancedBufferAttribute;
    people.forEach((p, i) => {
      let { x, z, facing } = p;
      if (p.range) {
        const along = (t * p.speed + p.phase) % (2 * p.range);
        const back = along > p.range;
        const d = back ? 2 * p.range - along : along;
        x += Math.cos(facing) * d;
        z += Math.sin(facing) * d;
        if (back) facing += Math.PI;
      }
      let [pushX, pushZ] = [0, 0];
      let cheering = p.range === 0 && Math.sin(t * 0.35 + p.phase) > 0.55;
      if (car) {
        const dx = x - car.x;
        const dz = z - car.z;
        const gap = Math.hypot(dx, dz) || 1;
        if (p.range && gap < 5) {
          pushX = (dx / gap) * (5 - gap);
          pushZ = (dz / gap) * (5 - gap);
        }
        if (!p.range && gap < 38) cheering = true;
      }
      const ease = 1 - Math.exp(-(pushX || pushZ ? 12 : 2) * dt);
      dodge[i * 2] += (pushX - dodge[i * 2]) * ease;
      dodge[i * 2 + 1] += (pushZ - dodge[i * 2 + 1]) * ease;
      dummy.position.set(
        x + dodge[i * 2], cheering ? Math.abs(Math.sin(t * 6 + p.phase)) * 0.16 : 0, z + dodge[i * 2 + 1],
      );
      dummy.rotation.y = -facing;
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      if (cheering) walk.setXY(i, t * 9 + p.phase, -1);
      else walk.setXY(i, t * p.speed * 4.6 + p.phase, p.range ? 0.55 : 0);
    });
    walk.needsUpdate = true;
    mesh.instanceMatrix.needsUpdate = true;
  });
  return (
    <instancedMesh
      ref={ref} args={[geometry, material, people.length]} frustumCulled={false} castShadow name="people"
    />
  );
}

/** Bins, newspaper boxes and cones, which fly when the car hits them. They don't slow it down. */
function Props({ kind, props, material, intruder }: {
  kind: Prop["kind"]; props: Prop[]; material: THREE.Material; intruder: Intruder;
}) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const items = useMemo(() => props.filter((p) => p.kind === kind), [props, kind]);
  const stand = (p: Prop): Placed => ({ at: [p.x, 0, p.z], size: [1, 1, 1], spin: p.spin, color: p.color });
  const state = useRef({
    round: 0,
    dummy: new THREE.Object3D(),
    flying: new Map<number, { x: number; y: number; z: number; vx: number; vy: number; vz: number; tilt: number; roll: number }>(),
  });
  useLayoutEffect(() => {
    if (ref.current) place(ref.current, items.map(stand));
  }, [items]);
  useFrame((_, delta) => {
    const mesh = ref.current;
    const car = intruder.current;
    if (!mesh || !car) return;
    const { flying, dummy } = state.current;
    if (state.current.round !== car.round) {
      // A new race: stand everything up again.
      state.current.round = car.round;
      flying.clear();
      place(mesh, items.map(stand));
    }
    const pace = Math.hypot(car.vx, car.vz);
    if (pace > 2) {
      items.forEach((p, i) => {
        if (flying.has(i) || Math.abs(p.x - car.x) > 2 || Math.hypot(p.x - car.x, p.z - car.z) > 2) return;
        const aside = (Math.random() - 0.5) * pace * 0.5;
        flying.set(i, {
          x: p.x, y: 0, z: p.z,
          vx: car.vx * 1.05 - (car.vz / pace) * aside, vy: 2 + pace * 0.13, vz: car.vz * 1.05 + (car.vx / pace) * aside,
          tilt: 0, roll: 5 + Math.random() * 9,
        });
      });
    }
    if (flying.size === 0) return;
    const dt = Math.min(delta, 0.1);
    for (const [i, f] of flying) {
      if (f.roll === 0) continue; // lying still
      f.vy -= 18 * dt;
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.z += f.vz * dt;
      f.tilt += f.roll * dt;
      if (f.y < 0) {
        f.y = 0;
        f.vy = Math.abs(f.vy) > 2 ? -f.vy * 0.35 : 0;
        f.vx *= 0.6;
        f.vz *= 0.6;
        f.roll *= 0.6;
        if (Math.hypot(f.vx, f.vz) < 0.6) {
          f.roll = 0;
          f.tilt = Math.PI / 2;
        }
      }
      dummy.position.set(f.x, f.y + 0.25 * Math.abs(Math.sin(f.tilt)), f.z);
      dummy.rotation.set(0, items[i].spin, f.tilt);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  });
  if (items.length === 0) return null;
  return (
    <instancedMesh
      ref={ref} args={[streetShape(kind), material, items.length]} frustumCulled={false} castShadow
      name={`props-${kind}`}
    />
  );
}

// ---------------------------------------------------------------- waterfront

function Water({ look }: { look: Look }) {
  const ref = useRef<THREE.Mesh>(null);
  const material = useMemo(() => waterMaterial(look), [look]);
  useFrame((_, delta) => {
    (ref.current!.material as THREE.ShaderMaterial).uniforms.time.value += delta;
  });
  return (
    <mesh ref={ref} position={[0, 0.07, SHORE_Z + 300]} rotation-x={-Math.PI / 2} material={material}>
      <planeGeometry args={[1600, 604]} />
    </mesh>
  );
}

function BigWheel({ look }: { look: Look }) {
  const ref = useRef<THREE.Group>(null);
  const { x, z, radius } = WHEEL;
  const height = radius + 4;
  const cabins = 16;
  useFrame((_, delta) => {
    const wheel = ref.current!;
    wheel.rotation.z += delta * 0.09;
    // The cabins hang level whichever way the wheel has turned.
    for (const part of wheel.children) if (part.name === "cabin") part.rotation.z = -wheel.rotation.z;
  });
  const shades = ["#ff3d6e", "#ffc22e", "#22c4ff", "#7be05a"];
  return (
    <group position={[x, 0, z]}>
      {[-1, 1].flatMap((side) => [-1, 1].map((lean) => (
        <mesh
          key={`${side} ${lean}`} position={[lean * 3.6, height / 2, side * 2.6]}
          rotation-z={Math.atan2(lean * 7.2, height)} castShadow
        >
          <boxGeometry args={[0.6, Math.hypot(height, 7.2), 0.6]} />
          <meshLambertMaterial color="#e8eaf0" />
        </mesh>
      )))}
      <group ref={ref} position={[0, height, 0]} name="big-wheel">
        {[-1.4, 1.4].map((at) => (
          <mesh key={at} position={[0, 0, at]} castShadow>
            <torusGeometry args={[radius, 0.22, 8, 64]} />
            <meshBasicMaterial color={look.day ? new THREE.Color("#d8365f") : glow("#ff2f7d", 1.8)} />
          </mesh>
        ))}
        {Array.from({ length: cabins / 2 }, (_, i) => (
          <mesh key={i} rotation-z={(i / cabins) * 2 * Math.PI}>
            <boxGeometry args={[radius * 2, 0.16, 0.16]} />
            <meshBasicMaterial color={look.day ? new THREE.Color("#c9ced8") : glow("#12d8ff", 0.9)} />
          </mesh>
        ))}
        {Array.from({ length: cabins }, (_, i) => {
          const a = (i / cabins) * Math.PI * 2;
          return (
            <group key={i} name="cabin" position={[Math.cos(a) * radius, Math.sin(a) * radius, 0]}>
              <mesh position={[0, -1.1, 0]} castShadow>
                <boxGeometry args={[1.7, 1.6, 2]} />
                <meshLambertMaterial
                  color={shades[i % 4]} emissive={shades[i % 4]} emissiveIntensity={look.day ? 0.05 : 0.7}
                />
              </mesh>
            </group>
          );
        })}
      </group>
    </group>
  );
}

function Ship({ look }: { look: Look }) {
  const { x, z, length, width, deck } = SHIP;
  const hull = useMemo(() => {
    const half = length / 2;
    const outline = new THREE.Shape([
      [-half, -width / 2], [half - 22, -width / 2], [half + 6, 0], [half - 22, width / 2], [-half, width / 2],
    ].map(([px, pz]) => new THREE.Vector2(px, pz)));
    return new THREE.ExtrudeGeometry(outline, { depth: 1, bevelEnabled: false }).rotateX(Math.PI / 2);
  }, [length, width]);
  return (
    <group position={[x, 0, z]}>
      {([["#8f1d1d", 2.4, 2.4], [look.day ? "#23364f" : "#1a2238", deck, deck - 2.4]] as const).map(([color, top, tall]) => (
        <mesh key={color} geometry={hull} position={[0, top, 0]} scale={[1, tall, 1]} castShadow>
          <meshLambertMaterial color={color} />
        </mesh>
      ))}
      <mesh position={[8 - length / 2, deck + 9, 0]} castShadow>
        <boxGeometry args={[11, 18, width - 3]} />
        <meshLambertMaterial color="#e9ebee" />
      </mesh>
      {[4, 8, 12, 16].map((y) => (
        <mesh key={y} position={[8 - length / 2, deck + y, 0]}>
          <boxGeometry args={[11.1, 1, width - 4]} />
          <meshBasicMaterial color={look.day ? new THREE.Color("#27303c") : glow("#ffd79a", 1.2)} />
        </mesh>
      ))}
    </group>
  );
}

// ---------------------------------------------------------------- Las Vegas

// The Sphere's screen: LEDs showing a giant eye, a smiley and rainbow waves in turn. The eye and
// the face look west, at the Strip.
function sphereMaterial(look: Look) {
  return new THREE.ShaderMaterial({
    uniforms: {
      time: { value: 0 },
      strength: { value: look.day ? 1.25 : 1.7 },
      fogColor: { value: new THREE.Color(look.fog) },
      fogNear: { value: look.near },
      fogFar: { value: look.far },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      varying float vDepth;
      void main() {
        vDir = normalize(position);
        vec4 view = modelViewMatrix * vec4(position, 1.0);
        vDepth = -view.z;
        gl_Position = projectionMatrix * view;
      }`,
    fragmentShader: /* glsl */ `
      uniform float time;
      uniform float strength;
      uniform vec3 fogColor;
      uniform float fogNear;
      uniform float fogFar;
      varying vec3 vDir;
      varying float vDepth;
      const float TAU = 6.2831853;
      vec3 hue(float h) {
        return clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
      }
      void main() {
        vec3 d = normalize(vDir);
        // Where on the face that looks at the Strip: across, up, and how far round from its middle
        vec3 axis = normalize(vec3(-1.0, 0.1, 0.0));
        vec3 up = normalize(cross(cross(axis, vec3(0.0, 1.0, 0.0)), axis));
        vec3 side = cross(up, axis);
        vec2 p = vec2(dot(d, side), dot(d, up));
        float front = dot(d, axis);
        float around = acos(clamp(front, -1.0, 1.0));

        // A giant eye that looks about
        vec2 look = vec2(sin(time * 0.7) * 0.12, sin(time * 0.43) * 0.05);
        float fromIris = length(p - look);
        float spokes = 0.5 + 0.5 * sin(atan(p.y - look.y, p.x - look.x) * 38.0);
        vec3 iris = mix(vec3(0.05, 0.35, 0.75), vec3(0.25, 0.85, 0.7), spokes) * (1.25 - fromIris * 1.6);
        vec3 eye = vec3(0.92, 0.9, 0.86) * (0.75 + 0.25 * front);
        eye = mix(eye, iris, smoothstep(0.37, 0.35, fromIris) * step(0.0, front));
        eye = mix(eye, vec3(0.01), smoothstep(0.15, 0.13, fromIris) * step(0.0, front));
        eye += vec3(1.0) * smoothstep(0.05, 0.03, length(p - look - vec2(-0.07, 0.08))) * step(0.0, front);
        // Now and then the lids close from above and below.
        float blink = smoothstep(0.97, 1.0, sin(time * 0.9));
        float lid = step((1.0 - blink) * 0.62, abs(p.y)) * step(0.01, blink) * step(0.0, front);
        eye = mix(eye, vec3(0.62, 0.38, 0.3), lid);

        // A smiley face
        vec3 face = vec3(1.0, 0.76, 0.08) * (0.7 + 0.3 * max(front, 0.0));
        float eyes = min(length(p - vec2(-0.2, 0.2)), length(p - vec2(0.2, 0.2)));
        float smile = abs(length(p - vec2(0.0, 0.12)) - 0.42);
        float mouth = smoothstep(0.045, 0.03, smile) * step(p.y, -0.02);
        face = mix(face, vec3(0.2, 0.08, 0.02), max(smoothstep(0.085, 0.07, eyes), mouth) * step(0.0, front));

        // Rainbow waves
        float h = d.y * 0.8 + atan(d.z, -d.x) / TAU * 2.0 - time * 0.06 + 0.1 * sin(d.y * 9.0 + time);
        vec3 waves = hue(fract(h)) * (0.85 + 0.15 * sin(around * 30.0 - time * 3.0));

        // Each lasts 12 seconds, then fades into the next.
        float scene = mod(time / 12.0, 3.0);
        float blend = smoothstep(0.85, 1.0, fract(scene));
        vec3 shows[3] = vec3[3](eye, face, waves);
        int now = int(floor(scene));
        vec3 color = mix(shows[now], shows[(now + 1) % 3], blend);

        // One dot per LED, which blur together further away
        vec2 grid = vec2(atan(d.z, -d.x) / TAU * 420.0, acos(clamp(d.y, -1.0, 1.0)) / 3.14159265 * 210.0);
        vec2 px = fwidth(grid);
        float led = 1.0 - smoothstep(0.3, 0.46, length(fract(grid) - 0.5));
        float far = smoothstep(0.3, 1.0, max(px.x, px.y));
        color *= mix(led, 0.85, far) * strength + 0.04;
        color = mix(color, fogColor, smoothstep(fogNear, fogFar, vDepth));
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

function Sphere({ look }: { look: Look }) {
  const { x, z, radius } = VEGAS.sphere;
  const ref = useRef<THREE.Mesh>(null);
  const material = useMemo(() => sphereMaterial(look), [look]);
  useEffect(() => () => material.dispose(), [material]);
  useFrame((_, delta) => {
    (ref.current!.material as THREE.ShaderMaterial).uniforms.time.value += delta;
  });
  return (
    <group position={[x, 0, z]}>
      <mesh ref={ref} position={[0, radius * 0.9, 0]} material={material} castShadow>
        <sphereGeometry args={[radius, 96, 64]} />
      </mesh>
      <mesh position={[0, 1.5, 0]} receiveShadow>
        <cylinderGeometry args={[radius * 0.62, radius * 0.7, 3, 48]} />
        <meshLambertMaterial color={look.day ? "#3c3f48" : "#191b26"} />
      </mesh>
    </group>
  );
}

/** The High Roller: a white wheel of glass pods, its rim lit in colours that change at night. */
function HighRoller({ look }: { look: Look }) {
  const { x, z, radius } = VEGAS.wheel;
  const hub = radius + 7;
  const pods = 28;
  const ref = useRef<THREE.Group>(null);
  const rimRef = useRef<THREE.MeshBasicMaterial>(null);
  useFrame(({ clock }, delta) => {
    ref.current!.rotation.z += delta * 0.03;
    if (!look.day) rimRef.current!.color.setHSL((clock.elapsedTime * 0.04) % 1, 0.9, 0.55).multiplyScalar(2.2);
  });
  return (
    <group position={[x, 0, z]}>
      {/* Two legs leaning in from one side, the way the real one stands */}
      {[-1, 1].map((side) => (
        <mesh key={side} position={[side * 4, hub / 2, -6]} rotation={[0.22, 0, side * 0.12]} castShadow>
          <cylinderGeometry args={[0.9, 1.4, hub * 1.06, 10]} />
          <meshLambertMaterial color="#eef0f4" />
        </mesh>
      ))}
      <group ref={ref} position={[0, hub, 0]} name="high-roller">
        <mesh rotation-x={Math.PI / 2}>
          <cylinderGeometry args={[2.6, 2.6, 3.6, 20]} />
          <meshLambertMaterial color="#d9dde4" />
        </mesh>
        <mesh>
          <torusGeometry args={[radius, 0.7, 10, 120]} />
          <meshBasicMaterial ref={rimRef} color={look.day ? "#f4f5f8" : "#ff2f7d"} />
        </mesh>
        {Array.from({ length: pods / 2 }, (_, i) => (
          <mesh key={i} rotation-z={(i / (pods / 2)) * Math.PI}>
            <boxGeometry args={[radius * 2, 0.22, 0.22]} />
            <meshLambertMaterial color="#c9ced8" />
          </mesh>
        ))}
        {Array.from({ length: pods }, (_, i) => {
          const a = (i / pods) * Math.PI * 2;
          return (
            <mesh key={i} position={[Math.cos(a) * (radius + 2.4), Math.sin(a) * (radius + 2.4), 0]} castShadow>
              <sphereGeometry args={[2.1, 16, 12]} />
              <meshStandardMaterial
                color={look.day ? "#9fc4dc" : "#2a1d4a"} emissive={look.day ? "#000000" : "#b45cff"}
                emissiveIntensity={look.day ? 0 : 0.9} metalness={0.3} roughness={0.15}
              />
            </mesh>
          );
        })}
      </group>
    </group>
  );
}

/** The Venetian's red brick bell tower, with its green roof and a gold angel on top. */
function Campanile({ look }: { look: Look }) {
  const { x, z } = VEGAS.campanile;
  const lit = look.day ? 0 : 0.35;
  return (
    <group position={[x, 0, z]}>
      <mesh position={[0, 26, 0]} castShadow>
        <boxGeometry args={[6, 52, 6]} />
        <meshLambertMaterial color="#b5523b" emissive="#ff8a50" emissiveIntensity={lit} />
      </mesh>
      <mesh position={[0, 55.5, 0]} castShadow>
        <boxGeometry args={[7, 7, 7]} />
        <meshLambertMaterial color="#f0e3c4" emissive="#ffd9a0" emissiveIntensity={lit} />
      </mesh>
      {/* The belfry's openings, one through each pair of sides */}
      {[0, Math.PI / 2].map((spin) => (
        <mesh key={spin} position={[0, 55.6, 0]} rotation-y={spin}>
          <boxGeometry args={[7.2, 4.2, 2.6]} />
          <meshBasicMaterial color={look.day ? "#2b2420" : glow("#ffb45a", 1.2)} />
        </mesh>
      ))}
      <mesh position={[0, 64.5, 0]} rotation-y={Math.PI / 4} castShadow>
        <coneGeometry args={[5, 11, 4]} />
        <meshLambertMaterial color="#3f8a64" flatShading />
      </mesh>
      <mesh position={[0, 71, 0]}>
        <octahedronGeometry args={[0.9]} />
        <meshStandardMaterial color="#e8c34a" metalness={1} roughness={0.25} emissive="#e8c34a" emissiveIntensity={lit} />
      </mesh>
    </group>
  );
}

/** Caesars Palace's columns along the Strip, and the fountain pool behind them. */
function Colonnade({ look }: { look: Look }) {
  const { x, from, to } = VEGAS.colonnade;
  const { pool } = VEGAS;
  const length = to - from;
  const columns = useMemo<Placed[]>(
    () => Array.from({ length: Math.floor(length / 5) + 1 }, (_, i) => ({ at: [x, 6, from + i * 5], size: [1, 1, 1] })),
    [x, from, length],
  );
  const jets = useMemo<Placed[]>(
    () => Array.from({ length: 8 }, (_, i) => ({
      at: [pool.x + (i % 2 ? 5 : -5), 3.2, pool.z - pool.d / 2 + 6 + (i * (pool.d - 12)) / 7], size: [1, 1, 1],
    })),
    [pool],
  );
  const stone = (
    <meshLambertMaterial color="#f4efe2" emissive="#ffcf8a" emissiveIntensity={look.day ? 0 : 0.3} />
  );
  return (
    <>
      <Instances items={columns} shadow>
        <cylinderGeometry args={[0.75, 0.9, 12, 12]} />
        {stone}
      </Instances>
      <mesh position={[x, 12.9, (from + to) / 2]} castShadow>
        <boxGeometry args={[3.2, 1.8, length + 3]} />
        {stone}
      </mesh>
      <mesh position={[x, 14.3, (from + to) / 2]} castShadow>
        <boxGeometry args={[4, 1, length + 5]} />
        {stone}
      </mesh>
      <mesh position={[pool.x, 0.09, pool.z]} rotation-x={-Math.PI / 2}>
        <planeGeometry args={[pool.w, pool.d]} />
        <meshBasicMaterial color={look.day ? "#4fc0e0" : glow("#1f8fd0", 1.1)} />
      </mesh>
      <Instances items={jets}>
        <coneGeometry args={[0.6, 6.4, 10, 1, true]} />
        <meshBasicMaterial
          color={look.day ? "#ffffff" : glow("#bfe8ff", 1.6)} transparent opacity={0.75} depthWrite={false}
        />
      </Instances>
    </>
  );
}

// A hotel's name in lights
function nameTexture(text: string) {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 112;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#14080c";
  ctx.fillRect(0, 0, 1024, 112);
  ctx.font = "700 84px Georgia, 'Times New Roman', serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.shadowColor = "#ffb347";
  ctx.shadowBlur = 18;
  ctx.fillStyle = "#ffe7b0";
  ctx.fillText(text, 512, 60);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function NameSign({ sign, daytime }: { sign: (typeof VEGAS.signs)[number]; daytime: boolean }) {
  const texture = useMemo(() => nameTexture(sign.text), [sign.text]);
  useEffect(() => () => texture.dispose(), [texture]);
  const { width } = sign;
  const height = (width * 112) / 1024;
  return (
    <group position={[sign.x, sign.y, sign.z]} rotation-y={Math.atan2(sign.nx, sign.nz)}>
      <mesh>
        <planeGeometry args={[width, height]} />
        <meshBasicMaterial map={texture} color={daytime ? [1, 1, 1] : [1.6, 1.6, 1.6]} />
      </mesh>
      {/* Its back, so it looks solid from behind */}
      <mesh position={[0, 0, -0.32]}>
        <boxGeometry args={[width + 0.4, height + 0.4, 0.6]} />
        <meshLambertMaterial color="#2a1f1c" />
      </mesh>
    </group>
  );
}

function Vegas({ look, hotels, material }: { look: Look; hotels: Placed[]; material: THREE.Material }) {
  return (
    <>
      <Instances items={hotels} shadow>
        <boxGeometry />
        <primitive object={material} attach="material" />
      </Instances>
      <Sphere look={look} />
      <HighRoller look={look} />
      <Campanile look={look} />
      <Colonnade look={look} />
      {VEGAS.signs.map((sign) => <NameSign key={sign.text} sign={sign} daytime={look.day} />)}
    </>
  );
}

// The desert mountains round the valley, on the horizon. The same every visit.
const PEAKS: Placed[] = (() => {
  let seed = 5;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: 54 }, (_, i) => {
    const a = (i / 54) * Math.PI * 2 + random() * 0.08;
    const reach = 400 + random() * 60;
    const wide = 55 + random() * 60;
    return {
      at: [Math.cos(a) * reach, 0, Math.sin(a) * reach],
      size: [wide, 40 + random() * 90, wide * (0.6 + random() * 0.5)],
      spin: random() * Math.PI,
    };
  });
})();

function Mountains({ look }: { look: Look }) {
  // Hazy with distance by day, a dark ridge against the sky at night
  const color = useMemo(
    () => (look.day ? new THREE.Color("#a27f5e").lerp(new THREE.Color(look.fog), 0.45) : new THREE.Color("#0e0d1d")),
    [look],
  );
  return (
    <Instances items={PEAKS}>
      <coneGeometry args={[1, 1, 5]} />
      <meshLambertMaterial color={color} flatShading fog={false} />
    </Instances>
  );
}

// ---------------------------------------------------------------- the whole city

export function City({ circuit, daytime, spot, intruder }: {
  circuit: Circuit; daytime: boolean; spot: THREE.Texture; intruder: Intruder;
}) {
  const look = lookFor(daytime);
  const { city, streets, waterfront, hotels, trees, props, people, lamps, chevrons, road } = worldFor(circuit);
  const flat = useMemo(() => new THREE.PlaneGeometry().rotateX(-Math.PI / 2), []);
  const wedge = useMemo(() => {
    // An awning from the side, sloping down towards +X
    const side = new THREE.Shape([[-0.5, 0.5], [-0.5, 0.38], [0.5, -0.5], [0.5, -0.26]].map(([x, y]) => new THREE.Vector2(x, y)));
    return new THREE.ExtrudeGeometry(side, { depth: 1, bevelEnabled: false }).translate(0, 0, -0.5);
  }, []);
  const boards = useMemo(() => boardGeometry(city.boards), [city]);
  const sheet = useMemo(() => signSheet(), []);
  const ribs = useMemo(() => ribTexture(), []);
  const banner = useMemo(() => bannerTexture(circuit.name.toUpperCase()), [circuit]);
  const buildings = useMemo(() => buildingMaterial(look, circuit.district), [look, circuit]);
  const street = useMemo(() => streetMaterial(look), [look]);
  const tarmac = useMemo(() => roadMaterial(look.asphalt), [look]);
  const sideTarmac = useMemo(() => roadMaterial(look.street), [look]);
  const walking = useMemo(() => streetMaterial(look, true), [look]);
  const [line] = circuit.track;
  const [ahead] = circuit.tangents;
  const waterside = hasWater(circuit.district);
  const bright = (strength: number): [number, number, number] => [strength, strength, strength];

  return (
    <>
      <mesh geometry={road.asphalt} material={tarmac} receiveShadow />
      <mesh geometry={road.markings} receiveShadow>
        <meshLambertMaterial vertexColors />
      </mesh>
      {/* Unlit at night, so the curbs stay red and white. */}
      <mesh geometry={road.curbs} receiveShadow>
        {daytime ? <meshLambertMaterial vertexColors side={THREE.DoubleSide} /> : <meshBasicMaterial vertexColors side={THREE.DoubleSide} />}
      </mesh>
      <mesh geometry={road.neon}>
        <meshBasicMaterial vertexColors color={bright(look.neon)} side={THREE.DoubleSide} />
      </mesh>
      <Instances items={chevrons}>
        <boxGeometry />
        <meshBasicMaterial color={glow(PAD.color, daytime ? 1 : 1.6)} />
      </Instances>

      <Instances items={streets.sidewalks} shadow="receive">
        <primitive object={flat} attach="geometry" />
        <meshLambertMaterial color={look.kerb} />
      </Instances>
      <Instances items={streets.asphalt} shadow="receive">
        <primitive object={flat} attach="geometry" />
        <primitive object={sideTarmac} attach="material" />
      </Instances>
      <Instances items={streets.lines} shadow="receive">
        <primitive object={flat} attach="geometry" />
        <meshLambertMaterial color="#d8a526" />
      </Instances>
      <Shapes shape="barrier" items={streets.barriers} material={street} />
      <Traffic streets={streets} material={street} />
      <People people={people} material={walking} intruder={intruder} />
      {(["bin", "newsBox", "cone"] as const).map((kind) => (
        <Props key={kind} kind={kind} props={props} material={street} intruder={intruder} />
      ))}
      <Shapes shape={circuit.district === "beach" || circuit.district === "vegas" ? "palm" : "tree"} items={trees} material={street} />

      <Instances items={city.blocks} shadow>
        <boxGeometry />
        <primitive object={buildings} attach="material" />
      </Instances>
      <mesh geometry={boards}>
        <meshBasicMaterial map={sheet} color={bright(daytime ? 0.92 : 1.25)} />
      </mesh>
      <Instances items={city.awnings} shadow>
        <primitive object={wedge} attach="geometry" />
        <meshLambertMaterial side={THREE.DoubleSide} />
      </Instances>
      <Instances items={city.roofs} shadow>
        <boxGeometry />
        <meshLambertMaterial color={daytime ? "#8b8f96" : "#2b2f42"} />
      </Instances>
      <Instances items={city.signs}>
        <boxGeometry />
        <meshBasicMaterial color={bright(daytime ? 0.55 : 1)} />
      </Instances>
      <Instances items={city.tanks} shadow>
        <cylinderGeometry args={[1.7, 1.7, 3.4, 8]} />
        <meshLambertMaterial color={daytime ? "#8a6248" : "#5a3d33"} flatShading />
      </Instances>
      <Instances items={city.tankRoofs} shadow>
        <coneGeometry args={[2, 1.4, 8]} />
        <meshLambertMaterial color={daytime ? "#5d4a44" : "#3b2c33"} flatShading />
      </Instances>
      <mesh position={city.spire.at} scale={city.spire.size}>
        <cylinderGeometry args={[0.2, 1, 1, 6]} />
        <meshBasicMaterial color={daytime ? "#c3c9d2" : city.spire.color} />
      </mesh>

      <Instances items={lamps.posts} shadow>
        <boxGeometry />
        <meshLambertMaterial color="#3a3f5c" />
      </Instances>
      <Instances items={lamps.arms} shadow>
        <boxGeometry />
        <meshLambertMaterial color="#3a3f5c" />
      </Instances>
      <Instances items={lamps.heads}>
        <boxGeometry />
        <meshBasicMaterial color={bright(daytime ? 0.4 : 1)} />
      </Instances>
      {!daytime && (
        <Instances items={lamps.pools}>
          <primitive object={flat} attach="geometry" />
          <meshBasicMaterial
            map={spot} color="#ffa95a" transparent opacity={0.4}
            blending={THREE.AdditiveBlending} depthWrite={false}
          />
        </Instances>
      )}

      {waterside && <Water look={look} />}
      {circuit.district === "beach" && (
        <>
          <mesh position={[0, 0.025, 234]} rotation-x={-Math.PI / 2} receiveShadow>
            <planeGeometry args={[1600, 44]} />
            <meshLambertMaterial color={daytime ? "#e6cf9c" : "#4a4658"} />
          </mesh>
          <Shapes shape="umbrella" items={waterfront.umbrellas} material={street} />
          <BigWheel look={look} />
        </>
      )}
      {circuit.district === "vegas" && <Vegas look={look} hotels={hotels} material={buildings} />}
      {circuit.district === "harbour" && (
        <>
          <Shapes shape="crane" items={waterfront.cranes} material={street} />
          <Instances items={waterfront.containers} shadow>
            <boxGeometry />
            <meshLambertMaterial map={ribs} />
          </Instances>
          <Ship look={look} />
        </>
      )}

      {/* Start gantry */}
      <group position={line} rotation-y={-Math.atan2(ahead.z, ahead.x)}>
        {[-1, 1].map((side) => (
          <mesh key={side} position={[0, 4, side * POST_OFFSET]} castShadow>
            <boxGeometry args={[0.45, 8, 0.45]} />
            <meshBasicMaterial color={glow("#ff2f7d", daytime ? 0.9 : 1.8)} />
          </mesh>
        ))}
        <mesh position={[0, 7.4, 0]} castShadow>
          <boxGeometry args={[0.4, 1.7, POST_OFFSET * 2]} />
          <meshLambertMaterial color="#0b0d1c" />
        </mesh>
        <mesh position={[-0.22, 7.4, 0]} rotation-y={-Math.PI / 2}>
          <planeGeometry args={[POST_OFFSET * 2 - 0.5, 1.6]} />
          <meshBasicMaterial map={banner} />
        </mesh>
      </group>
    </>
  );
}
