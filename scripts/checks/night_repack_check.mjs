// night_repack_check.mjs - Trello #255 step 6: the route follows every change (2026-12-01_2200_night_chain_repack.sql).
// One request, rolled back by its last statement (P0099 carries the results); each case in its own savepoint. The pushes a step
// asks are read from pg_net's queue INSIDE the transaction, so nothing is ever sent. Fixtures: 112-YA visits on Sat 2027-02-13
// at night on Goliath (truck 4, inactive) and truck 3 (no work that night), linked with made-up Jobber ids; the switches set
// inside the run only.
//   node --env-file=.env scripts/checks/night_repack_check.mjs                  (from Supabase/)
//   ... --with docs/migrations/<file>.sql   run a migration first, in the same rolled-back request
//   ... --control                           after --with, put back the OLD stamp trigger: R7 (the M9 door) must then FAIL
//   Since 2026-12-01 both 2200 and 2210 are applied: a plain run checks the live database (all pass). Before 2210, R11 failed.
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
  const rb = readFileSync(docPath('migrations', '2026-12-01_rollback_night_chain_repack.sql'), 'utf8').replace(/\r\n/g, '\n')
  const stamp = /CREATE OR REPLACE FUNCTION ops\.fn_marker_push_stamp\(\)[\s\S]*?\$function\$;\n/.exec(rb)
  if (!stamp) { console.log('UNKNOWN: could not read the old stamp trigger from the rollback file'); process.exit(2) }
  pre += stamp[0]
}
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`
const kase = (name, b) => `
  BEGIN
    s := NULL; w := NULL; note := NULL;
${b}
    r := r || jsonb_build_object('c', ${lit(name)}, 'ok', s IS NOT DISTINCT FROM w AND note IS NULL, 'got', to_jsonb(s), 'want', to_jsonb(w), 'note', note);
    RAISE EXCEPTION 'nrc_case_done';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'nrc_case_done' THEN r := r || jsonb_build_object('c', ${lit(name)}, 'ok', false, 'error', SQLERRM); END IF;
  END;`
// three linked 112-YA night visits on truck T: A 9:00 PM, B 9:30 PM, C 10:00 PM (then the route is A 9:00, B 9:15, C 9:30)
const abc = `
    a := pg_temp.nrc_mk(((nd) + time '21:00') AT TIME ZONE 'America/New_York', T);
    b := pg_temp.nrc_mk(((nd) + time '21:30') AT TIME ZONE 'America/New_York', T);
    c := pg_temp.nrc_mk(((nd) + time '22:00') AT TIME ZONE 'America/New_York', T);`
const pushed = `ARRAY(SELECT (convert_from(q.body, 'UTF8')::jsonb ->> 'visit_id')::bigint FROM net.http_request_queue q
                 WHERE q.id > q0 AND q.url LIKE '%/jobber-push-visit' ORDER BY 1)`

const sql = `${pre}
CREATE FUNCTION pg_temp.nrc_mk(p_start timestamptz, p_vehicle bigint) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_id bigint;
BEGIN
  v_id := (public.create_calendar_visit(p_client_id => 381, p_job_id => 766, p_service_line_item_ids => array[9]::bigint[],
    p_visit_date => (p_start AT TIME ZONE 'America/New_York')::date, p_property_id => 162, p_start_at => p_start,
    p_end_at => p_start + interval '30 minutes', p_title => '[TEST] #255 night repack check',
    p_notes => 'Rolled back by scripts/checks/night_repack_check.mjs', p_line_item_prices => '{"9":{"unit_price":0}}'::jsonb,
    p_team_ids => array[59]::bigint[])).id;
  UPDATE public.visits SET vehicle_id = p_vehicle WHERE id = v_id;
  INSERT INTO public.entity_source_links (entity_type, entity_id, source_system, source_id, match_method)
  VALUES ('visit', v_id, 'jobber', encode(convert_to('gid://Jobber/Visit/925800' || v_id, 'UTF8'), 'base64'), 'night_repack_check');
  RETURN v_id;
