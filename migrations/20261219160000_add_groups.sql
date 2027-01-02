-- Private groups of players. Nobody can read or write these tables directly: there are no
-- grants or policies, only the functions below. Each one checks who is asking.
create table public.groups (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 1 and 40),
  owner_id    text not null references auth."user"(id) on delete cascade,
  -- Whoever has the code can join. It's random, so it can't be guessed.
  invite_code text not null unique default replace(gen_random_uuid()::text, '-', ''),
  created_at  timestamptz not null default now()
);
create index groups_owner_idx on public.groups (owner_id);

create table public.group_members (
  group_id  uuid not null references public.groups(id) on delete cascade,
  user_id   text not null references auth."user"(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create index group_members_user_idx on public.group_members (user_id);

alter table public.groups enable row level security;
alter table public.group_members enable row level security;

-- The groups the player is in. Any member can invite, so each gets the code.
create function public.my_groups()
  returns table (id uuid, name text, invite_code text, is_owner boolean, members integer)
  language sql stable security definer set search_path = ''
as $$
  select g.id, g.name, g.invite_code, g.owner_id = (select auth.uid()),
    (select count(*)::integer from public.group_members m where m.group_id = g.id)
  from public.groups g
  join public.group_members mine on mine.group_id = g.id and mine.user_id = (select auth.uid())
  order by g.name, g.created_at
$$;

-- Starts a group with the player in it. Returns null if they already own 20.
create function public.create_group(group_name text)
  returns uuid
  language sql volatile security definer set search_path = ''
as $$
  with made as (
    insert into public.groups (name, owner_id)
    select btrim(group_name), auth.uid()
    where (select count(*) from public.groups g where g.owner_id = auth.uid()) < 20
    returning id
  ), joined as (
    insert into public.group_members (group_id, user_id) select id, auth.uid() from made
  )
  select id from made
$$;

-- The name of the group an invite is for, so it can be shown before joining. Null if the
-- code doesn't work.
create function public.invited_group(code text)
  returns text
  language sql stable security definer set search_path = ''
as $$
  select g.name from public.groups g where g.invite_code = code
$$;

-- Joins the group an invite is for. Returns null if the code doesn't work.
create function public.join_group(code text)
  returns uuid
  language sql volatile security definer set search_path = ''
as $$
  insert into public.group_members (group_id, user_id)
  select g.id, auth.uid() from public.groups g where g.invite_code = code
  on conflict do nothing;
  select g.id from public.groups g where g.invite_code = code
$$;

-- Leaves a group. When its owner leaves, the group is deleted.
create function public.leave_group(from_group uuid)
  returns void
  language sql volatile security definer set search_path = ''
as $$
  delete from public.groups g where g.id = from_group and g.owner_id = auth.uid();
  delete from public.group_members m where m.group_id = from_group and m.user_id = auth.uid();
$$;

-- The leaderboard and ghosts can now be for one group, which only its members get. Without
-- a group they are for everyone, as before.
drop function public.leaderboard(text);
create function public.leaderboard(on_circuit text, in_group uuid default null)
  returns table (player text, lap_time_ms integer, created_at timestamptz)
  language sql stable security definer set search_path = ''
as $$
  select best.player, best.lap_time_ms, best.created_at
  from (
    select distinct on (l.owner_id) l.player, l.lap_time_ms, l.created_at
    from public.lap_times l
    where l.circuit = on_circuit
      and (in_group is null or (
        exists (
          select 1 from public.group_members me
          where me.group_id = in_group and me.user_id = (select auth.uid())
        )
        and l.owner_id in (select m.user_id from public.group_members m where m.group_id = in_group)
      ))
    order by l.owner_id, l.lap_time_ms, l.created_at
  ) best
  order by best.lap_time_ms, best.created_at
  limit 10
$$;

drop function public.ghosts(text);
create function public.ghosts(on_circuit text, in_group uuid default null)
  returns table (player text, lap_time_ms integer, created_at timestamptz, path integer[])
  language sql stable security definer set search_path = ''
as $$
  select best.player, best.lap_time_ms, best.created_at, best.path
  from (
    select distinct on (l.owner_id) l.player, l.lap_time_ms, l.created_at, l.path
    from public.lap_times l
    where l.circuit = on_circuit and l.path is not null
      and (in_group is null or (
        exists (
          select 1 from public.group_members me
          where me.group_id = in_group and me.user_id = (select auth.uid())
        )
        and l.owner_id in (select m.user_id from public.group_members m where m.group_id = in_group)
      ))
    order by l.owner_id, l.lap_time_ms, l.created_at
  ) best
  order by best.lap_time_ms, best.created_at
  limit 5
$$;

revoke execute on function
  public.my_groups(), public.create_group(text), public.invited_group(text), public.join_group(text),
  public.leave_group(uuid), public.leaderboard(text, uuid), public.ghosts(text, uuid)
  from public, anon;
grant execute on function
  public.my_groups(), public.create_group(text), public.join_group(text), public.leave_group(uuid)
  to authenticated;
grant execute on function
  public.invited_group(text), public.leaderboard(text, uuid), public.ghosts(text, uuid)
  to anon, authenticated;
