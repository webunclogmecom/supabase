import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

const lookupModule = new URL('./entity-links.ts', import.meta.url).href
const clientModule = new URL('./supabase-client.ts', import.meta.url).href
let lookupResult
const fake = {
  from(table) {
    assert.equal(table, 'entity_source_links')
    const filters = []
    return {
      select(columns) {
        assert.equal(columns, 'entity_id')
        return this
      },
      eq(column, value) {
        filters.push([column, value])
        return this
      },
      limit(count) {
        assert.equal(count, 1)
        return this
      },
      async maybeSingle() {
        assert.deepEqual(filters, [
          ['entity_type', 'vehicle'],
          ['source_system', 'samsara'],
          ['source_id', '42'],
        ])
        return lookupResult
      },
    }
  },
}

const mockUrl = 'data:text/javascript,'
  + encodeURIComponent('export const supabase = globalThis.__entityLinkLookupFake')
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === lookupModule && new URL(specifier, lookupModule).href === clientModule) {
      return { url: mockUrl, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    return nextLoad(url, url === lookupModule ? { ...context, format: 'module-typescript' } : context)
  },
})

globalThis.__entityLinkLookupFake = fake
let findEntityBySourceId
try {
  ({ findEntityBySourceId } = await import('./entity-links.ts'))
} finally {
  delete globalThis.__entityLinkLookupFake
  hooks.deregister()
}

const lookup = () => findEntityBySourceId('vehicle', 'samsara', '42')

test('returns an entity ID for a successful lookup', async () => {
  lookupResult = { data: { entity_id: 17 }, error: null }
  assert.equal(await lookup(), 17)
})

test('returns null for an error-free miss', async () => {
  lookupResult = { data: null, error: null }
  assert.equal(await lookup(), null)
})

test('rejects a returned database error before a caller can take its missing-link path', async () => {
  let fallbacks = 0
  async function findOrFallback() {
    const id = await lookup()
    if (id === null) {
      fallbacks++
      return 99
    }
    return id
  }

  lookupResult = { data: null, error: null }
  assert.equal(await findOrFallback(), 99)
  assert.equal(fallbacks, 1)

  lookupResult = { data: null, error: { message: 'synthetic database failure' } }
  await assert.rejects(findOrFallback(), { message: 'entity_source_links lookup failed' })
  assert.equal(fallbacks, 1)
})
