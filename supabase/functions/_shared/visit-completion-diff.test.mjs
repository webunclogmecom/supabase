// The check for visit-completion-diff.ts (server audit 2026-12-15: skip empty Jobber rewrites). Offline.
//   node --test supabase/functions/_shared/visit-completion-diff.test.mjs        (from Supabase/, Node 22.13+)
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const src = stripTypeScriptTypes(readFileSync(new URL('./visit-completion-diff.ts', import.meta.url), 'utf8'))
const { changedCompletion } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'))

const held = { completed_at: '2026-12-15T15:00:00+00:00', completed_by: 'Mark', visit_status: 'completed' }

test('the same values in another time format write nothing', () => {
  assert.deepEqual(changedCompletion({ completed_at: '2026-12-15T15:00:00Z', completed_by: 'Mark', visit_status: 'completed' }, held), {})
})
test('an upcoming visit Jobber re-sends unchanged writes nothing', () => {
  assert.deepEqual(changedCompletion({ completed_at: null, completed_by: null, visit_status: 'scheduled' },
    { completed_at: null, completed_by: null, visit_status: 'scheduled' }), {})
})
test('a real completion is kept whole', () => {
  assert.deepEqual(changedCompletion({ completed_at: '2026-12-15T15:00:00Z', completed_by: 'Mark', visit_status: 'completed' },
    { completed_at: null, completed_by: null, visit_status: 'scheduled' }),
    { completed_at: '2026-12-15T15:00:00Z', completed_by: 'Mark', visit_status: 'completed' })
})
test('only the field that changed is kept', () => {
  assert.deepEqual(changedCompletion({ completed_at: '2026-12-15T16:00:00Z', completed_by: 'Mark', visit_status: 'completed' }, held),
    { completed_at: '2026-12-15T16:00:00Z' })
})
test('un-completing in Jobber clears the time', () => {
  assert.deepEqual(changedCompletion({ completed_at: null, visit_status: 'scheduled' }, held), { completed_at: null, visit_status: 'scheduled' })
})
test('an unreadable time or no row read is written, never skipped', () => {
  assert.deepEqual(changedCompletion({ completed_at: 'garbage' }, { completed_at: 'garbage' }), { completed_at: 'garbage' })
  assert.deepEqual(changedCompletion({ visit_status: 'completed' }, null), { visit_status: 'completed' })
})
