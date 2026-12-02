-- 2026-12-01_2210_night_chain_asif_any_date.sql
-- Trello #255 step 6 (P14). save-calendar-visit sends a night route visit its PLACE "as if" it were already at its new time,
-- before it saves. ops.fn_night_chain kept members by their STORED visit_date (the shift date - 1 to + 2), so a visit moved
-- by the drawer from another date (Dec 5 to the night of Dec 19) was not a member of the night it is moving into, got no
-- place, and the drawer sent its real time. One anchored edit on the live body (md5-guarded): the "as if" visit is a member
-- whatever its stored date. Every other member and every other caller (no as-if visit) are unchanged.
-- Proof: scripts/checks/night_repack_check.mjs R11 (the old body gives no place). Rollback beside it.

BEGIN;
DO $guard$ BEGIN
  IF md5(pg_get_functiondef('ops.fn_night_chain(date,bigint,jsonb)'::regprocedure)) <> '8b43dedd15c856dd032dfde527f1296e' THEN
    RAISE EXCEPTION 'ops.fn_night_chain changed since it was read, re-read the live body';
  END IF;
END $guard$;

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
  IF v_start_held AND v_start_sent IS NOT NULL THEN v_origin := least(coalesce(v_origin, v_start_sent), v_start_sent); END IF;

  v_movable := (SELECT count(*) FROM jsonb_array_elements(v_members) e WHERE e ->> 'visit_status' = 'scheduled')::integer
               + CASE WHEN v_start_min IS NOT NULL AND NOT v_start_held THEN 1 ELSE 0 END;
  IF cardinality(v_held) = 0 THEN
    v_anchor := coalesce(CASE WHEN NOT coalesce(v_start_held, false) THEN v_start_min END,
      (SELECT ((extract(epoch FROM ((e ->> 'st')::timestamptz AT TIME ZONE 'America/New_York') - v_day0)) / 60)::integer
         FROM jsonb_array_elements(v_members) WITH ORDINALITY AS x(e, o) WHERE e ->> 'visit_status' = 'scheduled' ORDER BY o LIMIT 1));
  END IF;
  v_places := public.fn_night_chain_plan(v_anchor, v_movable, v_held, CASE WHEN cardinality(v_held) > 0 THEN v_origin END);
  IF v_places IS NULL THEN RETURN; END IF;                               -- J10: not a route, real times

  IF v_start_min IS NOT NULL AND NOT v_start_held THEN
    v_k := 1;
    kind := 'start'; item_id := v_start_id; stop_no := NULL; stops := v_n;
    slot_start := (v_day0 + make_interval(mins => v_places[1])) AT TIME ZONE 'America/New_York';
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

DO $verify$ BEGIN
  IF pg_get_functiondef('ops.fn_night_chain(date,bigint,jsonb)'::regprocedure) !~ 'OR v.id = v_asif_id' THEN RAISE EXCEPTION 'VERIFY failed'; END IF;
END $verify$;
COMMIT;