END $f$;
-- the route as Jobber would hold it after every push landed: each place recorded as sent, each visit confirmed
CREATE FUNCTION pg_temp.nrc_sync(p_sd date, p_vh bigint) RETURNS void LANGUAGE sql AS $f$
  UPDATE public.visits v SET sync_state = 'confirmed' FROM ops.fn_night_chain(p_sd, p_vh, NULL) c WHERE c.kind = 'visit' AND v.id = c.item_id;
  SELECT public.fn_record_schedule_sent(CASE c.kind WHEN 'start' THEN 'calendar_day_marker' ELSE 'visit' END, c.item_id,
                                        c.slot_start, c.slot_end, false, coalesce(p_vh, 0))
    FROM ops.fn_night_chain(p_sd, p_vh, NULL) c WHERE c.item_id IS NOT NULL;
$f$;

DO $fx$
DECLARE
  r jsonb := '[]';
  nd date := '2027-02-13';
  T bigint := 4;
  T2 bigint := 3;
  a bigint; b bigint; c bigint; mk bigint; q0 bigint; tok uuid; j jsonb;
  s bigint[]; w bigint[]; note text;
BEGIN
  PERFORM set_config('request.headers', '{"x-app-source":"night-repack-check"}', true);
  IF EXISTS (SELECT 1 FROM public.visits v WHERE v.deleted_at IS NULL AND v.vehicle_id IN (T, T2) AND v.visit_date BETWEEN nd AND nd + 1)
     OR EXISTS (SELECT 1 FROM ops.calendar_day_markers m WHERE m.vehicle_id IN (T, T2) AND m.marker_date BETWEEN nd AND nd + 1) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = 'RESULT {"guard":"truck 3 or 4 has work on 2027-02-13 or 20"}';
  END IF;
${kase('R1 switch off: moving a night visit asks no other push', `
    PERFORM set_config('app.suppress_jobber_push', 'on', true);
    UPDATE public.app_config SET value = 'off' WHERE key = 'night_chain_mode';${abc}
    SELECT coalesce(max(id), 0) INTO q0 FROM net.http_request_queue;
    UPDATE public.visits SET start_at = ((nd) + time '22:30') AT TIME ZONE 'America/New_York', end_at = ((nd) + time '23:00') AT TIME ZONE 'America/New_York' WHERE id = a;
    s := ${pushed}; w := '{}';`)}
${kase('R2 test mode: A moved after C; B and C are re-sent (schedule only, marked pending), A is not (its own save sends it)', `
    PERFORM set_config('app.suppress_jobber_push', 'on', true);
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';${abc}
    PERFORM pg_temp.nrc_sync(nd, T);
    SELECT coalesce(max(id), 0) INTO q0 FROM net.http_request_queue;
    UPDATE public.visits SET start_at = ((nd) + time '22:30') AT TIME ZONE 'America/New_York', end_at = ((nd) + time '23:00') AT TIME ZONE 'America/New_York' WHERE id = a;
    s := ${pushed}
         || ARRAY(SELECT count(*) FILTER (WHERE v.sync_state = 'pending') FROM public.visits v WHERE v.id IN (b, c))
         || ARRAY(SELECT count(*) FROM net.http_request_queue q WHERE q.id > q0 AND convert_from(q.body, 'UTF8')::jsonb -> 'changed' = '["schedule"]'::jsonb);
    w := ARRAY[b, c, 2, 2];`)}
${kase('R3 a route already in step asks nothing', `
    PERFORM set_config('app.suppress_jobber_push', 'on', true);
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';${abc}
    PERFORM pg_temp.nrc_sync(nd, T);
    s := ARRAY[ops.request_night_chain_push(nd, T)::bigint]; w := ARRAY[0::bigint];`)}
${kase('R4 a visit a person moved in Jobber after our last send is left for the drift run', `
    PERFORM set_config('app.suppress_jobber_push', 'on', true);
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';${abc}
    PERFORM pg_temp.nrc_sync(nd, T);
    INSERT INTO sync.jobber_visit_schedule_observed (visit_id, start_at, end_at, all_day, value_first_seen_at, last_seen_at, last_source, last_outcome, last_attempt_at)
    VALUES (b, ((nd) + time '23:00') AT TIME ZONE 'America/New_York', ((nd) + time '23:15') AT TIME ZONE 'America/New_York', false,
            now() + interval '5 minutes', now() + interval '5 minutes', 'poll', 'hit', now());
    SELECT coalesce(max(id), 0) INTO q0 FROM net.http_request_queue;
    UPDATE public.visits SET start_at = ((nd) + time '22:30') AT TIME ZONE 'America/New_York', end_at = ((nd) + time '23:00') AT TIME ZONE 'America/New_York' WHERE id = a;
    s := ${pushed}; w := ARRAY[c];`)}
