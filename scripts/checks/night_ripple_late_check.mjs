// night_ripple_late_check.mjs - Trello #255 rule V11 and the staff route read (2026-12-02_1600_night_ripple_late_route_read.sql).
// One request, rolled back by its last statement (P0099 carries the results); each case in its own savepoint. Fixtures: 112-YA
// visits on job 766 (its frequency set to 7 days inside the request), on Goliath (truck 4).
//   node --env-file=.env scripts/checks/night_ripple_late_check.mjs                  (from Supabase/; the live bodies)
//   ... --with docs/migrations/<file>.sql   run a migration first, in the same rolled-back request; late_status of every row of
//                                           ops.v_calendar_visit is snapshotted BEFORE it and compared after (L1)
// Control: on the bodies before 1600, V1 and R1 FAIL. Exit 0 = all pass, 1 = a case failed, 2 = UNKNOWN.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { needEnv } from '../lib/need-env.mjs'
needEnv('SUPABASE_PAT')

const body = (file) => {
  const f = readFileSync(resolve(file), 'utf8').replace(/\r\n/g, '\n')
  if (!/\nBEGIN;\n/.test(f) || !/\nCOMMIT;\s*$/.test(f)) { console.log(`UNKNOWN: ${file} has no BEGIN; ... COMMIT;`); process.exit(2) }
  return f.split('\nBEGIN;\n')[1].replace(/\nCOMMIT;\s*$/, '\n')
}
let pre = ''
for (let i = 2; i < process.argv.length; i++) if (process.argv[i] === '--with') pre += body(process.argv[++i])
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`
const kase = (name, b) => `
  BEGIN
    s := NULL; w := NULL; note := NULL;
${b}
    r := r || jsonb_build_object('c', ${lit(name)}, 'ok', s IS NOT DISTINCT FROM w AND note IS NULL, 'got', to_jsonb(s), 'want', to_jsonb(w), 'note', note);
    RAISE EXCEPTION 'nrl_case_done';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'nrl_case_done' THEN r := r || jsonb_build_object('c', ${lit(name)}, 'ok', false, 'error', SQLERRM); END IF;
  END;`
const at = (day, hhmm) => `((${day}) + time '${hhmm}') AT TIME ZONE 'America/New_York'`
// other visits the dry run would move (the portal's "N more": rows of OTHER visits whose new date differs)
const others = (id, d, s, e) => `(SELECT count(*) FROM public.ripple_reschedule_visit(${id}, ${d}, ${s}, ${e}, true) x
                                  WHERE x.visit_id <> ${id} AND x.new_date IS DISTINCT FROM x.old_date)::text`

const sql = `
CREATE TEMP TABLE nrl_before AS SELECT id, late_status FROM ops.v_calendar_visit;
${pre}
CREATE FUNCTION pg_temp.nrl_mk(p_start timestamptz, p_vehicle bigint) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_id bigint;
BEGIN
  v_id := (public.create_calendar_visit(p_client_id => 381, p_job_id => 766, p_service_line_item_ids => array[9]::bigint[],
    p_visit_date => (p_start AT TIME ZONE 'America/New_York')::date, p_property_id => 162, p_start_at => p_start,
    p_end_at => p_start + interval '30 minutes', p_title => '[TEST] #255 ripple check',
    p_notes => 'Rolled back by scripts/checks/night_ripple_late_check.mjs', p_line_item_prices => '{"9":{"unit_price":0}}'::jsonb,
    p_team_ids => array[59]::bigint[])).id;
  UPDATE public.visits SET vehicle_id = p_vehicle WHERE id = v_id;
  RETURN v_id;
END $f$;

DO $fx$
DECLARE
  r jsonb := '[]';
  nd date := '2027-02-13';
  T bigint := 4;
  a bigint; b bigint; c bigint; j jsonb; n integer;
  s text[]; w text[]; note text;
BEGIN
  PERFORM set_config('app.suppress_jobber_push', 'on', true);
  PERFORM set_config('request.headers', '{"x-app-source":"night-ripple-late-check"}', true);
  -- the fixture job's own visits after the test night would join the ripple set: park them out of the way
  UPDATE public.visits SET deleted_at = now() WHERE job_id = 766 AND deleted_at IS NULL AND visit_status = 'scheduled' AND visit_date > nd - 30;
  UPDATE public.jobs SET frequency_days = 7 WHERE id = 766;
${kase('V1 plan row 23: a drag from 11:30 PM to 12:30 AM inside one night moves no later visit (one at 11:30 PM a week later, one at 12:30 AM two weeks later)', `
    a := pg_temp.nrl_mk(${at('nd', '23:30')}, T); b := pg_temp.nrl_mk(${at('nd + 7', '23:30')}, T); c := pg_temp.nrl_mk(${at('nd + 15', '00:30')}, T);
    s := ARRAY[${others('a', 'nd + 1', at('nd + 1', '00:30'), at('nd + 1', '01:00'))}]; w := ARRAY['0'];`)}
${kase('V2 plan row 24: 7:00 AM to 5:30 AM the same date, and 2:00 PM to 1:00 AM the same date, ask nothing (as before)', `
    a := pg_temp.nrl_mk(${at('nd', '07:00')}, T); b := pg_temp.nrl_mk(${at('nd + 7', '07:00')}, T);
    s := ARRAY[${others('a', 'nd', at('nd', '05:30'), at('nd', '06:00'))}];
    DELETE FROM public.visits WHERE id IN (a, b);
    a := pg_temp.nrl_mk(${at('nd', '14:00')}, T); b := pg_temp.nrl_mk(${at('nd + 7', '14:00')}, T);
    s := s || ${others('a', 'nd', at('nd', '01:00'), at('nd', '01:30'))}; w := ARRAY['0', '0'];`)}
