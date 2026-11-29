-- 2026-11-30_0100_map_readers_rollback.sql
-- Undoes 2026-11-30_0100_map_readers.sql: drops exactly the four readers and the three geometry helpers it created.
-- Nothing else exists to undo: the migration made no table, no view, no trigger, and changed no other grant.
-- Only the Ops Portal's Map tab (Trello #241) calls these; with them gone it shows "could not be read" in each part
-- until they are back. No other page, app or job reads them.

set local lock_timeout = '3s';

drop function client.map_sites();
drop function client.map_samsara();
drop function ops.map_visits(date, date);
drop function ops.map_site_flags();
drop function client.fn_map_to_edge(float8, float8, jsonb);
drop function client.fn_map_inside(float8, float8, jsonb);
drop function client.fn_map_metres(float8, float8, float8, float8);

notify pgrst, 'reload schema';

do $verify$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where (n.nspname = 'client' and p.proname in ('map_sites', 'map_samsara', 'fn_map_metres', 'fn_map_inside', 'fn_map_to_edge'))
                 or (n.nspname = 'ops' and p.proname in ('map_visits', 'map_site_flags'))) then
    raise exception 'verify_fail: a Map reader or helper still exists';
  end if;
  raise notice 'verify ok: the Map readers and helpers are gone';
end $verify$;
