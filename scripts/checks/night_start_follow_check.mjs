// night_start_follow_check.mjs - Trello #255, 2026-12-02 (Fred, after his clicks: the night Start "didn't" follow its first
// visit): the Start healer (#245) judges and heals a NIGHT Start against its night's first visit, with no block
// (docs/migrations/2026-12-02_1300_night_start_follows_route_own_time.sql). One request, rolled back by its last statement
// (P0099 carries the results); each case in its own savepoint. Fixtures: 112-YA visits on Sat 2027-02-13 night on Goliath
// (truck 4, inactive), made with the Jobber send held back and a made-up Jobber link; Starts saved through the real commit step
// with a made-up task.
//   node --env-file=.env scripts/checks/night_start_follow_check.mjs                  (from Supabase/)
//   ... --with docs/migrations/<file>.sql   run a migration first, in the same rolled-back request
// Control: on the bodies before 2026-12-02_1300 F1, F2, F3 and F5 FAIL (a night Start is never judged or healed).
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
    RAISE EXCEPTION 'nsf_case_done';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'nsf_case_done' THEN r := r || jsonb_build_object('c', ${lit(name)}, 'ok', false, 'error', SQLERRM); END IF;
  END;`
const at = (day, hhmm) => `((${day}) + time '${hhmm}') AT TIME ZONE 'America/New_York'`
// a night Start through the real commit step, worked out from visit a with a 20-minute drive; its link made old enough to heal
const mkStart = (minutes, gid, eta = 20) => `
    mk := (ops.save_day_marker('create', NULL, NULL, '{}'::jsonb,
      jsonb_build_object('marker_type', 'start', 'marker_date', nd, 'minutes', ${minutes}, 'vehicle_id', T, 'employee_id', 59,
                         'source_visit_id', a, 'eta_minutes', ${eta}, 'eta_computed_at', now(), 'shift', 'night'),
      jsonb_build_object('gid', ${lit(gid)}, 'title', 'check'), NULL) -> 'marker' ->> 'id')::bigint;
    UPDATE public.entity_source_links SET synced_at = now() - interval '1 minute'
     WHERE entity_type = 'calendar_day_marker' AND source_system = 'jobber' AND entity_id = mk;`
const move = (v, day, hhmm) => `
    UPDATE public.visits SET start_at = ${at(day, hhmm)}, end_at = ${at(day, hhmm)} + interval '30 minutes' WHERE id = ${v};`

const sql = `${pre}
CREATE FUNCTION pg_temp.nsf_mk(p_start timestamptz, p_vehicle bigint) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_id bigint;
BEGIN
  v_id := (public.create_calendar_visit(p_client_id => 381, p_job_id => 766, p_service_line_item_ids => array[9]::bigint[],
    p_visit_date => (p_start AT TIME ZONE 'America/New_York')::date, p_property_id => 162, p_start_at => p_start,
    p_end_at => p_start + interval '30 minutes', p_title => '[TEST] #255 night start follow check',
    p_notes => 'Rolled back by scripts/checks/night_start_follow_check.mjs', p_line_item_prices => '{"9":{"unit_price":0}}'::jsonb,
    p_team_ids => array[59]::bigint[])).id;
  UPDATE public.visits SET vehicle_id = p_vehicle WHERE id = v_id;
  INSERT INTO public.entity_source_links (entity_type, entity_id, source_system, source_id, match_method)
  VALUES ('visit', v_id, 'jobber', encode(convert_to('gid://Jobber/Visit/925800' || v_id, 'UTF8'), 'base64'), 'night_start_follow_check');
  RETURN v_id;
END $f$;

DO $fx$
DECLARE
  r jsonb := '[]';
  nd date := '2027-02-13';
  T bigint := 4;
  a bigint; b bigint; mk bigint; j jsonb; g record; n integer; bad integer;
  s text[]; w text[]; note text;
BEGIN
  PERFORM set_config('app.suppress_jobber_push', 'on', true);
  PERFORM set_config('request.headers', '{"x-app-source":"night-start-follow-check"}', true);
  IF EXISTS (SELECT 1 FROM public.visits v WHERE v.deleted_at IS NULL AND v.vehicle_id = T AND v.visit_date BETWEEN nd AND nd + 1)
     OR EXISTS (SELECT 1 FROM ops.calendar_day_markers m WHERE m.vehicle_id = T AND m.marker_date BETWEEN nd AND nd + 1) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = 'RESULT {"guard":"truck 4 has work on 2027-02-13 or 20"}';
  END IF;
  IF NOT public.fn_start_recheck_enabled() OR NOT public.fn_start_heal_enabled() THEN
    RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = 'RESULT {"guard":"the Start judge or healer is switched off"}';
  END IF;
  UPDATE public.app_config SET value = 'test' WHERE key = 'night_start_mode';
