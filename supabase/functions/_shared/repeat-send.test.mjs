// The check for repeat-send.ts, D1 and Q4 (the 10-minute question before a repeat send). Offline: nothing is called or sent.
//   node --test supabase/functions/_shared/repeat-send.test.mjs        (from Supabase/, Node 22.13+)
// Same loader as staff.test.mjs: strip the types, import from a data: URL. The last block reads both senders' source and
// checks the question sits before anything is rendered or mailed, and only for a person.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const src = stripTypeScriptTypes(readFileSync(new URL('./repeat-send.ts', import.meta.url), 'utf8'))
const { REPEAT_WINDOW_MINUTES, recentSends, senderName, repeatAnswer } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'))

const now = Date.parse('2026-12-14T15:00:00Z')
const ago = (ms) => new Date(now - ms).toISOString()
const MIN = 60_000
const staff = [
  { id: 9, full_name: 'Pat Duplicate', email: 'pat@unclogme.com' },
  { id: 4, full_name: 'Pat', email: ' Pat@Unclogme.com ' },
  { id: 5, full_name: '  ', email: 'blank@unclogme.com' },
  { id: 6, full_name: 'Sam', email: 'sam@ayache.com' },
]

test('the window is 10 minutes: 9:59 asks, 10:00 and later does not', () => {
  assert.equal(REPEAT_WINDOW_MINUTES, 10)
  const rows = [
    { id: 'a', sent_at: ago(10 * MIN), sent_by_email: null },
    { id: 'b', sent_at: ago(10 * MIN - 1000), sent_by_email: null },
    { id: 'c', sent_at: ago(10 * MIN + 1), sent_by_email: null },
    { id: 'd', sent_at: ago(3 * MIN), sent_by_email: null },
    { id: 'e', sent_at: ago(-30_000), sent_by_email: null },          // 30 s ahead of this clock: just sent
    { id: 'f', sent_at: 'not a time', sent_by_email: null },          // unreadable: never asks
    { id: 'g', sent_at: ago(400 * 24 * 60 * MIN), sent_by_email: null },
  ]
  assert.deepEqual(recentSends(rows, now).map((r) => r.id), ['e', 'd', 'b'])
  assert.deepEqual(recentSends([], now), [])
})

test('who sent it: a name, the office account or the system, never an address', () => {
  assert.equal(senderName('pat@unclogme.com', staff), 'Pat')               // case and spaces, lowest id
  assert.equal(senderName('SAM@ayache.com ', staff), 'Sam')
  assert.equal(senderName(null, staff), 'The system')                          // the hourly sweep writes no sender
  assert.equal(senderName('  ', staff), 'The system')
  assert.equal(senderName('Contact@unclogme.com', staff), 'The office account')
  assert.equal(senderName('blank@unclogme.com', staff), 'Someone')            // a blank name is no name
  assert.equal(senderName('stranger@example.com', staff), 'Someone')
  assert.equal(senderName('pat@unclogme.com', []), 'Someone')               // the employees read failed or was empty
})

test("the question in Fred's words, with nothing technical in it", () => {
  const pat = { sent_at: ago(3 * MIN + 20_000), sent_by_email: 'pat@unclogme.com' }
  const a = repeatAnswer(pat, 1, 'city', staff, now)
  assert.equal(a.message, 'Pat sent this to the city 3 minutes ago. Send it again?')
  assert.equal(a.error, 'sent_recently')
  assert.equal(a.who, 'Pat')
  assert.equal(a.minutes, 3)
  assert.match(a.detail, /^blocker=sent_recently /)
  assert.equal(repeatAnswer(pat, 1, 'client', staff, now).message, 'Pat sent this to the client 3 minutes ago. Send it again?')
  assert.equal(repeatAnswer(pat, 2, 'client', staff, now).message, 'Pat sent 2 of these to the clients 3 minutes ago. Send them again?')
  assert.equal(repeatAnswer(pat, 3, 'city', staff, now).message, 'Pat sent 3 of these to the city 3 minutes ago. Send them again?')
  assert.equal(repeatAnswer({ sent_at: ago(20_000), sent_by_email: null }, 1, 'city', staff, now).message,
    'The system sent this to the city less than a minute ago. Send it again?')
  assert.equal(repeatAnswer({ sent_at: ago(-5000), sent_by_email: 'x@example.com' }, 1, 'city', staff, now).minutes, 0)
  assert.equal(repeatAnswer({ sent_at: ago(MIN + 1), sent_by_email: 'sam@ayache.com' }, 1, 'city', staff, now).message,
    'Sam sent this to the city 1 minute ago. Send it again?')
  for (const count of [1, 2]) for (const to of ['city', 'client']) {
    const m = repeatAnswer({ sent_at: ago(9 * MIN), sent_by_email: 'stranger@example.com' }, count, to, staff, now).message
    assert.doesNotMatch(m, /@|blocker|sent_recently|confirm_repeat/)
  }
})

// The two senders: the question comes after the person checks and before the first render or Resend call, never for the
// service key (the sweep), never for a preview, and confirm_repeat is the way through.
const body = (name) => readFileSync(new URL(`../${name}/index.ts`, import.meta.url), 'utf8')
test('send-derm-email asks before both loops, after the preview, only a person, unless confirm_repeat', () => {
  const s = body('send-derm-email')
  const serve = s.indexOf('Deno.serve(')
  const ask = s.indexOf('repeatAnswer(', serve)
  assert.ok(ask > s.indexOf("if (body?.preview === true)", serve), 'after the preview returns')
  assert.ok(ask < s.indexOf("if (target === 'city') {", serve), 'before the city loop')
  assert.ok(ask < s.indexOf('renderVisitReport(', serve) || s.indexOf('renderVisitReport(', serve) === -1)
  assert.ok(ask < s.indexOf('api.resend.com/emails', serve), 'before any Resend call')
  assert.match(s, /if \(!isMachineCaller && body\?\.confirm_repeat !== true\) \{/)
  assert.match(s, /\.eq\('recipient_type', target\)\.eq\('status', 'sent'\)\.eq\('is_test', isTest\)/)
  assert.match(s, /return jsonResponse\(repeatAnswer\(.*\), 409, cors\)/)
})

test('send-visit-photos-email asks before already_sent and before the render, unless confirm_repeat', () => {
  const s = body('send-visit-photos-email')
  const serve = s.indexOf('Deno.serve(')
  const ask = s.indexOf('repeatAnswer(', serve)
  assert.ok(ask > s.indexOf("const denied = await checkAppAction(bearer, 'send_visit_photos_email')", serve), 'after the person check')
  assert.ok(ask < s.indexOf("error: 'already_sent'", serve), 'before already_sent')
  assert.ok(ask < s.indexOf('PDF_SERVICE_URL || !PDF_SERVICE_API_KEY', serve), 'before the render')
  assert.ok(ask < s.indexOf('api.resend.com/emails', serve), 'before the Resend call')
  assert.match(s, /if \(recent\.length > 0 && !confirmRepeat\) \{/)
  assert.match(s, /const confirmResend = body\?\.confirm_resend === true \|\| confirmRepeat/)
})
