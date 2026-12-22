// Trello #255 step 4b: the night route in jobber-push-visit (plan section 5: P5 to P10, P12), offline.
//   node --test supabase/functions/jobber-push-visit/night-route.test.mjs          (from Supabase/)
//   HANDLER_SOURCE=<path to an older index.ts> node --test ...   runs the same tests on that body: the control. On the v85
//   body (before #255) the route, fail-closed, guarded, still-pending and sent-record tests must FAIL.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const handlerUrl = new URL('./index.ts', import.meta.url).href
const serviceUrl = new URL('../_shared/service-caller.ts', import.meta.url).href
const source = process.env.HANDLER_SOURCE ? readFileSync(process.env.HANDLER_SOURCE, 'utf8') : readFileSync(new URL(handlerUrl), 'utf8')
let serve
let client
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === handlerUrl && specifier.startsWith('https://esm.sh/@supabase/')) {
      return { url: 'data:text/javascript,export const createClient = () => globalThis.__nightRouteFixture', shortCircuit: true }
    }
    if (context.parentURL === handlerUrl && new URL(specifier, handlerUrl).href === serviceUrl) {
      return { url: 'data:text/javascript,export const isSecretKeyCaller = () => true', shortCircuit: true }
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url !== handlerUrl) return next(url, context)
    return { format: 'module', source: stripTypeScriptTypes(source), shortCircuit: true }
  },
})
globalThis.Deno = { env: { get: () => 'fixture' }, serve: (handler) => { serve = handler } }
globalThis.__nightRouteFixture = { from: (...a) => client.from(...a), rpc: (...a) => client.rpc(...a) }
try { await import('./index.ts') } finally { hook.deregister(); delete globalThis.Deno; delete globalThis.__nightRouteFixture }

// Sat Dec 19 2026 (EST, UTC-5): 10:00 AM = 15:00Z; 9:00 PM = 02:00Z on the 20th; the route place 9:15 PM = 02:15Z
const DAY = { start_at: '2026-12-19T15:00:00Z', end_at: '2026-12-19T15:30:00Z' }
const NIGHT = { start_at: '2026-12-20T02:00:00Z', end_at: '2026-12-20T02:30:00Z' }
const PLACE = { slot_start: '2026-12-20T02:15:00Z', slot_end: '2026-12-20T02:30:00Z', chain_vehicle_id: 3, guarded: false }

function fixture(t, { times = DAY, status = 'scheduled', slots = [], slotError = false, guarded = false, sentError = false, readBack } = {}) {
  const visit = { id: 11, job_id: 19, client_id: 23, source: 'visit-calendar', visit_status: status, visit_date: '2026-12-19', title: 'T', ...times }
  const sent = [], acks = [], settlements = [], schedules = []
  let slotReads = 0
  client = {
    async rpc(name, args) {
      if (name === 'fn_visit_jobber_slot') {
        if (slotError) return { data: null, error: { message: 'synthetic slot failure' } }
        const s = slots[Math.min(slotReads++, slots.length - 1)]
        return { data: s ? [s] : [], error: null }
      }
      if (name === 'fn_visit_guarded') return { data: guarded, error: null }
      if (name === 'fn_record_schedule_sent') { if (sentError) return { error: { message: 'synthetic' } }; sent.push(args); return { error: null } }
      if (name === 'fn_record_visit_schedule_observations') { acks.push(...args.p_rows); return { error: null } }
      throw new Error('unexpected rpc ' + name)
    },
    from(table) {
      let update
      const q = {
        select() { return this }, eq() { return this }, is() { return this }, in() { return this }, order() { return this }, limit() { return this },
        delete() { return this }, insert() { return this }, upsert() { return Promise.resolve({ error: null }) },
        update(p) { update = p; if (table === 'visits' && p.sync_state) settlements.push(p.sync_state); return this },
        then(resolve) { return resolve({ data: [], error: null }) },
        async single() { return { data: { access_token: 'fake', expires_at: '2099-01-01T00:00:00Z' } } },
        async maybeSingle() {
          if (table === 'visits') return { data: visit }
          if (table === 'entity_source_links') return { data: { source_id: 'gid-1' } }
          return { data: null }
        },
      }
      return q
    },
  }
  t.mock.method(globalThis, 'fetch', async (_url, request) => {
    const { query, variables } = JSON.parse(request.body)
    if (query.includes('visitEditSchedule(')) {
      schedules.push(variables.input)
      const i = variables.input
      const echo = readBack ?? { startAt: i.startAt.time ? new Date(`${i.startAt.date}T${i.startAt.time}-05:00`).toISOString() : `${i.startAt.date}T05:00:00Z`,
        endAt: i.endAt.time ? new Date(`${i.endAt.date}T${i.endAt.time}-05:00`).toISOString() : null, allDay: !i.startAt.time }
      return Response.json({ data: { visitEditSchedule: { userErrors: [], visit: echo } } })
    }
    throw new Error('unexpected Jobber call: ' + query.slice(0, 60))
  })
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  async function push(changed = ['schedule']) {
    const r = await serve(new Request('http://offline.test', { method: 'POST', body: JSON.stringify({ op: 'upsert', visit_id: 11, changed }) }))
    return { status: r.status, ...(await r.json()) }
  }
  return { push, sent, acks, settlements, schedules }
}

