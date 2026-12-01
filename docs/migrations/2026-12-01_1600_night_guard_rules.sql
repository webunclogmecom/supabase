-- Trello #255 (Htly7kE8), build step 4, part a: the two guard rules, in the database, SWITCHED OFF.
-- Plan: Building Apps/Ops Portal/docs/specs/2026-11-30-255-night-shift-view-plan.md, section 6 ("Two rules") and section 5
-- (P9). Fred picked all recommended and all defaults (2026-12-01); his pick 4: "a night visit moved or reordered in Jobber:
-- the Calendar wins and the office is told".
--   Rule A (by visit): a GUARDED visit (Calendar-owned, timed, night, shift date on or after night_guard_from) never gets
--          Jobber's time copied over ours. night_guard_from is '' today, so NO visit is guarded: Rule A is off.
--   Rule B (by value, every Calendar-owned visit): a Jobber time that equals the last time WE sent for that visit, and
--          differs from what we would send now, is our own late or failed write: never adopted. It reads the sent record
--          (sync.jobber_schedule_sent), which is empty until jobber-push-visit starts writing it (step 4, part b), so
--          Rule B answers false for every visit today.
-- What changes, and nothing else:
--   1. NEW public.fn_visit_guarded(bigint) and public.fn_schedule_is_our_stale_send(bigint, date, timestamptz, timestamptz,
--      boolean): the one place each rule lives.
--   2. public.fn_record_schedule_sent gains p_all_day_date (an all-day send is stored at ET midnight of that date, the
--      instant Jobber itself answers for an all-day visit). Created this morning and called by nothing: dropped and
--      re-created with the new signature.
--   3. public.adopt_visit_schedule_from_jobber (live body copied, ONE anchored insert): returns false for Rule A or B before
--      it writes. Both callers go through it (the drift run, and the button through adopt_visit_schedule_from_jobber_as).
--   4. public.calendar_visit_drift_candidates: the same rows, plus the expected Jobber place (fn_visit_jobber_slot), whether
--      the visit is guarded, and the sent record. The return type changes, so it is dropped and re-created with its grants
--      as they were (its one caller, the drift run, reads columns by name).
--   5. ops.v_calendar_push_health (live definition copied, ONE anchored edit in the drift arm): never lists a guarded visit.
-- Rule 8: no new table. Undo: 2026-12-01_rollback_night_guard_rules.sql (the previous bodies, verbatim).
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.adopt_visit_schedule_from_jobber(bigint,date,timestamptz,timestamptz,date,timestamptz,boolean)'::regprocedure))
     <> md5('CREATE OR REPLACE FUNCTION public.adopt_visit_schedule_from_jobber(p_visit_id bigint, p_visit_date date, p_start_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_end_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_expected_visit_date date DEFAULT NULL::date, p_expected_start_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_enforce_expected boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''public''
AS $function$
DECLARE
  v_hit      int;
  v_eligible boolean := false;
  v_already  boolean := false;
BEGIN
  -- suppress the direct echo push for THIS transaction only
  PERFORM set_config(''app.suppress_jobber_push'', ''on'', true);

  -- Is this row adoptable at all, and does it ALREADY hold Jobber''s schedule?
  -- Same eligibility predicate the UPDATE uses, asked first so we can tell "nothing to do" apart
  -- from "someone moved it under you" - the two used to share one false return.
  SELECT true,
         (visit_date IS NOT DISTINCT FROM p_visit_date
          AND start_at IS NOT DISTINCT FROM p_start_at
          AND end_at   IS NOT DISTINCT FROM p_end_at)
    INTO v_eligible, v_already
    FROM public.visits
   WHERE id = p_visit_id
     AND source IN (''visit-calendar'', ''supabase_cron'')   -- only DB-mastered visits
     AND visit_status = ''scheduled''
     AND deleted_at IS NULL;

  IF NOT v_eligible THEN
    RETURN false;   -- completed, skipped, soft-deleted or Jobber-mastered: not ours to adopt
  END IF;

  IF v_already THEN
    -- IDEMPOTENT SUCCESS. The visit already equals Jobber, so a re-click is a no-op, not a
    -- conflict. Still confirm sync_state for the same reason the write path does.
    UPDATE public.visits SET sync_state = ''confirmed''
     WHERE id = p_visit_id AND sync_state = ''pending'';
    RETURN true;
  END IF;

  UPDATE public.visits
     SET visit_date = p_visit_date,
         start_at   = p_start_at,
         end_at     = p_end_at
   WHERE id = p_visit_id
     AND source IN (''visit-calendar'', ''supabase_cron'')   -- only DB-mastered visits
     AND visit_status = ''scheduled''
     AND deleted_at IS NULL
     -- optimistic concurrency: refuse if the row moved since the caller''s snapshot
     AND (NOT p_enforce_expected
          OR (visit_date IS NOT DISTINCT FROM p_expected_visit_date
              AND start_at IS NOT DISTINCT FROM p_expected_start_at));
  GET DIAGNOSTICS v_hit = ROW_COUNT;
  IF v_hit > 0 THEN
    -- DB now equals Jobber: confirm so the */3-min stale-pending cron never blind-echoes the
    -- adopted schedule back to Jobber (which could revert a dispatch edit made in the window).
    -- sync_state-only UPDATE: trips no push trigger, no re-pending, no date rewrite (verified).
    UPDATE public.visits SET sync_state = ''confirmed''
     WHERE id = p_visit_id AND sync_state = ''pending'';
  END IF;
  RETURN v_hit > 0;
END;
$function$
') THEN RAISE EXCEPTION 'adopt_visit_schedule_from_jobber changed since it was read: rebuild this file'; END IF;
  IF md5(pg_get_viewdef('ops.v_calendar_push_health'::regclass)) <> md5(' SELECT v.id AS visit_id,
    c.client_code,
    c.name AS client_name,
    v.visit_date,
    v.source,
    ''push_failed''::text AS issue,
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
    ''not_in_jobber''::text AS issue,
    NULL::text AS reason,
    NULL::text AS detail,
    v.created_at AS since
   FROM (visits v
     JOIN clients c ON ((c.id = v.client_id)))
  WHERE ((v.source = ANY (ARRAY[''visit-calendar''::text, ''supabase_cron''::text])) AND (v.visit_status = ''scheduled''::text) AND (v.deleted_at IS NULL) AND (v.created_at < (now() - ''00:15:00''::interval)) AND fn_visit_in_jobber_scope(v.id) AND (NOT (EXISTS ( SELECT 1
           FROM entity_source_links e
          WHERE ((e.entity_type = ''visit''::text) AND (e.source_system = ''jobber''::text) AND (e.entity_id = v.id))))))
UNION ALL
 SELECT v.id AS visit_id,
    c.client_code,
    c.name AS client_name,
    v.visit_date,
    v.source,
    ''skip_removal_failed''::text AS issue,
    ''skipped visit still linked to Jobber (removal did not complete)''::text AS reason,
    v.sync_state AS detail,
    v.updated_at AS since
   FROM (visits v
     JOIN clients c ON ((c.id = v.client_id)))
  WHERE ((v.visit_status = ''skipped''::text) AND (v.deleted_at IS NULL) AND (EXISTS ( SELECT 1
           FROM entity_source_links e
          WHERE ((e.entity_type = ''visit''::text) AND (e.source_system = ''jobber''::text) AND (e.entity_id = v.id)))))
UNION ALL
 SELECT v.id AS visit_id,
    c.client_code,
    c.name AS client_name,
    v.visit_date,
    v.source,
    ''drift_surfaced''::text AS issue,
    (sv.sv ->> ''reason''::text) AS reason,
        CASE (sv.sv ->> ''reason''::text)
            WHEN ''jobber_date_differs''::text THEN ((''Jobber has this visit on a different day (''::text || COALESCE((sv.sv ->> ''jobber_date''::text), ''?''::text)) || '') than we do. Decide which is right - syncing from Jobber will move the visit.''::text)
            WHEN ''jobber_all_day_vs_our_time''::text THEN ((''Same day in both, but Jobber has no set time (all-day) while we have ''::text || COALESCE(to_char(timezone(''America/New_York''::text, v.start_at), ''FMHH12:MI AM''::text), ''one''::text)) || ''. Syncing from Jobber will CLEAR the time.''::text)
            WHEN ''jobber_time_differs''::text THEN
            CASE
                WHEN ((sv.sv ->> ''jobber_start_at''::text) ~ ''^[0-9]{4}-[0-9]{2}-[0-9]{2}T''::text) THEN ((((''Same day in both, but the times differ: we have ''::text || COALESCE(to_char(timezone(''America/New_York''::text, v.start_at), ''FMHH12:MI AM''::text), ''no time set''::text)) || '', Jobber has ''::text) || to_char(timezone(''America/New_York''::text, ((sv.sv ->> ''jobber_start_at''::text))::timestamp with time zone), ''FMHH12:MI AM''::text)) || ''. Syncing from Jobber will use Jobber''''s time.''::text)
                ELSE ''Same day in both, but the times differ. Syncing from Jobber will use Jobber''''s time.''::text
            END
            WHEN ''audit_read_fail''::text THEN ''We could not read this visit''''s edit history, so the difference was not classified. It is re-checked every run.''::text
            ELSE ''Our schedule and Jobber''''s disagree and the reconciler could not resolve it safely.''::text
        END AS detail,
    onset.first_seen AS since
   FROM ((((( SELECT sync_log.started_at,
            sync_log.details
           FROM sync_log
          WHERE ((sync_log.sync_source = ''jobber_visit_drift''::text) AND (sync_log.details ? ''surfaced_visits''::text))
          ORDER BY sync_log.started_at DESC
         LIMIT 1) sl
     CROSS JOIN LATERAL jsonb_array_elements((sl.details -> ''surfaced_visits''::text)) sv(sv))
     JOIN visits v ON (((v.id = ((sv.sv ->> ''id''::text))::bigint) AND (v.deleted_at IS NULL) AND (v.visit_status = ''scheduled''::text))))
     JOIN clients c ON ((c.id = v.client_id)))
     LEFT JOIN LATERAL ( SELECT min(r.started_at) AS first_seen
           FROM sync_log r
          WHERE ((r.sync_source = ''jobber_visit_drift''::text) AND (r.details ? ''surfaced_visits''::text) AND (EXISTS ( SELECT 1
                   FROM jsonb_array_elements((r.details -> ''surfaced_visits''::text)) e(value)
                  WHERE (((e.value ->> ''id''::text))::bigint = v.id))) AND (r.started_at > COALESCE(( SELECT max(r2.started_at) AS max
                   FROM sync_log r2
                  WHERE ((r2.sync_source = ''jobber_visit_drift''::text) AND (r2.details ? ''surfaced_visits''::text) AND (NOT (EXISTS ( SELECT 1
                           FROM jsonb_array_elements((r2.details -> ''surfaced_visits''::text)) e2(value)
                          WHERE (((e2.value ->> ''id''::text))::bigint = v.id)))))), ''-infinity''::timestamp with time zone)))) onset ON (true))
  WHERE
        CASE (sv.sv ->> ''reason''::text)
            WHEN ''jobber_date_differs''::text THEN ((v.visit_date)::text IS DISTINCT FROM (sv.sv ->> ''jobber_date''::text))
            WHEN ''jobber_all_day_vs_our_time''::text THEN (v.start_at IS NOT NULL)
            WHEN ''jobber_time_differs''::text THEN
            CASE
                WHEN ((sv.sv ->> ''jobber_start_at''::text) ~ ''^[0-9]{4}-[0-9]{2}-[0-9]{2}T''::text) THEN (v.start_at IS DISTINCT FROM ((sv.sv ->> ''jobber_start_at''::text))::timestamp with time zone)
                ELSE true
            END
            ELSE true
        END;') THEN
    RAISE EXCEPTION 'ops.v_calendar_push_health changed since it was read: rebuild this file'; END IF;
  IF md5(pg_get_functiondef('public.calendar_visit_drift_candidates(integer,integer)'::regprocedure)) <> md5('CREATE OR REPLACE FUNCTION public.calendar_visit_drift_candidates(p_back_days integer DEFAULT 7, p_fwd_days integer DEFAULT 184)
 RETURNS TABLE(id bigint, visit_date date, start_at timestamp with time zone, end_at timestamp with time zone, jobber_gid text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''public''
AS $function$
  SELECT v.id, v.visit_date, v.start_at, v.end_at, esl.source_id AS jobber_gid
  FROM public.v_visits_live v          -- canonical soft-delete-filtered base
  JOIN public.entity_source_links esl
    ON esl.entity_type = ''visit''
   AND esl.source_system = ''jobber''
   AND esl.entity_id = v.id            -- only visits already LINKED to Jobber
  WHERE v.source IN (''visit-calendar'', ''supabase_cron'')   -- DB-mastered visits only
    AND v.visit_status = ''scheduled''
    AND v.visit_date BETWEEN (CURRENT_DATE - p_back_days) AND (CURRENT_DATE + p_fwd_days);
$function$
') THEN
    RAISE EXCEPTION 'calendar_visit_drift_candidates changed since it was read: rebuild this file'; END IF;
END
$pre$;

-- 1. Rule A: is this visit guarded? Keyed on the visit's own times and a date that never moves back, so it stays true
--    after completion and after the kill switch (plan section 6).
CREATE FUNCTION public.fn_visit_guarded(p_visit_id bigint) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT coalesce((
    SELECT v.source IN ('visit-calendar', 'supabase_cron') AND sh.is_night AND sh.shift_date >= g.d
    FROM public.visits v
    CROSS JOIN LATERAL public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh
    CROSS JOIN (SELECT nullif(value, '')::date AS d FROM public.app_config WHERE key = 'night_guard_from') g
    WHERE v.id = p_visit_id AND g.d IS NOT NULL), false)
$fn$;

-- 2. Rule B: is this Jobber value the last one WE sent, and not what we would send now? Minute precision (Jobber keeps
--    seconds we never send). All-day: Jobber answers ET midnight of the date, and the sent record stores the same.
--    "What we would send now" = the route place when the visit is in a route, else its own times.
CREATE FUNCTION public.fn_schedule_is_our_stale_send(p_visit_id bigint, p_date date, p_start timestamptz, p_end timestamptz,
  p_all_day boolean) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v public.visits;
  s sync.jobber_schedule_sent;
  j_start timestamptz := CASE WHEN p_all_day THEN (p_date::timestamp AT TIME ZONE 'America/New_York') ELSE p_start END;
  o_start timestamptz;
  o_end timestamptz;
  o_all_day boolean;
  r record;
BEGIN
  SELECT * INTO v FROM public.visits WHERE id = p_visit_id;
  IF NOT FOUND OR v.source NOT IN ('visit-calendar', 'supabase_cron') THEN RETURN false; END IF;
  SELECT * INTO s FROM sync.jobber_schedule_sent WHERE entity_type = 'visit' AND entity_id = p_visit_id;
  IF NOT FOUND OR s.sent_start_at IS NULL OR j_start IS NULL THEN RETURN false; END IF;
  -- Jobber holds what we last sent?
  IF coalesce(p_all_day, false) IS DISTINCT FROM s.sent_all_day
     OR date_trunc('minute', j_start) IS DISTINCT FROM date_trunc('minute', s.sent_start_at)
     OR (NOT s.sent_all_day AND p_end IS NOT NULL AND s.sent_end_at IS NOT NULL
         AND date_trunc('minute', p_end) IS DISTINCT FROM date_trunc('minute', s.sent_end_at)) THEN
    RETURN false;
  END IF;
  -- ... and it is not what we would send now?
  SELECT z.slot_start, z.slot_end INTO r FROM public.fn_visit_jobber_slot(p_visit_id) z LIMIT 1;
  IF r.slot_start IS NOT NULL THEN
    o_start := r.slot_start; o_end := r.slot_end; o_all_day := false;
  ELSE
    o_all_day := (public.fn_visit_shift(v.visit_date, v.start_at, v.end_at)).is_all_day;
    o_start := CASE WHEN o_all_day THEN (v.visit_date::timestamp AT TIME ZONE 'America/New_York') ELSE v.start_at END;
    o_end := CASE WHEN o_all_day THEN NULL ELSE v.end_at END;
  END IF;
  RETURN o_all_day IS DISTINCT FROM coalesce(p_all_day, false)
      OR date_trunc('minute', o_start) IS DISTINCT FROM date_trunc('minute', j_start)
      OR (NOT o_all_day AND o_end IS NOT NULL AND p_end IS NOT NULL AND date_trunc('minute', o_end) IS DISTINCT FROM date_trunc('minute', p_end));
END
$fn$;

-- 3. The sent record's writer learns the all-day date (no caller yet).
DROP FUNCTION public.fn_record_schedule_sent(text, bigint, timestamptz, timestamptz, boolean, bigint);
CREATE FUNCTION public.fn_record_schedule_sent(p_entity_type text, p_entity_id bigint, p_start timestamptz, p_end timestamptz,
  p_all_day boolean, p_chain_vehicle_id bigint DEFAULT NULL, p_all_day_date date DEFAULT NULL)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $fn$
  INSERT INTO sync.jobber_schedule_sent AS s (entity_type, entity_id, sent_start_at, sent_end_at, sent_all_day, chain_vehicle_id, sent_at)
  VALUES (p_entity_type, p_entity_id,
          CASE WHEN coalesce(p_all_day, false) AND p_all_day_date IS NOT NULL THEN (p_all_day_date::timestamp AT TIME ZONE 'America/New_York') ELSE p_start END,
          CASE WHEN coalesce(p_all_day, false) THEN NULL ELSE p_end END,
          coalesce(p_all_day, false), p_chain_vehicle_id, now())
  ON CONFLICT (entity_type, entity_id) DO UPDATE
    SET sent_start_at = EXCLUDED.sent_start_at, sent_end_at = EXCLUDED.sent_end_at, sent_all_day = EXCLUDED.sent_all_day,
        chain_vehicle_id = EXCLUDED.chain_vehicle_id, sent_at = EXCLUDED.sent_at
$fn$;

-- 4. The adopt guard (live body, one insert).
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

  -- Trello #255 (2026-12-01_1600): Rule A, a guarded night visit keeps the Calendar's time whatever Jobber holds;
  -- Rule B, a Jobber value that is the last one WE sent and differs from ours is our own late write, never adopted.
  -- One guard for both callers (the drift run and the "Use Jobber's schedule" button through the _as wrapper).
  IF NOT v_already AND (public.fn_visit_guarded(p_visit_id)
      OR public.fn_schedule_is_our_stale_send(p_visit_id, p_visit_date, p_start_at, p_end_at, p_start_at IS NULL)) THEN
    RETURN false;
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

-- 5. The drift candidates carry the expected place, the guard and the sent record.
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

-- 6. The push-health card never lists a guarded visit (live definition, one edit in the drift arm).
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
     JOIN visits v ON (((v.id = ((sv.sv ->> 'id'::text))::bigint) AND (v.deleted_at IS NULL) AND (v.visit_status = 'scheduled'::text) AND (NOT public.fn_visit_guarded(v.id)))))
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

-- 7. Grants on the new and re-created functions.
REVOKE ALL ON FUNCTION public.fn_visit_guarded(bigint) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_schedule_is_our_stale_send(bigint, date, timestamptz, timestamptz, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_record_schedule_sent(text, bigint, timestamptz, timestamptz, boolean, bigint, date) FROM PUBLIC, anon, authenticated;
-- authenticated too: ops.v_calendar_push_health calls it, and a view's function calls are checked as its READER
GRANT EXECUTE ON FUNCTION public.fn_visit_guarded(bigint) TO service_role, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_schedule_is_our_stale_send(bigint, date, timestamptz, timestamptz, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_record_schedule_sent(text, bigint, timestamptz, timestamptz, boolean, bigint, date) TO service_role;

-- 8. VERIFY: switched off (nothing guarded, nothing stale), grants, the candidates still the same visits.
DO $verify$
DECLARE f text := '';
BEGIN
  IF (SELECT value FROM public.app_config WHERE key = 'night_guard_from') <> '' THEN f := f || ' guard_date'; END IF;
  IF EXISTS (SELECT 1 FROM public.calendar_visit_drift_candidates(7, 184) c WHERE c.guarded OR c.chained) THEN f := f || ' on'; END IF;
  IF (SELECT count(*) FROM public.calendar_visit_drift_candidates(7, 184)) = 0 THEN f := f || ' no_candidates'; END IF;
  IF NOT has_function_privilege('authenticated', 'public.fn_visit_guarded(bigint)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_visit_guarded(bigint)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_schedule_is_our_stale_send(bigint, date, timestamptz, timestamptz, boolean)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_record_schedule_sent(text, bigint, timestamptz, timestamptz, boolean, bigint, date)', 'EXECUTE') THEN f := f || ' grants'; END IF;
  IF pg_get_viewdef('ops.v_calendar_push_health'::regclass) !~ 'fn_visit_guarded' THEN f := f || ' view'; END IF;
  IF f <> '' THEN RAISE EXCEPTION 'VERIFY failed:%', f; END IF;
END
$verify$;
COMMIT;
