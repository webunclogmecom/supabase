// old_apps_phone_width.mjs: STANDING CHECK. The pages three old staff apps showed badly on a phone, and the same pages in the
// Ops Portal, must fit a phone (Fred, 2026-12-22: "All three matter"; task 2026-12-22-old-apps-phone-width).
// Found 2026-12-22: the old Stamp Studio's list (column titles on top of each other, number and date cut, the last sheet
// never in reach, also in the portal), the old DERM Tracker (a button fully hidden on Completed visits, Filed manifests
// 532 px wide), the old HR App (370 px wide at 360).
// PASS, per page, on a REAL phone layout at 360, 390 and 430 wide: the page is not wider than the screen; no button, link or
// field is hidden by a box or past the right edge (one inside a box that scrolls sideways is in reach, so it passes); no words
// cut by a box or on top of other words; in a list of sheets no number or date shortened and the last sheet in reach.
// A page that did not load its rows FAILS: an empty page fits any screen.
// It signs in with the READ ONLY test browser (canned session, reads Prod, refuses every write), which lives outside this repo:
//   HARNESS=<path to harness.mjs>   default: the workspace's mockups/2026-11-18-monthly-report-src/harness.mjs
//   node scripts/checks/old_apps_phone_width.mjs          ONLY=derm.unclogme   runs the pages whose address holds that text
// One browser, reads only: count it as one of the three allowed on Prod. Non-zero exit on any failure.
import { pathToFileURL } from 'node:url'
const { open, close, sql } = await import(pathToFileURL(process.env.HARNESS || 'C:/Users/FRED/Desktop/Virtrify/Yannick/Claude/mockups/2026-11-18-monthly-report-src/harness.mjs').href)

