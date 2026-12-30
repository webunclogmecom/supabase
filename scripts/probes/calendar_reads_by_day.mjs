// calendar_reads_by_day.mjs: how much the two Calendars read, day by day, in the same hours of each day. Read only.
//   node scripts/probes/calendar_reads_by_day.mjs 2026-12-28,2026-12-29,2026-12-30 [11-18]
//   days are Eastern dates; the hours are Eastern too (default 8-18); today's window stops at the last whole minute.
// Why (2026-12-30): since Dec 29, 6:16 PM ET (old Calendar) and 6:50 PM ET (portal) a "visit changed" message reloads only
// what it can change (Fred's pick C1). Per message that was measured in one window (8 reads instead of 15); this counts a
// whole office day, to compare with the days before. Audit: vault Supabase/docs/audits/2026-12-30_audit_of_what_i_stated.md.
// How to read it: the number of open Calendar windows differs from day to day, so compare the RATIOS, not the totals:
//   lists per week read  = reads of the lists a visit cannot change (zones, trucks, drivers, past due) per read of the week
//   heavy per week read  = travel time, grease and hours per read of the week
//   reads per message    = all Calendar reads per "visit changed" message (messages are kept about 3 days only)
// The Calendars are told apart by the page that asked (the request's referer). Our own checks in a browser count too:
// name the hours when sessions were testing, or leave them out with the hours argument.
// Limits (see edge_logs.js): 24 hours per query, 1000 rows, 10 queries a minute per token.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { needEnv } from '../lib/need-env.mjs'
needEnv('SUPABASE_PAT', 'SUPABASE_PROJECT_ID')
const days = (process.argv[2] || '').split(',').filter(Boolean)
const [h0, h1] = (process.argv[3] || '8-18').split('-').map(Number)
if (!days.length || !(h1 > h0)) { console.log('use: node scripts/probes/calendar_reads_by_day.mjs 2026-12-29,2026-12-30 [11-18]'); process.exit(2) }
// an Eastern clock time as a UTC instant, whatever the season
const et = (day, hour) => { let t = Date.parse(`${day}T${String(hour).padStart(2, '0')}:00:00Z`); for (let i = 0; i < 3; i++) { const shown = new Date(t).toLocaleString('sv-SE', { timeZone: 'America/New_York' }).replace(' ', 'T') + 'Z'; t += Date.parse(`${day}T${String(hour).padStart(2, '0')}:00:00Z`) - Date.parse(shown) } return t }
const iso = (t) => new Date(t).toISOString().replace('.000Z', 'Z')
const STATIC = ['zones', 'zones_with_usage', 'v_calendar_truck', 'v_calendar_driver', 'v_client_past_due']
const HEAVY = ['rpc/calendar_drive_days', 'rpc/calendar_grease_estimates', 'rpc/calendar_hours_estimates']
const OTHER = ['v_calendar_visit', 'calendar_tasks', 'v_visit_requests', 'v_visit_team', 'v_calendar_push_health_by_visit', 'v_calendar_task_jobber_drift', 'calendar_day_markers', 'rpc/night_route_slots', 'v_calendar_visit_detail']
const ALL = new Set([...STATIC, ...HEAVY, ...OTHER])
const sql = async (query) => { const r = await fetch(`https://api.supabase.com/v1/projects/${process.env.SUPABASE_PROJECT_ID}/database/query`, { method: 'POST', headers: { Authorization: `Bearer ${process.env.SUPABASE_PAT}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) }); if (!r.ok) throw new Error('database HTTP ' + r.status); return r.json() }
const Q = `select multiIf(position(log_attributes['request.headers.referer'],'https://calendar.unclogme.app')=1,'old',position(log_attributes['request.headers.referer'],'https://ops.unclogme.app')=1,'portal','other') app, replaceOne(log_attributes['request.path'],'/rest/v1/','') p, count() n, countIf(toInt32OrZero(log_attributes['response.status_code'])>=500) e5 from logs where source='edge_logs' and position(log_attributes['request.path'],'/rest/v1/')=1 and log_attributes['request.method']<>'OPTIONS' group by app, p order by n desc limit 900`
const out = []
for (const day of days) {
  const from = et(day, h0), to = Math.min(et(day, h1), Math.floor(Date.now() / 60000) * 60000)
  if (to <= from) { console.log(day, 'has not reached', h0 + ':00 ET yet'); continue }
  const file = path.join(os.tmpdir(), `calendar-reads-${day}.json`)
  try { execFileSync(process.execPath, [path.resolve(import.meta.dirname, 'edge_logs.js'), Q, file, iso(from), iso(to)], { stdio: ['ignore', 'ignore', 'pipe'] }) }
  catch (e) { console.log(`COULD NOT RUN for ${day}: the logs reader stopped with code ${e.status} (3 = too many rows, 1 = the logs did not answer). Nothing is proven for that day.`); continue }
  const j = JSON.parse(fs.readFileSync(file, 'utf8')); const rows = j.result || j
  if (!Array.isArray(rows) || !rows.length) { console.log(day, 'no log lines: the logs are kept 7 days'); continue }
  const of = (apps, names) => rows.filter((r) => apps.includes(r.app) && names.includes(r.p)).reduce((a, r) => a + Number(r.n), 0)
  const cal = ['old', 'portal']
  const week = of(cal, ['v_calendar_visit']), stat = of(cal, STATIC), heavy = of(cal, HEAVY), all = rows.filter((r) => cal.includes(r.app) && ALL.has(r.p)).reduce((a, r) => a + Number(r.n), 0)
  const m = await sql(`select count(*) filter (where topic='inval:visits') visits, count(*) filter (where topic='inval:clients') clients from realtime.messages where inserted_at >= timestamp '${iso(from).replace('T', ' ').replace('Z', '')}' and inserted_at < timestamp '${iso(to).replace('T', ' ').replace('Z', '')}' and (payload->>'op') is distinct from 'TEST'`).catch(() => [{}])
  const oldest = (await sql(`select min(inserted_at) o from realtime.messages`).catch(() => [{}]))[0]?.o
  const kept = oldest && Date.parse(String(oldest).replace(' ', 'T') + 'Z') <= from
  const msgs = kept ? Number(m[0]?.visits ?? 0) : null
  out.push({ day, hours: `${h0}:00 to ${new Date(to).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' })} ET`, week, lists: stat, heavy, calendarReads: all, oldCalendar: rows.filter((r) => r.app === 'old' && ALL.has(r.p)).reduce((a, r) => a + Number(r.n), 0), portal: rows.filter((r) => r.app === 'portal' && ALL.has(r.p)).reduce((a, r) => a + Number(r.n), 0), visitMessages: msgs, clientMessages: kept ? Number(m[0]?.clients ?? 0) : null, listsPerWeekRead: week ? +(stat / week).toFixed(2) : null, heavyPerWeekRead: week ? +(heavy / week).toFixed(2) : null, readsPerMessage: msgs ? +(all / msgs).toFixed(1) : null, allDataApi: rows.reduce((a, r) => a + Number(r.n), 0), failed5xx: rows.reduce((a, r) => a + Number(r.e5), 0) })
  await new Promise((r) => setTimeout(r, 6500)) // 10 log queries a minute per token
}
console.log('day        | hours                 | week reads | lists | heavy | Calendar reads (old / portal) | visit msgs | lists per week read | heavy per week read | reads per msg | all Data API | failed')
for (const o of out) console.log([o.day, o.hours.padEnd(21), String(o.week).padStart(10), String(o.lists).padStart(5), String(o.heavy).padStart(5), `${o.calendarReads} (${o.oldCalendar} / ${o.portal})`.padStart(29), String(o.visitMessages ?? 'not kept').padStart(10), String(o.listsPerWeekRead).padStart(19), String(o.heavyPerWeekRead).padStart(19), String(o.readsPerMessage ?? '-').padStart(13), String(o.allDataApi).padStart(12), String(o.failed5xx).padStart(6)].join(' | '))
console.log(JSON.stringify(out))
