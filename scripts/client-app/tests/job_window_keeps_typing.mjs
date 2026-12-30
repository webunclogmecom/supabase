// LIVE Client App (clients.unclogme.app), the job window (New job / Edit job) on 112-YA (client 381), 2026-12-30:
// what a person types stays when the window's list of services arrives a moment after the window opens.
// The fault: the window filled its form a second time when that list arrived (about 0.3 s after the FIRST opening since the
// page loaded) and wiped what had been typed. The Ops Portal got the same fix on 2026-12-29 (portal 6cfb93c; its check is
// the vault's Building Apps/Ops Portal/docs/tools/ask-window.mjs, mode `steps`).
//
// At 1440 and 375, each on a fresh page load (the list is kept after the first opening, so only the first one can show it):
//   - New job: Frequency and Instructions typed at once; the list is held back HOLD ms; both stay, and the list shows.
//   - Edit job on the test job (112-YA's open Service Agreement job): Frequency typed at once; it stays, and once the list
//     has arrived the job's service is ticked with its price and quantity. 112-YA's open jobs hold no service line, so ONE
//     line is added to the answer the page gets, in this browser only (a real service name read from the database).
// Sign-in faked (a FAKE token); PostgREST GETs forwarded READ-ONLY with the service key (never printed); every write is
// refused before it leaves the browser and counted: the count must be 0. Cancel is pressed, never Save.
//   node scripts/client-app/tests/job_window_keeps_typing.mjs [outdir]     HOLD=1200 by default
// Exit 0 = all pass. On the site as it was before 2026-12-30 it FAILS the "keeps" lines (the control: Frequency reads ""
// in New job and the job's own number in Edit job).
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { ARGS, ORIGIN, clientUrl, OLD_HOST } from '../base.mjs'
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/FRED/AppData/Local/npm-cache/_npx/9833c18b2d85bc59/node_modules/playwright-core')
const ENV = [new URL('../../../.env', import.meta.url), 'C:/Users/FRED/Desktop/Virtrify/Yannick/Claude/Supabase/.env'].find((p) => fs.existsSync(p))
const env = Object.fromEntries(fs.readFileSync(ENV, 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).replace(/^['"]|['"]$/g, '')]))
const sql = async (q) => (await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', { method: 'POST', headers: { Authorization: 'Bearer ' + env.SUPABASE_PAT, 'content-type': 'application/json' }, body: JSON.stringify({ query: 'set transaction read only; ' + q }) })).json()
const SB = 'https://wbasvhvvismukaqdnouk.supabase.co', KEY = env.SUPABASE_SERVICE_ROLE_KEY
const HOLD = Number(process.env.HOLD || 1200)
const out = ARGS[0] || './job_window_shots'; fs.mkdirSync(out, { recursive: true })
if (!OLD_HOST) { console.log('FAIL this check is for the old host only; the portal has ask-window.mjs steps'); process.exit(1) }

// ---- the test job and a real service, read from the database, never hard-coded ----
const [f] = await sql(`select
  (select json_build_object('id', j.id, 'number', j.job_number, 'freq', j.frequency_days) from public.jobs j where j.client_id = 381 and j.job_status not in ('archived','closed','destroyed') and j.title ilike 'service agreement%' order by j.id desc limit 1) as job,
  (select count(*) from client.line_items li join public.jobs j on j.id = li.job_id where j.client_id = 381 and j.job_status not in ('archived','closed','destroyed')) as open_lines,
  (select title from public.service_line_items where schedulable and reason = 'Service Agreement' and code ~ '^0[1-7]' order by code limit 1) as service`)
if (!f?.job || !f.service) { console.log('FAIL fixture: 112-YA needs one open Service Agreement job, and the catalogue one service 01 to 07', JSON.stringify(f)); process.exit(1) }
const JOB = f.job, LINE = { id: 990000001, job_id: JOB.id, quote_id: null, invoice_id: null, visit_id: null, name: f.service, description: null, quantity: 2, unit_price: 123.45, total_price: 246.9, taxable: false }
const TYPED = String(JOB.freq) === '45' ? '60' : '45', WORDS = 'typed before the list came'

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const exp = Math.floor(Date.now() / 1000) + 3600
const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'visual.check@ayache.com', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() }
const session = { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user.id, email: user.email, role: 'authenticated', aud: 'authenticated', exp })}.${Buffer.from('fake-signature-not-real-32bytes!').toString('base64url')}`, refresh_token: 'fake-refresh', token_type: 'bearer', expires_in: 3600, expires_at: exp }
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
let pass = 0, fail = 0
const ok = (c, name, v) => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'} ${name}${c || v === undefined ? '' : ' :: ' + String(JSON.stringify(v) ?? v).slice(0, 400)}`) }

