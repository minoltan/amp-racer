import { useSyncExternalStore } from "react";

// Day or night, remembered in this browser. It only changes the looks, never the driving.
const KEY = "amp-racer:daytime";

let daytime: boolean | undefined;
const listeners = new Set<() => void>();

function current() {
  if (daytime !== undefined) return daytime;
  try {
    daytime = localStorage.getItem(KEY) === "day";
  } catch {
    daytime = false;
  }
  return daytime;
}

export function chooseDaytime(day: boolean) {
  daytime = day;
  try {
    localStorage.setItem(KEY, day ? "day" : "night");
  } catch {
    // Without storage, the choice only lasts for this visit.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Whether the player has chosen day. */
export const useDaytime = () => useSyncExternalStore(subscribe, current, () => false);
