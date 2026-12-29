// night_chain_slots.mjs - Trello #255 (Htly7kE8): the Jobber night route's places, the plan's unit table (section 12 of
// Building Apps/Ops Portal/docs/specs/2026-11-30-255-night-shift-view-plan.md), on the LIVE functions of
// docs/migrations/2026-12-01_1400_night_chain_foundations.sql and 2026-12-01_1500_night_chain_held_by_sent_route.sql.
//   node --env-file=.env scripts/checks/night_chain_slots.mjs                 (from Supabase/)
//   ... --with docs/migrations/<file>.sql   runs that migration first, inside the same rolled-back request (to prove a
//                                           change BEFORE applying it; the file's BEGIN and COMMIT are left out)
// Exit 0 = every case passed, 1 = a case failed, 2 = UNKNOWN (no result, a fixture night is busy, or a case could not run).
// Everything runs in ONE request whose last step raises P0099 with the results, so the whole run is rolled back; each case
// also runs in its own savepoint, so no case sees another's fixtures. Fixtures are visits of test client 112-YA (job 766,
// property 162, the same as the step 2 smoke test), created with the automatic Jobber send held back
// (app.suppress_jobber_push), given a made-up Jobber link, on Saturday night 2027-02-13 (nd) on David (truck 3), or with no
// truck; the request refuses to run if a real visit sits on that night. The switch is set to 'test' for the run.
// Places are minutes from 12:00 AM of the shift date: 1180 = 7:40 PM, 1424 = 11:44 PM, 1590 = 2:30 AM the next morning.
// Pure arithmetic cases (1 to 8, 13, 22 sweep) are also in the migration's own VERIFY; here they run on real visit rows.
// Since 2026-12-22_1500 a stop after midnight is in the route when placed in the Night shift view, so the fixtures say they were.
// Not here yet: 20 (a Start placed from its drive time: step 5), 23 to 25 (ripple and day Start: later steps).
// Since 2026-12-02_1300 (Fred, after his clicks: "Visits at their own time") the stops begin at the first stop's real time and
// the Start keeps its own minute in front (case 1 changed; 26 to 29 added). On the older body 1, 26, 27, 28 and 29 FAIL.
// Since 2026-12-07_1300 (Trello #271, Fred: a task at a visit's time is at that time in Jobber too; a task alone takes a
// 15-minute place) tasks not linked to a visit are route stops: cases T1 to T5 (on the older body T1, T2, T3, T5 FAIL; T4 is
// a guard), and case 22 lets a task share its visit's minute and nothing else.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { needEnv } from '../lib/need-env.mjs'
needEnv('SUPABASE_PAT')

const i = process.argv.indexOf('--with')
let pre = ''
if (i > 0) {
  const f = readFileSync(resolve(process.argv[i + 1]), 'utf8').replace(/\r\n/g, '\n')
  if (!/\nBEGIN;\n/.test(f) || !/\nCOMMIT;\s*$/.test(f)) { console.log('UNKNOWN: the --with file has no BEGIN; ... COMMIT;'); process.exit(2) }
  pre = f.split('\nBEGIN;\n')[1].replace(/\nCOMMIT;\s*$/, '\n')
}

const lit = (s) => `'${String(s).replace(/'/g, "''")}'`
const at = (day, hhmm) => `((${day}) + time '${hhmm}') AT TIME ZONE 'America/New_York'`
// one case: its body sets s (what came back) and w (what the plan says), or note (a failed sub-check, or 'NOT_RUN ...')
const kase = (name, body) => `
  BEGIN
    s := NULL; w := NULL; note := NULL;
${body}
    r := r || jsonb_build_object('c', ${lit(name)}, 'ok', s IS NOT DISTINCT FROM w AND note IS NULL, 'got', to_jsonb(s), 'want', to_jsonb(w), 'note', note);
    RAISE EXCEPTION 'ncs_case_done';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'ncs_case_done' THEN r := r || jsonb_build_object('c', ${lit(name)}, 'ok', false, 'error', SQLERRM); END IF;
  END;`

