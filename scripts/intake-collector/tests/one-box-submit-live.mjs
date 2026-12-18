// one-box-submit-live.mjs <outdir> : one survey form, the question list of today, filled and SUBMITTED for real on the LIVE page and server
// (2026-12-18), then read the way the office reads it, then removed. Test property 1164 (112-YA) only. Two grease traps: the first one's
// size typed, the second one's given by a photo. Also: a page opened before a list change is told to reload, on the real server.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/FRED/AppData/Local/npm-cache/_npx/9833c18b2d85bc59/node_modules/playwright-core')
const env = Object.fromEntries(fs.readFileSync(new URL('../../../.env', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).replace(/^"|"$/g, '')]))
const sql = async (q) => { const j = await (await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', { method: 'POST', headers: { Authorization: 'Bearer ' + env.SUPABASE_PAT, 'content-type': 'application/json' }, body: JSON.stringify({ query: q }) })).json(); if (!Array.isArray(j)) throw new Error(JSON.stringify(j).slice(0, 300)); return j }
const OUT = process.argv[2] || './one_box_submit'; fs.mkdirSync(OUT, { recursive: true })
let pass = 0, fail = 0; const ok = (c, n, v) => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'} ${n}${c || v === undefined ? '' : ' :: ' + JSON.stringify(v).slice(0, 500)}`) }
const mk = async () => (await sql(`INSERT INTO public.property_intakes (property_id, form_snapshot, requested, requested_by) SELECT 1164, s, (SELECT jsonb_agg(q -> 'key') FROM jsonb_path_query(s, '$.sections[*].questions[*]') q), '[TEST] collector page check (one-box submit)' FROM (SELECT public.fn_intake_form_current() s) x RETURNING id, token`))[0]
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC', 'base64')
const ids = [], b = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
try {
  const f = await mk(); ids.push(f.id)
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }), p = await ctx.newPage()
  await p.goto('https://planner.unclogme.app/intake.html#code=' + f.token); await p.waitForSelector('[data-q="grease_trap.systems_count"]', { timeout: 30000 }); await p.waitForTimeout(800)
  const tap = async (k) => { await p.locator(`[data-f="${k}"]`).first().click(); await p.waitForTimeout(120) }
  await tap('access_entry.gate=no'); await tap('grease_trap.systems_count:+'); await tap('grease_trap.systems_count:+')
  await tap('grease_trap.size_how=Type it in'); for (const [i, v] of ['48', '24', '36'].entries()) await p.locator(`[data-f="grease_trap.capacity_measure:d${i}"]`).fill(v)
  await tap('grease_trap.t2.size_how=Photos'); await p.locator('[data-q="grease_trap.t2.capacity_photos"] input[type=file]:not([capture])').setInputFiles({ name: 'plate.png', mimeType: 'image/png', buffer: PNG }); await p.waitForTimeout(900)
  await p.locator('[data-q="grease_trap.t2.capacity_photos"] textarea').fill('[TEST] the plate of trap 2')
  // since question list 11 each grease trap has its own photos
  for (const [k, w] of [['grease_trap.photos', 'the lid of trap 1'], ['grease_trap.t2.photos', 'the lid of trap 2']]) { await p.locator(`[data-q="${k}"] input[type=file]:not([capture])`).setInputFiles({ name: 'lid.png', mimeType: 'image/png', buffer: PNG }); await p.waitForTimeout(900); await p.locator(`[data-q="${k}"] textarea`).fill('[TEST] ' + w) }
  await p.locator('#who').fill('[TEST] collector'); await p.locator('#send').click(); await p.waitForTimeout(400); await p.locator('#fmsg .go').click()
  await p.waitForFunction(() => /Thank you/.test(document.getElementById('main').innerText), null, { timeout: 60000 }).catch(() => {}); ok(/Thank you/.test(await p.locator('#main').innerText()), 'the form is submitted on the live page', (await p.locator('#main').innerText()).slice(-200)); await p.screenshot({ path: path.join(OUT, 'thanks.png') }); await ctx.close()
  const [r] = await sql(`select answers - 'x' a, missing_keys m, applicable_count n from public.property_intakes where id = ${f.id}`)
  ok(r.a['grease_trap.size_how']?.value === 'Type it in' && r.a['grease_trap.capacity_measure']?.value === '48 x 24 x 36 in' && r.a['grease_trap.t2.size_how']?.value === 'Photos' && r.a['grease_trap.t2.capacity_photos']?.value?.length === 1, 'the answers are kept: trap 1 typed, trap 2 by its photo', r.a)
  ok(!r.m.some((k) => /size_how|capacity/.test(k)) && r.m.includes('grease_trap.cleanouts_count'), 'both sizes count as given, what was left blank is still missing', r.m)
  const roles = await sql(`select pl.role, pl.caption from public.photo_links pl where pl.entity_type = 'property_intake' and pl.entity_id = ${f.id} and pl.deleted_at is null order by 1`); ok(JSON.stringify(roles.map((x) => [x.role, x.caption])) === JSON.stringify([['grease_trap.photos', '[TEST] the lid of trap 1'], ['grease_trap.t2.capacity_photos', '[TEST] the plate of trap 2'], ['grease_trap.t2.photos', '[TEST] the lid of trap 2']]), 'every photo belongs to its trap, with its explanation', roles)
  const [pb] = await sql(`select set_config('request.jwt.claims', json_build_object('sub', u.id, 'email', u.email, 'role', 'authenticated')::text, true) from auth.users u where u.email = 'fred@ayache.com'; select e -> 'list' list, (select jsonb_agg(x ->> 'question_key' order by x ->> 'question_key') from jsonb_array_elements(e -> 'photos') x) ph from jsonb_array_elements(client.get_page_builder_forms(1164)) e where (e ->> 'intake_id')::bigint = ${f.id}`); ok(pb?.list >= 11 && pb.ph.length === 3, 'the Page Builder gets its list number and its three photos', pb)
  const sz = await sql(`select * from public.fn_intake_size_inputs(${f.id})`); ok(sz.length === 1 && sz[0].input_text === '48 x 24 x 36 in' && sz[0].question_key === 'grease_trap.capacity_measure', 'the size lookup gets the typed size of trap 1', sz)
  // the office's reading of it, as a signed-in person
  const [o] = await sql(`begin; select set_config('request.jwt.claims', json_build_object('sub', u.id, 'email', u.email, 'role', 'authenticated')::text, true) from auth.users u where u.email = 'fred@ayache.com'; set local role authenticated;
    with i as (select client.get_intake(${f.id}) j), q as (select s ->> 'title' t, x from i, jsonb_array_elements(j -> 'sections') s, jsonb_array_elements(s -> 'questions') x) select (select count(distinct t) from q) cats, (select jsonb_agg(x ->> 'label') from q where x ->> 'key' like 'lift_station%') lift, (select x -> 'photos' from q where x ->> 'key' = 'grease_trap.t2.capacity_photos') ph, (select x ->> 'value' from q where x ->> 'key' = 'grease_trap.size_how') how; rollback;`.replace(/rollback;$/, ''))
  ok(o.cats === 6 && o.how === 'Type it in' && Array.isArray(o.ph) && o.ph.length === 1, 'the office reads it: six categories, the answer, and the photo under trap 2', o)
  // a page opened before the list changed, on the real server
  const g = await mk(); ids.push(g.id); const res = await fetch('https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/intake-submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'submit', token: g.token, collector: '[TEST]', answers: { 'grease_trap.size_from': 'Measurements' }, notes: {} }) }), j = await res.json()
  const [still] = await sql(`select submitted_at is null open from public.property_intakes where id = ${g.id}`); ok(res.status === 409 && /^This form was updated after you opened it\. Reload this page/.test(j.message) && still.open, 'a page from before the change is told to reload, and nothing is saved', [res.status, j])
} finally {
  await b.close(); const clean = decodeURI(new URL('cleanup.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')); for (const id of ids) execFileSync(process.execPath, [clean, String(id)], { encoding: 'utf8' })
  const [gone] = await sql(`select count(*)::int n from public.property_intakes where id in (${ids.length ? ids.join(',') : 0})`); ok(gone.n === 0, 'the test forms are removed', gone)
}
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
