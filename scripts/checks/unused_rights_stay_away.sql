-- Standing check: rights nobody uses stay away (Fred, 2026-12-13, database review default "grants"; migration
-- 2026-12-14_0645_unused_rights_taken_away in the vault). anon holds nothing on a counter (sequence) of public or ops, a signed-in
-- person may not empty (TRUNCATE) a table of public, and the default rights postgres gives new objects in public hand out neither.
-- Supabase's own schemas (net, realtime, storage) are not ours and not checked. Healthy = one row, status 'ok'. Read-only.
-- Since 2026-12-30 it also holds that no browser role has any right on the lists closed that day because no signed-in person reads them:
-- client.v_derm_no_recipient (Fred: "yes take away the unused read permission"; migration 2026-12-30_1541) and 25 lists that nothing
-- touches (Fred: "Only the 26 nothing touches"; migration 2026-12-30_1732; record docs/audits/2026-12-30_signed_in_read_rights_sweep.md),
-- then 9 more views that nothing touches either (Fred: "close the other 9 too"; migration 2026-12-30_1921; 8 of them held write rights
-- on paper too, which is why the check looks at every right and not only at SELECT). 35 lists in all.
-- A list that an app starts to read gets its right back with a GRANT and leaves this list in the same commit.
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
), closed(o) as (values
  ('client.v_derm_no_recipient'),
  ('client.mirror_meta'), ('derm.gdo_report_activity'), ('derm.manifest_number_proposals'), ('derm.v_extraction_quality'), ('derm.v_orphan_manifests'),
  ('derm.v_served_blackout_short'), ('derm.v_sheet_client_count'), ('derm.v_stamp_linkage_gaps'), ('derm.v_stamp_placement_health'), ('derm.v_unclaimed_slots'),
  ('ops.client_jobs'), ('ops.pgss_snapshot_20260903_medium'), ('ops.service_options'), ('ops.v_billing_by_location'), ('ops.v_derm_compliance'),
  ('ops.v_derm_human_override_conflict'), ('ops.v_derm_row_completeness_gaps'), ('ops.v_derm_ticket_doc_gaps'), ('ops.v_driver_kpi'), ('ops.v_gdo_expiry'),
  ('ops.v_revenue_summary'), ('ops.v_route_today'), ('ops.v_service_due'), ('ops.v_truck_utilization'), ('public.derm_required_backfill_snapshot_2026_06_24'),
  ('derm.v_band_edges_off_rule'), ('public.clients_due_service'), ('public.driver_inspection_status'), ('public.manifest_detail'), ('public.v_gdo_permits_short_filed'),
  ('public.v_visit_city_email_status'), ('public.visit_manhole_options'), ('public.visits_recent'), ('public.visits_with_status')
), lst as ( -- a list that is gone answers NULL here, so no line: nothing left to guard
  select c.o || ' (' || r || ' ' || string_agg(p, ' ') || ')' as o from closed c
   cross join unnest(array['anon', 'authenticated']) r
   cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) p
   where has_table_privilege(r, to_regclass(c.o)::oid, p) group by c.o, r
)
select case
         -- control: the instrument sees counters and tables at all (52 and 18 had these rights before 2026-12-14)
         when (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind = 'S' and n.nspname in ('public', 'ops')) < 40
           then 'CONTROL FAILED: fewer than 40 counters seen in public and ops'
         -- control: the closed lists are still there to be looked at (35 on 2026-12-30; a few may be dropped one day, not most)
         when (select count(*) from closed where to_regclass(o) is not null) < 28
           then 'CONTROL FAILED: fewer than 28 of the closed lists exist'
         when exists (select 1 from seq) or exists (select 1 from tr) or exists (select 1 from dflt) or exists (select 1 from lst)
           then 'BACK: ' || coalesce((select count(*) from seq)::text || ' counters open to anon; ', '')
                || coalesce((select count(*) from tr)::text || ' tables a signed-in person may empty; ', '')
                || coalesce('defaults: ' || (select string_agg(o, ', ') from dflt), 'defaults ok')
                || coalesce('; closed lists open again: ' || (select string_agg(o, ', ') from lst), '')
         else 'ok'
       end as status;
