-- 2026-12-02_1500_night_start_recheck_queue.sql
-- Trello #255, pre-go-live audit finding S1 (2026-12-02, confirmed by a second reviewer): public.fn_queue_start_recheck queued a
-- date only when a Start sat on that exact marker_date, so a night whose first stop is on the other calendar date from its
-- night Start (a Start at 11:50 PM, its first stop at 12:20 AM; or the reverse) was never queued when that stop moved, and the
-- Start stayed unjudged until something else touched it. Now a night Start is matched by either date of its night, the same rule
-- ops.fn_judge_starts uses since 2026-12-02_1300. One anchored edit of the LIVE body, md5 guarded. Rollback:
-- 2026-12-02_rollback_night_start_recheck_queue.sql. Check: scripts/checks/night_start_follow_check.mjs F7 (the old body fails it).
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $g$ BEGIN
  IF md5(pg_get_functiondef('public.fn_queue_start_recheck()'::regprocedure)) <> '2a9051d9bd3b6cecc476ee54e946cd09' THEN RAISE EXCEPTION 'public.fn_queue_start_recheck() is not the old body'; END IF;
END $g$;
CREATE OR REPLACE FUNCTION public.fn_queue_start_recheck()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'ops', 'pg_temp'
AS $function$
declare
  v_today date := (now() at time zone 'America/New_York')::date;
  v_raw   date[] := '{}';
  v_ids   bigint[] := '{}';
  v_dates date[];
begin
  if not public.fn_start_recheck_enabled() then return null; end if;

  if tg_table_name = 'visits' then
    if tg_op in ('UPDATE', 'DELETE') then v_raw := v_raw || OLD.visit_date; end if;
    if tg_op in ('UPDATE', 'INSERT') then v_raw := v_raw || NEW.visit_date; end if;
  elsif tg_table_name = 'visit_assignments' then
    if tg_op in ('UPDATE', 'DELETE') then v_ids := v_ids || OLD.visit_id; end if;
    if tg_op in ('UPDATE', 'INSERT') then v_ids := v_ids || NEW.visit_id; end if;
    v_raw := array(select vv.visit_date from public.visits vv where vv.id = any (v_ids));
  elsif tg_table_name = 'inspections' then
    if tg_op in ('UPDATE', 'DELETE') then
      v_raw := v_raw || array[OLD.shift_date - 1, OLD.shift_date, OLD.shift_date + 1];
    end if;
    if tg_op in ('UPDATE', 'INSERT') then
      v_raw := v_raw || array[NEW.shift_date - 1, NEW.shift_date, NEW.shift_date + 1];
    end if;
  end if;

  -- Only days that are today or later AND hold a truck Start (served by the existing unique index
  -- calendar_day_markers_start_truck_uniq). Almost every write stops here.
  v_dates := array(
    select distinct d from unnest(v_raw) d
     where d is not null and d >= v_today
       and exists (select 1 from ops.calendar_day_markers m
                    where m.marker_type = 'start' and m.vehicle_id is not null
                      and (m.marker_date = d   -- #255 audit S1 (2026-12-02): a night Start is checked with either date of its night
                           or (m.shift = 'night' and (m.shift_date = d or m.shift_date + 1 = d)))));
  if cardinality(v_dates) = 0 then return null; end if;

  -- A plain insert into a table with no unique key cannot wait on anyone. The block is a last guard so
  -- this can never abort the visit write; it only opens a subtransaction on this rare path.
  begin
    insert into ops.start_recheck_queue (marker_date) select d from unnest(v_dates) d;
  exception when others then
    begin
      insert into public.sync_log (sync_source, started_at, finished_at, status, rows_errored, error_details, details)
      values ('start-recheck-queue', now(), now(), 'error', 1,
              jsonb_build_object('sqlstate', sqlstate, 'message', sqlerrm),
              jsonb_build_object('table', tg_table_name, 'op', tg_op, 'dates', to_jsonb(v_dates)));
    exception when others then
      raise warning 'start-recheck-queue: could not queue % and could not log it: %', v_dates, sqlerrm;
    end;
  end;
  return null;
end
$function$;
DO $v$ BEGIN
  IF md5(pg_get_functiondef('public.fn_queue_start_recheck()'::regprocedure)) <> '7858aab561176abf695a22ac3baeeaa4' THEN RAISE EXCEPTION 'public.fn_queue_start_recheck() is not the new body'; END IF;
END $v$;
COMMIT;
