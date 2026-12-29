// night_guard_paths.mjs - Trello #255 (Htly7kE8): the two guard rules of plan section 6 on every path from Jobber to our
// times (Building Apps/Ops Portal/docs/specs/2026-11-30-255-night-shift-view-plan.md). Database part (step 4a):
// docs/migrations/2026-12-01_1600_night_guard_rules.sql.
//   Rule A: a guarded night visit never gets Jobber's time copied over ours.
//   Rule B: a Jobber value that is the last one WE sent, and differs from ours, is never adopted (our own late write).
//   node --env-file=.env scripts/checks/night_guard_paths.mjs                    (from Supabase/)
//   ... --with <migration.sql>   run a migration first, inside the same rolled-back request (BEGIN/COMMIT left out)
//   ... --control                after --with, put back the OLD adopt function and push-health view (from the rollback
//                                file): A1, B1, B2 and V2 must then FAIL (A3 is a day visit and passes either way), which proves the cases bite.
//   #275 (2026-12-08, Fred: a night visit moved in Jobber stays moved, the Calendar warns with both buttons): A4 and V3. Their control
//   is the database before 2026-12-08_1043: run without --with on it and both FAIL. E1 (the Slack claim of the night post) was
//   removed the same day: nothing posts any more, and it already failed on real Dec 7 events counted into its night.
// Exit 0 = all pass, 1 = a case failed, 2 = UNKNOWN. One request, rolled back by its last statement (P0099 carries the
// results); each case in its own savepoint. Fixtures: test client 112-YA (job 766, property 162), push held back, a made-up
// Jobber link, Sat 2027-02-13 on David (truck 3); the run refuses if a real NIGHT visit is on that night.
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
  const rb = readFileSync(docPath('migrations', '2026-12-01_rollback_night_guard_rules.sql'), 'utf8').replace(/\r\n/g, '\n')
  const view = /CREATE OR REPLACE VIEW ops\.v_calendar_push_health AS\n[\s\S]*?;\n/.exec(rb)
  const adopt = /CREATE OR REPLACE FUNCTION public\.adopt_visit_schedule_from_jobber\([\s\S]*?\$function\$;\n/.exec(rb)
  if (!view || !adopt) { console.log('UNKNOWN: could not read the old bodies from the rollback file'); process.exit(2) }
  pre += view[0] + adopt[0]
}

const lit = (s) => `'${String(s).replace(/'/g, "''")}'`
const at = (day, hhmm) => `((${day}) + time '${hhmm}') AT TIME ZONE 'America/New_York'`
const kase = (name, b) => `
  BEGIN
    s := NULL; w := NULL; note := NULL;
${b}
    r := r || jsonb_build_object('c', ${lit(name)}, 'ok', s IS NOT DISTINCT FROM w AND note IS NULL, 'got', to_jsonb(s), 'want', to_jsonb(w), 'note', note);
    RAISE EXCEPTION 'ncs_case_done';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'ncs_case_done' THEN r := r || jsonb_build_object('c', ${lit(name)}, 'ok', false, 'error', SQLERRM); END IF;
  END;`
// adopt with Jobber's value; returns 1 (adopted) or 0 (refused)
const adopt = (id, start, end) => `(public.adopt_visit_schedule_from_jobber(${id}, ((${start}) AT TIME ZONE 'America/New_York')::date, ${start}, ${end}))::integer`