${kase('R5 a truck change re-packs both trucks: C goes to its new route alone (its own trigger does not send a truck change)', `
    PERFORM set_config('app.suppress_jobber_push', 'on', true);
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';${abc}
    PERFORM pg_temp.nrc_sync(nd, T);
    PERFORM set_config('app.suppress_jobber_push', 'off', true);
    SELECT coalesce(max(id), 0) INTO q0 FROM net.http_request_queue;
    UPDATE public.visits SET vehicle_id = T2 WHERE id = c;
    s := ${pushed}; w := ARRAY[c];`)}
${kase('R6 a finished stop keeps its place: its truck changed afterwards moves nothing; the night is held (M10)', `
    PERFORM set_config('app.suppress_jobber_push', 'on', true);
    UPDATE public.app_config SET value = 'test' WHERE key IN ('night_chain_mode', 'night_start_mode');${abc}
    PERFORM pg_temp.nrc_sync(nd, T);
    UPDATE public.visits SET visit_status = 'completed', completed_at = now() WHERE id = a;
    SELECT coalesce(max(id), 0) INTO q0 FROM net.http_request_queue;
    UPDATE public.visits SET vehicle_id = T2 WHERE id = a;
    s := ${pushed} || ARRAY[public.fn_night_has_finished_stop(nd, T)::int::bigint,
                            (ops.marker_shift_decide(jsonb_build_object('marker_type', 'start', 'marker_date', nd, 'vehicle_id', T,
                               'source_visit_id', b, 'minutes', 1240, 'eta_minutes', 20)) ? 'blocked')::int::bigint];
    w := ARRAY[1, 1]::bigint[];`)}
${kase('R7 M9: a night Start whose place moved is stamped by the door and its task re-sent (the old stamp leaves it unstamped)', `
    PERFORM set_config('app.suppress_jobber_push', 'on', true);
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';${abc}
    PERFORM pg_temp.nrc_sync(nd, T);
    PERFORM set_config('app.suppress_marker_push', 'on', true);
    INSERT INTO ops.calendar_day_markers (marker_type, marker_date, minutes, vehicle_id, employee_id, shift)
    VALUES ('start', nd, 1240, T, 59, 'night') RETURNING id INTO mk;
    PERFORM set_config('app.suppress_marker_push', 'off', true);
    SELECT coalesce(max(id), 0) INTO q0 FROM net.http_request_queue;
    PERFORM ops.request_night_chain_push(nd, T);
    s := ARRAY[(SELECT (m.push_changed_at IS NOT NULL)::int FROM ops.calendar_day_markers m WHERE m.id = mk)::bigint,
               (SELECT count(*) FROM net.http_request_queue q WHERE q.id > q0 AND q.url LIKE '%/jobber-push-task'
                  AND (convert_from(q.body, 'UTF8')::jsonb ->> 'marker_id')::bigint = mk)];
    w := ARRAY[1, 1]::bigint[];`)}
${kase('R8 M11: a night End or Dump has no task (test: a 112-YA-only night), a day one and a Start do; moving an End into the night commits with no task and drops its link', `
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';${abc}
    s := ARRAY[public.fn_marker_has_task('end', nd, 1260, T, 59), public.fn_marker_has_task('dump', nd + 1, 60, T, 59),
               public.fn_marker_has_task('end', nd, 840, T, 59), public.fn_marker_has_task('start', nd, 1260, T, 59),
               public.fn_marker_has_task('end', nd, 1260, T2, 59)]::int[]::bigint[];
    j := ops.save_day_marker('create', NULL, NULL, '{}'::jsonb,
           jsonb_build_object('marker_type', 'end', 'marker_date', nd, 'minutes', 840, 'vehicle_id', NULL, 'employee_id', 59),
           jsonb_build_object('gid', 'gid-nrc-8', 'title', 'check'), NULL);
    mk := (j -> 'marker' ->> 'id')::bigint;
    tok := ops.claim_day_marker(ARRAY[mk], 'night-repack-check', 60);
    j := ops.save_day_marker('update', mk, tok, '{}'::jsonb, jsonb_build_object('minutes', 1260), NULL, NULL);
    s := s || ARRAY[(j ->> 'outcome' = 'saved')::int,
                    (NOT EXISTS (SELECT 1 FROM public.entity_source_links l WHERE l.entity_type = 'calendar_day_marker' AND l.entity_id = mk))::int]::bigint[];
    w := ARRAY[0, 0, 1, 1, 1, 1, 1]::bigint[];`)}
