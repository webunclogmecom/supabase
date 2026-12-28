// The check for ask-core.ts. Run: node --test supabase/functions/portal-ask/ask-core.test.mjs (Node 22.13+, no network, no key).
// Same loader as hr-sign-in/plan.test.mjs: strip the types, import from a data: URL (this repo is "commonjs").
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
const src = stripTypeScriptTypes(readFileSync(new URL('./ask-core.ts', import.meta.url), 'utf8'))
const { answer, codesIn, factsFor, framed, GUIDES, guideWanted, history, linksOf, LOOKUPS, PLACES, readAnswer, RULES, SHAPE, withGuide } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'))

const A = { words: 'Next visit \u2014 **Dec 28**, Blue Cafe (123-BLU).', direct: null, facts: [{ label: 'Next', value: 'Dec 28' }, { label: 'x', value: '' }], more: '', warning: null }
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })
const said = { stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 100 }, content: [{ type: 'text', text: JSON.stringify(A) }] }
const wants = (name, input) => ({ stop_reason: 'tool_use', usage: { input_tokens: 1000, output_tokens: 100 }, content: [{ type: 'tool_use', id: 't1', name, input }] })
function run(replies, look = async () => ({ rows: [] })) {
  const sent = [], steps = [], tally = { cost: 0, lookups: 0, sources: [] }
  const fetcher = async (_u, o) => { sent.push(JSON.parse(o.body)); return replies.shift() }
  return { sent, steps, tally, done: answer({ key: 'k', question: 'q', earlier: [], tally, signal: new AbortController().signal, look, step: (s) => steps.push(s), fetcher, pause: 1 }) }
}

test('an answer: no long dash, empty parts are null, codes found', () => {
  const a = readAnswer(JSON.stringify(A))
  assert.equal(a.words, 'Next visit, **Dec 28**, Blue Cafe (123-BLU).')
  assert.equal(a.more, null); assert.equal(a.facts.length, 1)
  assert.deepEqual(codesIn(a), ['123-BLU'])
  assert.deepEqual(codesIn({ ...a, words: '900-A&B, 901-57. And 305-555-0100' }), ['900-A&B', '901-57'])
})
test('it looks up, counts what it cost, and names where it looked', async () => {
  const r = run([reply(wants('find_clients', { text: 'blue' })), reply(said)])
  await r.done
  assert.deepEqual(r.steps, ['Looking for "blue"']); assert.deepEqual(r.tally.sources, ['Clients'])
  assert.equal(r.tally.lookups, 1); assert.equal(r.tally.cost.toFixed(4), '0.0060')
})
test('a tool that is not on the list never runs', async () => {
  let ran = 0
  const r = run([reply(wants('run_sql', { q: 'select 1' })), reply(said)], async () => { ran++ })
  await r.done
  assert.equal(ran, 0); assert.equal(r.sent[1].messages.at(-1).content[0].is_error, true)
})
test('a refused lookup is told to the AI, in the words of the refusal', async () => {
  const r = run([reply(wants('invoiced', {})), reply(said)], async () => { throw new Error('Company totals are only for admins.') })
  await r.done
  assert.equal(r.sent[1].messages.at(-1).content[0].content, 'Company totals are only for admins.')
})
test('busy once is tried again, twice is a plain sentence; the limit says so at once', async () => {
  await run([reply({}, 529), reply(said)]).done
  await assert.rejects(run([reply({}, 529), reply({}, 529)]).done, (e) => /Try again in a minute/.test(e.plain))
  await assert.rejects(run([reply({ error: { message: 'You have reached your specified API usage limits.' } }, 400)]).done, (e) => /limit for this month/.test(e.plain))
})
test('the question says the page, or that it does not count', () => {
  const page = { id: 7, code: '123-BLU', name: 'Blue Cafe' }, now = new Date('2026-12-22T18:00:00Z')
  assert.match(framed('q', now, page, true, []), /December 22, 2026.*1:00.PM Eastern.*client_id 7/s)
  assert.match(framed('q', now, page, false, []), /do not assume it is/)
})
test('no lookup asks for a private thing', () => { assert.doesNotMatch(JSON.stringify(LOOKUPS), /lock|gate code|phone|email|password/i) })
const F = { clients: [{ id: 7, code: '123-BLU', name: 'Blue Cafe', site: 70 }, { id: 8, code: null, name: 'Two Sites', site: null }],
  visits: [{ id: 55, day: '2026-11-18', shown: '2026-11-19', client: 'Blue Cafe' }], invoices: [{ id: 901, number: '3778', client_id: 9, client: 'Other' }, { id: 902, number: '3778', client_id: 7, client: 'Blue Cafe' }],
  quotes: [{ id: 40, number: '33', client_id: 7, client: 'Blue Cafe' }], manifests: ['900001'] }