test('a day visit goes at its real time, and what Jobber confirmed is recorded', async (t) => {
  const s = fixture(t)
  const r = await s.push()
  assert.equal(r.status, 200)
  assert.deepEqual(s.schedules[0].startAt, { date: '2026-12-19', time: '10:00:00', timezone: 'America/New_York' })
  assert.equal(s.sent.length, 1)
  assert.equal(s.sent[0].p_start, DAY.start_at)
  assert.equal(s.sent[0].p_chain_vehicle_id, null)
  assert.deepEqual(s.settlements, ['confirmed'])
})

test('a route visit goes at its 15-minute place; the ack and the sent record are the place, with its truck', async (t) => {
  const s = fixture(t, { times: NIGHT, slots: [PLACE] })
  const r = await s.push()
  assert.equal(r.status, 200)
  assert.equal(s.schedules[0].startAt.time, '21:15:00')
  assert.equal(s.sent[0].p_start, PLACE.slot_start)
  assert.equal(s.sent[0].p_chain_vehicle_id, 3)
  assert.equal(new Date(s.acks[0].start_at).toISOString(), new Date(PLACE.slot_start).toISOString())
  assert.deepEqual(s.settlements, ['confirmed'])
})

test('a route place Jobber does not read back fails the push (the retry ladder sends it again)', async (t) => {
  const s = fixture(t, { times: NIGHT, slots: [PLACE], readBack: { startAt: NIGHT.start_at, endAt: NIGHT.end_at, allDay: false } })
  const r = await s.push()
  assert.equal(r.status, 500)
  assert.equal(s.sent.length, 0)
  assert.deepEqual(s.settlements, ['failed'])
})

test('a day visit read back differently only logs, and records nothing as confirmed', async (t) => {
  const s = fixture(t, { readBack: { startAt: '2026-12-19T15:07:00Z', endAt: DAY.end_at, allDay: false } })
  const r = await s.push()
  assert.equal(r.status, 200)
  assert.equal(s.sent.length, 0)
  assert.deepEqual(s.settlements, ['confirmed'])
})

test('the place cannot be read for a NIGHT visit: nothing is sent (fail closed)', async (t) => {
  const s = fixture(t, { times: NIGHT, slotError: true })
  const r = await s.push()
  assert.equal(r.status, 500)
  assert.equal(s.schedules.length, 0)
})

test('the place cannot be read for a DAY visit: its real time is sent as before', async (t) => {
  const s = fixture(t, { slotError: true })
  const r = await s.push()
  assert.equal(r.status, 200)
  assert.equal(s.schedules[0].startAt.time, '10:00:00')
})

test('a guarded finished visit keeps the time Jobber holds (P12)', async (t) => {
  const s = fixture(t, { times: NIGHT, status: 'completed', guarded: true })
  const r = await s.push()
  assert.equal(r.status, 200)
  assert.equal(s.schedules.length, 0)
  assert.ok(r.did.includes('schedule:guarded-kept'))
})

test('the place moved while the push ran: the visit stays pending, never confirmed (P10)', async (t) => {
  const s = fixture(t, { times: NIGHT, slots: [PLACE, { ...PLACE, slot_start: '2026-12-20T02:30:00Z', slot_end: '2026-12-20T02:45:00Z' }] })
  const r = await s.push()
  assert.equal(r.status, 200)
  assert.deepEqual(s.settlements, ['pending'])
})

test('the sent record cannot be written for a route visit: the push fails', async (t) => {
  const s = fixture(t, { times: NIGHT, slots: [PLACE], sentError: true })
  const r = await s.push()
  assert.equal(r.status, 500)
  assert.deepEqual(s.settlements, ['failed'])
})

test('2026-12-22: sent at its own time, but in the route again by the time it lands: it stays pending', async (t) => {
  const s = fixture(t, { times: NIGHT, slots: [null, PLACE] })
  const r = await s.push()
  assert.equal(r.status, 200)
  assert.equal(s.schedules[0].startAt.time, '21:00:00')
  assert.deepEqual(s.settlements, ['pending'])
})

test('2026-12-22: a night visit in no route, before and after, is confirmed', async (t) => {
  const s = fixture(t, { times: NIGHT, slots: [null] })
  await s.push()
  assert.deepEqual(s.settlements, ['confirmed'])
})