const sql = `${pre}
CREATE FUNCTION pg_temp.ncs_mk(p_start timestamptz, p_vehicle bigint, p_mins integer DEFAULT 30) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_id bigint;
BEGIN
  v_id := (public.create_calendar_visit(p_client_id => 381, p_job_id => 766, p_service_line_item_ids => array[9]::bigint[],
    p_visit_date => (p_start AT TIME ZONE 'America/New_York')::date, p_property_id => 162, p_start_at => p_start,
    p_end_at => p_start + make_interval(mins => p_mins), p_title => '[TEST] #255 night guard check',
    p_notes => 'Rolled back by scripts/checks/night_guard_paths.mjs', p_line_item_prices => '{"9":{"unit_price":0}}'::jsonb,
    p_team_ids => array[59]::bigint[], p_vehicle_id => p_vehicle)).id;
  UPDATE public.visits SET vehicle_id = p_vehicle WHERE id = v_id AND vehicle_id IS DISTINCT FROM p_vehicle;
  INSERT INTO public.entity_source_links (entity_type, entity_id, source_system, source_id, match_method)
  VALUES ('visit', v_id, 'jobber', encode(convert_to('gid://Jobber/Visit/925600' || v_id, 'UTF8'), 'base64'), 'night_guard_check');
  RETURN v_id;
END $f$;

DO $fx$
DECLARE
  r jsonb := '[]';
  nd date := '2027-02-13';
  T bigint := 3;
  a bigint; b bigint;
  s integer[]; w integer[]; note text;
BEGIN
  PERFORM set_config('app.suppress_jobber_push', 'on', true);
  PERFORM set_config('request.headers', '{"x-app-source":"night-guard-check"}', true);
  -- the cases are per visit; only C1 builds a route, so only a real NIGHT visit on that night would disturb them
  IF EXISTS (SELECT 1 FROM public.visits v, LATERAL public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh
             WHERE v.deleted_at IS NULL AND v.visit_date BETWEEN nd - 1 AND nd + 2 AND sh.is_night AND sh.shift_date IN (nd, nd + 1)) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = 'RESULT {"guard":"a real visit is on the nights of 2027-02-13 or 2027-02-14"}';
  END IF;
  UPDATE public.app_config SET value = 'off' WHERE key = 'night_chain_mode';
  UPDATE public.app_config SET value = '' WHERE key IN ('night_chain_from', 'night_guard_from');
${kase('A1 Rule A: a guarded night visit is never adopted; the guard date off, it is', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, T);
    s := ARRAY[public.fn_visit_guarded(a)::integer];
    UPDATE public.app_config SET value = nd::text WHERE key = 'night_guard_from';
    s := s || public.fn_visit_guarded(a)::integer;
    s := s || ${adopt('a', at('nd', '21:30'), at('nd', '22:00'))};
    s := s || (SELECT (date_trunc('minute', start_at) = ${at('nd', '21:00')})::integer FROM public.visits WHERE id = a);
    UPDATE public.app_config SET value = (nd + 1)::text WHERE key = 'night_guard_from';
    s := s || public.fn_visit_guarded(a)::integer || ${adopt('a', at('nd', '21:30'), at('nd', '22:00'))};
    w := ARRAY[0, 1, 0, 1, 0, 1];`)}
${kase('A2 Rule A stays after completion and after the switch goes off', `
    a := pg_temp.ncs_mk(${at('nd + 1', '02:00')}, T);
    UPDATE public.app_config SET value = nd::text WHERE key = 'night_guard_from';
    UPDATE public.visits SET visit_status = 'completed', completed_at = start_at + interval '20 minutes' WHERE id = a;
    s := ARRAY[public.fn_visit_guarded(a)::integer, (SELECT count(*)::integer FROM public.calendar_visit_drift_candidates(7, 184) c WHERE c.id = a)];
    w := ARRAY[1, 0];`)}
${kase('A3 a day visit is never guarded, and a third Jobber value on it is still adopted', `
    UPDATE public.app_config SET value = nd::text WHERE key = 'night_guard_from';
    a := pg_temp.ncs_mk(${at('nd', '14:00')}, T);
    s := ARRAY[public.fn_visit_guarded(a)::integer, ${adopt('a', at('nd', '15:00'), at('nd', '15:30'))}];
    w := ARRAY[0, 1];`)}
${kase('B1 Rule B: Jobber holds the last value WE sent and ours moved since: refused; a third value: adopted', `
    a := pg_temp.ncs_mk(${at('nd', '10:00')}, T);
    PERFORM public.fn_record_schedule_sent('visit', a, ${at('nd', '10:00')}, ${at('nd', '10:30')}, false, NULL);
    UPDATE public.visits SET start_at = ${at('nd', '11:00')}, end_at = ${at('nd', '11:30')} WHERE id = a;
    s := ARRAY[public.fn_schedule_is_our_stale_send(a, nd, ${at('nd', '10:00')}, ${at('nd', '10:30')}, false)::integer,
               ${adopt('a', at('nd', '10:00'), at('nd', '10:30'))},
               public.fn_schedule_is_our_stale_send(a, nd, ${at('nd', '10:45')}, ${at('nd', '11:15')}, false)::integer,
               ${adopt('a', at('nd', '10:45'), at('nd', '11:15'))}];
    w := ARRAY[1, 0, 0, 1];`)}
