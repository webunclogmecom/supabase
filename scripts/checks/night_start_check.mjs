// night_start_check.mjs - Trello #255 step 5: the night Start in the database (S8, the after-midnight first visit, added 12-01 evening) (2026-12-01_2000_night_start.sql), with the
// switch night_start_mode set to 'test' inside the run. One request, rolled back by its last statement (P0099 carries the
// results); each case in its own savepoint. Fixtures: a 112-YA visit on Sat 2027-02-13 9:20 PM on Goliath (truck 4, inactive,
// so no real visit shares its day), made with the Jobber send held back and a made-up Jobber link.
//   node --env-file=.env scripts/checks/night_start_check.mjs                   (from Supabase/)
//   ... --with docs/migrations/<file>.sql   run a migration first, in the same rolled-back request
//   ... --control                           after --with, put back the OLD Start judge: S5 must then FAIL (it flags the
//                                           night Start against the clock date's first visit with the 30-minute block)
// Exit 0 = all pass, 1 = a case failed, 2 = UNKNOWN.
import { readFileSync } from 'node:fs'
import { docPath } from '../lib/docs-root.js'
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
if (process.argv.includes('--control')) {
  const rb = readFileSync(docPath('migrations', '2026-12-01_rollback_night_start.sql'), 'utf8').replace(/\r\n/g, '\n')
  const judge = /CREATE OR REPLACE FUNCTION ops\.fn_start_judge\(\)[\s\S]*?\$function\$;\n/.exec(rb)
  if (!judge) { console.log('UNKNOWN: could not read the old judge from the rollback file'); process.exit(2) }
  pre += judge[0]
}
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`
const kase = (name, b) => `
  BEGIN
    s := NULL; w := NULL; note := NULL;
${b}
    r := r || jsonb_build_object('c', ${lit(name)}, 'ok', s IS NOT DISTINCT FROM w AND note IS NULL, 'got', to_jsonb(s), 'want', to_jsonb(w), 'note', note);
    RAISE EXCEPTION 'ncs_case_done';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'ncs_case_done' THEN r := r || jsonb_build_object('c', ${lit(name)}, 'ok', false, 'error', SQLERRM); END IF;
  END;`
// a Start through the real commit step (a made-up task, so the link row is written as the saga would)
const mkStart = (minutes, shift, gid) => `(ops.save_day_marker('create', NULL, NULL, '{}'::jsonb,
      jsonb_build_object('marker_type', 'start', 'marker_date', nd, 'minutes', ${minutes}, 'vehicle_id', T, 'employee_id', 59,
                         'source_visit_id', a, 'eta_minutes', 20, 'eta_computed_at', now(), 'shift', ${lit(shift)}),
      jsonb_build_object('gid', ${lit(gid)}, 'title', 'check'), NULL) -> 'marker' ->> 'id')::bigint`

const sql = `${pre}
CREATE FUNCTION pg_temp.ncs_mk(p_start timestamptz, p_vehicle bigint) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_id bigint;
BEGIN
  v_id := (public.create_calendar_visit(p_client_id => 381, p_job_id => 766, p_service_line_item_ids => array[9]::bigint[],
    p_visit_date => (p_start AT TIME ZONE 'America/New_York')::date, p_property_id => 162, p_start_at => p_start,
    p_end_at => p_start + interval '30 minutes', p_title => '[TEST] #255 night start check',
    p_notes => 'Rolled back by scripts/checks/night_start_check.mjs', p_line_item_prices => '{"9":{"unit_price":0}}'::jsonb,
    p_team_ids => array[59]::bigint[])).id;
  UPDATE public.visits SET vehicle_id = p_vehicle WHERE id = v_id;
  INSERT INTO public.entity_source_links (entity_type, entity_id, source_system, source_id, match_method)
  VALUES ('visit', v_id, 'jobber', encode(convert_to('gid://Jobber/Visit/925700' || v_id, 'UTF8'), 'base64'), 'night_start_check');
  RETURN v_id;
END $f$;

DO $fx$
DECLARE
  r jsonb := '[]';
  nd date := '2027-02-13';
  T bigint := 4;
  a bigint; b bigint; mk bigint; j jsonb; g record;
  s integer[]; w integer[]; note text;
