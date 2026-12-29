// night_sweep_check.mjs - Trello #255 step 7: ops.night_chain_sweep, the go-live sweep and the kill switch
// (docs/migrations/2026-12-02_1400_night_chain_sweep.sql). One request, rolled back by its last statement (P0099 carries the
// results); each case in its own savepoint; the pushes are read from pg_net's queue inside the transaction, so nothing is sent.
// Fixtures: 112-YA visits on Sat 2027-02-13 night on Goliath (truck 4, inactive), with a made-up Jobber link and a sent record
// at their real time (as every night visit is today).
//   node --env-file=.env scripts/checks/night_sweep_check.mjs                   (from Supabase/)
//   ... --with docs/migrations/<file>.sql   run a migration first, in the same rolled-back request
// Exit 0 = all pass, 1 = a case failed, 2 = UNKNOWN.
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
    RAISE EXCEPTION 'nsw_case_done';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'nsw_case_done' THEN r := r || jsonb_build_object('c', ${lit(name)}, 'ok', false, 'error', SQLERRM); END IF;
  END;`
const at = (hhmm) => `((nd) + time '${hhmm}') AT TIME ZONE 'America/New_York'`
const abc = `
    a := pg_temp.nsw_mk(${at('21:00')}, T); b := pg_temp.nsw_mk(${at('21:30')}, T); c := pg_temp.nsw_mk(${at('22:00')}, T);`
const visitPushes = `ARRAY(SELECT (convert_from(q.body, 'UTF8')::jsonb ->> 'visit_id')::bigint FROM net.http_request_queue q
                      WHERE q.id > q0 AND q.url LIKE '%/jobber-push-visit' ORDER BY 1)`
const ours = (key) => `(SELECT (e ->> '${key}')::bigint FROM jsonb_array_elements(j -> 'groups') e
                       WHERE (e ->> 'shift_date')::date = nd AND (e ->> 'vehicle_id')::bigint = T)`

// 2026-12-22: one frozen moment (other people's requests land in the same queue), and the kill switch counts only its own stops
// (since the route is on, it puts tonight's real visits back too).
const sql = `BEGIN ISOLATION LEVEL REPEATABLE READ;
${pre}
CREATE FUNCTION pg_temp.nsw_mk(p_start timestamptz, p_vehicle bigint) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_id bigint;
BEGIN
  v_id := (public.create_calendar_visit(p_client_id => 381, p_job_id => 766, p_service_line_item_ids => array[9]::bigint[],
    p_visit_date => (p_start AT TIME ZONE 'America/New_York')::date, p_property_id => 162, p_start_at => p_start,
    p_end_at => p_start + interval '30 minutes', p_title => '[TEST] #255 night sweep check',
    p_notes => 'Rolled back by scripts/checks/night_sweep_check.mjs', p_line_item_prices => '{"9":{"unit_price":0}}'::jsonb,
    p_team_ids => array[59]::bigint[])).id;
  UPDATE public.visits SET vehicle_id = p_vehicle WHERE id = v_id;
  INSERT INTO public.entity_source_links (entity_type, entity_id, source_system, source_id, match_method)
  VALUES ('visit', v_id, 'jobber', encode(convert_to('gid://Jobber/Visit/925900' || v_id, 'UTF8'), 'base64'), 'night_sweep_check');
  PERFORM public.fn_record_schedule_sent('visit', v_id, p_start, p_start + interval '30 minutes', false, NULL);   -- as today: real time
  RETURN v_id;
END $f$;
CREATE FUNCTION pg_temp.nsw_sync(p_sd date, p_vh bigint) RETURNS void LANGUAGE sql AS $f$
  SELECT public.fn_record_schedule_sent(CASE c.kind WHEN 'start' THEN 'calendar_day_marker' ELSE 'visit' END, c.item_id,
                                        c.slot_start, c.slot_end, false, coalesce(p_vh, 0))
    FROM ops.fn_night_chain(p_sd, p_vh, NULL) c WHERE c.item_id IS NOT NULL;
$f$;

DO $fx$
DECLARE
  r jsonb := '[]';
  nd date := '2027-02-13';
  T bigint := 4;
  a bigint; b bigint; c bigint; mk bigint; q0 bigint; j jsonb; n0 bigint;
  s bigint[]; w bigint[]; note text;
BEGIN
  PERFORM set_config('app.suppress_jobber_push', 'on', true);
  PERFORM set_config('request.headers', '{"x-app-source":"night-sweep-check"}', true);
  IF EXISTS (SELECT 1 FROM public.visits v WHERE v.deleted_at IS NULL AND v.vehicle_id = T AND v.visit_date BETWEEN nd AND nd + 1)
     OR EXISTS (SELECT 1 FROM ops.calendar_day_markers m WHERE m.vehicle_id = T AND m.marker_date BETWEEN nd AND nd + 1) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = 'RESULT {"guard":"truck 4 has work on 2027-02-13 or 20"}';
  END IF;
