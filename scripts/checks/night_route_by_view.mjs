// night_route_by_view.mjs - which stops are in a night's Jobber route (task 2026-12-22-all-hours-visits-in-night-route).
//   node --env-file=.env scripts/checks/night_route_by_view.mjs                (from Supabase/)
//   ... --with <migration.sql>   runs that file first, in the same rolled-back request
// Fred, 2026-12-22, for Diego: a visit placed after midnight in the Calendar's ALL HOURS view keeps its own day and time in Jobber; one
// placed in NIGHT SHIFT is in the route of the evening before; an evening visit is in the route whatever the view ("Keep the route"); a
// stop with no truck yet is in the line of the night's only truck ("Join the night's truck").
// Cases 25 to 63: what the hard test of the same day found (2026-12-22_1700, _1730; 49: _1615; 50 to 53: _1800; 54 to 60: _1915; 61 to 63: _2000).
// Fixtures: visits and tasks of test client 112-YA on Sat 2027-02-13, all rolled back (P0099), no send leaves. Exit 0 pass, 1 fail, 2 unknown.
import { readFileSync } from 'node:fs'
import { needEnv } from '../lib/need-env.mjs'
needEnv('SUPABASE_PAT')

const i = process.argv.indexOf('--with')
const pre = i > 0 ? readFileSync(process.argv[i + 1], 'utf8').replace(/\r\n/g, '\n').split('\nBEGIN;\n')[1].replace(/\nCOMMIT;\s*$/, '\n') : ''
const D = `date '${process.env.NIGHT ?? '2027-02-13'}'`   // NIGHT=2027-02-06 when a live test holds that night
const N = 'night_shift', H = 'all_hours'
// a stop: [day offset, time, truck, view]; wanted: its place in Jobber (ET), or 'own' = its own time
const route = [[0, '21:00', 1, N], [0, '22:00', 1, N], [0, '23:00', 1, N], [1, '00:00:01', 1, N], [1, '01:00', 1, N]]
const rw = ['21:00', '21:15', '21:30', '21:45', '22:00']
const cases = [
  ['1 4 AM in All hours, another truck, night route to 1 AM', [...route, [1, '04:00', 2, H]], [...rw, 'own']],
  ['2 4 AM in All hours, the same truck', [...route, [1, '04:00', 1, H]], [...rw, 'own']],
  ['3 3 AM in All hours, the same truck', [...route, [1, '03:00', 1, H]], [...rw, 'own']],
  ['4 1:30 AM in All hours, right behind the route', [...route, [1, '01:30', 1, H]], [...rw, 'own']],
  ['5 4:30 and 5:30 AM in All hours, no route', [[1, '04:30', 2, H], [1, '05:30', 2, H]], ['own', 'own']],
  ['6 4 AM in Night shift, three hours after the last stop', [...route, [1, '04:00', 1, N]], [...rw, '22:15']],
  ['7 a Night shift route that begins after midnight', [[1, '00:30', 1, N], [1, '01:00', 1, N]], ['23:29', '23:44']],
  ['8 no view on record, 4:30 AM alone', [[1, '04:30', 2, null]], ['own']],
  ['9 no view on record, a route past midnight', route.map((r) => [...r.slice(0, 3), null]), rw],
  ['10 evening visits placed in All hours keep the route', [[0, '21:00', 1, H], [0, '22:00', 1, N], [0, '23:00', 1, H]], ['21:00', '21:15', '21:30']],
  ['11 the early one placed first, then the route', [[1, '04:00', 1, H], ...route], ['own', ...rw]],
  ['12 6 AM is a day visit (control)', [...route, [1, '06:00', 1, H]], [...rw, 'own']],
  ['13 no truck yet: in the line of the only truck, in order', [[0, '20:30', 1, N], [0, '21:00', 1, N], [0, '21:30', null, N], [0, '22:00', 1, N]], ['20:30', '20:45', '21:00', '21:15']],
  ['14 no truck yet and two trucks: its own line', [[0, '20:30', 1, N], [0, '21:00', 2, N], [0, '21:30', null, N], [0, '22:00', 1, N]], ['20:30', '21:00', '21:30', '20:45']],
  ['15 a 4:30 AM day crew is not a second truck', [[0, '20:30', 1, N], [0, '21:00', null, N], [1, '04:30', 2, H]], ['20:30', '20:45', 'own']],
  ['16 no truck on any stop: one line', [[0, '20:30', null, N], [0, '21:30', null, N]], ['20:30', '20:45']],
]
const at = (o, t) => `(${D} + ${o} + time '${t}') AT TIME ZONE 'America/New_York'`
const wrap = (name, body) => `
  BEGIN
    s := '[]'; w := '[]'; ids := '{}';
${body}
    r := r || jsonb_build_object('c', '${name}', 'ok', s = w, 'got', s, 'want', w);
    RAISE EXCEPTION 'case_done';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'case_done' THEN r := r || jsonb_build_object('c', '${name}', 'ok', false, 'got', SQLERRM); END IF;
  END;`
const table = ([name, stops, want]) => wrap(name, `
    ${stops.map(([o, t, vh, vw]) => `ids := ids || pg_temp.mk(${at(o, t)}, ${vh ?? 'NULL'}, ${vw ? `'${vw}'` : 'NULL'});`).join('\n    ')}
    FOREACH v IN ARRAY ids LOOP s := s || to_jsonb(pg_temp.place(v)); END LOOP;
    w := '${JSON.stringify(want)}';`)
