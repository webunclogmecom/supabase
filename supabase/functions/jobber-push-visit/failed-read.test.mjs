// A read that FAILS is a failure, never "no such row" (2026-12-29).
// Before this rule a refused or failed Data API read looked like an empty answer: the visit read made the
// push say "visit gone" and mark the visit CONFIRMED with nothing sent to Jobber. Each case below runs the
// real handler with one read made to fail and asserts: nothing is sent to Jobber, the visit is never marked
// confirmed, and the failure is recorded so the retry picks it up. Controls: a row that is truly absent
// still settles as before.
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
      return { url: 'data:text/javascript,export const createClient = () => globalThis.__failedReadFixture', shortCircuit: true }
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
globalThis.__failedReadFixture = { from: (...a) => client.from(...a), rpc: (...a) => client.rpc(...a) }
try {
  await import('./index.ts')
} finally {
  hook.deregister()
  delete globalThis.Deno
  delete globalThis.__failedReadFixture
}

const VISIT = 11
const REFUSED = { code: 'PGRST003', message: 'Timed out acquiring connection from connection pool.' }

// fail: which read answers with an error. 'visits' | 'link:visit' | 'link:visit:once' | 'visit_team' | 'jobs' | 'rpc:fn_visit_in_jobber_scope'
function fixture(t, { fail = null, visit = {}, linked = true } = {}) {
  const row = visit === null ? null : {
    id: VISIT, job_id: 19, client_id: 23, source: 'visit-calendar', visit_status: 'scheduled', deleted_at: null,
    visit_date: '2026-11-26', start_at: '2026-11-26T14:00:00Z', end_at: '2026-11-26T14:30:00Z', assigned_driver_id: 5, ...visit,
  }
  const out = { settled: [], flags: [], jobber: [], linkReads: 0 }
  const failed = (what) => fail === what
  client = {
    async rpc(name) {
      if (failed('rpc:' + name)) return { data: null, error: REFUSED }
      if (name === 'fn_visit_in_jobber_scope') return { data: true, error: null }
      if (name === 'fn_visit_jobber_slot') return { data: [], error: null }
      return { data: null, error: null }
    },
    from(table) {
      const fields = {}
      let op = 'select'
      let payload
      const answer = () => {
        if (op === 'update') { if (table === 'visits' && payload.sync_state) out.settled.push(payload.sync_state); return { data: null, error: null } }
        if (op === 'upsert') { if (table === 'visit_sync_flags') out.flags.push(payload); return { data: null, error: null } }
        if (op === 'delete' || op === 'insert') return { data: null, error: null }
        if (table === 'webhook_tokens') return { data: { access_token: 'fake', expires_at: '2099-01-01T00:00:00Z' }, error: null }
        if (table === 'visits') return failed('visits') ? { data: null, error: REFUSED } : { data: row, error: null }
        if (table === 'visit_sync_flags') return { data: out.flags.at(-1) ?? null, error: null }
        if (table === 'visit_team') return failed('visit_team') ? { data: null, error: REFUSED } : { data: [{ employee_id: 5 }, { employee_id: 6 }], error: null }
        if (table === 'line_items') return { data: [], error: null }
        if (table === 'jobs') return failed('jobs') ? { data: null, error: REFUSED } : { data: { client_id: 23 }, error: null }
        if (table === 'entity_source_links') {
          if (fields.entity_type === 'visit') {
            out.linkReads++
            if (failed('link:visit') || (failed('link:visit:once') && out.linkReads === 1)) return { data: null, error: REFUSED }
            return { data: linked ? { source_id: 'gid-visit' } : null, error: null }
          }
          return { data: { source_id: 'gid-' + fields.entity_type + '-' + fields.entity_id }, error: null }
        }
        return { data: null, error: null }
      }
      const q = {
        select() { return this }, eq(k, v) { fields[k] = v; return this }, is() { return this }, in() { return this }, order() { return this }, limit() { return this },
        update(p) { op = 'update'; payload = p; return this },
        upsert(p) { op = 'upsert'; payload = p; return this },
        insert(p) { op = 'insert'; payload = p; return this },
        delete() { op = 'delete'; return this },
        async single() { return answer() },
        async maybeSingle() { return answer() },
        then(resolve, reject) { return Promise.resolve(answer()).then(resolve, reject) },
      }
      return q
    },
  }
  t.mock.method(globalThis, 'fetch', async (_url, request) => {
    const { query } = JSON.parse(request.body)
    out.jobber.push((query.match(/(visit[A-Za-z]+|jobCreateLineItems|jobDeleteLineItems)\s*\(/) || ['', 'query'])[1])
    return Response.json({ data: {} })
  })
  return out
}
const call = (body) => serve(new Request('https://fixture/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ visit_id: VISIT, ...body }) }))
const neverConfirmed = (out, what) => {
  assert.ok(!out.settled.includes('confirmed'), `${what}: the visit was marked confirmed (${out.settled.join(',')})`)
  assert.deepEqual(out.settled, ['failed'], `${what}: the visit must end as failed`)
  assert.equal(out.flags.at(-1)?.reason, 'push_exception', `${what}: the failure must be recorded as push_exception, the kind the retry takes`)
  assert.deepEqual(out.jobber, [], `${what}: nothing may be sent to Jobber`)
}

test('the visit cannot be read: not "visit gone", not confirmed', async (t) => {
  const out = fixture(t, { fail: 'visits' })
  const res = await call({ op: 'upsert' })
  assert.equal(res.status, 500)
  neverConfirmed(out, 'visit read failed')
})

test('the Jobber link cannot be read once: not "unlinked", not confirmed by the second look', async (t) => {
  const out = fixture(t, { fail: 'link:visit:once' })
  const res = await call({ op: 'upsert' })
  assert.equal(res.status, 500)
  neverConfirmed(out, 'link read failed once')
})

test('a removed visit whose link cannot be read: not "no link", the Jobber visit is not left behind as settled', async (t) => {
  const out = fixture(t, { fail: 'link:visit', visit: { deleted_at: '2026-11-25T00:00:00Z' } })
  const res = await call({ op: 'upsert' })
  assert.equal(res.status, 500)
  neverConfirmed(out, 'delete with a failed link read')
})

test('the crew cannot be read: the push stops, Jobber keeps its crew', async (t) => {
  const out = fixture(t, { fail: 'visit_team' })
  const res = await call({ op: 'upsert', changed: ['crew'] })
  assert.equal(res.status, 500)
  neverConfirmed(out, 'crew read failed')
})

test('the job cannot be read: a retry, not a "no job match" that waits for a person', async (t) => {
  const out = fixture(t, { fail: 'jobs', linked: false })
  const res = await call({ op: 'upsert' })
  assert.equal(res.status, 500)
  neverConfirmed(out, 'job read failed')
  assert.ok(!out.flags.some((f) => f.reason === 'no_job_match'), 'a failed read is not a missing job')
})

test('whether the visit is in Jobber\'s window cannot be read: nothing is created', async (t) => {
  const out = fixture(t, { fail: 'rpc:fn_visit_in_jobber_scope', linked: false })
  const res = await call({ op: 'upsert' })
  assert.equal(res.status, 500)
  neverConfirmed(out, 'scope read failed')
})

test('control: a visit that is truly gone still settles as before', async (t) => {
  const out = fixture(t, { visit: null })
  const res = await call({ op: 'upsert' })
  assert.equal(res.status, 200)
  assert.deepEqual(out.settled, ['confirmed'])
  assert.deepEqual(out.jobber, [])
})

test('control: a removed visit that truly has no link still settles as before', async (t) => {
  const out = fixture(t, { linked: false, visit: { deleted_at: '2026-11-25T00:00:00Z' } })
  const res = await call({ op: 'upsert' })
  assert.equal(res.status, 200)
  assert.deepEqual(out.settled, ['confirmed'])
  assert.deepEqual(out.jobber, [])
})
