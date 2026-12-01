import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const handlerUrl = new URL('./index.ts', import.meta.url).href
const serviceUrl = new URL('../_shared/service-caller.ts', import.meta.url).href
let serve
let client
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === handlerUrl && specifier.startsWith('https://esm.sh/@supabase/')) {
      return { url: 'data:text/javascript,export const createClient = () => globalThis.__jobberPushFixture', shortCircuit: true }
    }
    if (context.parentURL === handlerUrl && new URL(specifier, handlerUrl).href === serviceUrl) {
      return { url: 'data:text/javascript,export const isSecretKeyCaller = () => true', shortCircuit: true }
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url !== handlerUrl) return next(url, context)
    return { format: 'module', source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8')), shortCircuit: true }
  },
})
globalThis.Deno = { env: { get: () => 'fixture' }, serve: (handler) => { serve = handler } }
globalThis.__jobberPushFixture = { from: (...args) => client.from(...args), rpc: (...args) => client.rpc(...args) }
try {
  await import('./index.ts')
} finally {
  hook.deregister()
  delete globalThis.Deno
  delete globalThis.__jobberPushFixture
}

const visitId = 11
function fixture(t, { overlap = false, createFailure = false, rejection = false, linkFailure = false, claimFailure = false, partial = false, createResponses } = {}) {
  const visit = { id: visitId, job_id: 19, client_id: 23, source: 'visit-calendar', visit_status: 'scheduled', visit_date: '2026-11-26' }
  const created = new Set()
  const deleted = []
  const flags = []
  const settlements = []
  let claim
  let owner
  let recordedGid
  let reads = 0
  let release
  const simultaneous = new Promise(resolve => { release = resolve })
  let releasePostReads
  const simultaneousPost = new Promise(resolve => { releasePostReads = resolve })
  let postReads = 0
  let createAttempts = 0

  client = {
    async rpc(name) {
      // #255: no night route place for this fixture's visit, and the sent record is written
      if (name === 'fn_visit_jobber_slot') return { data: [], error: null }
      if (name === 'fn_record_schedule_sent') return { data: null, error: null }
      assert.equal(name, 'fn_visit_in_jobber_scope')
      return { data: true, error: null }
    },
    from(table) {
      const fields = {}
      let columns
      let update
      const query = {
        select(value) { columns = value; return this },
        eq(key, value) { fields[key] = value; return this },
        is() { return this },
        then(resolve) {
          if (table === 'visit_team' || table === 'line_items') return resolve({ data: [] })
          if (table === 'visits' || table === 'visit_sync_flags') return resolve({ error: null })
          if (table === 'jobber_visit_create_claims') {
            assert.equal(fields.visit_id, visitId)
            if (fields.attempt_id === claim) claim = undefined
            return resolve({ error: null })
          }
          throw new Error('Unexpected awaited query: ' + table)
        },
        async single() {
          assert.equal(table, 'webhook_tokens')
          return { data: { access_token: 'fake', expires_at: '2099-01-01T00:00:00Z' } }
        },
        async maybeSingle() {
          if (table === 'jobber_visit_create_claims') {
            assert.equal(fields.visit_id, visitId)
            assert.equal(fields.attempt_id, claim)
            assert.equal(columns, 'visit_id')
            recordedGid = update.jobber_gid
            return { data: { visit_id: visitId }, error: null }
          }
          if (table === 'visits') return { data: visit }
          if (table === 'jobs') return { data: { client_id: visit.client_id } }
          if (table === 'visit_sync_flags') return { data: flags.at(-1) ?? null }
          assert.equal(table, 'entity_source_links')
          if (fields.entity_type === 'job') return { data: { source_id: 'fake-job' } }
          if (columns === 'entity_id') return { data: owner === fields.source_id ? { entity_id: visitId } : null }
          const value = owner
          if (overlap && !created.size && !claim) {
            reads++
            if (reads === 4) release()
            if (reads >= 3) await simultaneous
          }
          // Both baseline requests must capture the miss before either can link.
          if (overlap && created.size === 2 && !owner) {
            if (++postReads === 2) releasePostReads()
            await simultaneousPost
          }
          return { data: value ? { source_id: value } : null }
        },
        async insert(payload) {
          assert.equal(table, 'jobber_visit_create_claims')
          assert.equal(payload.visit_id, visitId)
          if (claimFailure) return { error: { code: '42501', message: 'cannot insert' } }
          if (claim) return { error: { code: '23505', message: 'claim exists' } }
          claim = payload.attempt_id
          return { error: null }
        },
        async upsert(payload) {
          if (table === 'visit_sync_flags') { flags.push(payload); return { error: null } }
          assert.equal(table, 'entity_source_links')
          if (linkFailure || (owner && owner !== payload.source_id)) return { error: { code: '23505', message: 'visit already linked' } }
          owner = payload.source_id
          return { error: null }
        },
        delete() { return this },
        update(payload) {
          update = payload
          if (table === 'visits') settlements.push(payload.sync_state)
          return this
        },
      }
      return query
    },
  }
  t.mock.method(globalThis, 'fetch', async (_url, request) => {
    const { query, variables } = JSON.parse(request.body)
    if (query.includes('visitCreate(')) {
      const gid = 'fake-visit-' + ++createAttempts
      const scenario = createResponses?.[createAttempts - 1];
      if (scenario) {
        if (scenario.created) created.add(gid)
        return Response.json(scenario.body(gid), { status: scenario.status ?? 200 })
      }
      if (rejection && createAttempts === 1) return Response.json({ data: { visitCreate: { createdVisits: [], userErrors: [{ message: 'rejected' }] } } })
      created.add(gid)
      if (createFailure) throw new Error('synthetic lost create response')
      return Response.json({ data: { visitCreate: { createdVisits: [{ id: gid }], userErrors: partial ? [{ message: 'partial create' }] : [] } } })
    }
    if (query.includes('visitDelete(')) {
      deleted.push(...variables.ids)
      for (const id of variables.ids) created.delete(id)
      return Response.json({ data: { visitDelete: { userErrors: [] } } })
    }
    assert.match(query, /billingType/)
    return Response.json({ data: { job: { billingType: 'VISIT_BASED' } } })
  })
  if (createResponses) t.mock.method(globalThis, 'setTimeout', callback => { queueMicrotask(callback); return 0 })
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})
  async function push() {
    const response = await serve(new Request('http://offline.test', {
      method: 'POST', body: JSON.stringify({ op: 'upsert', visit_id: visitId, changed: [] }),
    }))
    return { status: response.status, ...await response.json() }
  }
  return { push, created, deleted, flags, settlements, owner: () => owner, claim: () => claim, recordedGid: () => recordedGid, attempts: () => createAttempts }
}