const sends = `(SELECT count(*) FROM public.sync_log l WHERE l.sync_source = 'night_chain_repack' AND l.status = 'error' AND l.started_at >= now())`
const day = (o) => `to_char(${D} + (${o}), 'MM-DD')`
const dp = (id) => `(SELECT to_char(z.slot_start AT TIME ZONE 'America/New_York', 'MM-DD HH24:MI') FROM public.fn_visit_jobber_slot(${id}, NULL) z LIMIT 1)`
const tp = (id) => `coalesce((SELECT to_char(z.slot_start AT TIME ZONE 'America/New_York', 'HH24:MI') FROM public.fn_task_jobber_slot(${id}) z LIMIT 1), 'own')`
const st = (id) => `(SELECT to_char(x.start_at AT TIME ZONE 'America/New_York', 'MM-DD HH24:MI') || ' ' || coalesce(x.placed_in, 'none') FROM public.visits x WHERE x.id = ${id})`
const state = (id) => `jsonb_build_array(pg_temp.place(${id}), (SELECT to_char(x.sent_start_at AT TIME ZONE 'America/New_York', 'HH24:MI') FROM sync.jobber_schedule_sent x WHERE x.entity_type = 'visit' AND x.entity_id = ${id}), (SELECT x.sync_state FROM public.visits x WHERE x.id = ${id}))`
// the test job as an agreement of 7 days with no other visit; what a move of visit a would do to the later ones
const only = `UPDATE public.visits SET deleted_at = now() WHERE job_id = 766 AND deleted_at IS NULL AND visit_status = 'scheduled'; UPDATE public.jobs SET frequency_days = 7 WHERE id = 766;`
const later = (o) => `INSERT INTO public.visits (client_id, job_id, property_id, visit_date, title, visit_status, source) VALUES (381, 766, 162, ${D} + ${o}, '[TEST] later', 'scheduled', 'supabase_cron');`
const rip = (d, from, to) => `SELECT coalesce(jsonb_agg(jsonb_build_array(z.old_date, z.new_date)) FILTER (WHERE z.visit_id <> a AND z.old_date <> z.new_date), '[]') INTO s FROM public.ripple_reschedule_visit(a, ${d}, ${from}, ${to}, true) z;`
// a night of 10 PM, 1 AM and 1:30 AM (Night shift) as Jobber has it; the button "Use Jobber's schedule"; the sent record of a visit
const night3 = `a := pg_temp.mk(${at(0, '22:00')}, 1, '${N}'); b := pg_temp.mk(${at(1, '01:00')}, 1, '${N}'); c := pg_temp.mk(${at(1, '01:30')}, 1, '${N}');
    PERFORM pg_temp.sent(a, ${at(0, '22:00')}, 1); PERFORM pg_temp.sent(b, ${at(0, '22:15')}, 1); PERFORM pg_temp.sent(c, ${at(0, '22:30')}, 1); UPDATE public.visits SET sync_state = 'confirmed' WHERE id IN (a, b, c);`
const adopt = (id, start, end, was) => `PERFORM pg_temp.vw(NULL); PERFORM public.adopt_visit_schedule_from_jobber_as('fred@ayache.com', ${id}, ((${start}) AT TIME ZONE 'America/New_York')::date, ${start}, ${end}, ((${was}) AT TIME ZONE 'America/New_York')::date, ${was}, true); PERFORM set_config('app.adopt_by_person', '', true);`
const rec = (id) => `(SELECT to_char(x.sent_start_at AT TIME ZONE 'America/New_York', 'HH24:MI') || ' ' || coalesce(x.chain_vehicle_id::text, '-') FROM sync.jobber_schedule_sent x WHERE x.entity_type = 'visit' AND x.entity_id = ${id})`
// Jobber was seen holding another time for a visit, so many seconds after our last send; the half-hour run that lists one moved there
const seen = (id, start, secs) => `INSERT INTO sync.jobber_visit_schedule_observed (visit_id, start_at, value_first_seen_at, last_seen_at, last_source, last_outcome, last_attempt_at)
      SELECT ${id}, ${start}, x.sent_at + interval '${secs} seconds', x.sent_at + interval '${secs} seconds', 'webhook', 'hit', x.sent_at + interval '${secs} seconds' FROM sync.jobber_schedule_sent x WHERE x.entity_type = 'visit' AND x.entity_id = ${id}
      ON CONFLICT (visit_id) DO UPDATE SET start_at = EXCLUDED.start_at, value_first_seen_at = EXCLUDED.value_first_seen_at, last_seen_at = EXCLUDED.last_seen_at;`
const listed = (id, start, place) => `INSERT INTO public.sync_log (sync_source, started_at, finished_at, status, details) VALUES ('jobber_visit_drift', now() + interval '1 minute', now() + interval '1 minute', 'success',
      jsonb_build_object('surfaced_visits', jsonb_build_array(jsonb_build_object('id', ${id}, 'reason', 'jobber_night_moved', 'jobber_all_day', false, 'jobber_date', ((${start}) AT TIME ZONE 'America/New_York')::date, 'jobber_start_at', ${start}, 'place_start_at', ${place}))));`
const card = (id) => `(SELECT h.detail FROM ops.v_calendar_push_health h WHERE h.visit_id = ${id} AND h.reason = 'jobber_night_moved')`
const states = (ids) => `(SELECT jsonb_agg(x.sync_state ORDER BY x.id) FROM public.visits x WHERE x.id IN (${ids}))`
// what the line "In Jobber" of a night visit says: the time, and whether a person moved it there
const slot = (id) => `(SELECT to_char((e ->> 'slot_start')::timestamptz AT TIME ZONE 'America/New_York', 'MM-DD HH24:MI') || ' ' || coalesce(e ->> 'moved', 'no key') FROM jsonb_array_elements(ops.night_route_slots(${D}, ${D})) e WHERE (e ->> 'visit_id')::bigint = ${id})`
const earlier = `PERFORM pg_temp.vw('${N}'); UPDATE public.visits SET start_at = ${at(0, '21:00')}, end_at = ${at(0, '21:30')} WHERE id = a;`   // the first stop goes an hour earlier: every place changes
// what save-calendar-visit does: ask the place "as if", record what Jobber got, save in one call with its own fields verified
const three = `a := pg_temp.mk(${at(0, '20:00')}, 1, '${N}'); b := pg_temp.mk(${at(0, '21:00')}, 1, '${N}'); c := pg_temp.mk(${at(0, '19:00')}, 2, '${N}');
    PERFORM pg_temp.sent(a, ${at(0, '20:00')}, 1); PERFORM pg_temp.sent(b, ${at(0, '20:15')}, 1); PERFORM pg_temp.sent(c, ${at(0, '19:00')}, 2); UPDATE public.visits SET sync_state = 'confirmed' WHERE id IN (a, b, c);`