${kase('B2 Rule B, all-day: we sent Anytime, ours is now timed, Jobber still Anytime: refused', `
    a := pg_temp.ncs_mk(${at('nd', '10:00')}, T);
    PERFORM public.fn_record_schedule_sent('visit', a, NULL, NULL, true, NULL, nd);
    s := ARRAY[public.fn_schedule_is_our_stale_send(a, nd, NULL, NULL, true)::integer,
               (public.adopt_visit_schedule_from_jobber(a, nd, NULL, NULL))::integer,
               (SELECT (date_trunc('minute', start_at) = ${at('nd', '10:00')})::integer FROM public.visits WHERE id = a)];
    w := ARRAY[1, 0, 1];`)}
${kase('B3 Rule B is false when Jobber already equals ours, or nothing was ever sent', `
    a := pg_temp.ncs_mk(${at('nd', '10:00')}, T); b := pg_temp.ncs_mk(${at('nd', '12:00')}, T);
    PERFORM public.fn_record_schedule_sent('visit', a, ${at('nd', '10:00')}, ${at('nd', '10:30')}, false, NULL);
    s := ARRAY[public.fn_schedule_is_our_stale_send(a, nd, ${at('nd', '10:00')}, ${at('nd', '10:30')}, false)::integer,
               public.fn_schedule_is_our_stale_send(b, nd, ${at('nd', '11:00')}, ${at('nd', '11:30')}, false)::integer];
    w := ARRAY[0, 0];`)}
${kase('C1 drift candidates carry the expected route place (test mode) and the guard', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, T); b := pg_temp.ncs_mk(${at('nd', '22:00')}, T);
    s := ARRAY[(SELECT count(*)::integer FROM public.calendar_visit_drift_candidates(7, 184) c WHERE c.id IN (a, b) AND NOT c.chained AND c.expected_start_at IS NULL)];
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';
    UPDATE public.app_config SET value = nd::text WHERE key = 'night_guard_from';
    s := s || (SELECT (extract(epoch FROM ((c.expected_start_at AT TIME ZONE 'America/New_York') - nd::timestamp)) / 60)::integer
               FROM public.calendar_visit_drift_candidates(7, 184) c WHERE c.id = b)
           || (SELECT count(*)::integer FROM public.calendar_visit_drift_candidates(7, 184) c WHERE c.id IN (a, b) AND c.chained AND c.guarded);
    w := ARRAY[2, 1275, 2];`)}
${kase('V1 the push-health card still reads for a signed-in person', `
    SET LOCAL ROLE authenticated;
    s := ARRAY[(SELECT CASE WHEN count(*) >= 0 THEN 1 END FROM ops.v_calendar_push_health)::integer];
    RESET ROLE;
    w := ARRAY[1];`)}
${kase('V2 a guarded visit surfaced by a drift run is not on the card; unguarded it is', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, T);
    INSERT INTO public.sync_log (sync_source, started_at, finished_at, status, details)
    VALUES ('jobber_visit_drift', now() + interval '1 second', now() + interval '1 second', 'attention',
            jsonb_build_object('surfaced_visits', jsonb_build_array(jsonb_build_object('id', a, 'reason', 'jobber_time_differs',
              'jobber_date', nd::text, 'jobber_start_at', to_char((${at('nd', '21:40')}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))));
    s := ARRAY[(SELECT count(*)::integer FROM ops.v_calendar_push_health h WHERE h.visit_id = a AND h.issue = 'drift_surfaced')];
    UPDATE public.app_config SET value = nd::text WHERE key = 'night_guard_from';
    s := s || (SELECT count(*)::integer FROM ops.v_calendar_push_health h WHERE h.visit_id = a AND h.issue = 'drift_surfaced');
    w := ARRAY[1, 0];`)}
