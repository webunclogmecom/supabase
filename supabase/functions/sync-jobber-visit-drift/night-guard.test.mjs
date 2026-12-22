// Trello #255 step 4c: the drift run's guard paths (plan section 6), offline.
//   node --test supabase/functions/sync-jobber-visit-drift/night-guard.test.mjs        (from Supabase/)
//   HANDLER_SOURCE=<older index.ts> node --test ...   the control: on the body before #255, every case but the slack one
//   must FAIL (that body adopts our own stale value, adopts a guarded visit, adopts in flight, and compares a route visit
//   with its real time). On the body before #275 (2026-12-08, it put a moved night visit back and posted), the two #275 cases
//   and the no-post case must FAIL.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const handlerUrl = new URL('./index.ts', import.meta.url).href
const shared = (f) => new URL(`../_shared/${f}`, import.meta.url).href
const source = readFileSync(process.env.HANDLER_SOURCE || new URL(handlerUrl), 'utf8')
let serve, fx
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('https://esm.sh/@supabase/')) return { url: 'data:text/javascript,export const createClient = () => globalThis.__driftFixture', shortCircuit: true }
    if (context.parentURL === handlerUrl && new URL(specifier, handlerUrl).href === shared('service-caller.ts')) return { url: 'data:text/javascript,export const isSecretKeyCaller = () => true', shortCircuit: true }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url === handlerUrl) return { format: 'module', source: stripTypeScriptTypes(source), shortCircuit: true }
    if (url.endsWith('.ts')) return { format: 'module', source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8')), shortCircuit: true }
    return next(url, context)
  },
})
globalThis.Deno = { env: { get: (k) => (k === 'SLACK_BOT_TOKEN' ? 'xoxb-fake' : 'fixture') }, serve: (h) => { serve = h } }
globalThis.__driftFixture = { from: (...a) => fx.from(...a), rpc: (...a) => fx.rpc(...a) }
try { await import('./index.ts') } finally { hook.deregister() }

const D = '2026-12-19'
const cand = (o) => ({ id: 11, visit_date: D, start_at: '2026-12-19T15:00:00Z', end_at: '2026-12-19T15:30:00Z', jobber_gid: 'gid-11', sync_state: 'confirmed', ...o })
// facts for a guarded night visit expected at 9:00 PM (02:00Z), last sent 5 minutes ago
const facts = (o) => ({ visit_id: 11, visit_date: D, shift_date: D, vehicle_id: 3, truck: 'David', client_code: '112-YA', client_name: 'Test client', test: true,
  guarded: true, chained: false, settled: true, expected_start: '2026-12-20T02:00:00Z', expected_end: '2026-12-20T02:30:00Z', expected_all_day: false,
  sent_start: '2026-12-20T02:00:00Z', sent_end: '2026-12-20T02:30:00Z', sent_all_day: false, sent_at: new Date(Date.now() - 300_000).toISOString(), route: [], ...o })

