"use client";

import {
  useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent,
} from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { WHEEL_RADIUS } from "@/lib/car-shapes";
import type { CircuitId } from "@/lib/circuits";
import type { CarChoice } from "@/lib/garage";
import { formatTime } from "@/lib/lap-times";
import {
  MAX_PLAYERS, createRace, joinRace, raceLink, type JoinProblem, type Race, type RaceView, type Racer,
} from "@/lib/race";
import { Field, PanelDialog, SubmitButton, buttonStyle, linkStyle, panelStyle, titleStyle } from "./auth-ui";
import { Car } from "./car";
import { MapChoice } from "./maps";

const PROBLEMS: Record<JoinProblem, string> = {
  not_found: "There's no race with that code. It may have ended.",
  started: "That race is already on. Try again when it's over.",
  full: `That race is full. ${MAX_PLAYERS} cars is the most.`,
  too_many: "You've opened a lot of races. Wait a few minutes and try again.",
  failed: "That didn't work. Check your connection and try again.",
};

// Keeps ?race= in the address, so a reload comes back to the same race.
function showInAddress(code: string | null) {
  const params = new URLSearchParams(window.location.search);
  if (code) params.set("race", code);
  else params.delete("race");
  window.history.replaceState(null, "", `?${params}`);
}

const NO_RACE = () => null;
const NOTHING = () => () => {};

/** The race the player is in with others, if any. */
export function useRace() {
  const [race, setRace] = useState<Race | null>(null);
  const view = useSyncExternalStore(race?.subscribe ?? NOTHING, race?.getView ?? NO_RACE, NO_RACE);
  const enter = useCallback((entered: Race) => {
    setRace(entered);
    showInAddress(entered.code);
  }, []);
  const leave = useCallback(() => {
    race?.leave();
    setRace(null);
    showInAddress(null);
  }, [race]);
  return { race, view, enter, leave };
}
export type RaceRoom = ReturnType<typeof useRace>;

const problemStyle = "mb-4 text-[#ff9aa8]";

/** Opens a race, or joins one. With a code from a link, it only offers that one. */
export function FindRaceDialog({ code, circuit, daytime, car, onEnter, onClose }: {
  code: string | null;
  circuit: CircuitId;
  daytime: boolean;
  car: CarChoice;
  onEnter: (race: Race) => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  const enter = async (opening: Promise<Race | JoinProblem>) => {
    setBusy(true);
    setProblem("");
    const result = await opening;
    if (typeof result !== "string") return onEnter(result);
    setBusy(false);
    setProblem(PROBLEMS[result]);
  };
  const join = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = code ?? String(new FormData(event.currentTarget).get("code"));
    enter(joinRace(typed, circuit, daytime, car));
  };

  return (
    <PanelDialog label="Race friends" closeLabel={code ? "Not now" : "Back to the track"} onClose={onClose}>
      <h2 className={titleStyle}>{code ? "Join this race?" : "Race friends"}</h2>
      <p className="mb-5">
        Up to {MAX_PLAYERS} cars, live. Your browsers connect directly, so the other players&apos; devices
        can see your IP address. Race people you trust.
      </p>
      {problem && <p role="alert" className={problemStyle}>{problem}</p>}
      {!code && (
        <button
          type="button" disabled={busy} onClick={() => enter(createRace(circuit, daytime, car))}
          className="mb-6 h-11 w-full cursor-pointer bg-[#ffd21a] font-semibold text-[#0b0d1c] outline-offset-2 hover:bg-[#ffe066] focus-visible:outline-2 focus-visible:outline-[#4fe0ff] disabled:cursor-default disabled:opacity-60"
        >
          {busy ? "One moment…" : "Open a race"}
        </button>
      )}
      <form onSubmit={join} className={code ? "" : "border-t border-[#41527d] pt-5"}>
        {!code && <Field id="code" name="code" label="Or join with a code" maxLength={12} autoComplete="off" autoCapitalize="characters" />}
        {code ? (
          <SubmitButton busy={busy}>Join race</SubmitButton>
        ) : (
          <button type="submit" disabled={busy} className={`${buttonStyle} w-full !text-center disabled:opacity-60`}>
            Join race
          </button>
        )}
      </form>
    </PanelDialog>
  );
}

const LINKS: Record<Racer["link"], string> = {
  ready: "Ready", connecting: "Connecting…", failed: "Can't connect",
};

