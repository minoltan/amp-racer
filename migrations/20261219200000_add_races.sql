-- Live races for up to three players. The cars' positions never come through here: browsers
-- send those straight to each other. The database only holds who is in a race, and passes on
-- the messages two browsers need to connect. As with groups, nobody can reach the tables,
-- only the functions below, and each one checks who is asking.
create table public.races (
  id         uuid primary key default gen_random_uuid(),
  -- Whoever has the code can join while the race is open.
  code       text not null unique default upper(left(replace(gen_random_uuid()::text, '-', ''), 8)),
  created_by text not null references auth."user"(id) on delete cascade,
  circuit    text not null check (char_length(circuit) between 1 and 20),
  daytime    boolean not null,
  open       boolean not null default true, -- false while a race is on
  created_at timestamptz not null default now()
);
create index races_created_by_idx on public.races (created_by);

create table public.race_players (
  id        uuid primary key default gen_random_uuid(),
  race_id   uuid not null references public.races(id) on delete cascade,
  user_id   text not null references auth."user"(id) on delete cascade,
  seat      integer not null check (seat between 1 and 3), -- at most three players
  name      text not null check (char_length(name) between 1 and 40),
  car       text not null check (char_length(car) <= 40),
  joined_at timestamptz not null default clock_timestamp(),
  last_seen timestamptz not null default now(),
  unique (race_id, seat)
);
create index race_players_user_idx on public.race_players (user_id);

-- One waiting message per pair of players. It is deleted once it has been read.
create table public.race_signals (
  to_player   uuid not null references public.race_players(id) on delete cascade,
  from_player uuid not null references public.race_players(id) on delete cascade,
  data        text not null check (char_length(data) <= 20000),
  primary key (to_player, from_player)
);
create index race_signals_from_idx on public.race_signals (from_player);

alter table public.races enable row level security;
alter table public.race_players enable row level security;
alter table public.race_signals enable row level security;

-- Joins a race. Gives the player's id in it, or the reason it didn't work. A browser that was
-- already in the race passes its old id, so reloading the page doesn't take a second seat.
create function public.join_race(race_code text, my_car text, old_player uuid default null)
  returns table (player uuid, problem text)
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  race public.races;
  free integer;
begin
  -- The lock makes players who join at the same moment take turns.
  select * into race from public.races r where r.code = upper(btrim(race_code)) for update;
  if race.id is null then
    return query select null::uuid, 'not_found';
    return;
  end if;
  delete from public.race_players p
  where p.race_id = race.id
    and (p.last_seen < now() - interval '20 seconds'
      or (p.id = old_player and p.user_id = auth.uid()));
  if not race.open and exists (select 1 from public.race_players p where p.race_id = race.id) then
    return query select null::uuid, 'started';
    return;
  end if;
  select min(s) into free from generate_series(1, 3) s
  where not exists (select 1 from public.race_players p where p.race_id = race.id and p.seat = s);
  if free is null then
    return query select null::uuid, 'full';
    return;
  end if;
  update public.races r set open = true where r.id = race.id and not r.open;
  return query
    insert into public.race_players as p (race_id, user_id, seat, name, car)
    values (
      race.id, auth.uid(), free,
      coalesce(nullif(left(auth.jwt() ->> 'name', 40), ''), 'Player'), my_car
    )
    returning p.id, null::text;
end
$$;

-- Starts a race with the player in it. Gives no row if they have started too many lately.
create function public.create_race(on_circuit text, in_daytime boolean, my_car text)
  returns table (code text, player uuid)
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  race public.races;
begin
  -- Clear away races that everyone has left.
  delete from public.races r
  where r.created_at < now() - interval '5 minutes' and not exists (
    select 1 from public.race_players p
    where p.race_id = r.id and p.last_seen > now() - interval '5 minutes'
  );
  if (select count(*) from public.races r where r.created_by = auth.uid()) >= 10 then
    return;
  end if;
  insert into public.races (created_by, circuit, daytime)
  values (auth.uid(), on_circuit, in_daytime) returning * into race;
  return query select race.code, j.player from public.join_race(race.code, my_car) j;
end
$$;

-- Called every second or so by each player. It says they are still there, sends and collects
-- messages, and returns the race as it is now. Null means they are no longer in it.
create function public.sync_race(me uuid, my_car text, outbox jsonb default '[]')
  returns jsonb
  language plpgsql volatile security definer set search_path = ''
as $$
declare
  race public.races;
  inbox jsonb;
begin
  update public.race_players p set last_seen = now(), car = my_car
  where p.id = me and p.user_id = auth.uid();
  if not found then
    return null;
  end if;
  select r.* into race from public.races r
  join public.race_players p on p.race_id = r.id where p.id = me;

  insert into public.race_signals as s (to_player, from_player, data)
  select distinct on (p.id) p.id, me, message ->> 'data'
  from jsonb_array_elements(outbox) message
  join public.race_players p on p.id::text = message ->> 'to'
  where p.race_id = race.id and p.id <> me and message ->> 'data' is not null
  on conflict (to_player, from_player) do update set data = excluded.data;

  with read as (
    delete from public.race_signals s where s.to_player = me returning s.from_player, s.data
  )
  select coalesce(jsonb_agg(jsonb_build_object('from', from_player, 'data', data)), '[]')
  into inbox from read;

  -- Whoever has been there longest is the host, and comes first.
  return jsonb_build_object(
    'circuit', race.circuit, 'daytime', race.daytime, 'open', race.open, 'inbox', inbox,
    'players', (
      select jsonb_agg(
        jsonb_build_object('id', p.id, 'seat', p.seat, 'name', p.name, 'car', p.car)
        order by p.joined_at, p.seat
      )
      from public.race_players p
      where p.race_id = race.id and p.last_seen > now() - interval '20 seconds'
    )
  );
end
$$;

-- Lets the host choose the map, and close the race to newcomers while it's on.
create function public.update_race(me uuid, on_circuit text, in_daytime boolean, is_open boolean)
  returns boolean
  language plpgsql volatile security definer set search_path = ''
as $$
begin
  update public.races r set circuit = on_circuit, daytime = in_daytime, open = is_open
  where me = (
    select p.id from public.race_players p
    where p.race_id = r.id and p.last_seen > now() - interval '20 seconds'
    order by p.joined_at, p.seat limit 1
  ) and exists (
    select 1 from public.race_players p
    where p.id = me and p.race_id = r.id and p.user_id = auth.uid()
  );
  return found;
end
$$;

create function public.leave_race(me uuid)
  returns void
  language sql volatile security definer set search_path = ''
as $$
  delete from public.race_players p where p.id = me and p.user_id = auth.uid()
$$;

revoke execute on function
  public.join_race(text, text, uuid), public.create_race(text, boolean, text),
  public.sync_race(uuid, text, jsonb), public.update_race(uuid, text, boolean, boolean),
  public.leave_race(uuid)
  from public, anon;
grant execute on function
  public.join_race(text, text, uuid), public.create_race(text, boolean, text),
  public.sync_race(uuid, text, jsonb), public.update_race(uuid, text, boolean, boolean),
  public.leave_race(uuid)
  to authenticated;
