// A read that FAILS is a failure, never "no such row" (2026-12-29). The crew copy from Jobber used to read
// "no crew today" when the read failed, then delete and insert without looking at either answer: a failure
// between the two left a visit with no crew and the event logged as processed.
// The crew function is cut out of the real index.ts and run against a fake database.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const src = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
function cut(name) {
  const start = src.indexOf(`async function ${name}(`)
  assert.ok(start >= 0, `${name} not found in index.ts`)
  let i = src.indexOf(') {', start) + 2
  let depth = 0
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) break
  }
  return src.slice(start, i + 1)
}
const REFUSED = { code: 'PGRST003', message: 'Timed out acquiring connection from connection pool.' }

function run({ fail = null, current = [5, 6], jobber = ['u7', 'u8'] } = {}) {
  const did = []
  const supabase = {
    from(table) {
      let op = 'select'
      const q = {
        select() { return this }, eq() { return this },
        delete() { op = 'delete'; return this },
        insert(rows) { op = 'insert'; q.rows = rows; return this },
        update(p) { op = 'update'; q.rows = p; return this },
        then(resolve, reject) {
          const key = table + ':' + op
          if (op !== 'select') did.push(key)
          const answer = fail === key ? { data: null, error: REFUSED }
            : op === 'select' ? { data: current.map((employee_id) => ({ employee_id })), error: null } : { data: null, error: null }
          return Promise.resolve(answer).then(resolve, reject)
        },
      }
      return q
    },
  }
  const find = async (_t, _s, id) => Number(String(id).slice(1))
  const fn = new Function('supabase', 'findEntityBySourceId', 'console', stripTypeScriptTypes(cut('syncVisitTeamFromJobber')) + '\nreturn syncVisitTeamFromJobber')(supabase, find, { log() {} })
  return { did, done: fn(11, jobber.map((id) => ({ id }))) }
}

test('the crew we hold cannot be read: nothing is deleted, the event fails', async () => {
  const { did, done } = run({ fail: 'visit_team:select' })
  await assert.rejects(done, /visit_team/)
  assert.deepEqual(did, [])
})

test('the old crew cannot be removed: nothing is inserted, the event fails', async () => {
  const { did, done } = run({ fail: 'visit_team:delete' })
  await assert.rejects(done, /visit_team/)
  assert.deepEqual(did, ['visit_team:delete'])
})

test('the new crew cannot be written: the event fails, it is not logged as processed', async () => {
  const { did, done } = run({ fail: 'visit_team:insert' })
  await assert.rejects(done, /visit_team/)
  assert.deepEqual(did, ['visit_team:delete', 'visit_team:insert'])
})

test('control: another crew in Jobber replaces ours', async () => {
  const { did, done } = run()
  await done
  assert.deepEqual(did, ['visit_team:delete', 'visit_team:insert', 'visits:update'])
})

test('control: the same crew writes nothing', async () => {
  const { did, done } = run({ current: [7, 8] })
  await done
  assert.deepEqual(did, [])
})

test('the visit read that feeds the "skipped" and "ours" guards looks at its error', () => {
  const at = src.indexOf(".select('source, start_at, visit_status, completed_at, completed_by')")
  assert.ok(at >= 0, 'the guards read moved: update this test with it')
  const stmt = src.slice(src.lastIndexOf('\n', at), src.indexOf('\n', at))
  const next = src.slice(src.indexOf('\n', at), src.indexOf('\n', at) + 260)
  assert.match(stmt, /error:\s*existingErr/, 'the read must take its error')
  assert.match(next, /if \(existingErr\) throw/, 'and stop on it, before the guards')
})
