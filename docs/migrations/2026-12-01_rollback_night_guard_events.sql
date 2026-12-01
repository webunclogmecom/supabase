-- Undo of 2026-12-01_1700_night_guard_events.sql (Trello #255 step 4c). Undo the drift run's deploy first (it calls these).
-- A claim row of kind 'night_route_guard' blocks putting the old CHECK back: delete those rows first (they only record posts).
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP FUNCTION public.calendar_visit_drift_candidates(integer, integer);
CREATE FUNCTION public.calendar_visit_drift_candidates(p_back_days integer DEFAULT 7, p_fwd_days integer DEFAULT 184)
 RETURNS TABLE(id bigint, visit_date date, start_at timestamp with time zone, end_at timestamp with time zone, jobber_gid text,
               expected_start_at timestamptz, expected_end_at timestamptz, chained boolean, guarded boolean,
               sent_start_at timestamptz, sent_end_at timestamptz, sent_all_day boolean, sent_at timestamptz)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT v.id, v.visit_date, v.start_at, v.end_at, esl.source_id AS jobber_gid,
         sl.slot_start, sl.slot_end, sl.slot_start IS NOT NULL, public.fn_visit_guarded(v.id),
         ss.sent_start_at, ss.sent_end_at, ss.sent_all_day, ss.sent_at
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
DROP FUNCTION public.fn_night_route_slack_claim(bigint, boolean, boolean);
DROP FUNCTION public.fn_night_guard_facts(bigint);
DELETE FROM public.app_config WHERE key = 'night_guard_slack';
ALTER TABLE public.slack_event_posts DROP CONSTRAINT slack_event_posts_event_kind_check;
ALTER TABLE public.slack_event_posts ADD CONSTRAINT slack_event_posts_event_kind_check
  CHECK (event_kind = ANY (ARRAY['form_back'::text, 'version_waiting'::text]));
COMMIT;
