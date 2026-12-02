-- 2026-12-02_1300_night_start_follows_route_own_time.sql
-- Trello #255, after Fred's clicks on a 112-YA test night (2026-12-02 about 11:10 AM ET). Fred picked "Visits at their own
-- time" and "Keep it in Jobber", and reported that the night Start did not follow its first visit ("it didn't").
-- 1. ops.fn_night_chain: with a night Start the STOPS begin at the first stop's real time (or earlier just enough to end by
--    11:59 PM) and follow in 15-minute places; the Start keeps its own minute in front, ending by the first stop's place, so the
--    drive is a gap. Before: the stops were packed right after the Start's 15-minute task (Start 8:32, then 8:47 / 9:02 / 9:17).
--    A held Start keeps its place and no longer pulls the stops onto it (the origin is the stops' own first sent place). One
--    consequence on purpose: a night Start before 6 PM now makes a route (before, its night went to Jobber at real times).
-- 2. The Start healer (#245) now judges and heals a NIGHT Start: against its night's first visit (public.fn_night_first_visit),
--    no block, possibly moving to the other date of its night; a held night Start (time passed, or a stop finished: M10) is
--    frozen. ops.fn_start_judge, ops.fn_judge_starts, ops.start_heal_candidates, ops.apply_start_heal (returns to_marker_date),
--    ops.save_day_marker_step (the heal re-check), public.log_start_flags_health (item 1's first visit). Day Starts: unchanged
--    (the helpers call the day functions as they are). heal-day-starts passes to_marker_date (redeployed with this).
-- 3. (Edge, same cycle) poll-calendar-tasks never imports a route marker's own Task, known by its instructions text, so the
--    night Start's Task no longer shows as a second card beside the green chip.
-- New: public.fn_marker_first_visit, public.fn_start_frozen_any, public.fn_start_verdict_shift (service_role; callers are
-- SECURITY DEFINER). Audit: no table changes (rule 8 not affected). Rollback: 2026-12-02_rollback_night_start_follows_route_own_time.sql.
-- Every body below is the LIVE body with anchored edits (md5 guarded), not retyped.

BEGIN;
SET LOCAL lock_timeout = '3s';
DO $g$ BEGIN
  IF md5(pg_get_functiondef('ops.fn_night_chain(date,bigint,jsonb)'::regprocedure)) <> '8689449244eea90fd974b3e4c20d7ff9' THEN RAISE EXCEPTION 'ops.fn_night_chain(date,bigint,jsonb) changed since it was read'; END IF;
  IF md5(pg_get_functiondef('ops.fn_start_judge()'::regprocedure)) <> 'e10ffb9f1a85a87b4a7d7b90c9e2590e' THEN RAISE EXCEPTION 'ops.fn_start_judge() changed since it was read'; END IF;
  IF md5(pg_get_functiondef('ops.fn_judge_starts(date[])'::regprocedure)) <> '8de2215119bdb40d65b9781200d4eb26' THEN RAISE EXCEPTION 'ops.fn_judge_starts(date[]) changed since it was read'; END IF;
  IF md5(pg_get_functiondef('ops.start_heal_candidates()'::regprocedure)) <> '2111a96ccd4baf3ac52c9f8217d6b4ea' THEN RAISE EXCEPTION 'ops.start_heal_candidates() changed since it was read'; END IF;
  IF md5(pg_get_functiondef('ops.apply_start_heal(bigint,bigint,timestamp with time zone,bigint,integer,boolean)'::regprocedure)) <> '4a9fb0a23d28aa108f8172bdeeda19e9' THEN RAISE EXCEPTION 'ops.apply_start_heal(bigint,bigint,timestamp with time zone,bigint,integer,boolean) changed since it was read'; END IF;
  IF md5(pg_get_functiondef('ops.save_day_marker_step(text,bigint,uuid,jsonb,jsonb,jsonb,jsonb)'::regprocedure)) <> '72814a079d4744096c14c54f82f1d80b' THEN RAISE EXCEPTION 'ops.save_day_marker_step(text,bigint,uuid,jsonb,jsonb,jsonb,jsonb) changed since it was read'; END IF;
  IF md5(pg_get_functiondef('public.log_start_flags_health()'::regprocedure)) <> 'fb490be883a939f9463783d0bacba28a' THEN RAISE EXCEPTION 'public.log_start_flags_health() changed since it was read'; END IF;
END $g$;

-- ---- helpers (new) ---------------------------------------------------------------------------------------------------
-- A Start's first visit: a NIGHT Start's is its night's first visit (public.fn_night_first_visit, the route's first stop), a day
-- Start's the clock date's (public.fn_start_first_visit, unchanged). The night is the marker's own shift_date rule.
CREATE FUNCTION public.fn_marker_first_visit(p_shift text, p_marker_date date, p_minutes integer, p_vehicle_id bigint)
 RETURNS TABLE(id bigint, start_at timestamp with time zone, latitude numeric, longitude numeric, driver_id bigint, driver_name text, client_code text, client_name text)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  select n.* from public.fn_night_first_visit(case when p_minutes < 720 then p_marker_date - 1 else p_marker_date end, p_vehicle_id) n
   where p_shift = 'night'
  union all
  select d.* from public.fn_start_first_visit(p_marker_date, p_vehicle_id) d
   where p_shift is distinct from 'night'
$function$;

-- Frozen: a Start whose minute has passed (public.fn_start_frozen), and a NIGHT Start once a stop of its night is finished
-- (M10, public.fn_night_has_finished_stop): neither is judged or healed.
CREATE FUNCTION public.fn_start_frozen_any(p_shift text, p_marker_date date, p_minutes integer, p_vehicle_id bigint)
 RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  select coalesce(public.fn_start_frozen(p_marker_date, p_minutes), false)
      or (p_shift = 'night' and public.fn_night_has_finished_stop(
            case when p_minutes < 720 then p_marker_date - 1 else p_marker_date end, p_vehicle_id))
$function$;

-- The verdict on a Start: a day Start's is public.fn_start_verdict, unchanged. A NIGHT Start's (#255, 2026-12-02: Fred, "it
-- didn't" follow its first visit) is the same three verdicts against its night's first visit, with no block.
CREATE FUNCTION public.fn_start_verdict_shift(p_shift text, p_marker_date date, p_vehicle_id bigint, p_employee_id bigint,
  p_source_visit_id bigint, p_minutes integer, p_eta_minutes integer, p_source_start_at timestamp with time zone)
 RETURNS text
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  select case when p_shift is distinct from 'night' then
           public.fn_start_verdict(p_marker_date, p_vehicle_id, p_employee_id, p_source_visit_id, p_minutes, p_eta_minutes, p_source_start_at)
         else (
           select case
                    when f.id is null then 'no timed visit'
                    when p_eta_minutes is not null
                         and (f.id is distinct from p_source_visit_id
                              or date_trunc('minute', f.start_at at time zone 'America/New_York') is distinct from
                                 (p_marker_date + make_interval(mins => p_minutes + p_eta_minutes)))
                      then 'first visit changed'
                    when p_eta_minutes is null and p_source_start_at is not null
                         and (f.id is distinct from p_source_visit_id or f.start_at is distinct from p_source_start_at)
                      then 'first visit changed'
                    when f.driver_id is distinct from p_employee_id then 'driver changed'
                  end
             from (select 1) one
             left join lateral public.fn_marker_first_visit('night', p_marker_date, p_minutes, p_vehicle_id) f on true)
         end
$function$;

REVOKE ALL ON FUNCTION public.fn_marker_first_visit(text, date, integer, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_start_frozen_any(text, date, integer, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_start_verdict_shift(text, date, bigint, bigint, bigint, integer, integer, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_marker_first_visit(text, date, integer, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_start_frozen_any(text, date, integer, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_start_verdict_shift(text, date, bigint, bigint, bigint, integer, integer, timestamp with time zone) TO service_role;

CREATE OR REPLACE FUNCTION ops.fn_night_chain(p_shift_date date, p_vehicle_id bigint, p_as_if jsonb DEFAULT NULL::jsonb)
 RETURNS TABLE(kind text, item_id bigint, stop_no integer, stops integer, slot_start timestamp with time zone, slot_end timestamp with time zone, held boolean, pending boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_mode text := coalesce((SELECT nullif(value, '') FROM public.app_config WHERE key = 'night_chain_mode'), 'off');
  v_from date := (SELECT nullif(value, '')::date FROM public.app_config WHERE key = 'night_chain_from');
  v_day0 timestamp := p_shift_date::timestamp;                          -- 12:00 AM of D, wall clock
  v_over timestamptz := ((p_shift_date + 1)::timestamp + interval '6 hours') AT TIME ZONE 'America/New_York';
  v_asif_id bigint := nullif(p_as_if #>> '{visit,id}', '')::bigint;
  v_asif_start timestamptz := nullif(p_as_if #>> '{visit,start_at}', '')::timestamptz;
  v_start_min integer := nullif(p_as_if ->> 'start_min', '')::integer;
  v_start_sent integer := nullif(p_as_if ->> 'start_sent_min', '')::integer;   -- an "as if" held place (tests)
  v_start_id bigint;
  v_members jsonb;
  v_n integer;
  v_any_done boolean;
  v_start_held boolean;
  v_held integer[] := '{}';
  v_movable integer;
  v_anchor integer;
  v_origin integer;
  v_places integer[];
  v_first integer;                       -- the first stop still to do, its real minute
  v_start_place integer;
  v_i integer := 0;
  v_k integer := 0;
  r record;
BEGIN
  IF v_mode NOT IN ('test', 'on') THEN RETURN; END IF;
  IF v_mode = 'on' AND v_from IS NOT NULL AND p_shift_date < v_from THEN RETURN; END IF;
  IF now() >= v_over THEN RETURN; END IF;
  -- Step 5: the truck's real night Start (its marker; a Start after midnight counts from the shift date), unless the
  -- caller asks "as if" (the saga describes a Start's Jobber task before its row exists). Its held place is its sent record.
  IF NOT (coalesce(p_as_if, '{}'::jsonb) ? 'start_min') AND p_vehicle_id IS NOT NULL THEN
    SELECT m.id, (m.marker_date - p_shift_date) * 1440 + m.minutes INTO v_start_id, v_start_min
      FROM ops.calendar_day_markers m
     WHERE m.marker_type = 'start' AND m.shift = 'night' AND m.vehicle_id = p_vehicle_id AND m.shift_date = p_shift_date
     ORDER BY m.id LIMIT 1;
    IF v_start_id IS NOT NULL AND v_start_sent IS NULL THEN
      SELECT ((extract(epoch FROM ((s.sent_start_at AT TIME ZONE 'America/New_York') - v_day0)) / 60))::integer INTO v_start_sent
        FROM sync.jobber_schedule_sent s WHERE s.entity_type = 'calendar_day_marker' AND s.entity_id = v_start_id;
    END IF;
  END IF;                                -- D8: a night that is over is never re-timed

  -- D7 members, D11 route order (real instant, then id). A visit counts only once linked to Jobber, except the one a
  -- running push is creating (as-if).
  SELECT coalesce(jsonb_agg(m ORDER BY m.st, m.id), '[]'::jsonb) INTO v_members
  FROM (
    SELECT v.id, v.visit_status, c.client_code,
      coalesce(CASE WHEN v.id = v_asif_id THEN v_asif_start END, v.start_at) AS st,
      ss.sent_start_at AS sent_st, ss.chain_vehicle_id AS sent_chain
    FROM public.visits v
    JOIN public.clients c ON c.id = v.client_id
    CROSS JOIN LATERAL public.fn_visit_shift(v.visit_date,
      coalesce(CASE WHEN v.id = v_asif_id THEN v_asif_start END, v.start_at),
      CASE WHEN v.id = v_asif_id AND v_asif_start IS NOT NULL THEN v_asif_start + (v.end_at - v.start_at) ELSE v.end_at END) AS sh
    LEFT JOIN sync.jobber_schedule_sent ss ON ss.entity_type = 'visit' AND ss.entity_id = v.id
    -- a finished stop that holds a route place belongs to the route and night it was SENT with (D13, case 15): the GPS
    -- truck job or the completion job may change its truck or real time afterwards, and the stops still to do must not move
    CROSS JOIN LATERAL (SELECT v.visit_status = 'completed' AND ss.chain_vehicle_id IS NOT NULL AND ss.sent_start_at IS NOT NULL AS on_route) AS h
    WHERE v.deleted_at IS NULL
      AND (v.visit_date BETWEEN p_shift_date - 1 AND p_shift_date + 2   -- the "as if" visit counts from any date (#255 P14:
           OR v.id = v_asif_id)                                          -- a drawer move from another day asks before it saves)
      AND v.source IN ('visit-calendar', 'supabase_cron')
      AND v.visit_status IN ('scheduled', 'completed')
      AND CASE WHEN h.on_route
            THEN ((ss.sent_start_at AT TIME ZONE 'America/New_York') - interval '6 hours')::date = p_shift_date
                 AND nullif(ss.chain_vehicle_id, 0) IS NOT DISTINCT FROM p_vehicle_id
            ELSE sh.is_night AND sh.shift_date = p_shift_date AND v.vehicle_id IS NOT DISTINCT FROM p_vehicle_id END
      AND (v.id = v_asif_id OR EXISTS (SELECT 1 FROM public.entity_source_links l
             WHERE l.entity_type = 'visit' AND l.source_system = 'jobber' AND l.entity_id = v.id))
  ) AS m;
  v_n := jsonb_array_length(v_members);
  IF v_n = 0 THEN RETURN; END IF;
  IF v_mode = 'test' AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_members) e WHERE e ->> 'client_code' <> '112-YA') THEN RETURN; END IF;

  -- D13: finished stops keep the place Jobber holds for them (the sent record); a Start is held once its real time has
  -- passed or a stop of its night is finished (M10).
  v_any_done := EXISTS (SELECT 1 FROM jsonb_array_elements(v_members) e WHERE e ->> 'visit_status' = 'completed');
  v_start_held := v_start_min IS NOT NULL AND (v_any_done OR now() >= (v_day0 + make_interval(mins => v_start_min)) AT TIME ZONE 'America/New_York');
  SELECT coalesce(array_agg(((extract(epoch FROM ((e ->> 'sent_st')::timestamptz AT TIME ZONE 'America/New_York') - v_day0)) / 60)::integer), '{}')
    INTO v_held
  FROM jsonb_array_elements(v_members) e
  WHERE e ->> 'visit_status' = 'completed' AND e ->> 'sent_st' IS NOT NULL AND e ->> 'sent_chain' IS NOT NULL;
  -- a held Start keeps its place too: from step 5 its sent record, until then the as-if start_sent_min
  IF v_start_held AND v_start_sent IS NOT NULL THEN v_held := v_held || v_start_sent; END IF;
  -- J4's origin: the first place this route was last sent with (held or not); the plan falls back to the first held place
  SELECT min(((extract(epoch FROM ((e ->> 'sent_st')::timestamptz AT TIME ZONE 'America/New_York') - v_day0)) / 60)::integer)
    INTO v_origin
  FROM jsonb_array_elements(v_members) e
  WHERE e ->> 'sent_st' IS NOT NULL AND e ->> 'sent_chain' IS NOT NULL;
  -- #255 (2026-12-02, Fred: "Visits at their own time"): the Start no longer leads the stops, so the origin is the stops'
  -- own first sent place; a held Start only keeps its place (above), it never pulls the stops back onto it.

  -- #255 (2026-12-02): the plan places the STOPS only. With nothing held they begin at the first stop's real time (or earlier
  -- just enough to end by 11:59 PM); the Start keeps its own minute in front of them (below), so the drive shows as a gap.
  v_movable := (SELECT count(*) FROM jsonb_array_elements(v_members) e WHERE e ->> 'visit_status' = 'scheduled')::integer;
  v_first := (SELECT ((extract(epoch FROM ((e ->> 'st')::timestamptz AT TIME ZONE 'America/New_York') - v_day0)) / 60)::integer
         FROM jsonb_array_elements(v_members) WITH ORDINALITY AS x(e, o) WHERE e ->> 'visit_status' = 'scheduled' ORDER BY o LIMIT 1);
  IF cardinality(v_held) = 0 THEN v_anchor := v_first; END IF;
  v_places := public.fn_night_chain_plan(v_anchor, v_movable, v_held, CASE WHEN cardinality(v_held) > 0 THEN coalesce(v_origin, v_first) END);
  IF v_places IS NULL THEN RETURN; END IF;                               -- J10: not a route, real times

  IF v_start_min IS NOT NULL AND NOT v_start_held THEN
    -- #255 (2026-12-02): the Start at its own minute, ending by the first stop's place (a drive under 15 minutes, or stops
    -- counted back from 11:59 PM, moves it earlier; its task title keeps the real time). Pushed before 6 PM: not a route.
    v_start_place := CASE WHEN cardinality(v_places) > 0 THEN least(v_start_min, v_places[1] - 15) ELSE v_start_min END;
    IF v_start_place < 1080 AND v_start_place < v_start_min THEN RETURN; END IF;
    kind := 'start'; item_id := v_start_id; stop_no := NULL; stops := v_n;
    slot_start := (v_day0 + make_interval(mins => v_start_place)) AT TIME ZONE 'America/New_York';
    slot_end := slot_start + interval '15 minutes'; held := false; pending := true;
    RETURN NEXT;
  END IF;
  FOR r IN SELECT e, o FROM jsonb_array_elements(v_members) WITH ORDINALITY AS x(e, o) ORDER BY o LOOP
    kind := 'visit'; item_id := (r.e ->> 'id')::bigint; stop_no := r.o::integer; stops := v_n;
    IF r.e ->> 'visit_status' = 'completed' THEN
      held := true; pending := false;
      slot_start := (r.e ->> 'sent_st')::timestamptz;
      slot_end := slot_start + interval '15 minutes';
    ELSE
      v_k := v_k + 1;
      held := false; pending := true;
      slot_start := (v_day0 + make_interval(mins => v_places[v_k])) AT TIME ZONE 'America/New_York';
      slot_end := slot_start + interval '15 minutes';
    END IF;
    RETURN NEXT;
  END LOOP;
END
$function$;

CREATE OR REPLACE FUNCTION ops.fn_start_judge()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'ops', 'pg_temp'
AS $function$
declare
  v_reason text;
  v_since  timestamptz;
begin
  -- The judge's own write: it computed the flags itself and marked the write with this GUC.
  if coalesce(current_setting('app.start_judge_write', true), 'off') = 'on' then
    return NEW;
  end if;

  -- 2026-11-30 (#245): a TYPED truck Start (no ETA) remembers the first visit it was typed against, so the verdict can
  -- tell when that visit moves; a worked-out Start carries none. Only this trigger writes source_start_at.
  if NEW.marker_type = 'start' and NEW.vehicle_id is not null and NEW.employee_id is not null and NEW.shift in ('day', 'night') then   -- night: #255, 2026-12-02
    if NEW.eta_minutes is not null then
      NEW.source_start_at := null;
    elsif tg_op = 'INSERT' then
      select f.id, f.start_at into NEW.source_visit_id, NEW.source_start_at
        from public.fn_marker_first_visit(NEW.shift, NEW.marker_date, NEW.minutes, NEW.vehicle_id) f;
    elsif NEW.minutes is distinct from OLD.minutes or OLD.eta_minutes is not null
          or NEW.marker_date is distinct from OLD.marker_date or NEW.vehicle_id is distinct from OLD.vehicle_id then
      select f.id, f.start_at into NEW.source_visit_id, NEW.source_start_at
        from public.fn_marker_first_visit(NEW.shift, NEW.marker_date, NEW.minutes, NEW.vehicle_id) f;
    else
      NEW.source_start_at := OLD.source_start_at;
    end if;
  else
    NEW.source_start_at := null;
  end if;

  -- Anyone else: whatever they sent in the flag columns is replaced by the verdict.
  if NEW.marker_type = 'start' and NEW.vehicle_id is not null and NEW.employee_id is not null and NEW.shift in ('day', 'night')
     and public.fn_start_recheck_enabled()
     and not public.fn_start_frozen_any(NEW.shift, NEW.marker_date, NEW.minutes, NEW.vehicle_id) then
    v_reason := public.fn_start_verdict_shift(NEW.shift, NEW.marker_date, NEW.vehicle_id, NEW.employee_id,
                                        NEW.source_visit_id, NEW.minutes, NEW.eta_minutes, NEW.source_start_at);
  end if;

  if v_reason is null then
    NEW.stale_reason := null;
    NEW.stale_since  := null;
  else
    if tg_op = 'UPDATE' then           -- never read OLD on an INSERT
      if OLD.stale_reason is not null then v_since := OLD.stale_since; end if;
    end if;
    NEW.stale_reason := v_reason;
    NEW.stale_since  := coalesce(v_since, now());
  end if;
  return NEW;
end
$function$;

CREATE OR REPLACE FUNCTION ops.fn_judge_starts(p_dates date[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'ops', 'pg_temp'
AS $function$
declare
  r        record;
  f        record;                   -- PHASE 2
  v_reason text;
  v_n      integer := 0;
  v_heal   boolean;                  -- PHASE 2
  v_frozen boolean;                  -- PHASE 2
  v_link   timestamptz;              -- PHASE 2
  v_after  text;                     -- PHASE 2
begin
  if not public.fn_start_recheck_enabled() or p_dates is null then return 0; end if;
  v_heal := public.fn_start_heal_enabled();                                     -- PHASE 2
  -- LOCK FIRST, THEN JUDGE: the verdict is read by a later statement, so under read committed it sees
  -- whatever a concurrent writer committed while we waited for the lock.
  for r in
    select m.id, m.marker_date, m.minutes, m.vehicle_id, m.employee_id, m.source_visit_id,
           m.eta_minutes, m.stale_reason, m.created_at, m.source_start_at, m.shift
      from ops.calendar_day_markers m
     where m.marker_type = 'start' and m.vehicle_id is not null and m.employee_id is not null and m.shift in ('day', 'night')
       and (m.marker_date = any (p_dates)   -- #255 (2026-12-02): a night Start is judged with either date of its night
            or (m.shift = 'night' and (m.shift_date = any (p_dates) or m.shift_date + 1 = any (p_dates))))
     order by m.id
       for update
  loop
    begin
      v_frozen := public.fn_start_frozen_any(r.shift, r.marker_date, r.minutes, r.vehicle_id);   -- PHASE 2; a held night Start too (#255)
      v_reason := case when v_frozen then null
                       else public.fn_start_verdict_shift(r.shift, r.marker_date, r.vehicle_id, r.employee_id,
                                                    r.source_visit_id, r.minutes, r.eta_minutes, r.source_start_at) end;

      -- PHASE 2: a Start whose minute passed while it was still flagged: the crew started from a
      -- Jobber Task that was out of date. Logged as an error (the health check reads it for 26 hours);
      -- the flag itself is cleared below, as in phase 1 (frozen means frozen).
      if v_frozen and r.stale_reason is not null then
        insert into public.sync_log (sync_source, started_at, finished_at, status, rows_errored, error_details, details)
        select 'start-flags-judge', clock_timestamp(), clock_timestamp(), 'error', 1,
               jsonb_build_object('message', format(
                 'The Start of day of truck %s on %s (%s, %s) began while it was still out of date (%s), so the crew had a wrong Jobber Task.',
                 coalesce(v.name, r.vehicle_id::text), to_char(r.marker_date, 'Dy Mon FMDD'),
                 to_char(date '2000-01-01' + make_interval(mins => r.minutes), 'FMHH12:MI AM'),
                 coalesce(e.full_name, r.employee_id::text), r.stale_reason)),
               jsonb_build_object('action', 'froze_while_stale', 'marker_id', r.id, 'marker_date', r.marker_date,
                                  'vehicle_id', r.vehicle_id, 'employee_id', r.employee_id,
                                  'minutes', r.minutes, 'stale_reason', r.stale_reason)
          from (select 1) one
          left join public.vehicles v on v.id = r.vehicle_id
          left join public.employees e on e.id = r.employee_id;
      end if;

      -- 2026-09-24_2100: removal and the driver swap moved to heal-day-starts, which changes the Jobber
      -- Task first and commits through ops.save_day_marker. The judge only flags.

      if v_reason is distinct from r.stale_reason then
        perform set_config('app.start_judge_write', 'on', true);
        update ops.calendar_day_markers
           set stale_reason = v_reason,
               stale_since  = case when v_reason is null then null else coalesce(stale_since, now()) end
         where id = r.id;
        perform set_config('app.start_judge_write', 'off', true);
        v_n := v_n + 1;
      end if;
    exception when others then        -- one bad marker is logged and skipped, never blocks the rest
      perform set_config('app.start_judge_write', 'off', true);
      insert into public.sync_log (sync_source, started_at, finished_at, status, rows_errored, error_details, details)
      values ('start-flags-judge', now(), now(), 'error', 1,
              jsonb_build_object('sqlstate', sqlstate, 'message', sqlerrm),
              jsonb_build_object('marker_id', r.id, 'marker_date', r.marker_date));
    end;
  end loop;
  return v_n;
end
$function$;

CREATE OR REPLACE FUNCTION ops.start_heal_candidates()
 RETURNS TABLE(kind text, marker_id bigint, marker_date date, vehicle_id bigint, employee_id bigint, minutes smallint, eta_minutes integer, first_visit_id bigint, first_start_at timestamp with time zone, latitude numeric, longitude numeric, driver_id bigint, driver_name text, client_code text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'ops', 'pg_temp'
AS $function$
  -- Truck Starts the healer can fix, not frozen, whose link is older than 10 s:
  --   remove     flagged 'no timed visit'; with a link, or never linked and older than 10 minutes (then
  --              there is no Task to delete).
  --   driver     flagged 'driver changed', and its first visit is still the one it was made for, with a driver.
  --   recompute  a truck Start flagged 'first visit changed' (worked out, or typed by hand since 2026-11-30, #245).
  -- A refused Start waits while its first visit (same id and start) is unchanged: 10 minutes for a missing
  -- driver or a Jobber refusal, 1 hour for a drive time that could not be computed, and until the first
  -- visit changes for a refusal that cannot improve. A marker another writer is changing is left for the
  -- next run. At most 10 per run.
  select case m.stale_reason when 'no timed visit' then 'remove' when 'driver changed' then 'driver'
                             else 'recompute' end,
         m.id, m.marker_date, m.vehicle_id, m.employee_id, m.minutes, m.eta_minutes,
         f.id, f.start_at, f.latitude, f.longitude, f.driver_id, f.driver_name, f.client_code
    from ops.calendar_day_markers m
    left join public.entity_source_links l
      on l.entity_type = 'calendar_day_marker' and l.source_system = 'jobber' and l.entity_id = m.id
    left join lateral public.fn_marker_first_visit(m.shift, m.marker_date, m.minutes, m.vehicle_id) f on true
   where public.fn_start_heal_enabled()
     and m.marker_type = 'start' and m.vehicle_id is not null and m.employee_id is not null and m.shift in ('day', 'night')   -- night: #255, 2026-12-02
     and not public.fn_start_frozen_any(m.shift, m.marker_date, m.minutes, m.vehicle_id)
     and not exists (select 1 from ops.marker_jobber_claims c where c.marker_id = m.id and c.until >= now())
     and (   (m.stale_reason = 'no timed visit'
              and ((l.id is not null and l.synced_at < now() - interval '10 seconds')
                   or (l.id is null and m.created_at < now() - interval '10 minutes')))
          or (m.stale_reason = 'driver changed' and l.synced_at < now() - interval '10 seconds'
              and f.id = m.source_visit_id and f.driver_id is not null)
          or (m.stale_reason = 'first visit changed' and f.id is not null
              and l.synced_at < now() - interval '10 seconds'))
     and not exists (select 1 from ops.start_heal_attempts a
                      where a.marker_id = m.id and a.outcome <> 'healed'
                        and a.attempted_at > now() - case a.outcome
                                                       when 'no_driver' then interval '10 minutes'
                                                       when 'jobber_failed' then interval '10 minutes'
                                                       when 'failed' then interval '10 minutes'
                                                       when 'eta_unknown' then interval '1 hour'
                                                       when 'eta_implausible' then interval '1 hour'
                                                       else interval '100 years' end
                        and a.first_visit_id is not distinct from f.id
                        and a.first_start_at is not distinct from f.start_at)
   order by m.marker_date, m.id
   limit 10
$function$;

CREATE OR REPLACE FUNCTION ops.apply_start_heal(p_marker_id bigint, p_first_visit_id bigint, p_first_start_at timestamp with time zone, p_driver_id bigint, p_eta_minutes integer, p_dry_run boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'ops', 'pg_temp'
AS $function$
declare
  m         record;
  f         record;
  v_minutes integer;
  v_after   text;
  v_outcome text;
  v_date    date;                         -- #255 (2026-12-02): a night Start may move to the other date of its night
  v_local   timestamp;
begin
  perform set_config('lock_timeout', '3s', true);
  select * into m from ops.calendar_day_markers where id = p_marker_id for update;
  if not found then return jsonb_build_object('outcome', 'gone', 'marker_id', p_marker_id); end if;
  select * into f from public.fn_marker_first_visit(m.shift, m.marker_date, m.minutes, m.vehicle_id);
  v_date := m.marker_date;

  if not public.fn_start_heal_enabled() then
    v_outcome := 'off';
  elsif m.marker_type <> 'start' or m.vehicle_id is null or m.employee_id is null then   -- a typed Start heals too since 2026-11-30 (#245)
    v_outcome := 'not_derived';
  elsif m.stale_reason is distinct from 'first visit changed' then
    v_outcome := 'not_flagged';
  elsif public.fn_start_frozen_any(m.shift, m.marker_date, m.minutes, m.vehicle_id) then
    v_outcome := 'frozen';           -- it has begun: frozen means frozen (the judge logs it as began out of date)
  elsif f.id is null or f.id is distinct from p_first_visit_id or f.start_at is distinct from p_first_start_at
        or f.driver_id is distinct from p_driver_id then
    v_outcome := 'changed';          -- the ETA was computed for another first visit; the next run retries
  elsif f.driver_id is null then
    v_outcome := 'no_driver';
  elsif p_eta_minutes is null then
    v_outcome := 'eta_unknown';
  elsif p_eta_minutes < 1 or p_eta_minutes > 600 then
    v_outcome := 'eta_implausible';
  else
    -- 13p, exactly as the Calendar derives it: the first visit's ET minute of day - ETA - the block.
    if m.shift = 'night' then
      -- #255 (2026-12-02, Fred: the night Start follows its first visit): the first visit of its night minus the drive, no
      -- block, on the wall clock (ops.marker_shift_decide's rule); it must stay on the same night.
      v_local := (f.start_at at time zone 'America/New_York') - make_interval(mins => p_eta_minutes);
      v_date := v_local::date;
      v_minutes := (extract(hour from v_local) * 60 + extract(minute from v_local))::integer;
    else
    v_minutes := extract(hour from f.start_at at time zone 'America/New_York')::integer * 60
               + extract(minute from f.start_at at time zone 'America/New_York')::integer
               - p_eta_minutes - public.fn_start_block_minutes();
    end if;
    if v_minutes < 0 then
      v_outcome := 'before_midnight';
    elsif m.shift = 'night' and (case when v_minutes < 720 then v_date - 1 else v_date end) is distinct from m.shift_date then
      v_outcome := 'outside_night';
    elsif public.fn_start_frozen(v_date, v_minutes) is true then
      v_outcome := 'too_late';
    else
      if p_dry_run then                -- 2026-09-24_2100: the plan only
        v_outcome := 'ready';
      else
      -- The BEFORE trigger judges the row as written. If the verdict still is not NULL, undo the write
      -- (the inner block is a savepoint) and record the refusal, so the Start backs off instead of being
      -- offered again on every kick.
      begin
        update ops.calendar_day_markers
           set marker_date = v_date, minutes = v_minutes, employee_id = f.driver_id, source_visit_id = f.id,
               eta_minutes = p_eta_minutes, eta_computed_at = now()
         where id = p_marker_id
        returning stale_reason into v_after;
        if v_after is not null then
          raise exception using message = 'START_HEAL_UNRESOLVABLE';
        end if;
        v_outcome := 'healed';
      exception when raise_exception then
        if sqlerrm <> 'START_HEAL_UNRESOLVABLE' then raise; end if;
        v_outcome := 'unresolvable';
      end;
      end if;                          -- 2026-09-24_2100: end of the dry-run branch
    end if;
  end if;

  if v_outcome not in ('gone', 'changed', 'off', 'not_derived', 'not_flagged', 'frozen', 'ready') then
    insert into ops.start_heal_attempts (marker_id, first_visit_id, first_start_at, outcome, attempted_at)
    values (p_marker_id, f.id, f.start_at, v_outcome, now())
    on conflict (marker_id) do update
       set first_visit_id = excluded.first_visit_id, first_start_at = excluded.first_start_at,
           outcome = excluded.outcome, attempted_at = excluded.attempted_at;
  end if;

  return jsonb_build_object('outcome', v_outcome, 'marker_id', p_marker_id, 'marker_date', m.marker_date,
                            'vehicle_id', m.vehicle_id, 'first_visit_id', f.id,
                            'from_minutes', m.minutes, 'to_minutes', v_minutes, 'to_marker_date', v_date,
                            'from_employee_id', m.employee_id, 'to_employee_id', f.driver_id,
                            'eta_minutes', p_eta_minutes);
end
$function$;

CREATE OR REPLACE FUNCTION ops.save_day_marker_step(p_op text, p_marker_id bigint, p_token uuid, p_expect jsonb, p_values jsonb, p_task jsonb, p_heal jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'ops', 'pg_temp'
AS $function$
declare
  v       jsonb := coalesce(p_values, '{}'::jsonb);
  e       jsonb := coalesce(p_expect, '{}'::jsonb);
  v_kind  text  := p_heal->>'kind';
  v_keys  text[];
  v_bad   text;
  v_gid   text;
  v_plan  jsonb;
  m       ops.calendar_day_markers%rowtype;
  v_after ops.calendar_day_markers%rowtype;
  f       record;
begin
  -- ---- the call itself -------------------------------------------------------------------------------
  if p_op is null or p_op not in ('create', 'update', 'delete', 'relink') then
    raise exception using errcode = '22023', message = 'Unknown marker operation.',
      detail = format('blocker=bad_op (%s) in ops.save_day_marker', p_op);
  end if;
  if v_kind is not null and not ((v_kind = 'remove' and p_op = 'delete')
                                 or (v_kind in ('driver', 'recompute') and p_op = 'update')) then
    raise exception using errcode = '22023', message = 'Unknown automatic fix.',
      detail = format('blocker=bad_heal (%s for %s) in ops.save_day_marker', v_kind, p_op);
  end if;
  if jsonb_typeof(v) <> 'object' or jsonb_typeof(e) <> 'object' then
    raise exception using errcode = '22023', message = 'The marker values must be an object.',
      detail = 'blocker=bad_shape in ops.save_day_marker';
  end if;
  -- What a caller may write. Never the flags (the judge's), push_changed_at (the stamp's), the ids, or
  -- dump_visit_id (the Calendar sets it directly after create_dump_visit). A marker's type, truck and dump
  -- site never change after it is placed: a move of a dump marker is a delete and a new place.
  v_keys := case p_op
    when 'create' then array['marker_type', 'marker_date', 'minutes', 'dump_site', 'vehicle_id', 'employee_id',
                             'source_visit_id', 'eta_minutes', 'eta_computed_at', 'shift']
    when 'update' then array['marker_date', 'minutes', 'employee_id', 'source_visit_id', 'eta_minutes', 'eta_computed_at']
    else array[]::text[] end;
  select string_agg(k, ', ' order by k) into v_bad from jsonb_object_keys(v) k where k <> all (v_keys);
  if v_bad is not null then
    raise exception using errcode = '22023', message = format('These marker fields cannot be written here: %s.', v_bad),
      detail = 'blocker=bad_field in ops.save_day_marker';
  end if;
  if v_kind = 'driver' and exists (select 1 from jsonb_object_keys(v) k where k <> 'employee_id') then
    raise exception using errcode = '22023', message = 'A driver fix may only change the driver.',
      detail = 'blocker=bad_heal_patch in ops.save_day_marker';
  end if;
  if p_task is not null and (jsonb_typeof(p_task) <> 'object'
                             or coalesce(p_task->>'gid', '') = '' or coalesce(p_task->>'title', '') = '') then
    raise exception using errcode = '22023', message = 'The Jobber Task must have an id and a title.',
      detail = 'blocker=bad_task in ops.save_day_marker';
  end if;

  -- ---- create -----------------------------------------------------------------------------------------
  if p_op = 'create' then
    insert into ops.calendar_day_markers (marker_type, marker_date, minutes, dump_site, vehicle_id, employee_id,
                                          source_visit_id, eta_minutes, eta_computed_at, shift)
    values (v->>'marker_type', (v->>'marker_date')::date, (v->>'minutes')::smallint, v->>'dump_site',
            (v->>'vehicle_id')::bigint, (v->>'employee_id')::bigint, (v->>'source_visit_id')::bigint,
            (v->>'eta_minutes')::integer, (v->>'eta_computed_at')::timestamptz,
            coalesce(nullif(v->>'shift', ''), 'day'))   -- #255: the saga's decision (ops.marker_shift_decide), never the page's
    returning * into v_after;
    m := v_after;
  else
    -- ---- the claim: only the writer holding it may commit (an existing marker has no other writer) ----
    -- 2026-09-24_2145: the claim row is LOCKED, so a take-over waits for this commit and vice versa.
    perform 1 from ops.marker_jobber_claims c where c.marker_id = p_marker_id and c.token = p_token for update;
    if p_token is null or not found then
      raise exception using errcode = 'ZZ005', message = 'This marker was taken over by another save.',
        detail = 'blocker=claim_lost in ops.save_day_marker';
    end if;
    -- ---- the row, locked, and the compare-and-swap ------------------------------------------------------
    select * into m from ops.calendar_day_markers where id = p_marker_id for update;
    if not found then
      if p_op = 'delete' then
        delete from ops.marker_jobber_claims where marker_id = p_marker_id and token = p_token;
        return jsonb_build_object('outcome', 'gone', 'marker_id', p_marker_id);
      end if;
      raise exception using errcode = 'P0002', message = 'This marker was already removed.',
        detail = 'blocker=gone in ops.save_day_marker';
    end if;
    select l.source_id into v_gid from public.entity_source_links l
     where l.entity_type = 'calendar_day_marker' and l.source_system = 'jobber' and l.entity_id = m.id;
    -- Each key present in p_expect must still hold: what the caller read before it pushed to Jobber. The
    -- claim keeps other savers out; this catches a direct SQL write in between (a script, an old Calendar
    -- tab until the revoke), and the caller then puts Jobber back to the committed row.
    if    (e ? 'marker_date' and m.marker_date is distinct from (e->>'marker_date')::date)
       or (e ? 'marker_type' and m.marker_type is distinct from e->>'marker_type')
       or (e ? 'minutes'     and m.minutes     is distinct from (e->>'minutes')::smallint)
       or (e ? 'vehicle_id'  and m.vehicle_id  is distinct from (e->>'vehicle_id')::bigint)
       or (e ? 'employee_id' and m.employee_id is distinct from (e->>'employee_id')::bigint)
       or (e ? 'dump_site'   and m.dump_site   is distinct from e->>'dump_site')
       or (e ? 'link_gid'    and v_gid         is distinct from e->>'link_gid') then
      raise exception using errcode = 'ZZ002',
        message = 'This marker was changed somewhere else while you were saving.',
        detail = 'blocker=changed_elsewhere in ops.save_day_marker';
    end if;

    -- ---- the healer: re-check the fix under the lock ------------------------------------------------
    if v_kind is not null then
      if not public.fn_start_heal_enabled() then
        return jsonb_build_object('outcome', 'off', 'marker_id', m.id);
      elsif m.marker_type <> 'start' or m.vehicle_id is null or m.employee_id is null then
        return jsonb_build_object('outcome', 'not_derived', 'marker_id', m.id);
      elsif public.fn_start_frozen_any(m.shift, m.marker_date, m.minutes, m.vehicle_id) then   -- a held night Start too (#255)
        return jsonb_build_object('outcome', 'frozen', 'marker_id', m.id);
      end if;
      if v_kind = 'remove' then
        if public.fn_start_verdict_shift(m.shift, m.marker_date, m.vehicle_id, m.employee_id, m.source_visit_id, m.minutes,
                                   m.eta_minutes, m.source_start_at) is distinct from 'no timed visit' then
          return jsonb_build_object('outcome', 'changed', 'marker_id', m.id);
        end if;
      elsif v_kind = 'driver' then
        select * into f from public.fn_marker_first_visit(m.shift, m.marker_date, m.minutes, m.vehicle_id);
        if f.id is null or f.id is distinct from m.source_visit_id
           or f.id is distinct from (p_heal->>'first_visit_id')::bigint
           or f.driver_id is null or f.driver_id is distinct from (v->>'employee_id')::bigint then
          return jsonb_build_object('outcome', 'changed', 'marker_id', m.id);
        end if;
      else
        v_plan := ops.apply_start_heal(m.id, (p_heal->>'first_visit_id')::bigint,
                                       (p_heal->>'first_start_at')::timestamptz, (p_heal->>'driver_id')::bigint,
                                       (p_heal->>'eta_minutes')::integer, true);
        if v_plan->>'outcome' is distinct from 'ready' then return v_plan; end if;
        if (v_plan->>'to_minutes')::integer is distinct from (v->>'minutes')::integer
           or (v_plan->>'to_marker_date')::date is distinct from coalesce((v->>'marker_date')::date, m.marker_date)   -- #255 night
           or (v_plan->>'to_employee_id')::bigint is distinct from (v->>'employee_id')::bigint
           or (p_heal->>'first_visit_id')::bigint is distinct from (v->>'source_visit_id')::bigint
           or (p_heal->>'eta_minutes')::integer is distinct from (v->>'eta_minutes')::integer then
          return jsonb_build_object('outcome', 'changed', 'marker_id', m.id);
        end if;
      end if;
    end if;

    -- ---- delete -----------------------------------------------------------------------------------
    if p_op = 'delete' then
      delete from ops.calendar_day_markers where id = m.id;
      delete from public.entity_source_links
       where entity_type = 'calendar_day_marker' and source_system = 'jobber' and entity_id = m.id;
      delete from ops.marker_jobber_claims where marker_id = m.id and token = p_token;
      return jsonb_build_object('outcome', case when v_kind is null then 'deleted' else 'healed' end,
                                'marker', to_jsonb(m));
    end if;

    -- ---- update -------------------------------------------------------------------------------------
    if p_op = 'update' then
      begin
        update ops.calendar_day_markers
           set marker_date     = case when v ? 'marker_date'     then (v->>'marker_date')::date            else marker_date end,
               minutes         = case when v ? 'minutes'         then (v->>'minutes')::smallint            else minutes end,
               employee_id     = case when v ? 'employee_id'     then (v->>'employee_id')::bigint          else employee_id end,
               source_visit_id = case when v ? 'source_visit_id' then (v->>'source_visit_id')::bigint      else source_visit_id end,
               eta_minutes     = case when v ? 'eta_minutes'     then (v->>'eta_minutes')::integer         else eta_minutes end,
               eta_computed_at = case when v ? 'eta_computed_at' then (v->>'eta_computed_at')::timestamptz else eta_computed_at end
         where id = m.id
        returning * into v_after;
        -- The trigger judges the row as written: a fix that does not leave it fresh is undone (the block
        -- is a savepoint) and recorded, so the Start backs off instead of being tried on every kick.
        if v_kind is not null and v_after.stale_reason is not null then
          raise exception using message = 'START_HEAL_UNRESOLVABLE';
        end if;
      exception when raise_exception then
        if sqlerrm <> 'START_HEAL_UNRESOLVABLE' then raise; end if;
        insert into ops.start_heal_attempts (marker_id, first_visit_id, first_start_at, outcome, attempted_at)
        values (m.id, (p_heal->>'first_visit_id')::bigint, (p_heal->>'first_start_at')::timestamptz,
                'unresolvable', now())
        on conflict (marker_id) do update
           set first_visit_id = excluded.first_visit_id, first_start_at = excluded.first_start_at,
               outcome = excluded.outcome, attempted_at = excluded.attempted_at;
        return jsonb_build_object('outcome', 'unresolvable', 'marker_id', m.id);
      end;
      -- 🛑 A change Jobber can see is never committed without the Task that shows it. Under the
      -- suppression it would not be pushed, and unstamped it would never be retried: a silent divergence.
      -- #255 M11 (2026-12-01_2200): a night End or Dump has no Jobber Task, so it needs none to commit
      if p_task is null and public.fn_marker_has_task(v_after.marker_type, v_after.marker_date, v_after.minutes, v_after.vehicle_id, v_after.employee_id)
                        and (v_after.marker_date is distinct from m.marker_date
                             or v_after.minutes is distinct from m.minutes
                             or v_after.employee_id is distinct from m.employee_id) then
        raise exception using errcode = 'ZZ003', message = 'A change Jobber can see needs its Jobber Task first.',
          detail = 'blocker=unpushed_change in ops.save_day_marker';
      end if;
    else
      v_after := m;                     -- relink: the row stays as it is
    end if;
    -- 2026-09-24_2145: a DIRTY claim (an interrupted save may have changed the Task) survives a commit that
    -- did not verify the Task: it is left expired for start-push-retry, the only thing that can repair it.
    if p_task is null and exists (select 1 from ops.marker_jobber_claims c
                                   where c.marker_id = m.id and c.token = p_token and c.dirty) then
      update ops.marker_jobber_claims set until = least(until, now()) where marker_id = m.id and token = p_token;
    else
      delete from ops.marker_jobber_claims where marker_id = m.id and token = p_token;
    end if;
  end if;

  -- ---- the link, in the same transaction as the row -------------------------------------------------
  if p_task is not null then
    insert into public.entity_source_links (entity_type, entity_id, source_system, source_id, source_name,
                                            match_method, synced_at)
    values ('calendar_day_marker', v_after.id, 'jobber', p_task->>'gid', p_task->>'title', 'calendar_saga', now())
    on conflict (entity_type, entity_id, source_system) do update
       set source_id = excluded.source_id, source_name = excluded.source_name,
           match_method = excluded.match_method, synced_at = excluded.synced_at;
  -- #255 M11: a marker moved into the night as an End or Dump loses its Task (the saga deleted it in Jobber first)
  elsif p_op = 'relink' or (p_op = 'update' and not public.fn_marker_has_task(v_after.marker_type, v_after.marker_date,
                                                                             v_after.minutes, v_after.vehicle_id, v_after.employee_id)) then
    delete from public.entity_source_links
     where entity_type = 'calendar_day_marker' and source_system = 'jobber' and entity_id = v_after.id;
  end if;

  if v_kind is not null then
    insert into ops.start_heal_attempts (marker_id, first_visit_id, first_start_at, outcome, attempted_at)
    values (v_after.id, (p_heal->>'first_visit_id')::bigint, (p_heal->>'first_start_at')::timestamptz, 'healed', now())
    on conflict (marker_id) do update
       set first_visit_id = excluded.first_visit_id, first_start_at = excluded.first_start_at,
           outcome = excluded.outcome, attempted_at = excluded.attempted_at;
  end if;

  return jsonb_build_object('outcome', case when v_kind is not null then 'healed'
                                            when p_op = 'relink' then 'relinked' else 'saved' end,
                            'marker', to_jsonb(v_after),
                            'before', case when p_op = 'create' then null else to_jsonb(m) end);
end
$function$;

CREATE OR REPLACE FUNCTION public.log_start_flags_health()
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public', 'ops', 'pg_temp'
AS $function$
declare
  n       integer;
  v_items jsonb;
  v_today date := (now() at time zone 'America/New_York')::date;
  v_heal  boolean := public.fn_start_heal_enabled();
begin
  with l as (
    select * from public.entity_source_links where entity_type = 'calendar_day_marker' and source_system = 'jobber'
  ),
  mk as (
    select m.*, coalesce(v.name, 'no truck') as truck, e.full_name as driver,
           to_char(m.marker_date, 'Dy Mon FMDD') as day,
           to_char(date '2000-01-01' + make_interval(mins => m.minutes), 'FMHH12:MI AM') as at_time,
           case m.marker_type when 'start' then 'Start of day' when 'end' then 'End of day'
                              when 'dump' then 'Dump' else m.marker_type end as what
      from ops.calendar_day_markers m
      left join public.vehicles v on v.id = m.vehicle_id
      left join public.employees e on e.id = m.employee_id
  ),
  f as (
    -- 1. a truck Start still out of date 30 minutes after it was flagged (keyed by day + truck)
    select jsonb_build_object(
             'kind', 'start_unhealed:' || mk.marker_date || ':' || mk.vehicle_id,
             'issue', 'start_out_of_date',
             'reason', format('Truck %s, %s: the Start of day (%s, %s) has been out of date since %s ET because %s%s.',
                              mk.truck, mk.day, mk.at_time, coalesce(mk.driver, 'no driver'),
                              to_char(mk.stale_since at time zone 'America/New_York', 'FMHH12:MI AM'),
                              case when mk.stale_reason = 'no timed visit' then 'the truck has no visit with a set time left'
                                   when mk.stale_reason = 'first visit changed' then 'its first visit changed'
                                   when fv.driver_id is null then 'its first visit has no driver'
                                   when fv.id is distinct from mk.source_visit_id then 'its first visit is now another visit, with another driver'
                                   else 'the first visit has another driver' end,
                              case when not v_heal then ', and automatic fixing is switched off'
                                   when mk.stale_reason = 'driver changed' and fv.driver_id is null then ''
                                   when mk.stale_reason = 'driver changed' and fv.id is distinct from mk.source_visit_id
                                     then ', so a person has to choose (the Start''s time was typed by hand)'
                                   when a.outcome = 'no_driver' then ', and the new first visit has no driver'
                                   when a.outcome = 'eta_unknown' then ', and the drive time from the yard could not be computed'
                                   when a.outcome = 'eta_implausible' then ', and the drive time from the yard came back implausible'
                                   when a.outcome = 'before_midnight' then ', and the drive plus the 30-minute block would start before midnight'
                                   when a.outcome = 'too_late' then ', and the new start time has already passed'
                                   when a.outcome = 'unresolvable' then ', and the recompute could not make it match its first visit'
                                   when a.outcome = 'jobber_failed' then ', and Jobber did not accept the change (it is tried again every 10 minutes)'
                                   when a.outcome = 'failed' then ', and the automatic fix failed (sync_log start-flags-heal has the error; it is tried again every 10 minutes)'
                                   when not exists (select 1 from public.sync_log s
                                                         where s.sync_source = 'start-flags-heal'
                                                           and s.details->>'action' = 'recompute_run'
                                                           and s.started_at > mk.stale_since)
                                     then ', and the automatic fixing has not run since (check that heal-day-starts is deployed and the edge_invoke_service_key vault secret exists)'
                                   else ', and it was not fixed automatically' end),
             'what_to_do', case when mk.stale_reason = 'driver changed' and fv.driver_id is null
                                  then 'Put a driver on that visit, or Remove the Start in the Calendar.'
                                else 'Open that day in the Calendar and use Recompute, Update driver or Remove on the Start.' end,
             'marker_id', mk.id, 'marker_date', mk.marker_date, 'vehicle_id', mk.vehicle_id) as item
      from mk
      left join ops.start_heal_attempts a on a.marker_id = mk.id
      left join lateral public.fn_marker_first_visit(mk.shift, mk.marker_date, mk.minutes, mk.vehicle_id) fv on true   -- night: #255
     where mk.marker_type = 'start' and mk.vehicle_id is not null and mk.stale_reason is not null
       and mk.marker_date >= v_today and mk.stale_since < now() - interval '30 minutes'
    union all
    -- 2. a marker that never reached Jobber
    select jsonb_build_object(
             'kind', 'marker_task_missing:' || mk.id,
             'issue', 'marker_not_in_jobber',
             'reason', format('The %s on %s at %s (%s, %s) has no Jobber Task: the push that creates it did not complete.',
                              mk.what, mk.day, mk.at_time, mk.truck, coalesce(mk.driver, 'no driver')),
             'what_to_do', 'Delete the marker in the Calendar and place it again. If it happens again, tell Fred.',
             'marker_id', mk.id, 'marker_date', mk.marker_date)
      from mk
     where mk.marker_date >= v_today and mk.created_at < now() - interval '10 minutes'
       and not exists (select 1 from l where l.entity_id = mk.id)
       and public.fn_marker_has_task(mk.marker_type, mk.marker_date, mk.minutes, mk.vehicle_id, mk.employee_id)   -- #255 M11
    union all
    -- 3. a Task whose marker is gone, after a retry has already tried and failed to delete it
    select jsonb_build_object(
             'kind', 'marker_task_orphan:' || l.id,
             'issue', 'marker_task_not_deleted',
             'reason', format('The Jobber Task "%s" belongs to a marker that was removed, and deleting it failed (%s tries). It may still be on the crew''s Jobber schedule.',
                              coalesce(l.source_name, 'with no title'), coalesce(r.attempts, 0)),
             'what_to_do', 'Delete that Task in Jobber by hand. The retry that runs every 6 hours then removes the link.',
             'link_id', l.id, 'marker_id', l.entity_id)
      from l
      join ops.marker_push_retries r on r.kind = 'delete' and r.ref_id = l.id and r.armed_at = l.synced_at
     where not exists (select 1 from ops.calendar_day_markers m where m.id = l.entity_id)
       and r.attempts >= 1 and r.last_attempt_at < now() - interval '4 minutes'
    union all
    -- 4. a marker that changed after its last successful push and was still not updated after the retries
    select jsonb_build_object(
             'kind', 'marker_task_out_of_date:' || mk.id,
             'issue', 'marker_task_not_updated',
             'reason', format('The %s on %s (%s, %s) changed at %s ET but its Jobber Task was not updated, so the crew sees the old version.',
                              mk.what, mk.day, mk.truck, coalesce(mk.driver, 'no driver'),
                              to_char(mk.push_changed_at at time zone 'America/New_York', 'FMHH12:MI AM')),
             'what_to_do', 'Check the Task in Jobber. If it is missing, delete the marker in the Calendar and place it again.',
             'marker_id', mk.id, 'marker_date', mk.marker_date)
      from mk join l on l.entity_id = mk.id
     where mk.marker_date >= v_today and mk.push_changed_at > l.synced_at
       and mk.push_changed_at < now() - interval '20 minutes'
       and public.fn_start_frozen(mk.marker_date, mk.minutes) is not true   -- #255 M10: a held marker is left alone, as the retry net does
    union all
    -- 4b. a change sent to Jobber and never committed, still not repaired after 20 minutes (2026-09-24_2100)
    select jsonb_build_object(
             'kind', 'marker_sync_interrupted:' || c.marker_id,
             'issue', 'marker_sync_interrupted',
             'reason', case when mk.id is null
                           then format('A marker (id %s) was removed while its Jobber Task was being changed, at %s ET, and the Task may still be on the crew''s Jobber schedule.',
                                       c.marker_id, to_char(c.first_claimed_at at time zone 'America/New_York', 'FMHH12:MI AM'))
                           else format('A change to the %s on %s (%s, %s) was being sent to Jobber at %s ET and did not finish, so Jobber may show another version than the Calendar.',
                                       mk.what, mk.day, mk.truck, coalesce(mk.driver, 'no driver'),
                                       to_char(c.first_claimed_at at time zone 'America/New_York', 'FMHH12:MI AM')) end,
             'what_to_do', 'Open that day in the Calendar and check the marker against Jobber; save it again if they differ. If it keeps happening, tell Fred.',
             'marker_id', c.marker_id)
      from ops.marker_jobber_claims c
      left join mk on mk.id = c.marker_id
     where c.first_claimed_at < now() - interval '20 minutes'
    union all
    -- 5. errors in the last 26 hours (a Start that began while out of date is one of them)
    select jsonb_build_object(
             'kind', 'start_errors:' || s.sync_source,
             'issue', 'start_errors',
             'reason', format('%s problem(s) in the last 26 hours in %s. The latest: %s',
                              s.n, case s.sync_source when 'start-flags-heal' then 'the automatic Start of day fixing'
                                                      when 'start-flags-judge' then 'the Start of day checker'
                                                      when 'start-recheck-queue' then 'the Start of day queue'
                                                      else 'the Jobber Task retry' end,
                              s.last_msg),
             'what_to_do', 'Read public.sync_log for sync_source ' || s.sync_source || ' (status error).',
             'count', s.n)
      from (select sl.sync_source, count(*) as n,
                   (array_agg(coalesce(sl.error_details->>'message', sl.details->>'error', sl.status)
                              order by sl.started_at desc))[1] as last_msg
              from public.sync_log sl
             where sl.sync_source in ('start-flags-heal', 'start-flags-judge', 'start-recheck-queue', 'start-flags-push-retry')
               and sl.status in ('error', 'partial')
               and coalesce(sl.details->>'action', '') <> 'froze_while_stale'
               and sl.started_at > now() - interval '26 hours'
             group by sl.sync_source) s
    union all
    -- 5b. each Start that began while it was still out of date, one item per incident (a per-source key
    --     would email the first one and then swallow every later one for a week)
    select jsonb_build_object(
             'kind', 'start_began_out_of_date:' || x.marker_id || ':' || x.marker_date,
             'issue', 'start_began_out_of_date',
             'reason', x.msg,
             'what_to_do', 'Check that crew''s Day Start Task in Jobber and tell them the right time if it is still wrong.',
             'marker_id', x.marker_id, 'marker_date', x.marker_date)
      from (select distinct on (sl.details->>'marker_id', sl.details->>'marker_date')
                   sl.details->>'marker_id' as marker_id, sl.details->>'marker_date' as marker_date,
                   sl.error_details->>'message' as msg
              from public.sync_log sl
             where sl.sync_source = 'start-flags-judge' and sl.details->>'action' = 'froze_while_stale'
               and sl.started_at > now() - interval '26 hours'
             order by sl.details->>'marker_id', sl.details->>'marker_date', sl.started_at desc) x
    union all
    -- 5c. the retry sweep itself has stopped (then items 3 and 4 could never appear)
    select jsonb_build_object(
             'kind', 'start_push_retry_not_running',
             'issue', 'start_push_retry_not_running',
             'reason', 'The Jobber Task retry (cron start-push-retry) has not completed a run in the last 30 minutes, so a failed Task push would not be re-sent.',
             'what_to_do', 'Check cron.job_run_details for start-push-retry.')
     where not exists (select 1 from cron.job_run_details d join cron.job j on j.jobid = d.jobid
                        where j.jobname = 'start-push-retry' and d.status = 'succeeded'
                          and d.end_time > now() - interval '30 minutes')
       and exists (select 1 from cron.job j where j.jobname = 'start-push-retry'
                     and j.jobid in (select jobid from cron.job_run_details))
    union all
    -- 6. the judge is switched off, so nothing is checked or fixed (and items 1-4 read as clear)
    select jsonb_build_object(
             'kind', 'start_recheck_disabled',
             'issue', 'start_recheck_disabled',
             'reason', 'Start of day checking is switched off (app_config start_recheck_enabled), so no Start is checked or fixed.',
             'what_to_do', 'Set public.app_config start_recheck_enabled back to true.')
     where not public.fn_start_recheck_enabled()
    union all
    -- 7. a marker's Jobber Task lost its link and was imported as a Calendar Task (a duplicate)
    select jsonb_build_object(
             'kind', 'marker_task_leaked:' || t.id,
             'issue', 'marker_task_duplicate',
             'reason', format('A Jobber Task made for a route marker ("%s" on %s) was imported as a Calendar Task, so the crew may see it twice.',
                              t.title, to_char(t.task_date, 'Dy Mon FMDD')),
             'what_to_do', 'Delete the extra Task in Jobber; the Calendar Task then disappears on the next poll.',
             'calendar_task_id', t.id)
      from ops.calendar_tasks t
     where t.instructions like 'Route marker from the UnclogMe Visit Calendar%'
       and t.task_date >= v_today - 30
  )
  select count(*), coalesce(jsonb_agg(item order by item->>'kind'), '[]'::jsonb) into n, v_items from f;

  insert into public.sync_log (sync_source, started_at, finished_at, rows_errored, status, details)
  values ('start-flags-health', clock_timestamp(), clock_timestamp(), n,
          case when n > 0 then 'attention' else 'ok' end,
          jsonb_build_object('count', n, 'items', v_items));
  return n;
end
$function$;

DO $v$ BEGIN
  IF md5(pg_get_functiondef('ops.fn_night_chain(date,bigint,jsonb)'::regprocedure)) <> '1698c762e16e781a486cb3e893590509' THEN RAISE EXCEPTION 'ops.fn_night_chain(date,bigint,jsonb) is not the new body'; END IF;
  IF md5(pg_get_functiondef('ops.fn_start_judge()'::regprocedure)) <> 'ab3d336bd47bf12c2a1984774fd2ea2e' THEN RAISE EXCEPTION 'ops.fn_start_judge() is not the new body'; END IF;
  IF md5(pg_get_functiondef('ops.fn_judge_starts(date[])'::regprocedure)) <> '98cd049405e67a315a930b080a0ef6fb' THEN RAISE EXCEPTION 'ops.fn_judge_starts(date[]) is not the new body'; END IF;
  IF md5(pg_get_functiondef('ops.start_heal_candidates()'::regprocedure)) <> 'd53b1a4c2a12e366201b45b00ff2b3c7' THEN RAISE EXCEPTION 'ops.start_heal_candidates() is not the new body'; END IF;
  IF md5(pg_get_functiondef('ops.apply_start_heal(bigint,bigint,timestamp with time zone,bigint,integer,boolean)'::regprocedure)) <> '7aa5f270a5ac90df70c77053f0c36e04' THEN RAISE EXCEPTION 'ops.apply_start_heal(bigint,bigint,timestamp with time zone,bigint,integer,boolean) is not the new body'; END IF;
  IF md5(pg_get_functiondef('ops.save_day_marker_step(text,bigint,uuid,jsonb,jsonb,jsonb,jsonb)'::regprocedure)) <> '025a71677e4215fa64d12f30ed89ce8f' THEN RAISE EXCEPTION 'ops.save_day_marker_step(text,bigint,uuid,jsonb,jsonb,jsonb,jsonb) is not the new body'; END IF;
  IF md5(pg_get_functiondef('public.log_start_flags_health()'::regprocedure)) <> '01fa9f6f75d9620b90bc65ce9d30b807' THEN RAISE EXCEPTION 'public.log_start_flags_health() is not the new body'; END IF;
  IF has_function_privilege('authenticated', 'public.fn_start_verdict_shift(text, date, bigint, bigint, bigint, integer, integer, timestamp with time zone)', 'EXECUTE') THEN RAISE EXCEPTION 'helper open to authenticated'; END IF;
END $v$;
COMMIT;
