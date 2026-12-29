// night_guard_ready.mjs - Trello #255: may night_guard_from be set? (plan section 11, "Gates for phase 2"). READ ONLY.
//   node --env-file=.env scripts/checks/night_guard_ready.mjs [YYYY-MM-DD]           (from Supabase/; needs gh signed in)
//   With a date: also lists every night visit (Calendar-owned, linked, scheduled) of a shift date on or after it whose time
//   in Jobber differs from ours TODAY. From the minute the guard date is set, each of those is put back with nobody
//   choosing, so a person settles each first; the gate needs 0.
// It checks: (1) each deployed edge function holds its #255 needle (a deploy can say Deployed without updating);
// (2) the completion job has run successfully on GitHub since its #255 change (8714c7db); (3) the DB objects and the
// switches, printed as they are; (4) with a date, the differences above. Exit 0 = ready, 1 = not ready, 2 = UNKNOWN.
import { execSync } from 'node:child_process'
import { needEnv } from '../lib/need-env.mjs'
needEnv('SUPABASE_PAT')

const PAT = process.env.SUPABASE_PAT
const REF = 'wbasvhvvismukaqdnouk'
const date = process.argv[2]
if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) { console.log('UNKNOWN: the date must be YYYY-MM-DD'); process.exit(2) }
const api = async (path) => { const r = await fetch(`https://api.supabase.com/v1/projects/${REF}${path}`, { headers: { Authorization: 'Bearer ' + PAT } }); if (!r.ok) throw new Error(path + ' ' + r.status); return r }
const sql = async (query) => {
  const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, { method: 'POST', headers: { Authorization: 'Bearer ' + PAT, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) })
  const t = await r.text(); if (!r.ok) throw new Error('sql ' + r.status + ' ' + t.slice(0, 300)); return JSON.parse(t)
}
const results = []
const row = (ok, what, detail = '') => { results.push(ok); console.log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : 'UNKNOWN'}  ${what}${detail ? '  ' + detail : ''}`) }

// (1) needles in the deployed bodies (spaces removed on both sides)
// 2026-12-29 (Fred: "Give it the texts the two functions hold today"): #275 (1960680f, Dec 8) took 'night_route_guard' out of
// the drift run and "Night visits keep the Calendar's time" out of adopt on purpose, so this gate read NOT READY for three
// weeks. Their texts of today: 'jobber_night_moved' is missing from the drift run before #275, and the last text of each
// line from both functions before 2026-12-22 (274cd828), so an older deploy of either still FAILS here.
const NEEDLES = {
  'jobber-push-visit': ['fn_visit_jobber_slot', 'fn_record_schedule_sent', 'schedule:guarded-kept'],
  'sync-jobber-visit-drift': ['fn_schedule_is_our_stale_send', 'jobber_night_moved', 'fn_night_guard_facts', 'minuteOf(f.expected_start)'],
  'webhook-jobber': ['fn_schedule_is_our_stale_send'],
  'adopt-visit-from-jobber': ['fn_schedule_is_our_stale_send', 'fn_request_jobber_push'],
  'push-visit-to-jobber': ['fn_visit_jobber_slot'],
  'save-calendar-visit': ['fn_record_schedule_sent'],
  'sync-jobber-upcoming-visits': ['12 * 3600_000'],
}
for (const [fn, needles] of Object.entries(NEEDLES)) {
  try {
    const body = (await (await api(`/functions/${fn}/body`)).text()).replace(/\s+/g, '')
    const missing = needles.filter((n) => !body.includes(n.replace(/\s+/g, '')))
    row(missing.length === 0, `deployed ${fn}`, missing.length ? 'missing: ' + missing.join(', ') : '')
  } catch (e) { row(null, `deployed ${fn}`, String(e.message)) }
}

// (2) the completion job ran since its change
try {
  const since = '2026-12-01T18:33:39Z'
  let ran = false
  for (const wf of ['daily-jobber-completion-reconcile.yml', 'frequent-jobber-completion-reconcile.yml']) {
    const runs = JSON.parse(execSync(`gh run list --repo webunclogmecom/supabase --workflow ${wf} --limit 20 --json createdAt,conclusion`, { encoding: 'utf8' }))
    if (runs.some((r) => r.conclusion === 'success' && r.createdAt > since)) ran = true
  }
  row(ran, 'the completion job ran successfully since its #255 change', ran ? '' : 'GitHub runs these every 4 to 8 hours: wait')
} catch (e) { row(null, 'the completion job ran since its #255 change', 'gh: ' + String(e.message).slice(0, 120)) }

// (3) the DB objects and the switches
try {
  const [s] = await sql(`select json_build_object(
    'objects', (select count(*) from pg_proc where proname in ('fn_visit_shift','fn_night_chain_plan','fn_night_chain','fn_visit_jobber_slot','fn_record_schedule_sent','fn_visit_guarded','fn_schedule_is_our_stale_send','fn_night_guard_facts','fn_night_route_slack_claim')),
    'switches', (select json_object_agg(key, value) from public.app_config where key in ('night_chain_mode','night_chain_from','night_guard_from','night_guard_slack')),
    'sent_rows', (select count(*) from sync.jobber_schedule_sent)) r`)
  row(Number(s.r.objects) === 9, 'the 9 database functions exist', `switches ${JSON.stringify(s.r.switches)}; sent records ${s.r.sent_rows}`)
} catch (e) { row(null, 'database objects', String(e.message)) }

// (4) with a date: night visits whose Jobber time differs today (live read of Jobber, one visit at a time)
if (date) {
  try {
    const cands = await sql(`select v.id, c.client_code, v.start_at, v.end_at, l.source_id gid, sh.shift_date
      from public.visits v join public.clients c on c.id = v.client_id
      join public.entity_source_links l on l.entity_type = 'visit' and l.source_system = 'jobber' and l.entity_id = v.id
      cross join lateral public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh
      where v.deleted_at is null and v.visit_status = 'scheduled' and v.source in ('visit-calendar','supabase_cron')
        and sh.is_night and sh.shift_date >= '${date}' order by v.start_at`)
    const tokenRow = (await sql(`select access_token from public.webhook_tokens where source_system = 'jobber'`))[0]
    const differs = []
    for (const c of cands) {
      const r = await fetch('https://api.getjobber.com/api/graphql', { method: 'POST', headers: { Authorization: 'Bearer ' + tokenRow.access_token, 'Content-Type': 'application/json', 'X-JOBBER-GRAPHQL-VERSION': '2026-04-16' },
        body: JSON.stringify({ query: `{ visit(id:"${c.gid}"){ startAt endAt } }` }) })
      const j = await r.json()
      const js = j?.data?.visit?.startAt
      if (!js || Math.abs(new Date(js) - new Date(c.start_at)) >= 60_000) differs.push(`${c.id} ${c.client_code} night of ${c.shift_date}: ours ${c.start_at}, Jobber ${js ?? 'none'}`)
      await new Promise((s) => setTimeout(s, 300))
    }
    row(differs.length === 0, `night visits from ${date} whose Jobber time differs (${cands.length} checked)`, differs.length ? '\n    ' + differs.join('\n    ') : '')
  } catch (e) { row(null, 'night visits whose Jobber time differs', String(e.message)) }
} else {
  console.log('(give a proposed guard date to list the night visits a person must settle first)')
}

const ready = results.every((x) => x === true)
console.log(ready ? 'READY' : results.some((x) => x === false) ? 'NOT READY' : 'UNKNOWN')
process.exit(ready ? 0 : results.some((x) => x === false) ? 1 : 2)