function fixture(t, { cands, jobberPage, jobberById = [], stale = false, lastEdit = null, guardFacts = null, slack = 'off' }) {
  const calls = { pushes: [], adopts: [], events: [], eventUpdates: [], claims: [], slack: [], runLog: null }
  let byIdReads = 0
  fx = {
    async rpc(name, args) {
      if (name === 'calendar_visit_drift_candidates') return { data: cands, error: null }
      if (name === 'fn_record_visit_schedule_observations') return { error: null }
      if (name === 'fn_schedule_is_our_stale_send') return { data: stale, error: null }
      if (name === 'visit_last_schedule_edit') return { data: lastEdit ? [lastEdit] : [], error: null }
      if (name === 'visit_last_office_schedule_edit' || name === 'fn_jobber_visit_schedule_interval') return { data: [], error: null }
      if (name === 'fn_request_jobber_push') { calls.pushes.push(args); return { error: null } }
      if (name === 'adopt_visit_schedule_from_jobber') { calls.adopts.push(args); return { data: true, error: null } }
      if (name === 'fn_night_guard_facts') return { data: guardFacts, error: null }
      if (name === 'fn_night_route_slack_claim') {
        calls.claims.push(args)
        const ev = calls.events.at(-1)
        return { data: { ...ev, ...calls.eventUpdates.at(-1)?.details, nth: 1, thread_ts: null }, error: null }
      }
      throw new Error('unexpected rpc ' + name)
    },
    from(table) {
      const q = {
        _ins: null,
        select() { return this }, eq() { return this },
        insert(row) {
          if (table === 'sync_log' && row.sync_source === 'night_route_guard') calls.events.push(row.details)
          else if (table === 'sync_log') calls.runLog = row
          this._ins = row; return this
        },
        update(p) { if (table === 'sync_log') calls.eventUpdates.push(p); return this },
        async single() {
          if (table === 'webhook_tokens') return { data: { access_token: 'tok', expires_at: '2099-01-01T00:00:00Z' } }
          return { data: { id: 900 }, error: null }
        },
        async maybeSingle() { return { data: table === 'app_config' ? { value: slack } : null } },
        then(resolve) { return resolve({ data: null, error: null }) },
        catch() { return this },
      }
      return q
    },
  }
  t.mock.method(globalThis, 'fetch', async (url, req) => {
    if (String(url).startsWith('https://slack.com/api/auth.test')) return new Response('{}', { headers: { 'x-oauth-scopes': 'chat:write' } })
    if (String(url).startsWith('https://slack.com/api/chat.postMessage')) { calls.slack.push(JSON.parse(req.body)); return Response.json({ ok: true, ts: '1.2' }) }
    const { query } = JSON.parse(req.body)
    if (query.includes('visits(first')) return Response.json({ data: { visits: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: jobberPage } } })
    if (query.includes('visit(id:')) return Response.json({ data: { visit: jobberById[Math.min(byIdReads++, jobberById.length - 1)] } })
    throw new Error('unexpected fetch ' + url)
  })
  t.mock.method(globalThis, 'setTimeout', (cb) => { queueMicrotask(cb); return 0 })
  t.mock.method(console, 'log', () => {}); t.mock.method(console, 'error', () => {})
  const run = async () => { const r = await serve(new Request('http://offline.test', { method: 'POST', headers: { 'x-sync-wait': '1' } })); return r.json() }
  return { run, calls }
}
const schedOnly = (p) => JSON.stringify(p.p_changed) === '["schedule"]'

test('Rule B: Jobber holds the last value we sent; it is re-sent, schedule only, never adopted', async (t) => {
  const s = fixture(t, { cands: [cand()], jobberPage: [{ id: 'gid-11', startAt: '2026-12-19T14:00:00Z', endAt: '2026-12-19T14:30:00Z', allDay: false }], stale: true })
  await s.run()
  assert.equal(s.calls.adopts.length, 0)
  assert.equal(s.calls.pushes.length, 1); assert.ok(schedOnly(s.calls.pushes[0]))
})

test('Rule A (#275): a guarded night visit moved by a person is listed for the warning; never put back, adopted or posted', async (t) => {
  const moved = { startAt: '2026-12-20T02:30:00Z', endAt: '2026-12-20T03:00:00Z', allDay: false }
  const back = { startAt: '2026-12-20T02:00:00Z', endAt: '2026-12-20T02:30:00Z', allDay: false }
  const s = fixture(t, { cands: [cand({ start_at: back.startAt, end_at: back.endAt, guarded: true })], jobberPage: [{ id: 'gid-11', ...moved }],
    jobberById: [moved, moved], guardFacts: facts(), slack: 'on' })
  const r = await s.run()
  assert.equal(s.calls.adopts.length + s.calls.pushes.length + s.calls.events.length + s.calls.slack.length, 0)
  assert.equal(r.surfaced_visits.length, 1)
  assert.equal(r.surfaced_visits[0].reason, 'jobber_night_moved')
  assert.equal(r.surfaced_visits[0].jobber_start_at, moved.startAt)
  assert.equal(r.surfaced_visits[0].place_start_at, null)
  assert.equal(s.calls.runLog.details.night_surfaced, 1)
})

test('#275: a route visit moved by a person is listed with its route place', async (t) => {
  const moved = { startAt: '2026-12-20T01:15:00Z', endAt: '2026-12-20T01:30:00Z', allDay: false }
  const place = { startAt: '2026-12-20T02:15:00Z', endAt: '2026-12-20T02:30:00Z', allDay: false }
  const s = fixture(t, { cands: [cand({ start_at: '2026-12-20T02:30:00Z', end_at: '2026-12-20T03:00:00Z', chained: true,
    expected_start_at: place.startAt, expected_end_at: place.endAt })], jobberPage: [{ id: 'gid-11', ...moved }], jobberById: [moved, moved],
    guardFacts: facts({ chained: true, expected_start: place.startAt, expected_end: place.endAt, sent_start: place.startAt, sent_end: place.endAt }) })
  const r = await s.run()
  assert.equal(s.calls.adopts.length + s.calls.pushes.length + s.calls.events.length, 0)
  assert.equal(r.surfaced_visits[0].reason, 'jobber_night_moved')
  assert.equal(r.surfaced_visits[0].place_start_at, place.startAt)
})

