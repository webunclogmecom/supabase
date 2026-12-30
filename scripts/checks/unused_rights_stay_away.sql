-- Standing check: rights nobody uses stay away (Fred, 2026-12-13, database review default "grants"; migration
-- 2026-12-14_0645_unused_rights_taken_away in the vault). anon holds nothing on a counter (sequence) of public or ops, a signed-in
-- person may not empty (TRUNCATE) a table of public, and the default rights postgres gives new objects in public hand out neither.
-- Supabase's own schemas (net, realtime, storage) are not ours and not checked. Healthy = one row, status 'ok'. Read-only.
-- Since 2026-12-30 (Fred: "yes take away the unused read permission"; migration 2026-12-30_1541_derm_no_recipient_no_signed_in_read)
-- it also holds that no browser role has any right on client.v_derm_no_recipient: no app reads that list, we do.
with seq as (
  select n.nspname || '.' || c.relname as o from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where c.relkind = 'S' and n.nspname in ('public', 'ops')
     and (has_sequence_privilege('anon', c.oid, 'USAGE') or has_sequence_privilege('anon', c.oid, 'SELECT') or has_sequence_privilege('anon', c.oid, 'UPDATE'))
), tr as (
  select n.nspname || '.' || c.relname as o from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r', 'p') and n.nspname = 'public' and has_table_privilege('authenticated', c.oid, 'TRUNCATE')
), dflt as (
  select d.defaclobjtype::text || ' ' || pg_get_userbyid(a.grantee) || ' ' || a.privilege_type as o
    from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace cross join lateral aclexplode(d.defaclacl) a
   where pg_get_userbyid(d.defaclrole) = 'postgres' and n.nspname = 'public'
     and ((d.defaclobjtype = 'S' and a.grantee = 'anon'::regrole) or (d.defaclobjtype = 'r' and a.grantee = 'authenticated'::regrole and a.privilege_type = 'TRUNCATE'))
), lst as ( -- a list that is gone answers NULL here, so no line: nothing left to guard
  select r || ' ' || p as o from unnest(array['anon', 'authenticated']) r
   cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) p
   where has_table_privilege(r, to_regclass('client.v_derm_no_recipient')::oid, p)
)
select case
         -- control: the instrument sees counters and tables at all (52 and 18 had these rights before 2026-12-14)
         when (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind = 'S' and n.nspname in ('public', 'ops')) < 40
           then 'CONTROL FAILED: fewer than 40 counters seen in public and ops'
         when exists (select 1 from seq) or exists (select 1 from tr) or exists (select 1 from dflt) or exists (select 1 from lst)
           then 'BACK: ' || coalesce((select count(*) from seq)::text || ' counters open to anon; ', '')
                || coalesce((select count(*) from tr)::text || ' tables a signed-in person may empty; ', '')
                || coalesce('defaults: ' || (select string_agg(o, ', ') from dflt), 'defaults ok')
                || coalesce('; client.v_derm_no_recipient: ' || (select string_agg(o, ', ') from lst), '')
         else 'ok'
       end as status;
