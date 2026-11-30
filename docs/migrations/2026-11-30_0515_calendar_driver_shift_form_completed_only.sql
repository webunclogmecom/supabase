-- 2026-11-30_0515 · Trello #172 (9fjJoqfH): a visit whose crew is removed shows Unassigned on the Calendar
--
-- Diego, 2026-11-04 (#new-app-issues): "When I delete a driver it doesn't show me on the main view on the calendar
-- that it is unassigned". Fred, 2026-11-29, picking from the options: the shift-form fallback applies to
-- "Completed visits only".
--
-- CAUSE (measured). ops.v_calendar_visit.driver_id = COALESCE(<derived>, assigned_driver_id), and the derived
-- ladder's third step (2026-07-17_calendar_effective_driver_inspection_fallback.sql, "recover the real driver")
-- took whoever filled a PRE/POST shift form on the visit's stored truck within a day of the visit. It applied to
-- EVERY visit. On 2026-11-04 15:03:18 ET Diego removed the last crew member from visit 6969 (scheduled that day on
-- Moises): visit_team, visit_assignments and assigned_driver_id were all empty, and the view put Michael Escobar
-- back on the chip from his 08:25 shift form on Moises. The database said no crew; the Calendar said Michael.
-- The step was built for FINISHED visits (its header: the "GPS-CONFIRMED truck", "the real operator"); on a visit
-- that has not happened the stored truck is a plan and the shift form is a guess.
--
-- FIX. One predicate: the shift-form step runs only when v.visit_status = 'completed'. Steps 1 and 2 (the crew on
-- visit_assignments) and the COALESCE with assigned_driver_id are unchanged, so every visit WITH a crew reads
-- exactly as before; a scheduled, skipped or cancelled visit with no crew now reads no driver (Unassigned).
-- Measured reach on 2026-11-29: 3 past SKIPPED visits lose a guessed driver; 0 current visits change; the 1
-- completed visit that relies on the step keeps it. Readers that take the view's driver (the Calendar chip,
-- drawer, team filter and Day lanes in both Calendars, the Start pill's first-visit driver, the DUMP route, the
-- portal's Home, My work and search, the drive-hours driver chain) follow it with no change of their own.
--
-- Built from the live body (pg_get_viewdef, md5 ca6813600731fe59ffc3e90f5e8e6697) with one anchored edit; nothing else retyped.
-- Rehearsed first: a TEMP view of the new body against the live view over every row (only the 3 skipped rows
-- differ), the old body as a TEMP view as the control (0 differ), then this file in BEGIN ... ROLLBACK.
-- Audit (rule 8): a view; no table changes. Grants and owner are kept by CREATE OR REPLACE; the view has no
-- reloptions. 🛑 DDL on this view blocks Calendar reads until commit: lock_timeout 3s, nothing heavy inside.
-- Rollback: 2026-11-30_0515_rollback_calendar_driver_shift_form_completed_only.sql.

SET LOCAL lock_timeout = '3s';

DO $guard$
BEGIN
  IF md5(pg_get_viewdef('ops.v_calendar_visit'::regclass, true)) <> 'ca6813600731fe59ffc3e90f5e8e6697' THEN
    RAISE EXCEPTION 'ops.v_calendar_visit is not the body this migration was built from; rebuild it from the live body';
  END IF;
END
$guard$;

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
            WHEN (pl.prev_live_date + COALESCE(NULLIF(jb.frequency_days, 0), sc.frequency_days, oc.median_gap_days)::double precision * '1 day'::interval)::date < CURRENT_DATE THEN 'late'::text
            WHEN (pl.prev_live_date + COALESCE(NULLIF(jb.frequency_days, 0), sc.frequency_days, oc.median_gap_days)::double precision * '1 day'::interval)::date < v.visit_date THEN 'will_be_late'::text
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
        END AS service_letter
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

DO $verify$
DECLARE d text := pg_get_viewdef('ops.v_calendar_visit'::regclass, true);
BEGIN
  IF md5(d) <> 'c2c6d4c5f3ce9aae30e0d86b9f151179' THEN RAISE EXCEPTION 'new body md5 is %, expected c2c6d4c5f3ce9aae30e0d86b9f151179', md5(d); END IF;
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid = 'ops.v_calendar_visit'::regclass AND attnum > 0 AND NOT attisdropped) <> 82 THEN
    RAISE EXCEPTION 'column count changed';
  END IF;
END
$verify$;