const save = (id, start, end, view, extra) => `PERFORM pg_temp.vw('${view}');
    SELECT jsonb_build_object('s', z.slot_start, 'c', z.chain_vehicle_id) INTO q FROM public.fn_visit_jobber_slot(${id}, jsonb_build_object('visit', jsonb_build_object('id', ${id}, 'start_at', ${start}, 'placed_in', '${view}'))) z;
    PERFORM public.fn_record_schedule_sent('visit', ${id}, coalesce((q ->> 's')::timestamptz, ${start}), coalesce((q ->> 's')::timestamptz + interval '15 minutes', ${end}), false, (q ->> 'c')::bigint);
    PERFORM public.save_calendar_visit_drawer(${id}, jsonb_build_object('start_at', ${start}, 'end_at', ${end}${extra}), NULL, true);`
// the DUMP app's GO with its clock at 3:20 AM of the test night
const go = `EXECUTE replace(pg_get_functiondef((SELECT p.oid FROM pg_proc p WHERE p.proname = 'dump_go' AND p.pronamespace = 'public'::regnamespace)), 'timestamptz := now();', format('timestamptz := %L;', ${at(1, '03:20')}));`
const more = [
  ['17 moved in All hours it leaves the route, moved in Night shift it comes back', `
    a := pg_temp.mk(${at(0, '23:00')}, 1, '${N}'); b := pg_temp.mk(${at(1, '01:00')}, 1, '${N}');
    PERFORM pg_temp.sent(b, ${at(0, '23:15')}, 1);
    PERFORM pg_temp.vw('${H}'); UPDATE public.visits SET start_at = ${at(1, '01:30')}, end_at = ${at(1, '02:00')} WHERE id = b;
    s := s || jsonb_build_array(pg_temp.place(b), (SELECT count(*) FROM ops.fn_night_left_route(${D}) l WHERE l.item_id = b AND l.real_start = ${at(1, '01:30')}));
    PERFORM pg_temp.vw('${N}'); UPDATE public.visits SET start_at = ${at(1, '01:00')}, end_at = ${at(1, '01:30')} WHERE id = b;
    s := s || jsonb_build_array(pg_temp.place(b), (SELECT count(*) FROM ops.fn_night_left_route(${D}))); w := '["own", 1, "23:15", 0]';`],
  ['18 the view survives a move of the day alone and a truck change, not a new time from elsewhere', `
    a := pg_temp.mk(${at(1, '04:00')}, 1, '${H}'); PERFORM pg_temp.vw(NULL);
    UPDATE public.visits SET visit_date = visit_date + 1, start_at = start_at + interval '1 day', end_at = end_at + interval '1 day' WHERE id = a;
    s := s || to_jsonb((SELECT placed_in FROM public.visits WHERE id = a)); PERFORM pg_temp.vw('${N}');
    UPDATE public.visits SET vehicle_id = 2 WHERE id = a; s := s || to_jsonb((SELECT placed_in FROM public.visits WHERE id = a)); PERFORM pg_temp.vw(NULL);
    UPDATE public.visits SET start_at = start_at + interval '30 minutes' WHERE id = a;
    s := s || jsonb_build_array(coalesce((SELECT placed_in FROM public.visits WHERE id = a), 'none')); w := '["${H}", "${H}", "none"]';`],
  ['19 the drawer asks before it saves: 4 AM in each view', `
    a := pg_temp.mk(${at(0, '23:00')}, 1, '${N}'); b := pg_temp.mk(${at(1, '10:00')}, 1, '${H}');
    FOR q IN SELECT jsonb_build_object('visit', jsonb_build_object('id', b, 'start_at', ${at(1, '04:00')}, 'placed_in', x)) FROM unnest(ARRAY['${H}', '${N}']) x LOOP
      s := s || to_jsonb(coalesce((SELECT to_char(z.slot_start AT TIME ZONE 'America/New_York', 'HH24:MI') FROM public.fn_visit_jobber_slot(b, q) z), 'own')); END LOOP;
    w := '["own", "23:15"]';`],
  ['20 a 4:45 AM task with no view keeps its own time, a 11:30 PM task has a place', `
    a := pg_temp.mk(${at(0, '23:00')}, 1, '${N}'); PERFORM pg_temp.vw(NULL); b := pg_temp.task(1, 285); c := pg_temp.task(0, 1410);
    s := s || jsonb_build_array((SELECT count(*) FROM public.fn_task_jobber_slot(b)), (SELECT to_char(z.slot_start AT TIME ZONE 'America/New_York', 'HH24:MI') FROM public.fn_task_jobber_slot(c) z)); w := '[0, "23:15"]';`],
  ['21 a joined night: the page lists each stop once, with its number', `
    a := pg_temp.mk(${at(0, '20:30')}, 1, '${N}'); b := pg_temp.mk(${at(0, '21:00')}, NULL, '${N}'); c := pg_temp.mk(${at(0, '21:30')}, 1, '${N}');
    s := (SELECT jsonb_agg(e -> 'stop_no' ORDER BY (e ->> 'visit_id')::bigint) FROM jsonb_array_elements(ops.night_route_slots(${D}, ${D})) e); w := '[1, 2, 3]';`],
  ['22 a second truck appears: the first truck is packed again without the no-truck stop', `
    a := pg_temp.mk(${at(0, '20:30')}, 1, '${N}'); b := pg_temp.mk(${at(0, '21:00')}, NULL, '${N}'); c := pg_temp.mk(${at(0, '21:30')}, 1, '${N}'); d := pg_temp.mk(${at(0, '22:00')}, NULL, '${N}');
    PERFORM pg_temp.sent(a, ${at(0, '20:30')}, 1); PERFORM pg_temp.sent(b, ${at(0, '20:45')}, 0); PERFORM pg_temp.sent(c, ${at(0, '21:00')}, 1); PERFORM pg_temp.sent(d, ${at(0, '21:15')}, 0);
    UPDATE public.visits SET sync_state = 'confirmed' WHERE id IN (a, b, c, d);
    UPDATE public.visits SET vehicle_id = 2 WHERE id = d;
    s := (SELECT jsonb_agg(jsonb_build_array(pg_temp.place(v.id), coalesce(v.sync_state = 'pending', false)) ORDER BY v.id) FROM public.visits v WHERE v.id IN (a, b, c));
    w := '[["20:30", false], ["21:00", true], ["20:45", true]]';`],
  ['23 a finished no-truck stop holds its place in the joined line after the truck is filled in', `
    a := pg_temp.mk(${at(0, '20:30')}, NULL, '${N}'); b := pg_temp.mk(${at(0, '21:00')}, 1, '${N}');
    PERFORM pg_temp.sent(a, ${at(0, '20:30')}, 0); PERFORM pg_temp.sent(b, ${at(0, '20:45')}, 1);
    UPDATE public.visits SET visit_status = 'completed', completed_at = start_at + interval '20 minutes', vehicle_id = 1 WHERE id = a;
    s := s || to_jsonb(pg_temp.place(b)); w := '["20:45"]';`],
  // ---- found by the hard test of 2026-12-22 (2026-12-22_1700 and _1730) --------------------------------------------------------
  ['25 a task before the first visit is no stop: a no-view visit 90 minutes behind it keeps its own time', `
    a := pg_temp.mk(${at(1, '00:30')}, 1, NULL); b := pg_temp.task(0, 1380);
    s := s || jsonb_build_array(pg_temp.place(a), (SELECT count(*) FROM public.fn_task_jobber_slot(b))); w := '["own", 0]';`],
  ['26 a task has a view too: Night shift 4:45 AM in the route, All hours 1 AM not, no view 12:30 AM by the 2 hours', `
    a := pg_temp.mk(${at(0, '23:00')}, 1, '${N}'); b := pg_temp.task(1, 285); PERFORM pg_temp.vw('${H}'); c := pg_temp.task(1, 60); PERFORM pg_temp.vw(NULL); d := pg_temp.task(1, 30);
    s := jsonb_build_array(${tp('b')}, ${tp('c')}, ${tp('d')}); w := '["23:30", "own", "23:15"]';`],
  ['27 a task at the minute of an All hours visit goes with that visit, not into the route', `
    a := pg_temp.mk(${at(0, '21:00')}, 1, '${N}'); b := pg_temp.mk(${at(1, '03:00')}, 1, '${N}'); c := pg_temp.mk(${at(1, '04:30')}, 1, '${H}'); PERFORM pg_temp.vw(NULL); d := pg_temp.task(1, 270);
    s := jsonb_build_array(pg_temp.place(b), pg_temp.place(c), ${tp('d')}); w := '["21:15", "own", "own"]';`],
  ['28 Use Jobber schedule: the time a person gave it in Jobber is its own time', `
    a := pg_temp.mk(${at(0, '23:00')}, 1, '${N}'); b := pg_temp.mk(${at(1, '04:00')}, 1, '${H}'); PERFORM pg_temp.sent(b, ${at(1, '04:00')}, NULL); PERFORM pg_temp.vw(NULL);
    PERFORM public.adopt_visit_schedule_from_jobber_as('fred@ayache.com', b, ${D} + 1, ${at(1, '00:45')}, ${at(1, '01:15')}, ${D} + 1, ${at(1, '04:00')}, true);
    s := jsonb_build_array(pg_temp.place(b), ${st('b')}); w := jsonb_build_array('own', ${day(1)} || ' 00:45 all_hours');`],
  ['29 a day visit moved to 4 AM in Jobber stays at 4 AM though a route stop is at 2:30 AM', `
    a := pg_temp.mk(${at(0, '23:00')}, 1, '${N}'); c := pg_temp.mk(${at(1, '02:30')}, 1, '${N}'); b := pg_temp.mk(${at(1, '07:00')}, 1, '${H}'); PERFORM pg_temp.sent(b, ${at(1, '07:00')}, NULL); PERFORM pg_temp.vw(NULL);
    PERFORM public.adopt_visit_schedule_from_jobber(b, ${D} + 1, ${at(1, '04:00')}, ${at(1, '04:30')}, ${D} + 1, ${at(1, '07:00')}, true);
    s := jsonb_build_array(pg_temp.place(b), ${st('b')}); w := jsonb_build_array('own', ${day(1)} || ' 04:00 all_hours');`],
  ['30 an agreement moved a day in Night shift: its later 4 AM All hours visit follows and keeps All hours', `${only}
    a := pg_temp.mk(${at(0, '21:00')}, 1, '${N}'); b := pg_temp.mk(${at(7, '04:00')}, 1, '${H}'); PERFORM pg_temp.vw('${N}');
    PERFORM public.ripple_reschedule_visit(a, ${D} + 1, ${at(1, '21:00')}, ${at(1, '21:30')}, false);
    s := jsonb_build_array(${st('a')}, ${st('b')}); w := jsonb_build_array(${day(1)} || ' 21:00 night_shift', ${day(8)} || ' 04:00 all_hours');`],
  ['31 an agreement moved a day in All hours: its later 1 AM route visit follows and keeps Night shift', `${only}
    a := pg_temp.mk(${at(0, '10:00')}, 1, '${H}'); b := pg_temp.mk(${at(7, '01:00')}, 1, '${N}'); PERFORM pg_temp.vw('${H}');
    PERFORM public.ripple_reschedule_visit(a, ${D} + 1, ${at(1, '10:00')}, ${at(1, '10:30')}, false);
    s := jsonb_build_array(${st('a')}, ${st('b')}); w := jsonb_build_array(${day(1)} || ' 10:00 all_hours', ${day(8)} || ' 01:00 night_shift');`],
  ['32 a 4 AM All hours visit moved to 8 PM of the same date: the later ones stay', `${only}
    a := pg_temp.mk(${at(1, '04:00')}, 1, '${H}'); b := pg_temp.mk(${at(8, '04:00')}, 1, '${H}'); PERFORM pg_temp.vw('${H}'); ${rip(`${D} + 1`, at(1, '20:00'), at(1, '20:30'))}`],
  ['33 an 8 PM visit moved to 4 AM of the same date in All hours: the later ones stay', `${only}
    a := pg_temp.mk(${at(1, '20:00')}, 1, '${H}'); b := pg_temp.mk(${at(8, '20:00')}, 1, '${H}'); PERFORM pg_temp.vw('${H}'); ${rip(`${D} + 1`, at(1, '04:00'), at(1, '04:30'))}`],
  ['34 a move inside one night, past midnight, moves no later visit, with a time or without', `${only}
    a := pg_temp.mk(${at(0, '21:00')}, 1, '${N}'); b := pg_temp.mk(${at(8, '01:00')}, 1, '${N}'); ${later(14)} PERFORM pg_temp.vw('${N}'); ${rip(`${D} + 1`, at(1, '01:00'), at(1, '01:30'))}`],
  ['35 a move to the next night, past midnight: a later visit without a time is spaced by dates', `${only}
    a := pg_temp.mk(${at(0, '21:00')}, 1, '${N}'); ${later(7)} PERFORM pg_temp.vw('${N}');
    ${rip(`${D} + 2`, at(2, '01:00'), at(2, '01:30'))} w := jsonb_build_array(jsonb_build_array(${D} + 7, ${D} + 9));`],
  ['36 the hour the spring clock change skips keeps the view', `
    s := to_jsonb(public.fn_visit_placed_in('${N}', timestamptz '2027-03-13 02:30 America/New_York', timestamp '2027-03-14 02:30' AT TIME ZONE 'America/New_York', NULL)); w := '"${N}"';`],
  ['37 a drawer save with a new truck and a new time: Jobber got the old truck line place, so one more send is asked', `
    ${three} ${save('b', at(0, '22:00'), at(0, '22:30'), N, ", 'vehicle_id', 2")} s := ${state('b')}; w := '["19:15", "20:15", "pending"]';`],
  ['38 the same to 4 AM in All hours: right the first time, nothing more is asked', `
    ${three} ${save('b', at(1, '04:00'), at(1, '04:30'), H, ", 'vehicle_id', 2")} s := ${state('b')}; w := '["own", "04:00", "confirmed"]';`],
  ['39 a truck given to a no-truck stop in the drawer: it is sent to its place in that line', `
    a := pg_temp.mk(${at(0, '20:00')}, 1, '${N}'); c := pg_temp.mk(${at(0, '19:00')}, 2, '${N}'); b := pg_temp.mk(${at(0, '21:00')}, NULL, '${N}');
    PERFORM pg_temp.sent(a, ${at(0, '20:00')}, 1); PERFORM pg_temp.sent(b, ${at(0, '21:00')}, 0); PERFORM pg_temp.sent(c, ${at(0, '19:00')}, 2); UPDATE public.visits SET sync_state = 'confirmed' WHERE id IN (a, b, c);
    PERFORM set_config('app.suppress_jobber_push', 'off', true); PERFORM public.save_calendar_visit_drawer(b, '{"vehicle_id": 1}', NULL, false); PERFORM set_config('app.suppress_jobber_push', 'on', true);
    s := ${state('b')}; w := '["20:15", "21:00", "pending"]';`],
  ['40 a finished no-truck stop stays in its truck line when a second truck appears', `
    a := pg_temp.mk(${at(0, '20:30')}, 1, '${N}'); b := pg_temp.mk(${at(0, '21:00')}, NULL, '${N}'); c := pg_temp.mk(${at(0, '21:30')}, 1, '${N}');
    PERFORM pg_temp.sent(a, ${at(0, '20:30')}, 1); PERFORM pg_temp.sent(b, ${at(0, '20:45')}, 0); PERFORM pg_temp.sent(c, ${at(0, '21:00')}, 1); PERFORM ops.request_night_chain_push(${D}, 1);
    UPDATE public.visits SET visit_status = 'completed', completed_at = start_at + interval '20 minutes' WHERE id = b; d := pg_temp.mk(${at(0, '22:00')}, 2, '${N}');
    s := jsonb_build_array((SELECT x.chain_vehicle_id FROM sync.jobber_schedule_sent x WHERE x.entity_type = 'visit' AND x.entity_id = b), pg_temp.place(c)); w := '[1, "21:00"]';`],
  ['41 the first stop was sent while another truck had it (visit 6782, Dec 22): finishing it moves nobody', `
    a := pg_temp.mk(${at(0, '21:00')}, 1, '${N}'); b := pg_temp.mk(${at(0, '22:00')}, 1, '${N}'); c := pg_temp.mk(${at(0, '22:30')}, 1, '${N}');
    PERFORM pg_temp.sent(a, ${at(0, '21:00')}, 3); PERFORM pg_temp.sent(b, ${at(0, '21:15')}, 1); PERFORM pg_temp.sent(c, ${at(0, '21:30')}, 1); PERFORM ops.request_night_chain_push(${D}, 1);
    UPDATE public.visits SET visit_status = 'completed', completed_at = start_at + interval '20 minutes' WHERE id = a;
    s := jsonb_build_array(pg_temp.place(b), pg_temp.place(c)); w := '["21:15", "21:30"]';`],
  ['42 a stop brought from the night before does not take the route to that date', `
    a := pg_temp.mk(${at(0, '22:00')}, 1, '${N}'); b := pg_temp.mk(${at(0, '22:30')}, 1, '${N}'); c := pg_temp.mk(${at(-1, '23:30')}, 1, '${N}');
    PERFORM pg_temp.sent(a, ${at(0, '22:00')}, 1); PERFORM pg_temp.sent(b, ${at(0, '22:15')}, 1); PERFORM pg_temp.sent(c, ${at(-1, '22:15')}, 1);
    UPDATE public.visits SET visit_status = 'completed', completed_at = start_at + interval '20 minutes' WHERE id = a;
    PERFORM pg_temp.vw('${N}'); UPDATE public.visits SET visit_date = ${D}, start_at = ${at(0, '23:30')}, end_at = ${at(1, '00:00')} WHERE id = c;
    s := jsonb_build_array(${dp('b')}, ${dp('c')}); w := jsonb_build_array(${day(0)} || ' 22:15', ${day(0)} || ' 22:30');`],
  ['43 a visit deleted in Jobber (no link) is not sent again by a change in its night', `
    a := pg_temp.mk(${at(0, '22:00')}, 1, '${N}'); b := pg_temp.mk(${at(0, '23:00')}, 1, '${N}'); PERFORM pg_temp.sent(b, ${at(0, '22:15')}, 1);
    DELETE FROM public.entity_source_links WHERE entity_type = 'visit' AND entity_id = b; s := (SELECT to_jsonb(count(*)) FROM ops.fn_night_left_route(${D})); w := '0';`],
  ['44 the truck Start: a no-truck stop at 6 PM does not empty its route', `
    a := pg_temp.mk(${at(0, '21:00')}, 1, '${N}'); b := pg_temp.mk(${at(0, '23:00')}, 1, '${N}'); c := pg_temp.mk(${at(0, '18:00')}, NULL, '${N}');
    s := (SELECT jsonb_agg(z.kind || ' ' || to_char(z.slot_start AT TIME ZONE 'America/New_York', 'HH24:MI') ORDER BY z.slot_start) FROM ops.fn_night_chain(${D}, 1, '{"start_min": 1235}') z); w := '["start 17:45", "visit 18:00", "visit 18:15", "visit 18:30"]';`],
  ['45 the Start of an early All hours visit is a day Start, also when the truck has a route the evening before', `
    a := pg_temp.mk(${at(0, '21:00')}, 1, '${N}'); c := pg_temp.mk(${at(1, '04:30')}, 1, '${H}');
    s := ops.marker_shift_decide(jsonb_build_object('marker_type', 'start', 'marker_date', ${D} + 1, 'vehicle_id', 1, 'source_visit_id', c, 'eta_minutes', 40, 'minutes', 230)) -> 'shift'; w := '"day"';`],
  ['46 a 2 AM route stop is not the first visit of the day Start', `
    a := pg_temp.mk(${at(0, '23:00')}, 1, '${N}'); c := pg_temp.mk(${at(1, '02:00')}, 1, '${N}'); d := pg_temp.mk(${at(1, '08:00')}, 1, '${H}');
    s := (SELECT to_jsonb(z.id = d) FROM public.fn_marker_first_visit('day', ${D} + 1, 420, 1) z); w := 'true';`],
  ['47 the driver presses GO at 3:20 AM: a dump planned in Night shift stays in the route', `${go}
    a := pg_temp.mk(${at(0, '23:00')}, 1, '${N}'); b := pg_temp.mk(${at(1, '01:00')}, 1, '${N}'); c := pg_temp.mk(${at(1, '03:00')}, 1, '${N}'); PERFORM pg_temp.vw(NULL);
    s := (SELECT to_jsonb(z.kind) FROM public.dump_go(381, 766, 162, 9, 59, 1, 'Rolled back', false, false) z); s := jsonb_build_array(s, pg_temp.place(c), ${st('c')}); w := jsonb_build_array('claimed', '23:30', ${day(1)} || ' 03:20 night_shift');`],
  ['48 GO at 3:20 AM with no dump planned: the new one takes its place behind the last route stop', `${go}
    a := pg_temp.mk(${at(0, '23:00')}, 1, '${N}'); b := pg_temp.mk(${at(1, '01:00')}, 1, '${N}'); PERFORM pg_temp.vw(NULL); d := (SELECT max(e.id) FROM public.employees e WHERE e.id <> 59);
    SELECT z.visit_id, to_jsonb(z.kind) INTO c, s FROM public.dump_go(381, 766, 162, 9, d, 1, 'Rolled back', false, true) z;
    INSERT INTO public.entity_source_links (entity_type, entity_id, source_system, source_id, match_method) VALUES ('visit', c, 'jobber', 'check' || c, 'night_chain_check') ON CONFLICT DO NOTHING;
    s := jsonb_build_array(s, pg_temp.place(c), ${st('c')}); w := jsonb_build_array('created', '23:30', ${day(1)} || ' 03:20 night_shift');`],
  ['49 a page that names no view is told to reload before a drag past midnight, one that does is not', `
    a := pg_temp.mk(${at(0, '23:00')}, 1, '${N}'); PERFORM pg_temp.vw(NULL); s := s || jsonb_build_array(ops.fn_visit_edit_clash(a, jsonb_build_object('start_at', ${at(1, '02:30')})) -> 'reason', ops.fn_visit_edit_clash(a, jsonb_build_object('start_at', ${at(0, '22:30')})) -> 'refuse');
    PERFORM pg_temp.vw('${N}'); s := s || jsonb_build_array(ops.fn_visit_edit_clash(a, jsonb_build_object('start_at', ${at(1, '02:30')})) -> 'refuse'); w := '["old_page", false, false]';`],
  // ---- "Use Jobber's schedule" on a night visit (2026-12-22_1800) ---------------------------------------------------------------
  ['50 the button Use Jobber schedule, to 3 AM: out of the route, no warning about it later, and once finished it holds no place', `${night3}
    ${adopt('b', at(1, '03:00'), at(1, '03:30'), at(1, '01:00'))}
    s := s || jsonb_build_array(pg_temp.place(b), ${rec('b')}, pg_temp.place(c), (SELECT count(*) FROM jsonb_array_elements(public.fn_night_chain_stale_items(now() + interval '2 hours')) e WHERE (e ->> 'visit_id')::bigint = b));
    UPDATE public.visits SET visit_status = 'completed', completed_at = start_at + interval '20 minutes' WHERE id = b;
    s := s || jsonb_build_array(pg_temp.place(c)); w := '["own", "03:00 -", "22:15", 0, "22:15"]';`],
  ['51 a person gave it in Jobber its own 1 AM: the button takes it out of the route and the next stop moves up', `${night3}
    ${adopt('b', at(1, '01:00'), at(1, '01:30'), at(1, '01:00'))}
    s := s || jsonb_build_array(pg_temp.place(b), ${rec('b')}, (SELECT placed_in FROM public.visits WHERE id = b), pg_temp.place(c), (SELECT sync_state FROM public.visits WHERE id = c)); w := '["own", "01:00 -", "${H}", "22:15", "pending"]';`],
  ['52 the button on an evening visit: the time of Jobber in the Calendar, its place in the route is sent', `
    a := pg_temp.mk(${at(0, '21:00')}, 1, '${N}'); b := pg_temp.mk(${at(0, '22:00')}, 1, '${N}'); c := pg_temp.mk(${at(0, '23:00')}, 1, '${N}');
    PERFORM pg_temp.sent(a, ${at(0, '21:00')}, 1); PERFORM pg_temp.sent(b, ${at(0, '21:15')}, 1); PERFORM pg_temp.sent(c, ${at(0, '21:30')}, 1); UPDATE public.visits SET sync_state = 'confirmed' WHERE id IN (a, b, c);
    ${adopt('b', at(0, '23:30'), at(1, '00:00'), at(0, '22:00'))}
    s := s || jsonb_build_array(pg_temp.place(b), (SELECT sync_state FROM public.visits WHERE id = b), pg_temp.place(c), public.fn_schedule_is_our_stale_send(b, ${D}, ${at(0, '23:30')}, ${at(1, '00:00')}, false)); w := '["21:30", "pending", "21:15", true]';`],
  ['53 the same press twice, and a day visit: nothing is sent, the record says what Jobber has', `
    a := pg_temp.mk(${at(0, '10:00')}, 1, '${H}'); PERFORM pg_temp.sent(a, ${at(0, '10:00')}, NULL); UPDATE public.visits SET sync_state = 'confirmed' WHERE id = a;
    ${adopt('a', at(0, '11:00'), at(0, '11:30'), at(0, '10:00'))} ${adopt('a', at(0, '11:00'), at(0, '11:30'), at(0, '11:00'))}
    s := s || jsonb_build_array(${st('a')}, ${rec('a')}, (SELECT sync_state FROM public.visits WHERE id = a)); w := jsonb_build_array(${day(0)} || ' 11:00 ${H}', '11:00 -', 'confirmed');`],
  // ---- a person moves a night visit in Jobber right after our own send (2026-12-22_1915) -----------------------------------------
  ['54 moved in Jobber 40 seconds after our send: a change of its neighbour leaves it there', `${night3} ${seen('b', at(1, '01:00'), 40)} ${earlier}
    s := ${states('b, c')}; w := '["confirmed", "pending"]';`],
  ['55 seen 1 second after our send (the echo of our own write): it is sent like the others', `${night3} ${seen('b', at(0, '23:00'), 1)} ${earlier}
    s := ${states('b, c')}; w := '["pending", "pending"]';`],
  ['56 its own send is still under way: Jobber already shows the new time, and that is no move by a person', `${night3} ${seen('b', at(0, '22:45'), 180)}
    UPDATE public.visits SET start_at = ${at(0, '21:00')}, end_at = ${at(0, '21:30')} WHERE id = a; UPDATE public.visits SET sync_state = CASE WHEN id = b THEN 'pending' ELSE 'confirmed' END WHERE id IN (a, b, c); PERFORM set_config('app.night_asked', '', true);
    s := to_jsonb(ops.request_night_chain_push(${D}, 1, ARRAY[a])); w := '2';`],
  ['57 the morning list does not name the visit a person moved 40 seconds after our send', `${night3} UPDATE sync.jobber_schedule_sent SET sent_start_at = ${at(0, '22:45')}, sent_end_at = ${at(0, '23:00')} WHERE entity_type = 'visit' AND entity_id IN (b, c); ${seen('b', at(1, '01:00'), 40)}
    s := (SELECT coalesce(jsonb_agg((e ->> 'visit_id')::bigint = c), '[]') FROM jsonb_array_elements(public.fn_night_chain_stale_items(now() + interval '2 hours')) e WHERE (e ->> 'visit_id')::bigint IN (b, c)); w := '[true]';`],
  ['58 a finished visit of another truck that was never sent in a route is no second truck', `
    a := pg_temp.mk(${at(0, '20:30')}, 1, '${N}'); b := pg_temp.mk(${at(0, '21:00')}, NULL, '${N}'); c := pg_temp.mk(${at(0, '19:00')}, 2, '${N}');
    UPDATE public.visits SET visit_status = 'completed', completed_at = start_at + interval '20 minutes' WHERE id = c; s := s || to_jsonb(pg_temp.place(b)); w := '["20:45"]';`],
  ['59 moved in Jobber to the very time the Calendar has: it has its card, and the sentence says what the buttons do', `${night3} ${listed('b', at(1, '01:00'), at(0, '22:15'))}
    s := to_jsonb(replace(${card('b')}, to_char(${D} + 1, 'FMDy FMMon FMDD'), 'NEXT')); w := to_jsonb('Moved in Jobber to 1:00 AM, NEXT, the time it has in the Calendar (Jobber''s night route had it at 10:15 PM). Use Jobber''s schedule keeps it at that time, out of the night''s route. Keep Calendar''s schedule puts it back in the night''s route.'::text);`],
  ['60 moved in Jobber to another evening time: the sentence says the route is lined up again, and a new send ends the card', `${night3} ${listed('b', at(0, '20:00'), at(0, '22:15'))}
    s := jsonb_build_array(${card('b')} LIKE '%In the Calendar: 1:00 AM%takes that time in the Calendar, and Jobber lines up the night''s route again%');
    UPDATE sync.jobber_schedule_sent SET sent_at = now() + interval '2 minutes' WHERE entity_type = 'visit' AND entity_id = b; s := s || jsonb_build_array(${card('b')}); w := '[true, null]';`],
  ['61 the line In Jobber of a visit a person moved there says the time Jobber has, and the others keep what was sent', `${night3} ${seen('b', at(1, '01:00'), 40)}
    s := jsonb_build_array(${slot('a')}, ${slot('b')}, ${slot('c')}); w := jsonb_build_array(${day(0)} || ' 22:00 false', ${day(1)} || ' 01:00 true', ${day(0)} || ' 22:30 false');`],
  ['62 an older time seen before our last send says nothing: the line keeps what was sent', `${night3} ${seen('b', at(0, '23:30'), -30)}
    s := jsonb_build_array(${slot('b')}); w := jsonb_build_array(${day(0)} || ' 22:15 false');`],
  ['63 a visit with its own time (All hours, 4 AM) moved in Jobber: the line says the time Jobber has', `
    a := pg_temp.mk(${at(1, '04:00')}, 1, '${H}'); PERFORM pg_temp.sent(a, ${at(1, '04:00')}, NULL); UPDATE public.visits SET sync_state = 'confirmed' WHERE id = a;
    s := jsonb_build_array(${slot('a')}); ${seen('a', at(1, '05:00'), 90)} s := s || jsonb_build_array(${slot('a')});
    w := jsonb_build_array(${day(1)} || ' 04:00 false', ${day(1)} || ' 05:00 true');`],
  ['24 no re-pack failed during the run', `s := to_jsonb(${sends}); w := to_jsonb(0);`],
]
const sql = `BEGIN;${pre}
CREATE FUNCTION pg_temp.vw(p text) RETURNS void LANGUAGE sql AS $f$
  SELECT set_config('request.headers', jsonb_strip_nulls(jsonb_build_object('x-app-source', 'night-route-by-view-check', 'x-calendar-view', p))::text, true) $f$;
CREATE FUNCTION pg_temp.mk(p_start timestamptz, p_vehicle bigint, p_view text) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_id bigint;
BEGIN
  PERFORM pg_temp.vw(p_view);
  v_id := (public.create_calendar_visit(p_client_id => 381, p_job_id => 766, p_service_line_item_ids => array[9]::bigint[],
    p_visit_date => (p_start AT TIME ZONE 'America/New_York')::date, p_property_id => 162, p_start_at => p_start, p_end_at => p_start + interval '30 minutes',
    p_title => '[TEST] night route by view', p_notes => 'Rolled back', p_line_item_prices => '{"9":{"unit_price":0}}'::jsonb, p_team_ids => array[59]::bigint[], p_vehicle_id => p_vehicle)).id;
  UPDATE public.visits SET vehicle_id = p_vehicle WHERE id = v_id AND vehicle_id IS DISTINCT FROM p_vehicle;
  INSERT INTO public.entity_source_links (entity_type, entity_id, source_system, source_id, match_method)
  VALUES ('visit', v_id, 'jobber', encode(convert_to('gid://Jobber/Visit/925500' || v_id, 'UTF8'), 'base64'), 'night_chain_check');
  RETURN v_id;
END $f$;
CREATE FUNCTION pg_temp.task(p_off int, p_min int) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_id bigint;
BEGIN
  INSERT INTO ops.calendar_tasks (title, task_date, minutes, duration_minutes, client_id, property_id) VALUES ('[TEST] night route by view', ${D} + p_off, p_min, 15, 381, 162) RETURNING id INTO v_id;
  INSERT INTO public.entity_source_links (entity_type, entity_id, source_system, source_id, match_method)
  VALUES ('calendar_task', v_id, 'jobber', encode(convert_to('gid://Jobber/Task/925500' || v_id, 'UTF8'), 'base64'), 'night_chain_check');
  RETURN v_id;
END $f$;
CREATE FUNCTION pg_temp.place(p bigint) RETURNS text LANGUAGE sql AS $f$
  SELECT coalesce((SELECT to_char(z.slot_start AT TIME ZONE 'America/New_York', 'HH24:MI') FROM public.fn_visit_jobber_slot(p, NULL) z LIMIT 1), 'own') $f$;
CREATE FUNCTION pg_temp.sent(p bigint, p_start timestamptz, p_chain bigint) RETURNS void LANGUAGE sql AS $f$
  SELECT public.fn_record_schedule_sent('visit', p, p_start, p_start + interval '15 minutes', false, p_chain) $f$;
DO $fx$
DECLARE r jsonb := '[]'; s jsonb; w jsonb; q jsonb; ids bigint[]; v bigint; a bigint; b bigint; c bigint; d bigint;
BEGIN
  PERFORM set_config('app.suppress_jobber_push', 'on', true);
  IF EXISTS (SELECT 1 FROM public.visits x WHERE x.deleted_at IS NULL AND x.start_at IS NOT NULL AND x.visit_date BETWEEN ${D} - 1 AND ${D} + 2) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = 'RESULT "a real timed visit is on the test night"'; END IF;
  UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';
  UPDATE public.app_config SET value = '' WHERE key IN ('night_chain_from', 'night_guard_from');
${cases.map(table).join('')}${more.map(([n, b]) => wrap(n, b)).join('')}
  RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = 'RESULT ' || r::text;
END $fx$;
ROLLBACK;`
const res = await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', { method: 'POST', headers: { Authorization: `Bearer ${process.env.SUPABASE_PAT}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: sql }) })
const t = await res.text(); let m = t; try { m = JSON.parse(t).message ?? t } catch { /* plain text */ }
const k = m.indexOf('RESULT ')
if (k < 0) { console.log('UNKNOWN:', m.slice(0, 900)); process.exit(2) }
const line = m.slice(k + 7).split('\n')[0]
const out = JSON.parse(line)
if (!Array.isArray(out)) { console.log('UNKNOWN:', out); process.exit(2) }
for (const x of out) console.log(x.ok ? 'PASS' : 'FAIL', x.c, x.ok ? '' : `\n       got  ${JSON.stringify(x.got)}\n       want ${JSON.stringify(x.want)}`)
const bad = out.filter((x) => !x.ok).length
console.log(`${out.length - bad} of ${out.length} pass`)
process.exit(bad ? 1 : 0)
