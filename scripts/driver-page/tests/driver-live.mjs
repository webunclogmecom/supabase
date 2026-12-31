// node driver-live.mjs <outdir> [property_id=162]
// Live check of the PUBLIC driver page (Picture Planner /driver#code=...), plan
// Building Apps/docs/2026-09-25_page-builder-and-driver-page-plan.md, build step 3.
// Reads the property's driver link from the DB (never prints it), then:
//   1. SSR HTML of /driver: no supabase chunk in its modulepreload list;
//   2. the static-import closure of the /driver route chunk: no supabase chunk, no createClient / GoTrue;
//   3. a real browser at 360 / 390 / 768 / 1280: the page shows the fixture's data, every photo decodes,
//      no request goes to /rest/v1 or /auth/v1, no request but driver-page carries the code (no page tracker since
//      Visitor analytics went off on 2026-11-14; if one comes back it must send code=redacted),
//      no sideways scroll, no tap target under 44px;
//   4. a malformed and an unknown code show "This link is not valid."
// Writes screenshots to <outdir>. Needs a [TEST] approved page on the property (see the migration notes).
import fs from 'node:fs'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/FRED/AppData/Local/npm-cache/_npx/9833c18b2d85bc59/node_modules/playwright-core')
const [out = './driver-shots', propArg = '162'] = process.argv.slice(2)
fs.mkdirSync(out, { recursive: true })
const env = Object.fromEntries(fs.readFileSync(new URL('../../../.env', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).replace(/^['"]|['"]$/g, '')]))
const sql = async (q) => (await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', { method: 'POST', headers: { Authorization: 'Bearer ' + env.SUPABASE_PAT, 'content-type': 'application/json' }, body: JSON.stringify({ query: q }) })).json()
const [link] = await sql(`select public_id from public.property_page_links where property_id = ${Number(propArg)}`)
if (!link) throw new Error('no driver link for property ' + propArg)
const CODE = link.public_id
// What the page must show comes from the newest APPROVED version of this property, never from fixed text, so the
// test works on any property (162, 1164, ...). Hours: each day in content.hours is either overnight, any time
// (00:00 to 00:00) or a plain window; a day not in it reads "No access".
const [ver] = await sql(`select content from public.property_pages where property_id = ${Number(propArg)} and approved_at is not null order by version desc limit 1`)
const FACTS = (ver && ver.content && ver.content.facts) || {}
const HOURS = (ver && ver.content && ver.content.hours) || {}
const PINS = (ver && ver.content && ver.content.site_map && ver.content.site_map.pins) || {}
const [prop] = await sql(`select p.address, c.client_code from public.properties p join public.clients c on c.id = p.client_id where p.id = ${Number(propArg)}`)
const WANT_HOURS = { overnight: Object.values(HOURS).some((h) => h && h.close < h.open), anyTime: Object.values(HOURS).some((h) => h && h.open === '00:00' && h.close === '00:00'), noAccess: Object.keys(HOURS).length < 7 }
const HOST = 'https://planner.unclogme.app'
const results = []
const ok = (name, cond, extra = '') => results.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + String(extra).replaceAll(CODE, '<code>') : ''}`)

// 1 + 2. SSR HTML and the route chunk closure
const html = await (await fetch(HOST + '/driver')).text()
const preloads = [...html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/g)].map((m) => m[1])
ok('SSR /driver preloads no supabase chunk', preloads.length > 0 && !preloads.some((h) => /supabase/i.test(h)), preloads.join(' '))
const all = new Map()
const fetchChunk = async (name) => { if (!all.has(name)) all.set(name, await (await fetch(HOST + '/assets/' + name)).text()); return all.get(name) }
const entry = (html.match(/\/assets\/(index-[^"']+\.js)/) || [])[1]
const root = entry ? await fetchChunk(entry) : ''
const driverChunk = (root.match(/driver-[A-Za-z0-9_-]+\.js/) || [])[0]
ok('the root chunk names a /driver route chunk', !!driverChunk, driverChunk)
const seen = new Set()
const walk = async (name) => {
  if (seen.has(name)) return; seen.add(name)
  const src = await fetchChunk(name)
  for (const m of src.matchAll(/(?:from|import)\s*["']\.\/([A-Za-z0-9_.-]+\.js)["']/g)) await walk(m[1])
}
if (driverChunk) await walk(driverChunk)
const closure = [...seen]
ok('the /driver static-import closure has no supabase chunk', closure.length > 0 && !closure.some((n) => /supabase/i.test(n)), closure.join(' '))
ok('no createClient / GoTrue in the /driver closure', closure.every((n) => !/createClient\(|GoTrueClient/.test(all.get(n))))
ok('no HTML sink in the /driver closure', closure.every((n) => !/dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML|InfoWindow/.test(all.get(n))))
// positive control for the closure walk: the root chunk must itself be reachable and non-empty
ok('control: the root chunk was fetched', root.length > 10000, root.length)

// 3. a real browser
const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--disable-blink-features=AutomationControlled'] })
for (const [name, w, h, dpr] of [['phone360', 360, 740, 2], ['phone390', 390, 844, 2], ['tablet768', 768, 1024, 1], ['desktop1280', 1280, 900, 1]]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr, isMobile: w < 700, hasTouch: w < 700 })
  const p = await ctx.newPage()
  const reqs = []
  p.on('request', (r) => reqs.push({ url: r.url(), body: r.postData() || '' }))
  await p.goto(HOST + '/driver#code=' + CODE)
  await p.waitForFunction(() => /Checked by|not valid|Could not open/.test(document.body.innerText), null, { timeout: 20000 })
  await p.waitForTimeout(1500)
  // Photos are lazy: bring each into view and let it decode (or fail) before judging it, then go back up.
  await p.evaluate(async () => { for (const i of [...document.images]) { i.scrollIntoView(); await Promise.race([i.decode().catch(() => {}), new Promise((r) => setTimeout(r, 8000))]) } scrollTo(0, 0) })
  const m = await p.evaluate(() => ({
    text: document.body.innerText,
    title: document.title,
    overflowX: document.documentElement.scrollWidth > innerWidth,
    imgs: [...document.images].filter((i) => i.getBoundingClientRect().width > 0).map((i) => ({ ok: i.complete && i.naturalWidth > 0, src: i.currentSrc.slice(0, 60) })),
    small: [...document.querySelectorAll('a,button')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 44 && !e.closest('.gm-style') && !e.closest('#lovable-badge, [id*="lovable" i]') && !/^Edit with/.test((e.textContent || '').trim()) }).map((e) => (e.textContent || '').trim().slice(0, 24) + ':' + Math.round(e.getBoundingClientRect().height)).slice(0, 8),
    hash: location.hash.length,
    // 2026-12-31: the Page Builder shows this page to the staff, and the browser's own hover box is not our tooltip
    titles: [...document.querySelectorAll('[title]')].filter((e) => e.tagName !== 'IFRAME' && !e.closest('.gm-style')).map((e) => e.tagName.toLowerCase() + (e.dataset.sfDirections ? ' directions' : e.dataset.sfCall !== undefined ? ' call' : '')),
    dirs: [...document.querySelectorAll('a')].map((a) => a.href).filter((h) => /google\.com\/maps\/dir\//.test(h)),
  }))
  await p.screenshot({ path: `${out}/${name}_top.png` })
  await p.screenshot({ path: `${out}/${name}_full.png`, fullPage: true })
  if (name === 'phone390') {
    ok('shows the client and the checked chip', m.text.includes(prop.client_code) && /Checked by/.test(m.text), m.text.slice(0, 120).replace(/\n/g, ' | '))
    ok('shows the gate code and lock box code of the approved version', [FACTS.gate_code, FACTS.lock_box_code].filter(Boolean).length > 0 && [FACTS.gate_code, FACTS.lock_box_code].filter(Boolean).every((c) => m.text.includes(String(c))), JSON.stringify([FACTS.gate_code ? 'gate' : null, FACTS.lock_box_code ? 'lock box' : null]))
    // the box shows only today; the other days are behind "See every day"
    const every = p.getByRole('button', { name: 'See every day' })
    if (await every.count()) await every.click()
    m.text = await p.evaluate(() => document.body.innerText)
    ok('hours as the approved version has them (overnight / any time / no access)', Object.keys(HOURS).length > 0 && (!WANT_HOURS.overnight || /overnight/i.test(m.text)) && (!WANT_HOURS.anyTime || /Any time/i.test(m.text)) && (!WANT_HOURS.noAccess || /No access/i.test(m.text)), JSON.stringify(WANT_HOURS))
    // ONE Directions link since the Site file (2026-09-28): the truck spot, else the grease trap, else the property's address
    const pin = [PINS.truck, PINS.gt].find((x) => x && x.lat != null)
    const dirOk = m.dirs.length === 1 && (pin ? m.dirs[0].endsWith(`destination=${pin.lat},${pin.lng}`)
      : decodeURIComponent(m.dirs[0].split('destination=')[1] || '') === prop.address)
    ok('ONE Directions link: the truck spot, else the grease trap, else the address', dirOk, JSON.stringify({ target: pin ? (pin === PINS.truck ? 'truck' : 'gt') : 'address', dirs: m.dirs.length }))
    ok('tab title names no client', m.title === 'Site file · Picture Planner · UnclogMe', m.title)
    ok('fragment still present after load', m.hash > 10)
  }
  ok(`${name}: no link or button carries a hover text of the browser's own (a title)`, m.titles.length === 0, m.titles.join(', '))
  ok(`${name}: every visible photo decodes`, m.imgs.length > 0 && m.imgs.every((i) => i.ok), JSON.stringify(m.imgs))
  ok(`${name}: no sideways scroll`, !m.overflowX)
  ok(`${name}: no tap target under 44px`, m.small.length === 0, m.small.join(', '))
  ok(`${name}: no request to /rest/v1 or /auth/v1`, !reqs.some((r) => /\/rest\/v1|\/auth\/v1/.test(r.url)))
  await p.waitForTimeout(1500)
  // Lovable "Visitor analytics" is OFF in this project since 2026-11-14 (Fred), so NO tracker is the expected state
  // (same as shared-session/guard-shipped.mjs). If a tracker comes back, its page view must carry code=redacted.
  // /__l5e/maps-app-check*.js (first seen 2026-12-10) is not one: Lovable's Google Maps App Check helper, read that day; it reads no address and sends nothing but to Google Maps.
  const tracker = reqs.filter((r) => /\/~api\/analytics|\/__l5e\/(?!maps-app-check)|\/~flock\.js/.test(r.url))
  ok(`${name}: no page tracker (Visitor analytics off), or it carries code=redacted`, tracker.length === 0 || tracker.some((r) => r.body.includes('code=redacted')), tracker.length ? `${tracker.length} tracker requests` : 'tracker=NONE (Visitor analytics off)')
  // control for the leak check below: the capture does see the code where it belongs (the driver-page POST body)
  ok(`${name}: control: the driver-page request carries the code`, reqs.some((r) => /functions\/v1\/driver-page/.test(r.url) && r.body.includes(CODE)))
  ok(`${name}: the page tracker never carries the code`, reqs.every((r) => !r.url.includes(CODE) || /functions\/v1\/driver-page/.test(r.url)) && tracker.every((r) => !r.body.includes(CODE)), `${tracker.length} tracker requests`)
  await ctx.close()
}
// 4. bad and unknown codes
for (const [label, frag] of [['malformed', '#code=short'], ['unknown', '#code=AAAAAAAAAAAAAAAAAAAAAA'], ['no code', '']]) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } })
  const p = await ctx.newPage()
  await p.goto(HOST + '/driver' + frag)
  await p.waitForFunction(() => /not valid|Could not open|Checked by/.test(document.body.innerText), null, { timeout: 20000 }).catch(() => {})
  ok(`${label} code shows "This link is not valid."`, /This link is not valid/.test(await p.evaluate(() => document.body.innerText)))
  await ctx.close()
}
await b.close()
console.log(results.join('\n'))
if (results.some((r) => r.startsWith('FAIL'))) { console.log('SOME FAILED'); process.exitCode = 1 } else console.log('ALL PASS')
