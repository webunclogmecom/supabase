-- 2026-12-02_1400_night_chain_sweep.sql
-- Trello #255 step 7 (Fred: "go ahead with step 7"). The sweep the plan names for go-live AND for the kill switch
-- (Building Apps/Ops Portal/docs/specs/2026-11-30-255-night-shift-view-plan.md, section 11), not built until now:
-- switching night_chain_mode on changes nothing in Jobber by itself (the re-pack runs only when a night changes), and
-- switching it off does not put real times back. One function, service_role only, read-only in its dry run.
--   ops.night_chain_sweep(p_dry_run boolean DEFAULT true) RETURNS jsonb
-- From TONIGHT on (the shift date of now in ET: (now() in ET - 6 hours)::date, never CURRENT_DATE, which is UTC), over every
-- group (shift date, truck; NULL = no truck yet) holding a Calendar-owned, linked, scheduled night visit:
--   * mode 'test' or 'on' (go-live): each group's places still to send whose slot differs from the SENT record
--     (ops.request_night_chain_push, the step 6 re-pack, which also skips a person's move in Jobber and rows another writer holds);
--   * mode 'off' (the kill switch): each such visit whose SENT record differs from its REAL start/end gets one schedule push (with
--     the mode off its push sends the real time), and each night Start whose sent place differs from its real minute goes
--     through the M9 door (its task is then written at its real minute, 15 minutes).
-- Completed visits and nights that are over are never touched. The dry run returns what WOULD be asked, group by group, and
-- writes nothing. Logged in sync_log as 'night_chain_sweep'. Audit: no table changes (rule 8 not affected).
-- Rollback: 2026-12-02_rollback_night_chain_sweep.sql (DROP FUNCTION).
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE FUNCTION ops.night_chain_sweep(p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_mode text := coalesce((SELECT nullif(value, '') FROM public.app_config WHERE key = 'night_chain_mode'), 'off');
  v_tonight date := ((now() AT TIME ZONE 'America/New_York') - interval '6 hours')::date;
  g record;
  r record;
  v_items jsonb;
  v_n integer;
  v_total integer := 0;
  v_groups jsonb := '[]';
  v_min integer;
BEGIN
  FOR g IN
    SELECT sh.shift_date, v.vehicle_id, count(*)::integer AS visits
      FROM public.visits v
      CROSS JOIN LATERAL public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh
     WHERE v.deleted_at IS NULL AND v.visit_status = 'scheduled' AND v.source IN ('visit-calendar', 'supabase_cron')
       AND v.visit_date >= v_tonight AND sh.is_night AND sh.shift_date >= v_tonight
       AND EXISTS (SELECT 1 FROM public.entity_source_links l
                    WHERE l.entity_type = 'visit' AND l.source_system = 'jobber' AND l.entity_id = v.id)
     GROUP BY 1, 2
     ORDER BY 1, 2 NULLS LAST
  LOOP
    v_items := '[]';
    IF v_mode IN ('test', 'on') THEN
      -- what the re-pack would ask: a place still to send whose slot differs from the sent record (its own skips apply on the real run)
      SELECT coalesce(jsonb_agg(jsonb_build_object('kind', c.kind, 'id', c.item_id,
               'sent', to_char(s.sent_start_at AT TIME ZONE 'America/New_York', 'Mon DD HH12:MI AM'),
               'slot', to_char(c.slot_start AT TIME ZONE 'America/New_York', 'Mon DD HH12:MI AM')) ORDER BY c.slot_start), '[]')
        INTO v_items
        FROM ops.fn_night_chain(g.shift_date, g.vehicle_id, NULL) c
        LEFT JOIN sync.jobber_schedule_sent s
          ON s.entity_type = CASE c.kind WHEN 'start' THEN 'calendar_day_marker' ELSE 'visit' END AND s.entity_id = c.item_id
       WHERE c.pending AND NOT c.held
         AND (s.sent_start_at IS NULL OR date_trunc('minute', s.sent_start_at) <> date_trunc('minute', c.slot_start)
              OR date_trunc('minute', s.sent_end_at) IS DISTINCT FROM date_trunc('minute', c.slot_end));
      v_n := jsonb_array_length(v_items);
      IF NOT p_dry_run AND v_n > 0 THEN
        v_n := ops.request_night_chain_push(g.shift_date, g.vehicle_id, '{}', true);
      END IF;
    ELSE
      -- the kill switch: back to the real time, visit by visit, and each night Start's task to its real minute
      SELECT coalesce(jsonb_agg(jsonb_build_object('kind', 'visit', 'id', v.id,
               'sent', to_char(s.sent_start_at AT TIME ZONE 'America/New_York', 'Mon DD HH12:MI AM'),
               'real', to_char(v.start_at AT TIME ZONE 'America/New_York', 'Mon DD HH12:MI AM')) ORDER BY v.start_at, v.id), '[]')
        INTO v_items
        FROM public.visits v
        CROSS JOIN LATERAL public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh
        JOIN sync.jobber_schedule_sent s ON s.entity_type = 'visit' AND s.entity_id = v.id
       WHERE v.deleted_at IS NULL AND v.visit_status = 'scheduled' AND v.source IN ('visit-calendar', 'supabase_cron')
         AND v.visit_date >= v_tonight AND sh.is_night AND sh.shift_date = g.shift_date
         AND v.vehicle_id IS NOT DISTINCT FROM g.vehicle_id
         AND EXISTS (SELECT 1 FROM public.entity_source_links l
                      WHERE l.entity_type = 'visit' AND l.source_system = 'jobber' AND l.entity_id = v.id)
         AND (date_trunc('minute', s.sent_start_at) <> date_trunc('minute', v.start_at)
              OR date_trunc('minute', s.sent_end_at) IS DISTINCT FROM date_trunc('minute', v.end_at));
      SELECT v_items || coalesce(jsonb_agg(jsonb_build_object('kind', 'start', 'id', m.id,
               'sent', to_char(s.sent_start_at AT TIME ZONE 'America/New_York', 'Mon DD HH12:MI AM'))), '[]')
        INTO v_items
        FROM ops.calendar_day_markers m
        JOIN sync.jobber_schedule_sent s ON s.entity_type = 'calendar_day_marker' AND s.entity_id = m.id
       WHERE m.marker_type = 'start' AND m.shift = 'night' AND m.shift_date = g.shift_date
         AND m.vehicle_id IS NOT DISTINCT FROM g.vehicle_id
         AND date_trunc('minute', s.sent_start_at)
             <> date_trunc('minute', (m.marker_date + make_interval(mins => m.minutes)) AT TIME ZONE 'America/New_York');
      v_n := jsonb_array_length(v_items);
      IF NOT p_dry_run AND v_n > 0 THEN
        v_n := 0;
        FOR r IN SELECT e FROM jsonb_array_elements(v_items) e LOOP
          IF r.e ->> 'kind' = 'visit' THEN
            PERFORM 1 FROM public.visits v WHERE v.id = (r.e ->> 'id')::bigint FOR UPDATE SKIP LOCKED;
            CONTINUE WHEN NOT FOUND;
            UPDATE public.visits SET sync_state = 'pending' WHERE id = (r.e ->> 'id')::bigint AND sync_state IS DISTINCT FROM 'pending';
            PERFORM public.fn_request_jobber_push((r.e ->> 'id')::bigint, 'upsert', '["schedule"]'::jsonb);
          ELSE
            PERFORM 1 FROM ops.calendar_day_markers m WHERE m.id = (r.e ->> 'id')::bigint FOR UPDATE SKIP LOCKED;
            CONTINUE WHEN NOT FOUND;
            PERFORM set_config('app.marker_chain_repack', 'on', true);
            UPDATE ops.calendar_day_markers SET minutes = minutes WHERE id = (r.e ->> 'id')::bigint;
            PERFORM set_config('app.marker_chain_repack', 'off', true);
            PERFORM public.fn_request_marker_push((r.e ->> 'id')::bigint, 'upsert');
          END IF;
          v_n := v_n + 1;
        END LOOP;
      END IF;
    END IF;
    v_total := v_total + v_n;
    v_groups := v_groups || jsonb_build_object('shift_date', g.shift_date, 'vehicle_id', g.vehicle_id, 'visits', g.visits,
                                               CASE WHEN p_dry_run THEN 'would' ELSE 'asked' END, v_n, 'items', v_items);
  END LOOP;
  IF NOT p_dry_run THEN
    INSERT INTO public.sync_log (sync_source, started_at, finished_at, status, rows_updated, details)
    VALUES ('night_chain_sweep', clock_timestamp(), clock_timestamp(), 'success', v_total,
            jsonb_build_object('mode', v_mode, 'from', v_tonight, 'groups', v_groups));
  END IF;
  RETURN jsonb_build_object('mode', v_mode, 'from', v_tonight, 'dry_run', p_dry_run, 'total', v_total, 'groups', v_groups);
END $function$;

REVOKE ALL ON FUNCTION ops.night_chain_sweep(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION ops.night_chain_sweep(boolean) TO service_role;

DO $v$ BEGIN
  IF has_function_privilege('authenticated', 'ops.night_chain_sweep(boolean)', 'EXECUTE') THEN RAISE EXCEPTION 'sweep open to authenticated'; END IF;
  IF (ops.night_chain_sweep(true) ->> 'dry_run')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'dry run did not answer'; END IF;
END $v$;
COMMIT;