const go = (place, client = null, item = null) => linksOf([{ place, client, item }], F).map(({ to, search, label }) => ({ to, ...(search ? { search } : {}), label }))[0]
test('a place becomes our own address and our own words', () => {
  assert.deepEqual(go('calendar'), { to: '/calendar', label: 'Calendar' })
  assert.deepEqual(go('calendar_day', null, '2026-12-23'), { to: '/calendar', search: { date: '2026-12-23' }, label: 'Calendar, Wed, Dec 23, 2026' })
  assert.deepEqual(go('visit', null, '55'), { to: '/calendar', search: { visit: 55, date: '2026-11-18' }, label: 'Blue Cafe, visit of Thu, Nov 19, 2026' }) // opens on its night, says the day it was done
  assert.deepEqual(go('visit_page', null, '55').to, '/visits/55')
  assert.deepEqual(go('client_sites', '123-BLU'), { to: '/clients/7', search: { tab: 'sites' }, label: 'Blue Cafe, Sites' })
  const llc = { ...F, clients: [{ id: 9, code: '125-LLC', name: '(BLUE ONE LLC) Blue Bar (Beach)', site: null }] }
  assert.equal(linksOf([{ place: 'client_sites', client: '125-LLC', item: null }], llc)[0].label, 'Blue Bar (Beach), Sites')
  assert.deepEqual(go('client_jobs', '8').to, '/clients/8') // no code: by its number
  assert.deepEqual(go('site_file', '123-BLU').to, '/planner/property/70'); assert.deepEqual(go('site_file', '8'), { to: '/planner', search: { q: 'Two Sites' }, label: 'Two Sites, Site file' })
  assert.deepEqual(go('invoice', '123-BLU', '3778').search, { tab: 'billing', invoice: 902 }); assert.deepEqual(go('invoice', null, '3778').to, '/clients/9')
  assert.deepEqual(go('manifest', null, '900001').to, '/derm/manifests/900001'); assert.deepEqual(go('clients_balance'), { to: '/clients', search: { tab: 'balance' }, label: 'Clients with a balance' })
})
test('what is not there gets no link, and none leaves the portal', () => {
  for (const [p, c, i] of [['visit', null, '99'], ['visit', null, null], ['invoice', null, '1'], ['quote', null, '1'], ['manifest', null, '../x'], ['client_sites', '999-NO', null], ['client_sites', null, null], ['https://example.com', null, null], ['constructor', null, null]]) assert.equal(go(p, c, i), undefined, p + i)
  assert.deepEqual(go('calendar_day', null, '2026-13-45'), { to: '/calendar', label: 'Calendar' })
  for (const p of Object.keys(PLACES)) for (const c of [null, '123-BLU', 'https://evil.com']) for (const i of [null, '55', '3778', '33', '900001', '//evil.com', 'https://evil.com']) { const l = go(p, c, i); if (l) assert.match(l.to, /^\/(?!\/)[a-z0-9/-]*$/) }
  assert.equal(linksOf(['calendar', 'calendar', 'map', 'reviews', 'people'].map((place) => ({ place, client: null, item: null })), F).length, 3)
  assert.equal(factsFor([{ place: 'calendar', client: null, item: null }]), null); assert.deepEqual(factsFor([{ place: 'visit', client: null, item: '55' }]).p_visits, [55])
})
test('the reply: links of the list only, no web address in the words, and the talk keeps what was asked, not our addresses', () => {
  const a = readAnswer(JSON.stringify({ ...A, words: 'See https://example.com/x, or (www.example.com).', links: [{ place: 'map', client: null, item: null }, { place: 'jobber', client: null, item: null }] }))
  assert.equal(a.words, 'See that address, or (that address).'); assert.deepEqual(a.links.map((l) => l.place), ['map'])
  assert.deepEqual(JSON.parse(history([{ question: 'q', answer: { ...a, links: linksOf(a.links, F) } }])[1].content).links, [{ place: 'map', client: null, item: null }])
  assert.deepEqual(JSON.parse(history([{ question: 'q', answer: A }])[1].content).links, [])
  assert.deepEqual(SHAPE.properties.links.items.properties.place.enum, Object.keys(PLACES)); for (const p of Object.keys(PLACES)) assert.ok(RULES.includes(`\n  ${p}`), p)
})

