-- Trello #255 (Htly7kE8), build step 3, correction made before anything reads it: ops.fn_night_chain only.
-- Found by the standing check's fixture case 15 of the plan's unit table ("A finished stop's truck changed: no stop still
-- to do moves"). 2026-12-01_1400 grouped a finished stop by its CURRENT truck and night, so when the GPS truck job moved it
-- to another truck (or the completion job moved its real time), its held place left the route and the stops still to do
-- re-anchored on their real times: they would have moved in Jobber mid-route.
-- Changes, nothing else (the body is copied from 2026-12-01_1400 and edited at four anchors, each matched once):
--   1. a finished stop with a route place in the sent record (chain_vehicle_id not null) is a member of the route and the
--      night it was SENT with (truck = chain_vehicle_id, 0 = "No truck yet"; night = its sent place, which is always on
--      the evening of the shift date); every other visit is grouped as before;
--   2. p_as_if may carry "start_sent_min": the place a held Start holds, until step 5 reads it from the Start's own sent
--      record; it is added to the held places and to the origin (plan case 11, Example 8).
-- Still switched off (night_chain_mode 'off'): nothing calls it yet. Undo: re-run the CREATE OR REPLACE of
-- ops.fn_night_chain from 2026-12-01_1400 (the rollback of that file drops everything).
-- Proof: scripts/checks/night_chain_slots.mjs, run with --with this file before applying (all cases pass) and against
-- the 1400 body (case 15 and case 11 fail: the control); then again after applying.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION ops.fn_night_chain(p_shift_date date, p_vehicle_id bigint, p_as_if jsonb DEFAULT NULL)
RETURNS TABLE (kind text, item_id bigint, stop_no integer, stops integer, slot_start timestamptz, slot_end timestamptz,
  held boolean, pending boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_mode text := coalesce((SELECT nullif(value, '') FROM public.app_config WHERE key = 'night_chain_mode'), 'off');
  v_from date := (SELECT nullif(value, '')::date FROM public.app_config WHERE key = 'night_chain_from');
  v_day0 timestamp := p_shift_date::timestamp;                          -- 12:00 AM of D, wall clock
  v_over timestamptz := ((p_shift_date + 1)::timestamp + interval '6 hours') AT TIME ZONE 'America/New_York';
  v_asif_id bigint := nullif(p_as_if #>> '{visit,id}', '')::bigint;
  v_asif_start timestamptz := nullif(p_as_if #>> '{visit,start_at}', '')::timestamptz;
  v_start_min integer := nullif(p_as_if ->> 'start_min', '')::integer;
  v_start_sent integer := nullif(p_as_if ->> 'start_sent_min', '')::integer;   -- until step 5 reads the Start's sent record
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
  IF now() >= v_over THEN RETURN; END IF;                                -- D8: a night that is over is never re-timed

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
      AND v.visit_date BETWEEN p_shift_date - 1 AND p_shift_date + 2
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
    kind := 'start'; item_id := NULL; stop_no := NULL; stops := v_n;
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
$fn$;

REVOKE ALL ON FUNCTION ops.fn_night_chain(date, bigint, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION ops.fn_night_chain(date, bigint, jsonb) TO service_role;
DO $verify$
BEGIN
  IF has_function_privilege('authenticated', 'ops.fn_night_chain(date, bigint, jsonb)', 'EXECUTE') THEN RAISE EXCEPTION 'VERIFY failed: grants'; END IF;
  IF (SELECT value FROM public.app_config WHERE key = 'night_chain_mode') <> 'off' THEN RAISE EXCEPTION 'VERIFY failed: switch'; END IF;
  IF pg_get_functiondef('ops.fn_night_chain(date, bigint, jsonb)'::regprocedure) !~ 'on_route' THEN RAISE EXCEPTION 'VERIFY failed: body'; END IF;
END
$verify$;
COMMIT;
