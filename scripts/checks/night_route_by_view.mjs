// night_route_by_view.mjs - which stops are in a night's Jobber route (task 2026-12-22-all-hours-visits-in-night-route).
//   node --env-file=.env scripts/checks/night_route_by_view.mjs                (from Supabase/)
//   ... --with <migration.sql>   runs that file first, in the same rolled-back request
// Fred, 2026-12-22, for Diego: a visit placed after midnight in the Calendar's ALL HOURS view keeps its own day and time in Jobber; one
// placed in NIGHT SHIFT is in the route of the evening before; an evening visit is in the route whatever the view ("Keep the route"); a
// stop with no truck yet is in the line of the night's only truck ("Join the night's truck").
// Fixtures: visits and a task of test client 112-YA on Sat 2027-02-13, all rolled back (P0099), no send leaves. Exit 0 pass, 1 fail, 2 unknown.
import { readFileSync } from 'node:fs'

const i = process.argv.indexOf('--with')
const pre = i > 0 ? readFileSync(process.argv[i + 1], 'utf8').replace(/\r\n/g, '\n').split('\nBEGIN;\n')[1].replace(/\nCOMMIT;\s*$/, '\n') : ''
const D = "date '2027-02-13'"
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
  ['20 a 4:45 AM task keeps its own time, a 11:30 PM task has a place', `
    a := pg_temp.mk(${at(0, '23:00')}, 1, '${N}'); b := pg_temp.task(1, 285); c := pg_temp.task(0, 1410);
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