test('two concurrent pushes create one external visit and verify the link', { timeout: 3000 }, async t => {
  const state = fixture(t, { overlap: true })
  const outcomes = await Promise.all([state.push(), state.push()])
  assert.equal(state.created.size, 1, 'concurrent pushes orphaned an external visit')
  assert.equal(state.created.has(state.owner()), true)
  assert.equal(state.attempts(), 1)
  assert.deepEqual(outcomes.map(outcome => outcome.status).sort(), [200, 409])
  assert.deepEqual(state.settlements, ['confirmed'])
  assert.deepEqual(state.deleted, [])
  assert.equal(state.claim(), undefined)
})

test('a lost create response retains the claim and a retry does not create another visit', async t => {
  const state = fixture(t, { createFailure: true })
  assert.equal((await state.push()).status, 500)
  assert.equal((await state.push()).status, 409)
  assert.equal(state.created.size, 1)
  assert.ok(state.claim())
  assert.deepEqual(state.settlements, ['failed'])
})


test('claim storage failure stops before calling Jobber', async t => {
  const state = fixture(t, { claimFailure: true })
  assert.equal((await state.push()).status, 500)
  assert.equal(state.attempts(), 0)
})

test('an explicit rejection with no created visits releases for retry', async t => {
  const state = fixture(t, { rejection: true })
  assert.equal((await state.push()).status, 500)
  assert.equal(state.claim(), undefined)
  assert.equal((await state.push()).status, 200)
  assert.equal(state.attempts(), 2)
  assert.equal(state.created.size, 1)
  assert.equal(state.owner(), 'fake-visit-2')
  assert.equal(state.flags.at(-1).reason, 'create_error')
  assert.deepEqual(state.settlements, ['failed', 'confirmed'])
})

