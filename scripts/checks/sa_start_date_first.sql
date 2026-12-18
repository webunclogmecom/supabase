-- A Service Agreement's visits start on its start date (2026-12-18, Diego in the 383-SCS thread of #new-app-issues: 322-IRO's
-- first visit skipped its Dec 21 start; Fred's pick A "Start date first", migration 2026-12-18_1145_sa_start_date_first).
-- public.fn_generate_sa_visits plans a NEW agreement from its start date and never plans a date before it;
-- public.fn_replan_sa_visits never moves a visit before it.
-- Checks, both must be 0:
--   before_start   generated visits (source supabase_cron), scheduled, not deleted, dated before their agreement's start
--                  date, that no signed-in person moved (a person may move one on purpose).
--   missed_start   live agreements made after the change (2026-12-18 16:46 UTC) with no visit within 7 days of a start date
--                  that was not already past when they were made.
-- Positive control: the same "before the start" test over the visits as they were INSERTED must find 12562 (009-CN, born
-- 2027-01-05 for a 2027-02-22 start, fixed 2026-12-18), or the test is blind and its 0 proves nothing.
-- Healthy = status 'ok'. Read-only. Run as owner (Management API).
with sa as (
  select j.id, j.job_number, j.created_at, (j.start_at at time zone 'America/New_York')::date as start_d
    from public.jobs j
   where j.frequency_days > 0 and j.title ilike 'Service Agreement%' and j.title not ilike '%[OLD]%'
     and coalesce(j.job_status, '') not in ('archived', 'destroyed') and j.start_at is not null
), moved_by_person as (
  select (a.record_pk->>'id')::bigint as visit_id
    from audit.logs a
   where a.table_schema = 'public' and a.table_name = 'visits' and a.operation like 'UPD%'
     and nullif(a.jwt_claims->>'email', '') is not null
     and ((a.old_row->>'visit_date') is distinct from (a.new_row->>'visit_date')
          or (a.old_row->>'start_at') is distinct from (a.new_row->>'start_at'))
), before_start as (
  select v.id from public.visits v join sa on sa.id = v.job_id
   where v.source = 'supabase_cron' and v.visit_status = 'scheduled' and v.deleted_at is null
     and v.visit_date < sa.start_d and v.id not in (select visit_id from moved_by_person)
), missed_start as (
  select sa.job_number from sa
   where sa.created_at > '2026-12-18 16:46+00'
     and sa.start_d >= (sa.created_at at time zone 'America/New_York')::date
     and not exists (select 1 from public.visits v where v.job_id = sa.id and v.deleted_at is null and abs(v.visit_date - sa.start_d) <= 7)
), control as (
  select (a.record_pk->>'id')::bigint as visit_id
    from audit.logs a join public.jobs j on j.id = (a.new_row->>'job_id')::bigint
   where a.table_schema = 'public' and a.table_name = 'visits' and a.operation like 'INS%'
     and a.new_row->>'source' = 'supabase_cron' and j.start_at is not null
     and (a.new_row->>'visit_date')::date < (j.start_at at time zone 'America/New_York')::date
     and (a.record_pk->>'id')::bigint = 12562
)
select case when not exists (select 1 from control) then 'control_failed'
            when exists (select 1 from before_start) or exists (select 1 from missed_start) then 'fail'
            else 'ok' end as status,
       (select count(*) from before_start) as before_start,
       (select jsonb_agg(id order by id) from before_start) as before_start_ids,
       (select count(*) from missed_start) as missed_start,
       (select jsonb_agg(job_number) from missed_start) as missed_start_jobs,
       (select count(*) from control) as control_found;
