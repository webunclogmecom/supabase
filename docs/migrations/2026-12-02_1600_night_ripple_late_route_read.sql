-- 2026-12-02_1600_night_ripple_late_route_read.sql
-- Trello #255, request of the session named Supabase (WORKING-NOW 2026-12-02 about 1:35 PM ET), done by Supabase 2 beside step 7.
-- a. Rule V11 of the plan (Building Apps/Ops Portal/docs/specs/2026-11-30-255-night-shift-view-plan.md, section 3): in
--    public.ripple_reschedule_visit, when the old and the new start are BOTH night time, the ripple counts in shift dates, so a
--    drag from 11:30 PM to 12:30 AM inside one night moves no later visit and the portal asks no "Move this visit and N more?".
--    Each later visit keeps its own offset from its shift date and its wall-clock time. In every other case every anchor is
--    visit_date, exactly as before (the night CASEs collapse). The drawer road (public.save_calendar_visit_drawer) and the ops
--    wrapper call the same function, so they follow. Plus the two late_status lines of ops.v_calendar_visit: "late" compares with
--    the ET date instead of CURRENT_DATE (UTC, which flips at 7 PM ET), "will be late" with the shift date for a night visit.
--    late_status is read by ops.map_site_flags, ops.map_visits, ops.portal_home, ops.portal_my_work, ops.portal_waiting and
--    public.client_services_flat (compared before and after in the check). The view keeps its columns, owner and grants.
-- b. ops.night_route_slots(p_from date, p_to date) RETURNS jsonb: visit_id, chained, stop_no, stops, slot_start, slot_end per
--    night visit (header of the function below). authenticated + service_role, gate as ops.map_visits.
-- Audit: no table changes. Every edited body is the LIVE one with anchored edits, md5 guarded. Rollback:
-- 2026-12-02_rollback_night_ripple_late_route_read.sql. Check: scripts/checks/night_ripple_late_check.mjs (old bodies fail its V11 cases).

BEGIN;
SET LOCAL lock_timeout = '3s';
DO $g$ BEGIN
  IF md5(pg_get_functiondef('public.ripple_reschedule_visit(bigint,date,timestamp with time zone,timestamp with time zone,boolean)'::regprocedure)) <> 'b3f78e8119fe98b35be68cda859e63d4' THEN RAISE EXCEPTION 'ripple is not the old body'; END IF;
  IF md5(pg_get_viewdef('ops.v_calendar_visit'::regclass, true)) <> '01048ab035f1feda2d8177184e36bc76' THEN RAISE EXCEPTION 'v_calendar_visit is not the old definition'; END IF;
END $g$;
CREATE OR REPLACE FUNCTION public.ripple_reschedule_visit(p_visit_id bigint, p_new_date date, p_new_start_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_new_end_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_dry_run boolean DEFAULT false)
 RETURNS TABLE(visit_id bigint, old_date date, new_date date)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_max_ripple CONSTANT int := 24;  -- cap on the Jobber-PUSH burst (in-horizon), not the DB chain
  m            RECORD;
  v_freq       int;
  v_lower      date;
  v_set        bigint[];
  v_n          int;
  v_n_push     int;
  v_night      boolean := false;   -- #255 V11 (2026-12-02): the old and the new start are both night time
  v_ns         timestamptz;        -- the new start and end as they will be written
  v_ne         timestamptz;
  v_old_anchor date;               -- the day the ripple counts from: the shift date at night, else visit_date as always
  v_new_anchor date;
