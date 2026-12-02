// Trello #255 step 5: the night Start in the marker saga (_shared/day-marker-task.ts), offline.
//   node --test supabase/functions/_shared/day-marker-task.night.test.mjs        (from Supabase/)
//   HANDLER_SOURCE=<older day-marker-task.ts> node --test ...   the control: on the body before #255 the night cases FAIL.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const url = new URL('./day-marker-task.ts', import.meta.url).href
const source = readFileSync(process.env.HANDLER_SOURCE || new URL(url), 'utf8')
const hook = registerHooks({
  resolve(spec, ctx, next) {
    if (ctx.parentURL === url && spec.startsWith('https://esm.sh/@supabase/')) return { url: 'data:text/javascript,export const createClient = () => globalThis.__markerFixture', shortCircuit: true }
    return next(spec, ctx)
  },
  load(u, ctx, next) { return u === url ? { format: 'module', source: stripTypeScriptTypes(source), shortCircuit: true } : next(u, ctx) },
})
globalThis.Deno = { env: { get: () => 'fixture' } }
let calls, cfg
globalThis.__markerFixture = {
  from(table) {
    const eq = {}
    const q = {
      select() { return q }, eq(k, v) { eq[k] = v; return q }, is(k, v) { eq[k] = v; return q }, neq() { return q }, limit() { return q },
      in() { return q }, insert() { return q }, update() { return q }, delete() { return q }, upsert() { return Promise.resolve({ error: null }) },
      then(res) { if (table === 'calendar_day_markers') calls.blocking.push({ ...eq }); return res({ data: [], error: null }) },
      async maybeSingle() {
        if (table === 'calendar_day_markers' && cfg.marker) return { data: { ...cfg.marker } }
        if (table === 'entity_source_links' && eq.entity_type === 'calendar_day_marker') return { data: cfg.gid ? { source_id: cfg.gid } : null }
        if (table === 'vehicles') return { data: { id: 4, name: 'Goliath' } }
        if (table === 'employees') return { data: { id: 59, full_name: 'Fred Driver' } }
        if (table === 'entity_source_links') return { data: { source_id: 'user-59' } }
        return { data: { id: 1 } }
      },
      async single() { return { data: { access_token: 't', refresh_token: 'r', client_id: 'c', client_secret: 's', expires_at: '2099-01-01T00:00:00Z' }, error: null } },
    }
    return q
  },
  async rpc(name, args) {
    calls.rpc.push(name)
    if (name === 'marker_shift_decide') return { data: cfg.decide, error: null }
    if (name === 'fn_night_chain') { calls.chainArgs = args; return { data: cfg.chain ?? [], error: null } }
    if (name === 'save_day_marker') { calls.commit = args; return { data: { outcome: 'saved', marker: { id: 900 } }, error: null } }
    if (name === 'fn_record_schedule_sent') { calls.sent = args; return { error: null } }
    if (name === 'fn_marker_has_task') return { data: cfg.hasTask ?? true, error: null }
    if (name === 'fn_night_start_held') return { data: cfg.held ?? false, error: null }
    if (name === 'claim_day_marker') return { data: 'tok', error: null }
    return { data: null, error: null }
  },
}
const { saveMarker } = await import('./day-marker-task.ts')
hook.deregister()

function setup(t, c) {
  cfg = c
  calls = { rpc: [], blocking: [], created: null, commit: null, sent: null, chainArgs: null, deleted: null }
  t.mock.method(globalThis, 'fetch', async (_u, req) => {
    const { query, variables } = JSON.parse(req.body)
    if (query.includes('taskCreate(')) { calls.created = variables.in; return Response.json({ data: { taskCreate: { task: { id: 'task-1' }, userErrors: [] } } }) }
    if (query.includes('taskDelete(')) { calls.deleted = variables.ids; return Response.json({ data: { taskDelete: { userErrors: [] } } }) }
    if (query.includes('task(id') && calls.deleted?.includes(variables.id)) return Response.json({ data: { task: null } })
    if (query.includes('task(id')) {
      const i = calls.created
      return Response.json({ data: { task: { id: 'task-1', title: i.title, startAt: i.startAt, endAt: i.endAt, assignedUsers: { nodes: (i.assignedTo ?? []).map((id) => ({ id })) } } } })
    }
    throw new Error('unexpected Jobber call ' + query.slice(0, 40))
  })
  t.mock.method(console, 'log', () => {}); t.mock.method(console, 'warn', () => {}); t.mock.method(console, 'error', () => {})
}
const values = { marker_type: 'start', marker_date: '2026-12-19', minutes: 1230, vehicle_id: 4, employee_id: 59, source_visit_id: 77,
  eta_minutes: 20, eta_computed_at: '2026-12-01T00:00:00Z' }
