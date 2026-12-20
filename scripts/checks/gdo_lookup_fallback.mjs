// Standing check: the REAL supabase/functions/gdo-lookup/index.ts with a stubbed county, open list and database (Trello #279). No network,
// no key. The county is asked first; its open list answers only when the county does not AND the screen sent open_list: true; a list
// that fails too is never "no permit"; our saved copy is used only while valid and only to read and show.
//   node scripts/checks/gdo_lookup_fallback.mjs            OLD=<file> also compares with an older index.ts while the county answers
import fs from 'node:fs'
import vm from 'node:vm'
import { edgeVmSource } from './edge_vm_source.mjs'
const FN = new URL('../../supabase/functions/', import.meta.url), U = 'https://db.test', OURS = `${U}/storage/v1/object/public/gdo-permits/`
const FILE = 'https://stecmrerportal.blob.core.windows.net/dermdocuments/abcdef0123.pdf'
// The access check, the PDF reader and the scan reader are other files' jobs: stubs. The open-list module is the real one.
const STUB = {
  'access-check': 'export async function checkAppAction() { return null }',
  'gdo-permit-read': 'export async function parsePermit() { return { isDermPermit: PRINTED.n != null, fields: { gdo_number: PRINTED.n, issued_to: "TEST LLC", permit_expiration: PRINTED.until }, missing: [] } }\nexport async function flattenPdf() { return "" }\nexport const trapOf = () => "IGT, 750 gallons"',
  'gdo-permit-scan': 'export async function readScan() { if (PRINTED.boom) throw new Error("Invalid PDF"); return { ok: false, why: "stub" } }\nexport const scanFields = () => ({})',
}
const read = (f) => STUB[f] ?? fs.readFileSync(new URL(`_shared/${f}.ts`, FN), 'utf8')
const plain = (ts) => ts.replace(/^export (?=(async )?function )/gm, '').replace('constructor(public status: number, message: string) { super(message); }', 'status: number; constructor(status: number, message: string) { super(message); this.status = status; }')
const far = '2999-12-31', past = '2020-12-31', COPY = 'copy:GDO-009001-2021-12-31-0123456789ab.pdf'
function load(ts, world) {
  let handler; const asked = [], J = (b, s = 200, h = {}) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json', ...h } })
  const fetch = async (url, o = {}) => {
    url = String(url)
    if (url.startsWith('https://api-ecmrer.miamidade.gov/')) {
      asked.push('county'); const b = JSON.parse(o.body); if ('line' in b) throw new Error('the county was sent our own "line" field')
      if (world.county === 'blocked') return new Response('<html>', { status: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' } })
      if (world.county === 'silent') throw new Error('timeout')
      const doc = { caseNumber: 'GDO-15232', facilityName: 'TEST LLC', houseNumber: '100', streetName: 'TEST', streetType: 'AVE', zipCode: '33100', city: 'MIAMI', folio: '0100', date: '2026-01-05T00:00:00', url: FILE }
      return J({ data: [doc, { ...doc, date: '2025-01-05T00:00:00', url: FILE.replace('abc', 'bcd') }], total: 2 })
    }
    if (url.startsWith('https://services.arcgis.com/')) {
      asked.push('list'); if (world.list === 'error') return J({ error: { message: 'no' } })
      const row = (n, s, a = '100  TEST AVE  ') => ({ attributes: { PERMITNUM: String(n), PERMITSTAT: s, FACNAME: 'TEST LLC      ', ADDRESS: a, FOLIO: '0100' } })
      return J({ features: world.list === 'empty' ? [] : [row(15232, '5'), row(15233, '5'), row(9001, '7'), row(77, '5', '100 SW OTHER ST')] })
    }
    if (url.startsWith(`${U}/rest/v1/gdos`)) return J([
      { id: 1, gdo_number: 'GDO-015232', status: 'ACTIVE', property_id: 5, client_id: 9, permit_document_path: 'gdo/GDO-15232.pdf', permit_expiration: far },
      { id: 2, gdo_number: 'GDO-015233', status: 'ACTIVE', property_id: 5, client_id: 9, permit_document_path: 'gdo/GDO-15233.pdf', permit_expiration: past }])
    if (url.startsWith(`${U}/rest/v1/clients`)) return J([{ id: 9, client_code: '112-YA', name: 'Test' }])
    if (url.startsWith(`${U}/rest/v1/gdo_permit_copies`)) {
      if (o.method === 'POST') { kept.push({ row: JSON.parse(o.body), prefer: o.headers.Prefer }); return new Response(null, { status: 201 }) }
      asked.push('copies'); return J([
        { gdo_number: 'GDO-015232', file: FILE, permit_expiration: '2998-12-31' }, { gdo_number: 'GDO-009001', file: FILE, permit_expiration: past },
        { gdo_number: 'GDO-009001', file: COPY, permit_expiration: '2021-12-31' }])
    }
    if (url.startsWith(`${U}/rest/v1/`)) return J([])
    if (url.startsWith(`${U}/storage/v1/object/gdo-permit-copies/`)) {
      if (o.method === 'POST') { kept.push({ put: url.split('/').pop(), upsert: o.headers['x-upsert'] }); return world.dup ? J({ statusCode: '409', error: 'Duplicate' }, 400) : J({}) }
      return new Response(o.headers?.Authorization ? '%PDF-1.4' : 'no', { status: o.headers?.Authorization ? 200 : 400 })
    }
    if (url.startsWith(OURS) || url === FILE) return new Response('%PDF-1.4', { status: 200 })
    throw new Error('unexpected request ' + url)
  }
  const PRINTED = { n: 'GDO-015232', until: far }, kept = []
  vm.runInNewContext(edgeVmSource(plain(ts), read), { Deno: { env: { get: (k) => (k === 'SUPABASE_URL' ? U : 'k') }, serve: (h) => { handler = h } }, fetch, PRINTED, Response, Request, Headers, Blob, URL, URLSearchParams, AbortSignal, setTimeout, console: { error() {}, log() {} }, Uint8Array, atob, crypto })
  return { asked, PRINTED, kept, call: async (body) => { asked.length = 0; const r = await handler(new Request('https://fn.test', { method: 'POST', body: JSON.stringify(body), headers: { authorization: 'Bearer x' } })); return { s: r.status, b: r.headers.get('content-type')?.includes('json') ? await r.json() : null } } }
}
let bad = 0; const ok = (what, pass, got) => { if (!pass) bad++; console.log(`${pass ? 'ok  ' : 'FAIL'} ${what}${pass ? '' : ' ' + JSON.stringify(got)?.slice(0, 600)}`) }
const ts = fs.readFileSync(new URL('gdo-lookup/index.ts', FN), 'utf8'), Q = { action: 'search', q: '100 Test Ave 33100' }, OPEN = { ...Q, open_list: true }
{
  const f = load(ts, { county: 'blocked' })
  let r = await f.call(Q); ok("blocked, today's screen: county_down, and the open list is not asked", r.s === 502 && r.b.error === 'county_down' && /#gdo-permit/.test(r.b.message) && !f.asked.includes('list'), r)
  r = await f.call(OPEN); const p = Object.fromEntries((r.b.permits ?? []).map((x) => [x.number, x]))
  ok('blocked, a screen that can show it: the open list answers', r.s === 200 && r.b.source === 'open_list' && f.asked[0] === 'county' && f.asked.includes('list'), r)
  ok('only the permits on that street', Object.keys(p).sort().join() === 'GDO-009001,GDO-015232,GDO-015233', Object.keys(p))
  ok('current and not current, the county link, no filings', p['GDO-015232']?.current === true && p['GDO-009001']?.current === false && /caseNumber=GDO-09001&/.test(p['GDO-009001']?.county_link) && p['GDO-015232'].docs === 0 && p['GDO-015232'].newest_doc === '', p)
  ok('our valid copy stands in, our expired copy does not', p['GDO-015232']?.url === OURS + 'gdo/GDO-15232.pdf' && p['GDO-015232'].our_copy === true && p['GDO-015233']?.url === '' && p['GDO-015233'].our_copy === false, p)
  ok('which client holds it still shows', p['GDO-015232']?.ours?.[0]?.client_code === '112-YA', p['GDO-015232'])
  ok('an address written with two spaces reads with one', p['GDO-015232']?.address === '100 TEST AVE', p['GDO-015232'])
  r = await f.call({ ...OPEN, q: 'GDO-15232' }); ok('by number', r.s === 200 && r.b.permits.some((x) => x.number === 'GDO-015232') && r.b.permits.every((x) => x.number === 'GDO-015232'), r)
  const url = OURS + 'gdo/GDO-15232.pdf'
  r = await f.call({ action: 'read', url, number: 'GDO-015232' }); ok('our copy is read', r.s === 200 && r.b.read === true, r)
  f.PRINTED.n = 'GDO-000001'; r = await f.call({ action: 'read', url, number: 'GDO-015232' }); ok("a saved file that is another permit's is not read as this one", r.b.read === false && r.b.why === 'other_permit', r); f.PRINTED.n = 'GDO-015232'
  r = await f.call({ action: 'file', url }); ok('our copy is shown', r.s === 200, r)
  r = await f.call({ action: 'take', url, number: 'GDO-015232' }); ok('our copy is never "taken" from the county', r.s === 400, r)
  for (const u of ['https://example.com/a.pdf', OURS + '../hr/secret.pdf', OURS + 'gdo/unread/x.pdf', `${U}/storage/v1/object/public/other/gdo/GDO-15232.pdf`]) { r = await f.call({ action: 'file', url: u }); ok('refused: ' + u.replace(U, ''), r.s === 400, r) }
}
{
  // copies: true (Fred, 2026-12-20, "Go with B"): the newest PDF of each permit, whoever holds it, and the PDF a person drops
  const f = load(ts, { county: 'blocked' }), P = async (b) => Object.fromEntries((((await f.call(b)).b.permits) ?? []).map((x) => [x.number, x]))
  const without = await P(OPEN); ok('a screen that does not ask for copies gets none', !f.asked.includes('copies') && without['GDO-009001'].url === '' && !('file_until' in without['GDO-015232']) && !('until' in without['GDO-015232'].ours[0]), without)
  const p = await P({ ...OPEN, copies: true })
  ok("our client's file is newer than the kept one: ours, with its end date", p['GDO-015232'].url === OURS + 'gdo/GDO-15232.pdf' && p['GDO-015232'].our_copy === true && p['GDO-015232'].file_until === far, p['GDO-015232'])
  ok('an ended file is given with its date, never as if it were valid', p['GDO-015233'].file_until === past && p['GDO-015233'].our_copy === true, p['GDO-015233'])
  ok('two kept files: the newest one', p['GDO-009001'].url === COPY && p['GDO-009001'].file_until === '2021-12-31', p['GDO-009001'])
  ok('what our record holds comes along', p['GDO-015232'].ours[0].until === far && p['GDO-015232'].ours[0].has_file === true, p['GDO-015232'].ours)
  ok("the county's own search by address", /houseNumber=100&streetName=TEST&documentType=/.test(p['GDO-015232'].address_link), p['GDO-015232'].address_link)
  let r = await f.call({ action: 'read', url: COPY }); ok('a kept file is read, with its trap', r.s === 200 && r.b.read === true && r.b.fields.trap === 'IGT, 750 gallons', r)
  r = await f.call({ action: 'file', url: COPY }); ok('a kept file is shown', r.s === 200, r)
  r = await f.call({ action: 'take', url: COPY, number: 'GDO-009001' }); ok('a kept file is never "taken" from the county', r.s === 400, r)
  for (const u of ['copy:../gdo-permits/gdo/GDO-15232.pdf', 'copy:GDO-009001.pdf', COPY + '?x']) { r = await f.call({ action: 'file', url: u }); ok('refused: ' + u, r.s === 400, r) }
  const pdf = btoa('%PDF-1.4 x'); f.PRINTED.until = '2027-12-31'
  r = await f.call({ action: 'keep', pdf_base64: pdf }); const [a, b] = f.kept
  ok('a dropped permit is kept: never over a file, its row once', r.s === 200 && r.b.number === 'GDO-015232' && r.b.until === '2027-12-31' && /^GDO-015232-2027-12-31-[0-9a-f]{12}\.pdf$/.test(a.put) && a.upsert === 'false' && b.row.file === 'copy:' + a.put && /ignore-duplicates/.test(b.prefer), [r, f.kept])
  ok('the row says which permit and until when', b.row.gdo_number === 'GDO-015232' && b.row.permit_expiration === '2027-12-31', b)
  f.kept.length = 0
  for (const [what, set, body] of [['not a PDF', {}, btoa('hello there')], ['nothing sent', {}, ''], ['not a grease permit', { n: null }, pdf], ['no end date', { until: null }, pdf], ['a PDF nobody can open', { n: null, boom: true }, pdf]]) {
    const was = { ...f.PRINTED }; Object.assign(f.PRINTED, set); r = await f.call({ action: 'keep', pdf_base64: body }); Object.assign(f.PRINTED, was)
    ok(`${what}: refused in words, nothing kept`, r.s === 422 && r.b.error === 'refused' && /nothing was kept/.test(r.b.message) && !f.kept.length, [r, f.kept])
  }
  const d = load(ts, { county: 'blocked', dup: true }); r = await d.call({ action: 'keep', pdf_base64: pdf }); ok('the same file dropped twice is no error', r.s === 200, r)
}
{ const f = load(ts, { county: 'blocked', list: 'error' }), r = await f.call(OPEN); ok('both down: county_down, never "no permit"', r.s === 502 && r.b.error === 'county_down', r) }
{ const f = load(ts, { county: 'blocked', list: 'empty' }), r = await f.call(OPEN); ok('nothing on the open list: 0 permits, and it says which list', r.s === 200 && r.b.permits.length === 0 && r.b.source === 'open_list', r) }
{ const f = load(ts, { county: 'silent' }), r = await f.call(OPEN); ok('a county that does not answer at all: the open list answers', r.s === 200 && r.b.source === 'open_list', r) }
{
  const f = load(ts, { county: 'up' }), r = await f.call(OPEN), p = r.b.permits?.[0]
  ok("the county answers again: its own search is back by itself, and the open list is not asked", r.s === 200 && r.b.source === 'county' && !f.asked.includes('list') && p.docs === 2 && p.url === FILE && p.newest_doc === '2026-01-05' && p.current === undefined, r)
  if (process.env.OLD) for (const q of ['100 Test Ave 33100', 'GDO-15232', 'Test', '112-YA']) {
    const o = load(fs.readFileSync(process.env.OLD, 'utf8'), { county: 'up' }), a = await o.call({ action: 'search', q }), b = await f.call({ action: 'search', q }); delete a.b.source; delete b.b.source
    ok(`same answer as the old version for "${q}"`, JSON.stringify(a) === JSON.stringify(b) && o.asked.join() === f.asked.join() && a.s === 200, [a, b])
  }
}
console.log(bad ? `${bad} FAILED` : 'all ok'); process.exit(bad ? 1 : 0)
