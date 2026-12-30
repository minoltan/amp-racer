"use client";

import {
  Suspense, useEffect, useMemo, useRef, useState,
  type ReactNode, type RefObject,
} from "react";
import { useSearchParams } from "next/navigation";
import { Canvas, useFrame } from "@react-three/fiber";
import { PerformanceMonitor } from "@react-three/drei";
import { Bloom, EffectComposer, Vignette } from "@react-three/postprocessing";
import * as THREE from "three";
import {
  CIRCUITS, SAMPLES, beside, findCircuit, hasWater, nearestOnTrack, type Circuit, type CircuitId,
} from "@/lib/circuits";
import type { Moment } from "@/lib/commentary";
import { WHEEL_RADIUS } from "@/lib/car-shapes";
import { chooseDaytime, useDaytime } from "@/lib/daytime";
import { MODELS, PAINTS, useCarChoice, type CarChoice } from "@/lib/garage";
import { finishedPath, ghostAt, newRecording, recordFrame, type Ghost } from "@/lib/ghosts";
import { formatTime, loadBestLap, saveLap } from "@/lib/lap-times";
import type { Race, Racer, Rival } from "@/lib/race";
import { CURB_W, LIMIT_X, LIMIT_Z, PAD, ROAD_W, glow, worldFor, type World } from "@/lib/world";
import { AuthCard, buttonStyle, panelStyle } from "./auth-ui";
import { Car, GarageDialog } from "./car";
import { Backdrop, City, lookFor, spotTexture, type Intruder } from "./city";
import { Subtitles, useCommentary } from "./commentary";
import {
  GroupsDialog, InviteDialog, invitedTo, useGroups, useInvite, type Groups,
} from "./groups";
import { LeaderboardPanel, useLeaderboard } from "./leaderboard";
import { CarMarks, MapDialog, MapMarks, Outline } from "./maps";
import {
  FindRaceDialog, RaceDialog, RivalCar, StandingsPanel, fitTag, tagTexture, useRace,
} from "./race-room";
import { SignInDialog, usePlayer } from "./sign-in";

// Units are metres and seconds. The ground is the XZ plane, and a heading of 0
// points along +X; turning right increases it.
const GATES = 16; // sections that must all be driven, in order, for a lap to count

const PHYSICS = {
  step: 1 / 120, // longest physics step
  acceleration: 17,
  braking: 36,
  reverse: 9,
  maxReverse: 9,
  roadDrag: 0.36, // top speed is about acceleration / drag
  sidewalkDrag: 1.1,
  grip: 7, // how fast sideways sliding dies away
  maxTurn: 1.9, // radians per second
  cornering: 37, // at speed, turn rate is limited to this / speed
};

const DRIFT = {
  minSpeed: 9,
  grip: 1.5,
  turn: 1.55, // multiplies the turn rate
  slip: 4, // sideways speed that counts as really sliding, and charges the boost
  minCharge: 0.35, // seconds of sliding before a release gives a boost
  boostAcceleration: 30,
  boostTime: (charge: number) => Math.min(1.3, 0.45 + charge * 0.45),
};

const START_INDEX = SAMPLES - 10; // the car waits just behind the line
const CAR_RADIUS = 1.5;

// ---------------------------------------------------------------- ghosts

const GHOST_LINGER = 1.5; // seconds a ghost stays at the line after its lap

// The time in the lap that the ghosts are replaying, or null to hide them.
type GhostClock = RefObject<number | null>;

const GHOST_NEAR = 4.5; // metres from the camera inside which a ghost is hidden, so it never blocks the view

// Laps don't record the car, so each player's ghost gets one from their name: always the same one.
function ghostCar(player: string): CarChoice {
  let hash = 0;
  for (const char of player) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return { model: MODELS[hash % MODELS.length].id, paint: PAINTS[(hash >>> 8) % PAINTS.length].id };
}

function GhostCar({ ghost, clockRef, daytime, spot }: {
  ghost: Ghost;
  clockRef: GhostClock;
  daytime: boolean;
  spot: THREE.Texture;
}) {
  const carRef = useRef<THREE.Group>(null);
  const tailRef = useRef<THREE.MeshBasicMaterial>(null);
  const flameRef = useRef<THREE.Group>(null);
  const underglowRef = useRef<THREE.MeshBasicMaterial>(null);
  const tagRef = useRef<THREE.Sprite>(null);
  const choice = useMemo(() => ghostCar(ghost.player), [ghost.player]);
  const tag = useMemo(() => tagTexture(ghost.player, ["rgba(20, 8, 42, 0.85)", "#a855f7", "#f0e4ff"]), [ghost.player]);
  useEffect(() => () => tag.dispose(), [tag]);
  // A purple glow underneath, so it still reads as a ghost
  useEffect(() => void underglowRef.current?.color.set("#a855f7"), []);

  useFrame(({ camera }, delta) => {
    const car = carRef.current!;
    const label = tagRef.current!;
    const time = clockRef.current;
    car.visible = label.visible = time !== null && time <= ghost.seconds + GHOST_LINGER;
    if (time === null || !car.visible) return;
    const { x, z, heading, speed } = ghostAt(ghost, time);
    car.position.set(x, 0.05, z);
    car.rotation.y = -heading;
    label.position.set(x, 0, z);
    const distance = camera.position.distanceTo(car.position);
    car.visible = distance > GHOST_NEAR;
    fitTag(label, distance, THREE.MathUtils.clamp((distance - 3) / 4, 0, 1));
    if (!car.visible) return;

    // Steer into the turn, and brake where the lap slowed down.
    const ahead = ghostAt(ghost, time + 0.2);
    const turning = Math.atan2(Math.sin(ahead.heading - heading), Math.cos(ahead.heading - heading)) / 0.2;
    const steer = THREE.MathUtils.clamp(turning * 0.35, -0.42, 0.42);
    const braking = time < ghost.seconds && ahead.speed < speed - 1.5;
    const dt = Math.min(delta, 0.1);
    for (const part of car.children) {
      if (part.name !== "steer" && part.name !== "wheel") continue;
      if (part.name === "steer") part.rotation.y = -steer;
      part.children[0].rotation.z -= (speed * dt) / WHEEL_RADIUS;
    }
    tailRef.current!.color.set("#ff1428").multiplyScalar(braking ? 4.5 : 1.5);
  });

  return (
    <group name="ghost">
      <Car
        choice={choice} daytime={daytime} carRef={carRef} tailRef={tailRef} flameRef={flameRef}
        underglowRef={underglowRef} spot={spot} rival
      />
      <sprite ref={tagRef} visible={false}>
        <spriteMaterial map={tag} transparent depthWrite={false} fog={false} />
      </sprite>
    </group>
  );
}

