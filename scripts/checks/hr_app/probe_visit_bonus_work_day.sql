-- Probes for the day a visit bonus counts on: the day the person's SHIFT began (2026-12-22, Fred: "the visit bonus week
-- follows the shift"). Everything is undone: the block ends by RAISE-ing its results.
-- Run with scripts/checks/hr_app/run.js probe_visit_bonus_work_day.sql.
-- Fixture: the newest pending visit with a crew of one and every photo sorted. Inside the rolled-back run it is moved to
-- January 2020 (nobody has a clock-in or a form there), gets a second person and made-up clock-ins, so no real hours are read.
DO $p$
DECLARE
  r jsonb := '[]'::jsonb; j jsonb; h jsonb; k record; x jsonb;
  c_admin text; v_v bigint; v_e bigint; v_m bigint; v_today date := (now() at time zone 'America/New_York')::date;
  v_start smallint; v_got date; v_got_m date; v_n int; v_amt numeric;
BEGIN
  c_admin := json_build_object('sub',coalesce((select u.id::text from auth.users u where lower(u.email) = lower((select email from public.employees where id = 2))), '00000000-0000-0000-0000-000000000001'),'email',(select email from public.employees where id = 2),'role','authenticated')::text;
  SELECT v.id, min(t.employee_id) INTO v_v, v_e
    FROM public.visits_with_review v JOIN public.visit_team t ON t.visit_id = v.id JOIN public.v_visit_photo_counts c ON c.visit_id = v.id
   WHERE v.visit_status = 'completed' AND v.in_review_scope AND v.visit_date <= v_today AND coalesce(v.bonus_status, 'pending') = 'pending'
     AND NOT public.fn_is_non_customer(v.client_id) AND c.total_images > 0 AND c.total_images = c.classified_images
     AND (SELECT count(*) FROM public.visit_team t2 WHERE t2.visit_id = v.id) = 1
     AND NOT EXISTS (SELECT 1 FROM hr.visit_bonus_overrides o WHERE o.visit_id = v.id)
   GROUP BY v.id ORDER BY v.id DESC LIMIT 1;
  SELECT e.id INTO v_m FROM public.employees e WHERE e.status = 'ACTIVE' AND e.id NOT IN (v_e, 2) ORDER BY e.id LIMIT 1;
  r := r || jsonb_build_object('t','0 fixtures found, and January 2020 is empty','ok', v_v IS NOT NULL AND v_m IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM hr.time_entries t WHERE t.started_at < '2020-02-01')
        AND NOT EXISTS (SELECT 1 FROM public.inspections i WHERE i.submitted_at < '2020-02-01'), 'visit', v_v);

  SET LOCAL session_replication_role = replica;   -- the fixture itself: no sync, no log
  INSERT INTO public.visit_team (visit_id, employee_id) VALUES (v_v, v_m);
  UPDATE public.visits SET visit_date = date '2020-01-10', actual_arrival_at = timestamptz '2020-01-10 00:39-05' WHERE id = v_v;
  INSERT INTO hr.time_entries (employee_id, started_at, ended_at, is_approved, category, source_updated_at)
  VALUES (v_e, '2020-01-09 21:57-05', '2020-01-10 05:32-05', false, 'GENERAL', now());
  -- a normal amount that changes ON the visit's date, so the day decides the price too
  INSERT INTO hr.pay_rates (employee_id, kind, amount, effective_from, reason, created_by_email)
  VALUES (v_e, 'per_visit_bonus', 7, '2020-01-01', 'probe', 'probe@unclogme.com'), (v_e, 'per_visit_bonus', 99, '2020-01-10', 'probe', 'probe@unclogme.com');
  UPDATE public.employees SET payroll_week_start_day = 5 WHERE id = v_e;   -- Friday: Thu Jan 9 and Fri Jan 10 are two weeks
  SET LOCAL session_replication_role = origin;

  -- 1. a stop at 00:39 on Friday, on a shift that began Thursday 9:57 PM, before the bonus is decided
  PERFORM set_config('request.jwt.claims', c_admin, true);
  SELECT a INTO h FROM jsonb_array_elements(hr.get_employee_record(v_e)->'history') a WHERE (a->>'id')::bigint = -v_v;
  r := r || jsonb_build_object('t','1 pending: the row is dated the day the shift began, in that payroll week','ok',
        h->>'date' = '2020-01-09' AND h->>'week_start' = '2020-01-03' AND h->>'week_end' = '2020-01-09', 'v', jsonb_build_object('date', h->'date', 'week', h->'week_start'));
  r := r || jsonb_build_object('t','1b pending: priced on that day','ok', (h->>'amount')::numeric = 7, 'v', h->'amount');

  -- 1c. Admin Review prices an undecided bonus by itself: it is given the same day for each person
  SELECT jsonb_object_agg(c->>'employee_id', c->>'work_date') INTO j FROM jsonb_array_elements(hr.get_review_bonuses(array[v_v])->'visits'->(v_v::text)->'crew') c;
  r := r || jsonb_build_object('t','1c Admin Review is given that day for each person on the crew','ok', j->>(v_e::text) = '2020-01-09' AND j->>(v_m::text) = '2020-01-09', 'v', j);

  -- 2. approved in Admin Review: recorded on the same day, for both people on the crew
  INSERT INTO public.visit_reviews (visit_id, review_status, bonus_status, bonus_decided_at, invoice_status)
  VALUES (v_v, 'approved', 'approved', now(), 'pending')
  ON CONFLICT (visit_id) DO UPDATE SET bonus_status = 'approved', bonus_decided_at = now(), review_status = 'approved';
  SELECT count(*), min(g.work_date) FILTER (WHERE g.employee_id = v_e), min(g.work_date) FILTER (WHERE g.employee_id = v_m), min(g.amount) FILTER (WHERE g.employee_id = v_e)
    INTO v_n, v_got, v_got_m, v_amt FROM hr.bonus_events g WHERE g.visit_id = v_v;
  r := r || jsonb_build_object('t','2 approved: recorded on the day the shift began','ok', v_n = 2 AND v_got = '2020-01-09', 'v', v_got, 'rows', v_n);
  r := r || jsonb_build_object('t','2b the price is the one of that day','ok', v_amt = 7, 'v', v_amt);
  r := r || jsonb_build_object('t','2c a crew mate with no clock-in goes with the shift of the crew','ok', v_got_m = '2020-01-09', 'v', v_got_m);
  SELECT a INTO h FROM jsonb_array_elements(hr.get_employee_record(v_e)->'history') a WHERE (a->>'visit_id')::bigint = v_v AND a->>'status' = 'approved';
  r := r || jsonb_build_object('t','2d the HR page shows the same day and week as before the approval','ok', h->>'date' = '2020-01-09' AND h->>'week_start' = '2020-01-03', 'v', h->'week_start');

  -- 3. a recorded bonus never moves by itself, and a take-back stays on its day
  SET LOCAL session_replication_role = replica;
  UPDATE hr.time_entries SET started_at = '2020-01-10 00:10-05' WHERE employee_id = v_e AND started_at < '2020-02-01';
  SET LOCAL session_replication_role = origin;
  j := hr.fn_sync_all_bonuses('sweep');
  r := r || jsonb_build_object('t','3 the clock-in changes later: the hourly sweep writes nothing','ok', (j->>'visit_rows')::int = 0, 'v', j);
  SELECT jsonb_object_agg(c->>'employee_id', c->>'work_date') INTO j FROM jsonb_array_elements(hr.get_review_bonuses(array[v_v])->'visits'->(v_v::text)->'crew') c;
  r := r || jsonb_build_object('t','3a Admin Review is given the recorded day of a recorded bonus','ok', j->>(v_e::text) = '2020-01-09', 'v', j);
  UPDATE public.visit_reviews SET bonus_status = 'denied' WHERE visit_id = v_v;
  r := r || jsonb_build_object('t','3b the take-back keeps the day of the bonus','ok',
        (SELECT count(*) = 2 AND bool_and(g.work_date = b.work_date) FROM hr.bonus_events g JOIN hr.bonus_events b ON b.id = g.reverses_id WHERE g.visit_id = v_v)
        AND (SELECT sum(g.amount) FROM hr.bonus_events g WHERE g.visit_id = v_v) = 0);

  -- 4. the rule, case by case. c = time entries [person, from, to | null, 'visit' for a visit timer], pre = PRE forms [person, at]; e and m = the day expected for each
  BEGIN
    FOR k IN SELECT * FROM (VALUES
      ('4a a night that runs past 6 AM is still that night', '2020-01-09', '2020-01-10 07:14', '[["e","2020-01-09 22:44","2020-01-10 08:35"]]', '[]', '2020-01-09', '2020-01-09'),
      ('4b a morning crew that arrives at 5:01 AM is that morning', '2020-01-10', '2020-01-10 05:01', '[["e","2020-01-10 04:35","2020-01-10 14:11"]]', '[]', '2020-01-10', '2020-01-10'),
      ('4c a stop of the day before, done the next morning', '2020-01-09', '2020-01-10 06:13', '[["e","2020-01-10 05:40","2020-01-10 17:36"]]', '[]', '2020-01-10', '2020-01-10'),
      ('4d clocking out between stops does not start a new day', '2020-01-10', '2020-01-10 00:32', '[["e","2020-01-09 21:08","2020-01-09 23:35"],["e","2020-01-10 00:17","2020-01-10 00:33"],["e","2020-01-10 01:18","2020-01-10 01:45"]]', '[]', '2020-01-09', '2020-01-09'),
      ('4e a rest of 4 hours or more does', '2020-01-10', '2020-01-10 08:00', '[["e","2020-01-09 18:00","2020-01-10 01:00"],["e","2020-01-10 07:30","2020-01-10 15:00"]]', '[]', '2020-01-10', '2020-01-10'),
      ('4f a clock-out nobody pressed does not drag the next shift back', '2020-01-10', '2020-01-10 23:50', '[["e","2020-01-09 18:09","2020-01-14 12:00"],["e","2020-01-10 20:45","2020-01-11 04:00"]]', '[]', '2020-01-10', '2020-01-10'),
      ('4f2 nor when the next clock-in is 13 hours later', '2020-01-10', '2020-01-10 11:00', '[["e","2020-01-09 20:00",null],["e","2020-01-10 08:58","2020-01-10 17:00"]]', '[]', '2020-01-10', '2020-01-10'),
      ('4f3 nor when the next clock-in closed it', '2020-01-10', '2020-01-10 11:00', '[["e","2020-01-09 18:20","2020-01-10 08:58"],["e","2020-01-10 08:58","2020-01-10 17:00"]]', '[]', '2020-01-10', '2020-01-10'),
      ('4f4 entries close together for 33 hours are not one shift', '2020-01-10', '2020-01-11 03:30', '[["e","2020-01-09 21:00","2020-01-10 08:20"],["e","2020-01-10 08:21","2020-01-10 17:52"],["e","2020-01-10 21:03","2020-01-11 06:34"]]', '[]', '2020-01-10', '2020-01-10'),
      ('4f5 a night of more than 16 hours with a pause is one shift', '2020-01-10', '2020-01-10 12:20', '[["e","2020-01-09 20:00","2020-01-09 23:00"],["e","2020-01-10 01:00","2020-01-10 12:40"]]', '[]', '2020-01-09', '2020-01-09'),
      ('4g still clocked in', '2020-01-10', '2020-01-10 02:00', '[["e","2020-01-09 22:00",null]]', '[]', '2020-01-09', '2020-01-09'),
      ('4h a start form moves nothing (most nights have two, and many have a date but no time)', '2020-01-09', '2020-01-10 00:39', '[]', '[["e","2020-01-09 00:00"],["e","2020-01-10 00:00"]]', '2020-01-09', '2020-01-09'),
      ('4h2 no clock-in: the first visit timer says when the shift began', '2020-01-10', '2020-01-10 00:35', '[["e","2020-01-09 23:20","2020-01-09 23:55","visit"],["e","2020-01-10 00:40","2020-01-10 01:30","visit"]]', '[]', '2020-01-09', '2020-01-09'),
      ('4i each person their own shift', '2020-01-10', '2020-01-10 02:00', '[["e","2020-01-09 21:00","2020-01-10 05:00"],["m","2020-01-10 00:10","2020-01-10 05:00"]]', '[]', '2020-01-09', '2020-01-10'),
      ('4j nobody has a shift on record: the date of the visit', '2020-01-10', '2020-01-10 00:39', '[]', '[]', '2020-01-10', '2020-01-10'),
      ('4k a shift that ended long before the arrival does not count', '2020-01-10', '2020-01-10 14:00', '[["e","2020-01-09 21:00","2020-01-10 05:00"]]', '[]', '2020-01-10', '2020-01-10'),
      ('4l no arrival: the date of the visit', '2020-01-10', null, '[["e","2020-01-09 21:57","2020-01-10 05:32"]]', '[]', '2020-01-10', '2020-01-10')
    ) as t(name, visit_date, arrival, c, pre, e, m) LOOP
      SET LOCAL session_replication_role = replica;
      UPDATE hr.time_entries SET removed_at = now() WHERE employee_id IN (v_e, v_m) AND started_at < '2020-02-01';
      UPDATE public.inspections SET inspection_type = 'POST' WHERE employee_id IN (v_e, v_m) AND submitted_at < '2020-02-01';
      UPDATE public.visits SET visit_date = k.visit_date::date, actual_arrival_at = (k.arrival || '-05')::timestamptz WHERE id = v_v;
      FOR x IN SELECT * FROM jsonb_array_elements(k.c::jsonb) LOOP
        INSERT INTO hr.time_entries (employee_id, started_at, ended_at, is_approved, category, timer_target, source_updated_at)
        VALUES (CASE x->>0 WHEN 'e' THEN v_e ELSE v_m END, ((x->>1) || '-05')::timestamptz, ((x->>2) || '-05')::timestamptz, false, 'GENERAL', x->>3, now());
      END LOOP;
      FOR x IN SELECT * FROM jsonb_array_elements(k.pre::jsonb) LOOP
        INSERT INTO public.inspections (employee_id, inspection_type, shift_date, submitted_at) VALUES (CASE x->>0 WHEN 'e' THEN v_e ELSE v_m END, 'PRE', left(x->>1, 10)::date, ((x->>1) || '-05')::timestamptz);
      END LOOP;
      SET LOCAL session_replication_role = origin;
      v_got := hr.fn_visit_work_day(v_e, v_v); v_got_m := hr.fn_visit_work_day(v_m, v_v);
      r := r || jsonb_build_object('t', k.name, 'ok', v_got = k.e::date AND v_got_m = k.m::date, 'v', v_got, 'mate', v_got_m);
    END LOOP;
    -- an entry removed in Jobber does not count
    SET LOCAL session_replication_role = replica;
    UPDATE hr.time_entries SET removed_at = now() WHERE employee_id IN (v_e, v_m) AND started_at < '2020-02-01';
    UPDATE public.visits SET visit_date = '2020-01-10', actual_arrival_at = '2020-01-10 02:00-05' WHERE id = v_v;
    INSERT INTO hr.time_entries (employee_id, started_at, ended_at, is_approved, category, removed_at, source_updated_at)
    VALUES (v_e, '2020-01-09 21:00-05', '2020-01-10 05:00-05', false, 'GENERAL', now(), now());
    SET LOCAL session_replication_role = origin;
    v_got := hr.fn_visit_work_day(v_e, v_v);
    r := r || jsonb_build_object('t','4m an entry removed in Jobber does not count','ok', v_got = '2020-01-10', 'v', v_got);
  EXCEPTION WHEN undefined_function THEN
    r := r || jsonb_build_object('t','4 hr.fn_visit_work_day exists','ok', false, 'v', SQLERRM);
  END;

  -- 5. nobody but the server may call the two helpers
  r := r || jsonb_build_object('t','5 no app may call the helpers','ok', NOT EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace CROSS JOIN unnest(array['anon', 'authenticated', 'service_role']) x(role)
         WHERE n.nspname = 'hr' AND p.proname IN ('fn_shift_day', 'fn_visit_work_day') AND has_function_privilege(x.role, p.oid, 'execute')));

  RAISE EXCEPTION 'PROBE_RESULT %', r::text;
END $p$;
