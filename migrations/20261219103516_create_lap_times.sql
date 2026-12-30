-- A player's lap times. The game adds a row each time they beat their best on a circuit.
create table public.lap_times (
  id          bigint generated always as identity primary key,
  owner_id    text not null default auth.uid() references auth."user"(id) on delete cascade,
  -- The name on the leaderboard, taken from the player's account.
  player      text not null default coalesce(nullif(left(auth.jwt() ->> 'name', 40), ''), 'Player')
              check (char_length(player) between 1 and 40),
  circuit     text not null check (circuit in ('amplify', 'lambda', 's3')),
  lap_time_ms integer not null check (lap_time_ms between 1 and 3600000),
  created_at  timestamptz not null default now()
);

-- Serves each player's best lap: their own, and the leaderboard's.
create index lap_times_circuit_owner_time_idx on public.lap_times (circuit, owner_id, lap_time_ms);

alter table public.lap_times enable row level security;

create policy "lap_times_select_own" on public.lap_times for select
  to authenticated using ((select auth.uid()) = owner_id);
create policy "lap_times_insert_own" on public.lap_times for insert
  to authenticated with check ((select auth.uid()) = owner_id);
create policy "lap_times_update_own" on public.lap_times for update
  to authenticated using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);
create policy "lap_times_delete_own" on public.lap_times for delete
  to authenticated using ((select auth.uid()) = owner_id);

-- The id, owner and date are always set by the database.
grant select, delete on public.lap_times to authenticated;
grant insert (circuit, lap_time_ms) on public.lap_times to authenticated;
grant update (player, lap_time_ms) on public.lap_times to authenticated;

-- A circuit's top 10, one entry per player, for everyone, signed in or not. It runs as
-- its owner because the table's rows are private, so it returns only what is
-- public: no ids or emails.
create function public.leaderboard(on_circuit text)
  returns table (player text, lap_time_ms integer, created_at timestamptz)
  language sql stable security definer set search_path = ''
as $$
  select best.player, best.lap_time_ms, best.created_at
  from (
    select distinct on (l.owner_id) l.player, l.lap_time_ms, l.created_at
    from public.lap_times l
    where l.circuit = on_circuit
    order by l.owner_id, l.lap_time_ms, l.created_at
  ) best
  order by best.lap_time_ms, best.created_at
  limit 10
$$;
revoke execute on function public.leaderboard(text) from public;
grant execute on function public.leaderboard(text) to anon, authenticated;