function Ghosts({ ghosts, clockRef, daytime, spot }: {
  ghosts: Ghost[]; clockRef: GhostClock; daytime: boolean; spot: THREE.Texture;
}) {
  return ghosts.map((ghost) => (
    <GhostCar key={ghost.key} ghost={ghost} clockRef={clockRef} daytime={daytime} spot={spot} />
  ));
}

// ---------------------------------------------------------------- sound

// All synthesised: an engine note, tyre noise and a boost whoosh.
function createSound() {
  const ctx = new AudioContext();
  const master = ctx.createGain();
  master.gain.value = 0;
  master.connect(ctx.destination);

  const tone = ctx.createBiquadFilter();
  tone.type = "lowpass";
  const engineGain = ctx.createGain();
  engineGain.gain.value = 0;
  tone.connect(engineGain).connect(master);
  const oscillators = [1, 0.5].map((ratio, i) => {
    const osc = ctx.createOscillator();
    osc.type = i ? "square" : "sawtooth";
    osc.connect(tone);
    osc.start();
    return { osc, ratio };
  });

  const buffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  const noise = ctx.createBufferSource();
  noise.buffer = buffer;
  noise.loop = true;
  noise.start();
  const noiseThrough = (type: BiquadFilterType, frequency: number, q: number) => {
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;
    filter.Q.value = q;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    noise.connect(filter).connect(gain).connect(master);
    return gain.gain;
  };
  const tyres = noiseThrough("bandpass", 1500, 3);
  const whoosh = noiseThrough("lowpass", 700, 0.7);

  const ease = (param: AudioParam, value: number) =>
    param.setTargetAtTime(value, ctx.currentTime, 0.05);

  return {
    update(speed: number, throttle: boolean, slide: number, boosting: boolean) {
      // Pitch climbs through five pretend gears.
      const pace = Math.abs(speed) / 11;
      const gear = Math.min(4, Math.floor(pace));
      const pitch = 70 + gear * 12 + (pace - gear) * 75;
      for (const { osc, ratio } of oscillators) ease(osc.frequency, pitch * ratio);
      ease(tone.frequency, throttle ? 900 : 420);
      ease(engineGain.gain, throttle ? 0.16 : 0.09);
      ease(tyres, Math.min(0.3, slide * 0.025));
      ease(whoosh, boosting ? 0.7 : 0);
    },
    setMuted: (muted: boolean) => ease(master.gain, muted ? 0 : 0.5),
    setPaused: (paused: boolean) => void (paused ? ctx.suspend() : ctx.resume()),
    close: () => void ctx.close(),
  };
}

// ---------------------------------------------------------------- game

// In a race with others, the cars line up side by side: lane is metres to the right of the middle.
function newGame(circuit: Circuit, lane = 0) {
  const { tangents } = circuit;
  const p = beside(circuit, START_INDEX, lane);
  const t = tangents[START_INDEX];
  const heading = Math.atan2(t.z, t.x);
  return {
    x: p.x, z: p.z, heading,
    vx: 0, vz: 0,
    speed: 0, // forward part of the velocity
    slide: 0, // sideways part
    steer: 0, // -1 left to 1 right, smoothed
    drifting: false,
    charge: 0, // seconds spent sliding in this drift
    boost: 0, // seconds of boost left
    pitch: 0,
    cameraHeading: heading,
    cameraKick: 0,
    lapTime: null as number | null, // null until the car first crosses the line
    raceTime: 0,
    lap: 1,
    finished: false,
    gate: 0,
    trackIndex: START_INDEX,
    recording: newRecording(),
    // What the commentators have already been told
    told: { boosting: false, drifting: false },
  };
}
type GameState = ReturnType<typeof newGame>;
type Controls = { throttle: boolean; brake: boolean; drift: boolean; turn: number };

// Pushes the car out of something solid and cancels the speed going in.
function bump(g: GameState, nx: number, nz: number, depth: number) {
  g.x += nx * depth;
  g.z += nz * depth;
  const into = g.vx * nx + g.vz * nz;
  if (into < 0) {
    g.vx -= 1.25 * into * nx;
    g.vz -= 1.25 * into * nz;
  }
}

function collide(g: GameState, world: World) {
  for (const p of world.posts) {
    const dx = g.x - p.x;
    const dz = g.z - p.z;
    const gap = Math.hypot(dx, dz);
    if (gap < CAR_RADIUS && gap > 0) bump(g, dx / gap, dz / gap, CAR_RADIUS - gap);
  }
  for (const b of world.walls) {
    const dx = g.x - b.x;
    const dz = g.z - b.z;
    const overX = b.hw + CAR_RADIUS - Math.abs(dx);
    const overZ = b.hd + CAR_RADIUS - Math.abs(dz);
    if (overX <= 0 || overZ <= 0) continue;
    if (overX < overZ) bump(g, Math.sign(dx) || 1, 0, overX);
    else bump(g, 0, Math.sign(dz) || 1, overZ);
  }
  const overX = Math.abs(g.x) - LIMIT_X;
  const overZ = Math.abs(g.z) - LIMIT_Z;
  if (overX > 0) bump(g, -Math.sign(g.x), 0, overX);
  if (overZ > 0) bump(g, 0, -Math.sign(g.z), overZ);
}

// The other players' cars, each as two circles like this one. Every player's own game moves only
// their own car, so each takes half of the knock.
function collideWithCars(g: GameState, rivals: Iterable<Rival>) {
  for (const { shown, vx, vz } of rivals) {
    if (!shown || Math.hypot(g.x - shown.x, g.z - shown.z) > 5) continue;
    for (const mine of [-1.2, 1.2]) {
      for (const theirs of [-1.2, 1.2]) {
        const dx = g.x + Math.cos(g.heading) * mine - shown.x - Math.cos(shown.heading) * theirs;
        const dz = g.z + Math.sin(g.heading) * mine - shown.z - Math.sin(shown.heading) * theirs;
        const gap = Math.hypot(dx, dz);
        if (gap >= 2 || gap === 0) continue;
        const nx = dx / gap;
        const nz = dz / gap;
        g.x += (nx * (2 - gap)) / 2;
        g.z += (nz * (2 - gap)) / 2;
        const into = (g.vx - vx) * nx + (g.vz - vz) * nz;
        if (into < 0) {
          g.vx -= 0.65 * into * nx;
          g.vz -= 0.65 * into * nz;
        }
      }
    }
  }
}

// Puts a stuck car back in the middle of the road, where it last was on it.
function backOnTrack(g: GameState, { track, tangents }: Circuit) {
  const t = tangents[g.trackIndex];
  g.x = track[g.trackIndex].x;
  g.z = track[g.trackIndex].z;
  g.heading = g.cameraHeading = Math.atan2(t.z, t.x);
  g.vx = g.vz = g.speed = g.slide = g.boost = g.charge = 0;
}

