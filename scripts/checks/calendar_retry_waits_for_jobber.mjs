// calendar_retry_waits_for_jobber.mjs (Fred, 2026-12-19): while Jobber itself is down (maintenance, 5xx, its waiting room) a
// visit's automatic retry goes on every 10 minutes and no try is counted; a real refusal still stops after 4 tries.
// Runs public.fn_calendar_push_auto_retry() on 112-YA's visit 9239, each case in its own transaction that rolls back:
// nothing is saved and nothing is sent (pg_net rolls back with it).
//   node scripts/checks/calendar_retry_waits_for_jobber.mjs            healthy = every line PASS, exit 0
//   CONTROL=1 node scripts/checks/calendar_retry_waits_for_jobber.mjs  Jobber's outage reworded: the first two must FAIL
import fs from 'node:fs'
const PAT = fs.readFileSync(new URL('../../.env', import.meta.url), 'utf8').match(/^SUPABASE_PAT=["']?([^"'\r\n]+)/m)[1]
const sql = async (query) => {
  const r = await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', { method: 'POST', headers: { Authorization: `Bearer ${PAT}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) })
  return r.json()
}
const DOWN = process.env.CONTROL ? 'something else' : 'token refresh failed 429: {"error":"maintenance","message":"Jobber is temporarily unavailable for maintenance."}'
const BUSY = process.env.CONTROL ? 'something else' : 'GraphQL: [{"message":"Service Unavailable"}]'
const LOCK = 'visitEditSchedule: [{"message":"deadlock detected"}]'
let bad = 0
for (const [name, detail, tries, want] of [
  ['maintenance after 4 tries: tried again, not counted', DOWN, 4, '4 pending 10'],
  ['"Service Unavailable" after 4 tries: tried again, not counted', BUSY, 4, '4 pending 10'],
  ['a deadlock after 1 try: counted', LOCK, 1, '2 pending 5'],
  ['a deadlock after 4 tries: given up', LOCK, 4, '4 exhausted null'],
]) {
  const r = await sql(`begin; set local lock_timeout = '3s';
    insert into public.visit_sync_flags (visit_id, reason, detail, attempts, next_attempt_at, resolved_at, auto_retry_state)
    values (9239, 'push_exception', '${detail}', ${tries}, null, null, 'pending')
    on conflict (visit_id) do update set reason = excluded.reason, detail = excluded.detail, attempts = excluded.attempts,
      next_attempt_at = null, resolved_at = null, auto_retry_state = 'pending';
    select public.fn_calendar_push_auto_retry();
    select attempts, auto_retry_state st, round(extract(epoch from next_attempt_at - now()) / 60)::int mins
      from public.visit_sync_flags where visit_id = 9239;
    rollback;`)
  const got = Array.isArray(r) && r[0] ? `${r[0].attempts} ${r[0].st} ${r[0].mins}` : JSON.stringify(r).slice(0, 200)
  if (got !== want) bad++
  console.log(got === want ? 'PASS' : 'FAIL', name, got === want ? '' : `(got ${got}, want ${want})`)
}
process.exitCode = bad ? 1 : 0