const sql = `${pre}
CREATE FUNCTION pg_temp.ncs_mk(p_start timestamptz, p_vehicle bigint, p_mins integer DEFAULT 30) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_id bigint;
BEGIN
  v_id := (public.create_calendar_visit(p_client_id => 381, p_job_id => 766, p_service_line_item_ids => array[9]::bigint[],
    p_visit_date => (p_start AT TIME ZONE 'America/New_York')::date, p_property_id => 162, p_start_at => p_start,
    p_end_at => p_start + make_interval(mins => p_mins), p_title => '[TEST] #255 night chain check',
    p_notes => 'Rolled back by scripts/checks/night_chain_slots.mjs', p_line_item_prices => '{"9":{"unit_price":0}}'::jsonb,
    p_team_ids => array[59]::bigint[], p_vehicle_id => p_vehicle)).id;
  UPDATE public.visits SET vehicle_id = p_vehicle WHERE id = v_id AND vehicle_id IS DISTINCT FROM p_vehicle;
  INSERT INTO public.entity_source_links (entity_type, entity_id, source_system, source_id, match_method)
  VALUES ('visit', v_id, 'jobber', encode(convert_to('gid://Jobber/Visit/925500' || v_id, 'UTF8'), 'base64'), 'night_chain_check');
  RETURN v_id;
END $f$;
CREATE FUNCTION pg_temp.ncs_slot(p_id bigint, p_asif jsonb DEFAULT NULL) RETURNS integer LANGUAGE sql AS $f$
  SELECT (extract(epoch FROM ((s.slot_start AT TIME ZONE 'America/New_York') - s.shift_date::timestamp)) / 60)::integer
  FROM public.fn_visit_jobber_slot(p_id, p_asif) s $f$;
CREATE FUNCTION pg_temp.ncs_start(p_asif jsonb) RETURNS integer LANGUAGE sql AS $f$
  SELECT (extract(epoch FROM ((z.slot_start AT TIME ZONE 'America/New_York') - date '2027-02-13'::timestamp)) / 60)::integer
  FROM ops.fn_night_chain(date '2027-02-13', 3, p_asif) z WHERE z.kind = 'start' $f$;
CREATE FUNCTION pg_temp.ncs_sent(p_id bigint, p_day date, p_min integer, p_chain bigint) RETURNS void LANGUAGE sql AS $f$
  SELECT public.fn_record_schedule_sent('visit', p_id, (p_day + make_interval(mins => p_min)) AT TIME ZONE 'America/New_York',
    (p_day + make_interval(mins => p_min + 15)) AT TIME ZONE 'America/New_York', false, p_chain) $f$;
-- #271: a test task of 112-YA (property 162 unless given), linked to Jobber by a made-up id, optionally given a person
CREATE FUNCTION pg_temp.ncs_task(p_day date, p_min integer, p_property bigint DEFAULT 162, p_emp bigint DEFAULT NULL) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_id bigint;
BEGIN
  INSERT INTO ops.calendar_tasks (title, instructions, task_date, minutes, duration_minutes, client_id, property_id)
  VALUES ('[TEST] #271 night task check', 'Rolled back by scripts/checks/night_chain_slots.mjs', p_day, p_min, 15, 381, p_property)
  RETURNING id INTO v_id;
  IF p_emp IS NOT NULL THEN INSERT INTO ops.calendar_task_assignees (task_id, employee_id) VALUES (v_id, p_emp); END IF;
  INSERT INTO public.entity_source_links (entity_type, entity_id, source_system, source_id, match_method)
  VALUES ('calendar_task', v_id, 'jobber', encode(convert_to('gid://Jobber/Task/925500' || v_id, 'UTF8'), 'base64'), 'night_chain_check');
  RETURN v_id;
END $f$;
CREATE FUNCTION pg_temp.ncs_tslot(p_id bigint) RETURNS integer LANGUAGE sql AS $f$
  SELECT (extract(epoch FROM ((z.slot_start AT TIME ZONE 'America/New_York') - date '2027-02-13'::timestamp)) / 60)::integer
  FROM ops.fn_night_chain(date '2027-02-13', 3, NULL) z WHERE z.kind = 'task' AND z.item_id = p_id $f$;
CREATE FUNCTION pg_temp.ncs_done(p_id bigint, p_day date, p_min integer, p_chain bigint) RETURNS void LANGUAGE sql AS $f$
  UPDATE public.visits SET visit_status = 'completed', completed_at = start_at + interval '25 minutes' WHERE id = p_id;
  SELECT pg_temp.ncs_sent(p_id, p_day, p_min, p_chain) $f$;

DO $fx$
DECLARE
  r jsonb := '[]';
  nd date := '2027-02-13';
  T bigint := 3;
  a bigint; b bigint; c bigint; d bigint; e bigint; x bigint;
  q jsonb;
  s integer[]; w integer[]; note text;
  st integer[];
  g record; chains integer; bad integer;
BEGIN
  PERFORM set_config('app.suppress_jobber_push', 'on', true);
  PERFORM set_config('request.headers', '{"x-app-source":"night-chain-slots-check","x-calendar-view":"night_shift"}', true);
  IF EXISTS (SELECT 1 FROM public.visits v, LATERAL public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh
             WHERE v.deleted_at IS NULL AND v.visit_date BETWEEN nd - 1 AND nd + 2 AND sh.is_night AND sh.shift_date IN (nd, nd + 1)) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = 'RESULT {"guard":"a real visit is on the nights of 2027-02-13 or 2027-02-14"}';
  END IF;
  UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';
  UPDATE public.app_config SET value = '' WHERE key IN ('night_chain_from', 'night_guard_from');
${kase('1 Fred example: Start 7:40 PM, visits from 8:00 PM', `
    a := pg_temp.ncs_mk(${at('nd', '20:00')}, T); b := pg_temp.ncs_mk(${at('nd', '21:00')}, T);
    c := pg_temp.ncs_mk(${at('nd', '22:00')}, T); d := pg_temp.ncs_mk(${at('nd', '23:00')}, T);
    q := '{"start_min":1180}';
    s := ARRAY[pg_temp.ncs_start(q), pg_temp.ncs_slot(a, q), pg_temp.ncs_slot(b, q), pg_temp.ncs_slot(c, q), pg_temp.ncs_slot(d, q)];
    w := ARRAY[1180, 1200, 1215, 1230, 1245];   -- since 2026-12-02: the stops from 8:00 PM, the Start at 7:40 PM`)}
${kase('26 Fred 12-02 clicks: Start 8:32 PM, stops 9:00 / 9:30 / 10:00 PM: the stops at 9:00, 9:15, 9:30, the Start at 8:32', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, T); b := pg_temp.ncs_mk(${at('nd', '21:30')}, T); c := pg_temp.ncs_mk(${at('nd', '22:00')}, T);
    q := '{"start_min":1232}';
    s := ARRAY[pg_temp.ncs_start(q), pg_temp.ncs_slot(a, q), pg_temp.ncs_slot(b, q), pg_temp.ncs_slot(c, q)]; w := ARRAY[1232, 1260, 1275, 1290];`)}