const rows = () => document.querySelectorAll('tbody tr').length > 3
const PAGES = [ // [address, did its rows load, options]
  ['https://stamp.unclogme.app/', rows, { sheets: true }],
  ['https://derm.unclogme.app/', () => document.querySelectorAll('main [role=checkbox]').length > 3, { tick: true }],
  ['https://derm.unclogme.app/manifests', () => /#\d{6}/.test(document.body.innerText), {}],
  ['https://hr.unclogme.app/employees', () => document.querySelectorAll('main button, main a[href]').length > 5, {}],
  ['https://hr.unclogme.app/access', () => document.querySelectorAll('main button, main a[href], main [role=switch]').length > 5, {}],
  ['https://ops.unclogme.app/stamp', rows, { sheets: true }],
  ['https://ops.unclogme.app/derm/manifests/visits', () => document.querySelectorAll('main [role=checkbox]').length > 3, { tick: true }],
  ['https://ops.unclogme.app/derm/manifests', () => /#\d{6}/.test(document.body.innerText), {}],
  ['https://ops.unclogme.app/hr/employees', () => document.querySelectorAll('main button, main a[href]').length > 5, {}],
  ['https://ops.unclogme.app/hr/access', () => document.querySelectorAll('main button, main a[href], main [role=switch]').length > 5, {}],
  ['https://clients.unclogme.app/clients/381', () => /Archived jobs/.test(document.body.innerText) && document.querySelectorAll('li button[aria-expanded]').length > 5, {}], // 112-YA has every kind of job row; Open in Jobber, Reopen, Edit and the dots were cut (Fred, 2026-12-28)
  ['https://ops.unclogme.app/clients/381?tab=jobs', () => /Archived jobs/.test(document.body.innerText), {}],
].filter(([u]) => !process.env.ONLY || u.includes(process.env.ONLY))
if (!PAGES.length) { console.log("FAIL  ONLY="+process.env.ONLY+" matches no page, nothing was measured"); process.exit(1) }

// Two lists come from a function call, which the test browser refuses (it cannot tell a read from a write). They are let
// through ONLY while Postgres itself marks the function STABLE (it then cannot write) and the call has no argument, as the
// first active admin; emails and phone numbers are replaced before the page sees them.
const READS = { manifest_list_rows: 'derm', get_access_overview: 'hr' }, stable = new Map()
const WHO = "with p as (select u.id::text as sub, u.email from public.employees e join auth.users u on lower(btrim(u.email)) = lower(btrim(e.email)) where e.status = 'ACTIVE' and e.access_level = 'admin' and u.email_confirmed_at is not null order by e.id limit 1)"
const CLAIMS = "set_config('request.jwt.claims', json_build_object('sub', p.sub, 'email', p.email, 'role', 'authenticated')::text, true)"
const answer = Object.fromEntries(Object.entries(READS).map(([fn, schema]) => [fn, async (args) => {
  if (!stable.has(fn)) { const v = await sql(`select provolatile from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = '${schema}' and p.proname = '${fn}'`); stable.set(fn, Array.isArray(v) && v.length === 1 && v[0].provolatile === 's') }
  if (!stable.get(fn) || Object.keys(args ?? {}).length) return { status: 403, body: { message: 'refused by the check' } }
  const got = await sql(`${WHO}, c as (select ${CLAIMS} from p) select (select ${schema}.${fn}() from c) as j`)
  if (!Array.isArray(got)) return { status: 400, body: { message: 'read failed' } }
  return { body: JSON.stringify(got[0]?.j ?? null).replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'hidden@example.com').replace(/\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g, '(000) 000-0000') } }]))

// Runs in the page: everything that does not fit, as a list of sentences. An empty list = the page fits.
const faults = (sheets) => {
  const h = document.documentElement, cw = h.clientWidth, vh = h.clientHeight, root = document.querySelector('main') ?? document.body, out = []
  const shown = (e) => { for (let n = e; n && n.nodeType === 1; n = n.parentElement) { const c = getComputedStyle(n); if (c.visibility === 'hidden' || c.display === 'none' || Number(c.opacity) < 0.05) return false
    if (c.overflow !== 'visible') { const b = n.getBoundingClientRect(); if (b.width <= 1.5 && b.height <= 1.5) return false } } return true } // words for screen readers only are not on screen
  // where something can show: every box around it that hides or scrolls what leaves it cuts it
  const frame = (start) => { let l = -1e9, r = 1e9, t = -1e9, b = 1e9, by = null, kind = null
    for (let n = start; n && n !== h; n = n.parentElement) { const c = getComputedStyle(n), box = n.getBoundingClientRect()
      if (c.position === 'fixed') break // a pinned box is cut by the screen, not by the boxes around it
      if (c.overflowX !== 'visible') { const nl = box.left + n.clientLeft, nr = nl + n.clientWidth; if (nr < r) { r = nr; by = n; kind = c.overflowX } if (nl > l) l = nl }
      if (c.overflowY !== 'visible') { const nt = box.top + n.clientTop, nb = nt + n.clientHeight; if (nb < b) b = nb; if (nt > t) t = nt } }
    return { l, r, t, b, by, kind } }
  const scrolls = (k) => k === 'auto' || k === 'scroll'
  const pinned = (e) => { for (let n = e; n && n !== h; n = n.parentElement) if (/fixed|sticky/.test(getComputedStyle(n).position)) return true; return false } // a bar that floats over the rows covers them on purpose
  if (h.scrollWidth > cw) out.push(`the page is ${h.scrollWidth} px wide on a ${cw} px screen`)
  // words: cut by a box that hides them, shortened (a sheet's number or date), or on top of other words
  const words = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n && words.length < 3000; n = walk.nextNode()) { const p = n.parentElement, text = n.nodeValue.trim(); if (!text || !p || p.closest('script, style, noscript') || !shown(p)) continue
    const own = getComputedStyle(p).overflowX !== 'visible' && p.scrollWidth > p.clientWidth + 1
    if (own && sheets && (/^\d{6}$/.test(text) || /^[A-Z][a-z]{2} \d{1,2}, \d{4}$/.test(text))) out.push(`"${text}" is shortened: it gets ${p.clientWidth} of ${p.scrollWidth} px`)
    const f = frame(p), rg = document.createRange(); rg.selectNodeContents(n)
    for (const fb of rg.getClientRects()) { if (fb.width < 1 || fb.height < 1) continue
      if (!own && f.by && !scrolls(f.kind) && fb.right > f.r + 1.5 && fb.left < f.r + 200) out.push(`"${text.slice(0, 40)}" is cut: ${Math.round(fb.right - f.r)} px hidden`)
      const v = { l: Math.max(fb.left, f.l), r: Math.min(fb.right, f.r), t: Math.max(fb.top, f.t), b: Math.min(fb.bottom, f.b) }
      if (v.r - v.l > 1 && v.b - v.t > 1) words.push({ ...v, p, pin: pinned(p), s: text.slice(0, 26) }) } }
  for (let i = 0; i < words.length && out.length < 40; i++) for (let j = i + 1; j < words.length; j++) { const a = words[i], b = words[j]; if (a.p === b.p || a.p.contains(b.p) || b.p.contains(a.p) || a.pin !== b.pin) continue
    const x = Math.min(a.r, b.r) - Math.max(a.l, b.l), y = Math.min(a.b, b.b) - Math.max(a.t, b.t); if (x > 2 && y > 3) out.push(`"${a.s}" is on top of "${b.s}" (${Math.round(x)} px)`) }
  // buttons, links and fields: hidden by a box, or past the screen's right edge
  for (const el of root.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=combobox], [role=switch]')) { if (!shown(el)) continue
    const b = el.getBoundingClientRect(); if (b.width < 1 || b.height < 1) continue; const f = frame(el.parentElement), name = (el.textContent.trim() || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.tagName).replace(/\s+/g, ' ').slice(0, 30)
    if (f.by && !scrolls(f.kind) && b.right > f.r + 1.5 && b.left < f.r + 300) out.push(`"${name}" is hidden by a box: ${Math.round(b.right - f.r)} px`)
    else if (!f.by && b.right > cw + 0.5) out.push(`"${name}" is ${Math.round(b.right - cw)} px past the screen's right edge`) }
  // a list of sheets: the last one must come in reach by scrolling what a finger can scroll
  if (sheets) { const all = [...root.querySelectorAll('tbody tr')], last = all[all.length - 1]
    if (!last) out.push('no sheet in the list')
    else { for (let n = last.parentElement; n && n !== h; n = n.parentElement) if (scrolls(getComputedStyle(n).overflowY)) n.scrollTop = n.scrollHeight
      scrollTo(0, h.scrollHeight); const b = last.getBoundingClientRect(), f = frame(last.parentElement), under = Math.round(b.bottom - Math.min(vh, f.b))
      if (under > 0) out.push(`the last sheet stays ${under} px out of reach`); scrollTo(0, 0) } }
  return [...new Set(out)].slice(0, 12)
}

