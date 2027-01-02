import { useSyncExternalStore } from "react";

// The cars only differ in looks. They all drive the same, so lap times stay comparable.
export const MODELS = [
  { id: "vesper", name: "Vesper GT", kind: "Grand tourer" },
  { id: "falcata", name: "Falcata", kind: "Mid-engine supercar" },
  { id: "broadway", name: "Broadway 70", kind: "Classic muscle car" },
] as const;

export const PAINTS = [
  { id: "taxi", name: "Taxi yellow", color: "#ffae00" },
  { id: "red", name: "Signal red", color: "#d00a14" },
  { id: "blue", name: "Harbour blue", color: "#0d4fd0" },
  { id: "green", name: "Park green", color: "#0d6238" },
  { id: "silver", name: "Steel silver", color: "#b4bbc6" },
  { id: "black", name: "Midnight black", color: "#0b0c10" },
] as const;

export type ModelId = (typeof MODELS)[number]["id"];
export type PaintId = (typeof PAINTS)[number]["id"];
export type CarChoice = { model: ModelId; paint: PaintId };

const KEY = "amp-racer:car";
const DEFAULT: CarChoice = { model: "vesper", paint: "taxi" };

let choice: CarChoice | undefined;
const listeners = new Set<() => void>();

function current(): CarChoice {
  if (choice) return choice;
  let saved: Partial<CarChoice> | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    // Unreadable, so start with the default.
  }
  choice = {
    model: MODELS.find((m) => m.id === saved?.model)?.id ?? DEFAULT.model,
    paint: PAINTS.find((p) => p.id === saved?.paint)?.id ?? DEFAULT.paint,
  };
  return choice;
}

/** Changes the player's car, and remembers it in this browser. */
export function chooseCar(change: Partial<CarChoice>) {
  choice = { ...current(), ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(choice));
  } catch {
    // Without storage, the choice only lasts for this visit.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The player's car. */
export const useCarChoice = () => useSyncExternalStore(subscribe, current, () => DEFAULT);