${kase('27 a drive under 15 minutes: Start 8:50 PM, stop 9:00 PM: the Start ends by the stop, at 8:45', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, T);
    q := '{"start_min":1250}';
    s := ARRAY[pg_temp.ncs_start(q), pg_temp.ncs_slot(a, q)]; w := ARRAY[1245, 1260];`)}
${kase('28 a Start before 6 PM is a route: Start 5:40 PM, stop 6:10 PM', `
    a := pg_temp.ncs_mk(${at('nd', '18:10')}, T);
    q := '{"start_min":1060}';
    s := ARRAY[pg_temp.ncs_start(q), pg_temp.ncs_slot(a, q)]; w := ARRAY[1060, 1090];`)}
${kase('29 Start sent 8:32 and stop A finished: B and C keep the places they were sent (9:15, 9:30), not pulled onto the Start', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, T); b := pg_temp.ncs_mk(${at('nd', '21:30')}, T); c := pg_temp.ncs_mk(${at('nd', '22:00')}, T);
    PERFORM pg_temp.ncs_sent(b, nd, 1275, T); PERFORM pg_temp.ncs_sent(c, nd, 1290, T); PERFORM pg_temp.ncs_done(a, nd, 1260, T);
    q := '{"start_min":1232,"start_sent_min":1232}';
    s := ARRAY[pg_temp.ncs_slot(b, q), pg_temp.ncs_slot(c, q)]; w := ARRAY[1275, 1290];`)}
${kase('T1 #271 a task at the same time as a visit of its site shares that visit\'s place; the next stop is not pushed', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, T); x := pg_temp.ncs_task(nd, 1260); b := pg_temp.ncs_mk(${at('nd', '21:30')}, T);
    s := ARRAY[pg_temp.ncs_slot(a), pg_temp.ncs_tslot(x), pg_temp.ncs_slot(b)]; w := ARRAY[1260, 1260, 1275];`)}
${kase('T2 #271 a task alone at 9:30 PM takes a 15-minute place after the 9:00 PM visit; later stops move', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, T); x := pg_temp.ncs_task(nd, 1290); b := pg_temp.ncs_mk(${at('nd', '22:00')}, T);
    s := ARRAY[pg_temp.ncs_slot(a), pg_temp.ncs_tslot(x), pg_temp.ncs_slot(b),
               (SELECT (extract(epoch FROM ((t.slot_start AT TIME ZONE 'America/New_York') - t.shift_date::timestamp)) / 60)::integer
                  FROM public.fn_task_jobber_slot(x) t),
               public.fn_task_jobber_time_is_ours(x, nd, 1275)::integer, public.fn_task_jobber_time_is_ours(x, nd, 1290)::integer];
    w := ARRAY[1260, 1275, 1290, 1275, 1, 0];   -- the poll keeps Jobber's 9:15 (ours) and would adopt 9:30 (a person's)`)}
