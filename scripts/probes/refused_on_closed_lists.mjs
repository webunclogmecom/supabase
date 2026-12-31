// After a read right was taken away from signed-in people: did anyone get refused on one of those lists?
// (Fred, 2026-12-30: 25 lists that nothing touches lost their signed-in read right, after client.v_derm_no_recipient the same day;
// 9 more views followed at 7:21 PM ET, 2026-12-31T00:21:40Z. The default "since" below is the earliest of the three changes.)
//   node --env-file=.env scripts/probes/refused_on_closed_lists.mjs [since, ISO; default 2026-12-30T22:32:00Z, the minute of the change]
// READ ONLY. The names come from the one place that holds them: the "closed" list of scripts/checks/unused_rights_stay_away.sql.
// It asks the request log, one day per question (7 days are kept), for requests made with a person's token:
//   1. on one of the closed lists, whatever the answer  ->  any line means somebody does read it: look, and give the right back
//      (GRANT SELECT ON <schema.name> TO authenticated; the rollback file of the migration holds every line)
//   2. answered 401 or 403 anywhere, to compare         ->  a refusal on ANOTHER list can be a list that reads a closed one
// Exit 0 = nobody asked for a closed list. Exit 1 = somebody did, or the log could not be read. The log keeps the address, not the
// schema: a closed name that also lives in another schema shows that other list's reads too (answer 200), which is not a refusal.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const { SUPABASE_PROJECT_ID: REF, SUPABASE_PAT: PAT } = process.env
if (!REF || !PAT) { console.error('COULD NOT RUN: run it with node --env-file=.env (SUPABASE_PROJECT_ID, SUPABASE_PAT)'); process.exit(2) }
const here = path.dirname(fileURLToPath(import.meta.url))
const check = fs.readFileSync(path.join(here, '../checks/unused_rights_stay_away.sql'), 'utf8')
const closed = [...check.slice(check.indexOf('closed(o) as (values'), check.indexOf('), lst as')).matchAll(/\('([a-z_0-9]+)\.([a-z_0-9]+)'\)/g)].map((m) => ({ schema: m[1], name: m[2] }))
if (closed.length < 20) { console.error('COULD NOT RUN: the closed list was not found in unused_rights_stay_away.sql'); process.exit(2) }
const since = new Date(process.argv[2] ?? '2026-12-30T22:32:00Z')
if (Number.isNaN(since.getTime())) { console.error('the first word must be a time like 2026-12-30T22:32:00Z'); process.exit(2) }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const iso = (t) => new Date(t).toISOString().replace(/\.\d+Z/, 'Z'), A = (k) => `log_attributes['${k}']`
async function log(sql, a, b) {
  for (let i = 0; ; i++) {
    const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/analytics/endpoints/logs?` + new URLSearchParams({ sql, iso_timestamp_start: iso(a), iso_timestamp_end: iso(b) }), { headers: { Authorization: `Bearer ${PAT}` } })
    if (r.status === 429 && i < 3) { await sleep(61e3); continue }
    const j = await r.json().catch(() => null)
    if (!r.ok || !j || j.error) throw new Error(`the request log answered ${r.status} ${JSON.stringify(j?.error ?? '').slice(0, 200)}`)
    if ((j.result ?? []).length >= 1000) throw new Error('a log answer has 1000 lines: it was cut')
    return j.result ?? []
  }
}
const end = Math.floor(Date.now() / 60e3) * 60e3, start = Math.max(Math.floor(since.getTime() / 60e3) * 60e3, end - 7 * 864e5)
const PERSON = `${A('request.sb.jwt.authorization.payload.role')} = 'authenticated'`, HOST = `domain(${A('request.headers.referer')})`
const names = closed.map((c) => c.name).join('|'), onClosed = [], refused = []
let people = 0
try {
  for (let a = start; a < end; a += 864e5) {
    const b = Math.min(a + 864e5, end)
    onClosed.push(...await log(`select extract(${A('request.path')}, '^/rest/v1/([^/?]+)$') name, ${A('response.status_code')} status, ${HOST} host, count() calls from logs where source = 'edge_logs' and match(${A('request.path')}, '^/rest/v1/(${names})$') and ${PERSON} group by name, status, host order by calls desc limit 1000`, a, b))
    refused.push(...await log(`select extract(${A('request.path')}, '^/rest/v1/(.+)$') what, ${A('response.status_code')} status, ${HOST} host, count() calls from logs where source = 'edge_logs' and match(${A('request.path')}, '^/rest/v1/') and ${PERSON} and ${A('response.status_code')} in ('401', '403') group by what, status, host order by calls desc limit 1000`, a, b))
    people += Number((await log(`select count() calls from logs where source = 'edge_logs' and match(${A('request.path')}, '^/rest/v1/') and ${PERSON}`, a, b))[0]?.calls ?? 0)
  }
} catch (e) { console.error('COULD NOT RUN:', e.message); process.exit(1) }

const et = (t) => new Date(t).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
console.log(`${closed.length} closed lists. Window: ${et(start)} to ${et(end)} ET. Requests made with a person's login in it: ${people.toLocaleString('en-US')}`)
if (!people) console.log('⚠ nobody was signed in during this window: "nobody asked" proves nothing yet. Run it again after a working day.')
const fold = (rows, key) => Object.values(rows.reduce((m, x) => { const k = `${x[key]}|${x.status}|${x.host}`; (m[k] ??= { ...x, calls: 0 }).calls += Number(x.calls); return m }, {})).sort((a, b) => b.calls - a.calls)
const asked = fold(onClosed, 'name'), bad = asked.filter((x) => Number(x.status) >= 400)
console.log(`\n1. Asked for a closed list with a person's login: ${asked.length ? '' : 'nobody'}`)
for (const x of asked) console.log(`   ${Number(x.status) >= 400 ? 'REFUSED' : 'answered'} ${x.status}  ${x.name}  x${x.calls}  from ${x.host || '(no page address)'}  ${closed.filter((c) => c.name === x.name).map((c) => c.schema + '.' + c.name).join(', ')}`)
const other = fold(refused, 'what').filter((x) => !closed.some((c) => c.name === x.what))
console.log(`\n2. Refused anywhere else (401 or 403), to read by eye: ${other.length ? '' : 'none'}`)
for (const x of other.slice(0, 25)) console.log(`   ${x.status}  ${x.what}  x${x.calls}  from ${x.host || '(no page address)'}`)
if (bad.length) console.log(`\n🛑 ${bad.length} refused line(s) on a closed list: somebody reads it. Give it back (GRANT SELECT ON <schema.name> TO authenticated), take it out of the closed list of the check, and say so in docs/audits/2026-12-30_signed_in_read_rights_sweep.md.`)
else console.log('\nNobody was refused on a closed list.')
process.exitCode = bad.length ? 1 : 0