test('a partial create records the GID and retains the claim', async t => {
  const state = fixture(t, { partial: true })
  assert.equal((await state.push()).status, 500)
  assert.equal((await state.push()).status, 409)
  assert.ok(state.claim())
  assert.equal(state.recordedGid(), 'fake-visit-1')
  assert.equal(state.attempts(), 1)
})

test('link failure records the created GID for reconciliation without deleting it', async t => {
  const state = fixture(t, { linkFailure: true })
  assert.equal((await state.push()).status, 500)
  assert.equal((await state.push()).status, 409)
  assert.equal(state.recordedGid(), 'fake-visit-1')
  assert.equal(state.created.size, 1)
  assert.deepEqual(state.deleted, [])
  assert.equal(state.flags.at(-1).reason, 'link_write_failed')
})

const costThrottle = {
  errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }],
  extensions: { cost: { requestedQueryCost: 10, actualQueryCost: 0, throttleStatus: { currentlyAvailable: 5 } } },
}

test('a throttle-looking response with a created GID never replays visitCreate', async t => {
  const state = fixture(t, { createResponses: [{
    created: true,
    body: gid => ({ ...costThrottle, data: { visitCreate: { createdVisits: [{ id: gid }] } } }),
  }] })
  const first = await state.push()
  assert.equal(state.created.size, 1, 'gql retried visitCreate after Jobber had already created')
  assert.equal(state.attempts(), 1)
  assert.equal(first.status, 500)
  assert.equal(state.recordedGid(), 'fake-visit-1')
  assert.ok(state.claim())
  assert.equal((await state.push()).status, 409)
  assert.equal(state.attempts(), 1)
})

test('a bare HTTP 429 is ambiguous and cannot replay visitCreate', async t => {
  const state = fixture(t, { createResponses: [{ created: true, status: 429, body: () => ({}) }] })
  assert.equal((await state.push()).status, 500)
  assert.equal(state.attempts(), 1)
  assert.ok(state.claim())
})

test('free-text throttling errors alone cannot replay visitCreate', async t => {
  const state = fixture(t, { createResponses: [{
    created: true, body: () => ({ errors: [{ message: 'throttled after processing' }] }),
  }] })
  assert.equal((await state.push()).status, 500)
  assert.equal(state.attempts(), 1)
  assert.ok(state.claim())
})

test('a documented zero-cost rejection retries and creates only once', async t => {
  const state = fixture(t, { createResponses: [{ body: () => costThrottle }] })
  assert.equal((await state.push()).status, 200)
  assert.equal(state.attempts(), 2)
  assert.equal(state.created.size, 1)
  assert.equal(state.owner(), 'fake-visit-2')
  assert.equal(state.claim(), undefined)
})

test('exhausted documented pre-execution rejections release the claim for a later push', async t => {
  const state = fixture(t, { createResponses: Array.from({ length: 6 }, () => ({ body: () => costThrottle })) })
  assert.equal((await state.push()).status, 500)
  assert.equal(state.attempts(), 6)
  assert.equal(state.created.size, 0)
  assert.equal(state.claim(), undefined)
  assert.equal((await state.push()).status, 200)
  assert.equal(state.created.size, 1)
})
