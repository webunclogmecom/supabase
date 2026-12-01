-- Trello #255 (Htly7kE8), build STEP 3 of 9: the foundations of the Jobber night route, SWITCHED OFF.
-- Plan: Building Apps/Ops Portal/docs/specs/2026-11-30-255-night-shift-view-plan.md (sections 2, 4, 8). Fred picked every
-- recommendation (A2 B1 C1 D3 E1, all defaults) and W2 / J1 on 2026-12-01, then "go" for the build in steps.
-- His rule (voice note 2026-11-30): every visit of a night goes to Jobber on the date the shift starts, 15 minutes each,
-- one after the other, in the Calendar's order; the only real time is the Start.
--
-- NEW OBJECTS ONLY. Nothing existing is edited, so nothing reads or calls these yet: the push, the drift run, the views and
-- the apps behave exactly as before. The switch night_chain_mode is 'off', and with it fn_visit_jobber_slot answers nothing.
--   public.fn_visit_shift(date, timestamptz, timestamptz)   D1 to D3: anytime, night, shift, shift date (pure)
--   public.fn_night_chain_plan(int, int, int[], int)         J3 to J5, J10: the 15-minute places (pure arithmetic)
--   sync.jobber_schedule_sent + public.fn_record_schedule_sent   D15: the last time we SENT to Jobber (written from step 4)
--   ops.fn_night_chain(date, bigint, jsonb)                  D6, D7, D11 to D13, D17: one night's route of one truck
--   public.fn_visit_jobber_slot(bigint, jsonb)               D16: what Jobber should hold for one visit (no row = no opinion)
--   public.app_config: night_chain_mode ('off' | 'test' | 'on'), night_chain_from, night_guard_from ('' = not set)
--
-- House rules:
-- - Rule 8, audit: sync.jobber_schedule_sent OPTS OUT (a machine record of what was sent, written only by the push; no
--   person edits it; one row per visit or Start, overwritten on every send). The three app_config keys are switches
--   changed only by migration, so each change is its own file. RLS is ON for the new table (the other sync tables run with
--   it off): no policy, so only service_role and db_backup_reader (both bypass RLS) read it.
-- - Rule 1: no jobber_* column on a business table; sync.jobber_schedule_sent holds no Jobber id at all.
-- - Grants: REVOKE ALL from PUBLIC, anon, authenticated on every new object; the two pure functions are given to
--   authenticated too (a view an app reads may call them later, and an INVOKER function inside an owner-rights view runs
--   with the caller's EXECUTE: the asymmetry of Supabase/CLAUDE.md). The chain readers are service_role only for now.
-- - The sync schema is not exposed to the API, so the push writes through public.fn_record_schedule_sent (SECURITY DEFINER,
--   service_role only), the same way it writes sync.jobber_visit_schedule_observed today.
-- Minutes are counted from 12:00 AM ET of the shift date D: 2:30 AM of D+1 is minute 1590, 11:59 PM is 1439. Every Jobber
-- place is on the evening of D (6:00 PM to 11:59 PM), so no place ever falls in a clock-change hour (J6).
-- Undo: 2026-12-01_rollback_night_chain_foundations.sql. Proof: the VERIFY below (the pure cases of the plan's unit table)
-- and scripts/checks/night_chain_slots.mjs (the cases that need visits, run on 112-YA fixtures and rolled back).
BEGIN;
SET LOCAL lock_timeout = '3s';

-- 1. The switches, off. '' means not set.
INSERT INTO public.app_config (key, value) VALUES
  ('night_chain_mode', 'off'), ('night_chain_from', ''), ('night_guard_from', '')
ON CONFLICT (key) DO NOTHING;

-- 2. D1 to D3: what kind of visit this is, and the night it belongs to. One place for the rule.
CREATE FUNCTION public.fn_visit_shift(p_visit_date date, p_start_at timestamptz, p_end_at timestamptz,
  OUT is_all_day boolean, OUT is_night boolean, OUT shift text, OUT shift_date date)
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = '' AS $fn$
  WITH l AS (
    SELECT (p_start_at AT TIME ZONE 'America/New_York') AS s, (p_end_at AT TIME ZONE 'America/New_York') AS e
  ), a AS (
    -- D1 Anytime: no start, or a 12:00 AM start that ends 11:59 PM the same ET date or lasts 23 hours or more
    -- (the all-day rows of Nov 1 last 24:59:59; a spring-forward all-day day lasts 22:59:59 and still ends 11:59 PM).
    SELECT l.s,
      (p_start_at IS NULL OR (l.s::time = time '00:00' AND p_end_at IS NOT NULL
        AND ((l.e::date = l.s::date AND l.e::time >= time '23:59') OR p_end_at - p_start_at >= interval '23 hours'))) AS allday
    FROM l
  )
  SELECT a.allday,
    -- D2: the START decides. 5:59 PM day, 6:00 PM night, 5:59 AM night, 6:00 AM day.
    (NOT a.allday AND (extract(hour FROM a.s) >= 18 OR extract(hour FROM a.s) < 6)),
    CASE WHEN a.allday THEN 'anytime' WHEN extract(hour FROM a.s) >= 18 OR extract(hour FROM a.s) < 6 THEN 'night' ELSE 'day' END,
    -- D3: six hours on the WALL clock, so 5:30 AM of the fall-back morning still belongs to the night before.
    CASE WHEN a.allday THEN p_visit_date ELSE (a.s - interval '6 hours')::date END
  FROM a
$fn$;

-- 3. J3 to J5 and J10: the 15-minute places of the movable items, as minutes from 12:00 AM of D, in order.
--    Nothing held: begin at the anchor, or earlier just enough to end by 11:59 PM (Fred's pick 2, "slide it").
--    Something held: the free places from the origin, skipping every held place; if that runs past 11:59 PM, the last free
--    places counted back from 11:59 PM. NULL = cannot be a route (it would begin before 6:00 PM): real times instead.
CREATE FUNCTION public.fn_night_chain_plan(p_anchor_min integer, p_movable integer,
  p_held_mins integer[] DEFAULT '{}', p_origin_min integer DEFAULT NULL)
RETURNS integer[] LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $fn$
DECLARE
  v_held integer[] := coalesce(p_held_mins, '{}');
  v_out integer[] := '{}';
  v_begin integer;
  v_p integer;
BEGIN
  IF p_movable IS NULL OR p_movable <= 0 THEN RETURN '{}'; END IF;
  IF cardinality(v_held) = 0 THEN
    IF p_anchor_min IS NULL THEN RETURN NULL; END IF;
    v_begin := least(p_anchor_min, 1439 - 15 * p_movable);
    IF v_begin < 1080 THEN RETURN NULL; END IF;
    RETURN ARRAY(SELECT v_begin + 15 * g FROM generate_series(0, p_movable - 1) AS g ORDER BY g);
  END IF;
  -- a place is free when it overlaps no held place (held places can sit on another 15-minute grid)
  v_p := coalesce(p_origin_min, (SELECT min(h) FROM unnest(v_held) AS h));
  WHILE cardinality(v_out) < p_movable LOOP
    IF NOT EXISTS (SELECT 1 FROM unnest(v_held) AS h WHERE v_p < h + 15 AND h < v_p + 15) THEN v_out := v_out || v_p; END IF;
    v_p := v_p + 15;
  END LOOP;
  IF v_out[p_movable] + 15 <= 1439 THEN RETURN v_out; END IF;
  v_out := '{}';
  v_p := 1424;
  WHILE cardinality(v_out) < p_movable LOOP
    IF v_p < 1080 THEN RETURN NULL; END IF;
    IF NOT EXISTS (SELECT 1 FROM unnest(v_held) AS h WHERE v_p < h + 15 AND h < v_p + 15) THEN v_out := v_p || v_out; END IF;
    v_p := v_p - 15;
  END LOOP;
  RETURN v_out;
END
$fn$;

-- 4. D15: the last time we SENT to Jobber, per visit and per Start. Written only after Jobber confirmed the write
--    (from step 4). It is what tells our own late write from a person's move (G3) and where a finished stop sits (J4).
CREATE TABLE sync.jobber_schedule_sent (
  entity_type text NOT NULL CHECK (entity_type IN ('visit', 'calendar_day_marker')),
  entity_id bigint NOT NULL,
  sent_start_at timestamptz,
  sent_end_at timestamptz,
  sent_all_day boolean NOT NULL DEFAULT false,
  chain_vehicle_id bigint,          -- the truck whose route this place was part of; 0 = "No truck yet"; NULL = not a route place
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_type, entity_id)
);
ALTER TABLE sync.jobber_schedule_sent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE sync.jobber_schedule_sent FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE sync.jobber_schedule_sent TO service_role;
GRANT SELECT ON TABLE sync.jobber_schedule_sent TO db_backup_reader;
COMMENT ON TABLE sync.jobber_schedule_sent IS 'Trello #255: the last schedule we sent to Jobber and Jobber confirmed, per visit or Start. Audit opt-out (machine record). Written by public.fn_record_schedule_sent.';

CREATE FUNCTION public.fn_record_schedule_sent(p_entity_type text, p_entity_id bigint, p_start timestamptz, p_end timestamptz,
  p_all_day boolean, p_chain_vehicle_id bigint DEFAULT NULL)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $fn$
  INSERT INTO sync.jobber_schedule_sent AS s (entity_type, entity_id, sent_start_at, sent_end_at, sent_all_day, chain_vehicle_id, sent_at)
  VALUES (p_entity_type, p_entity_id, p_start, p_end, coalesce(p_all_day, false), p_chain_vehicle_id, now())
  ON CONFLICT (entity_type, entity_id) DO UPDATE
    SET sent_start_at = EXCLUDED.sent_start_at, sent_end_at = EXCLUDED.sent_end_at, sent_all_day = EXCLUDED.sent_all_day,
        chain_vehicle_id = EXCLUDED.chain_vehicle_id, sent_at = EXCLUDED.sent_at
$fn$;

-- 5. One night's route of one truck (p_vehicle_id NULL = the "No truck yet" route). One row per item, in route order:
--    the Start first when there is one, then the visits. p_as_if: {"start_min": n} a Start at that minute (from step 5 the
--    real night Start is read from the markers); {"visit": {"id": n, "start_at": "..."}} a visit as if at that time (the
--    drawer saves Jobber first, P14). No rows when the switch is off, the night is before night_chain_from, the night is
--    over (6:00 AM of D+1), in 'test' mode a member is not 112-YA, or the route cannot fit after 6:00 PM (J10).
CREATE FUNCTION ops.fn_night_chain(p_shift_date date, p_vehicle_id bigint, p_as_if jsonb DEFAULT NULL)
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
    WHERE v.deleted_at IS NULL
      AND v.visit_date BETWEEN p_shift_date - 1 AND p_shift_date + 2
      AND v.source IN ('visit-calendar', 'supabase_cron')
      AND v.visit_status IN ('scheduled', 'completed')
      AND sh.is_night AND sh.shift_date = p_shift_date
      AND v.vehicle_id IS NOT DISTINCT FROM p_vehicle_id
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
  -- (a held Start's own place comes from its sent record from step 5; until then a held Start occupies no place)
  -- J4's origin: the first place this route was last sent with (held or not); the plan falls back to the first held place
  SELECT min(((extract(epoch FROM ((e ->> 'sent_st')::timestamptz AT TIME ZONE 'America/New_York') - v_day0)) / 60)::integer)
    INTO v_origin
  FROM jsonb_array_elements(v_members) e
  WHERE e ->> 'sent_st' IS NOT NULL AND e ->> 'sent_chain' IS NOT NULL;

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

-- 6. D16: what Jobber should hold for one visit. A row only for a still-to-do visit of a route; no row = the push keeps
--    sending the real date and time exactly as today (P6).
CREATE FUNCTION public.fn_visit_jobber_slot(p_visit_id bigint, p_as_if jsonb DEFAULT NULL)
RETURNS TABLE (chained boolean, guarded boolean, pending boolean, slot_start timestamptz, slot_end timestamptz,
  shift_date date, chain_vehicle_id bigint, stop_no integer, stops integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v public.visits;
  v_start timestamptz;
  v_sh record;
  v_guard date := (SELECT nullif(value, '')::date FROM public.app_config WHERE key = 'night_guard_from');
  r record;
BEGIN
  SELECT * INTO v FROM public.visits WHERE id = p_visit_id;
  IF NOT FOUND OR v.deleted_at IS NOT NULL OR v.visit_status <> 'scheduled' THEN RETURN; END IF;
  v_start := coalesce(CASE WHEN (p_as_if #>> '{visit,id}')::bigint = p_visit_id THEN (p_as_if #>> '{visit,start_at}')::timestamptz END, v.start_at);
  SELECT * INTO v_sh FROM public.fn_visit_shift(v.visit_date, v_start,
    CASE WHEN v_start IS DISTINCT FROM v.start_at THEN v_start + (v.end_at - v.start_at) ELSE v.end_at END);
  IF NOT v_sh.is_night THEN RETURN; END IF;
  FOR r IN SELECT * FROM ops.fn_night_chain(v_sh.shift_date, v.vehicle_id, p_as_if) c WHERE c.kind = 'visit' AND c.item_id = p_visit_id LOOP
    chained := true;
    guarded := v_guard IS NOT NULL AND v_sh.shift_date >= v_guard;
    pending := r.pending; slot_start := r.slot_start; slot_end := r.slot_end;
    shift_date := v_sh.shift_date; chain_vehicle_id := coalesce(v.vehicle_id, 0); stop_no := r.stop_no; stops := r.stops;
    RETURN NEXT;
  END LOOP;
END
$fn$;

-- 7. Grants: nothing by default; the pure helpers to the apps' role, the rest to the server key.
REVOKE ALL ON FUNCTION public.fn_visit_shift(date, timestamptz, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_night_chain_plan(integer, integer, integer[], integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_visit_shift(date, timestamptz, timestamptz) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_night_chain_plan(integer, integer, integer[], integer) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_record_schedule_sent(text, bigint, timestamptz, timestamptz, boolean, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION ops.fn_night_chain(date, bigint, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_visit_jobber_slot(bigint, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_record_schedule_sent(text, bigint, timestamptz, timestamptz, boolean, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION ops.fn_night_chain(date, bigint, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_visit_jobber_slot(bigint, jsonb) TO service_role;

-- 8. VERIFY: the pure cases of the plan's unit table (section 12), the shift boundaries, the grants, the switch off.
DO $verify$
DECLARE
  f text := '';
  chk record;
BEGIN
  -- case 1, Fred's own example: Start 7:40 PM (1180), first visit 8:00 PM, 4 visits: places 7:40 / 7:55 / 8:10 / 8:25 / 8:40
  IF public.fn_night_chain_plan(1180, 5) IS DISTINCT FROM ARRAY[1180, 1195, 1210, 1225, 1240] THEN f := f || ' case1'; END IF;
  -- case 2, no Start, 3 visits from 8:30 PM
  IF public.fn_night_chain_plan(1230, 3) IS DISTINCT FROM ARRAY[1230, 1245, 1260] THEN f := f || ' case2'; END IF;
  -- case 3, lone 2:30 AM visit (1590) with a Start at 2:10 AM (1570): task 11:29 PM, visit 11:44 PM
  IF public.fn_night_chain_plan(1570, 2) IS DISTINCT FROM ARRAY[1409, 1424] THEN f := f || ' case3'; END IF;
  -- case 4, lone 2:30 AM, no Start: 11:44 to 11:59 PM
  IF public.fn_night_chain_plan(1590, 1) IS DISTINCT FROM ARRAY[1424] THEN f := f || ' case4'; END IF;
  -- case 5, 9 visits from 11:15 PM: with a Start (10:55 PM) begins 9:29 PM; without, 9:44 PM
  IF (public.fn_night_chain_plan(1375, 10))[1] <> 1289 OR (public.fn_night_chain_plan(1375, 10))[10] <> 1424 THEN f := f || ' case5a'; END IF;
  IF (public.fn_night_chain_plan(1395, 9))[1] <> 1304 OR (public.fn_night_chain_plan(1395, 9))[9] <> 1424 THEN f := f || ' case5b'; END IF;
  -- case 6, the edge of the slide: 3 visits from 11:14 PM fit (slide 0); from 11:15 PM slide 1 minute
  IF public.fn_night_chain_plan(1394, 3) IS DISTINCT FROM ARRAY[1394, 1409, 1424] THEN f := f || ' case6a'; END IF;
  IF public.fn_night_chain_plan(1395, 3) IS DISTINCT FROM ARRAY[1394, 1409, 1424] THEN f := f || ' case6b'; END IF;
  -- case 7, 20 visits from 10:00 PM with a Start (21 places): begins 6:44 PM (1439 - 15 x 21 = 1124), ends 11:59 PM
  IF (public.fn_night_chain_plan(1320, 21))[1] <> 1124 OR (public.fn_night_chain_plan(1320, 21))[21] <> 1424 THEN f := f || ' case7'; END IF;
  -- case 8 / J10: 23 visits with a Start (24 places) would begin before 6:00 PM: not a route
  IF public.fn_night_chain_plan(1320, 24) IS NOT NULL THEN f := f || ' case8a'; END IF;
  IF public.fn_night_chain_plan(1320, 23) IS NULL THEN f := f || ' case8b'; END IF;   -- 22 stops + Start: still a route
  -- case 10, Example 5: A (8:00) and C (8:30) finished and held; B, E, D still to do: 8:15, 8:45, 9:00
  IF public.fn_night_chain_plan(NULL, 3, ARRAY[1200, 1230]) IS DISTINCT FROM ARRAY[1215, 1245, 1260] THEN f := f || ' case10'; END IF;
  -- case 11, Example 8: Start 9:29 and stop 1 9:44 held; 9 still to do: 9:14, then 9:59 to 11:29, last 11:44
  IF public.fn_night_chain_plan(NULL, 9, ARRAY[1289, 1304]) IS DISTINCT FROM ARRAY[1274, 1319, 1334, 1349, 1364, 1379, 1394, 1409, 1424] THEN f := f || ' case11'; END IF;
  -- case 13: A 11:30 PM, B 1:00 AM, C 2:30 AM, no Start -> 11:14 / 11:29 / 11:44 PM; A dragged to 12:15 AM -> the same;
  -- A skipped -> B 11:29, C 11:44
  IF public.fn_night_chain_plan(1410, 3) IS DISTINCT FROM ARRAY[1394, 1409, 1424] THEN f := f || ' case13a'; END IF;
  IF public.fn_night_chain_plan(1455, 3) IS DISTINCT FROM ARRAY[1394, 1409, 1424] THEN f := f || ' case13b'; END IF;
  IF public.fn_night_chain_plan(1500, 2) IS DISTINCT FROM ARRAY[1409, 1424] THEN f := f || ' case13c'; END IF;
  -- case 22 invariants over a sweep: increasing by 15, never before 6:00 PM, last end at or before 11:59 PM
  FOR m IN 1080..1800 BY 7 LOOP
    FOR chk IN SELECT n, public.fn_night_chain_plan(m, n) AS p FROM generate_series(1, 23) AS n LOOP
      IF chk.p IS NOT NULL AND (chk.p[1] < 1080 OR chk.p[chk.n] + 15 > 1439
         OR EXISTS (SELECT 1 FROM generate_series(2, chk.n) AS i WHERE chk.p[i] - chk.p[i - 1] <> 15)) THEN
        f := f || ' case22@' || m || '/' || chk.n; EXIT;
      END IF;
    END LOOP;
  END LOOP;
  -- case 18: 5:59 PM day, 6:00 PM night, 5:59 AM night, 6:00 AM day (EST, Dec 2 2026)
  IF (public.fn_visit_shift('2026-12-02', '2026-12-02 17:59-05', '2026-12-02 18:29-05')).shift <> 'day'
     OR (public.fn_visit_shift('2026-12-02', '2026-12-02 18:00-05', '2026-12-02 18:30-05')).shift <> 'night'
     OR (public.fn_visit_shift('2026-12-03', '2026-12-03 05:59-05', '2026-12-03 06:29-05')).shift_date <> '2026-12-02'
     OR (public.fn_visit_shift('2026-12-03', '2026-12-03 06:00-05', '2026-12-03 06:30-05')).shift <> 'day' THEN f := f || ' case18'; END IF;
  -- case 19: 5:30 AM on the fall-back morning 2027-11-07 belongs to the night of Nov 6; 1:30 AM twice, both that night
  IF (public.fn_visit_shift('2027-11-07', '2027-11-07 05:30-05', '2027-11-07 06:00-05')).shift_date <> '2027-11-06'
     OR (public.fn_visit_shift('2027-11-07', '2027-11-07 01:30-04', '2027-11-07 02:00-05')).shift_date <> '2027-11-06'
     OR (public.fn_visit_shift('2027-11-07', '2027-11-07 01:30-05', '2027-11-07 02:00-05')).shift_date <> '2027-11-06' THEN f := f || ' case19'; END IF;
  -- case 17: the 24:59:59 all-day row of Nov 1 and a 22:59:59 spring-forward all-day row of Mar 14 2027 are Anytime
  IF NOT (public.fn_visit_shift('2026-11-01', '2026-11-01 00:00-04', '2026-11-01 23:59:59-05')).is_all_day
     OR NOT (public.fn_visit_shift('2027-03-14', '2027-03-14 00:00-05', '2027-03-14 23:59:59-04')).is_all_day
     OR (public.fn_visit_shift('2026-12-02', '2026-12-02 00:00-05', '2026-12-02 00:30-05')).is_all_day THEN f := f || ' case17'; END IF;
  -- the switch is off and nothing answers
  IF (SELECT value FROM public.app_config WHERE key = 'night_chain_mode') <> 'off' THEN f := f || ' switch'; END IF;
  IF EXISTS (SELECT 1 FROM public.visits v, LATERAL public.fn_visit_jobber_slot(v.id) s
             WHERE v.deleted_at IS NULL AND v.visit_status = 'scheduled' AND v.start_at > now() AND v.start_at < now() + interval '14 days') THEN f := f || ' offAnswers'; END IF;
  -- grants: no browser role can run the readers or the writer, nor read the sent record
  IF has_function_privilege('authenticated', 'ops.fn_night_chain(date, bigint, jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_visit_jobber_slot(bigint, jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_record_schedule_sent(text, bigint, timestamptz, timestamptz, boolean, bigint)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_visit_shift(date, timestamptz, timestamptz)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'sync.jobber_schedule_sent', 'SELECT') THEN f := f || ' grants'; END IF;
  IF f <> '' THEN RAISE EXCEPTION 'VERIFY failed:%', f; END IF;
END
$verify$;

COMMIT;