async function open(w) {
  const phone = w < 768
  const ctx = await browser.newContext({ viewport: { width: w, height: phone ? 844 : 900 }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone })
  await ctx.addCookies([{ name: 'sb-wbasvhvvismukaqdnouk-auth-token', value: encodeURIComponent(JSON.stringify(session)), domain: '.unclogme.app', path: '/', secure: true, sameSite: 'Lax' }])
  await ctx.addInitScript((u) => { try { localStorage.setItem('sb-wbasvhvvismukaqdnouk-auth-token-user', JSON.stringify({ user: u })) } catch {} }, user)
  const p = await ctx.newPage()
  const st = { errors: [], writes: [], listAsked: 0, listAt: 0, lineReads: 0, strays: new Set() }
  p.on('pageerror', (e) => st.errors.push(String(e)))
  // a publish must never move the app to another database: every *.supabase.co call goes to our own project
  p.on('request', (r) => { const h = new URL(r.url()).hostname; if (/\.supabase\.(co|in)$/.test(h) && h !== new URL(SB).hostname) st.strays.add(h) })
  await p.route(SB + '/auth/v1/**', (x) => x.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(user) }))
  await p.route(SB + '/storage/v1/**', (x) => x.fulfill({ status: 400, contentType: 'application/json', body: '{}' }))
  await p.route(SB + '/realtime/**', (x) => x.abort())
  await p.route(SB + '/functions/v1/**', (x) => {
    const r = x.request(), path = new URL(r.url()).pathname
    if (r.method() === 'OPTIONS') return x.fulfill({ status: 200, headers: { 'access-control-allow-methods': 'POST, OPTIONS' }, body: 'ok' })
    // the two calls every client page makes when it loads (a check of the session, the contacts refresh): not the window's
    let b = null; try { b = r.postDataJSON() } catch {}
    if (path !== '/functions/v1/emergency-session' && !(path === '/functions/v1/save-client-contact' && b?.action === 'refresh')) st.writes.push('fn ' + path)
    return x.abort()
  })
  await p.route(SB + '/rest/v1/**', async (x) => {
    const r = x.request(), m = r.method(), u = new URL(r.url()), n = u.pathname.split('/').pop()
    if (m === 'OPTIONS') return x.fulfill({ status: 204 })
    if (m === 'GET' || m === 'HEAD') {
      const list = n === 'service_line_items'
      if (list) { st.listAsked++; await new Promise((go) => setTimeout(go, HOLD)) }   // the list arrives AFTER the person started typing
      // apikey only: sent as "Authorization: Bearer", an sb_ secret key returns 0 rows (measured 2026-11-05)
      const rh = r.headers(), h = { apikey: KEY }
      for (const k of ['accept', 'accept-profile', 'content-profile', 'prefer', 'range']) if (rh[k]) h[k] = rh[k]
      try {
        const res = await fetch(r.url(), { method: m, headers: h })
        if (res.status === 401 || res.status === 403) return x.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
        let body = Buffer.from(await res.arrayBuffer())
        // the one stand-in: the test job gets one service line, in the answer this page reads its jobs' lines from
        if (n === 'line_items' && res.ok && (u.searchParams.get('job_id') || '').includes(String(JOB.id))) { const rows = JSON.parse(body.toString('utf8')); if (Array.isArray(rows)) { st.lineReads++; body = Buffer.from(JSON.stringify([...rows, LINE])) } }
        if (list) st.listAt = Date.now()
        return x.fulfill({ status: res.status, headers: Object.fromEntries([...res.headers].filter(([k]) => !/^(content-encoding|content-length|transfer-encoding)$/i.test(k))), body })
      } catch (e) { st.errors.push('fwd ' + e.message); return x.abort() }
    }
    if (m === 'POST' && n === 'get_my_access') return x.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ employee_id: 1, group: 'admin', me: { full_name: 'Visual Check', color_hex: null, photo_path: null }, apps: [{ app: 'client_app', name: 'Client App', parent: null, mode: 'on', level: 'edit' }] }) })
    st.writes.push(m + ' ' + n)
    return x.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"refused by the check"}' })
  })
  await p.goto(clientUrl(381))
  await p.getByRole('button', { name: 'New job' }).first().waitFor({ timeout: 30000 })
  await p.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {})
  await p.waitForTimeout(800)
  return { ctx, p, st }
}

