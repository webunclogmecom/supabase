import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

const handlerUrl = new URL('./index.ts', import.meta.url).href
const serviceCallerUrl = new URL('../_shared/service-caller.ts', import.meta.url).href
const schemaUrl = new URL('../../../schema/v2_schema.sql', import.meta.url)
const schema = readFileSync(schemaUrl, 'utf8')
const indexes = [...schema.matchAll(
  /CREATE UNIQUE INDEX "(idx_esl_(?:entity_source|source_id))" ON "public"\."entity_source_links" USING "btree" \(([^)]+)\);/g,
)]
assert.equal(indexes.length, 2)
assert.match(schema, /CREATE TABLE IF NOT EXISTS "public"\."entity_source_links" \([^;]*"entity_id" bigint NOT NULL/)

let db
let flags
let loggedErrors
let returnStringId
let failFlag
let failRead
let disappear
const fakeClient = {
  from(table) {
    if (table === 'visit_sync_flags') {
      return {
        async upsert(row) {
          if (failFlag) throw new Error('synthetic flag transport failure')
          flags.push(row)
          return { error: null }
        },
      }
    }
    assert.equal(table, 'entity_source_links')
    const filters = {}
    return {
      async upsert({ entity_type, entity_id, source_system, source_id }, options) {
        assert.equal(options.onConflict, 'entity_type,source_system,source_id')
        const conflict = options.ignoreDuplicates
          ? 'DO NOTHING'
          : 'DO UPDATE SET entity_id = excluded.entity_id'
        try {
          db.prepare(
            'INSERT INTO entity_source_links VALUES (?, ?, ?, ?) ' +
            'ON CONFLICT (entity_type, source_system, source_id) ' + conflict,
          ).run(entity_type, entity_id, source_system, source_id)
          return { error: null }
        } catch (error) {
          return { error }
        }
      },
      select(columns) {
        assert.equal(columns, 'entity_id')
        return this
      },
      eq(field, value) {
        filters[field] = value
        return this
      },
      async maybeSingle() {
        assert.deepEqual(filters, { entity_type: 'visit', source_system: 'jobber', source_id: 'gid' })
        if (failRead) return { data: null, error: { message: 'synthetic ownership read failure' } }
        if (disappear) db.exec("DELETE FROM entity_source_links WHERE source_id = 'gid'")
        const entityId = owner()
        return {
          data: entityId === undefined ? null : { entity_id: returnStringId ? String(entityId) : entityId },
          error: null,
        }
      },
    }
  },
}

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === handlerUrl && specifier.startsWith('https://esm.sh/@supabase/')) {
      return {
        url: 'data:text/javascript,export const createClient = () => globalThis.__jobberLinkTestClient',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url !== handlerUrl && url !== serviceCallerUrl) return nextLoad(url, context)
    let source = readFileSync(new URL(url), 'utf8')
    if (url === handlerUrl) source += '\nexport { linkVisit };'
    return { format: 'module', source: stripTypeScriptTypes(source), shortCircuit: true }
  },
})
globalThis.__jobberLinkTestClient = fakeClient
globalThis.Deno = { env: { get: () => 'offline-fixture' }, serve: () => {} }
const originalLog = console.log
const originalError = console.error
let linkVisit
try {
  ({ linkVisit } = await import('./index.ts'))
} finally {
  hooks.deregister()
  delete globalThis.__jobberLinkTestClient
  delete globalThis.Deno
}

test.beforeEach(() => {
  db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE entity_source_links (entity_type TEXT NOT NULL, entity_id INTEGER NOT NULL, source_system TEXT NOT NULL, source_id TEXT NOT NULL)')
  for (const [, name, columns] of indexes) {
    db.exec('CREATE UNIQUE INDEX ' + name + ' ON entity_source_links (' + columns + ')')
  }
  flags = []
  loggedErrors = []
  returnStringId = false
  failFlag = false
  failRead = false
  disappear = false
  console.log = () => {}
  console.error = (...args) => loggedErrors.push(args)
})
test.afterEach(() => {
  db.close()
  console.log = originalLog
  console.error = originalError
})

function owner(gid = 'gid') {
  return db.prepare(
    "SELECT entity_id FROM entity_source_links WHERE entity_type = 'visit' AND source_system = 'jobber' AND source_id = ?",
  ).get(gid)?.entity_id
}

test('creates a missing link and accepts a retry by the same owner', async () => {
  await linkVisit(11, 'gid')
  await linkVisit(11, 'gid')
  assert.equal(owner(), 11)
  assert.equal(flags.length, 0)
})

test('accepts the same owner when the client returns its ID as a string', async () => {
  await linkVisit(11, 'gid')
  returnStringId = true
  await linkVisit(11, 'gid')
  assert.equal(owner(), 11)
  assert.equal(flags.length, 0)
})

test('preserves the existing owner when a different visit claims the same GID', async () => {
  await linkVisit(11, 'gid')
  let failure
  try {
    await linkVisit(22, 'gid')
  } catch (error) {
    failure = error
  }
  assert.equal(owner(), 11, 'the second write must not reassign the GID')
  assert.match(failure?.message ?? '', /already linked to a different local visit/)
  assert.equal(flags.length, 1)
  assert.equal(flags[0].visit_id, 22)
  assert.match(flags[0].detail, /^gid:/)
  assert.deepEqual(loggedErrors, [])
  assert.equal(flags[0].reason, 'link_write_failed')
})

test('preserves a different GID already assigned to the same visit', async () => {
  await linkVisit(11, 'gid')
  await assert.rejects(linkVisit(11, 'other-gid'), /UNIQUE constraint failed/)
  assert.equal(owner(), 11)
  assert.equal(owner('other-gid'), undefined)
  assert.equal(flags[0].reason, 'link_write_failed')
})

test('flags an ownership read failure and does not report success', async () => {
  failRead = true
  await assert.rejects(linkVisit(11, 'gid'), /synthetic ownership read failure/)
  assert.equal(flags[0].reason, 'link_write_failed')
})

test('flags a missing ownership row and does not report success', async () => {
  disappear = true
  await assert.rejects(linkVisit(11, 'gid'), /Jobber visit link could not be verified/)
  assert.equal(flags[0].reason, 'link_write_failed')
})

test('preserves the link failure when flagging also fails', async () => {
  await linkVisit(11, 'gid')
  failFlag = true
  await assert.rejects(linkVisit(22, 'gid'), /already linked to a different local visit/)
  assert.equal(owner(), 11)
  assert.equal(loggedErrors.length, 1)
  assert.match(loggedErrors[0][2].message, /synthetic flag transport failure/)
})