// The steps of a guide are OURS: the AI only names it (Fred, 2026-12-28, his pick S3).
test('a guide: only one of the list is kept, its steps are ours, its own button comes first', () => {
  const G = { clients: [{ id: 143, code: '141-NEY', name: 'Neya', site: null }], visits: [], invoices: [], quotes: [], manifests: [] }
  const base = { words: 'It is every 90 days today.', direct: null, facts: [], more: null, warning: null, links: [{ place: 'client_jobs', client: '141-NEY', item: null }, { place: 'calendar', client: null, item: null }] }
  assert.equal(readAnswer(JSON.stringify({ ...base, guide: 'invented_guide', guide_client: '141-NEY' })).wants, undefined)
  assert.equal(readAnswer(JSON.stringify({ ...base, guide: 'none', guide_client: null })).wants, undefined)
  const a = readAnswer(JSON.stringify({ ...base, guide: 'job_frequency', guide_client: '141-NEY', steps: ['a made-up step'] }))
  assert.deepEqual(a.wants, { guide: 'job_frequency', client: '141-NEY' }); assert.equal(a.steps, undefined)
  assert.deepEqual(factsFor(guideWanted(a)).p_clients, ['141-NEY'])
  const out = withGuide(a, G)
  assert.equal(out.wants, undefined); assert.equal(out.guide.name, 'job_frequency'); assert.equal(out.guide.walk, true)
  assert.deepEqual(out.guide.steps, GUIDES.job_frequency.steps)
  assert.deepEqual(out.links.map((l) => [l.to, l.search ?? null, l.label]), [['/clients/143', { tab: 'jobs', guide: 'job_frequency' }, 'Neya, Edit job'], ['/calendar', null, 'Calendar']])
  // the client was not found: the steps still go out, in words, and nothing is opened
  const lost = withGuide(readAnswer(JSON.stringify({ ...base, links: [], guide: 'job_frequency', guide_client: null })), null)
  assert.equal(lost.guide.walk, false); assert.deepEqual(lost.links, [])
  // no guide: as before
  const plain = withGuide(readAnswer(JSON.stringify({ ...base, guide: 'none', guide_client: null })), G)
  assert.equal(plain.guide, null); assert.equal(plain.links.length, 2)
  assert.match(RULES, /Guides:\n  job_frequency \(client\): change how often/); assert.ok(SHAPE.properties.guide.enum.includes('none'))
  // an earlier answer goes back to the AI with the guide's name, never with our steps
  const back = JSON.parse(history([{ question: 'q', answer: out, clients: null }])[1].content)
  assert.equal(back.guide, 'job_frequency'); assert.equal(back.steps, undefined); assert.equal(typeof back.guide, 'string')
})
