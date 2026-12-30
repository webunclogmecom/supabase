// watchdog_rule_replay.mjs: the watchdog's rules, run again over its own stored readings (public.sync_log, source db-watchdog).
//   node scripts/checks/watchdog_rule_replay.mjs            read only; prints what would have been posted and checks the known days
// Why (2026-12-30, Fred's default of Dec 29: alert at 110% reserved memory, no "back to normal" while swap is over 70% full):
// a change of rule is judged on what really happened, not on a guess. It uses the watchdog's own problems() and title(), so a
// later change of a limit shows here. Run it after any change to scripts/watchdog/db_watchdog.js.
// What must hold (exit 1 otherwise):
//   - Dec 21, 1:30 PM ET and Dec 29, 1:40 PM ET are told (the rules before said nothing: free memory was over 30%);
//   - Dec 29: no "back to normal" between 2:00 PM and the restart at 2:25 PM (the rules before said it at 2:05 and 2:15 PM);
//   - Dec 11 to 12 (70 MB left in swap, memory free) and Dec 9 (three health-page blips) stay silent.
// shortcut: the stored reading has no swap size, the server's is 1 GiB on every plan; change SWAP if that changes.
import { createRequire } from 'node:module'
import { needEnv } from '../lib/need-env.mjs'
needEnv('SUPABASE_PAT', 'SUPABASE_PROJECT_ID')
const { problems, newKinds, LIM } = createRequire(import.meta.url)('../watchdog/db_watchdog.js')
const SWAP = 1073.74e6
const sql = async (query) => {
  const r = await fetch(`https://api.supabase.com/v1/projects/${process.env.SUPABASE_PROJECT_ID}/database/query`, { method: 'POST', headers: { Authorization: `Bearer ${process.env.SUPABASE_PAT}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) })
  if (!r.ok) { console.log(`COULD NOT RUN: the database answered HTTP ${r.status}. Nothing is proven.`); process.exit(2) }
  return r.json()
}
let rows = []
for (let off = 0; ; off += 4000) {
  const page = await sql(`select started_at at, details->'reading' r, details->>'action' a from public.sync_log where sync_source='db-watchdog' and coalesce((details->>'test')::boolean,false)=false and started_at >= '2026-12-09' order by started_at offset ${off} limit 4000`)
  rows = rows.concat(page)
  if (page.length < 4000) break
}
if (rows.length < 1000) { console.log(`COULD NOT RUN: only ${rows.length} stored readings. Nothing is proven.`); process.exit(2) }
// two copies of the watchdog have run since Dec 21: one reading per 5 minutes is what one copy sees
const seen = new Set(), one = []
for (const x of rows) { const slot = Math.floor(Date.parse(x.at) / 300000); if (x.r && !seen.has(slot)) { seen.add(slot); one.push({ t: Date.parse(x.at), r: x.r, a: x.a }) } }
const toS = (r) => ({ health: (r.unhealthy || []).map((name) => ({ name, healthy: false })), metricsWhy: r.metricsWhy || null, memTotal: r.memFreePct != null ? 100 : null, memAvail: r.memFreePct, swapUsed: r.swapMb != null ? r.swapMb * 1e6 : null, swapTotal: SWAP, committed: r.commitPct, commitLimit: r.commitPct != null ? 100 : null, conns: r.conns, pgUp: 1 })
const et = (t) => new Date(t).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const st = {}, posts = []
let prevSwap = null
for (const x of one) {
  const p = problems(toS(x.r)), kinds = p.map((k) => k.k)
  const rebooted = prevSwap != null && prevSwap > 300 && x.r.swapMb === 0 // the stored reading has no start time: a swap that empties at once is a restart
  prevSwap = x.r.swapMb ?? prevSwap
  if (p.length && !st.since) { posts.push({ t: x.t, what: 'alert', kinds }); Object.assign(st, { since: x.t, lastPost: x.t }) }
  else if (p.length && newKinds(st, p).length) { posts.push({ t: x.t, what: 'again', kinds: newKinds(st, p) }); st.lastPost = x.t }
  else if (p.length && x.t - st.lastPost >= LIM.remindMin * 60000 - 30000) { posts.push({ t: x.t, what: 'reminder', kinds }); st.lastPost = x.t }
  else if (!p.length && st.since) { posts.push({ t: x.t, what: rebooted ? 'back to normal, after a restart' : 'back to normal', mins: Math.round((x.t - st.since) / 60000) }); delete st.since; delete st.kinds }
  if (st.since) st.kinds = kinds
}
const was = rows.filter((x) => x.a && x.a !== 'none').reduce((a, x) => ((a[x.a] = (a[x.a] || 0) + 1), a), {})
console.log(`${one.length} readings, ${et(one[0].t)} to ${et(one[one.length - 1].t)} ET. Posted at the time (both copies): ${JSON.stringify(was)}`)
console.log('With the rules as they are now:')
for (const p of posts) if (p.what !== 'reminder') console.log(`  ${et(p.t).padEnd(18)} ${p.what}${p.kinds ? ': ' + p.kinds.join(', ') : ''}${p.mins != null ? ` (it lasted ${p.mins} minutes)` : ''}`)
console.log(`  and ${posts.filter((p) => p.what === 'reminder').length} reminders`)
const at = (iso) => Date.parse(iso), red = posts.filter((p) => p.what === 'alert' || p.what === 'again')
const near = (iso, min = 10) => red.some((p) => Math.abs(p.t - at(iso)) <= min * 60000)
const between = (a, b, what) => posts.filter((p) => p.t >= at(a) && p.t <= at(b) && p.what.startsWith(what))
const checks = [
  ['Dec 21, 1:30 PM ET is told', near('2026-12-21T18:30:00Z')],
  ['Dec 29, 1:40 PM ET is told', near('2026-12-29T18:40:00Z')],
  ['Dec 29, 2:00 PM ET is told', near('2026-12-29T19:00:00Z')],
  ['Dec 15, 22 and 28 are told, as before', near('2026-12-15T16:10:00Z') && near('2026-12-22T21:40:00Z') && near('2026-12-28T19:35:00Z')],
  ['Dec 29: no "back to normal" from 2:00 PM to the restart', between('2026-12-29T19:00:00Z', '2026-12-29T19:24:00Z', 'back to normal').length === 0],
  ['Dec 9 and Dec 11 to 12 stay silent', posts.filter((p) => p.t >= at('2026-12-09T00:00:00Z') && p.t < at('2026-12-13T05:00:00Z')).length === 0],
  ['no alert lasts more than 3 hours', posts.filter((p) => p.mins > 180).length === 0 && !(st.since && Date.now() - st.since > 3 * 3600000)],
]
let bad = 0
for (const [name, ok] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`); if (!ok) bad++ }
process.exit(bad ? 1 : 0)