const create = () => saveMarker({ op: 'create', values: { ...values }, holder: 'test' })
const mins = (a, b) => (Date.parse(b) - Date.parse(a)) / 60000

test('a day Start is exactly as before: "Day Start", 30 minutes at its own minute, no route, no sent record', async (t) => {
  setup(t, { decide: { shift: 'day' } })
  const r = await create()
  assert.equal(r.ok, true)
  assert.equal(calls.created.title, 'Day Start (Goliath, Fred Driver)')
  assert.equal(new Date(calls.created.startAt).toISOString(), '2026-12-20T01:30:00.000Z')
  assert.equal(mins(calls.created.startAt, calls.created.endAt), 30)
  assert.equal(calls.rpc.includes('fn_night_chain'), false)
  assert.equal(calls.sent, null)
})

test('a day Start is saved as day, and its slot is checked on its own date and shift', async (t) => {
  setup(t, { decide: { shift: 'day' } })
  await create()
  assert.equal(calls.commit.p_values.shift, 'day')
  assert.deepEqual([calls.blocking[0]?.shift, calls.blocking[0]?.shift_date], ['day', '2026-12-19'])
})

test('a night Start: "Night Start 9:00 PM", 15 minutes at the decided minute, saved as night, its place recorded', async (t) => {
  setup(t, { decide: { shift: 'night', marker_date: '2026-12-19', minutes: 1260, source_visit_id: 77, shift_date: '2026-12-19' } })
  const r = await create()
  assert.equal(r.ok, true)
  assert.equal(calls.created.title, 'Night Start 9:00 PM (Goliath, Fred Driver)')
  assert.equal(new Date(calls.created.startAt).toISOString(), '2026-12-20T02:00:00.000Z')
  assert.equal(mins(calls.created.startAt, calls.created.endAt), 15)
  assert.equal(calls.commit.p_values.shift, 'night')
  assert.equal(calls.commit.p_values.minutes, 1260)
  assert.deepEqual([calls.sent?.p_entity_type, calls.sent?.p_entity_id, calls.sent?.p_chain_vehicle_id], ['calendar_day_marker', 900, 4])
  assert.deepEqual([calls.blocking[0]?.shift, calls.blocking[0]?.shift_date], ['night', '2026-12-19'])
})

test('a night Start on a night whose route is on sits at the route place; the title keeps the real time', async (t) => {
  setup(t, { decide: { shift: 'night', marker_date: '2026-12-19', minutes: 1260, source_visit_id: 77 }, chain: [{ kind: 'start', slot_start: '2026-12-20T01:44:00Z' }] })
  const r = await create()
  assert.equal(r.ok, true)
  assert.equal(new Date(calls.created.startAt).toISOString(), '2026-12-20T01:44:00.000Z')
  assert.equal(mins(calls.created.startAt, calls.created.endAt), 15)
  assert.equal(calls.created.title, 'Night Start 9:00 PM (Goliath, Fred Driver)')
})

test('a night Start after midnight belongs to the evening before: slot checked and route asked on that night', async (t) => {
  setup(t, { decide: { shift: 'night', marker_date: '2026-12-20', minutes: 30, source_visit_id: 77 } })
  const r = await create()
  assert.equal(r.ok, true)
  assert.equal(calls.blocking[0]?.shift_date, '2026-12-19')
  assert.deepEqual([calls.chainArgs?.p_shift_date, calls.chainArgs?.p_as_if?.start_min], ['2026-12-19', 1470])
  assert.equal(calls.created.title, 'Night Start 12:30 AM (Goliath, Fred Driver)')
})

// ---- step 6 (2026-12-01_2200): M10 and M11 ----------------------------------------------------------------------------
const nightEnd = { marker_type: 'end', marker_date: '2026-12-19', minutes: 1260, vehicle_id: null, employee_id: 59 }

test('M11: a night End is saved with no Jobber Task (the database rule says none), and Jobber is not called', async (t) => {
  setup(t, { decide: { shift: 'day' }, hasTask: false })
  const r = await saveMarker({ op: 'create', values: { ...nightEnd }, holder: 'test' })
  assert.equal(r.ok, true)
  assert.equal(calls.created, null)
  assert.equal(calls.commit.p_task, null)
  assert.equal(r.jobber_task, null)
})

test('M11: an End moved into the night loses its Task: deleted in Jobber first, then committed with none', async (t) => {
  setup(t, { hasTask: false, gid: 'task-old',
             marker: { id: 5, marker_type: 'end', marker_date: '2026-12-19', minutes: 840, vehicle_id: null, employee_id: 59,
                       dump_site: null, shift: 'day', shift_date: '2026-12-19' } })
  const r = await saveMarker({ op: 'update', markerId: 5, patch: { minutes: 1260 }, holder: 'test' })
  assert.equal(r.ok, true)
  assert.deepEqual(calls.deleted, ['task-old'])
  assert.deepEqual([calls.commit.p_op, calls.commit.p_task], ['update', null])
  assert.equal(calls.created, null)
})