${kase('T3 #271 a task with no site joins the truck of its person\'s visit; with no person and no site it keeps its own time', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, T); x := pg_temp.ncs_task(nd, 1290, NULL, 59); e := pg_temp.ncs_task(nd, 1320, NULL);
    s := ARRAY[pg_temp.ncs_tslot(x), (SELECT count(*)::integer FROM public.fn_task_jobber_slot(e)),
               (SELECT count(*)::integer FROM ops.fn_night_chain(nd, T, NULL) z WHERE z.kind = 'task')];
    w := ARRAY[1275, 0, 1];`)}
${kase('T4 #271 a task linked to a visit is not a route stop (it follows its visit); the next stop is not pushed', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, T); x := pg_temp.ncs_task(nd, 1290); b := pg_temp.ncs_mk(${at('nd', '22:00')}, T);
    UPDATE ops.calendar_tasks SET visit_id = a WHERE id = x;
    s := ARRAY[pg_temp.ncs_slot(b), (SELECT count(*)::integer FROM ops.fn_night_chain(nd, T, NULL) z WHERE z.kind = 'task')];
    w := ARRAY[1275, 0];`)}
${kase('T7 #271 Fred "Own time, in front": a task before the first visit is no stop and never pulls the visits earlier', `
    x := pg_temp.ncs_task(nd, 1245); a := pg_temp.ncs_mk(${at('nd', '22:00')}, T); e := pg_temp.ncs_task(nd, 1320);
    s := ARRAY[pg_temp.ncs_tslot(x), (SELECT count(*)::integer FROM public.fn_task_jobber_slot(x)), pg_temp.ncs_slot(a), pg_temp.ncs_tslot(e)];
    w := ARRAY[NULL, 0, 1320, 1320];`)}
${kase('T5 #271 a done task keeps the place it was sent (9:00 PM) and the visit still to do goes after it', `
    d := pg_temp.ncs_mk(${at('nd', '20:45')}, T); x := pg_temp.ncs_task(nd, 1260); a := pg_temp.ncs_mk(${at('nd', '21:30')}, T);
    UPDATE ops.calendar_tasks SET is_complete = true, completed_at = ${at('nd', '21:10')}, completed_source = 'jobber' WHERE id = x;
    PERFORM public.fn_record_schedule_sent('calendar_task', x, ${at('nd', '21:00')}, ${at('nd', '21:15')}, false, T);
    s := ARRAY[pg_temp.ncs_tslot(x), (pg_temp.ncs_slot(a) > 1260)::integer,
               public.fn_task_jobber_time_is_ours(x, nd, 1260)::integer, public.fn_task_jobber_time_is_ours(x, nd, 1261)::integer];
    w := ARRAY[1260, 1, 1, 0];   -- what was last sent counts as ours`)}
${kase('T6 #271 a task sent at its place but with no route truck: its record is given the truck, nothing is sent (2026-12-22_1730)', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, T); x := pg_temp.ncs_task(nd, 1290);
    PERFORM pg_temp.ncs_sent(a, nd, 1260, T);
    PERFORM public.fn_record_schedule_sent('calendar_task', x, ${at('nd', '21:15')}, ${at('nd', '21:30')}, false, NULL);
    s := ARRAY[ops.request_night_chain_push(nd, T, '{}', false)];
    s := s || (SELECT (z.chain_vehicle_id = T)::integer FROM sync.jobber_schedule_sent z WHERE z.entity_type = 'calendar_task' AND z.entity_id = x); w := ARRAY[0, 1];`)}
${kase('T8 #271 (1400) a new task is re-packed at commit, once its Jobber link exists; removing it re-packs with no error', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, T); e := (SELECT coalesce(max(id), 0) FROM public.sync_log);
    x := pg_temp.ncs_task(nd, 1290);
    SET CONSTRAINTS ops.trg_zz_task_night_chain_ins IMMEDIATE;   -- fires the deferred trigger now, as COMMIT would
    SET CONSTRAINTS ops.trg_zz_task_night_chain_ins DEFERRED;
    s := ARRAY[(SELECT count(*)::integer FROM public.sync_log WHERE id > e AND sync_source = 'night_chain_repack' AND details -> 'tasks' @> jsonb_build_array(x))];
    DELETE FROM ops.calendar_tasks WHERE id = x;
    s := s || (SELECT count(*)::integer FROM public.sync_log WHERE id > e AND sync_source = 'night_chain_repack' AND status = 'error');
    w := ARRAY[1, 0];`)}
