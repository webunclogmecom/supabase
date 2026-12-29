// night_route_jobber_readback.mjs - Trello #255 step 7: does Jobber hold what it should for every night from tonight on?
// READ ONLY (Jobber and the database). For every Calendar-owned, linked, scheduled night visit of a shift date from tonight on
// (the shift date of now in ET), and every night Start of those nights: what Jobber should hold (public.fn_visit_jobber_slot,
// or the real time when there is no slot, as with the mode off; a night Start: its route place, or its real minute) against
// what Jobber holds now, read live by id.
//   JT=$(../Slack/jobber-token.sh) node --env-file=.env scripts/checks/night_route_jobber_readback.mjs          (from Supabase/)
//   ... --backup <file.json>   also writes what Jobber holds now to that file (before a go-live or a kill switch: the
//                              workspace backups/ folder, never this public repo)
// Exit 0 = Jobber matches everything, 1 = a difference, 2 = UNKNOWN (a read failed).
import fs from 'node:fs'
import { needEnv } from '../lib/need-env.mjs'
needEnv('SUPABASE_PAT', 'JT')
const SQL = async (q) => {
  const r = await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', { method: 'POST',
    headers: { Authorization: `Bearer ${process.env.SUPABASE_PAT}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: q }) })
  const t = await r.text(); if (!r.ok) throw new Error(t.slice(0, 600)); return JSON.parse(t)
}
const gql = async (query, variables) => (await fetch('https://api.getjobber.com/api/graphql', { method: 'POST',
  headers: { Authorization: `Bearer ${process.env.JT}`, 'Content-Type': 'application/json', 'X-JOBBER-GRAPHQL-VERSION': '2026-04-16' },
  body: JSON.stringify({ query, variables }) })).json()
const et = (iso) => iso ? new Date(iso).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '-'
const min = (iso) => iso ? Math.floor(Date.parse(iso) / 60000) : null

const rows = await SQL(`
  with t as (select ((now() at time zone 'America/New_York') - interval '6 hours')::date d)
  select 'visit' kind, v.id, c.client_code code, coalesce(vh.name, 'no truck') truck, sh.shift_date, l.source_id gid,
         coalesce(s.slot_start, v.start_at) want_start, coalesce(s.slot_end, v.end_at) want_end, (s.slot_start is not null) routed
    from t, public.visits v
    cross join lateral public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh
    join public.clients c on c.id = v.client_id
    left join public.vehicles vh on vh.id = v.vehicle_id
    join public.entity_source_links l on l.entity_type = 'visit' and l.source_system = 'jobber' and l.entity_id = v.id
    left join lateral (select x.slot_start, x.slot_end from public.fn_visit_jobber_slot(v.id, null) x) s on true
   where v.deleted_at is null and v.visit_status = 'scheduled' and v.source in ('visit-calendar', 'supabase_cron')
     and v.visit_date >= t.d and sh.is_night and sh.shift_date >= t.d
  union all
  select 'start', m.id, null, coalesce(vh.name, '-'), m.shift_date, l.source_id,
         coalesce(z.slot_start, (m.marker_date + make_interval(mins => m.minutes)) at time zone 'America/New_York'),
         coalesce(z.slot_end, (m.marker_date + make_interval(mins => m.minutes + 15)) at time zone 'America/New_York'), z.slot_start is not null
    from t, ops.calendar_day_markers m
    left join public.vehicles vh on vh.id = m.vehicle_id
    join public.entity_source_links l on l.entity_type = 'calendar_day_marker' and l.source_system = 'jobber' and l.entity_id = m.id
    left join lateral (select x.slot_start, x.slot_end from ops.fn_night_chain(m.shift_date, m.vehicle_id, null) x where x.kind = 'start' and x.item_id = m.id) z on true
   where m.marker_type = 'start' and m.shift = 'night' and m.shift_date >= t.d
   order by 5, 4, 7`)

const backup = []
let diff = 0, unknown = 0
for (const r of rows) {
  const q = r.kind === 'visit' ? 'query($id: EncodedId!){ visit(id: $id){ startAt endAt } }' : 'query($id: EncodedId!){ task(id: $id){ startAt endAt } }'
  const j = await gql(q, { id: r.gid })
  const n = j?.data?.[r.kind === 'visit' ? 'visit' : 'task']
  if (!n) { unknown++; console.log(`UNKNOWN ${r.kind} ${r.id} ${r.code ?? ''}: ${j?.errors?.[0]?.message ?? 'no data'}`); continue }
  backup.push({ kind: r.kind, id: r.id, gid: r.gid, startAt: n.startAt, endAt: n.endAt })
  const ok = min(n.startAt) === min(r.want_start) && min(n.endAt) === min(r.want_end)
  if (!ok) diff++
  console.log(`${ok ? 'OK  ' : 'DIFF'} ${r.shift_date} ${r.truck} ${r.kind} ${r.id} ${r.code ?? ''} | should ${et(r.want_start)}-${et(r.want_end)}${r.routed ? ' (route)' : ''} | Jobber ${et(n.startAt)}-${et(n.endAt)}`)
}
const i = process.argv.indexOf('--backup')
if (i > 0) { fs.writeFileSync(process.argv[i + 1], JSON.stringify({ at: new Date().toISOString(), items: backup }, null, 1)); console.log('backup written:', backup.length, 'items') }
console.log(`${rows.length} checked, ${diff} different, ${unknown} unread`)
process.exit(unknown ? 2 : diff ? 1 : 0)
