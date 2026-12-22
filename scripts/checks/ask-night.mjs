// Ask counts a planned visit in the same night as the Calendar, and a done one in the night the truck arrived (ops.ask_night, 2026-12-22: before,
// "tomorrow" was 8 visits in Ask and 10 in the Calendar). Reads only. Run from Supabase/: node scripts/checks/ask-night.mjs
import fs from 'node:fs'
const pat = fs.readFileSync('.env', 'utf8').match(/^SUPABASE_PAT=(.*)$/m)[1].trim().replace(/^['"]|['"]$/g, '')
const NIGHT = 'ops.ask_night(v.visit_status, v.actual_arrival_at, v.visit_date, v.start_at, v.end_at, v.placed_in)', ARR = `(v.actual_arrival_at at time zone 'America/New_York')`
const r = await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', { method: 'POST', headers: { Authorization: 'Bearer ' + pat, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: `
  select count(*) filter (where v.visit_status = 'scheduled')::int planned,
    count(*) filter (where v.visit_status = 'scheduled' and not public.fn_visit_own_morning(v.start_at, v.placed_in) and ${NIGHT} is distinct from c.shift_date)::int planned_off,
    count(*) filter (where v.visit_status = 'scheduled' and v.visit_date is distinct from c.shift_date)::int control,
    count(*) filter (where v.visit_status = 'completed' and extract(hour from ${ARR}) < 6 and not public.fn_visit_own_morning(v.start_at, v.placed_in) and ${NIGHT} <> ${ARR}::date - 1)::int done_off,
    (select count(*)::int from pg_proc where pronamespace = 'ops'::regnamespace and proname in ('ask_list_visits', 'ask_visit_totals') and prosrc ~ 'visit_date between') old_filter
  from public.visits v join ops.v_calendar_visit c on c.id = v.id where v.deleted_at is null and v.visit_date >= current_date - 90` }) })
const [x] = await r.json(), bad = !x?.planned || x.planned_off || x.done_off || x.old_filter || !x.control // the control: the old rule must differ, or this check sees nothing
console.log(bad ? 'FAIL' : 'OK', JSON.stringify(x)); process.exit(bad ? 1 : 0)
