-- The fourth circuit, the Neon Strip in Las Vegas (lib/circuits.ts). Lap times name their
-- circuit, and only the ones listed here are allowed.
alter table public.lap_times drop constraint lap_times_circuit_check;
alter table public.lap_times add constraint lap_times_circuit_check
  check (circuit in ('amplify', 'lambda', 's3', 'strip'));
