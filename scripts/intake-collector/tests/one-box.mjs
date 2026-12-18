// one-box.mjs <outdir> [--live] : the survey form since question list version 10 (Fred, 2026-12-18, his voice note and "Go ahead with
// all recommended"): what an answer opens sits in the block of its question (Q1), the grease trap's size is one question (S1: Photos, or
// Type it in), every grease trap in one block under its own heading (T1), and the Schedule window's six categories, one sheet each (C2).
// Makes its own [TEST] forms on the test property 1164 and removes them. Nothing is submitted (submit is answered here).
// Without --live the built scripts/intake-collector/intake.html is served at the real address. FORM_JSON=<file>: that question list instead
// of the live one (a rehearsal before the migration). CONTROL: INTAKE_HTML=<the page before> must fail the [new] checks.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/FRED/AppData/Local/npm-cache/_npx/9833c18b2d85bc59/node_modules/playwright-core')
const env = Object.fromEntries(fs.readFileSync(new URL('../../../.env', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).replace(/^"|"$/g, '')]))
const sql = async (q) => { const j = await (await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', { method: 'POST', headers: { Authorization: 'Bearer ' + env.SUPABASE_PAT, 'content-type': 'application/json' }, body: JSON.stringify({ query: q }) })).json(); if (!Array.isArray(j)) throw new Error(JSON.stringify(j).slice(0, 300)); return j }
const OUT = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : './one_box_shots', LIVE = process.argv.includes('--live'); fs.mkdirSync(OUT, { recursive: true })
const PAGE = 'https://planner.unclogme.app/intake.html', HTML = LIVE ? null : fs.readFileSync(process.env.INTAKE_HTML || fileURLToPath(new URL('../intake.html', import.meta.url)), 'utf8')
const lit = (o) => "'" + JSON.stringify(o).replaceAll("'", "''") + "'::jsonb"
const listSql = process.env.FORM_JSON ? lit(JSON.parse(fs.readFileSync(process.env.FORM_JSON, 'utf8'))) : 'public.fn_intake_form_current()'
const mk = async (s, tag) => (await sql(`INSERT INTO public.property_intakes (property_id, form_snapshot, requested, requested_by)
  SELECT 1164, s, (SELECT jsonb_agg(q -> 'key') FROM jsonb_path_query(s, '$.sections[*].questions[*]') q), '[TEST] collector page check (one-box ${tag})' FROM (SELECT ${s} s) x RETURNING id, token, form_snapshot ->> 'version' AS v`))[0]
// one small real PNG, made here
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC', 'base64'), IMG = (n) => ({ name: n + '.png', mimeType: 'image/png', buffer: PNG })
const made = [], secrets = [], errors = []
let pass = 0, fail = 0
const ok = (c, name, v) => { c ? pass++ : fail++; let t = c || v === undefined ? '' : ' :: ' + String(JSON.stringify(v)).slice(0, 420); for (const s of secrets) t = t.replaceAll(s, '<token>'); console.log(`${c ? 'PASS' : 'FAIL'} ${name}${t}`) }
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
async function open(token, w, h, touch, draft) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: touch ? 2 : 1, isMobile: touch && w < 700, hasTouch: touch })
  const page = await ctx.newPage(), sent = []; page.on('pageerror', (e) => errors.push(String(e)))
  if (HTML) await page.route(PAGE, (rt) => rt.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: HTML }))
  await page.route('**/functions/v1/intake-submit', async (r) => { const b = r.request().method() === 'POST' ? r.request().postDataJSON() : null; if (b?.op !== 'submit') return r.fallback(); sent.push(b); await r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ ok: true, status: 'Incomplete' }) }) })
  if (draft) await ctx.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v) }, ['intake-draft-' + token, JSON.stringify(draft)])
  await page.goto(PAGE + '#code=' + token); await page.waitForSelector('[data-q="grease_trap.systems_count"]', { timeout: 30000 }); await page.waitForTimeout(700)
  return { ctx, page, sent }
}
const tap = async (page, f) => { await page.locator(`[data-f="${f}"]`).first().click(); await page.waitForTimeout(90) }
const has = (page, k) => page.evaluate((k) => !!byAttr('data-q', k), k), cnt = (page) => page.evaluate(() => document.getElementById('cnt').textContent)
const CATS = 'Site map,Access & entry,Access hours,Grease trap,Lift station,Water tank'
const EX = { 'access_entry.gate': 'yes', 'access_entry.equipment_where': 'Inside and Outside', 'access_entry.where_inside': 'Other', 'access_entry.where_outside': 'Back', 'access_entry.access_point': 'Other', 'access_entry.how_access': 'Lock box', 'access_entry.alarm': 'yes', 'grease_trap.systems_count': 3, 'grease_trap.cleanouts_count': 2, 'grease_trap.manhole_count': 6, 'grease_trap.sample_ports': 1, 'grease_trap.size_how': 'Type it in', 'grease_trap.capacity_measure': '48 x 24 x 36 in', 'grease_trap.t2.size_how': 'Photos', 'lift_station.count': 1, 'water_tank.count': 1 }
try {
  const f = await mk(listSql, 'v10'); made.push(f.id); secrets.push(f.token)
  ok(Number(f.v) >= 10, 'the test form carries question list version 10 or later', f.v)
  // 1. filled in, at five sizes: nothing lost, linked questions in their question's block, six sheets, sizes
  for (const [name, w, h, touch] of [['phone360', 360, 740, true], ['phone390', 390, 844, true], ['tablet768', 768, 1024, true], ['laptop768', 768, 1024, false], ['desktop1280', 1280, 900, false]]) {
    const { ctx, page } = await open(f.token, w, h, touch, EX)
    const r = await page.evaluate(() => {
      const want = []; F.form.sections.forEach((s) => s.questions.forEach((q) => { if (F.requested.includes(q.key) && visible(q)) want.push(q) })); const got = [...document.querySelectorAll('#qs [data-q]')].map((e) => e.getAttribute('data-q')), top = (k) => { let e = byAttr('data-q', k); while (e && e.parentNode.closest('.q')) e = e.parentNode.closest('.q'); return e }
      const apart = want.filter((q) => { const c = cond(q.show_if), p = c && want.find((x) => x.key === c.k); return p && top(p.key) !== top(q.key) }).map((q) => q.key)
      const out = [], small = [], cut = []; document.querySelectorAll('#qs input:not(.hide),#qs textarea,#qs button,#qs .map,#qs label').forEach((e) => { if (!e.offsetParent || e.closest('.map')) return; const a = e.getBoundingClientRect(), z = e.closest('.sec').getBoundingClientRect(); if (a.left < z.left - 1 || a.right > z.right + 1) out.push(e.getAttribute('data-f') || e.textContent.slice(0, 30)); if (/^(INPUT|TEXTAREA|BUTTON)$/.test(e.tagName)) { if (a.height < 43.5) small.push((e.getAttribute('data-f') || '') + ' ' + Math.round(a.height)); if (e.closest('.dims') && e.scrollWidth > e.clientWidth + 1) cut.push(e.value) } })
      const ic = [...document.querySelectorAll('#qs .sub.hi')].map((d) => { const g = document.createRange(); g.selectNodeContents(d.querySelector('label')); const a = g.getClientRects()[0], b = d.querySelector('.ib span').getBoundingClientRect(); return Math.round(Math.abs(b.top + b.height / 2 - a.top - a.height / 2) * 10) / 10 })
      return { lost: want.map((q) => q.key).filter((k) => !got.includes(k)), twice: got.filter((k, i) => got.indexOf(k) !== i), apart, out, small, cut, ic: Math.max(...ic), side: document.documentElement.scrollWidth > innerWidth + 1, cats: [...document.querySelectorAll('.sec .sech h2')].map((e) => e.textContent).join(), icons: document.querySelectorAll('.sech .si svg').length, heads: [...document.querySelectorAll('.th')].map((e) => e.textContent).join() }
    })
    ok(!r.lost.length && !r.twice.length, `${name}: every open question is drawn once`, r)
    ok(!r.apart.length, `${name}: [new] every linked question sits in the block of the question that opens it`, r.apart)
    ok(r.cats === CATS && r.icons === 6, `${name}: [new] the Schedule window's six categories, in its order, with their icons`, [r.cats, r.icons])
    ok(r.heads === 'Grease trap 1,Grease trap 2,Grease trap 3', `${name}: [new] each grease trap has its heading`, r.heads)
    ok(!r.out.length && !r.side && !r.cut.length, `${name}: nothing leaves its sheet, no number cut, no sideways scroll`, [r.out, r.side, r.cut])
    ok(r.ic <= 2.5, `${name}: every (i) is level with its label`, r.ic)
    if (touch) ok(!r.small.length, `${name}: every control is 44 px or more`, r.small)
    for (const id of ['access_entry', 'grease_trap', 'lift_station']) { await page.evaluate((id) => { const s = byAttr('data-sc', id).closest('.sec'); window.scrollTo(0, s.getBoundingClientRect().top + scrollY - 10) }, id); await page.waitForTimeout(350); await page.screenshot({ path: path.join(OUT, `${name}_${id}.png`) }) }
    await ctx.close()
  }
  // 2. from an empty form to the thank-you page
  for (const [name, w, h, touch] of [['phone390', 390, 844, true], ['desktop1280', 1280, 900, false]]) {
    const { ctx, page, sent } = await open(f.token, w, h, touch)
    const y0 = await page.evaluate(() => { byAttr('data-q', 'access_entry.gate').scrollIntoView({ block: 'center' }); return byAttr('data-f', 'access_entry.gate=yes').getBoundingClientRect().top })
    await tap(page, 'access_entry.gate=yes'); const y1 = await page.evaluate(() => [byAttr('data-f', 'access_entry.gate=yes').getBoundingClientRect().top, document.activeElement.getAttribute('data-f')])
    ok(await has(page, 'access_entry.gate_code') && Math.abs(y0 - y1[0]) < 2 && y1[1] === 'access_entry.gate=yes', `${name}: Yes opens the gate code, the answer stays under the finger`, [y0, y1])
    await tap(page, 'access_entry.gate=no'); ok(!(await has(page, 'access_entry.gate_code')), `${name}: No closes it`)
    await tap(page, 'access_entry.equipment_where=Inside'); await tap(page, 'access_entry.where_inside=Other')
    const lv = await page.evaluate(() => { const n = byAttr('data-q', 'access_entry.where_inside_note'), l = byAttr('data-q', 'access_entry.light_switches'); return n && [getComputedStyle(n.closest('.kids')).borderLeftColor, getComputedStyle(l.closest('.kids')).borderLeftColor, l.getBoundingClientRect().top > n.getBoundingClientRect().bottom] })
    ok(lv && lv[0] === 'rgb(249, 180, 154)' && lv[1] === 'rgb(241, 71, 20)' && lv[2], `${name}: [new] two levels deep: the second line is paler, and the note comes before the light switches`, lv)
    await tap(page, 'grease_trap.systems_count:+'); const c0 = await cnt(page)
    ok(await has(page, 'grease_trap.size_how') && !(await has(page, 'grease_trap.capacity_photos')) && await page.locator('.th').count() === 0, `${name}: [new] one trap opens its size question, with no "Grease trap 1" heading`)
    await tap(page, 'grease_trap.size_how=Type it in'); const c1 = await cnt(page)
    ok(c0 === c1 && await has(page, 'grease_trap.model') && await has(page, 'grease_trap.capacity_measure') && await has(page, 'grease_trap.capacity_gallons') && (await page.locator('.lead').allInnerTexts()).includes('Fill in what you have. One is enough.') && !(await page.locator('[data-q="grease_trap.size_how"]').innerText()).includes('(optional)'), `${name}: [new] Type it in opens the model, the measurements and the gallons together, not answered yet`, [c0, c1])
    await page.locator('[data-f="grease_trap.capacity_measure:d0"]').fill('48'); const c2 = await cnt(page); ok(c2 !== c1, `${name}: [new] one filled box answers the size question`, [c1, c2])
    await tap(page, 'grease_trap.size_how=Photos'); ok(await cnt(page) === c1 && (await page.locator('.kept').innerText()) === 'What you typed is kept here but not sent. Pick Type it in to send it instead.', `${name}: [new] Photos waits for a photo, and says the typed size is kept but not sent`)
    await page.locator('[data-q="grease_trap.capacity_photos"] input[type=file]:not([capture])').setInputFiles([IMG('a'), IMG('b')]); await page.waitForTimeout(900)
    ok(await cnt(page) === c2, `${name}: [new] a photo answers it`, [await cnt(page), c2])
    await tap(page, 'grease_trap.size_how=Type it in'); ok((await page.locator('.kept').innerText()) === 'Your 2 photos are kept here but not sent. Pick Photos to send them instead.' && await page.locator('[data-f="grease_trap.capacity_measure:d0"]').inputValue() === '48', `${name}: [new] back: the photos are named as kept, the typed size is still there`)
    await tap(page, 'grease_trap.systems_count:+'); await tap(page, 'grease_trap.t2.size_how=Photos'); ok(await has(page, 'grease_trap.t2.capacity_photos') && await has(page, 'grease_trap.t2.location'), `${name}: [new] the second trap has its own photos and its own place`)
    const lab = await page.evaluate(() => [byAttr('data-q', 'grease_trap.t2.size_how').querySelector('label').textContent, byAttr('data-q', 'site_map.gt_location').querySelector('label').textContent]); ok(lab.join('|') === 'How can you give us its size?|Location', `${name}: [new] under a trap's heading the questions say it short`, lab)
    await tap(page, 'lift_station.count:+'); ok(await has(page, 'lift_station.photos') && (await page.locator('.lead').allInnerTexts()).includes('Photos for the lift station') && await page.locator('[data-sc="lift_station"]').innerText() === '1 of 3', `${name}: [new] the lift station's photos open in its own sheet and count there`, await page.locator('[data-sc="lift_station"]').innerText())
    const fr = await page.evaluate(() => { const bad = []; document.querySelectorAll('#qs input:not(.hide),#qs textarea').forEach((e) => { if (e.closest('.map') || !e.offsetParent) return; e.focus({ preventScroll: true }); const s = getComputedStyle(e); let n = (s.boxShadow !== 'none' ? 1 : 0) + (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 ? 1 : 0); for (let p = e.parentElement; p && p.id !== 'qs'; p = p.parentElement) { const c = getComputedStyle(p); if (c.outlineStyle !== 'none' || c.boxShadow !== 'none') n++ } if (n !== 1) bad.push([e.getAttribute('data-f'), n]) }); return bad }); ok(!fr.length, `${name}: every field shows one focus frame`, fr)
    await page.locator('#prog').click(); await page.waitForTimeout(150); ok(await page.locator('.q.flash').count() === 1, `${name}: the progress bar shows the next blank question`); await page.waitForTimeout(1500)
    await page.locator('#who').fill('Test'); await page.locator('#send').click(); await page.waitForTimeout(200); await page.locator('#fmsg .go').click(); await page.waitForTimeout(900)
    const a = sent[0] || {}; ok(sent.length === 1 && String(a.list) === String(f.v) && a.answers['grease_trap.size_how'] === 'Type it in' && a.answers['grease_trap.capacity_measure'] === '48 x ? x ? in' && !('grease_trap.capacity_photos' in a.answers), `${name}: [new] Submit sends the side that shows, and the list it was drawn from`, { list: a.list, keys: Object.keys(a.answers || {}) })
    ok((await page.locator('#main').innerText()).includes('Thank you'), `${name}: it ends on Thank you`); await ctx.close()
  }
  // 2b. the three measurement boxes (2026-12-18, "3 fields of L x W x H ... inches"), kept as one line
  { const g = await mk(listSql, 'boxes'); made.push(g.id); secrets.push(g.token); const { ctx, page } = await open(g.token, 390, 844, true, { 'grease_trap.systems_count': 1, 'grease_trap.size_how': 'Type it in' }), bx = page.locator('[data-q="grease_trap.capacity_measure"] .dims input'), v = () => page.evaluate(() => A['grease_trap.capacity_measure'])
    await bx.nth(0).pressSequentially('23,5'); await bx.nth(1).pressSequentially('4a8"'); ok(await bx.nth(0).inputValue() === '23.5' && await bx.nth(1).inputValue() === '48' && await v() === '23.5 x 48 x ? in', 'the boxes: a comma is a decimal point, letters are not kept, an empty box is "?"', await v())
    await bx.nth(2).fill('36'); await page.reload(); await page.waitForSelector('.dims input'); await page.waitForTimeout(400); ok((await bx.evaluateAll((l) => l.map((e) => e.value))).join() === '23.5,48,36', 'the boxes: a reload brings the numbers back'); for (let i = 0; i < 3; i++) await bx.nth(i).fill(''); ok(await v() === undefined, 'the boxes: all emptied, no answer is kept'); await ctx.close() }
  // 3. a draft from before version 10: the size question is answered from what is there
  for (const [d, want, name] of [[{ 'grease_trap.size_from': 'Measurements', 'grease_trap.capacity_measure': '48 x 24 x 36 in' }, 'Type it in', 'a typed size'], [{ 'grease_trap.size_from': 'Model on the plate', 'grease_trap.model': 'Zurn' }, 'Type it in', 'a model'], [{}, undefined, 'nothing']]) {
    const g = await mk(listSql, 'draft'); made.push(g.id); secrets.push(g.token); const { ctx, page } = await open(g.token, 390, 844, true, { 'grease_trap.systems_count': 1, ...d }); const v = await page.evaluate(() => A['grease_trap.size_how']); ok(v === want, `[new] an older draft with ${name}: the size question is ${want ? 'answered "' + want + '"' : 'left blank'}`, v); await ctx.close() }
  // 4. an older list (a form asked again from an old survey) is drawn by the same rules
  const [{ v9 }] = await sql(`select form_snapshot v9 from public.property_intakes where form_snapshot ->> 'version' = '8' and submitted_at is not null order by id desc limit 1`)
  const o = await mk(lit(v9), 'old list'); made.push(o.id); secrets.push(o.token)
  { const { ctx, page } = await open(o.token, 390, 844, true, { 'grease_trap.systems_count': 2, 'grease_trap.size_from': 'Measurements', 'lift_station.count': 1 })
    const r = await page.evaluate(() => ({ cats: [...document.querySelectorAll('.sec .sech h2')].map((e) => e.textContent).join(), txt: byAttr('data-q', 'grease_trap.capacity_measure').querySelectorAll('input[type=text]').length, lift: byAttr('data-q', 'lift_station.photos').closest('.sec').querySelector('h2').textContent, n: document.querySelectorAll('#qs [data-q]').length, want: F.form.sections.flatMap((s) => s.questions).filter((q) => F.requested.includes(q.key) && visible(q)).length }))
    ok(r.cats === CATS && r.txt === 1 && r.lift === 'Lift station' && r.n === r.want, 'an older list keeps its own questions, drawn in the same six sheets', r); await ctx.close() }
  ok(!errors.length, 'no page errors', errors)
  const [left] = await sql(`select count(*)::int n from public.property_intakes where id in (${made.join(',')}) and submitted_at is not null`); ok(left.n === 0, 'nothing was submitted on the test forms', left)
} finally {
  await browser.close()
  const clean = decodeURI(new URL('cleanup.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')); for (const id of made) execFileSync(process.execPath, [clean, String(id)], { encoding: 'utf8' })
  const [gone] = await sql(`select count(*)::int n from public.property_intakes where id in (${made.length ? made.join(',') : 0})`); ok(gone.n === 0, 'the test forms are removed', gone)
}
console.log(`${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
