"use client";

import type { ReactNode, RefObject } from "react";
import { useFrame } from "@react-three/fiber";
import { CIRCUITS, SAMPLES, type Circuit, type CircuitId } from "@/lib/circuits";
import { MAX_PLAYERS, type Race } from "@/lib/race";
import { PAD } from "@/lib/world";
import { PanelDialog, optionStyle, titleStyle } from "./auth-ui";
import type { Intruder } from "./city";

/** A circuit seen from above, with its boost pads and start line. */
export function Outline({ circuit, className, children }: {
  circuit: Circuit;
  className: string;
  children?: ReactNode; // drawn on top, in metres
}) {
  const { track, tangents, pads } = circuit;
  const xs = track.map((p) => p.x);
  const zs = track.map((p) => p.z);
  const margin = 26; // room for the car marks
  const left = Math.min(...xs) - margin;
  const top = Math.min(...zs) - margin;
  const box = [left, top, Math.max(...xs) + margin - left, Math.max(...zs) + margin - top];
  const point = (x: number, z: number) => `${x.toFixed(1)} ${z.toFixed(1)}`;
  // A short line across the track
  const tick = (i: number, reach: number) => {
    const { x, z } = track[i];
    const t = tangents[i];
    return `M${point(x - t.z * reach, z + t.x * reach)}L${point(x + t.z * reach, z - t.x * reach)}`;
  };
  return (
    <svg
      viewBox={box.map((n) => n.toFixed(1)).join(" ")}
      role="img"
      aria-label={`Outline of the ${circuit.name} track`}
      className={className}
      fill="none"
    >
      <path
        d={`M${track.filter((_, i) => i % 4 === 0).map((p) => point(p.x, p.z)).join("L")}Z`}
        stroke="#4fe0ff" strokeWidth={6} strokeLinejoin="round"
      />
      <path
        d={pads.map((pad) => tick(Math.round(pad * SAMPLES), 11)).join("")}
        stroke={PAD.color} strokeWidth={10}
      />
      <path d={tick(0, 16)} stroke="#ffffff" strokeWidth={6} />
      {children}
    </svg>
  );
}

/**
 * Marks for the cars on an outline: an arrow for the player, and a dot for each other car. The
 * game loop moves them, through MapMarks.
 */
export function CarMarks({ marksRef }: { marksRef: RefObject<SVGGElement | null> }) {
  return (
    <g ref={marksRef} aria-hidden>
      {Array.from({ length: MAX_PLAYERS - 1 }, (_, i) => (
        <circle key={i} r={10} fill="#ff9a3d" stroke="#070a14" strokeWidth={4} visibility="hidden" />
      ))}
      <path d="M23 0L-15 -16L-7 0L-15 16Z" fill="#ff4f9a" stroke="#ffffff" strokeWidth={4} strokeLinejoin="round" visibility="hidden" />
    </g>
  );
}

/** Keeps CarMarks up to date. Goes in the scene, after everything that moves a car. */
export function MapMarks({ marksRef, intruder, race }: {
  marksRef: RefObject<SVGGElement | null>;
  intruder: Intruder;
  race: Race | null;
}) {
  useFrame(() => {
    const marks = marksRef.current;
    if (!marks) return; // a dialog is open
    const put = (mark: Element, at: { x: number; z: number; heading: number } | null | undefined) => {
      mark.setAttribute("visibility", at ? "visible" : "hidden");
      if (!at) return;
      const degrees = (at.heading * 180) / Math.PI;
      mark.setAttribute("transform", `translate(${at.x.toFixed(1)} ${at.z.toFixed(1)}) rotate(${degrees.toFixed(0)})`);
    };
    const rivals = race ? [...race.rivals.values()] : [];
    const me = marks.children.length - 1;
    for (let i = 0; i < me; i++) put(marks.children[i], rivals[i]?.shown);
    put(marks.children[me], intruder.current);
  });
  return null;
}

/** The maps, and day or night. */
export function MapChoice({ circuit, daytime, onChoose }: {
  circuit: CircuitId;
  daytime: boolean;
  onChoose: (circuit: CircuitId, daytime: boolean) => void;
}) {
  return (
    <>
      <fieldset className="mb-5">
        <legend className="mb-2 text-[#a3b3d6]">Map</legend>
        <div className="flex flex-col gap-2">
          {CIRCUITS.map((c) => (
            <label key={c.id} className={`${optionStyle} flex items-center gap-3 px-3 py-2`}>
              <input
                type="radio" name="map" className="sr-only"
                checked={circuit === c.id} onChange={() => onChoose(c.id, daytime)}
              />
              <Outline circuit={c} className="h-11 w-14 shrink-0" />
              <span className="min-w-0">
                <span className="block font-bold">{c.place}</span>
                <span className="block text-xs text-[#a3b3d6]">
                  {c.name}, {(c.length / 1000).toFixed(1)} km, {c.laps === 1 ? "1 lap" : `${c.laps} laps`}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-2 text-[#a3b3d6]">Time of day</legend>
        <div className="grid grid-cols-2 gap-2">
          {[true, false].map((day) => (
            <label key={String(day)} className={`${optionStyle} px-3 py-2 text-center`}>
              <input
                type="radio" name="daytime" className="sr-only"
                checked={daytime === day} onChange={() => onChoose(circuit, day)}
              />
              {day ? "Day" : "Night"}
            </label>
          ))}
        </div>
      </fieldset>
    </>
  );
}

/** Picks the map. The camera flies over it meanwhile, so every choice shows at once. */
export function MapDialog({ onClose, ...choice }: Parameters<typeof MapChoice>[0] & { onClose: () => void }) {
  return (
    <PanelDialog label="Choose a map" closeLabel="Back to the track" beside onClose={onClose}>
      <h2 className={titleStyle}>Choose a map</h2>
      <MapChoice {...choice} />
    </PanelDialog>
  );
}
