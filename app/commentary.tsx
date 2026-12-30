"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CircuitId } from "@/lib/circuits";
import type { CommentaryRequest, Moment, Speaker } from "@/lib/commentary";
import { panelStyle } from "./auth-ui";

type Line = { speaker: Speaker; line: string };

const PAUSE_MS = 6500; // from one line to the next
const MIN_GAP_MS = 3200; // between requests: the server refuses quicker ones
const STALE_MS = 3000; // older moments aren't worth mentioning
const MAX_FAILURES = 3; // in a row, then the booth goes quiet
// A drift usually ends in a boost, so it has to outrank one to be heard.
const PRIORITY: Record<Moment["event"], number> = { boost: 0, drift: 1, pacer: 2, start: 3, lap: 4 };

// One race's commentary. Holds the most important recent moment until it's time to speak.
function openBooth(circuit: CircuitId, show: (line: Line | null) => void) {
  const closed = new AbortController();
  let speaker: Speaker = "HANK";
  let previous = "";
  let waiting: (Moment & { at: number }) | null = null;
  let busy = false; // asking, or pausing after a line
  let resting = false; // the pausing part
  let off = false; // not set up, or signed out: asking again won't help
  let failures = 0;
  let askedAt = 0;
  let pacerLap = 0; // last lap with a call about the pacer, so there's only one per lap
  let pauseTimer: ReturnType<typeof setTimeout>;
  let hideTimer: ReturnType<typeof setTimeout>;

  const isStale = (moment: Moment & { at: number }) =>
    moment.event !== "lap" && Date.now() - moment.at > STALE_MS;

  const ask = async (body: CommentaryRequest): Promise<Line | null> => {
    try {
      const reply = await fetch("/api/commentary", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: closed.signal,
      });
      if (reply.status === 503 || reply.status === 401) off = true;
      return reply.ok ? await reply.json() : null;
    } catch {
      return null;
    }
  };

  const speak = async () => {
    if (busy || off || !waiting) return;
    // After repeated failures, only finished laps are still worth a try.
    if (failures >= MAX_FAILURES && waiting.event !== "lap") return;
    const { at, ...moment } = waiting;
    const stale = isStale({ ...moment, at });
    waiting = null;
    if (stale) return;
    if (moment.event === "pacer") pacerLap = moment.lap;
    busy = true;
    askedAt = Date.now();
    const line = await ask({ ...moment, circuit, speaker, previous });
    if (closed.signal.aborted) return;
    if (line) {
      failures = 0;
      previous = line.line;
      speaker = speaker === "HANK" ? "PIXEL" : "HANK";
      show(line);
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => show(null), 5500);
    } else {
      failures++;
    }
    speakAfter(PAUSE_MS);
  };

  // A finished lap doesn't wait for the whole pause.
  const speakAfter = (pause: number) => {
    clearTimeout(pauseTimer);
    resting = true;
    const soonest = askedAt + MIN_GAP_MS - Date.now();
    pauseTimer = setTimeout(() => {
      resting = busy = false;
      speak();
    }, waiting?.event === "lap" ? Math.max(0, soonest) : pause);
  };

  return {
    report(moment: Moment) {
      if (moment.event === "start") pacerLap = 0;
      if (moment.event === "pacer" && moment.lap === pacerLap) return;
      if (waiting && !isStale(waiting) && PRIORITY[waiting.event] > PRIORITY[moment.event]) return;
      waiting = { ...moment, at: Date.now() };
      if (resting && moment.event === "lap") speakAfter(0);
      else speak();
    },
    close() {
      closed.abort();
      clearTimeout(pauseTimer);
      clearTimeout(hideTimer);
      show(null);
    },
  };
}

/** HANK and PIXEL take turns on the moments reported to them. Every finished lap gets a line. */
export function useCommentary(circuit: CircuitId, racing: boolean) {
  const [line, setLine] = useState<Line | null>(null);
  const boothRef = useRef<ReturnType<typeof openBooth>>(null);

  useEffect(() => {
    if (!racing) return;
    const booth = openBooth(circuit, setLine);
    boothRef.current = booth;
    return () => {
      boothRef.current = null;
      booth.close();
    };
  }, [circuit, racing]);

  const report = useCallback((moment: Moment) => boothRef.current?.report(moment), []);
  return { line, report };
}

export function Subtitles({ line }: { line: Line | null }) {
  return (
    <div aria-live="polite" aria-label="Commentary" className="mx-4 max-w-3xl">
      {line && (
        <p className={`${panelStyle} text-balance px-4 py-2 text-sm sm:text-base`}>
          <span className={`font-bold ${line.speaker === "HANK" ? "text-[#ffd21a]" : "text-[#ff7ab8]"}`}>
            {line.speaker}
          </span>{" "}
          {line.line}
        </p>
      )}
    </div>
  );
}