BEGIN
  PERFORM set_config('app.suppress_jobber_push', 'on', true);
  PERFORM set_config('request.headers', '{"x-app-source":"night-start-check"}', true);
  IF EXISTS (SELECT 1 FROM public.visits v WHERE v.deleted_at IS NULL AND v.vehicle_id = T AND v.visit_date BETWEEN nd AND nd + 1)
     OR EXISTS (SELECT 1 FROM ops.calendar_day_markers m WHERE m.vehicle_id = T AND m.marker_date BETWEEN nd AND nd + 1) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = 'RESULT {"guard":"truck 4 has work on 2027-02-13 or 20"}';
  END IF;
  UPDATE public.app_config SET value = 'test' WHERE key = 'night_start_mode';
${kase('S1 a 112-YA night visit 9:20 PM, drive 20: a night Start at 9:00 PM (no block), from its night first visit', `
    a := pg_temp.ncs_mk(((nd) + time '21:20') AT TIME ZONE 'America/New_York', T);
    j := ops.marker_shift_decide(jsonb_build_object('marker_type', 'start', 'marker_date', nd, 'vehicle_id', T,
                                                    'source_visit_id', a, 'minutes', 1230, 'eta_minutes', 20));
    s := ARRAY[(j ->> 'shift' = 'night')::integer, (j ->> 'minutes')::integer, (j ->> 'source_visit_id' = a::text)::integer,
               ((j ->> 'shift_date')::date = nd)::integer, ((j ->> 'marker_date')::date = nd)::integer];
    w := ARRAY[1, 1260, 1, 1, 1];`)}
${kase('S2 switch off: the same Start is decided day, as today', `
    a := pg_temp.ncs_mk(((nd) + time '21:20') AT TIME ZONE 'America/New_York', T);
    UPDATE public.app_config SET value = 'off' WHERE key = 'night_start_mode';
    j := ops.marker_shift_decide(jsonb_build_object('marker_type', 'start', 'marker_date', nd, 'vehicle_id', T,
                                                    'source_visit_id', a, 'minutes', 1230, 'eta_minutes', 20));
    s := ARRAY[(j ->> 'shift' = 'day')::integer, (j ? 'minutes')::integer]; w := ARRAY[1, 0];`)}
${kase('S3 test mode: a real client night visit stays day', `
    SELECT v.id, v.vehicle_id, v.visit_date INTO g FROM public.visits v CROSS JOIN LATERAL public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh
     WHERE v.deleted_at IS NULL AND v.visit_status = 'scheduled' AND sh.is_night AND v.vehicle_id IS NOT NULL AND v.client_id <> 381 LIMIT 1;
    IF g.id IS NULL THEN note := 'NOT_RUN no real night visit';
    ELSE
      j := ops.marker_shift_decide(jsonb_build_object('marker_type', 'start', 'marker_date', g.visit_date, 'vehicle_id', g.vehicle_id,
                                                      'source_visit_id', g.id, 'minutes', 1200, 'eta_minutes', 20));
      s := ARRAY[(j ->> 'shift' = 'day')::integer];
    END IF;
    w := ARRAY[1];`)}
${kase('S4 the Calendars read shift night and block 0 for that truck-day', `
    a := pg_temp.ncs_mk(((nd) + time '21:20') AT TIME ZONE 'America/New_York', T);
    s := ARRAY(SELECT x.block_minutes FROM ops.start_first_visit(nd, T) x) || ARRAY(SELECT (x.shift = 'night')::integer FROM ops.start_first_visit(nd, T) x);
    w := ARRAY[0, 1];`)}
${kase('S5 a night Start saved: shift night, its night date, NOT flagged against the first visit of the clock date', `
    a := pg_temp.ncs_mk(((nd) + time '21:20') AT TIME ZONE 'America/New_York', T);
    mk := ${mkStart(1260, 'night', 'gid-nsc-1')};
    s := ARRAY(SELECT x FROM (SELECT (m.shift = 'night')::integer AS x, 1 o FROM ops.calendar_day_markers m WHERE m.id = mk
               UNION ALL SELECT (m.shift_date = nd)::integer, 2 FROM ops.calendar_day_markers m WHERE m.id = mk
               UNION ALL SELECT (m.stale_reason IS NULL)::integer, 3 FROM ops.calendar_day_markers m WHERE m.id = mk
               UNION ALL SELECT (m.source_visit_id = a)::integer, 4 FROM ops.calendar_day_markers m WHERE m.id = mk) y ORDER BY o);
    w := ARRAY[1, 1, 1, 1];`)}
