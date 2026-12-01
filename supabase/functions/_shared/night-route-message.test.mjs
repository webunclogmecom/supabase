// The "stub check" of plan section 6: every line shape of the night route Slack post, word for word.
//   node --test supabase/functions/_shared/night-route-message.test.mjs   (from Supabase/)
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
const src = stripTypeScriptTypes(readFileSync(new URL('./night-route-message.ts', import.meta.url), 'utf8'))
const { nightRouteMessage, nightLine } = await import('data:text/javascript,' + encodeURIComponent(src))

const base = { test: false, truck: 'Moises', night: 'Tue, Dec 1', link: 'https://calendar.unclogme.app/?visit=1&date=2026-12-01', chained: true, verified: true, nth: 1, threadReply: false, postedAtEtHour: 21 }
const L = (o) => ({ label: '201-ABC Some Grill', link: 'https://calendar.unclogme.app/?visit=7&date=2026-12-01', ...o })

test('a swap of two stops, put back (the plan example)', () => {
  const m = nightRouteMessage({ ...base, lines: [L({ wasStop: 2, moved: { kind: 'stop', stop: 5 }, back: { kind: 'stop', stop: 2 } }), L({ label: '305-XYZ Other', wasStop: 5, moved: { kind: 'stop', stop: 2 }, back: { kind: 'stop', stop: 5 } })] })
  assert.equal(m.header, ':crescent_moon: Night route changed in Jobber')
  assert.equal(m.main, ':crescent_moon: <@U0AL9JZ4V7C> *<https://calendar.unclogme.app/?visit=1&date=2026-12-01|Moises · night of Tue, Dec 1>*: 2 visits were moved in Jobber. The Calendar put the route back.')
  assert.equal(m.lines[0], '• <https://calendar.unclogme.app/?visit=7&date=2026-12-01|201-ABC Some Grill> · was stop 2, moved to stop 5 in Jobber · stop 2 again')
  assert.equal(m.last, 'Nothing to do. To change the route, change it in the Calendar.')
  assert.equal(m.text, 'Visit Calendar: Moises, night of Tue, Dec 1: 2 visits moved in Jobber were put back.')
})

test('the four middles: another stop, another time, another day, no time', () => {
  const b = { kind: 'stop', stop: 3 }
  assert.match(nightLine(L({ wasStop: 3, moved: { kind: 'stop', stop: 5 }, back: b })), / · was stop 3, moved to stop 5 in Jobber · stop 3 again$/)
  assert.match(nightLine(L({ wasStop: 3, moved: { kind: 'time', time: '9:07 PM' }, back: b })), / · was stop 3, moved to 9:07 PM in Jobber · stop 3 again$/)
  assert.match(nightLine(L({ wasStop: 3, moved: { kind: 'day', day: 'Wed, Dec 2' }, back: b })), / · was stop 3, moved to Wed, Dec 2 in Jobber · stop 3 again$/)
  assert.match(nightLine(L({ wasStop: 3, moved: { kind: 'none' }, back: b })), / · was stop 3, set to no time in Jobber · stop 3 again$/)
})

test('not a route (switch off): real times, title night first', () => {
  const m = nightRouteMessage({ ...base, chained: false, truck: 'No truck yet', lines: [L({ moved: { kind: 'time', time: '9:15 PM' }, back: { kind: 'time', time: '1:00 AM' } })] })
  assert.match(m.main, /\*<[^|]+\|night of Tue, Dec 1 · No truck yet>\*: 1 visit was moved in Jobber\. The Calendar put it back\.$/)
  assert.equal(m.lines[0], '• <https://calendar.unclogme.app/?visit=7&date=2026-12-01|201-ABC Some Grill> · moved to 9:15 PM in Jobber · back at 1:00 AM')
})

