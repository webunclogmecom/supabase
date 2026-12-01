-- Undo of 2026-12-01_1600_night_guard_rules.sql (Trello #255 step 4a). Puts back the previous bodies, verbatim.
-- Run only after undoing anything that calls fn_visit_guarded / fn_schedule_is_our_stale_send (the push, the drift run,
-- the webhook fill of step 4): this file drops them.
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE OR REPLACE VIEW ops.v_calendar_push_health AS
SELECT v.id AS visit_id,
    c.client_code,
    c.name AS client_name,
    v.visit_date,
    v.source,
    'push_failed'::text AS issue,
    f.reason,
    f.detail,
    f.created_at AS since
   FROM ((visit_sync_flags f
     JOIN visits v ON ((v.id = f.visit_id)))
     JOIN clients c ON ((c.id = v.client_id)))
  WHERE ((f.resolved_at IS NULL) AND (v.deleted_at IS NULL))
UNION ALL
 SELECT v.id AS visit_id,
    c.client_code,
    c.name AS client_name,
    v.visit_date,
    v.source,
    'not_in_jobber'::text AS issue,
    NULL::text AS reason,
    NULL::text AS detail,
    v.created_at AS since
   FROM (visits v
     JOIN clients c ON ((c.id = v.client_id)))
  WHERE ((v.source = ANY (ARRAY['visit-calendar'::text, 'supabase_cron'::text])) AND (v.visit_status = 'scheduled'::text) AND (v.deleted_at IS NULL) AND (v.created_at < (now() - '00:15:00'::interval)) AND fn_visit_in_jobber_scope(v.id) AND (NOT (EXISTS ( SELECT 1
           FROM entity_source_links e
          WHERE ((e.entity_type = 'visit'::text) AND (e.source_system = 'jobber'::text) AND (e.entity_id = v.id))))))
UNION ALL
 SELECT v.id AS visit_id,
    c.client_code,
    c.name AS client_name,
    v.visit_date,
    v.source,
    'skip_removal_failed'::text AS issue,
    'skipped visit still linked to Jobber (removal did not complete)'::text AS reason,
    v.sync_state AS detail,
    v.updated_at AS since
   FROM (visits v
     JOIN clients c ON ((c.id = v.client_id)))
  WHERE ((v.visit_status = 'skipped'::text) AND (v.deleted_at IS NULL) AND (EXISTS ( SELECT 1
           FROM entity_source_links e
          WHERE ((e.entity_type = 'visit'::text) AND (e.source_system = 'jobber'::text) AND (e.entity_id = v.id)))))
UNION ALL
 SELECT v.id AS visit_id,
    c.client_code,
    c.name AS client_name,
    v.visit_date,
    v.source,
    'drift_surfaced'::text AS issue,
    (sv.sv ->> 'reason'::text) AS reason,
        CASE (sv.sv ->> 'reason'::text)
            WHEN 'jobber_date_differs'::text THEN (('Jobber has this visit on a different day ('::text || COALESCE((sv.sv ->> 'jobber_date'::text), '?'::text)) || ') than we do. Decide which is right - syncing from Jobber will move the visit.'::text)
            WHEN 'jobber_all_day_vs_our_time'::text THEN (('Same day in both, but Jobber has no set time (all-day) while we have '::text || COALESCE(to_char(timezone('America/New_York'::text, v.start_at), 'FMHH12:MI AM'::text), 'one'::text)) || '. Syncing from Jobber will CLEAR the time.'::text)
            WHEN 'jobber_time_differs'::text THEN
            CASE
                WHEN ((sv.sv ->> 'jobber_start_at'::text) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'::text) THEN (((('Same day in both, but the times differ: we have '::text || COALESCE(to_char(timezone('America/New_York'::text, v.start_at), 'FMHH12:MI AM'::text), 'no time set'::text)) || ', Jobber has '::text) || to_char(timezone('America/New_York'::text, ((sv.sv ->> 'jobber_start_at'::text))::timestamp with time zone), 'FMHH12:MI AM'::text)) || '. Syncing from Jobber will use Jobber''s time.'::text)
                ELSE 'Same day in both, but the times differ. Syncing from Jobber will use Jobber''s time.'::text
            END
            WHEN 'audit_read_fail'::text THEN 'We could not read this visit''s edit history, so the difference was not classified. It is re-checked every run.'::text
            ELSE 'Our schedule and Jobber''s disagree and the reconciler could not resolve it safely.'::text
        END AS detail,
    onset.first_seen AS since
   FROM ((((( SELECT sync_log.started_at,
            sync_log.details
           FROM sync_log
          WHERE ((sync_log.sync_source = 'jobber_visit_drift'::text) AND (sync_log.details ? 'surfaced_visits'::text))
          ORDER BY sync_log.started_at DESC
         LIMIT 1) sl
     CROSS JOIN LATERAL jsonb_array_elements((sl.details -> 'surfaced_visits'::text)) sv(sv))
     JOIN visits v ON (((v.id = ((sv.sv ->> 'id'::text))::bigint) AND (v.deleted_at IS NULL) AND (v.visit_status = 'scheduled'::text))))
     JOIN clients c ON ((c.id = v.client_id)))
     LEFT JOIN LATERAL ( SELECT min(r.started_at) AS first_seen
           FROM sync_log r
          WHERE ((r.sync_source = 'jobber_visit_drift'::text) AND (r.details ? 'surfaced_visits'::text) AND (EXISTS ( SELECT 1
                   FROM jsonb_array_elements((r.details -> 'surfaced_visits'::text)) e(value)
                  WHERE (((e.value ->> 'id'::text))::bigint = v.id))) AND (r.started_at > COALESCE(( SELECT max(r2.started_at) AS max
                   FROM sync_log r2
                  WHERE ((r2.sync_source = 'jobber_visit_drift'::text) AND (r2.details ? 'surfaced_visits'::text) AND (NOT (EXISTS ( SELECT 1
                           FROM jsonb_array_elements((r2.details -> 'surfaced_visits'::text)) e2(value)
                          WHERE (((e2.value ->> 'id'::text))::bigint = v.id)))))), '-infinity'::timestamp with time zone)))) onset ON (true))
  WHERE
        CASE (sv.sv ->> 'reason'::text)
            WHEN 'jobber_date_differs'::text THEN ((v.visit_date)::text IS DISTINCT FROM (sv.sv ->> 'jobber_date'::text))
            WHEN 'jobber_all_day_vs_our_time'::text THEN (v.start_at IS NOT NULL)
            WHEN 'jobber_time_differs'::text THEN
            CASE
                WHEN ((sv.sv ->> 'jobber_start_at'::text) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'::text) THEN (v.start_at IS DISTINCT FROM ((sv.sv ->> 'jobber_start_at'::text))::timestamp with time zone)
                ELSE true
            END
            ELSE true
        END;
CREATE OR REPLACE FUNCTION public.adopt_visit_schedule_from_jobber(p_visit_id bigint, p_visit_date date, p_start_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_end_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_expected_visit_date date DEFAULT NULL::date, p_expected_start_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_enforce_expected boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_hit      int;
  v_eligible boolean := false;
  v_already  boolean := false;
BEGIN
  -- suppress the direct echo push for THIS transaction only
  PERFORM set_config('app.suppress_jobber_push', 'on', true);

  -- Is this row adoptable at all, and does it ALREADY hold Jobber's schedule?
  -- Same eligibility predicate the UPDATE uses, asked first so we can tell "nothing to do" apart
  -- from "someone moved it under you" - the two used to share one false return.
  SELECT true,
         (visit_date IS NOT DISTINCT FROM p_visit_date
          AND start_at IS NOT DISTINCT FROM p_start_at
          AND end_at   IS NOT DISTINCT FROM p_end_at)
    INTO v_eligible, v_already
    FROM public.visits
   WHERE id = p_visit_id
     AND source IN ('visit-calendar', 'supabase_cron')   -- only DB-mastered visits
     AND visit_status = 'scheduled'
     AND deleted_at IS NULL;

  IF NOT v_eligible THEN
    RETURN false;   -- completed, skipped, soft-deleted or Jobber-mastered: not ours to adopt
  END IF;

  IF v_already THEN
    -- IDEMPOTENT SUCCESS. The visit already equals Jobber, so a re-click is a no-op, not a
    -- conflict. Still confirm sync_state for the same reason the write path does.
    UPDATE public.visits SET sync_state = 'confirmed'
     WHERE id = p_visit_id AND sync_state = 'pending';
    RETURN true;
  END IF;

  UPDATE public.visits
     SET visit_date = p_visit_date,
         start_at   = p_start_at,
         end_at     = p_end_at
   WHERE id = p_visit_id
     AND source IN ('visit-calendar', 'supabase_cron')   -- only DB-mastered visits
     AND visit_status = 'scheduled'
     AND deleted_at IS NULL
     -- optimistic concurrency: refuse if the row moved since the caller's snapshot
     AND (NOT p_enforce_expected
          OR (visit_date IS NOT DISTINCT FROM p_expected_visit_date
              AND start_at IS NOT DISTINCT FROM p_expected_start_at));
  GET DIAGNOSTICS v_hit = ROW_COUNT;
  IF v_hit > 0 THEN
    -- DB now equals Jobber: confirm so the */3-min stale-pending cron never blind-echoes the
    -- adopted schedule back to Jobber (which could revert a dispatch edit made in the window).
    -- sync_state-only UPDATE: trips no push trigger, no re-pending, no date rewrite (verified).
    UPDATE public.visits SET sync_state = 'confirmed'
     WHERE id = p_visit_id AND sync_state = 'pending';
  END IF;
  RETURN v_hit > 0;
END;
$function$;
DROP FUNCTION public.calendar_visit_drift_candidates(integer, integer);
CREATE OR REPLACE FUNCTION public.calendar_visit_drift_candidates(p_back_days integer DEFAULT 7, p_fwd_days integer DEFAULT 184)
 RETURNS TABLE(id bigint, visit_date date, start_at timestamp with time zone, end_at timestamp with time zone, jobber_gid text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT v.id, v.visit_date, v.start_at, v.end_at, esl.source_id AS jobber_gid
  FROM public.v_visits_live v          -- canonical soft-delete-filtered base
  JOIN public.entity_source_links esl
    ON esl.entity_type = 'visit'
   AND esl.source_system = 'jobber'
   AND esl.entity_id = v.id            -- only visits already LINKED to Jobber
  WHERE v.source IN ('visit-calendar', 'supabase_cron')   -- DB-mastered visits only
    AND v.visit_status = 'scheduled'
    AND v.visit_date BETWEEN (CURRENT_DATE - p_back_days) AND (CURRENT_DATE + p_fwd_days);
$function$;
REVOKE ALL ON FUNCTION public.calendar_visit_drift_candidates(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calendar_visit_drift_candidates(integer, integer) TO service_role, authenticated;
DROP FUNCTION public.fn_record_schedule_sent(text, bigint, timestamptz, timestamptz, boolean, bigint, date);
CREATE FUNCTION public.fn_record_schedule_sent(p_entity_type text, p_entity_id bigint, p_start timestamptz, p_end timestamptz,
  p_all_day boolean, p_chain_vehicle_id bigint DEFAULT NULL)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $fn$
  INSERT INTO sync.jobber_schedule_sent AS s (entity_type, entity_id, sent_start_at, sent_end_at, sent_all_day, chain_vehicle_id, sent_at)
  VALUES (p_entity_type, p_entity_id, p_start, p_end, coalesce(p_all_day, false), p_chain_vehicle_id, now())
  ON CONFLICT (entity_type, entity_id) DO UPDATE
    SET sent_start_at = EXCLUDED.sent_start_at, sent_end_at = EXCLUDED.sent_end_at, sent_all_day = EXCLUDED.sent_all_day,
        chain_vehicle_id = EXCLUDED.chain_vehicle_id, sent_at = EXCLUDED.sent_at
$fn$;
REVOKE ALL ON FUNCTION public.fn_record_schedule_sent(text, bigint, timestamptz, timestamptz, boolean, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_record_schedule_sent(text, bigint, timestamptz, timestamptz, boolean, bigint) TO service_role;
DROP FUNCTION public.fn_schedule_is_our_stale_send(bigint, date, timestamptz, timestamptz, boolean);
DROP FUNCTION public.fn_visit_guarded(bigint);
COMMIT;