${kase('F1 Fred 12-02: A 9:20 PM moved to 10:00 PM, B 9:30 PM is now first: flagged, healed to 9:30 minus a 28-minute drive = 9:02 PM', `
    a := pg_temp.nsf_mk(${at('nd', '21:20')}, T); b := pg_temp.nsf_mk(${at('nd', '21:30')}, T);
    ${mkStart(1260, 'gid-nsf-1')}
    ${move('a', 'nd', '22:00')}
    PERFORM ops.fn_judge_starts(ARRAY[nd]);
    SELECT * INTO g FROM ops.start_heal_candidates() c WHERE c.marker_id = mk;
    s := ARRAY[(SELECT stale_reason FROM ops.calendar_day_markers WHERE id = mk), g.kind, (g.first_visit_id = b)::text, (g.latitude IS NOT NULL)::text];
    j := ops.apply_start_heal(mk, b, g.first_start_at, 59, 28, true);
    s := s || ARRAY[j ->> 'outcome', j ->> 'to_minutes', j ->> 'to_marker_date'];
    j := ops.apply_start_heal(mk, b, g.first_start_at, 59, 28, false);
    s := s || ARRAY(SELECT x FROM (SELECT j ->> 'outcome' x, 1 o UNION ALL SELECT m.minutes::text, 2 FROM ops.calendar_day_markers m WHERE m.id = mk
                    UNION ALL SELECT coalesce(m.stale_reason, 'fresh'), 3 FROM ops.calendar_day_markers m WHERE m.id = mk
                    UNION ALL SELECT (m.source_visit_id = b)::text, 4 FROM ops.calendar_day_markers m WHERE m.id = mk) y ORDER BY o);
    w := ARRAY['first visit changed', 'recompute', 'true', 'true', 'ready', '1262', nd::text, 'healed', '1262', 'fresh', 'true'];`)}
${kase('F2 the only stop moved to 12:40 AM, drive 30: the Start moves to 12:10 AM on the next date, same night', `
    a := pg_temp.nsf_mk(${at('nd', '21:20')}, T);
    ${mkStart(1260, 'gid-nsf-2')}
    ${move('a', 'nd + 1', '00:40')}
    UPDATE public.visits SET visit_date = nd + 1 WHERE id = a AND visit_date <> nd + 1;
    PERFORM ops.fn_judge_starts(ARRAY[nd, nd + 1]);
    SELECT * INTO g FROM ops.start_heal_candidates() c WHERE c.marker_id = mk;
    j := ops.apply_start_heal(mk, a, g.first_start_at, 59, 30, false);
    s := ARRAY[g.kind, j ->> 'outcome']
         || ARRAY(SELECT x FROM (SELECT m.marker_date::text x, 1 o FROM ops.calendar_day_markers m WHERE m.id = mk
                  UNION ALL SELECT m.minutes::text, 2 FROM ops.calendar_day_markers m WHERE m.id = mk
                  UNION ALL SELECT m.shift_date::text, 3 FROM ops.calendar_day_markers m WHERE m.id = mk
                  UNION ALL SELECT coalesce(m.stale_reason, 'fresh'), 4 FROM ops.calendar_day_markers m WHERE m.id = mk) y ORDER BY o);
    w := ARRAY['recompute', 'healed', (nd + 1)::text, '10', nd::text, 'fresh'];`)}
${kase('F3 a stop of the night is finished: the Start is held (M10), never offered to the healer, apply says frozen', `
    a := pg_temp.nsf_mk(${at('nd', '21:20')}, T); b := pg_temp.nsf_mk(${at('nd', '21:30')}, T);
    ${mkStart(1260, 'gid-nsf-3')}
    UPDATE public.visits SET visit_status = 'completed', completed_at = start_at + interval '20 minutes' WHERE id = a;
    ${move('b', 'nd', '23:00')}
    PERFORM ops.fn_judge_starts(ARRAY[nd]);
    j := ops.apply_start_heal(mk, a, (SELECT start_at FROM public.visits WHERE id = a), 59, 28, true);
    s := ARRAY[(EXISTS (SELECT 1 FROM ops.start_heal_candidates() c WHERE c.marker_id = mk))::text, j ->> 'outcome',
               public.fn_start_frozen_any('night', nd, 1260, T)::text];
    w := ARRAY['false', 'not_flagged', 'true'];   -- held, so the judge never flags it and apply has nothing to heal`)}
${kase('F4 a night Start that still matches its first visit is fresh (S5 again, through the new judge)', `
    a := pg_temp.nsf_mk(${at('nd', '21:20')}, T);
    ${mkStart(1260, 'gid-nsf-4')}
    PERFORM ops.fn_judge_starts(ARRAY[nd]);
    s := ARRAY[(SELECT coalesce(stale_reason, 'fresh') FROM ops.calendar_day_markers WHERE id = mk)]; w := ARRAY['fresh'];`)}
