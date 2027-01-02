-- The car's path during a lap, replayed as a ghost. Four numbers per frame, each the
-- change since the frame before: time (ms), x (cm), z (cm) and heading (milliradians).
alter table public.lap_times add column path integer[] check (
  array_ndims(path) = 1
  and cardinality(path) between 8 and 80000
  and cardinality(path) % 4 = 0
  and array_position(path, null) is null
);

grant insert (path) on public.lap_times to authenticated;

-- The five fastest recorded laps on a circuit, one per player, for everyone, signed in
-- or not. Like leaderboard(), it runs as its owner and returns only what is public.
create function public.ghosts(on_circuit text)
  returns table (player text, lap_time_ms integer, created_at timestamptz, path integer[])
  language sql stable security definer set search_path = ''
as $$
  select best.player, best.lap_time_ms, best.created_at, best.path
  from (
    select distinct on (l.owner_id) l.player, l.lap_time_ms, l.created_at, l.path
    from public.lap_times l
    where l.circuit = on_circuit and l.path is not null
    order by l.owner_id, l.lap_time_ms, l.created_at
  ) best
  order by best.lap_time_ms, best.created_at
  limit 5
$$;
revoke execute on function public.ghosts(text) from public;
grant execute on function public.ghosts(text) to anon, authenticated;