BEGIN
  perform hr.fn_check_app('visit_calendar', 'edit', 'move a visit');   -- 2026-10-21_0900 access phase 5
  SELECT id, job_id, client_id, visit_date, visit_status, source, deleted_at, start_at, end_at
    INTO m FROM public.visits WHERE id = p_visit_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'visit % not found', p_visit_id; END IF;
  IF m.deleted_at IS NOT NULL OR m.visit_status IN ('completed','cancelled','skipped') THEN
    RAISE EXCEPTION 'visit % is %/deleted; not reschedulable', p_visit_id, m.visit_status;
  END IF;
  -- A Jobber-mastered visit edited in the Calendar is ADOPTED as Calendar-mastered (promote in the
  -- target UPDATE below, non-dry-run only), so the move pushes back to Jobber instead of no-op'ing.

  SELECT j.frequency_days INTO v_freq FROM public.jobs j WHERE j.id = m.job_id;
  -- #255 V11 (2026-12-02, plan section 3): midnight is not a day change inside one night. When the old and the new start are
  -- both NIGHT time the ripple counts in shift dates: a later visit's target shift date is the new shift date + n x frequency,
  -- it keeps its own offset from its shift date (an after-midnight visit stays after midnight) and its wall-clock time, and it
  -- moves only when its own shift date differs from its target. In every other case the anchors are visit_date: as before.
  v_ns := COALESCE(p_new_start_at, ((m.start_at AT TIME ZONE 'America/New_York' + make_interval(days => (p_new_date - m.visit_date))) AT TIME ZONE 'America/New_York'));
  v_ne := COALESCE(p_new_end_at, ((m.end_at AT TIME ZONE 'America/New_York' + make_interval(days => (p_new_date - m.visit_date))) AT TIME ZONE 'America/New_York'));
  v_night := m.start_at IS NOT NULL AND v_ns IS NOT NULL
             AND coalesce((public.fn_visit_shift(m.visit_date, m.start_at, m.end_at)).is_night, false)
             AND coalesce((public.fn_visit_shift(p_new_date, v_ns, v_ne)).is_night, false);
  v_old_anchor := CASE WHEN v_night THEN (public.fn_visit_shift(m.visit_date, m.start_at, m.end_at)).shift_date ELSE m.visit_date END;
  v_new_anchor := CASE WHEN v_night THEN (public.fn_visit_shift(p_new_date, v_ns, v_ne)).shift_date ELSE p_new_date END;
  v_lower := LEAST(v_old_anchor, v_new_anchor);

  -- gather + lock the forward ripple set (job-scoped, calendar/cron, live, future).
  SELECT array_agg(s.id ORDER BY s.a, s.id) INTO v_set
  FROM (
    SELECT v.id, v.visit_date,
           CASE WHEN v_night THEN (public.fn_visit_shift(v.visit_date, v.start_at, v.end_at)).shift_date ELSE v.visit_date END AS a
    FROM public.visits v
    WHERE v.job_id = m.job_id AND v.id <> m.id
      AND v.source IN ('visit-calendar','supabase_cron')
      AND v.visit_status NOT IN ('completed','cancelled','skipped')
      AND v.deleted_at IS NULL
      AND CASE WHEN v_night THEN (public.fn_visit_shift(v.visit_date, v.start_at, v.end_at)).shift_date ELSE v.visit_date END > v_lower
    ORDER BY CASE WHEN v_night THEN (public.fn_visit_shift(v.visit_date, v.start_at, v.end_at)).shift_date ELSE v.visit_date END, v.id
    FOR UPDATE
  ) s;
  v_n := COALESCE(array_length(v_set,1),0);

  IF v_freq IS NULL OR v_freq <= 0 THEN v_set := '{}'; v_n := 0; END IF;  -- move-only, no chain

  -- Cap on the JOBBER-PUSH burst, NOT the DB chain size. Only re-anchored visits whose NEW date
  -- lands inside the 60-day push horizon actually push to Jobber; out-of-horizon ones are cheap
  -- DB-only updates. If even the in-horizon push set exceeds the cap (e.g. a daily SA), fall back
  -- to moving ONLY the target so the move still SUCCEEDS (graceful) instead of erroring.
  IF v_n > 0 THEN
    SELECT count(*) INTO v_n_push
    FROM unnest(v_set) WITH ORDINALITY AS i(vid, ord)
    WHERE (v_new_anchor + (i.ord * v_freq)::int) <= ((now() AT TIME ZONE 'America/New_York')::date + 60);
    IF v_n_push > v_max_ripple THEN
      RAISE WARNING 'ripple: % in-horizon downstream visits exceed cap % for job % — moving target only',
        v_n_push, v_max_ripple, m.job_id;
      v_set := '{}'; v_n := 0;  -- chain too large to push safely -> move target only
    END IF;
  END IF;

  IF p_dry_run THEN
    RETURN QUERY SELECT m.id, m.visit_date, p_new_date;
    IF v_n > 0 THEN
      RETURN QUERY
      SELECT v.id, v.visit_date, (v_new_anchor + (i.ord * v_freq)::int + (CASE WHEN v_night THEN v.visit_date - (public.fn_visit_shift(v.visit_date, v.start_at, v.end_at)).shift_date ELSE 0 END))::date
      FROM unnest(v_set) WITH ORDINALITY AS i(vid, ord)
      JOIN public.visits v ON v.id = i.vid;
    END IF;
    RETURN;
  END IF;

  -- move the target; preserve ET wall-clock by shifting the day count IN the local
  -- ('America/New_York') zone so US DST boundaries don't drift the hour.
  UPDATE public.visits
     SET visit_date = p_new_date,
         source     = CASE WHEN source IN ('visit-calendar','supabase_cron') THEN source ELSE 'visit-calendar' END,
         start_at   = COALESCE(
                        p_new_start_at,
                        ((start_at AT TIME ZONE 'America/New_York'
                          + make_interval(days => (p_new_date - visit_date)))
                         AT TIME ZONE 'America/New_York')
                      ),
         end_at     = COALESCE(
                        p_new_end_at,
                        ((end_at AT TIME ZONE 'America/New_York'
                          + make_interval(days => (p_new_date - visit_date)))
                         AT TIME ZONE 'America/New_York')
                      )
   WHERE id = m.id;
  RETURN QUERY SELECT m.id, m.visit_date, p_new_date;

  -- re-anchor the forward chain at +freq; shift start/end by the same day delta IN the
  -- local zone (DST-safe); skip no-ops.
  IF v_n > 0 THEN
    RETURN QUERY
    WITH tgt AS (
      SELECT i.vid, (v_new_anchor + (i.ord * v_freq)::int + (CASE WHEN v_night THEN vv.visit_date - (public.fn_visit_shift(vv.visit_date, vv.start_at, vv.end_at)).shift_date ELSE 0 END))::date AS nd
      FROM unnest(v_set) WITH ORDINALITY AS i(vid, ord) JOIN public.visits vv ON vv.id = i.vid
    ), upd AS (
      UPDATE public.visits v
         SET visit_date = t.nd,
             start_at   = ((v.start_at AT TIME ZONE 'America/New_York'
                            + make_interval(days => (t.nd - v.visit_date)))
                           AT TIME ZONE 'America/New_York'),
             end_at     = ((v.end_at   AT TIME ZONE 'America/New_York'
                            + make_interval(days => (t.nd - v.visit_date)))
                           AT TIME ZONE 'America/New_York')
      FROM tgt t WHERE v.id = t.vid AND v.visit_date IS DISTINCT FROM t.nd
      RETURNING v.id, t.nd
    )
    SELECT u.id, v0.visit_date, u.nd
    FROM upd u JOIN public.visits v0 ON v0.id = u.id;
  END IF;