${kase('R9 health: route visits whose last send differs from their place are listed 45 minutes on, not before', `
    PERFORM set_config('app.suppress_jobber_push', 'on', true);
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';${abc}
    PERFORM pg_temp.nrc_sync(nd, T);
    UPDATE public.visits SET start_at = ((nd) + time '22:30') AT TIME ZONE 'America/New_York', end_at = ((nd) + time '23:00') AT TIME ZONE 'America/New_York' WHERE id = a;
    s := ARRAY(SELECT (i ->> 'visit_id')::bigint FROM jsonb_array_elements(public.fn_night_chain_stale_items(now() + interval '50 minutes')) i
                WHERE (i ->> 'visit_id')::bigint IN (a, b, c) ORDER BY 1)
         || ARRAY[jsonb_array_length(public.fn_night_chain_stale_items(now()))::bigint];
    w := ARRAY[a, b, c, 0];`)}
${kase('R10 health: a night put-back whose post was due and did not go out is listed after 15 minutes; with the post switched off it is not', `
    INSERT INTO public.sync_log (sync_source, started_at, finished_at, status, details)
    VALUES ('night_route_guard', now() - interval '20 minutes', now() - interval '20 minutes', 'success',
            jsonb_build_object('shift_date', nd, 'vehicle_id', T, 'truck', 'Goliath', 'test', true)) RETURNING id INTO mk;
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_guard_slack';
    s := ARRAY[(SELECT count(*) FROM jsonb_array_elements(public.fn_notification_health_items('[]'::jsonb, now())) i
                 WHERE i ->> 'kind' = 'night_post_missing:' || mk)];
    UPDATE public.app_config SET value = 'off' WHERE key = 'night_guard_slack';
    s := s || ARRAY[(SELECT count(*) FROM jsonb_array_elements(public.fn_notification_health_items('[]'::jsonb, now())) i
                      WHERE i ->> 'kind' = 'night_post_missing:' || mk)];
    w := ARRAY[1, 0]::bigint[];`)}
${kase('R11 P14: a visit moved by the drawer from another date gets its place in the night it moves into, before it saves (2210)', `
    PERFORM set_config('app.suppress_jobber_push', 'on', true);
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';
    a := pg_temp.nrc_mk(((nd - 14) + time '21:00') AT TIME ZONE 'America/New_York', T);
    b := pg_temp.nrc_mk(((nd) + time '21:30') AT TIME ZONE 'America/New_York', T);
    c := pg_temp.nrc_mk(((nd) + time '22:00') AT TIME ZONE 'America/New_York', T);
    s := ARRAY(SELECT x.stop_no::bigint FROM public.fn_visit_jobber_slot(a, jsonb_build_object('visit',
                 jsonb_build_object('id', a, 'start_at', ((nd) + time '21:10') AT TIME ZONE 'America/New_York'))) x WHERE x.chained);
    w := ARRAY[1::bigint];`)}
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
if (!m) { console.log('UNKNOWN: no result came back:', (msg || text).slice(0, 800)); process.exit(2) }
const out = JSON.parse(m[1])
if (out.guard) { console.log('UNKNOWN:', out.guard); process.exit(2) }
let fail = 0
for (const c of out.cases) {
  if (c.ok) console.log(`PASS  ${c.c}`)
  else { fail++; console.log(`FAIL  ${c.c}\n      ${c.error ? 'error: ' + c.error : `got ${JSON.stringify(c.got)} want ${JSON.stringify(c.want)}${c.note ? ' note ' + c.note : ''}`}`) }
}
console.log(fail ? `${fail} of ${out.cases.length} FAILED` : `ALL ${out.cases.length} PASS`)
process.exit(fail ? 1 : 0)