${kase('W1 go-live (test mode): the dry run lists A, B and C (A keeps 9:00 but its 30 minutes become 15), writes nothing; the real run asks exactly those, schedule only', `
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';${abc}
    SELECT coalesce(max(id), 0) INTO q0 FROM net.http_request_queue;
    SELECT count(*) INTO n0 FROM public.sync_log WHERE sync_source = 'night_chain_sweep';
    j := ops.night_chain_sweep(true);
    s := ARRAY[${ours('would')}, cardinality(${visitPushes})::bigint,
               (SELECT count(*) FROM public.sync_log WHERE sync_source = 'night_chain_sweep') - n0];
    j := ops.night_chain_sweep(false);
    s := s || ${ours('asked')} || ${visitPushes}
         || ARRAY(SELECT count(*) FROM public.visits v WHERE v.id IN (b, c) AND v.sync_state = 'pending')
         || ARRAY[(SELECT count(*) FROM public.sync_log WHERE sync_source = 'night_chain_sweep') - n0];
    w := ARRAY[3, 0, 0, 3, a, b, c, 2, 1];   -- 2 pending: A was created pending already (suppressed own push)`)}
${kase('W2 a second real run once Jobber holds the route asks nothing', `
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';${abc}
    PERFORM pg_temp.nsw_sync(nd, T);
    SELECT coalesce(max(id), 0) INTO q0 FROM net.http_request_queue;
    j := ops.night_chain_sweep(false);
    s := ARRAY[coalesce(${ours('asked')}, 0), cardinality(${visitPushes})::bigint]; w := ARRAY[0, 0];`)}
${kase('W6 nothing to send but a record names another truck: the real run corrects the record without a send (2026-12-22_1800)', `
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';${abc}
    PERFORM pg_temp.nsw_sync(nd, T);
    UPDATE sync.jobber_schedule_sent SET chain_vehicle_id = 3 WHERE entity_type = 'visit' AND entity_id = b;
    SELECT coalesce(max(id), 0) INTO q0 FROM net.http_request_queue;
    j := ops.night_chain_sweep(false);
    s := ARRAY[(SELECT x.chain_vehicle_id FROM sync.jobber_schedule_sent x WHERE x.entity_type = 'visit' AND x.entity_id = b),
               (SELECT count(*) FROM unnest(${visitPushes}) x WHERE x IN (a, b, c))]; w := ARRAY[T, 0];`)}
${kase('W3 the kill switch (mode off): A, B and C, sent at their 15-minute route places, are put back to their real time and length', `
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';${abc}
    PERFORM pg_temp.nsw_sync(nd, T);
    UPDATE public.app_config SET value = 'off' WHERE key = 'night_chain_mode';
    SELECT coalesce(max(id), 0) INTO q0 FROM net.http_request_queue;
    j := ops.night_chain_sweep(true);
    s := ARRAY[${ours('would')}, cardinality(${visitPushes})::bigint];
    j := ops.night_chain_sweep(false);
    s := s || ${ours('asked')} || ARRAY(SELECT x FROM unnest(${visitPushes}) x WHERE x IN (a, b, c)); w := ARRAY[3, 0, 3, a, b, c];`)}
${kase('W4 the kill switch also sends a night Start whose task sits at a route place back to its real minute (the M9 door, one marker push)', `
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';${abc}
    mk := (ops.save_day_marker('create', NULL, NULL, '{}'::jsonb,
      jsonb_build_object('marker_type', 'start', 'marker_date', nd, 'minutes', 1232, 'vehicle_id', T, 'employee_id', 59,
                         'source_visit_id', a, 'eta_minutes', 28, 'eta_computed_at', now(), 'shift', 'night'),
      jsonb_build_object('gid', 'gid-nsw-4', 'title', 'check'), NULL) -> 'marker' ->> 'id')::bigint;
    PERFORM public.fn_record_schedule_sent('calendar_day_marker', mk, ${at('20:17')}, ${at('20:32')}, false, T);
    UPDATE public.app_config SET value = 'off' WHERE key = 'night_chain_mode';
    SELECT coalesce(max(id), 0) INTO q0 FROM net.http_request_queue;
    j := ops.night_chain_sweep(false);
    s := ARRAY[(SELECT count(*) FROM jsonb_array_elements(j -> 'groups') e, jsonb_array_elements(e -> 'items') i
                 WHERE (e ->> 'shift_date')::date = nd AND i ->> 'kind' = 'start' AND (i ->> 'id')::bigint = mk),
               (SELECT count(*) FROM net.http_request_queue q WHERE q.id > q0 AND convert_from(q.body, 'UTF8')::jsonb ->> 'marker_id' = mk::text)];
    w := ARRAY[1, 1];`)}
${kase('W5 the dry run on the live data writes nothing and stays within tonight on', `
    SELECT coalesce(max(id), 0) INTO q0 FROM net.http_request_queue;
    j := ops.night_chain_sweep(true);
    s := ARRAY[(SELECT count(*) FROM net.http_request_queue q WHERE q.id > q0),
               (SELECT count(*) FROM jsonb_array_elements(j -> 'groups') e WHERE (e ->> 'shift_date')::date < (j ->> 'from')::date)];
    w := ARRAY[0, 0];`)}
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
let fail = 0
for (const c of out.cases) {
  if (!c.ok) fail++
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.c}${c.ok ? '' : `  got ${JSON.stringify(c.got)} want ${JSON.stringify(c.want)}${c.note ? ' note ' + c.note : ''}${c.error ? ' error ' + c.error : ''}`}`)
}
console.log(fail ? `${fail} FAILED` : `ALL ${out.cases.length} PASS`)
process.exit(fail ? 1 : 0)
