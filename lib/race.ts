import { backend, hasBackend, type BackendFunctions } from "./backend";
import { SAMPLES, findCircuit, type CircuitId } from "./circuits";
import { MODELS, PAINTS, type CarChoice } from "./garage";

// A live race for up to three players. Amplify can't hold connections open, so the browsers
// connect straight to each other (WebRTC) and send their cars' positions that way. The database
// is asked every second or so who is in the race, and carries the two messages that set up each
// connection. See migrations/20261219200000_add_races.sql.

export const MAX_PLAYERS = 3;
const COUNTDOWN_MS = 4000;
const SEND_MS = 33; // how often the car's position goes out
const LATE_MS = 60_000; // how long the others have left once someone finishes
const CONNECT_MS = 15_000; // give up on a connection after this, and try again
const TRIES = 3;

// The servers that help browsers on different networks reach each other: STUN, and a TURN relay
// for networks that block a direct connection. /api/ice hands them out, as the TURN credentials
// expire. Until it answers, or if it can't, there is STUN only.
const STUN_ONLY: RTCIceServer[] = [{ urls: "stun:stun.cloudflare.com:3478" }];
const ICE_REFRESH_MS = 60 * 60_000; // at the latest
const ICE_RETRY_MS = 60_000;

/** The servers, and how long until they should be asked for again. */
async function loadIceServers(): Promise<{ servers: RTCIceServer[]; refreshMs: number } | null> {
  try {
    const response = await fetch("/api/ice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const { iceServers, ttl } = await response.json();
    if (!Array.isArray(iceServers) || !iceServers.length) return null;
    // Halfway through their life, so a connection made just before then still has time left.
    const half = Number(ttl) > 0 ? (Number(ttl) * 1000) / 2 : ICE_REFRESH_MS;
    return { servers: iceServers, refreshMs: Math.max(ICE_RETRY_MS, Math.min(ICE_REFRESH_MS, half)) };
  } catch (error) {
    console.error("Could not get the connection servers:", error);
    return null;
  }
}

export type Racer = {
  id: string;
  seat: number;
  name: string;
  car: CarChoice;
  me: boolean;
  link: "ready" | "connecting" | "failed";
};

/** What the page shows. A new object each time something in it changes. */
export type RaceView = {
  code: string;
  circuit: CircuitId;
  daytime: boolean;
  players: Racer[]; // the host first
  hosting: boolean;
  running: boolean;
  finished: boolean; // whether this player has finished, or sat this one out
  round: number; // counts the races in this room
  grid: string[]; // who is in this round, by lane
  results: { id: string; name: string; ms: number | null }[]; // null did not finish
  lost: boolean; // this player has dropped out of the room
};

/** Another player's car, as last heard. */
export type Rival = {
  clock: number; // milliseconds since the start, when it was sent
  heard: number; // performance.now() when it arrived
  x: number; z: number; heading: number;
  vx: number; vz: number;
  turning: number; // radians a second
  steer: number;
  boosting: boolean; braking: boolean;
  progress: number; // sections of track covered since the start line
  // Where it was last drawn, which is also where it can be hit
  shown: { x: number; z: number; heading: number } | null;
};

export type Driven = {
  x: number; z: number; heading: number; vx: number; vz: number; steer: number;
  boosting: boolean; braking: boolean; progress: number;
};

type Link = {
  pc: RTCPeerConnection;
  fast: RTCDataChannel; // positions, where a lost one doesn't matter
  sure: RTCDataChannel; // everything else
  offer: string; // which attempt this is, so a late answer to an old one is ignored
  since: number;
  ready: boolean;
  delay: number; // the quickest round trip so far, in milliseconds
};

type Synced = {
  circuit: string; daytime: boolean; open: boolean;
  players: { id: string; seat: number; name: string; car: string }[];
  inbox: { from: string; data: string }[];
};
type Message =
  | { t: "ping" | "pong"; at: number }
  | { t: "go"; round: number; circuit: string; daytime: boolean; grid: string[]; in: number }
  | { t: "finish"; round: number; ms: number }
  | { t: "over"; round: number }
  | { t: "left" };

const packCar = (car: CarChoice) => `${car.model}/${car.paint}`;
function unpackCar(text: string): CarChoice {
  const [model, paint] = text.split("/");
  return {
    model: MODELS.find((m) => m.id === model)?.id ?? MODELS[0].id,
    paint: PAINTS.find((p) => p.id === paint)?.id ?? PAINTS[0].id,
  };
}

const SEAT_KEY = "amp-racer:seat"; // this tab's place in a race, so a reload can take it again
function savedSeat(): string | null {
  try {
    return sessionStorage.getItem(SEAT_KEY);
  } catch {
    return null;
  }
}
function saveSeat(player: string) {
  try {
    sessionStorage.setItem(SEAT_KEY, player);
  } catch {
    // Then a reload has to wait for the old place to time out.
  }
}

type RaceCall = "create_race" | "join_race" | "sync_race" | "update_race" | "leave_race";

/** Calls one of the database's race functions, or the stand-in for them under `npm run dev`. */
async function ask<Name extends RaceCall>(name: Name, args: BackendFunctions[Name]["Args"]): Promise<{
  data: BackendFunctions[Name]["Returns"] | null;
  error: { code?: string; message: string } | null;
}> {
  if (hasBackend) {
    const { data, error } = await backend().rpc(name, args as never);
    return { data: data as BackendFunctions[Name]["Returns"] | null, error };
  }
  try {
    const response = await fetch("/api/local-race", { method: "POST", body: JSON.stringify({ name, args }) });
    if (!response.ok) return { data: null, error: { message: `status ${response.status}` } };
    return { data: (await response.json()).data, error: null };
  } catch (error) {
    return { data: null, error: { message: String(error) } };
  }
}

export type JoinProblem = "not_found" | "started" | "full" | "too_many" | "failed";

/** Opens a race with the player in it. */
export async function createRace(circuit: CircuitId, daytime: boolean, car: CarChoice): Promise<Race | JoinProblem> {
  const { data, error } = await ask("create_race", {
    on_circuit: circuit, in_daytime: daytime, my_car: packCar(car),
  });
  if (error) {
    console.error("Could not create the race:", error.code, error.message);
    return "failed";
  }
  if (!data?.[0]) return "too_many";
  return new Race(data[0].code, data[0].player, circuit, daytime, car);
}

/** Joins the race with this code. */
export async function joinRace(
  code: string, circuit: CircuitId, daytime: boolean, car: CarChoice,
): Promise<Race | JoinProblem> {
  const { data, error } = await ask("join_race", {
    race_code: code, my_car: packCar(car), old_player: savedSeat(),
  });
  if (error || !data?.[0]) {
    console.error("Could not join the race:", error?.code, error?.message);
    return "failed";
  }
  const { player, problem } = data[0];
  if (!player) return problem as JoinProblem;
  return new Race(code.trim().toUpperCase(), player, circuit, daytime, car);
}

export class Race {
  /** The other cars in this round. The game loop reads and draws these every frame. */
  readonly rivals = new Map<string, Rival>();
  /** When this round starts, on performance.now()'s clock. */
  goAt = Infinity;

  private view: RaceView;
  private listeners = new Set<() => void>();
  private links = new Map<string, Link>();
  private tries = new Map<string, number>();
  private outbox = new Map<string, string>();
  private times = new Map<string, number>(); // finishing times in this round
  private names = new Map<string, string>(); // of this round, including those who have left
  private gone = new Set<string>(); // players who said they were leaving
  private progress = 0;
  private lastSent = 0;
  private firstFinish = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private syncing = false;
  private closed = false;
  private iceServers = STUN_ONLY;
  private iceDue = 0; // when to ask /api/ice again, on performance.now()'s clock

  constructor(
    readonly code: string, readonly me: string, circuit: CircuitId, daytime: boolean, private car: CarChoice,
  ) {
    saveSeat(me);
    this.view = {
      code, circuit, daytime, players: [], hosting: false, running: false, finished: false, round: 0,
      grid: [], results: [], lost: false,
    };
    this.sync();
    window.addEventListener("pagehide", this.sayGoodbye);
  }

  // ------------------------------------------------------------ for the page

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  getView = () => this.view;

  private change(change: Partial<RaceView>) {
    this.view = { ...this.view, ...change };
    this.listeners.forEach((listener) => listener());
  }

  /** The host picks the map. */
  chooseMap(circuit: CircuitId, daytime: boolean) {
    if (!this.view.hosting || this.view.running) return;
    this.change({ circuit, daytime });
    this.saveRoom();
  }

  /** The host starts a round with everyone who is connected. */
  start() {
    const { hosting, running, players, circuit, daytime, round } = this.view;
    if (!hosting || running) return;
    const grid = players.filter((p) => p.me || p.link === "ready").sort((a, b) => a.seat - b.seat).map((p) => p.id);
    if (grid.length < 2) return;
    this.tell({ t: "go", round: round + 1, circuit, daytime, grid, in: COUNTDOWN_MS });
    this.begin(round + 1, circuit, daytime, grid, COUNTDOWN_MS);
    this.saveRoom();
  }

  leave() {
    if (this.closed) return;
    this.sayGoodbye();
    this.close();
    ask("leave_race", { me: this.me }).then(({ error }) => {
      if (error) console.error("Could not leave the race:", error.code, error.message);
    });
  }

  /** Who is ahead right now, best first. */
  standings() {
    const place = (id: string) => ({
      id,
      name: this.names.get(id) ?? "Player",
      me: id === this.me,
      ms: this.times.get(id) ?? null,
      here: id === this.me || this.isHere(id),
      progress: id === this.me ? this.progress : (this.rivals.get(id)?.progress ?? -SAMPLES),
    });
    return this.view.grid.map(place).sort((a, b) =>
      (a.ms ?? Infinity) - (b.ms ?? Infinity) || Number(b.here) - Number(a.here) || b.progress - a.progress);
  }

  // ------------------------------------------------------------ for the game loop

  /** Milliseconds since the start. Below zero during the countdown. */
  clock = () => performance.now() - this.goAt;

  /** Sends where this player's car is. Called every frame. */
  drive(car: Driven) {
    this.progress = car.progress;
    const now = performance.now();
    if (now - this.lastSent < SEND_MS) return;
    this.lastSent = now;
    const data = new Float32Array([
      this.view.round, now - this.goAt, car.x, car.z, car.heading, car.vx, car.vz, car.steer,
      Number(car.boosting) + 2 * Number(car.braking), car.progress,
    ]);
    for (const { fast } of this.links.values()) {
      // Behind already: drop this one rather than queue it.
      if (fast.readyState === "open" && fast.bufferedAmount < 2000) fast.send(data);
    }
  }

  /** This player has finished the round. */
  finish() {
    if (!this.view.running || this.view.finished) return;
    const ms = this.clock();
    this.tell({ t: "finish", round: this.view.round, ms });
    this.change({ finished: true });
    this.finished(this.me, ms);
  }

  // ------------------------------------------------------------ the round

  private begin(round: number, circuit: CircuitId, daytime: boolean, grid: string[], wait: number) {
    this.goAt = performance.now() + wait;
    this.rivals.clear();
    this.times.clear();
    this.firstFinish = 0;
    this.progress = -SAMPLES;
    this.names = new Map(this.view.players.map((p) => [p.id, p.name]));
    this.change({
      round, circuit, daytime, grid, running: true, finished: !grid.includes(this.me), results: [],
    });
  }

  private finished(id: string, ms: number) {
    if (!this.view.grid.includes(id) || this.times.has(id)) return;
    this.times.set(id, ms);
    this.firstFinish ||= performance.now();
    this.change({ results: this.resultsSoFar(false) });
    this.checkOver();
  }

  private resultsSoFar(over: boolean) {
    return this.standings()
      .filter((s) => over || s.ms !== null)
      .map(({ id, name, ms }) => ({ id, name, ms }));
  }

  // The host calls the end: when nobody is still driving, or the last ones took too long.
  private checkOver() {
    const { running, hosting, grid, round } = this.view;
    if (!running || !hosting) return;
    const driving = grid.filter((id) => !this.times.has(id) && (id === this.me || this.isHere(id)));
    const late = this.firstFinish > 0 && performance.now() - this.firstFinish > LATE_MS;
    if (driving.length > 0 && !late) return;
    this.tell({ t: "over", round });
    this.over();
  }

  private over() {
    this.change({ running: false, finished: true, results: this.resultsSoFar(true) });
    if (this.view.hosting) this.saveRoom();
  }

  private isHere = (id: string) => !this.gone.has(id) && Boolean(this.links.get(id)?.ready);

  // ------------------------------------------------------------ the database

  private saveRoom() {
    const { circuit, daytime, running } = this.view;
    this.savedAt = performance.now();
    ask("update_race", {
      me: this.me, on_circuit: circuit, in_daytime: daytime, is_open: !running,
    }).then(({ error }) => {
      if (error) console.error("Could not update the race:", error.code, error.message);
    });
  }
  private savedAt = -Infinity;

  private async sync() {
    clearTimeout(this.timer);
    if (this.closed || this.syncing) return;
    this.syncing = true;
    // Connections are only made after a sync, so they always get fresh credentials.
    if (performance.now() >= this.iceDue) {
      const loaded = await loadIceServers();
      if (loaded) this.iceServers = loaded.servers;
      this.iceDue = performance.now() + (loaded?.refreshMs ?? ICE_RETRY_MS);
      if (this.closed) return;
    }
    const outbox = [...this.outbox].map(([to, data]) => ({ to, data }));
    this.outbox.clear();
    const asked = performance.now();
    const { data, error } = await ask("sync_race", { me: this.me, my_car: packCar(this.car), outbox });
    this.syncing = false;
    if (this.closed) return;
    if (error) {
      // Offline for a moment, perhaps. Send the messages again next time.
      console.error("Could not reach the race:", error.code, error.message);
      for (const { to, data: text } of outbox) if (!this.outbox.has(to)) this.outbox.set(to, text);
    } else if (!data) {
      this.close();
      this.change({ lost: true });
      return;
    } else {
      this.update(data as Synced, asked);
    }
    this.look();
    const settled = this.view.running && this.view.players.every((p) => p.link === "ready");
    this.timer = setTimeout(() => this.sync(), this.outbox.size ? 50 : settled ? 4000 : 1000);
  }

  private update({ circuit, daytime, open, players: listed, inbox }: Synced, asked: number) {
    // Someone whose requests fail for a while isn't listed, but may well still be connected.
    const keep = this.view.players.filter((p) => !p.me && this.isHere(p.id) && !listed.some((l) => l.id === p.id));
    const players = [
      ...listed.filter((p) => !this.gone.has(p.id)).map((p): Racer => ({
        id: p.id, seat: p.seat, name: p.name, car: unpackCar(p.car), me: p.id === this.me, link: "connecting",
      })),
      ...keep,
    ];
    for (const id of this.links.keys()) if (!players.some((p) => p.id === id)) this.unlink(id);
    const hosting = players[0]?.id === this.me;
    const change: Partial<RaceView> = { players: players.map((p) => ({ ...p, link: this.linkOf(p.id) })), hosting };
    // The host's own choices are newer than what this answer says.
    if (!this.view.running && !(hosting && this.savedAt > -Infinity) && asked > this.savedAt) {
      Object.assign(change, { circuit: findCircuit(circuit).id, daytime });
    }
    this.change(change);
    // The last race is over, but the database wasn't told.
    if (hosting && !open && !this.view.running && asked > this.savedAt) this.saveRoom();

    // Whoever joined later calls the ones before them.
    const mine = players.findIndex((p) => p.me);
    players.slice(0, Math.max(mine, 0)).forEach(({ id }) => {
      if (!this.links.has(id) && (this.tries.get(id) ?? 0) < TRIES) this.call(id);
    });
    for (const { from, data } of inbox) if (players.some((p) => p.id === from)) this.receive(from, data);
  }

  private linkOf(id: string): Racer["link"] {
    if (id === this.me || this.links.get(id)?.ready) return "ready";
    return (this.tries.get(id) ?? 0) >= TRIES && !this.links.has(id) ? "failed" : "connecting";
  }

  private refreshLinks() {
    const players = this.view.players.map((p) => ({ ...p, link: this.linkOf(p.id) }));
    if (players.some((p, i) => p.link !== this.view.players[i].link)) this.change({ players });
  }

  // Regular checks that nothing is stuck
  private look() {
    for (const [id, link] of this.links) {
      const dead = ["failed", "closed"].includes(link.pc.connectionState);
      if (dead || (!link.ready && performance.now() - link.since > CONNECT_MS)) {
        this.unlink(id);
        this.tries.set(id, (this.tries.get(id) ?? 0) + 1);
      }
    }
    this.refreshLinks();
    this.tell({ t: "ping", at: performance.now() });
    this.checkOver();
  }

  // ------------------------------------------------------------ connections

  private link(id: string, offer: string): Link {
    this.unlink(id);
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const fast = pc.createDataChannel("fast", { negotiated: true, id: 0, ordered: false, maxRetransmits: 0 });
    const sure = pc.createDataChannel("sure", { negotiated: true, id: 1 });
    const link: Link = { pc, fast, sure, offer, since: performance.now(), ready: false, delay: Infinity };
    this.links.set(id, link);
    const current = () => this.links.get(id) === link;
    fast.binaryType = "arraybuffer";
    fast.onmessage = ({ data }) => current() && this.hear(id, data);
    sure.onmessage = ({ data }) => current() && this.listen(id, link, data);
    sure.onopen = () => {
      if (!current()) return;
      link.ready = true;
      this.tries.delete(id);
      this.refreshLinks();
      for (let k = 0; k < 4; k++) setTimeout(() => this.tell({ t: "ping", at: performance.now() }, id), k * 150);
    };
    sure.onclose = () => {
      if (!current()) return;
      this.unlink(id);
      this.refreshLinks();
      this.checkOver();
      this.sync(); // find out whether they left, and reconnect if not
    };
    return link;
  }

  private unlink(id: string) {
    const link = this.links.get(id);
    this.links.delete(id);
    link?.pc.close();
  }

  // Once every way of reaching this browser is known, so that one message holds them all
  private async describe(link: Link) {
    await link.pc.setLocalDescription();
    if (link.pc.iceGatheringState !== "complete") {
      await new Promise<void>((done) => {
        const timer = setTimeout(done, 4000); // a TURN relay over TCP can take a while
        link.pc.addEventListener("icegatheringstatechange", () => {
          if (link.pc.iceGatheringState !== "complete") return;
          clearTimeout(timer);
          done();
        });
      });
    }
    return link.pc.localDescription!.sdp;
  }

  private post(to: string, message: { t: "offer" | "answer"; offer: string; sdp: string }) {
    this.outbox.set(to, JSON.stringify(message));
    this.sync();
  }

  private async call(id: string) {
    const link = this.link(id, Math.random().toString(36).slice(2));
    try {
      const sdp = await this.describe(link);
      if (this.links.get(id) === link) this.post(id, { t: "offer", offer: link.offer, sdp });
    } catch (error) {
      console.error("Could not call another player:", error);
    }
  }

  private async receive(from: string, text: string) {
    try {
      const { t, offer, sdp } = JSON.parse(text);
      if (t === "offer") {
        const link = this.link(from, offer);
        await link.pc.setRemoteDescription({ type: "offer", sdp });
        const answer = await this.describe(link);
        if (this.links.get(from) === link) this.post(from, { t: "answer", offer, sdp: answer });
      } else if (t === "answer") {
        const link = this.links.get(from);
        if (link?.offer === offer) await link!.pc.setRemoteDescription({ type: "answer", sdp });
      }
    } catch (error) {
      console.error("Could not connect to another player:", error);
    }
  }

  // ------------------------------------------------------------ messages between browsers

  private tell(message: Message, only?: string) {
    const text = JSON.stringify(message);
    for (const [id, { sure }] of this.links) {
      if ((!only || only === id) && sure.readyState === "open") sure.send(text);
    }
  }

  private listen(from: string, link: Link, text: string) {
    let message: Message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    const fromHost = this.view.players[0]?.id === from;
    switch (message.t) {
      case "ping":
        this.tell({ t: "pong", at: message.at }, from);
        break;
      case "pong":
        link.delay = Math.min(link.delay, performance.now() - message.at);
        break;
      case "go":
        if (fromHost && message.round > this.view.round && Array.isArray(message.grid)) {
          // It left the host half a round trip ago.
          const late = Number.isFinite(link.delay) ? link.delay / 2 : 0;
          const grid = message.grid.slice(0, MAX_PLAYERS).map(String);
          const wait = Math.min(Math.max(Number(message.in) || 0, 0), COUNTDOWN_MS) - late;
          this.begin(message.round, findCircuit(message.circuit).id, Boolean(message.daytime), grid, wait);
        }
        break;
      case "finish":
        if (message.round === this.view.round && message.ms > 0) this.finished(from, message.ms);
        break;
      case "over":
        if (fromHost && this.view.running && message.round === this.view.round) this.over();
        break;
      case "left":
        this.gone.add(from);
        this.unlink(from);
        this.drop(from);
        break;
    }
  }

  private drop(id: string) {
    const players = this.view.players.filter((p) => p.id !== id);
    const hosting = players[0]?.id === this.me;
    this.change({ players, hosting });
    // The room needs this player to open it again if the old host left while it was closed.
    if (hosting && !this.view.running) this.saveRoom();
    this.checkOver();
  }

  private hear(from: string, data: unknown) {
    if (!(data instanceof ArrayBuffer) || data.byteLength !== 40) return;
    const values = new Float32Array(data);
    if (!values.every(Number.isFinite)) return;
    const [round, clock, x, z, heading, vx, vz, steer, flags, progress] = values;
    if (round !== this.view.round || !this.view.grid.includes(from)) return;
    const last = this.rivals.get(from);
    if (last && clock <= last.clock) return; // arrived out of order
    const gap = last ? (clock - last.clock) / 1000 : 0;
    const turned = last ? Math.atan2(Math.sin(heading - last.heading), Math.cos(heading - last.heading)) : 0;
    this.rivals.set(from, {
      clock, heard: performance.now(), x, z, heading, vx, vz, steer, progress,
      turning: gap > 0 && gap < 0.3 ? Math.max(-3, Math.min(3, turned / gap)) : 0,
      boosting: (flags & 1) > 0, braking: (flags & 2) > 0,
      shown: last?.shown ?? null,
    });
  }

  private sayGoodbye = () => this.tell({ t: "left" });

  private close() {
    this.closed = true;
    clearTimeout(this.timer);
    window.removeEventListener("pagehide", this.sayGoodbye);
    // Let the goodbye out first.
    const links = [...this.links.values()];
    this.links.clear();
    setTimeout(() => links.forEach(({ pc }) => pc.close()), 300);
  }
}

export const raceLink = (code: string) => `${window.location.origin}/?race=${code}`;
