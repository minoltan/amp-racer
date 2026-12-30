"use client";

import { useEffect, useState } from "react";
import { hasBackend } from "@/lib/backend";
import type { CircuitId } from "@/lib/circuits";
import { lapKey, type Ghost, type Lap } from "@/lib/ghosts";
import { LAP_SAVED, formatTime, loadGhosts, loadLeaderboard } from "@/lib/lap-times";
import { panelStyle } from "./auth-ui";

const REFRESH_MS = 5000; // the backend has no push channel, so ask again
const NO_GHOSTS: Ghost[] = [];

type Board = { key: string; laps: Lap[] | null };

const sameLaps = (a: Lap[] | null, b: Lap[] | null) =>
  a?.map(lapKey).join("\n") === b?.map(lapKey).join("\n");

/**
 * A circuit's top 10 and its ghosts, kept up to date while the page is visible. With a group's id,
 * only its players.
 */
export function useLeaderboard(circuit: CircuitId, group: string | null) {
  const key = `${circuit} ${group}`;
  const [board, setBoard] = useState<Board>();
  const [loaded, setLoaded] = useState<{ key: string; ghosts: Ghost[] }>();

  useEffect(() => {
    let newest = 0; // ignores replies that arrive out of order, or after leaving
    const load = async () => {
      if (document.hidden) return;
      const request = ++newest;
      const laps = await loadLeaderboard(circuit, group);
      if (request !== newest) return;
      setBoard((old) => {
        if (old?.key !== key) return { key, laps };
        // Keep the last good list through a failed refresh.
        return laps === null || sameLaps(old.laps, laps) ? old : { key, laps };
      });
    };
    load();
    const timer = hasBackend ? setInterval(load, REFRESH_MS) : undefined;
    window.addEventListener(LAP_SAVED, load);
    document.addEventListener("visibilitychange", load);
    return () => {
      newest = -1;
      clearInterval(timer);
      window.removeEventListener(LAP_SAVED, load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [circuit, group, key]);

  // The ghosts are much bigger than the list, so fetch them only when it changes.
  useEffect(() => {
    if (board?.key !== key || !board.laps) return;
    let current = true;
    let retry: ReturnType<typeof setTimeout>;
    const load = async () => {
      const ghosts = await loadGhosts(circuit, group);
      if (!current) return;
      if (ghosts) setLoaded({ key, ghosts });
      else retry = setTimeout(load, REFRESH_MS);
    };
    load();
    return () => {
      current = false;
      clearTimeout(retry);
    };
  }, [board, circuit, group, key]);

  return {
    laps: board?.key === key ? board.laps : undefined, // undefined while loading
    ghosts: loaded?.key === key ? loaded.ghosts : NO_GHOSTS,
  };
}

export function LeaderboardPanel({ laps, group }: {
  laps: Lap[] | null | undefined;
  group: string | null; // its name, or null for everyone
}) {
  return (
    <section
      aria-label="Leaderboard"
      className={`${panelStyle} pointer-events-none p-3 text-xs sm:p-4 sm:text-sm`}
    >
      <div className="mb-1 flex justify-between gap-2">
        <h2 className={`font-bold ${group ? "min-w-0 truncate" : "shrink-0"}`}>{group ?? "Top 10"}</h2>
        <p className="text-[#c9a4ff]">{hasBackend ? "Live" : "This browser"}</p>
      </div>
      {laps === undefined && <p>Loading…</p>}
      {laps === null && <p>The leaderboard couldn&apos;t be loaded.</p>}
      {laps?.length === 0 && <p>No lap times yet.</p>}
      <ol className="tabular-nums">
        {laps?.map((lap, i) => (
          <li key={lapKey(lap)} className="flex items-baseline gap-2 leading-6">
            <span className="w-5 shrink-0 text-right text-[#4fe0ff]">{i + 1}</span>
            <span className="min-w-0 flex-1 truncate">{lap.player}</span>
            <span>{formatTime(lap.lap_time_ms / 1000)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