/** Where players gather before a race, and see the results after it. */
export function RaceDialog({ race, view, onLeave }: { race: Race; view: RaceView; onLeave: () => void }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const { players, hosting, running, results, lost } = view;
  const ready = players.filter((p) => p.link === "ready").length;
  const link = raceLink(view.code);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false); // the link is shown, so it can still be copied by hand
    }
  };

  if (lost) {
    return (
      <PanelDialog label="Race" closeLabel="Back to the track" onClose={onLeave}>
        <h2 className={titleStyle}>You dropped out</h2>
        <p>The connection to the race was lost for too long. You can join again with the same link.</p>
      </PanelDialog>
    );
  }
  return (
    <PanelDialog label="Race" closeLabel="Leave race" beside stay onClose={onLeave}>
      <h2 className={titleStyle}>{results.length > 0 ? "Results" : running ? "A race is on" : "Race friends"}</h2>
      {results.length > 0 && (
        <ol className="mb-5 space-y-1.5 tabular-nums" aria-label="Results">
          {results.map(({ id, name, ms }, i) => (
            <li key={id} className={`flex gap-2 ${id === race.me ? "text-[#ffd21a]" : ""}`}>
              <span className="w-4">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate">{name}</span>
              <span>{ms === null ? "Did not finish" : formatTime(ms / 1000)}</span>
            </li>
          ))}
        </ol>
      )}
      {running ? (
        <p role="status">Waiting for the others to finish.</p>
      ) : (
        <>
          <h3 className="mb-2 text-[#a3b3d6]">Players, {players.length} of {MAX_PLAYERS}</h3>
          <ul className="mb-4 space-y-1.5" aria-label="Players">
            {players.map((p, i) => (
              <li key={p.id} className="flex gap-3">
                <span className="min-w-0 flex-1 truncate">
                  {p.name}{p.me && " (you)"}{i === 0 && <span className="text-[#a3b3d6]">, host</span>}
                </span>
                <span className={p.link === "ready" ? "text-[#7be08a]" : p.link === "failed" ? "text-[#ff9aa8]" : "text-[#a3b3d6]"}>
                  {LINKS[p.link]}
                </span>
              </li>
            ))}
          </ul>
          {players.some((p) => p.link === "failed") && (
            <p className="mb-4 text-xs text-[#ff9aa8]">
              Some networks block direct connections. Try another one, such as a phone&apos;s hotspot.
            </p>
          )}
          {players.length < MAX_PLAYERS && (
            <div className="mb-5">
              <button type="button" className={linkStyle} onClick={copy}>Copy the link for friends</button>
              <span className="float-right">{view.code}</span>
              {copied && <p role="status" className="mt-1.5">Copied.</p>}
              {copied === false && (
                <input
                  readOnly aria-label="Link to this race" value={link} onFocus={(e) => e.currentTarget.select()}
                  className="mt-2 h-9 w-full border border-[#6478a8] bg-[#0c1022] px-2 text-xs outline-none focus:border-[#4fe0ff]"
                />
              )}
            </div>
          )}
          {hosting ? (
            <form onSubmit={(event) => {
              event.preventDefault();
              race.start();
            }}>
              {ready < 2 ? (
                <p role="status">You can start once someone else is ready.</p>
              ) : (
                <SubmitButton busy={false}>{results.length > 0 ? "Race again" : `Start with ${ready} cars`}</SubmitButton>
              )}
              <div className="mt-5">
                <MapChoice
                  circuit={view.circuit} daytime={view.daytime} onChoose={(c, day) => race.chooseMap(c, day)}
                />
              </div>
            </form>
          ) : (
            <p role="status">{players.length > 0 ? "The host picks the map and starts the race." : "Joining…"}</p>
          )}
        </>
      )}
    </PanelDialog>
  );
}

/** Who is ahead, while the race is on. */
export function StandingsPanel({ race }: { race: Race }) {
  const [places, setPlaces] = useState(() => race.standings());
  useEffect(() => {
    let shown = "";
    const refresh = () => {
      const now = race.standings();
      const key = now.map((p) => `${p.id} ${p.here} ${p.ms}`).join();
      if (key !== shown) setPlaces(now);
      shown = key;
    };
    const timer = setInterval(refresh, 250);
    return () => clearInterval(timer);
  }, [race]);
  return (
    <section aria-label="Positions" className={`${panelStyle} pointer-events-none p-3 text-xs sm:p-4 sm:text-sm`}>
      <h2 className="mb-1 font-bold">Positions</h2>
      <ol className="space-y-1">
        {places.map((p, i) => (
          <li key={p.id} className={`flex gap-2 ${p.me ? "text-[#ffd21a]" : ""}`}>
            <span className="w-4">{i + 1}</span>
            <span className="min-w-0 flex-1 truncate">{p.name}</span>
            {p.ms !== null ? <span>Finished</span> : !p.here && <span className="text-[#a3b3d6]">Left</span>}
          </li>
        ))}
      </ol>
    </section>
  );
}

// ---------------------------------------------------------------- the other cars

const TAG_HEIGHT = 64; // pixels