// what the window shows: the two typed boxes, the ticked services with their price and quantity boxes, the size of the page
const read = (p) => p.evaluate(() => {
  const d = [...document.querySelectorAll('[role=dialog]')].find((x) => x.querySelector('#job-frequency'))
  if (!d) return null
  const boxes = [...d.querySelectorAll('input[type=checkbox], [role=checkbox]')], on = (b) => b.matches('input') ? b.checked : b.getAttribute('aria-checked') === 'true'
  const row = (b) => { let e = b; for (let i = 0; i < 6 && e.parentElement && e.parentElement !== d; i++) { e = e.parentElement; if (e.querySelector('input[type=number], input[inputmode=decimal], input[placeholder="0.00"]')) break } return e }
  return { freq: d.querySelector('#job-frequency').value, off: d.querySelector('#job-frequency').disabled, words: d.querySelector('#job-instructions')?.value ?? null, boxes: boxes.length,
    ticked: boxes.filter(on).map((b) => ({ text: row(b).innerText.replace(/\s+/g, ' ').trim().slice(0, 90), values: [...row(b).querySelectorAll('input:not([type=checkbox])')].map((i) => i.value) })),
    wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, client: document.documentElement.clientWidth }
})

async function run(w, kind) {
  const { ctx, p, st } = await open(w), tag = `${kind} job at ${w}`
  try {
    if (kind === 'New') await p.getByRole('button', { name: 'New job' }).first().click()
    else {
      // the job's own card: the nearest box around the button that holds no other job's Edit button
      const found = await p.evaluate((num) => { for (const b of document.querySelectorAll('button[aria-label="Edit job"]')) { let e = b; for (let i = 0; i < 8 && e.parentElement; i++) { e = e.parentElement; if (e.querySelectorAll('button[aria-label="Edit job"]').length > 1) break; if (e.innerText.includes('#' + num)) { b.setAttribute('data-check-edit', ''); return true } } } return false }, JOB.number)
      ok(found, `${tag}: the test job #${JOB.number} is on the page with its Edit button`)
      if (!found) return
      await p.locator('[data-check-edit]').click()
    }
    await p.locator('#job-frequency').waitFor({ timeout: 15000 })
    const was = await read(p)
    // typed at once, as a person who knows the window does
    await p.locator('#job-frequency').click(); await p.keyboard.press('Control+a'); await p.keyboard.type(TYPED)
    if (kind === 'New') { await p.locator('#job-instructions').click(); await p.keyboard.type(WORDS) }
    const typedAt = Date.now(), mid = await read(p)
    for (const end = Date.now() + HOLD + 15000; !st.listAt && Date.now() < end;) await p.waitForTimeout(100)
    await p.waitForTimeout(900)
    const s = await read(p)
    ok(st.listAsked === 1 && st.listAt > typedAt && mid.freq === TYPED, `${tag}: the list of services came ${st.listAt - typedAt} ms AFTER the typing (asked once, held ${HOLD} ms)`, { asked: st.listAsked, typedAt, listAt: st.listAt, mid: mid.freq, off: was.off })
    ok(s.freq === TYPED, `${tag}: Frequency keeps ${TYPED} (it read "${was.freq}" when the window opened)`, s.freq)
    if (kind === 'New') { ok(s.words === WORDS, `${tag}: Instructions keep the typed words`, s.words); ok(s.boxes > 0 && s.ticked.length === 0, `${tag}: the list shows its services (${s.boxes}), none ticked`, s.ticked) }
    else {
      ok(st.lineReads > 0, `${tag}: the page read the job's lines with the one stand-in line`, st.lineReads)
      ok(s.ticked.length === 1 && s.ticked[0].text.includes(LINE.name) && s.ticked[0].values.includes(String(LINE.unit_price)) && s.ticked[0].values.includes(String(LINE.quantity)), `${tag}: once the list came, "${LINE.name}" is ticked with price ${LINE.unit_price} and quantity ${LINE.quantity}`, s.ticked)
    }
    ok(s.wide <= 0, `${tag}: nothing scrolls sideways (the page is ${s.client} px wide)`, s.wide)
    await p.screenshot({ path: `${out}/${kind.toLowerCase()}-${w}.png` })
    await p.getByRole('button', { name: 'Cancel' }).last().click()
    await p.locator('#job-frequency').waitFor({ state: 'detached', timeout: 8000 }).catch(() => {})
    ok(!(await read(p)), `${tag}: Cancel closed the window`)
    // what must not change: opened again, the window is filled afresh (the typed number is gone, the job's own values are back)
    await (kind === 'New' ? p.getByRole('button', { name: 'New job' }).first() : p.locator('[data-check-edit]')).click()
    await p.locator('#job-frequency').waitFor({ timeout: 15000 }); await p.waitForTimeout(700)
    const again = await read(p)
    ok(again.freq === was.freq && (kind === 'New' ? again.words === '' && again.ticked.length === 0 : again.ticked.length === 1 && again.ticked[0].values.includes(String(LINE.unit_price))), `${tag}: opened again, it is filled afresh (Frequency "${was.freq}"${kind === 'New' ? ', nothing typed, nothing ticked' : ', the service ticked with its price'})`, again)
    await p.getByRole('button', { name: 'Cancel' }).last().click()
    await p.locator('#job-frequency').waitFor({ state: 'detached', timeout: 8000 }).catch(() => {})
    ok(st.writes.length === 0 && st.errors.length === 0, `${tag}: nothing was written or asked to be, and the page had no error`, { writes: st.writes, errors: st.errors })
    ok(st.strays.size === 0, `${tag}: every database call went to our own project`, [...st.strays])
  } catch (e) { ok(false, `${tag}: the check ran to its end`, String(e.message).slice(0, 300)); await p.screenshot({ path: `${out}/${kind.toLowerCase()}-${w}-stopped.png` }).catch(() => {}) } finally { await ctx.close() }
}

console.log(`${ORIGIN}, client 381 (112-YA), test job #${JOB.number} (frequency ${JOB.freq}, ${f.open_lines} real lines on its open jobs), typing ${TYPED}`)
for (const w of [1440, 375]) for (const kind of ['New', 'Edit']) await run(w, kind)
await browser.close()
console.log(`\n${fail ? 'FAILED' : 'ALL PASS'}: ${pass} pass, ${fail} fail. Pictures: ${out}`)
process.exit(fail ? 1 : 0)
