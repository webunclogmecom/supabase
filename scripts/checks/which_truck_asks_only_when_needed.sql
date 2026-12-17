-- The 11 AM "Which truck went?" post asks only when Samsara cannot tell (Trello #289, 2026-12-17; Fred: "we can't bother
-- Diego unless we need the data", pick "Never, trust the set truck").
-- The nightly time-on-site-samsara-recheck (rules 2) holds a visit `another_truck` only when the truck set on it has no
-- stop of its own that holds the completion (rule basis 'tap'); `time-on-site-reminder` lists those holds and `no_truck`.
-- Check, must be 0:
--   asked_needlessly  in the LAST real nightly run (sync_log time_on_site_samsara_recheck, not a dry run), candidates
--                     held another_truck whose rule basis is 'tap' (the set truck's own stop holds the completion).
-- Positive control: the run of 2026-12-17 02:50 ET (before the change, v30) held 6220, 6286 and 6359 that way; the same
-- test over that run must find them, or the test is blind and its 0 proves nothing. Until the first run after the deploy
-- (v31, 1:21 PM ET 12-17) the last run IS that run, so the check says 'fail' until 12-18 morning.
-- Healthy = status 'ok'. Read-only. Run as owner (Management API).
with runs as (
  select started_at, details
    from public.sync_log
   where sync_source = 'time_on_site_samsara_recheck' and status = 'success'
     and coalesce((details->>'dry_run')::boolean, false) = false
), last_run as (
  select * from runs order by started_at desc limit 1
), control_run as (
  select * from runs where started_at >= '2026-12-17 07:00+00' and started_at < '2026-12-17 10:00+00' order by started_at limit 1
), held as (
  select 'last' as run, (c->>'visit_id')::bigint as visit_id from last_run, jsonb_array_elements(last_run.details->'candidates') c
   where c->>'hold_reason' = 'another_truck' and c->'rule'->>'basis' = 'tap'
  union all
  select 'control', (c->>'visit_id')::bigint from control_run, jsonb_array_elements(control_run.details->'candidates') c
   where c->>'hold_reason' = 'another_truck' and c->'rule'->>'basis' = 'tap'
)
select case when (select count(*) from held where run = 'control' and visit_id in (6220, 6286, 6359)) < 3 then 'control_failed'
            when (select count(*) from held where run = 'last') > 0 then 'fail'
            else 'ok' end as status,
       (select started_at from last_run) as last_run_at,
       (select count(*) from held where run = 'last') as asked_needlessly,
       (select jsonb_agg(visit_id) from held where run = 'last') as detail,
       (select jsonb_agg(visit_id order by visit_id) from held where run = 'control') as control_found;