/** A name in a box, to float above a car. */
export function tagTexture(text: string, [back, edge, ink]: [string, string, string]) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  const font = "600 34px ui-monospace, Consolas, Menlo, monospace";
  const letters = [...text];
  const label = letters.length > 18 ? `${letters.slice(0, 17).join("")}…` : text;
  ctx.font = font;
  canvas.width = Math.ceil(ctx.measureText(label).width) + 36;
  canvas.height = TAG_HEIGHT;
  ctx.fillStyle = back;
  ctx.fillRect(0, 0, canvas.width, TAG_HEIGHT);
  ctx.strokeStyle = edge;
  ctx.lineWidth = 3;
  ctx.strokeRect(1.5, 1.5, canvas.width - 3, TAG_HEIGHT - 3);
  ctx.font = font; // resizing the canvas reset it
  ctx.fillStyle = ink;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, canvas.width / 2, TAG_HEIGHT / 2 + 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Sizes a tag for its distance from the camera, so it stays readable up to a point. */
export function fitTag(tag: THREE.Sprite, distance: number, opacity: number) {
  const height = THREE.MathUtils.clamp(distance * 0.032, 0.35, 3);
  const image = tag.material.map!.image as HTMLCanvasElement;
  tag.material.opacity = opacity;
  tag.scale.set((height * image.width) / TAG_HEIGHT, height, 1);
  tag.position.y = 1.7 + height * 0.6;
}

const QUIET_MS = 3000; // a car not heard from for this long is hidden

/** Another player's car. Between messages it carries on the way it was going. */
export function RivalCar({ race, player, name, choice, daytime, spot }: {
  race: Race; player: string; name: string; choice: CarChoice; daytime: boolean; spot: THREE.Texture;
}) {
  const carRef = useRef<THREE.Group>(null);
  const tailRef = useRef<THREE.MeshBasicMaterial>(null);
  const flameRef = useRef<THREE.Group>(null);
  const underglowRef = useRef<THREE.MeshBasicMaterial>(null);
  const tagRef = useRef<THREE.Sprite>(null);
  const tag = useMemo(() => tagTexture(name, ["rgba(8, 20, 38, 0.85)", "#4fe0ff", "#ffffff"]), [name]);
  useEffect(() => () => tag.dispose(), [tag]);

  useFrame(({ camera }, delta) => {
    const rival = race.rivals.get(player);
    const car = carRef.current!;
    const label = tagRef.current!;
    const quiet = rival ? performance.now() - rival.heard : Infinity;
    car.visible = label.visible = quiet < QUIET_MS;
    if (!rival || !car.visible) {
      if (rival) rival.shown = null; // nothing to hit, either
      return;
    }
    const dt = Math.min(delta, 0.1);
    // Work out where it is by now: both clocks started together.
    const age = THREE.MathUtils.clamp((race.clock() - rival.clock) / 1000, 0, 0.35);
    const turned = rival.turning * age;
    const target = {
      x: rival.x + rival.vx * age, z: rival.z + rival.vz * age, heading: rival.heading + turned,
    };
    const shown = rival.shown ?? target;
    const far = Math.hypot(target.x - shown.x, target.z - shown.z) > 12;
    // Ease out the small corrections, on top of its own speed.
    const ease = far ? 1 : 1 - Math.exp(-12 * dt);
    const drift = quiet < 350 ? dt : 0;
    const x = shown.x + rival.vx * drift;
    const z = shown.z + rival.vz * drift;
    const swing = Math.atan2(Math.sin(target.heading - shown.heading), Math.cos(target.heading - shown.heading));
    rival.shown = {
      x: x + (target.x - x) * ease,
      z: z + (target.z - z) * ease,
      heading: shown.heading + swing * ease,
    };
    car.position.set(rival.shown.x, 0.05, rival.shown.z);
    car.rotation.y = -rival.shown.heading;
    const speed = rival.vx * Math.cos(rival.heading) + rival.vz * Math.sin(rival.heading);
    for (const part of car.children) {
      if (part.name !== "steer" && part.name !== "wheel") continue;
      if (part.name === "steer") part.rotation.y = -rival.steer * 0.42;
      part.children[0].rotation.z -= (speed * drift) / WHEEL_RADIUS;
    }
    tailRef.current!.color.set("#ff1428").multiplyScalar(rival.braking ? 4.5 : 1.5);
    flameRef.current!.visible = rival.boosting;
    label.position.set(car.position.x, 0, car.position.z);
    const distance = camera.position.distanceTo(car.position);
    fitTag(label, distance, THREE.MathUtils.clamp((distance - 3) / 4, 0, 1));
  });

  return (
    <group name="rival">
      <Car
        choice={choice} daytime={daytime} carRef={carRef} tailRef={tailRef} flameRef={flameRef}
        underglowRef={underglowRef} spot={spot} rival
      />
      <sprite ref={tagRef}>
        <spriteMaterial map={tag} transparent depthWrite={false} fog={false} />
      </sprite>
    </group>
  );
}
