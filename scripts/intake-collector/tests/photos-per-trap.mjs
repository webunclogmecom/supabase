// photos-per-trap.mjs <list.json or "live"> [outdir] : the LIVE survey form page with question list 11 (2026-12-18): each grease trap asks for its
// own photos. The list is answered here and every other call is refused, so nothing is sent or saved. "live" reads the list from the database.
// The case that shaped it: one trap counted, its photos taken, then a second trap found: the photos stay, as trap 1's.
import fs from 'node:fs'
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'C:/Users/FRED/AppData/Local/npm-cache/_npx/9833c18b2d85bc59/node_modules/playwright-core')
const env = Object.fromEntries(fs.readFileSync(new URL('../../../.env', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).replace(/^"|"$/g, '')]))
const live = async () => (await (await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', { method: 'POST', headers: { Authorization: 'Bearer ' + env.SUPABASE_PAT, 'content-type': 'application/json' }, body: JSON.stringify({ query: 'select public.fn_intake_form_current() f' }) })).json())[0].f
const form = process.argv[2] === 'live' || !process.argv[2] ? await live() : JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).form, OUT = process.argv[3]
let pass = 0, fail = 0; const ok = (c, n, v) => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'} ${n}${c || v === undefined ? '' : ' :: ' + JSON.stringify(v).slice(0, 500)}`) }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC', 'base64')
const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
for (const [w, h] of [[390, 844], [1440, 900]]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: w < 500, isMobile: w < 500 }), p = await ctx.newPage(), errs = []; p.on('pageerror', (e) => errs.push(String(e))); const sent = []
  await ctx.route(/supabase\.co/, (r) => { const m = r.request(), cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }; if (m.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors }); let op; try { op = m.postDataJSON().op } catch { op = 'photo' } sent.push(op)
    if (op === 'load') return r.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ ok: true, form, requested: form.sections.flatMap((s) => s.questions.map((x) => x.key)), property: { address: '650 Northwest 33rd Street', city: 'Miami', name: "112-YA Yan's Restaurant" }, maps_key: '' }) })
    return r.abort() })
  await p.goto('https://planner.unclogme.app/intake#code=example'); await p.waitForSelector('[data-q="grease_trap.systems_count"]', { timeout: 30000 }); await p.waitForTimeout(700)
  const has = (k) => p.locator(`[data-q="${k}"]`).count().then((n) => n > 0), tap = async (k) => { await p.locator(`[data-f="${k}"]`).first().click(); await p.waitForTimeout(150) }, name = (k) => p.locator(`[data-q="${k}"] label`).first().innerText().then((t) => t.replace(/\s+/g, ' ').trim()), heads = () => p.locator('.trap > .th').allInnerTexts()
  ok(!(await has('grease_trap.photos')), `${w}: no trap counted, no photos asked`)
  await tap('grease_trap.systems_count:+'); ok(await has('grease_trap.photos') && /^Photos, including the manholes and the clean outs/.test(await name('grease_trap.photos')) && !(await has('grease_trap.all_photos')) && (await heads()).length === 0, `${w}: one trap: the form as it was`, [await name('grease_trap.photos'), await heads()])
  await p.locator('[data-q="grease_trap.photos"] input[type=file]:not([capture])').setInputFiles({ name: 'lid.png', mimeType: 'image/png', buffer: PNG }); await p.waitForTimeout(900); await p.locator('[data-q="grease_trap.photos"] textarea').first().fill('The lid, open')
  await tap('grease_trap.systems_count:+'); ok(JSON.stringify(await heads()) === '["Grease trap 1","Grease trap 2"]' && await has('grease_trap.all_photos') && await has('grease_trap.t2.photos') && !(await has('grease_trap.t3.photos')), `${w}: a second trap: each its own photos, and the ones of all`, await heads())
  ok(/^Photos of it, with its manholes and clean outs/.test(await name('grease_trap.photos')) && await p.locator('[data-q="grease_trap.photos"] textarea').first().inputValue() === 'The lid, open', `${w}: the photo already taken stays, as trap 1's`, await name('grease_trap.photos'))
  const order = await p.evaluate(() => [...document.querySelectorAll('[data-q^="grease_trap."], [data-q="site_map.gt_location"]')].map((e) => e.getAttribute('data-q')).filter((k) => /photos$|size_how|location/.test(k))); ok(JSON.stringify(order) === JSON.stringify(['grease_trap.all_photos', 'grease_trap.photos', 'grease_trap.size_how', 'site_map.gt_location', 'grease_trap.t2.photos', 'grease_trap.t2.size_how', 'grease_trap.t2.location']), `${w}: photos first under each heading, then size, then location`, order)
  ok(/skip this one/i.test(JSON.stringify(form.sections.flatMap((s) => s.questions).find((q) => q.key === 'grease_trap.all_photos').info)), `${w}: the photo of all may be skipped, and it says when`)
  const side = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); ok(side <= 0 && !errs.length, `${w}: nothing sticks out, no error`, [side, errs])
  if (OUT) { fs.mkdirSync(OUT, { recursive: true }); await p.evaluate(() => { const f = document.getElementById('foot'); if (f) f.style.display = 'none' }); const sec = p.locator('.sec').filter({ has: p.locator('[data-q="grease_trap.systems_count"]') }).first(); await sec.screenshot({ path: `${OUT}/form_${w}.png` }) }
  ok(!sent.includes('submit'), `${w}: nothing was sent`, sent); await ctx.close()
}
await b.close(); console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