let bad = 0
const say = (ok, label, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${extra ? `: ${extra}` : ''}`); if (!ok) bad++ }
const phone = (cdp, w) => cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: 844, deviceScaleFactor: 2, mobile: true }) // a real phone layout: a window made narrow is 15 px off
const go = async (page, url) => { await page.goto(url, { waitUntil: 'domcontentloaded' }); await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {}); await page.waitForTimeout(3500); await page.evaluate(() => document.fonts.ready) }

const origins = [...new Set(PAGES.map(([u]) => new URL(u).origin))]
for (const [i, origin] of origins.entries()) {
  const o = await open(1280, 844, { who: 'admin', me: { full_name: 'Fred', color_hex: '#3F6212', photo_path: null }, base: origin, dark: false, touch: true, answer })
  const { page } = o, cdp = await o.ctx.newCDPSession(page)
  if (i === 0) { // Controls: the two shapes that must fail and pass, or a clean run proves nothing.
    await phone(cdp, 390)
    await page.setContent('<main><div style="width:300px;overflow:hidden"><div style="display:flex;width:520px"><span>Words that run long, far past the box</span><button style="margin-left:auto">Go</button></div></div><div style="width:900px;height:9px"></div></main>')
    const broken = await page.evaluate(faults, false)
    say(broken.some((s) => /px wide/.test(s)) && broken.some((s) => /"Go" is hidden/.test(s)), 'control: a wide page with a hidden button fails', broken.join(' ; ').slice(0, 160))
    await page.setContent('<main><div style="width:300px"><span>Short words</span> <button>Go</button></div><div style="width:300px;overflow-x:auto"><div style="width:520px"><button style="margin-left:480px">Far</button></div></div></main>')
    const fine = await page.evaluate(faults, false)
    say(fine.length === 0, 'control: a page that fits, with a row to push sideways, passes', fine.join(' ; ').slice(0, 160)) }
  for (const [url, loaded, opt] of PAGES.filter(([u]) => new URL(u).origin === origin)) for (const w of [360, 390, 430]) {
    const label = `${url.replace('https://', '')} at ${w}`
    try { await phone(cdp, w); await go(page, url)
      await page.waitForFunction(loaded, null, { timeout: 15000 }).catch(() => {}) // a slow list is not an empty one
      if (await page.locator('input[type=password]').count() || !(await page.evaluate(loaded))) { say(false, label, 'its rows did not load, so nothing was measured'); continue }
      if (opt.tick) { await page.locator('main [role=checkbox]').first().click({ timeout: 4000 }); await page.waitForTimeout(700) } // a ticked visit shows the row of actions; nothing is saved
      const found = await page.evaluate(faults, Boolean(opt.sheets))
      say(found.length === 0, label, found.slice(0, 4).join(' ; ').slice(0, 300))
    } catch (e) { say(false, label, `could not measure it: ${String(e.message).split('\n')[0].slice(0, 160)}`) } }
  await o.ctx.close()
}
await close()
console.log(bad ? `${bad} FAIL` : 'ALL PASS')
process.exit(bad ? 1 : 0)