${kase('V3 a night moved to the NEXT night still moves the agreement: the visit a week later goes one night later', `
    a := pg_temp.nrl_mk(${at('nd', '23:30')}, T); b := pg_temp.nrl_mk(${at('nd + 7', '23:30')}, T);
    s := ARRAY(SELECT x.new_date::text FROM public.ripple_reschedule_visit(a, nd + 1, ${at('nd + 1', '23:30')}, ${at('nd + 2', '00:00')}, true) x WHERE x.visit_id = b);
    w := ARRAY[(nd + 8)::text];`)}
${kase('V4 a day move is exactly as before: moved 2 days, the visit a week later lands at the new date + 7', `
    a := pg_temp.nrl_mk(${at('nd', '10:00')}, T); b := pg_temp.nrl_mk(${at('nd + 7', '10:00')}, T);
    s := ARRAY(SELECT x.new_date::text FROM public.ripple_reschedule_visit(a, nd + 2, NULL, NULL, true) x WHERE x.visit_id = b);
    w := ARRAY[(nd + 9)::text];`)}
${kase('V5 the real move inside one night: the visit goes to 12:30 AM the next date, the later visits do not move', `
    a := pg_temp.nrl_mk(${at('nd', '23:30')}, T); b := pg_temp.nrl_mk(${at('nd + 7', '23:30')}, T);
    PERFORM public.ripple_reschedule_visit(a, nd + 1, ${at('nd + 1', '00:30')}, ${at('nd + 1', '01:00')}, false);
    s := ARRAY[(SELECT visit_date::text FROM public.visits WHERE id = a), (SELECT to_char(start_at AT TIME ZONE 'America/New_York', 'HH24:MI') FROM public.visits WHERE id = a),
               (SELECT visit_date::text FROM public.visits WHERE id = b)];
    w := ARRAY[(nd + 1)::text, '00:30', (nd + 7)::text];`)}
${kase('R1 ops.night_route_slots: a chained 112-YA night gives each stop its number, its route place as sent, and chained; anon cannot run it', `
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';
    a := pg_temp.nrl_mk(${at('nd', '21:00')}, T); b := pg_temp.nrl_mk(${at('nd', '21:30')}, T);
    INSERT INTO public.entity_source_links (entity_type, entity_id, source_system, source_id, match_method)
    SELECT 'visit', x, 'jobber', encode(convert_to('gid://Jobber/Visit/926000' || x, 'UTF8'), 'base64'), 'night_ripple_late_check' FROM unnest(ARRAY[a, b]) x;
    PERFORM public.fn_record_schedule_sent('visit', b, ${at('nd', '21:15')}, ${at('nd', '21:30')}, false, T);
    j := ops.night_route_slots(nd, nd);
    s := ARRAY(SELECT concat_ws('|', e ->> 'chained', e ->> 'stop_no', e ->> 'stops', to_char((e ->> 'slot_start')::timestamptz AT TIME ZONE 'America/New_York', 'HH24:MI'))
                 FROM jsonb_array_elements(j) e WHERE (e ->> 'visit_id')::bigint IN (a, b) ORDER BY (e ->> 'visit_id')::bigint)
         || has_function_privilege('anon', 'ops.night_route_slots(date, date)', 'EXECUTE')::text
         || has_function_privilege('authenticated', 'ops.night_route_slots(date, date)', 'EXECUTE')::text;
    w := ARRAY['true|1|2', 'true|2|2|21:15', 'false', 'true'];`)}
${kase('R2 ops.night_route_slots refuses more than 46 nights and a reversed range in words', `
    s := '{}';
    BEGIN PERFORM ops.night_route_slots(nd, nd + 46); s := s || 'ran'::text; EXCEPTION WHEN invalid_parameter_value THEN s := s || 'refused'::text; END;
    BEGIN PERFORM ops.night_route_slots(nd, nd - 1); s := s || 'ran'::text; EXCEPTION WHEN invalid_parameter_value THEN s := s || 'refused'::text; END;
    w := ARRAY['refused', 'refused'];`)}
  -- L1: every row of the Calendar view, late_status before the migration (snapshot at the top) against after
  SELECT count(*) INTO n FROM ops.v_calendar_visit v JOIN nrl_before b0 ON b0.id = v.id WHERE v.late_status IS DISTINCT FROM b0.late_status;
  r := r || jsonb_build_object('c', 'L1 late_status changed on real rows (each listed: night visits after midnight, or the UTC/ET date flip after 7 PM ET)', 'ok', true, 'got', n,
    'list', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'before', b0.late_status, 'after', v.late_status, 'shift', v.shift,
                     'visit_date', v.visit_date, 'shift_date', v.shift_date)), '[]')
               FROM ops.v_calendar_visit v JOIN nrl_before b0 ON b0.id = v.id WHERE v.late_status IS DISTINCT FROM b0.late_status));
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
let fail = 0
for (const c of out.cases) {
  if (!c.ok) fail++
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.c}${c.ok ? (typeof c.got === 'number' ? ': ' + c.got : '') : `  got ${JSON.stringify(c.got)} want ${JSON.stringify(c.want)}${c.error ? ' error ' + c.error : ''}`}`)
  if (c.list && c.list.length) for (const x of c.list) console.log('      ', JSON.stringify(x))
}
console.log(fail ? `${fail} FAILED` : `ALL ${out.cases.length} PASS`)
process.exit(fail ? 1 : 0)