test('the Start task line', () => {
  assert.equal(nightLine({ label: 'Night Start', moved: { kind: 'time', time: '8:30 PM' }, back: { kind: 'time', time: '7:40 PM' } }), '• Night Start · moved to 8:30 PM in Jobber · back at 7:40 PM')
})

test('a later event that night is a thread reply, with no tag', () => {
  const m = nightRouteMessage({ ...base, threadReply: true, nth: 2, lines: [L({ wasStop: 4, moved: { kind: 'stop', stop: 1 }, back: { kind: 'stop', stop: 4 } })] })
  assert.equal(m.main, '↳ Update to Moises · night of Tue, Dec 1: 1 more visit was moved in Jobber and put back.')
  assert.doesNotMatch(m.main, /<@/)
})

test('the third time that night adds the line asking a person to check', () => {
  const m = nightRouteMessage({ ...base, threadReply: true, nth: 3, lines: [L({ wasStop: 4, moved: { kind: 'stop', stop: 1 }, back: { kind: 'stop', stop: 4 } })] })
  assert.equal(m.lines.at(-1), 'This is the 3rd time tonight. Someone is changing this route in Jobber. Please check with the driver.')
})

test('a put-back not verified', () => {
  const m = nightRouteMessage({ ...base, verified: false, lines: [L({ wasStop: 2, moved: { kind: 'stop', stop: 5 }, back: { kind: 'stop', stop: 2 } }), L({ wasStop: 5, moved: { kind: 'stop', stop: 2 }, back: { kind: 'stop', stop: 5 } })] })
  assert.equal(m.header, ':crescent_moon: Night route differs in Jobber')
  assert.match(m.main, /: 2 visits were moved in Jobber and the Calendar could not put them back yet\. It keeps trying\.$/)
  assert.equal(m.last, 'If the visit still shows a red dot in 30 minutes, press Retry on it in the Calendar.')
})

test('our own failure to send a stop', () => {
  const m = nightRouteMessage({ ...base, verified: false, ourFailure: { stop: 4 }, lines: [] })
  assert.equal(m.header, ':crescent_moon: Night route differs in Jobber')
  assert.match(m.main, /: the Calendar could not send stop 4 to Jobber\. The drivers may see the old order\. It keeps trying\.$/)
  assert.equal(m.text, 'Visit Calendar: Moises, night of Tue, Dec 1: stop 4 could not be sent to Jobber.')
})

test('the route changed in the Calendar at the same time (G9)', () => {
  const m = nightRouteMessage({ ...base, calendarAlsoChanged: true, lines: [L({ wasStop: 2, moved: { kind: 'stop', stop: 5 }, back: { kind: 'stop', stop: 2 } })] })
  assert.match(m.main, /: 1 visit was moved in Jobber, and the route was changed in the Calendar at the same time\. The Calendar put the route back\.$/)
})

test('a test (112-YA) is marked [TEST] and tags nobody', () => {
  const m = nightRouteMessage({ ...base, test: true, lines: [L({ wasStop: 2, moved: { kind: 'stop', stop: 5 }, back: { kind: 'stop', stop: 2 } })] })
  assert.match(m.main, /^:crescent_moon: \[TEST\] \*</)
  assert.match(m.text, /^\[TEST\] Visit Calendar: /)
  assert.doesNotMatch(m.main + m.text, /<@/)
})

test('nobody is tagged from 10 PM to 7 AM ET (pick D3), tagged at 7 AM and 9 PM', () => {
  const one = [L({ wasStop: 2, moved: { kind: 'stop', stop: 5 }, back: { kind: 'stop', stop: 2 } })]
  for (const h of [22, 23, 0, 3, 6]) assert.doesNotMatch(nightRouteMessage({ ...base, postedAtEtHour: h, lines: one }).main, /<@/, `hour ${h}`)
  for (const h of [7, 12, 21]) assert.match(nightRouteMessage({ ...base, postedAtEtHour: h, lines: one }).main, /<@U0AL9JZ4V7C>/, `hour ${h}`)
})