${kase('2 no Start, 3 visits from 8:30 PM', `
    a := pg_temp.ncs_mk(${at('nd', '20:30')}, T); b := pg_temp.ncs_mk(${at('nd', '21:30')}, T); c := pg_temp.ncs_mk(${at('nd', '22:30')}, T);
    s := ARRAY[pg_temp.ncs_slot(a), pg_temp.ncs_slot(b), pg_temp.ncs_slot(c)];
    w := ARRAY[1230, 1245, 1260];`)}
${kase('3 lone 2:30 AM, Start 2:10 AM', `
    a := pg_temp.ncs_mk(${at('nd + 1', '02:30')}, T);
    s := ARRAY[pg_temp.ncs_slot(a, '{"start_min":1570}')]; w := ARRAY[1424];`)}
${kase('4 lone 2:30 AM, no Start', `
    a := pg_temp.ncs_mk(${at('nd + 1', '02:30')}, T);
    s := ARRAY[pg_temp.ncs_slot(a)]; w := ARRAY[1424];`)}
${kase('9 two visits at the same minute: lower id first', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, T); b := pg_temp.ncs_mk(${at('nd', '21:00')}, T);
    IF NOT a < b THEN note := 'fixture ids not increasing'; END IF;
    s := ARRAY[pg_temp.ncs_slot(a), pg_temp.ncs_slot(b), (SELECT stop_no FROM public.fn_visit_jobber_slot(a))];
    w := ARRAY[1260, 1275, 1];`)}
${kase('10 Example 5: A and C finished, E added', `
    a := pg_temp.ncs_mk(${at('nd', '20:00')}, T); b := pg_temp.ncs_mk(${at('nd', '20:15')}, T); c := pg_temp.ncs_mk(${at('nd', '20:30')}, T);
    d := pg_temp.ncs_mk(${at('nd', '21:00')}, T); e := pg_temp.ncs_mk(${at('nd', '20:45')}, T);
    PERFORM pg_temp.ncs_done(a, nd, 1200, T); PERFORM pg_temp.ncs_done(c, nd, 1230, T);
    s := ARRAY[pg_temp.ncs_slot(b), pg_temp.ncs_slot(e), pg_temp.ncs_slot(d)];
    w := ARRAY[1215, 1245, 1260];`)}
${kase('11 Example 8: slid route, Start and stop 1 held, one stop added', `
    a := pg_temp.ncs_mk(${at('nd', '23:15')}, T);
    PERFORM pg_temp.ncs_done(a, nd, 1304, T);
    st := '{}';
    FOR k IN 0..7 LOOP st := st || pg_temp.ncs_mk(${at('nd', '23:20')} + make_interval(mins => 5 * k), T)::integer; END LOOP;
    x := pg_temp.ncs_mk(${at('nd', '23:58')}, T);
    q := '{"start_min":1375,"start_sent_min":1289}';
    s := ARRAY(SELECT pg_temp.ncs_slot(id, q) FROM unnest(st || x::integer) WITH ORDINALITY AS u(id, o) ORDER BY o);
    w := ARRAY[1274, 1319, 1334, 1349, 1364, 1379, 1394, 1409, 1424];`)}
${kase('12 first stop finished before the Start minute: nothing moves', `
    a := pg_temp.ncs_mk(${at('nd', '20:00')}, T); b := pg_temp.ncs_mk(${at('nd', '20:30')}, T); c := pg_temp.ncs_mk(${at('nd', '21:00')}, T);
    PERFORM pg_temp.ncs_sent(b, nd, 1210, T); PERFORM pg_temp.ncs_sent(c, nd, 1225, T);
    PERFORM pg_temp.ncs_done(a, nd, 1195, T);
    q := '{"start_min":1180,"start_sent_min":1180}';
    s := ARRAY[pg_temp.ncs_slot(b, q), pg_temp.ncs_slot(c, q)]; w := ARRAY[1210, 1225];`)}
${kase('13 A 11:30 PM, B 1:00 AM, C 2:30 AM; A dragged to 12:15 AM; A skipped', `
    a := pg_temp.ncs_mk(${at('nd', '23:30')}, T); b := pg_temp.ncs_mk(${at('nd + 1', '01:00')}, T); c := pg_temp.ncs_mk(${at('nd + 1', '02:30')}, T);
    s := ARRAY[pg_temp.ncs_slot(a), pg_temp.ncs_slot(b), pg_temp.ncs_slot(c)];
    q := jsonb_build_object('visit', jsonb_build_object('id', a, 'start_at', ${at('nd + 1', '00:15')}, 'placed_in', 'night_shift'));
    s := s || ARRAY[pg_temp.ncs_slot(a, q), pg_temp.ncs_slot(b, q), pg_temp.ncs_slot(c, q)];
    UPDATE public.visits SET visit_status = 'skipped', skip_reason = 'night chain check' WHERE id = a;
    s := s || ARRAY[pg_temp.ncs_slot(a), pg_temp.ncs_slot(b), pg_temp.ncs_slot(c)];
    IF (SELECT DISTINCT s2.shift_date FROM public.fn_visit_jobber_slot(c) s2) IS DISTINCT FROM nd THEN note := 'C not on Feb 13'; END IF;
    w := ARRAY[1394, 1409, 1424, 1394, 1409, 1424, NULL, 1409, 1424];`)}
${kase('14 skipped visit leaves; later stops close up', `
    a := pg_temp.ncs_mk(${at('nd', '20:00')}, T); b := pg_temp.ncs_mk(${at('nd', '20:30')}, T); c := pg_temp.ncs_mk(${at('nd', '21:00')}, T);
    UPDATE public.visits SET visit_status = 'skipped', skip_reason = 'night chain check' WHERE id = b;
    s := ARRAY[pg_temp.ncs_slot(a), pg_temp.ncs_slot(b), pg_temp.ncs_slot(c)]; w := ARRAY[1200, NULL, 1215];`)}
${kase('15 a finished stop changes truck: no stop still to do moves', `
    a := pg_temp.ncs_mk(${at('nd', '20:00')}, T); b := pg_temp.ncs_mk(${at('nd', '20:30')}, T); c := pg_temp.ncs_mk(${at('nd', '21:00')}, T);
    PERFORM pg_temp.ncs_sent(b, nd, 1215, T); PERFORM pg_temp.ncs_sent(c, nd, 1230, T);
    PERFORM pg_temp.ncs_done(a, nd, 1200, T);
    UPDATE public.visits SET vehicle_id = 2 WHERE id = a;
    s := ARRAY[pg_temp.ncs_slot(b), pg_temp.ncs_slot(c), (SELECT count(*)::integer FROM ops.fn_night_chain(nd, 2, NULL))];
    w := ARRAY[1215, 1230, 0];`)}
${kase('16 three night visits with no truck', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, NULL); b := pg_temp.ncs_mk(${at('nd', '21:30')}, NULL); c := pg_temp.ncs_mk(${at('nd + 1', '01:00')}, NULL);
    IF (SELECT count(*) FROM public.visits WHERE id IN (a, b, c) AND vehicle_id IS NULL) <> 3 THEN note := 'fixture has a truck'; END IF;
    s := ARRAY[pg_temp.ncs_slot(a), pg_temp.ncs_slot(b), pg_temp.ncs_slot(c),
               (SELECT chain_vehicle_id::integer FROM public.fn_visit_jobber_slot(a))];
    w := ARRAY[1260, 1275, 1290, 0];`)}