// Moves the car by dt. Returns true when it crosses the start line going forward.
function stepCar(g: GameState, circuit: Circuit, input: Controls, dt: number) {
  const { index, distance } = nearestOnTrack(circuit, g.x, g.z);
  const onTrack = distance < ROAD_W / 2 + CURB_W;

  const cos = Math.cos(g.heading);
  const sin = Math.sin(g.heading);
  let forward = g.vx * cos + g.vz * sin;
  let sideways = -g.vx * sin + g.vz * cos;

  // Holding SPACE while sliding charges a boost, and letting go fires it.
  const drifting = input.drift && forward > DRIFT.minSpeed;
  if (drifting) {
    if (Math.abs(sideways) > DRIFT.slip) g.charge += dt;
  } else {
    if (g.drifting && !input.drift && g.charge >= DRIFT.minCharge) {
      g.boost = DRIFT.boostTime(g.charge);
    }
    g.charge = 0;
  }
  g.drifting = drifting;

  if (!g.finished && distance < PAD.halfWidth) {
    const onPad = circuit.pads.some((pad) => {
      const along = (index / SAMPLES - pad) * circuit.length;
      return along >= 0 && along <= PAD.length;
    });
    if (onPad) g.boost = Math.max(g.boost, PAD.boost);
  }

  if (input.throttle) forward += PHYSICS.acceleration * dt;
  if (g.boost > 0) {
    forward += DRIFT.boostAcceleration * dt;
    g.boost -= dt;
  }
  if (input.brake) forward -= (forward > 0 ? PHYSICS.braking : PHYSICS.reverse) * dt;
  forward *= Math.exp(-(onTrack ? PHYSICS.roadDrag : PHYSICS.sidewalkDrag) * dt);
  forward = Math.max(forward, -PHYSICS.maxReverse);

  // Tyres kill the sideways part, turning most of its energy into forward speed.
  const before = sideways;
  sideways *= Math.exp(-(drifting ? DRIFT.grip : PHYSICS.grip) * dt);
  if (forward > 0) {
    const kept = Math.sqrt(forward ** 2 + before ** 2 - sideways ** 2);
    forward += (kept - forward) * 0.7;
  }

  g.speed = forward;
  g.slide = sideways;
  g.vx = forward * cos - sideways * sin;
  g.vz = forward * sin + sideways * cos;

  // No turning on the spot, quick turning at low speed, gentler when fast.
  const pace = Math.abs(forward);
  const turnRate =
    Math.min(pace / 4, PHYSICS.maxTurn, PHYSICS.cornering / Math.max(pace, 1)) *
    (drifting ? DRIFT.turn : 1);
  g.steer = THREE.MathUtils.damp(g.steer, input.turn, 9, dt);
  g.heading += g.steer * turnRate * Math.sign(forward) * dt;

  g.x += g.vx * dt;
  g.z += g.vz * dt;
  collide(g, worldFor(circuit));

  if (g.finished) return false;
  if (g.lapTime !== null) {
    g.lapTime += dt;
    g.raceTime += dt;
  }
  if (!onTrack) return false;

  // Sections only count in order and on the track, so shortcuts don't pay.
  const crossed = g.trackIndex > SAMPLES * 0.75 && index < SAMPLES * 0.25;
  g.trackIndex = index;
  if (!crossed && g.lapTime !== null && Math.floor((index / SAMPLES) * GATES) === g.gate) g.gate++;
  return crossed;
}

const angleBetween = (from: number, to: number) =>
  Math.atan2(Math.sin(to - from), Math.cos(to - from));

// Sits behind a car. Pace goes from 0 to 1 at high speed, and so does kick in a boost.
function placeCamera(
  camera: THREE.Camera, x: number, z: number, heading: number, pace: number, kick = 0,
) {
  const back = 7.4 + pace * 1.6 + kick * 0.8;
  const cos = Math.cos(heading);
  const sin = Math.sin(heading);
  camera.position.set(x - cos * back, 3.1 + pace * 0.4, z - sin * back);
  camera.lookAt(x + cos * 8, 1.9, z + sin * 8);
  if (camera instanceof THREE.PerspectiveCamera) {
    camera.fov = 58 + pace * 12 + kick * 10;
    camera.updateProjectionMatrix();
  }
}

// Flies round above the city.
function circleCity(camera: THREE.Camera, circuit: Circuit, angle: number) {
  const narrow = camera instanceof THREE.PerspectiveCamera && camera.aspect < 1;
  const reach = narrow ? 300 : 215;
  // Out over the water, where there is some
  const water = hasWater(circuit.district);
  const a = (water ? -Math.PI : Math.PI) / 2 + Math.sin(angle) * 0.7;
  camera.position.set(Math.cos(a) * reach, 115, Math.sin(a) * reach);
  camera.lookAt(0, narrow ? -60 : 0, water ? 60 : 20);
  if (camera instanceof THREE.PerspectiveCamera) {
    camera.fov = 52;
    camera.updateProjectionMatrix();
  }
}

// Looks at a parked car from close by.
function circleCar(camera: THREE.Camera, x: number, z: number, angle: number) {
  // Phones are narrow, and have the choices below the car.
  const narrow = camera instanceof THREE.PerspectiveCamera && camera.aspect < 1;
  const distance = narrow ? 10 : 6.4;
  camera.position.set(x + Math.cos(angle) * distance, narrow ? 2.2 : 1.6, z + Math.sin(angle) * distance);
  camera.lookAt(x, narrow ? -1.4 : 0.5, z);
  if (camera instanceof THREE.PerspectiveCamera) {
    camera.fov = 48;
    camera.updateProjectionMatrix();
  }
}

const SPARKS = 90;
const SPARK_COLORS = { charging: glow("#12d8ff", 2.2), ready: glow("#ff8a1f", 2.6) };
const UNDERGLOW = {
  idle: glow("#12d8ff", 0.3),
  ready: new THREE.Color("#ff8a1f"),
  boost: glow("#7fb4ff", 2),
};
const TAIL = { off: glow("#ff1428", 1.5), brake: glow("#ff1428", 4.5) };

type Hud = Record<
  "lapRef" | "timeRef" | "lastRef" | "bestRef" | "messageRef" | "muteRef" | "countRef",
  RefObject<HTMLElement | null>
> & {
  mutedRef: RefObject<boolean>;
  clockRef: GhostClock;
  report: (moment: Moment) => void;
  car: CarChoice;
  pause: "car" | "city" | null; // stops the game, and shows off one or the other
  race: Race | null; // with other players
  grid: string[]; // who is in it, by lane
  daytime: boolean;
};