END;
$function$;

CREATE OR REPLACE VIEW ops.v_calendar_visit AS
 WITH last_completed AS (
         SELECT v_1.id AS visit_id,
            ( SELECT max(prev.visit_date) AS max
                   FROM visits prev
                  WHERE prev.client_id = v_1.client_id AND prev.service_type = v_1.service_type AND prev.visit_status = 'completed'::text AND prev.deleted_at IS NULL AND prev.visit_date < v_1.visit_date) AS last_completed_date
           FROM visits v_1
        ), prev_live AS (
         SELECT v_1.id AS visit_id,
            COALESCE(( SELECT max(prev.visit_date) AS max
                   FROM visits prev
                  WHERE prev.job_id = v_1.job_id AND prev.service_type = v_1.service_type AND (prev.visit_status = ANY (ARRAY['completed'::text, 'scheduled'::text])) AND prev.deleted_at IS NULL AND prev.visit_date < v_1.visit_date), ( SELECT max(prev.visit_date) AS max
                   FROM visits prev
                  WHERE prev.client_id = v_1.client_id AND prev.service_type = v_1.service_type AND (prev.visit_status = ANY (ARRAY['completed'::text, 'scheduled'::text])) AND prev.deleted_at IS NULL AND prev.visit_date < v_1.visit_date)) AS prev_live_date
           FROM visits v_1
        ), observed_cadence AS (
         SELECT gaps.client_id,
            gaps.service_type,
            percentile_cont(0.5::double precision) WITHIN GROUP (ORDER BY (gaps.days_since_prev::double precision))::integer AS median_gap_days
           FROM ( SELECT visits.client_id,
                    visits.service_type,
                    visits.visit_date - lag(visits.visit_date) OVER (PARTITION BY visits.client_id, visits.service_type ORDER BY visits.visit_date) AS days_since_prev
                   FROM visits
                  WHERE visits.deleted_at IS NULL AND visits.visit_status = 'completed'::text AND (visits.service_type = ANY (ARRAY['Pumping'::text, 'Cleaning'::text, 'Warranty of Drainage'::text]))) gaps
          WHERE gaps.days_since_prev >= 5 AND gaps.days_since_prev <= 200
          GROUP BY gaps.client_id, gaps.service_type
        ), observed_price AS (
         SELECT v_1.client_id,
            v_1.service_type,
            percentile_cont(0.5::double precision) WITHIN GROUP (ORDER BY (li.total_price::double precision))::numeric(12,2) AS median_line_price
           FROM visits v_1
             JOIN line_items li ON li.invoice_id = v_1.invoice_id
          WHERE v_1.deleted_at IS NULL AND v_1.invoice_id IS NOT NULL AND v_1.visit_status = 'completed'::text AND (v_1.service_type = ANY (ARRAY['Pumping'::text, 'Cleaning'::text, 'Warranty of Drainage'::text])) AND li.total_price > 0::numeric
          GROUP BY v_1.client_id, v_1.service_type
        ), observed_job_cadence AS (
         SELECT gaps.job_id,
            percentile_cont(0.5::double precision) WITHIN GROUP (ORDER BY (gaps.days_since_prev::double precision))::integer AS median_gap_days
           FROM ( SELECT visits.job_id,
                    visits.visit_date - lag(visits.visit_date) OVER (PARTITION BY visits.job_id ORDER BY visits.visit_date) AS days_since_prev
                   FROM visits
                  WHERE visits.deleted_at IS NULL AND visits.visit_status = 'completed'::text AND (visits.service_type = ANY (ARRAY['Pumping'::text, 'Cleaning'::text, 'Warranty of Drainage'::text]))) gaps
          WHERE gaps.days_since_prev >= 5 AND gaps.days_since_prev <= 200
          GROUP BY gaps.job_id
        )
 SELECT v.id,
    v.public_id,
    v.client_id,
    v.property_id,
    effv.vehicle_id,
    v.job_id,
    v.visit_date,
    v.visit_status,
    v.service_type,
    v.start_at,
    v.end_at,
    v.completed_at,
    COALESCE(v.duration_minutes, (EXTRACT(epoch FROM v.end_at - v.start_at) / 60::numeric)::integer) AS duration_minutes,
    v.title,
    v.derm_required,
    v.is_gps_confirmed,
    v.manhole_count,
    v.ticket_number,
    v.created_at AS visit_created_at,
    v.updated_at AS visit_updated_at,
    COALESCE(NULLIF(( SELECT sum(li.total_price) AS sum
           FROM line_items li
          WHERE li.visit_id = v.id), 0::numeric),
        CASE
            WHEN v.invoice_id IS NOT NULL AND (( SELECT count(*) AS count
               FROM visits v2
              WHERE v2.invoice_id = v.invoice_id AND v2.deleted_at IS NULL)) = 1 THEN ( SELECT sum(li.total_price) AS sum
               FROM line_items li
              WHERE li.invoice_id = v.invoice_id)
            ELSE NULL::numeric
        END, ( SELECT sum(li.total_price) AS sum
           FROM line_items li
          WHERE li.job_id = v.job_id AND li.visit_id IS NULL AND li.invoice_id IS NULL), ( SELECT sum(li.total_price) AS sum
           FROM line_items li
          WHERE li.visit_id = v.id))::numeric(12,2) AS amount,
    c.client_code,
    c.name AS client_name,
    c.status AS client_status,
    c.group_id AS client_group_id,
    COALESCE(pz.code, ppz.code) AS zone,
    COALESCE(prop.address, primary_prop.address) AS address,
    COALESCE(prop.city, primary_prop.city) AS city,
    COALESCE(prop.state, primary_prop.state) AS state,
    COALESCE(prop.zip, primary_prop.zip) AS zip,
    COALESCE(prop.county, primary_prop.county) AS county,
    COALESCE(fn_sched_open(prop.access_schedule), fn_sched_open(primary_prop.access_schedule)) AS access_hours_start,
    COALESCE(fn_sched_close(prop.access_schedule), fn_sched_close(primary_prop.access_schedule)) AS access_hours_end,
    COALESCE(fn_sched_days(prop.access_schedule), fn_sched_days(primary_prop.access_schedule)) AS access_days,
    COALESCE(prop.latitude, primary_prop.latitude) AS latitude,
    COALESCE(prop.longitude, primary_prop.longitude) AS longitude,
    COALESCE(prop.grease_trap_manhole_count, primary_prop.grease_trap_manhole_count) AS manholes,
        CASE
            WHEN c.client_code ~~ '000-%'::text THEN NULLIF(jb.frequency_days, 0)
            ELSE COALESCE(NULLIF(jb.frequency_days, 0), sc.frequency_days, oc.median_gap_days)
        END AS frequency_days,
    COALESCE(prop.grease_trap_size_gallons::numeric, primary_prop.grease_trap_size_gallons::numeric, sc.equipment_size_gallons) AS equipment_size_gallons,
    sc.first_visit AS sc_first_visit,
    sc.last_visit AS sc_last_visit,
    sc.stop_date AS sc_stop_date,
    sc.material_type,
    (gp.permits -> 0) ->> 'gdo_number'::text AS gdo_number,
    ((gp.permits -> 0) ->> 'expiration'::text)::date AS gdo_expiration,
    ((gp.permits -> 0) ->> 'max_frequency_days'::text)::integer AS gdo_max_frequency_days,
    (gp.permits -> 0) ->> 'document_path'::text AS gdo_document_path,
        CASE
            WHEN jsonb_array_length(gp.permits) > 0 THEN 'ACTIVE'::text
            ELSE NULL::text
        END AS gdo_status,
    veh.name AS truck_name,
    veh.status AS vehicle_status,
    veh.grease_tank_capacity_gallons,
    veh.fuel_tank_capacity_gallons,
    COALESCE(emp.id, asg.id) AS driver_id,
    COALESCE(emp.full_name, asg.full_name) AS driver_name,
    COALESCE(emp.role, asg.role) AS driver_role,
        CASE
            WHEN v.visit_status = 'skipped'::text THEN NULL::text
            WHEN v.visit_status = 'completed'::text THEN NULL::text
            WHEN pl.prev_live_date IS NULL THEN NULL::text
            WHEN COALESCE(NULLIF(jb.frequency_days, 0), sc.frequency_days, oc.median_gap_days) IS NULL THEN NULL::text
            WHEN (pl.prev_live_date + COALESCE(NULLIF(jb.frequency_days, 0), sc.frequency_days, oc.median_gap_days)::double precision * '1 day'::interval)::date < (now() AT TIME ZONE 'America/New_York'::text)::date THEN 'late'::text
            WHEN (pl.prev_live_date + COALESCE(NULLIF(jb.frequency_days, 0), sc.frequency_days, oc.median_gap_days)::double precision * '1 day'::interval)::date < CASE WHEN (fn_visit_shift(v.visit_date, v.start_at, v.end_at)).is_night THEN (fn_visit_shift(v.visit_date, v.start_at, v.end_at)).shift_date ELSE v.visit_date END THEN 'will_be_late'::text
            ELSE 'on_time'::text
        END AS late_status,
    lc.last_completed_date,
    v.assigned_driver_id,
    asg.full_name AS assigned_driver_name,
    COALESCE(sc.price_per_visit, op.median_line_price) AS amount_estimated,
    v.start_at IS NULL OR (v.start_at AT TIME ZONE 'America/New_York'::text)::time without time zone = '00:00:00'::time without time zone AND v.end_at IS NOT NULL AND (v.end_at - v.start_at) >= '23:00:00'::interval AS is_all_day,
        CASE
            WHEN c.client_code ~~ '000-%'::text THEN 'SC'::text
            WHEN NULLIF(jb.frequency_days, 0) > 0 THEN 'SA'::text
            WHEN lower(jb.title) ~~ '%service call%'::text OR lower(jb.title) ~~ '%emergency%'::text THEN 'SC'::text
            WHEN ojc.median_gap_days > 0 OR lower(jb.title) ~~ '%grease%'::text OR lower(jb.title) ~~ '%grey water%'::text OR lower(jb.title) ~~ '%service agreement%'::text THEN 'SA'::text
            ELSE 'SC'::text
        END AS service_kind,
    v.notes,
    v.sync_state,
    v.skip_reason,
    sagrp.sa_group,
        CASE
            WHEN c.client_code ~~ '000-%'::text THEN NULL::date
            WHEN pl.prev_live_date IS NULL THEN NULL::date
            WHEN COALESCE(NULLIF(jb.frequency_days, 0), sc.frequency_days) IS NULL THEN NULL::date
            ELSE (pl.prev_live_date + COALESCE(NULLIF(jb.frequency_days, 0), sc.frequency_days)::double precision * '1 day'::interval)::date
        END AS expected_date,
        CASE
            WHEN emp.id IS NOT NULL THEN emp.color_hex
            ELSE asg.color_hex
        END AS driver_color,
    COALESCE(( SELECT (array_agg(sli.service_type ORDER BY (NOT sli.schedulable), sli.code) FILTER (WHERE sli.service_type IS NOT NULL))[1] AS array_agg
           FROM line_items li
             JOIN service_line_items sli ON sli.code = lpad("substring"(btrim(li.name), '^([0-9]+)'::text), 2, '0'::text)
          WHERE li.visit_id = v.id), ( SELECT (array_agg(sli.service_type ORDER BY (NOT sli.schedulable), sli.code) FILTER (WHERE sli.service_type IS NOT NULL))[1] AS array_agg
           FROM line_items li
             JOIN service_line_items sli ON sli.code = lpad("substring"(btrim(li.name), '^([0-9]+)'::text), 2, '0'::text)
          WHERE li.job_id = v.job_id AND li.visit_id IS NULL AND li.invoice_id IS NULL),
        CASE
            WHEN v.derm_required IS TRUE THEN 'Pumping'::text
            ELSE NULL::text
        END) AS service_label,
    v.vehicle_id AS assigned_vehicle_id,
        CASE
            WHEN v.vehicle_id IS NOT NULL THEN 'assigned'::text
            WHEN effv.vehicle_id IS NOT NULL THEN 'default'::text
            ELSE 'none'::text
        END AS vehicle_source,
    COALESCE(pz.color_hex, ppz.color_hex) AS zone_color,
    veh.color_hex AS truck_color,
    gp.permits AS gdo_permits,
        CASE
            WHEN v.vehicle_id IS NOT NULL OR effv.vehicle_id IS NULL THEN NULL::text
            WHEN ut.vehicle_id IS NOT NULL THEN 'usual'::text
            ELSE 'service'::text
        END AS default_truck_basis,
        CASE
            WHEN v.vehicle_id IS NOT NULL OR effv.vehicle_id IS NULL THEN NULL::text
            WHEN ut.vehicle_id IS NOT NULL AND ut.tied THEN format('Usual truck here: %s (tied %s to %s with %s, %s went last).'::text, veh.name, ut.n, ut.n, tw.name, veh.name)
            WHEN ut.vehicle_id IS NOT NULL AND ut.tot = 1::numeric THEN format('Usual truck here: %s (the last %s visit).'::text, veh.name, lower(v.service_type))
            WHEN ut.vehicle_id IS NOT NULL THEN format('Usual truck here: %s, %s of the last %s %s visits.'::text, veh.name, ut.n, ut.tot, lower(v.service_type))
            WHEN ut.tot = 1::numeric THEN format('Defaults to %s from the service line items (no %s truck on the last %s visit here).'::text, veh.name, lower(( SELECT string_agg(tc.name, ' or '::text ORDER BY tc.sort) AS string_agg
               FROM truck_categories tc
              WHERE tc.code = ANY (need.cats))), lower(v.service_type))
            WHEN ut.tot IS NOT NULL THEN format('Defaults to %s from the service line items (no %s truck on the last %s %s visits here).'::text, veh.name, lower(( SELECT string_agg(tc.name, ' or '::text ORDER BY tc.sort) AS string_agg
               FROM truck_categories tc
              WHERE tc.code = ANY (need.cats))), ut.tot, lower(v.service_type))
            WHEN v.visit_status = 'scheduled'::text AND v.visit_date >= (now() AT TIME ZONE 'America/New_York'::text)::date AND v.property_id IS NOT NULL AND v.service_type IS NOT NULL THEN format('Defaults to %s from the service line items (no earlier %s visit here to go by).'::text, veh.name, lower(v.service_type))
            ELSE format('Defaults to %s from the service line items.'::text, veh.name)
        END AS default_truck_reason,
    need.cats AS needed_truck_categories,
    ( SELECT string_agg(tc.name, ' or '::text ORDER BY tc.sort) AS string_agg
           FROM truck_categories tc
          WHERE tc.code = ANY (need.cats)) AS needed_truck_category_names,
    veh.truck_category,
    vtc.name AS truck_category_name,
        CASE
            WHEN v.vehicle_id IS NULL OR need.cats IS NULL OR veh.truck_category IS NULL THEN NULL::boolean
            ELSE NOT (veh.truck_category = ANY (need.cats))
        END AS truck_category_mismatch,
        CASE v.service_type
            WHEN 'Pumping'::text THEN 'P'::text
            WHEN 'Cleaning'::text THEN 'C'::text
            ELSE NULL::text
        END AS service_letter,
    (fn_visit_shift(v.visit_date, v.start_at, v.end_at)).shift AS shift,
    (fn_visit_shift(v.visit_date, v.start_at, v.end_at)).shift_date AS shift_date
   FROM visits v
     JOIN clients c ON c.id = v.client_id
     LEFT JOIN properties prop ON prop.id = v.property_id
     LEFT JOIN properties primary_prop ON primary_prop.client_id = v.client_id AND primary_prop.is_primary = true
     LEFT JOIN zones pz ON pz.id = prop.zone_id
     LEFT JOIN zones ppz ON ppz.id = primary_prop.zone_id
     LEFT JOIN v_client_agreement_services sc ON sc.client_id = v.client_id AND sc.service_type = v.service_type
     LEFT JOIN LATERAL ( SELECT COALESCE(jsonb_agg(jsonb_build_object('gdo_id', g.id, 'gdo_number', g.gdo_number, 'expiration', g.permit_expiration, 'max_frequency_days', g.max_frequency_days, 'document_path', g.permit_document_path, 'location', cl.name) ORDER BY (g.gdo_number COLLATE "C")), '[]'::jsonb) AS permits
           FROM gdos g
             LEFT JOIN client_locations cl ON cl.id = g.client_location_id
          WHERE g.client_id = v.client_id AND g.status = 'ACTIVE'::text AND g.gdo_number ~ '^GDO-[0-9]+$'::text) gp ON true
     LEFT JOIN LATERAL ( SELECT COALESCE(( SELECT array_agg(DISTINCT sli.truck_category ORDER BY sli.truck_category) AS array_agg
                   FROM line_items li2
                     JOIN service_line_items sli ON sli.code = lpad("substring"(btrim(li2.name), '^([0-9]+)'::text), 2, '0'::text)
                  WHERE li2.visit_id = v.id AND sli.truck_category IS NOT NULL), ( SELECT array_agg(DISTINCT sli.truck_category ORDER BY sli.truck_category) AS array_agg
                   FROM line_items li2
                     JOIN service_line_items sli ON sli.code = lpad("substring"(btrim(li2.name), '^([0-9]+)'::text), 2, '0'::text)
                  WHERE li2.job_id = v.job_id AND li2.visit_id IS NULL AND li2.invoice_id IS NULL AND sli.truck_category IS NOT NULL), ( SELECT array_agg(DISTINCT sli.truck_category ORDER BY sli.truck_category) AS array_agg
                   FROM service_line_items sli
                  WHERE sli.service_type = v.service_type AND sli.truck_category IS NOT NULL)) AS cats) need ON true
     LEFT JOIN LATERAL ( SELECT
                CASE
                    WHEN c_1.fits THEN c_1.vehicle_id
                    ELSE NULL::bigint
                END AS vehicle_id,
            c_1.n,
            c_1.tot,
            c_1.next_fits AND c_1.next_n = c_1.n AS tied,
            c_1.next_vehicle_id AS tied_with
           FROM ( SELECT g.vehicle_id,
                    g.n,
                    g.fits,
                    sum(g.n) OVER () AS tot,
                    lead(g.n) OVER (ORDER BY g.fits DESC, g.n DESC, g.last_rk) AS next_n,
                    lead(g.fits) OVER (ORDER BY g.fits DESC, g.n DESC, g.last_rk) AS next_fits,
                    lead(g.vehicle_id) OVER (ORDER BY g.fits DESC, g.n DESC, g.last_rk) AS next_vehicle_id,
                    row_number() OVER (ORDER BY g.fits DESC, g.n DESC, g.last_rk) AS pos
                   FROM ( SELECT h.vehicle_id,
                            count(*) AS n,
                            min(h.rk) AS last_rk,
                            bool_or(h.fits) AS fits
                           FROM ( SELECT hv.vehicle_id,
                                    row_number() OVER (ORDER BY hv.visit_date DESC, hv.id DESC) AS rk,
                                    COALESCE(need.cats IS NULL OR (htr.truck_category = ANY (need.cats)), false) AS fits
                                   FROM visits hv
                                     JOIN vehicles htr ON htr.id = hv.vehicle_id AND htr.status = 'ACTIVE'::text
                                  WHERE v.vehicle_id IS NULL AND v.visit_status = 'scheduled'::text AND v.visit_date >= (now() AT TIME ZONE 'America/New_York'::text)::date AND hv.property_id = v.property_id AND hv.service_type = v.service_type AND hv.deleted_at IS NULL AND hv.visit_status = 'completed'::text
                                  ORDER BY hv.visit_date DESC, hv.id DESC
                                 LIMIT 6) h
                          GROUP BY h.vehicle_id) g) c_1
          WHERE c_1.pos = 1) ut ON true
     LEFT JOIN LATERAL ( SELECT COALESCE(v.vehicle_id, ut.vehicle_id, ( SELECT min(sli.default_vehicle_id) AS min
                   FROM line_items li2
                     JOIN service_line_items sli ON sli.code = lpad("substring"(btrim(li2.name), '^([0-9]+)'::text), 2, '0'::text)
                  WHERE li2.visit_id = v.id), ( SELECT min(sli.default_vehicle_id) AS min
                   FROM line_items li2
                     JOIN service_line_items sli ON sli.code = lpad("substring"(btrim(li2.name), '^([0-9]+)'::text), 2, '0'::text)
                  WHERE li2.job_id = v.job_id AND li2.visit_id IS NULL AND li2.invoice_id IS NULL)) AS vehicle_id) effv ON true
     LEFT JOIN vehicles veh ON veh.id = effv.vehicle_id
     LEFT JOIN truck_categories vtc ON vtc.code = veh.truck_category
     LEFT JOIN vehicles tw ON tw.id = ut.tied_with
     LEFT JOIN LATERAL ( SELECT COALESCE(( SELECT min(e.id) AS min
                   FROM visit_assignments va
                     JOIN employees e ON e.id = va.employee_id
                  WHERE va.visit_id = v.id AND e.status = 'ACTIVE'::text), ( SELECT min(va.employee_id) AS min
                   FROM visit_assignments va
                  WHERE va.visit_id = v.id), ( SELECT e.id
                   FROM inspections i
                     JOIN employees e ON e.id = i.employee_id
                  WHERE v.visit_status = 'completed'::text AND i.vehicle_id = v.vehicle_id AND i.shift_date >= (v.visit_date - 1) AND i.shift_date <= (v.visit_date + 1)
                  ORDER BY (i.shift_date = v.visit_date) DESC, (e.status = 'ACTIVE'::text) DESC, (abs(i.shift_date - v.visit_date)), e.id
                 LIMIT 1)) AS employee_id) fa ON true
     LEFT JOIN employees emp ON emp.id = fa.employee_id
     LEFT JOIN employees asg ON asg.id = v.assigned_driver_id
     LEFT JOIN last_completed lc ON lc.visit_id = v.id
     LEFT JOIN prev_live pl ON pl.visit_id = v.id
     LEFT JOIN observed_cadence oc ON oc.client_id = v.client_id AND oc.service_type = v.service_type
     LEFT JOIN observed_price op ON op.client_id = v.client_id AND op.service_type = v.service_type
     LEFT JOIN jobs jb ON jb.id = v.job_id
     LEFT JOIN observed_job_cadence ojc ON ojc.job_id = v.job_id
     LEFT JOIN LATERAL ( SELECT COALESCE(( SELECT (array_agg(ops.fn_service_group(sli.reason, sli.service_type, sli.location_target) ORDER BY sli.code) FILTER (WHERE ops.fn_service_group(sli.reason, sli.service_type, sli.location_target) IS NOT NULL))[1] AS grp
                   FROM line_items li3
                     JOIN service_line_items sli ON sli.code = lpad("substring"(btrim(li3.name), '^([0-9]+)'::text), 2, '0'::text)
                  WHERE li3.visit_id = v.id AND sli.schedulable = true), ( SELECT (array_agg(ops.fn_service_group(sli.reason, sli.service_type, sli.location_target) ORDER BY sli.code) FILTER (WHERE ops.fn_service_group(sli.reason, sli.service_type, sli.location_target) IS NOT NULL))[1] AS grp
                   FROM line_items li3
                     JOIN service_line_items sli ON sli.code = lpad("substring"(btrim(li3.name), '^([0-9]+)'::text), 2, '0'::text)
                  WHERE li3.job_id = v.job_id AND li3.visit_id IS NULL AND li3.invoice_id IS NULL AND sli.schedulable = true)) AS sa_group) sagrp ON true
  WHERE v.deleted_at IS NULL;