${kase('F5 the healed values (12:10 AM on the next date) are fresh; the same minute on the old date is another night, never fresh', `
    a := pg_temp.nsf_mk(${at('nd', '21:20')}, T);
    ${mkStart(1260, 'gid-nsf-5')}
    ${move('a', 'nd + 1', '00:40')}
    UPDATE public.visits SET visit_date = nd + 1 WHERE id = a AND visit_date <> nd + 1;
    PERFORM ops.fn_judge_starts(ARRAY[nd, nd + 1]);
    SELECT * INTO g FROM ops.start_heal_candidates() c WHERE c.marker_id = mk;
    j := ops.apply_start_heal(mk, a, g.first_start_at, 59, 30, true);
    s := ARRAY[j ->> 'to_marker_date', j ->> 'to_minutes',
               (public.fn_start_verdict_shift('night', nd + 1, T, 59, a, 10, 30, NULL) IS NULL)::text,
               coalesce(public.fn_start_verdict_shift('night', nd, T, 59, a, 10, 30, NULL), 'fresh')];
    w := ARRAY[(nd + 1)::text, '10', 'true', 'no timed visit'];`)}
${kase('F7 audit S1: a night Start at 11:50 PM whose first stop is 12:20 AM the next date: moving the stop queues that date for judging (2026-12-02_1500)', `
    a := pg_temp.nsf_mk(${at('nd + 1', '00:20')}, T);
    ${mkStart(1430, 'gid-nsf-7', 30)}
    DELETE FROM ops.start_recheck_queue WHERE marker_date = nd + 1;
    ${move('a', 'nd + 1', '00:50')}
    s := ARRAY[(SELECT count(*) FROM ops.start_recheck_queue WHERE marker_date = nd + 1)::text]; w := ARRAY['1'];`)}
${kase('F6 nothing moved for day Starts: the new verdict and first visit equal the old on every real truck Start on record', `
    n := 0; bad := 0;
    FOR g IN SELECT m.* FROM ops.calendar_day_markers m WHERE m.marker_type = 'start' AND m.vehicle_id IS NOT NULL AND m.employee_id IS NOT NULL
               AND m.shift = 'day' LOOP
      n := n + 1;
      IF public.fn_start_verdict_shift('day', g.marker_date, g.vehicle_id, g.employee_id, g.source_visit_id, g.minutes, g.eta_minutes, g.source_start_at)
         IS DISTINCT FROM public.fn_start_verdict(g.marker_date, g.vehicle_id, g.employee_id, g.source_visit_id, g.minutes, g.eta_minutes, g.source_start_at)
         OR EXISTS (SELECT 1 FROM public.fn_marker_first_visit('day', g.marker_date, g.minutes, g.vehicle_id) x
                    FULL JOIN public.fn_start_first_visit(g.marker_date, g.vehicle_id) y ON x.id = y.id WHERE x.id IS NULL OR y.id IS NULL) THEN
        bad := bad + 1;
      END IF;
    END LOOP;
    -- and every truck-day with a visit in the next 30 days, as if a worked-out Start (20-minute drive, 50 minutes before) sat on it
    FOR g IN SELECT DISTINCT v.visit_date AS d, v.vehicle_id AS t FROM public.visits v
              WHERE v.deleted_at IS NULL AND v.vehicle_id IS NOT NULL
                AND v.visit_date BETWEEN (now() AT TIME ZONE 'America/New_York')::date AND (now() AT TIME ZONE 'America/New_York')::date + 30 LOOP
      n := n + 1;
      SELECT x.id, x.start_at, x.driver_id INTO a, j FROM (SELECT f.id, to_jsonb(f.start_at) AS start_at, f.driver_id FROM public.fn_start_first_visit(g.d, g.t) f) x;
      IF EXISTS (SELECT 1 FROM public.fn_marker_first_visit('day', g.d, 300, g.t) x FULL JOIN public.fn_start_first_visit(g.d, g.t) y ON x.id = y.id
                  WHERE x.id IS NULL OR y.id IS NULL)
         OR public.fn_start_verdict_shift('day', g.d, g.t, 59, a, 300, 20, NULL) IS DISTINCT FROM public.fn_start_verdict(g.d, g.t, 59, a, 300, 20, NULL) THEN
        bad := bad + 1;
      END IF;
    END LOOP;
    IF n = 0 THEN note := 'NOT_RUN no real truck Start or truck-day in the window'; END IF;
    s := ARRAY[bad::text]; w := ARRAY['0'];
    r := r || jsonb_build_object('c', 'F6 day Starts compared', 'ok', true, 'got', n);`)}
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
  console.log(`${notRun ? 'UNKNOWN' : c.ok ? 'PASS' : 'FAIL'}  ${c.c}${c.ok && !notRun ? (c.got !== undefined && !Array.isArray(c.got) ? ' ' + c.got : '') : `  got ${JSON.stringify(c.got)} want ${JSON.stringify(c.want)}${c.note ? ' note ' + c.note : ''}${c.error ? ' error ' + c.error : ''}`}`)
}
console.log(fail ? `${fail} FAILED` : unknown ? 'NO FAILURE, but a case could not run' : `ALL ${out.cases.length} PASS`)
process.exit(fail ? 1 : unknown ? 2 : 0)