${kase('S6 a day Start and a night Start on one truck and date; a second night Start that night is refused', `
    a := pg_temp.ncs_mk(((nd) + time '21:20') AT TIME ZONE 'America/New_York', T);
    mk := ${mkStart(1260, 'night', 'gid-nsc-2')};
    b := ${mkStart(420, 'day', 'gid-nsc-3')};
    s := ARRAY[(b IS NOT NULL)::integer];
    BEGIN
      PERFORM ${mkStart(1290, 'night', 'gid-nsc-4')};
      s := s || 0;
    EXCEPTION WHEN unique_violation THEN s := s || 1;
    END;
    w := ARRAY[1, 1];`)}
${kase('S7 the route reads the real night Start: its place first, the visit at its own time (since 2026-12-02_1300)', `
    a := pg_temp.ncs_mk(((nd) + time '21:20') AT TIME ZONE 'America/New_York', T);
    mk := ${mkStart(1260, 'night', 'gid-nsc-5')};
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';
    s := ARRAY(SELECT (extract(epoch FROM ((z.slot_start AT TIME ZONE 'America/New_York') - nd::timestamp)) / 60)::integer
                 FROM ops.fn_night_chain(nd, T, NULL) z ORDER BY (z.kind = 'start') DESC, z.stop_no)
         || ARRAY(SELECT (z.item_id = mk)::integer FROM ops.fn_night_chain(nd, T, NULL) z WHERE z.kind = 'start');
    w := ARRAY[1260, 1280, 1];   -- Start 9:00 PM, the 9:20 PM visit at 9:20 (Fred 12-02: "Visits at their own time"; was 1275)`)}
${kase('S9 #271 point 3: in Night shift (p_night) a date\'s Start reads ITS night, not a 2 AM stop of the night before; All hours keeps the clock date', `
    a := pg_temp.ncs_mk(((nd) + time '02:00') AT TIME ZONE 'America/New_York', T);
    b := pg_temp.ncs_mk(((nd) + time '21:20') AT TIME ZONE 'America/New_York', T);
    s := ARRAY[(SELECT (x.id = a)::integer FROM ops.start_first_visit(nd, T) x),
               (SELECT (x.id = b)::integer FROM ops.start_first_visit(nd, T, true) x),
               (SELECT x.block_minutes FROM ops.start_first_visit(nd, T, true) x)];
    w := ARRAY[1, 1, 0];`)}
${kase('S8 a night whose first visit is 12:20 AM, drive 30: the Start is 11:50 PM the evening before, whatever date the page sends', `
    a := pg_temp.ncs_mk(((nd + 1) + time '00:20') AT TIME ZONE 'America/New_York', T);
    s := ARRAY(SELECT x.block_minutes FROM ops.start_first_visit(nd + 1, T) x);
    FOREACH j IN ARRAY ARRAY[jsonb_build_object('marker_date', nd, 'minutes', 1430), jsonb_build_object('marker_date', nd + 1, 'minutes', 0)] LOOP
      j := ops.marker_shift_decide(j || jsonb_build_object('marker_type', 'start', 'vehicle_id', T, 'source_visit_id', a, 'eta_minutes', 30));
      s := s || ARRAY[(j ->> 'shift' = 'night')::integer, (j ->> 'minutes')::integer, ((j ->> 'marker_date')::date = nd)::integer,
                      ((j ->> 'shift_date')::date = nd)::integer, (j ->> 'source_visit_id' = a::text)::integer];
    END LOOP;
    mk := (ops.save_day_marker('create', NULL, NULL, '{}'::jsonb,
      jsonb_build_object('marker_type', 'start', 'marker_date', nd, 'minutes', 1430, 'vehicle_id', T, 'employee_id', 59,
                         'source_visit_id', a, 'eta_minutes', 30, 'eta_computed_at', now(), 'shift', 'night'),
      jsonb_build_object('gid', 'gid-nsc-8', 'title', 'check'), NULL) -> 'marker' ->> 'id')::bigint;
    s := s || ARRAY(SELECT (m.shift_date = nd AND m.shift = 'night')::integer FROM ops.calendar_day_markers m WHERE m.id = mk);
    w := ARRAY[0, 1, 1430, 1, 1, 1, 1, 1430, 1, 1, 1, 1];`)}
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
  console.log(`${notRun ? 'UNKNOWN' : c.ok ? 'PASS' : 'FAIL'}  ${c.c}${c.ok && !notRun ? '' : `  got ${JSON.stringify(c.got)} want ${JSON.stringify(c.want)}${c.note ? ' note ' + c.note : ''}${c.error ? ' error ' + c.error : ''}`}`)
}
console.log(fail ? `${fail} FAILED` : unknown ? 'NO FAILURE, but a case could not run' : `ALL ${out.cases.length} PASS`)
process.exit(fail ? 1 : unknown ? 2 : 0)