${kase('17 not in a route: Anytime, day visit, Jobber-born, not linked', `
    a := pg_temp.ncs_mk(${at('nd', '00:00')}, T, 1439);
    b := pg_temp.ncs_mk(${at('nd', '14:00')}, T);
    c := pg_temp.ncs_mk(${at('nd', '21:00')}, T); UPDATE public.visits SET source = 'jobber' WHERE id = c;
    d := pg_temp.ncs_mk(${at('nd', '22:00')}, T); DELETE FROM public.entity_source_links WHERE entity_type = 'visit' AND entity_id = d AND match_method = 'night_chain_check';
    e := pg_temp.ncs_mk(${at('nd', '23:00')}, T);
    s := ARRAY[pg_temp.ncs_slot(a), pg_temp.ncs_slot(b), pg_temp.ncs_slot(c), pg_temp.ncs_slot(d), pg_temp.ncs_slot(e)];
    w := ARRAY[NULL, NULL, NULL, NULL, 1380];`)}
${kase('18 starts at 5:59 PM / 6:00 PM / 5:59 AM / 6:00 AM', `
    a := pg_temp.ncs_mk(${at('nd', '17:59')}, T); b := pg_temp.ncs_mk(${at('nd', '18:00')}, T);
    c := pg_temp.ncs_mk(${at('nd + 1', '05:59')}, T); d := pg_temp.ncs_mk(${at('nd + 1', '06:00')}, T);
    s := ARRAY[pg_temp.ncs_slot(a), pg_temp.ncs_slot(b), pg_temp.ncs_slot(c), pg_temp.ncs_slot(d)];
    w := ARRAY[NULL, 1080, 1095, NULL];`)}