${kase('A4 #275: the drift run still never adopts a guarded night visit; a person pressing Use Jobber\'s schedule (the _as wrapper) does', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, T);
    UPDATE public.app_config SET value = nd::text WHERE key = 'night_guard_from';
    s := ARRAY[public.fn_visit_guarded(a)::integer, ${adopt('a', at('nd', '21:30'), at('nd', '22:00'))}];
    s := s || (public.adopt_visit_schedule_from_jobber_as('night-guard-check@unclogme.com', a, nd, ${at('nd', '21:30')}, ${at('nd', '22:00')},
                 nd, ${at('nd', '21:00')}, true))::integer;
    s := s || (SELECT (extract(hour FROM v.start_at AT TIME ZONE 'America/New_York') * 60 + extract(minute FROM v.start_at AT TIME ZONE 'America/New_York'))::integer
                 FROM public.visits v WHERE v.id = a);
    w := ARRAY[1, 0, 1, 1290];`)}
${kase('V3 #275: a guarded visit a person moved (jobber_night_moved) is on the card with its sentence; it leaves once the Calendar takes Jobber\'s time, or once a send lands after that run', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, T); b := pg_temp.ncs_mk(${at('nd', '22:00')}, T);
    UPDATE public.app_config SET value = nd::text WHERE key = 'night_guard_from';
    INSERT INTO public.sync_log (sync_source, started_at, finished_at, status, details)
    VALUES ('jobber_visit_drift', now() + interval '1 second', now() + interval '1 second', 'attention',
            jsonb_build_object('surfaced_visits', jsonb_build_array(
              jsonb_build_object('id', a, 'reason', 'jobber_night_moved', 'jobber_date', nd::text, 'jobber_all_day', false,
                'jobber_start_at', to_char((${at('nd', '20:15')}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
              jsonb_build_object('id', b, 'reason', 'jobber_night_moved', 'jobber_date', nd::text, 'jobber_all_day', false,
                'jobber_start_at', to_char((${at('nd', '20:30')}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))));
    s := ARRAY[(SELECT count(*)::integer FROM ops.v_calendar_push_health h WHERE h.visit_id = a AND h.issue = 'drift_surfaced'),
               (SELECT count(*)::integer FROM ops.v_calendar_push_health h WHERE h.visit_id = b AND h.issue = 'drift_surfaced'),
               (SELECT count(*)::integer FROM ops.v_calendar_push_health h WHERE h.visit_id = a
                  AND h.detail LIKE 'Moved in Jobber to 8:15 PM, Sat Feb 13. In the Calendar: 9:00 PM, Sat Feb 13. Use Jobber''s schedule%')];
    UPDATE public.visits SET start_at = ${at('nd', '20:15')}, end_at = ${at('nd', '20:45')} WHERE id = a;
    PERFORM public.fn_record_schedule_sent('visit', b, ${at('nd', '22:00')}, ${at('nd', '22:30')}, false, T);
    UPDATE sync.jobber_schedule_sent SET sent_at = now() + interval '2 seconds' WHERE entity_type = 'visit' AND entity_id = b;
    s := s || (SELECT count(*)::integer FROM ops.v_calendar_push_health h WHERE h.visit_id = a AND h.issue = 'drift_surfaced')
           || (SELECT count(*)::integer FROM ops.v_calendar_push_health h WHERE h.visit_id = b AND h.issue = 'drift_surfaced');
    w := ARRAY[1, 1, 1, 0, 0];`)}
${kase('F1 fresh facts (G1): route place, stop, route; settled only when no push is pending and the last send is 2 minutes old', `
    a := pg_temp.ncs_mk(${at('nd', '21:00')}, T); b := pg_temp.ncs_mk(${at('nd', '22:00')}, T);
    UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode';
    UPDATE public.visits SET sync_state = 'pending' WHERE id = a;
    s := ARRAY[((public.fn_night_guard_facts(b) ->> 'chained')::boolean)::integer, (public.fn_night_guard_facts(b) ->> 'stop')::integer,
               jsonb_array_length(public.fn_night_guard_facts(b) -> 'route'), ((public.fn_night_guard_facts(b) ->> 'settled')::boolean)::integer];
    UPDATE public.visits SET sync_state = 'confirmed' WHERE id IN (a, b);
    PERFORM public.fn_record_schedule_sent('visit', a, ${at('nd', '21:00')}, ${at('nd', '21:15')}, false, T);
    s := s || ((public.fn_night_guard_facts(b) ->> 'settled')::boolean)::integer;
    UPDATE sync.jobber_schedule_sent SET sent_at = now() - interval '5 minutes' WHERE entity_type = 'visit' AND entity_id = a;
    s := s || ((public.fn_night_guard_facts(b) ->> 'settled')::boolean)::integer
           || ((public.fn_night_guard_facts(b) ->> 'test')::boolean)::integer;
    w := ARRAY[1, 2, 2, 0, 0, 1, 1];`)}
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