-- ops.night_route_slots(p_from, p_to): for the portal night view (Trello #255 step 8, request of the session named Supabase,
-- WORKING-NOW 2026-12-02 1:35 PM ET). One jsonb array, one element per Calendar-owned night visit (not deleted, scheduled or
-- completed, a truck or none) whose SHIFT date is between p_from and p_to (46 days at most):
--   visit_id; chained (true when the visit is a stop of its night's Jobber route right now, ops.fn_night_chain); stop_no, stops
--   (its place in that route, null when not chained); slot_start, slot_end (what Jobber holds as WE SENT IT,
--   sync.jobber_schedule_sent, null when nothing was sent yet; for a chained stop this is its 15-minute route place).
-- Nothing the Calendar does not already show: no client, no address, no Jobber id. Gate word for word ops.map_visits's.
CREATE FUNCTION ops.night_route_slots(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_out jsonb;
begin
  perform hr.fn_require_app('visit_calendar', 'view');
  if nullif(current_setting('request.jwt.claims', true), '') is not null
     and coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    if auth.uid() is null then
      raise exception 'authentication required' using errcode = '28000';
    end if;
    if not public.fn_is_staff_email(lower(coalesce(auth.jwt() ->> 'email', ''))) then
      raise exception 'not a staff account' using errcode = '42501';
    end if;
  end if;
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Pick a first night on or before the last night.' using errcode = '22023';
  end if;
  if (p_to - p_from) > 45 then
    raise exception 'The night route reads 46 nights at most at a time.' using errcode = '22023';
  end if;
  with nv as (
    select v.id, v.vehicle_id, sh.shift_date
      from public.visits v
      cross join lateral public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh
     where v.deleted_at is null and v.visit_status in ('scheduled', 'completed')
       and v.source in ('visit-calendar', 'supabase_cron')
       and v.visit_date between p_from and p_to + 1
       and sh.is_night and sh.shift_date between p_from and p_to
  ), grp as (
    select distinct shift_date, vehicle_id from nv
  ), ch as (
    select c.item_id, c.stop_no, c.stops
      from grp g cross join lateral ops.fn_night_chain(g.shift_date, g.vehicle_id, null) c
     where c.kind = 'visit'
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'visit_id', nv.id, 'chained', ch.item_id is not null, 'stop_no', ch.stop_no, 'stops', ch.stops,
           'slot_start', s.sent_start_at, 'slot_end', s.sent_end_at) order by nv.shift_date, nv.id), '[]'::jsonb)
    into v_out
    from nv
    left join ch on ch.item_id = nv.id
    left join sync.jobber_schedule_sent s on s.entity_type = 'visit' and s.entity_id = nv.id;
  return v_out;
end
$function$;
REVOKE ALL ON FUNCTION ops.night_route_slots(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ops.night_route_slots(date, date) TO authenticated, service_role;

DO $v$ BEGIN
  IF md5(pg_get_functiondef('public.ripple_reschedule_visit(bigint,date,timestamp with time zone,timestamp with time zone,boolean)'::regprocedure)) <> '8c448ba1e5d0012039cb4961ac32f089' THEN RAISE EXCEPTION 'ripple is not the new body'; END IF;
  IF pg_get_viewdef('ops.v_calendar_visit'::regclass, true) LIKE '%< CURRENT_DATE THEN ''late''%'
     OR pg_get_viewdef('ops.v_calendar_visit'::regclass, true) NOT LIKE '%America/New_York''::text)::date THEN ''late''%'
     OR pg_get_viewdef('ops.v_calendar_visit'::regclass, true) NOT LIKE '%.shift_date%ELSE v.visit_date%will_be_late%'
    THEN RAISE EXCEPTION 'v_calendar_visit is not the new definition'; END IF;
  IF has_function_privilege('anon', 'ops.night_route_slots(date, date)', 'EXECUTE') THEN RAISE EXCEPTION 'read open to anon'; END IF;
END $v$;
COMMIT;