${kase('19 fall-back morning 2027-11-07: both 1:30 AM instants and 5:30 AM belong to Nov 6', `
    a := pg_temp.ncs_mk('2027-11-07 01:30-04', T); b := pg_temp.ncs_mk('2027-11-07 01:30-05', T); c := pg_temp.ncs_mk('2027-11-07 05:30-05', T);
    s := ARRAY[pg_temp.ncs_slot(a), pg_temp.ncs_slot(b), pg_temp.ncs_slot(c)];
    IF (SELECT max(s2.shift_date) FROM public.fn_visit_jobber_slot(c) s2) IS DISTINCT FROM '2027-11-06'::date THEN note := 'not the night of Nov 6'; END IF;
    w := ARRAY[1394, 1409, 1424];`)}
${kase('21 no place: switch off; night over; before the cutoff; test mode with a real client', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, T);
    s := ARRAY[pg_temp.ncs_slot(a)];
    UPDATE public.app_config SET value = 'off' WHERE key = 'night_chain_mode';
    s := s || pg_temp.ncs_slot(a);
    s := s || (SELECT count(*)::integer FROM public.visits v, LATERAL public.fn_visit_jobber_slot(v.id) z
               WHERE v.deleted_at IS NULL AND v.visit_status = 'scheduled' AND v.start_at > now() AND v.start_at < now() + interval '30 days');
    UPDATE public.app_config SET value = 'on' WHERE key = 'night_chain_mode';
    UPDATE public.app_config SET value = (nd + 1)::text WHERE key = 'night_chain_from';
    s := s || pg_temp.ncs_slot(a);
    UPDATE public.app_config SET value = nd::text WHERE key = 'night_chain_from';
    s := s || pg_temp.ncs_slot(a);
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';
    UPDATE public.visits SET start_at = '2026-11-20 21:00-05', end_at = '2026-11-20 21:30-05' WHERE id = a;
    s := s || pg_temp.ncs_slot(a);
    SELECT v.vehicle_id, sh.shift_date,
           (SELECT max(v2.start_at) FROM public.visits v2, LATERAL public.fn_visit_shift(v2.visit_date, v2.start_at, v2.end_at) s2
             WHERE v2.deleted_at IS NULL AND v2.vehicle_id = v.vehicle_id AND s2.is_night AND s2.shift_date = sh.shift_date) AS last_at
      INTO g FROM public.visits v JOIN public.clients cl ON cl.id = v.client_id,
      LATERAL public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh
    WHERE v.deleted_at IS NULL AND v.visit_status = 'scheduled' AND sh.is_night AND v.start_at > now()
      AND v.source IN ('visit-calendar', 'supabase_cron') AND cl.client_code <> '112-YA'
      AND EXISTS (SELECT 1 FROM public.entity_source_links l WHERE l.entity_type = 'visit' AND l.source_system = 'jobber' AND l.entity_id = v.id)
    ORDER BY v.start_at LIMIT 1;
    IF g IS NULL THEN note := 'NOT_RUN no real linked night visit ahead';
    ELSE
      -- after the route's last real stop: at 6:01 PM it pushed a real 9:35 PM Start before 6 PM ("not a route", case 28's
      -- rule), so the cell failed on 2026-12-07 with nothing wrong
      b := pg_temp.ncs_mk(g.last_at + interval '1 minute', g.vehicle_id);
      s := s || pg_temp.ncs_slot(b);
      UPDATE public.app_config SET value = 'on' WHERE key = 'night_chain_mode';
      UPDATE public.app_config SET value = '' WHERE key = 'night_chain_from';
      s := s || (pg_temp.ncs_slot(b) IS NOT NULL)::integer;
    END IF;
    w := ARRAY[1260, NULL, 0, NULL, 1260, NULL, NULL, 1];`)}
${kase('22 every real route next 60 days, switch on: start before end, increasing, no shared minute, 6:00 PM to 11:59 PM', `
    UPDATE public.app_config SET value = 'on' WHERE key = 'night_chain_mode';
    chains := 0; bad := 0;
    FOR g IN SELECT DISTINCT sh.shift_date, v.vehicle_id FROM public.visits v, LATERAL public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh
             WHERE v.deleted_at IS NULL AND v.visit_status IN ('scheduled', 'completed') AND sh.is_night
               AND v.start_at > now() - interval '1 day' AND v.start_at < now() + interval '60 days' LOOP
      IF EXISTS (SELECT 1 FROM ops.fn_night_chain(g.shift_date, g.vehicle_id, NULL)) THEN
        chains := chains + 1;
        IF EXISTS (SELECT 1 FROM ops.fn_night_chain(g.shift_date, g.vehicle_id, NULL) z WHERE z.slot_start IS NOT NULL AND z.slot_end <= z.slot_start)
           -- #271 (Fred, 2026-12-07): a task at the same time as a visit shares that visit's place, so it is left out of
           -- "increasing" and "no shared minute"; a task sharing only another task's minute still fails
           OR EXISTS (WITH c AS MATERIALIZED (SELECT * FROM ops.fn_night_chain(g.shift_date, g.vehicle_id, NULL)),
                           o AS (SELECT c.* FROM c WHERE NOT (c.kind = 'task' AND EXISTS (SELECT 1 FROM c v WHERE v.kind = 'visit' AND v.slot_start = c.slot_start)))
                      SELECT 1 FROM (SELECT o.slot_start, lag(o.slot_start) OVER (ORDER BY (o.kind = 'start') DESC, o.stop_no) AS prev
                                       FROM o WHERE o.pending) y WHERE y.prev >= y.slot_start)
           OR (WITH c AS MATERIALIZED (SELECT * FROM ops.fn_night_chain(g.shift_date, g.vehicle_id, NULL)),
                    o AS (SELECT c.* FROM c WHERE NOT (c.kind = 'task' AND EXISTS (SELECT 1 FROM c v WHERE v.kind = 'visit' AND v.slot_start = c.slot_start)))
               SELECT count(o.slot_start) <> count(DISTINCT o.slot_start) FROM o)
           OR EXISTS (SELECT 1 FROM ops.fn_night_chain(g.shift_date, g.vehicle_id, NULL) z WHERE z.pending
                        -- a Start may sit before 6 PM at its own real minute since 2026-12-02 (case 28); a stop may not
                        AND ((z.kind <> 'start' AND z.slot_start < (g.shift_date + time '18:00') AT TIME ZONE 'America/New_York')
                          OR z.slot_end > (g.shift_date + time '23:59') AT TIME ZONE 'America/New_York')) THEN
          bad := bad + 1;
        END IF;
      END IF;
    END LOOP;
    IF chains = 0 THEN note := 'NOT_RUN no real route in the next 60 days'; END IF;
    s := ARRAY[bad]; w := ARRAY[0];
    r := r || jsonb_build_object('c', '22 routes checked', 'ok', true, 'got', chains);`)}
  RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = 'RESULT ' || jsonb_build_object('cases', r)::text;
END $fx$;
`

