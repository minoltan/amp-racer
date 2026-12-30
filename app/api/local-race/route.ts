import { hasBackend } from "@/lib/backend";

// Stands in for the race functions in migrations/20261219200000_add_races.sql, so that
// `npm run dev` can try out races in two or three windows without a database. It keeps
// everything in memory, knows nobody's name, and doesn't exist once deployed.

type Player = { id: string; seat: number; name: string; car: string; seen: number };
type Room = {
  code: string; circuit: string; daytime: boolean; open: boolean;
  players: Player[]; // in the order they joined
  mail: { to: string; from: string; data: string }[];
};

// On globalThis because the dev server reloads this file when the code changes.
const store = globalThis as typeof globalThis & { localRaces?: Map<string, Room> };
const rooms: Map<string, Room> = (store.localRaces ??= new Map());

const SEATS = 3;
const GONE_MS = 20_000;
const here = (room: Room) => room.players.filter((p) => Date.now() - p.seen < GONE_MS);
const roomOf = (player: unknown) => [...rooms.values()].find((r) => r.players.some((p) => p.id === player));

function seat(room: Room, car: unknown) {
  const free = Array.from({ length: SEATS }, (_, i) => i + 1).find((n) => !room.players.some((p) => p.seat === n));
  if (!free) return { player: null, problem: "full" };
  const player = { id: crypto.randomUUID(), seat: free, name: `Player ${free}`, car: String(car), seen: Date.now() };
  room.players.push(player);
  return { player: player.id, problem: null };
}

type Args = Record<string, unknown>;
const CALLS: Record<string, (args: Args) => unknown> = {
  create_race({ on_circuit, in_daytime, my_car }) {
    for (const room of rooms.values()) if (here(room).length === 0) rooms.delete(room.code);
    const code = crypto.randomUUID().slice(0, 8).toUpperCase();
    const room: Room = { code, circuit: String(on_circuit), daytime: Boolean(in_daytime), open: true, players: [], mail: [] };
    rooms.set(code, room);
    return [{ code, player: seat(room, my_car).player }];
  },
  join_race({ race_code, my_car, old_player }) {
    const room = rooms.get(String(race_code).trim().toUpperCase());
    if (!room) return [{ player: null, problem: "not_found" }];
    room.players = here(room).filter((p) => p.id !== old_player);
    if (room.players.length === 0) room.open = true;
    return [room.open ? seat(room, my_car) : { player: null, problem: "started" }];
  },
  sync_race({ me, my_car, outbox }) {
    const room = roomOf(me);
    const player = room?.players.find((p) => p.id === me);
    if (!room || !player) return null;
    player.seen = Date.now();
    player.car = String(my_car);
    for (const { to, data } of outbox as { to: string; data: string }[]) {
      room.mail = room.mail.filter((m) => m.to !== to || m.from !== player.id);
      room.mail.push({ to, from: player.id, data });
    }
    const inbox = room.mail.filter((m) => m.to === me).map(({ from, data }) => ({ from, data }));
    room.mail = room.mail.filter((m) => m.to !== me);
    const { circuit, daytime, open } = room;
    const players = here(room).map(({ id, seat, name, car }) => ({ id, seat, name, car }));
    return { circuit, daytime, open, inbox, players };
  },
  update_race({ me, on_circuit, in_daytime, is_open }) {
    const room = roomOf(me);
    if (!room || here(room)[0]?.id !== me) return false;
    Object.assign(room, { circuit: String(on_circuit), daytime: Boolean(in_daytime), open: Boolean(is_open) });
    return true;
  },
  leave_race({ me }) {
    const room = roomOf(me);
    if (room) room.players = room.players.filter((p) => p.id !== me);
    return null;
  },
};

export async function POST(request: Request) {
  if (hasBackend || process.env.NODE_ENV !== "development") return new Response(null, { status: 404 });
  const { name, args } = await request.json();
  if (!Object.hasOwn(CALLS, name)) return new Response(null, { status: 400 });
  return Response.json({ data: CALLS[name](args) });
}