test('G3: a guarded visit where Jobber holds our last send is re-sent silently, no event', async (t) => {
  const ours = { startAt: '2026-12-20T02:15:00Z', endAt: '2026-12-20T02:45:00Z', allDay: false }
  const s = fixture(t, { cands: [cand({ start_at: '2026-12-20T02:00:00Z', end_at: '2026-12-20T02:30:00Z', guarded: true })], jobberPage: [{ id: 'gid-11', ...ours }],
    jobberById: [ours], guardFacts: facts({ sent_start: ours.startAt, sent_end: ours.endAt }) })
  await s.run()
  assert.equal(s.calls.events.length, 0)
  assert.equal(s.calls.pushes.length, 1)
  assert.equal(s.calls.adopts.length, 0)
})

test('G1: a night that is not settled waits for the next run', async (t) => {
  const moved = { startAt: '2026-12-20T02:30:00Z', endAt: '2026-12-20T03:00:00Z', allDay: false }
  const s = fixture(t, { cands: [cand({ start_at: '2026-12-20T02:00:00Z', end_at: '2026-12-20T02:30:00Z', guarded: true })], jobberPage: [{ id: 'gid-11', ...moved }],
    jobberById: [moved], guardFacts: facts({ settled: false }) })
  const r = await s.run()
  assert.equal(s.calls.events.length + s.calls.pushes.length + s.calls.adopts.length, 0)
  assert.equal(r.surfaced_visits.length, 0)
})

test('a visit whose push is in flight is never adopted', async (t) => {
  const s = fixture(t, { cands: [cand({ sync_state: 'pending' })], jobberPage: [{ id: 'gid-11', startAt: '2026-12-19T14:00:00Z', endAt: '2026-12-19T14:30:00Z', allDay: false }] })
  await s.run()
  assert.equal(s.calls.adopts.length, 0)
})

test('a route visit is compared with its 15-minute place, not its real time', async (t) => {
  const place = { startAt: '2026-12-20T02:15:00Z', endAt: '2026-12-20T02:30:00Z', allDay: false }
  const s = fixture(t, { cands: [cand({ start_at: '2026-12-20T02:00:00Z', end_at: '2026-12-20T02:30:00Z', chained: true,
    expected_start_at: place.startAt, expected_end_at: place.endAt })], jobberPage: [{ id: 'gid-11', ...place }] })
  const r = await s.run()
  assert.equal(r.drift_found, 0)
  assert.equal(s.calls.adopts.length + s.calls.pushes.length, 0)
})

test('#275: nothing is posted, even with the old post switch on (Fred: "No post, warning only")', async (t) => {
  const moved = { startAt: '2026-12-20T02:30:00Z', endAt: '2026-12-20T03:00:00Z', allDay: false }
  const s = fixture(t, { cands: [cand({ start_at: '2026-12-20T02:00:00Z', end_at: '2026-12-20T02:30:00Z', guarded: true })], jobberPage: [{ id: 'gid-11', ...moved }],
    jobberById: [moved, moved], guardFacts: facts(), slack: 'test' })
  await s.run()
  assert.equal(s.calls.slack.length + s.calls.claims.length + s.calls.events.length, 0)
})

test('2026-12-22: at its route place with another length is no move: no warning, nothing sent', async (t) => {
  const place = { startAt: '2026-12-20T02:15:00Z', endAt: '2026-12-20T02:30:00Z', allDay: false }
  const longer = { ...place, endAt: '2026-12-20T03:00:00Z' }
  const s = fixture(t, { cands: [cand({ start_at: '2026-12-20T06:30:00Z', end_at: '2026-12-20T07:00:00Z', chained: true,
    expected_start_at: place.startAt, expected_end_at: place.endAt })], jobberPage: [{ id: 'gid-11', ...longer }], jobberById: [longer, longer],
    guardFacts: facts({ chained: true, expected_start: place.startAt, expected_end: place.endAt, sent_start: place.startAt, sent_end: place.endAt }) })
  const r = await s.run()
  assert.equal(r.surfaced_visits.length, 0)
  assert.equal(s.calls.adopts.length + s.calls.pushes.length, 0)
})

test('2026-12-22: a visit Jobber has AT 12:00 AM, with a time, is taken with its time, not as Anytime', async (t) => {
  const at12 = { startAt: '2026-12-20T05:00:00Z', endAt: '2026-12-20T05:30:00Z', allDay: false }
  const s = fixture(t, { cands: [cand()], jobberPage: [{ id: 'gid-11', ...at12 }] })
  await s.run()
  assert.equal(s.calls.adopts.length, 1)
  assert.equal(s.calls.adopts[0].p_start_at, at12.startAt)
})