const res = await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', {
  method: 'POST', headers: { Authorization: `Bearer ${process.env.SUPABASE_PAT}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: sql }),
})
const text = await res.text()
let msg = ''
try { msg = JSON.parse(text).message ?? '' } catch { /* not JSON: reported below */ }
const m = /RESULT (\{.*\})/s.exec(msg)
if (!m) { console.log('UNKNOWN: no result came back:', (msg || text).slice(0, 600)); process.exit(2) }
const out = JSON.parse(m[1])
if (out.guard) { console.log('UNKNOWN:', out.guard); process.exit(2) }
let fail = 0, unknown = 0
for (const c of out.cases) {
  const notRun = typeof c.note === 'string' && c.note.startsWith('NOT_RUN')
  if (notRun) unknown++; else if (!c.ok) fail++
  console.log(`${notRun ? 'UNKNOWN' : c.ok ? 'PASS' : 'FAIL'}  ${c.c}${c.ok && !notRun ? '' : `  got ${JSON.stringify(c.got)} want ${JSON.stringify(c.want)}${c.note ? ' note ' + c.note : ''}${c.error ? ' error ' + c.error : ''}`}${c.c.startsWith('22 routes') ? ' ' + c.got : ''}`)
}
console.log(fail ? `${fail} FAILED` : unknown ? 'NO FAILURE, but a case could not run' : `ALL ${out.cases.length} PASS`)
process.exit(fail ? 1 : unknown ? 2 : 0)
