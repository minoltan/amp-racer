import { useSyncExternalStore } from "react";
import designerCars from "./designer-cars.json";

// The cars only differ in looks. They all drive the same, so lap times stay comparable.
export const MODELS = [
  { id: "vesper", name: "Vesper GT", kind: "Grand tourer" },
  { id: "falcata", name: "Falcata", kind: "Mid-engine supercar" },
  { id: "broadway", name: "Broadway 70", kind: "Classic muscle car" },
] as const;

/** A paint, or a designer car's livery: its body colour, plus an accent for the brakes and rims. */
export type Paint = { id: string; name: string; color: string; accent?: string; backstory?: string };

const STOCK_PAINTS: Paint[] = [
  { id: "taxi", name: "Taxi yellow", color: "#ffae00" },
  { id: "red", name: "Signal red", color: "#d00a14" },
  { id: "blue", name: "Harbour blue", color: "#0d4fd0" },
  { id: "green", name: "Park green", color: "#0d6238" },
  { id: "silver", name: "Steel silver", color: "#b4bbc6" },
  { id: "black", name: "Midnight black", color: "#0b0c10" },
];

/** The cars in cars/*.json, collected by scripts/collect-cars.mjs. Only their looks are used. */
export const DESIGNER_CARS: Paint[] = designerCars;

export const PAINTS: Paint[] = [...STOCK_PAINTS, ...DESIGNER_CARS];
export const isDesignerCar = (paint: Paint) => paint.id.startsWith("designer-");

export type ModelId = (typeof MODELS)[number]["id"];
export type PaintId = string;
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
