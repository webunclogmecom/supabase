import assert from 'node:assert/strict'
import test from 'node:test'

import { accepted, logWebhookEvent } from './responses.ts'

function fakeSupabase({ fail = false, returnedError = null } = {}) {
  const inserts = []

  return {
    inserts,
    client: {
      from(table) {
        assert.equal(table, 'webhook_events_log')
        return {
          async insert(row) {
            if (fail) throw new Error('insert failed')
            if (!returnedError) inserts.push(row)
            return { data: null, error: returnedError }
          },
        }
      },
    },
  }
}

test('preserves a normal payload and webhook metadata', async () => {
  const fake = fakeSupabase()
  const payload = { message: 'hello' }

  await logWebhookEvent(fake.client, 'billing', 'invoice.paid', payload, {
    event_id: 'evt_123',
    entity_type: 'invoice',
    entity_id: 42,
    status: 'failed',
    error_message: 'example',
    processing_ms: 17,
  })

  assert.deepEqual(fake.inserts, [{
    source_system: 'billing',
    event_type: 'invoice.paid',
    event_id: 'evt_123',
    payload,
    entity_type: 'invoice',
    entity_id: 42,
    status: 'failed',
    error_message: 'example',
    processing_ms: 17,
    processed_at: null,
  }])
})

test('preserves a payload whose serialized JSON is exactly 65536 UTF-8 bytes', async () => {
  const fake = fakeSupabase()
  const payload = 'a'.repeat(65534)

  assert.equal(Buffer.byteLength(JSON.stringify(payload), 'utf8'), 65536)
  await logWebhookEvent(fake.client, 'source', 'event', payload)

  assert.equal(fake.inserts[0].payload, payload)
})

test('replaces an oversized ASCII payload with its original serialized byte count', async () => {
  const fake = fakeSupabase()
  const payload = 'a'.repeat(65535)

  await logWebhookEvent(fake.client, 'source', 'event', payload)

  assert.deepEqual(fake.inserts[0].payload, {
    truncated: true,
    original_bytes: 65537,
  })
})

test('counts serialized multibyte payloads as UTF-8 bytes', async () => {
  const fake = fakeSupabase()
  const payload = '\u00e9'.repeat(32768)
  const originalBytes = Buffer.byteLength(JSON.stringify(payload), 'utf8')

  assert.equal(originalBytes, 65538)
  await logWebhookEvent(fake.client, 'source', 'event', payload)

  assert.deepEqual(fake.inserts[0].payload, {
    truncated: true,
    original_bytes: originalBytes,
  })
})

test('does not propagate insert failures', async () => {
  const fake = fakeSupabase({ fail: true })
  const originalConsoleError = console.error
  const errors = []
  console.error = (...args) => errors.push(args)

  try {
    await assert.doesNotReject(
      logWebhookEvent(fake.client, 'source', 'event', { ok: true }),
    )
  } finally {
    console.error = originalConsoleError
  }

  assert.equal(errors.length, 1)
  assert.equal(errors[0][0], 'Failed to log webhook event:')
  assert.match(errors[0][1].message, /insert failed/)
})


test('reports a returned insert error without changing the caller response', async () => {
  const returnedError = { message: 'insert denied', code: '42501' }
  const originalConsoleError = console.error
  const errors = []
  console.error = (...args) => errors.push(args)

  try {
    for (const options of [{}, { returnedError }, { fail: true }]) {
      await logWebhookEvent(fakeSupabase(options).client, 'source', 'event', { ok: true })
      const response = accepted()
      assert.equal(response.status, 202)
      assert.deepEqual(await response.json(), { accepted: true })
    }
  } finally {
    console.error = originalConsoleError
  }

  assert.deepEqual(errors.map(([prefix, error]) => [prefix, error.message]), [
    ['Failed to log webhook event:', 'insert denied'],
    ['Failed to log webhook event:', 'insert failed'],
  ])
})
