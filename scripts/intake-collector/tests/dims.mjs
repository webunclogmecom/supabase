// dims.mjs <outdir> [--live] : the grease trap measurements as three number boxes, question list version 9 (Fred, 2026-12-18:
// "instead of a Text field let's make it 3 fields of L x W x H ... inches and let's put that right after the Photos of the capacity
// plate ... question"; his pick "Whole group moves up").
// Makes its own [TEST] forms on the test property 1164 and removes them. Nothing is submitted, no photo is sent.
// Without --live the built scripts/intake-collector/intake.html is served at the real address (the server is the real one).
// FORM_JSON=<file> uses that question list for the test form (a rehearsal before the migration); default: the live list.
// The five contexts of shots.mjs: 360 and 390 touch, 768 touch, 768 mouse, 1280 mouse. Exit 1 on any failure.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/FRED/AppData/Local/npm-cache/_npx/9833c18b2d85bc59/node_modules/playwright-core')
const env = Object.fromEntries(fs.readFileSync(new URL('../../../.env', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).replace(/^"|"$/g, '')]))
const sql = async (q) => { const j = await (await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', { method: 'POST', headers: { Authorization: 'Bearer ' + env.SUPABASE_PAT, 'content-type': 'application/json' }, body: JSON.stringify({ query: q }) })).json(); if (!Array.isArray(j)) throw new Error(JSON.stringify(j).slice(0, 300)); return j }
const OUT = process.argv[2] || './dims_shots', LIVE = process.argv.includes('--live'); fs.mkdirSync(OUT, { recursive: true })
const PAGE = 'https://planner.unclogme.app/intake.html', HTML = LIVE ? null : fs.readFileSync(fileURLToPath(new URL('../intake.html', import.meta.url)), 'utf8')
const lit = (o) => "'" + JSON.stringify(o).replaceAll("'", "''") + "'::jsonb"
const listSql = process.env.FORM_JSON ? lit(JSON.parse(fs.readFileSync(process.env.FORM_JSON, 'utf8'))) : 'public.fn_intake_form_current()'
const mk = async (s, tag) => (await sql(`INSERT INTO public.property_intakes (property_id, form_snapshot, requested, requested_by)
  SELECT 1164, s, to_jsonb(public.fn_intake_normalise_requested(s, (SELECT array_agg(question_key) FROM client.v_intake_questions))), '[TEST] collector page check (dims ${tag})'
    FROM (SELECT ${s} s) x RETURNING id, token, form_snapshot ->> 'version' AS v`))[0]
const made = []
let pass = 0, fail = 0, secrets = []
const ok = (c, name, v) => { c ? pass++ : fail++; let t = c || v === undefined ? '' : ' :: ' + String(JSON.stringify(v)).slice(0, 300); for (const s of secrets) t = t.replaceAll(s, '<token>'); console.log(`${c ? 'PASS' : 'FAIL'} ${name}${t}`) }
const K = 'grease_trap.capacity_measure', GROUP = ['grease_trap.capacity_photos', 'grease_trap.size_from', K, 'grease_trap.capacity_gallons', 'site_map.gt_location']
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
const errors = []
async function open(token, w, h, touch, draft) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: touch ? 2 : 1, isMobile: touch && w < 700, hasTouch: touch })
  const page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(String(e)))
  if (HTML) await page.route(PAGE, (rt) => rt.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: HTML }))
  if (draft) await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v) }, ['intake-draft-' + token, JSON.stringify(draft)])
  await page.goto(PAGE + '#code=' + token)
  await page.waitForSelector('[data-q="grease_trap.systems_count"]', { timeout: 30000 }); await page.waitForTimeout(600)
  return { ctx, page }
}
const press = (page, sel) => page.locator(sel).first().click()
const ans = (page, k = K) => page.evaluate((k) => A[k], k)
const boxes = (page, k = K) => page.locator(`[data-q="${k}"] .dims input`)
try {
  const f = await mk(listSql, 'v9'); made.push(f.id); secrets.push(f.token)
  ok(f.v === '9', 'the test form carries question list version 9', f.v)
  for (const [name, w, h, touch] of [['phone360', 360, 740, true], ['phone390', 390, 844, true], ['tablet768', 768, 1024, true], ['laptop768', 768, 1024, false], ['desktop1280', 1280, 900, false]]) {
    const { ctx, page } = await open(f.token, w, h, touch)
    await page.evaluate(() => localStorage.clear()); await page.reload(); await page.waitForSelector('[data-q="grease_trap.systems_count"]'); await page.waitForTimeout(500)
    // the count questions (Fred, 2026-12-18: "put them side to side"): two per row from 600 px, stacked on a phone
    const cnt = await page.evaluate(() => { const R = (k) => { const q = document.querySelector(`[data-q="${k}"]`); if (!q) return null; const b = q.getBoundingClientRect(), s = q.querySelector('.step').getBoundingClientRect(); return { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height), sy: Math.round(s.top), sr: Math.round(s.right), r: Math.round(b.right) } }
      const col = document.querySelector('.sec').getBoundingClientRect(); return { a: R('grease_trap.systems_count'), b: R('grease_trap.cleanouts_count'), c: R('grease_trap.manhole_count'), d: R('grease_trap.sample_ports'), lone: R('water_tank.count') || R('lift_station.count'), colW: Math.round(col.width), side: document.documentElement.scrollWidth > window.innerWidth + 1 } })
    if (w >= 600) {
      ok(cnt.a.y === cnt.b.y && cnt.b.x > cnt.a.r && cnt.a.h === cnt.b.h && cnt.a.w === cnt.b.w && cnt.a.sy === cnt.b.sy, `${name}: grease trap systems and clean outs sit side by side, same size, steppers on one line`, cnt)
      ok(cnt.c.y === cnt.d.y && cnt.d.x > cnt.c.r && cnt.c.y > cnt.a.y + cnt.a.h - 1 && cnt.c.sy === cnt.d.sy, `${name}: manholes and sample ports sit side by side under them`, cnt)
      ok([cnt.a, cnt.b, cnt.c, cnt.d].every((q) => q.sr <= q.r) && !cnt.side, `${name}: each stepper stays inside its card, no sideways scroll`, cnt)
    } else ok(cnt.b.y >= cnt.a.y + cnt.a.h && cnt.b.x === cnt.a.x && cnt.a.w === cnt.colW && cnt.c.y >= cnt.b.y + cnt.b.h, `${name}: on a phone the count questions stay one under the other, full width`, cnt)
    ok(!cnt.lone || cnt.lone.w === cnt.colW, `${name}: a count question on its own keeps the full width`, cnt.lone)
    await page.locator('.sec', { hasText: 'Grease trap' }).first().evaluate((e) => e.scrollIntoView({ block: 'start' })); await page.evaluate(() => window.scrollBy(0, -12)); await page.waitForTimeout(200)
    await page.screenshot({ path: path.join(OUT, `${name}_counts.png`) })
    await press(page, '[data-f="grease_trap.systems_count:+"]'); await page.waitForTimeout(400)
    ok(!(await page.locator(`[data-q="${K}"]`).count()), `${name}: the boxes wait for "Measurements" to be picked`)
    await press(page, '[data-f="grease_trap.size_from=Measurements"]'); await page.waitForTimeout(400)
    const order = await page.evaluate((G) => [...document.querySelectorAll('#qs [data-q]')].map((e) => e.getAttribute('data-q')).filter((k) => G.includes(k)), GROUP)
    ok(order.join() === GROUP.join(), `${name}: the photos, then the size question, the three boxes, the gallons, then the map`, order)
    const info = await page.evaluate((k) => { const q = document.querySelector(`[data-q="${k}"]`); return { label: q.querySelector('label').textContent.replace(/\s+/g, ' ').trim(), names: [...q.querySelectorAll('.dims .dl')].map((e) => e.textContent), units: [...q.querySelectorAll('.dims .du')].map((e) => e.textContent), n: q.querySelectorAll('.dims input').length, text: q.querySelectorAll('input[type=text]:not(.dims input)').length, hint: q.querySelector('.qi')?.textContent } }, K)
    ok(info.label === 'Measurements (optional)' && info.n === 3 && info.names.join() === 'Length,Width,Height' && info.units.join() === 'in,in,in' && info.text === 0, `${name}: three boxes named Length, Width, Height, each in inches, no text box`, info)
    ok(info.hint === 'Length, width and height, in inches.', `${name}: the (i) says height`, info.hint)
    const bx = boxes(page)
    await bx.nth(0).fill('48'); await bx.nth(1).fill('24'); await bx.nth(2).fill('36'); await page.waitForTimeout(200)
    ok(await ans(page) === '48 x 24 x 36 in', `${name}: 48, 24, 36 is kept as "48 x 24 x 36 in"`, await ans(page))
    // the look: one row, inside the card, nothing cut, the right size for the context
    const look = await page.evaluate((k) => { const q = document.querySelector(`[data-q="${k}"]`), c = q.getBoundingClientRect(); const r = [...q.querySelectorAll('.dims input')].map((e) => { const b = e.getBoundingClientRect(), s = getComputedStyle(e); return { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height), font: parseFloat(s.fontSize), cut: e.scrollWidth > e.clientWidth + 1, inCard: b.left >= c.left && b.right <= c.right + 1 } }); return { r, side: document.documentElement.scrollWidth > window.innerWidth + 1 } }, K)
    ok(look.r.every((b) => b.y === look.r[0].y) && look.r.every((b) => b.inCard && !b.cut) && !look.side, `${name}: the three boxes sit on one row inside the card, no number cut, no sideways scroll`, look)
    ok(touch ? look.r.every((b) => b.h >= 44 && b.font >= 16) : look.r.every((b) => b.h === 40 && b.font === 14), `${name}: ${touch ? 'touch size (44 px or more, 16 px text)' : 'PC size (40 px, 14 px text)'}`, look.r)
    await page.locator(`[data-q="grease_trap.capacity_photos"]`).evaluate((e) => e.scrollIntoView({ block: 'start' })); await page.evaluate(() => window.scrollBy(0, -12)); await page.waitForTimeout(200)
    await page.screenshot({ path: path.join(OUT, `${name}.png`) })
    if (name === 'phone390') {
      await bx.nth(1).focus(); await page.waitForTimeout(150)
      const frames = await page.evaluate((k) => { const e = document.querySelectorAll(`[data-q="${k}"] .dims input`)[1], s = getComputedStyle(e), p = getComputedStyle(e.parentElement); return { outline: s.outlineStyle, ring: s.boxShadow !== 'none', parentRing: p.boxShadow !== 'none' || p.outlineStyle !== 'none' } }, K)
      ok(frames.ring && frames.outline === 'none' && !frames.parentRing, 'phone390: a focused box shows one frame', frames)
      await page.locator(`[data-q="${K}"]`).screenshot({ path: path.join(OUT, 'phone390_card_focus.png') })
      // typing rules
      await bx.nth(0).fill(''); await bx.nth(0).pressSequentially('23,5'); ok(await bx.nth(0).inputValue() === '23.5' && await ans(page) === '23.5 x 24 x 36 in', 'a comma is a decimal point: 23,5 is 23.5', [await bx.nth(0).inputValue(), await ans(page)])
      await bx.nth(0).fill(''); await bx.nth(0).pressSequentially('4a8"'); ok(await bx.nth(0).inputValue() === '48', 'letters and marks are not kept: 4a8" is 48', await bx.nth(0).inputValue())
      ok(await bx.nth(0).getAttribute('inputmode') === 'decimal', 'the phone shows the number keys', await bx.nth(0).getAttribute('inputmode'))
      await bx.nth(1).fill(''); ok(await ans(page) === '48 x ? x 36 in', 'a box left empty is kept as "?"', await ans(page))
      await bx.nth(1).fill('24')
      await page.reload(); await page.waitForSelector(`[data-q="${K}"] .dims input`); await page.waitForTimeout(400)
      ok((await boxes(page).evaluateAll((l) => l.map((e) => e.value))).join() === '48,24,36', 'after a reload the three numbers are back in their boxes', await boxes(page).evaluateAll((l) => l.map((e) => e.value)))
      for (let i = 0; i < 3; i++) await boxes(page).nth(i).fill('')
      ok(await ans(page) === undefined, 'all three emptied: no answer is kept', await ans(page))
      await boxes(page).nth(0).fill('48'); await boxes(page).nth(1).fill('24'); await boxes(page).nth(2).fill('36')
      // the other choice, and a second trap
      await press(page, '[data-f="grease_trap.size_from=Model on the plate"]'); await page.waitForTimeout(400)
      ok(!(await page.locator(`[data-q="${K}"]`).count()) && await page.locator('[data-q="grease_trap.model"] input[type=text]').count() === 1, '"Model on the plate" shows the model box and hides the three boxes')
      await press(page, '[data-f="grease_trap.size_from=Measurements"]'); await page.waitForTimeout(400)
      ok((await boxes(page).evaluateAll((l) => l.map((e) => e.value))).join() === '48,24,36', 'back on "Measurements" the numbers are still there')
      await press(page, '[data-f="grease_trap.systems_count:+"]'); await page.waitForTimeout(400)
      await press(page, '[data-f="grease_trap.t2.size_from=Measurements"]'); await page.waitForTimeout(400)
      const t2 = await page.evaluate(() => { const all = [...document.querySelectorAll('#qs [data-q]')].map((e) => e.getAttribute('data-q')); const q = document.querySelector('[data-q="grease_trap.t2.capacity_measure"]'); return { n: q.querySelectorAll('.dims input').length, after: all.indexOf('grease_trap.t2.capacity_measure') > all.indexOf('grease_trap.t2.location') && all.indexOf('grease_trap.t2.location') > all.indexOf('site_map.gt_location') } })
      ok(t2.n === 3 && t2.after, 'grease trap 2 has its own three boxes, in its own block after trap 1', t2)
      await boxes(page, 'grease_trap.t2.capacity_measure').nth(0).fill('30'); ok(await ans(page, 'grease_trap.t2.capacity_measure') === '30 x ? x ? in' && await ans(page) === '48 x 24 x 36 in', 'trap 2 is kept apart from trap 1', [await ans(page, 'grease_trap.t2.capacity_measure'), await ans(page)])
      const sent = await page.evaluate(() => JSON.stringify(Object.keys(A))); ok(!/:d\d/.test(sent), 'no extra answer keys are made', sent)
    }
    await ctx.close()
  }
  // a measurement typed as free text on a phone before the change
  for (const [typed, want, name] of [['23"x17"x16"', '23,17,16', 'typed like 23"x17"x16" fills the three boxes'], ['48 x 24 x 36 inches', '48,24,36', 'typed like 48 x 24 x 36 inches fills the three boxes'], ['Long 180" deep 84" ancho 48"', ',,', 'typed in words leaves the boxes empty'], ['2.6\u2019x1.6\u2019x3.8\u2019', ',,', 'typed in feet leaves the boxes empty']]) {
    const g = await mk(listSql, 'draft'); made.push(g.id); secrets.push(g.token)
    const { ctx, page } = await open(g.token, 390, 844, true, { 'grease_trap.systems_count': 1, 'grease_trap.size_from': 'Measurements', [K]: typed })
    const vals = (await boxes(page).evaluateAll((l) => l.map((e) => e.value))).join()
    ok(vals === want && await ans(page) === typed, `an older draft ${name}, and stays as typed until a box is filled`, [vals, await ans(page)])
    await ctx.close()
  }
  // a form still on the version 8 list (a submitted form's own list, or the page before the list changed): the text box
  const [{ v8 }] = await sql(`select form_snapshot v8 from public.property_intakes where form_snapshot ->> 'version' = '8' order by id desc limit 1`)
  const o = await mk(lit(v8), 'v8'); made.push(o.id); secrets.push(o.token)
  { const { ctx, page } = await open(o.token, 390, 844, true, { 'grease_trap.systems_count': 1, 'grease_trap.size_from': 'Measurements' })
    const q = page.locator(`[data-q="${K}"]`)
    ok(o.v === '8' && await q.locator('.dims').count() === 0 && await q.locator('input[type=text]').count() === 1, 'a form on the version 8 list keeps the one text box')
    await ctx.close() }
  ok(errors.length === 0, 'no page errors', errors)
  const [left] = await sql(`select count(*)::int n from public.property_intakes where id in (${made.join(',')}) and (submitted_at is not null or answers <> '{}'::jsonb)`)
  ok(left.n === 0, 'nothing was submitted or stored on the test forms', left)
} finally {
  await browser.close()
  const clean = decodeURI(new URL('cleanup.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
  for (const id of made) execFileSync(process.execPath, [clean, String(id)], { encoding: 'utf8' })
  const [gone] = await sql(`select count(*)::int n from public.property_intakes where id in (${made.length ? made.join(',') : 0})`)
  ok(gone.n === 0, 'the test forms are removed', gone)
}
console.log(`${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