test('M10: a held night Start is not moved and Jobber is not called', async (t) => {
  setup(t, { held: true, gid: 'task-s',
             marker: { id: 6, marker_type: 'start', marker_date: '2026-12-19', minutes: 1260, vehicle_id: 4, employee_id: 59,
                       dump_site: null, shift: 'night', shift_date: '2026-12-19' } })
  const r = await saveMarker({ op: 'update', markerId: 6, patch: { minutes: 1250 }, holder: 'test' })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'night_start_held')
  assert.equal(calls.commit, null)
  assert.equal(calls.created, null)
})

test('M10: a night Start cannot be placed once a stop of its night is finished; the server says why', async (t) => {
  setup(t, { decide: { shift: 'night', blocked: 'A stop of this night is already finished, so its Start can no longer be placed.' } })
  const r = await create()
  assert.equal(r.ok, false)
  assert.equal(r.code, 'night_started')
  assert.match(r.message, /already finished/)
  assert.equal(calls.created, null)
})

// #255 (2026-12-02): poll-calendar-tasks imported a night Start's own Task as a Calendar task (task 530) because it ran before
// the marker link was written. It now knows a marker Task by its instructions, so its copy of the text must equal this module's.
//   POLL_SOURCE=<older poll-calendar-tasks/index.ts> node --test ...   the control: the poll before the fix FAILS.
test('the task poll never imports a marker Task: same instructions text, skipped before the import', () => {
  const ours = /const INSTRUCTIONS = "([^"]+)";/.exec(source)?.[1]
  const poll = readFileSync(process.env.POLL_SOURCE || new URL('../poll-calendar-tasks/index.ts', import.meta.url), 'utf8')
  assert.ok(ours, 'INSTRUCTIONS not found in day-marker-task.ts')
  assert.equal(/const MARKER_INSTRUCTIONS = "([^"]+)";/.exec(poll)?.[1], ours)
  const discovery = poll.slice(poll.indexOf('for (const [gid, node] of discovered)'), poll.indexOf('fn_record_calendar_task", { p, p_actor_email: null });   // machine actor, NO DEFAULT\n', poll.indexOf('for (const [gid, node] of discovered)')))
  assert.match(discovery, /node\?\.instructions[^\n]*=== MARKER_INSTRUCTIONS\) \{ discoveredMarkers\+\+; continue; \}/)
  assert.ok(discovery.indexOf('MARKER_INSTRUCTIONS') < discovery.indexOf('discoveredNew >= DISCOVERY_CAP'), 'the skip must come before the import')
})

// #255 audit (2026-12-02) S2/CAL-3: a night Start never moves to another night (the Calendars' Recompute and day-drag read the
// clock date's first visit); S3: its task place is asked for the night of the values being sent, never the stored column.
const nightStart = { id: 7, marker_type: 'start', marker_date: '2026-12-19', minutes: 1260, vehicle_id: 4, employee_id: 59,
                     dump_site: null, shift: 'night', shift_date: '2026-12-19' }
test('audit S2: moving a night Start to another night is refused in words, before Jobber or the database is touched', async (t) => {
  setup(t, { gid: 'task-s', marker: { ...nightStart } })
  const r = await saveMarker({ op: 'update', markerId: 7, patch: { marker_date: '2026-12-20' }, holder: 'test' })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'night_start_other_night')
  assert.match(r.message, /stays on its own night/)
  assert.equal(calls.commit, null)
  assert.equal(calls.created, null)
  assert.equal(calls.chainArgs, null)
})
test('audit S2: a night Start moved within its night, even across midnight, is not refused', async (t) => {
  setup(t, { gid: 'task-s', marker: { ...nightStart } })
  const r = await saveMarker({ op: 'update', markerId: 7, patch: { marker_date: '2026-12-20', minutes: 10 }, holder: 'test' })
  assert.notEqual(r.code, 'night_start_other_night')
  assert.deepEqual([calls.chainArgs?.p_shift_date, calls.chainArgs?.p_as_if?.start_min], ['2026-12-19', 1450])
})
test('audit S3: the task place is asked for the night of the values sent, not the stored shift_date', async (t) => {
  setup(t, { gid: 'task-s', marker: { ...nightStart, shift_date: '2026-12-18' } })   // a stale stored value
  await saveMarker({ op: 'update', markerId: 7, patch: { minutes: 1250 }, holder: 'test' })
  assert.deepEqual([calls.chainArgs?.p_shift_date, calls.chainArgs?.p_as_if?.start_min], ['2026-12-19', 1250])
})
