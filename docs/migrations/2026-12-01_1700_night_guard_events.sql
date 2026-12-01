-- Trello #255 (Htly7kE8), build step 4, part c (database half): what the drift run needs to put a night visit back and
-- tell the office. Plan: Building Apps/Ops Portal/docs/specs/2026-11-30-255-night-shift-view-plan.md, section 6 (G1 to G11,
-- "The message"). SWITCHED OFF: nothing is guarded (night_guard_from ''), no route exists (night_chain_mode 'off'), and the
-- new post switch night_guard_slack is 'off'. Until it is on, a put-back is logged in sync_log only (plan phase 2b).
-- What changes, and nothing else:
--   1. public.slack_event_posts: its kind CHECK also allows 'night_route_guard' (ref_id = the sync_log event row).
--   2. public.app_config 'night_guard_slack': 'off' | 'test' (post only 112-YA events, marked [TEST]) | 'on'.
--   3. NEW public.fn_night_guard_facts(bigint): the fresh facts G1 asks for, read just before the run decides: what Jobber
--      should hold (the route place, or the visit's own times), the sent record, the push state, whether the visit's night
--      is SETTLED (D17: no visit of its truck-night is 'pending' and the newest send is over 2 minutes old), its stop, the
--      route's places (to word "moved to stop 5"), and whether it is a test.
--   4. NEW public.fn_night_route_slack_claim(bigint, boolean, boolean): one post per event, claimed first; which event of
--      the truck-night this is (the 3rd time adds a line) and the first post's thread. The shared fn_slack_event_claim is
--      not touched (its intake branches add a list of approvers no night post may carry).
--   5. public.calendar_visit_drift_candidates (the 1600 body, one column added): sync_state, so a visit whose push is in
--      flight is never adopted or shown as a card.
-- Rule 8: no new table. Undo: 2026-12-01_rollback_night_guard_events.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';

-- 1.
ALTER TABLE public.slack_event_posts DROP CONSTRAINT slack_event_posts_event_kind_check;
ALTER TABLE public.slack_event_posts ADD CONSTRAINT slack_event_posts_event_kind_check
  CHECK (event_kind = ANY (ARRAY['form_back'::text, 'version_waiting'::text, 'night_route_guard'::text]));

-- 2.
INSERT INTO public.app_config (key, value) VALUES ('night_guard_slack', 'off') ON CONFLICT (key) DO NOTHING;

-- 3.
CREATE FUNCTION public.fn_night_guard_facts(p_visit_id bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v public.visits;
  sh record;
  sl record;
  ss sync.jobber_schedule_sent;
  v_settled boolean;
  v_route jsonb;
BEGIN
  SELECT * INTO v FROM public.visits WHERE id = p_visit_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO sh FROM public.fn_visit_shift(v.visit_date, v.start_at, v.end_at);
  SELECT * INTO sl FROM public.fn_visit_jobber_slot(p_visit_id) LIMIT 1;
  SELECT * INTO ss FROM sync.jobber_schedule_sent WHERE entity_type = 'visit' AND entity_id = p_visit_id;
  -- D17 over the visit's truck-night (its own night when it is not a night visit)
  SELECT NOT bool_or(o.sync_state = 'pending') AND coalesce(max(s2.sent_at), '-infinity') < now() - interval '2 minutes'
    INTO v_settled
  FROM public.visits o
  CROSS JOIN LATERAL public.fn_visit_shift(o.visit_date, o.start_at, o.end_at) osh
  LEFT JOIN sync.jobber_schedule_sent s2 ON s2.entity_type = 'visit' AND s2.entity_id = o.id
  WHERE o.deleted_at IS NULL AND o.visit_status = 'scheduled' AND o.source IN ('visit-calendar', 'supabase_cron')
    AND o.visit_date BETWEEN v.visit_date - 1 AND v.visit_date + 1
    AND (o.id = p_visit_id OR (sh.is_night AND osh.is_night AND osh.shift_date = sh.shift_date AND o.vehicle_id IS NOT DISTINCT FROM v.vehicle_id));
  IF sl.slot_start IS NOT NULL THEN
    SELECT jsonb_agg(jsonb_build_object('visit_id', z.item_id, 'stop', z.stop_no, 'start', z.slot_start) ORDER BY z.stop_no)
      INTO v_route
    FROM ops.fn_night_chain(sh.shift_date, v.vehicle_id, NULL) z WHERE z.kind = 'visit';
  END IF;
  RETURN jsonb_build_object(
    'visit_id', v.id, 'visit_date', v.visit_date, 'sync_state', v.sync_state, 'status', v.visit_status,
    'shift_date', sh.shift_date, 'is_night', sh.is_night, 'vehicle_id', coalesce(v.vehicle_id, 0),
    'truck', coalesce((SELECT t.name FROM public.vehicles t WHERE t.id = v.vehicle_id), 'No truck yet'),
    'client_code', c.client_code, 'client_name', c.name,
    'test', coalesce(public.fn_is_non_customer(v.client_id, array['test', 'fixture']), false),
    'guarded', public.fn_visit_guarded(p_visit_id), 'chained', sl.slot_start IS NOT NULL,
    'expected_start', CASE WHEN sl.slot_start IS NOT NULL THEN sl.slot_start WHEN sh.is_all_day THEN NULL ELSE v.start_at END,
    'expected_end', CASE WHEN sl.slot_start IS NOT NULL THEN sl.slot_end WHEN sh.is_all_day THEN NULL ELSE v.end_at END,
    'expected_all_day', sl.slot_start IS NULL AND sh.is_all_day,
    'stop', sl.stop_no, 'stops', sl.stops, 'route', coalesce(v_route, '[]'::jsonb),
    'sent_start', ss.sent_start_at, 'sent_end', ss.sent_end_at, 'sent_all_day', ss.sent_all_day, 'sent_at', ss.sent_at,
    'settled', coalesce(v_settled, false))
  FROM public.clients c WHERE c.id = v.client_id;
END
$fn$;

-- 4.
CREATE FUNCTION public.fn_night_route_slack_claim(p_event_id bigint, p_post_test boolean DEFAULT false, p_dry_run boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  e public.sync_log;
  v_nth integer;
  v_thread text;
BEGIN
  SELECT * INTO e FROM public.sync_log WHERE id = p_event_id AND sync_source = 'night_route_guard';
  IF NOT FOUND THEN RETURN jsonb_build_object('skip', 'not_found'); END IF;
  -- the event's number for its truck-night, and the first post of that truck-night that reached Slack (its thread)
  SELECT count(*) INTO v_nth FROM public.sync_log o
   WHERE o.sync_source = 'night_route_guard' AND o.id <= e.id
     AND o.details ->> 'shift_date' = e.details ->> 'shift_date' AND o.details ->> 'vehicle_id' = e.details ->> 'vehicle_id';
  SELECT p.message_ts INTO v_thread FROM public.slack_event_posts p JOIN public.sync_log o ON o.id = p.ref_id
   WHERE p.event_kind = 'night_route_guard' AND p.message_ts IS NOT NULL AND o.id < e.id
     AND o.details ->> 'shift_date' = e.details ->> 'shift_date' AND o.details ->> 'vehicle_id' = e.details ->> 'vehicle_id'
   ORDER BY o.id LIMIT 1;
  IF p_dry_run THEN RETURN e.details || jsonb_build_object('nth', v_nth, 'thread_ts', v_thread); END IF;
  IF coalesce((e.details ->> 'test')::boolean, false) AND NOT coalesce(p_post_test, false) THEN RETURN jsonb_build_object('skip', 'test_client'); END IF;
  INSERT INTO public.slack_event_posts (event_kind, ref_id) VALUES ('night_route_guard', p_event_id) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN jsonb_build_object('skip', 'already_claimed'); END IF;
  RETURN e.details || jsonb_build_object('nth', v_nth, 'thread_ts', v_thread);
END
$fn$;

-- 5.
DROP FUNCTION public.calendar_visit_drift_candidates(integer, integer);
CREATE FUNCTION public.calendar_visit_drift_candidates(p_back_days integer DEFAULT 7, p_fwd_days integer DEFAULT 184)
 RETURNS TABLE(id bigint, visit_date date, start_at timestamp with time zone, end_at timestamp with time zone, jobber_gid text,
               expected_start_at timestamptz, expected_end_at timestamptz, chained boolean, guarded boolean,
               sent_start_at timestamptz, sent_end_at timestamptz, sent_all_day boolean, sent_at timestamptz, sync_state text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT v.id, v.visit_date, v.start_at, v.end_at, esl.source_id AS jobber_gid,
         sl.slot_start, sl.slot_end, sl.slot_start IS NOT NULL, public.fn_visit_guarded(v.id),
         ss.sent_start_at, ss.sent_end_at, ss.sent_all_day, ss.sent_at, (SELECT vv.sync_state FROM public.visits vv WHERE vv.id = v.id)
  FROM public.v_visits_live v          -- canonical soft-delete-filtered base
  JOIN public.entity_source_links esl
    ON esl.entity_type = 'visit'
   AND esl.source_system = 'jobber'
   AND esl.entity_id = v.id            -- only visits already LINKED to Jobber
  LEFT JOIN LATERAL (SELECT z.slot_start, z.slot_end FROM public.fn_visit_jobber_slot(v.id) z LIMIT 1) sl ON true
  LEFT JOIN sync.jobber_schedule_sent ss ON ss.entity_type = 'visit' AND ss.entity_id = v.id
  WHERE v.source IN ('visit-calendar', 'supabase_cron')   -- DB-mastered visits only
    AND v.visit_status = 'scheduled'
    AND v.visit_date BETWEEN (CURRENT_DATE - p_back_days) AND (CURRENT_DATE + p_fwd_days);
$function$;
REVOKE ALL ON FUNCTION public.calendar_visit_drift_candidates(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calendar_visit_drift_candidates(integer, integer) TO service_role, authenticated;

REVOKE ALL ON FUNCTION public.fn_night_guard_facts(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_night_route_slack_claim(bigint, boolean, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_night_guard_facts(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_night_route_slack_claim(bigint, boolean, boolean) TO service_role;

DO $verify$
DECLARE f text := ''; j jsonb;
BEGIN
  IF (SELECT value FROM public.app_config WHERE key = 'night_guard_slack') <> 'off' THEN f := f || ' slack_switch'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.calendar_visit_drift_candidates(7, 184) c WHERE c.sync_state IS NOT NULL) THEN f := f || ' sync_state'; END IF;
  SELECT public.fn_night_guard_facts(c.id) INTO j FROM public.calendar_visit_drift_candidates(7, 184) c LIMIT 1;
  IF j IS NULL OR NOT (j ? 'settled') OR (j ->> 'chained')::boolean THEN f := f || ' facts'; END IF;
  IF (SELECT fn_night_route_slack_claim ->> 'skip' FROM public.fn_night_route_slack_claim(-1)) IS DISTINCT FROM 'not_found' THEN f := f || ' claim'; END IF;
  IF has_function_privilege('authenticated', 'public.fn_night_guard_facts(bigint)', 'EXECUTE') THEN f := f || ' grants'; END IF;
  IF f <> '' THEN RAISE EXCEPTION 'VERIFY failed:%', f; END IF;
END
$verify$;
COMMIT;