const READY = "Press W or up to go. The clock starts at the line.";
const LANES = 4.4; // metres between cars at the start

// Everything that changes per frame happens here, without re-rendering React.
function Game({
  circuit, lapRef, timeRef, lastRef, bestRef, messageRef, muteRef, countRef, mutedRef, clockRef, report,
  car: carChoice, pause, race, grid, daytime, spot, intruder,
}: Hud & { circuit: Circuit; spot: THREE.Texture; intruder: Intruder }) {
  const [firstGame] = useState(() =>
    newGame(circuit, race ? (Math.max(grid.indexOf(race.me), 0) - (grid.length - 1) / 2) * LANES : 0));
  const gameRef = useRef<GameState>(firstGame);
  const openRef = useRef(false); // false once the player has left this circuit
  const keysRef = useRef(new Set<string>());
  const turntableRef = useRef(0); // seconds spent paused
  const bestLapRef = useRef<number | null>(null);
  const soundRef = useRef<ReturnType<typeof createSound> | null>(null);
  const carRef = useRef<THREE.Group>(null);
  const tailRef = useRef<THREE.MeshBasicMaterial>(null);
  const flameRef = useRef<THREE.Group>(null);
  const underglowRef = useRef<THREE.MeshBasicMaterial>(null);
  const sparksRef = useRef<THREE.InstancedMesh>(null);
  const sparkStateRef = useRef({
    next: 0,
    list: Array.from({ length: SPARKS }, () => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0 })),
    dummy: new THREE.Object3D(),
  });

  useEffect(() => {
    const keys = keysRef.current;
    openRef.current = true;
    muteRef.current!.textContent = mutedRef.current ? "Unmute" : "Mute";
    loadBestLap(circuit.id).then((saved) => {
      // The player may have left, or driven a faster lap, while this loaded.
      if (saved === null || !openRef.current || !bestRef.current) return;
      if (bestLapRef.current !== null && bestLapRef.current <= saved) return;
      bestLapRef.current = saved;
      bestRef.current.textContent = formatTime(saved);
    });

    // Key codes are physical positions, so WASD also works on other layouts.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof Element && e.target.closest("dialog")) return; // typing in a form
      if (e.code.startsWith("Arrow") || e.code === "Space") e.preventDefault();
      // Browsers only allow sound after a key press.
      if (!soundRef.current) {
        soundRef.current = createSound();
        soundRef.current.setMuted(mutedRef.current);
      }
      if (e.code === "KeyR" && !e.repeat && race) {
        if (race.clock() > 0 && !gameRef.current.finished) backOnTrack(gameRef.current, circuit);
      } else if (e.code === "KeyR" && !e.repeat) {
        gameRef.current = newGame(circuit);
        if (intruder.current) intruder.current.round++;
        messageRef.current!.textContent = READY;
      }
      if (e.code === "KeyM" && !e.repeat) {
        mutedRef.current = !mutedRef.current;
        soundRef.current.setMuted(mutedRef.current);
        muteRef.current!.textContent = mutedRef.current ? "Unmute" : "Mute";
      }
      keys.add(e.code);
    };
    const onKeyUp = (e: KeyboardEvent) => keys.delete(e.code);
    const releaseAll = () => keys.clear(); // keyup is lost if focus leaves mid-press
    const onVisibility = () => soundRef.current?.setPaused(document.hidden);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", releaseAll);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      openRef.current = false;
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", releaseAll);
      document.removeEventListener("visibilitychange", onVisibility);
      soundRef.current?.close();
      soundRef.current = null;
    };
  }, [circuit, race, intruder, bestRef, messageRef, muteRef, mutedRef]);

  const finishLap = (g: GameState) => {
    const say = (text: string) => {
      messageRef.current!.textContent = text;
    };
    const best = bestLapRef.current;
    if (g.lapTime === null) {
      say("");
      report({ event: "start", lap: 1, lapTime: 0, gap: 0, newBest: false });
    } else if (g.gate === GATES) {
      const isBest = best === null || g.lapTime < best;
      lastRef.current!.textContent = formatTime(g.lapTime);
      if (isBest) {
        bestLapRef.current = g.lapTime;
        bestRef.current!.textContent = formatTime(g.lapTime);
      }
      report({
        event: "lap", lap: g.lap, lapTime: g.lapTime, gap: g.lapTime - circuit.pacer, newBest: isBest,
      });
      recordFrame(g.recording, g.lapTime, g.x, g.z, g.heading);
      saveLap(circuit.id, g.lapTime, finishedPath(g.recording)).then((saved) => {
        if (!saved && openRef.current) say("That lap couldn't be saved.");
      });
      const gap = g.lapTime - circuit.pacer;
      const result = `${isBest ? "New best lap" : "Lap"}: ${Math.abs(gap).toFixed(3)} s ${gap < 0 ? "ahead of" : "behind"} the pacer.`;
      if (g.lap === circuit.laps) {
        g.finished = true;
        g.boost = 0;
        if (race) {
          race.finish();
          say(result);
          return;
        }
        say(`Finished in ${formatTime(g.raceTime)}. ${result} Press R to race again.`);
        return;
      }
      g.lap++;
      say(result);
    } else if (g.lapTime > 3) {
      // Anything quicker is just rolling back and forth over the line.
      say("Lap not counted: you cut part of the track.");
    }
    g.lapTime = 0;
    g.gate = 0;
    g.recording = newRecording();
  };

  useFrame(({ camera }, delta) => {
    if (!lapRef.current) return; // just signed out: the panels go a frame before the scene
    const g = gameRef.current;
    if (pause) {
      const car = carRef.current!;
      car.position.set(g.x, 0.05, g.z);
      car.rotation.y = -g.heading;
      turntableRef.current += delta;
      if (pause === "car") circleCar(camera, g.x, g.z, g.heading + 0.65 + turntableRef.current * 0.25);
      else circleCity(camera, circuit, turntableRef.current * 0.12);
      soundRef.current?.update(0, false, 0, false);
      return;
    }
    // In a race with others, nobody moves until the countdown is over.
    const raceClock = race ? race.clock() : 1;
    const waiting = raceClock <= 0;
    if (race) {
      const count = waiting ? String(Math.min(3, Math.ceil(-raceClock / 1000))) : raceClock < 900 ? "GO" : "";
      if (countRef.current!.textContent !== count) countRef.current!.textContent = count;
    }
    turntableRef.current = 0;
    const keys = keysRef.current;
    const dt = Math.min(delta, 0.1); // also pauses the game while the tab is hidden
    const held = (a: string, b: string) => keys.has(a) || keys.has(b);
    const input: Controls = {
      throttle: !waiting && !g.finished && held("KeyW", "ArrowUp"),
      brake: g.finished ? g.speed > 1 : held("KeyS", "ArrowDown"), // stops itself after the finish
      drift: !waiting && !g.finished && keys.has("Space"),
      turn: Number(held("KeyD", "ArrowRight")) - Number(held("KeyA", "ArrowLeft")),
    };

    // Split the frame into equal short steps, so motion exactly matches frame time.
    const speedBefore = g.speed;
    const steps = Math.max(1, Math.ceil(dt / PHYSICS.step));
    for (let i = 0; i < steps; i++) {
      if (stepCar(g, circuit, input, dt / steps)) finishLap(g);
    }
    if (race) {
      collideWithCars(g, race.rivals.values());
      const lapStarted = g.lapTime !== null || g.finished;
      race.drive({
        x: g.x, z: g.z, heading: g.heading, vx: g.vx, vz: g.vz, steer: g.steer,
        boosting: g.boost > 0, braking: input.brake,
        progress: (lapStarted ? g.lap - 1 : -1) * SAMPLES + g.trackIndex,
      });
    }
    intruder.current ??= { x: 0, z: 0, heading: 0, vx: 0, vz: 0, round: 0 };
    Object.assign(intruder.current, { x: g.x, z: g.z, heading: g.heading, vx: g.vx, vz: g.vz });
    if (g.finished) {
      clockRef.current! += dt; // lets slower ghosts finish
    } else {
      clockRef.current = g.lapTime;
      if (g.lapTime !== null) recordFrame(g.recording, g.lapTime, g.x, g.z, g.heading);
    }
    lapRef.current!.textContent = `${g.lap}/${circuit.laps}`;
    timeRef.current!.textContent = formatTime(g.lapTime ?? 0);

    const sliding = Math.abs(g.slide) > DRIFT.slip;
    const boosting = g.boost > 0;
    const ready = g.charge >= DRIFT.minCharge;

    if (g.lapTime !== null && !g.finished) {
      // The pacer covers the lap at a steady speed.
      const progress = g.trackIndex / SAMPLES;
      const gap = g.lapTime - progress * circuit.pacer;
      const tell = (event: Moment["event"]) =>
        report({ event, lap: g.lap, lapTime: g.lapTime!, gap, newBest: false });
      if (boosting && !g.told.boosting) tell("boost");
      if (ready && !g.told.drifting) tell("drift");
      // Reported for as long as it's true. The booth only mentions it once a lap.
      if (progress > 0.4 && progress < 0.95 && Math.abs(gap) < 0.75) tell("pacer");
    }
    g.told.boosting = boosting;
    g.told.drifting = ready;
    soundRef.current?.update(g.speed, input.throttle, sliding ? Math.abs(g.slide) : 0, boosting);

    // Car: place it, lean the body, steer and spin the wheels.
    const car = carRef.current!;
    car.position.set(g.x, 0.05, g.z);
    car.rotation.y = -g.heading;
    const push = dt > 0 ? THREE.MathUtils.clamp((g.speed - speedBefore) / dt, -30, 25) : 0;
    g.pitch = THREE.MathUtils.damp(g.pitch, push * 0.002, 8, dt);
    // Front wheels point into the slide while drifting.
    const lock = g.drifting ? Math.atan2(g.slide, Math.max(g.speed, 1)) : g.steer * 0.42;
    for (const part of car.children) {
      if (part.name === "body") {
        part.rotation.z = g.pitch;
        part.rotation.x = -g.steer * Math.min(1, Math.abs(g.speed) / 25) * 0.06;
      } else if (part.name === "steer" || part.name === "wheel") {
        if (part.name === "steer") part.rotation.y = -lock;
        part.children[0].rotation.z -= (g.speed * dt) / WHEEL_RADIUS;
      }
    }
    tailRef.current!.color.copy(input.brake ? TAIL.brake : TAIL.off);
    underglowRef.current!.color.copy(
      boosting ? UNDERGLOW.boost : ready ? UNDERGLOW.ready : UNDERGLOW.idle,
    );
    const flame = flameRef.current!;
    flame.visible = boosting;
    flame.scale.x = 0.8 + Math.random() * 0.5;

    // Sparks fly from the back wheels in a drift, and turn orange once the boost is ready.
    const sparks = sparkStateRef.current;
    const mesh = sparksRef.current!;
    const headCos = Math.cos(g.heading);
    const headSin = Math.sin(g.heading);
    if (g.drifting && sliding) {
      for (const side of [-0.95, 0.95]) {
        Object.assign(sparks.list[sparks.next], {
          x: g.x - headCos * 1.4 - headSin * side,
          y: 0.2,
          z: g.z - headSin * 1.4 + headCos * side,
          vx: g.vx * 0.45 + (Math.random() - 0.5) * 6,
          vy: 1.5 + Math.random() * 3.5,
          vz: g.vz * 0.45 + (Math.random() - 0.5) * 6,
          life: 0.45,
        });
        mesh.setColorAt(sparks.next, ready ? SPARK_COLORS.ready : SPARK_COLORS.charging);
        sparks.next = (sparks.next + 1) % SPARKS;
      }
      mesh.instanceColor!.needsUpdate = true;
    }
    sparks.list.forEach((s, i) => {
      s.life = Math.max(0, s.life - dt);
      s.vy -= 12 * dt;
      s.x += s.vx * dt;
      s.y = Math.max(0.1, s.y + s.vy * dt);
      s.z += s.vz * dt;
      sparks.dummy.position.set(s.x, s.y, s.z);
      sparks.dummy.scale.setScalar(s.life * 0.2);
      sparks.dummy.updateMatrix();
      mesh.setMatrixAt(i, sparks.dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;

    // Chase camera: swings round behind the car a beat late. In a slide it leans
    // towards where the car is going, so the car is seen side-on.
    const slip = g.speed > 5 ? Math.atan2(g.slide, g.speed) : 0;
    g.cameraHeading +=
      angleBetween(g.cameraHeading, g.heading + slip * 0.55) * (1 - Math.exp(-4.5 * dt));
    g.cameraKick = THREE.MathUtils.damp(g.cameraKick, boosting ? 1 : 0, 5, dt);
    placeCamera(camera, g.x, g.z, g.cameraHeading, Math.min(1, Math.abs(g.speed) / 45), g.cameraKick);
  });

  return (
    <>
      <Car
        choice={carChoice} daytime={daytime} carRef={carRef} tailRef={tailRef} flameRef={flameRef}
        underglowRef={underglowRef} spot={spot}
      />
      <instancedMesh ref={sparksRef} args={[undefined, undefined, SPARKS]} frustumCulled={false}>
        <octahedronGeometry />
        <meshBasicMaterial />
      </instancedMesh>
    </>
  );
}

type WatchHud = Record<"nameRef" | "timeRef" | "lapTimeRef", RefObject<HTMLElement | null>>;

// What visitors see: the camera rides behind one ghost per replay. It starts with the
// slowest, so the others are in view ahead.
function Watch({ circuit, ghosts, clockRef, choosingMap, nameRef, timeRef, lapTimeRef }: WatchHud & {
  circuit: Circuit;
  choosingMap: boolean; // shows the city from above instead
  ghosts: Ghost[];
  clockRef: GhostClock;
}) {
  const stateRef = useRef({ above: 0, replay: 0, glide: START_INDEX, heading: null as number | null });

  useEffect(() => {
    clockRef.current = 0;
  }, [clockRef]);

  useFrame(({ camera }, delta) => {
    if (!nameRef.current) return; // just signed in: the panel goes a frame before the scene
    const state = stateRef.current;
    const dt = Math.min(delta, 0.1);
    if (choosingMap) {
      state.above += dt;
      circleCity(camera, circuit, state.above * 0.12);
      return;
    }
    const follow = (heading: number) => {
      state.heading =
        state.heading === null
          ? heading
          : state.heading + angleBetween(state.heading, heading) * (1 - Math.exp(-4.5 * dt));
      return state.heading;
    };

    if (ghosts.length === 0) {
      // Nobody to follow yet, so glide round the empty track.
      state.glide = (state.glide + (dt * 20 * SAMPLES) / circuit.length) % SAMPLES;
      const i = Math.floor(state.glide);
      const t = circuit.tangents[i];
      const p = circuit.track[i].clone().lerp(circuit.track[(i + 1) % SAMPLES], state.glide - i);
      placeCamera(camera, p.x, p.z, follow(Math.atan2(t.z, t.x)), 0.4);
      return;
    }

    let ghost = ghosts[ghosts.length - 1 - (state.replay % ghosts.length)];
    let time = (clockRef.current ?? 0) + dt;
    if (time > ghost.seconds + GHOST_LINGER) {
      time = 0;
      state.replay++;
      state.heading = null;
      ghost = ghosts[ghosts.length - 1 - (state.replay % ghosts.length)];
    }
    clockRef.current = time;
    const { x, z, heading, speed } = ghostAt(ghost, time);
    placeCamera(camera, x, z, follow(heading), Math.min(1, speed / 45));
    nameRef.current!.textContent = ghost.player;
    timeRef.current!.textContent = formatTime(Math.min(time, ghost.seconds));
    lapTimeRef.current!.textContent = formatTime(ghost.seconds);
  });
  return null;
}

function Scene({ circuit, ghosts, racing, watchHud, marksRef, players, round, ...hud }: Omit<Hud, "clockRef"> & {
  circuit: Circuit;
  ghosts: Ghost[];
  racing: boolean;
  watchHud: WatchHud;
  marksRef: RefObject<SVGGElement | null>;
  players: Racer[]; // everyone in the race with others
  round: number;
}) {
  const spot = useMemo(() => spotTexture(), []);
  const clockRef = useRef<number | null>(null);
  const intruder: Intruder = useRef(null);
  const { race, grid, daytime } = hud;
  return (
    <>
      <Backdrop daytime={daytime} district={circuit.district} />
      <City key={`city-${circuit.id}`} circuit={circuit} daytime={daytime} spot={spot} intruder={intruder} />
      {/* Whoever moves the camera and the clock comes before the ghosts, which use both. */}
      {racing ? (
        <Game
          key={`game-${circuit.id}-${round}`} circuit={circuit} {...hud} clockRef={clockRef} spot={spot}
          intruder={intruder}
        />
      ) : (
        <Watch
          key={`watch-${circuit.id}`} circuit={circuit} ghosts={ghosts} clockRef={clockRef}
          choosingMap={hud.pause === "city"} {...watchHud}
        />
      )}
      {race ? (
        players.filter((p) => !p.me && grid.includes(p.id)).map((p) => (
          <RivalCar
            key={p.id} race={race} player={p.id} name={p.name} choice={p.car} daytime={daytime} spot={spot}
          />
        ))
      ) : (
        <Ghosts
          key={`ghosts-${circuit.id}-${racing}`} ghosts={ghosts} clockRef={clockRef} daytime={daytime} spot={spot}
        />
      )}
      {racing && <MapMarks marksRef={marksRef} intruder={intruder} race={race} />}
    </>
  );
}

// ---------------------------------------------------------------- page

const SWITCH_KEYS = [["[ / ]", "Switch circuit"], ["N", "Choose map"], ["T", "Day or night"]];
const DRIVE_KEYS = [
  ["W / ↑", "Throttle"],
  ["S / ↓", "Brake"],
  ["A / D", "Steer"],
  ["Space", "Hold to drift, release to boost"],
];
const RACE_KEYS = [...DRIVE_KEYS, ...SWITCH_KEYS, ["C", "Change car"], ["R", "Restart"], ["M", "Mute"]];
const ROOM_KEYS = [...DRIVE_KEYS, ["R", "Back to the road"], ["M", "Mute"]];

export default function Page() {
  return (
    <Suspense fallback={<AuthCard title="AMPRACER"><p>Loading…</p></AuthCard>}>
      <Racer />
    </Suspense>
  );
}

function Racer() {
  const params = useSearchParams();
  const player = usePlayer();
  const invite = useInvite(player.status === "offline" ? null : params.get("join"));
  // The choose-password page sends people back with ?sign-in. Invites have ?join= and races ?race=.
  const [signingIn, setSigningIn] = useState(["sign-in", "join", "race"].some((name) => params.has(name)));
  const [showingGroups, setShowingGroups] = useState(false);
  const signedIn = player.status === "signed-in";
  const groups = useGroups(signedIn);

  if (player.status === "not-configured") {
    return (
      <AuthCard title="AMPRACER"><p>The game isn&apos;t connected to its backend yet.</p></AuthCard>
    );
  }
  return (
    <>
      <Track
        circuit={findCircuit(params.get("circuit"))}
        status={player.status}
        group={groups.group}
        raceCode={(signedIn && !invite) || player.status === "offline" ? params.get("race") : null}
        onGroups={() => setShowingGroups(true)}
        onSignIn={() => setSigningIn(true)}
        onSignOut={player.signOut}
      />
      {signingIn && player.status === "signed-out" && (
        <SignInDialog
          invitedTo={invitedTo(invite)}
          onSignedIn={() => {
            setSigningIn(false);
            player.signedIn();
          }}
          onClose={() => setSigningIn(false)}
        />
      )}
      {signedIn && invite && (
        <InviteDialog invite={invite} groups={groups} onClose={() => forgetParam("join")} />
      )}
      {signedIn && !invite && showingGroups && (
        <GroupsDialog groups={groups} onClose={() => setShowingGroups(false)} />
      )}
    </>
  );
}

function forgetParam(name: string) {
  const params = new URLSearchParams(window.location.search);
  params.delete(name);
  window.history.replaceState(null, "", `?${params}`);
}

// The [ and ] keys change ?circuit= in the address, and the page follows it.
function showCircuit(id: CircuitId) {
  const params = new URLSearchParams(window.location.search);
  params.set("circuit", id);
  window.history.replaceState(null, "", `?${params}`);
}

function useCircuitKeys(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // Ctrl+Alt is AltGr, which many keyboards need for brackets.
      if (e.repeat || e.metaKey || (e.ctrlKey && !e.altKey)) return;
      if (e.target instanceof Element && e.target.closest("dialog")) return; // typing a password
      const typed = e.key === "[" || e.key === "]" ? e.key : e.code;
      const step =
        typed === "[" || typed === "BracketLeft" ? -1
        : typed === "]" || typed === "BracketRight" ? 1 : 0;
      if (!step) return;
      const index = CIRCUITS.indexOf(findCircuit(new URLSearchParams(window.location.search).get("circuit")));
      showCircuit(CIRCUITS[(index + step + CIRCUITS.length) % CIRCUITS.length].id);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}

function Row({ label, valueRef, children }: {
  label: string;
  valueRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="shrink-0 text-[#a3b3d6]">{label}</dt>
      <dd ref={valueRef} className="truncate">{children}</dd>
    </div>
  );
}

function CircuitPanel({ circuit, marksRef }: { circuit: Circuit; marksRef: RefObject<SVGGElement | null> }) {
  return (
    <section
      aria-label="Circuit"
      className={`${panelStyle} pointer-events-none absolute left-3 top-3 w-44 p-3 text-xs leading-6 sm:left-4 sm:top-4 sm:w-64 sm:p-4 sm:text-sm sm:leading-6`}
    >
      <h1 className="text-lg font-bold leading-none tracking-wider sm:text-2xl">AMPRACER</h1>
      <p className="mt-2 text-[#4fe0ff]">{circuit.number} {circuit.name}</p>
      <Outline circuit={circuit} className="my-3 h-24 w-full sm:h-36"><CarMarks marksRef={marksRef} /></Outline>
      <dl className="border-t border-[#41527d] pt-2">
        <Row label="District">{circuit.place}</Row>
        <Row label="Length">{(circuit.length / 1000).toFixed(2)} km</Row>
        <Row label="Laps">{circuit.laps}</Row>
        <Row label="Boost pads">{circuit.pads.length}</Row>
        <Row label="Pacer">{formatTime(circuit.pacer)}</Row>
      </dl>
    </section>
  );
}

function TimerPanel({ children }: { children: ReactNode }) {
  return (
    <dl
      aria-label="Lap timer"
      className={`${panelStyle} pointer-events-none p-3 text-xs leading-6 tabular-nums sm:p-4 sm:text-sm sm:leading-6`}
    >
      {children}
    </dl>
  );
}

function BigTime({ timeRef }: { timeRef: RefObject<HTMLElement | null> }) {
  return (
    <div>
      <dt className="sr-only">Time</dt>
      <dd
        ref={timeRef}
        className="my-2 text-right text-2xl font-bold leading-none text-[#4fe0ff] sm:text-4xl sm:leading-none"
      >
        0:00.000
      </dd>
    </div>
  );
}

const NOBODY: string[] = [];
const NO_PLAYERS: Racer[] = [];

// Racing for signed-in players, and watching the ghosts for everyone else.
function Track({ circuit: chosenCircuit, status, group, raceCode, onGroups, onSignIn, onSignOut }: {
  circuit: Circuit;
  status: "checking" | "signed-out" | "signed-in" | "offline";
  group: Groups["group"]; // whose laps to show, or null for everyone's
  raceCode: string | null; // from a link to a race
  onGroups: () => void;
  onSignIn: () => void;
  onSignOut: () => void;
}) {
  const marksRef = useRef<SVGGElement>(null);
  const countRef = useRef<HTMLParagraphElement>(null);
  const lapRef = useRef<HTMLElement>(null);
  const timeRef = useRef<HTMLElement>(null);
  const lastRef = useRef<HTMLElement>(null);
  const bestRef = useRef<HTMLElement>(null);
  const messageRef = useRef<HTMLParagraphElement>(null);
  const muteRef = useRef<HTMLSpanElement>(null);
  const mutedRef = useRef(false);
  const nameRef = useRef<HTMLElement>(null);
  const lapTimeRef = useRef<HTMLElement>(null);
  const racing = status === "signed-in" || status === "offline";
  // In a race with others, the host's choice of map replaces the player's own.
  const { race, view, enter, leave } = useRace();
  const ownDaytime = useDaytime();
  const circuit = view ? findCircuit(view.circuit) : chosenCircuit;
  const daytime = view ? view.daytime : ownDaytime;
  const driving = !view || (view.running && !view.finished);
  // Give a finisher a moment to see the line go by before the results come up.
  const [seen, setSeen] = useState(0);
  const round = view?.round ?? 0;
  const inRound = Boolean(view && race && round > 0 && view.grid.includes(race.me));
  useEffect(() => {
    if (driving || !inRound || seen === round) return;
    const timer = setTimeout(() => setSeen(round), 2500);
    return () => clearTimeout(timer);
  }, [driving, inRound, seen, round]);
  const gathered = Boolean(view && !driving && (!inRound || seen === round)); // in the room's dialog
  const { laps, ghosts } = useLeaderboard(circuit.id, group?.id ?? null);
  const { line, report } = useCommentary(circuit.id, racing);
  useCircuitKeys(!view);
  const car = useCarChoice();
  const [open, setOpen] = useState<"garage" | "maps" | "race" | null>(raceCode ? "race" : null);
  const [offered, setOffered] = useState(raceCode);
  if (offered !== raceCode) {
    // Signed in, with a race to join in the address
    setOffered(raceCode);
    if (raceCode && !view) setOpen("race");
  }
  const choosingCar = racing && !view && open === "garage";
  const choosingMap = !view && open === "maps";
  const pause = choosingCar ? "car" : choosingMap || gathered ? "city" : null;
  const aside = pause !== null; // a dialog is beside the track, so clear the panels
  useEffect(() => {
    if (status === "signed-out" && race) leave();
  }, [status, race, leave]);
  useEffect(() => {
    if (view) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.querySelector("dialog[open]")) return;
      if (e.code === "KeyC" && racing) setOpen("garage");
      if (e.code === "KeyN") setOpen("maps");
      if (e.code === "KeyT") chooseDaytime(!ownDaytime);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [racing, view, ownDaytime]);
  const look = lookFor(daytime);
  const keys = view ? ROOM_KEYS : racing ? RACE_KEYS : SWITCH_KEYS;

  // Slower machines drop resolution to hold the frame rate.
  const [maxDpr, setMaxDpr] = useState(1.5);

  return (
    <main className="relative h-dvh overflow-hidden bg-[#171a3d] font-mono text-[#e3eaff]">
      <div
        role="img"
        aria-label={`${circuit.name}, a street circuit in ${circuit.place} by ${daytime ? "day" : "night"} in 3D, seen from behind ${racing ? "your car" : "a ghost car"}`}
        className="absolute inset-0"
      >
        <Canvas
          flat
          dpr={[Math.min(1, maxDpr), maxDpr]}
          shadows="percentage"
          camera={{ fov: 58, near: 0.5, far: 1200 }}
          gl={{ powerPreference: "high-performance", antialias: false, stencil: false }}
        >
          <PerformanceMonitor
            bounds={() => [50, 60]}
            onDecline={() => setMaxDpr((d) => Math.max(0.7, Math.min(d, window.devicePixelRatio) - 0.2))}
          />
          <Scene
            circuit={circuit} ghosts={ghosts} racing={racing}
            lapRef={lapRef} timeRef={timeRef} lastRef={lastRef} bestRef={bestRef}
            messageRef={messageRef} muteRef={muteRef} mutedRef={mutedRef} report={report}
            marksRef={marksRef} countRef={countRef} car={car} pause={pause} daytime={daytime}
            race={race} grid={view?.grid ?? NOBODY} players={view?.players ?? NO_PLAYERS} round={round}
            watchHud={{ nameRef, timeRef, lapTimeRef }}
          />
          <EffectComposer multisampling={maxDpr < 1.5 ? 2 : 4}>
            <Bloom
              mipmapBlur intensity={look.bloom.intensity} luminanceThreshold={look.bloom.threshold}
              luminanceSmoothing={0.2}
            />
            <Vignette offset={0.25} darkness={look.vignette} />
          </EffectComposer>
        </Canvas>
      </div>

      {!aside && <CircuitPanel key={`${circuit.id}-${racing}`} circuit={circuit} marksRef={marksRef} />}
      <p
        ref={countRef} aria-live="assertive"
        className={`pointer-events-none absolute inset-x-0 top-[46%] text-center text-8xl font-bold text-[#ffd21a] [text-shadow:0_0_24px_#000] sm:top-[22%] sm:text-9xl ${view && !aside ? "" : "invisible"}`}
      />

      {/* The 3D scene writes to some of this text directly, so each circuit and mode
          gets fresh elements. */}
      <div
        className={`absolute right-3 top-3 flex w-40 flex-col gap-2 sm:right-4 sm:top-4 sm:w-64 ${aside ? "max-sm:invisible" : ""}`}
      >
        {racing ? (
          <TimerPanel key={`race-${circuit.id}-${round}`}>
            <Row label="Lap" valueRef={lapRef}>1/{circuit.laps}</Row>
            <BigTime timeRef={timeRef} />
            <Row label="Last" valueRef={lastRef}>–</Row>
            <Row label="Best" valueRef={bestRef}>–</Row>
          </TimerPanel>
        ) : (
          <TimerPanel key={`watch-${circuit.id}`}>
            <Row label="Ghost" valueRef={nameRef}>–</Row>
            <BigTime timeRef={timeRef} />
            <Row label="Lap time" valueRef={lapTimeRef}>–</Row>
          </TimerPanel>
        )}
        {race && view?.running ? (
          <StandingsPanel key={round} race={race} />
        ) : (
          <LeaderboardPanel laps={laps} group={group?.name ?? null} />
        )}
        {view && <button type="button" onClick={leave} className={buttonStyle}>Leave race</button>}
        {!view && (
          <button type="button" onClick={() => setOpen("maps")} className={buttonStyle}>Map and time of day</button>
        )}
        {racing && !view && (
          <button type="button" onClick={() => setOpen("garage")} className={buttonStyle}>Change car</button>
        )}
        {racing && !view && (
          <button type="button" onClick={() => setOpen("race")} className={buttonStyle}>Race friends</button>
        )}
        {status === "signed-in" && !view && (
          <>
            <button type="button" onClick={onGroups} className={buttonStyle}>Groups</button>
            <button type="button" onClick={onSignOut} className={buttonStyle}>Sign out</button>
          </>
        )}
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col items-center gap-3 text-center">
        <Subtitles line={line} />
        {racing && (
          <p
            key={`${circuit.id}-${round}`}
            ref={messageRef}
            role="status"
            className={`${panelStyle} mx-4 px-4 py-2 text-sm empty:hidden sm:text-base ${aside ? "invisible" : ""}`}
          >
            {view ? "Get ready. Hold W or up when it says GO." : READY}
          </p>
        )}
        {status === "signed-out" && (
          <button
            type="button"
            onClick={onSignIn}
            className="pointer-events-auto h-11 cursor-pointer bg-[#ffd21a] px-6 font-semibold text-[#0b0d1c] outline-offset-2 hover:bg-[#ffe066] focus-visible:outline-2 focus-visible:outline-[#4fe0ff]"
          >
            Sign in to race
          </button>
        )}
        <ul className="flex w-full flex-wrap items-center justify-center gap-x-5 gap-y-1.5 border-t border-[#41527d] bg-[#070a14]/90 px-4 py-2.5 text-xs">
          {keys.map(([key, action]) => (
            <li key={key} className="flex items-center gap-2">
              <kbd className="border border-[#41527d] px-1.5 py-0.5 font-mono text-[#4fe0ff]">{key}</kbd>
              <span ref={key === "M" ? muteRef : undefined}>{action}</span>
            </li>
          ))}
        </ul>
      </div>

      {choosingCar && <GarageDialog choice={car} onClose={() => setOpen(null)} />}
      {choosingMap && (
        <MapDialog
          circuit={circuit.id} daytime={daytime} onClose={() => setOpen(null)}
          onChoose={(id, day) => {
            if (id !== circuit.id) showCircuit(id);
            chooseDaytime(day);
          }}
        />
      )}
      {open === "race" && !view && racing && (
        <FindRaceDialog
          code={raceCode} circuit={circuit.id} daytime={daytime} car={car}
          onEnter={(entered) => {
            setOpen(null);
            enter(entered);
          }}
          onClose={() => {
            setOpen(null);
            forgetParam("race");
          }}
        />
      )}
      {race && view && (gathered || view.lost) && <RaceDialog race={race} view={view} onLeave={leave} />}
    </main>
  );
}
