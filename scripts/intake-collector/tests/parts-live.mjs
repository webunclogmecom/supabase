// parts-live.mjs : a survey split in two, for REAL, from the two links on (Trello #278). Two [TEST] parts on the test client 112-YA (site 1164) are made in the database, the
// second one is filled and sent on the LIVE phone page, the first one through the same public function, and every reader is asked after each step. Then cleanup.mjs removes them.
//   node scripts/intake-collector/tests/parts-live.mjs <outdir>        KEEP=1 leaves the rows (run cleanup.mjs <ids> afterwards)
// Parts are numbered by where their first question stands in the form, not by who was picked first or who sent first.
// A test client's form posts nothing to Slack; the text is read with a dry run. Tokens are never printed. Not covered: the scheduling window and its Jobber tasks (a person presses those).
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url), { chromium } = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/FRED/AppData/Local/npm-cache/_npx/9833c18b2d85bc59/node_modules/playwright-core')
const env = Object.fromEntries(fs.readFileSync(new URL('../../../.env', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).replace(/^['"]|['"]$/g, '')]))
const BASE = 'https://wbasvhvvismukaqdnouk.supabase.co', SITE = 1164, OUT = process.argv[2] ?? '.', LABEL = '[TEST] collector page check (#278 parts)'
const sql = async (q) => { const r = await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', { method: 'POST', headers: { Authorization: 'Bearer ' + env.SUPABASE_PAT, 'content-type': 'application/json' }, body: JSON.stringify({ query: q }) }); const j = await r.json(); if (!r.ok) throw new Error(JSON.stringify(j).slice(0, 400)); return j }
const results = [], ok = (n, c, d = '') => { results.push(!!c); console.log(c ? 'PASS' : 'FAIL', n, d === '' ? '' : '| ' + String(d).slice(0, 320)) }
const form = async (body) => { const r = await fetch(BASE + '/functions/v1/intake-submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { s: r.status, ...(await r.json()) } }
const slack = async (id) => (await (await fetch(BASE + '/functions/v1/intake-slack-post', { method: 'POST', headers: { 'content-type': 'application/json', apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY }, body: JSON.stringify({ kind: 'form_back', id, dry_run: true }) })).json()).message?.split('\n')[1]
// what staff screens read, as the first admin, in a read-only transaction that is never committed
const AS = `begin read only; select set_config('request.jwt.claims', (select json_build_object('sub', u.id, 'email', u.email, 'role', 'authenticated')::text from public.employees e join auth.users u on lower(btrim(u.email)) = lower(btrim(e.email)) where e.status = 'ACTIVE' and e.access_level = 'admin' and u.email_confirmed_at is not null order by e.id limit 1), true);`
const staff = async (survey) => (await sql(`${AS} select client.fn_intake_parts(${survey}) parts, (select to_jsonb(v) from client.v_property_intake v where v.property_id = ${SITE}) site, (select jsonb_agg(f) from jsonb_array_elements(client.get_page_builder_forms(${SITE})) f where f -> 'survey_id' = to_jsonb(${survey}::bigint)) builder, (select jsonb_agg(f) from jsonb_array_elements(client.list_intake_forms()) f where f -> 'survey_id' = to_jsonb(${survey}::bigint)) list;`)).find((r) => r.parts)

const before = (await sql(`select to_jsonb(v) j from client.v_property_intake v where v.property_id = ${SITE}`))[0].j
const made = (await sql(`begin;
create temp table t278 on commit drop as select public.fn_intake_form_current() s;
with k as (select question_key q, question_key ~ '^access_' a from client.v_intake_questions),
 p as (insert into public.property_intakes (property_id, form_snapshot, requested, requested_by)
       select ${SITE}, s, to_jsonb(public.fn_intake_normalise_requested(s, (select array_agg(q) from k where k.a = w.a))), '${LABEL}' from t278, (values (true), (false)) w(a) returning id)
select 1 from p;
update public.property_intakes i set survey_id = m.first from (select min(id) first from public.property_intakes where requested_by = '${LABEL}' and survey_id is null and submitted_at is null) m where i.requested_by = '${LABEL}' and i.survey_id is null and i.submitted_at is null;
commit; select id, token, survey_id, requested ? 'access_entry.gate' as access from public.property_intakes where requested_by = '${LABEL}' order by id desc limit 2;`)).filter((r) => r.token)
const A = made.find((r) => r.access), B = made.find((r) => !r.access), S = Number(A.survey_id); console.log('parts', Number(A.id), Number(B.id), 'survey', S)
const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
try {
  let l = await form({ op: 'load', token: B.token }); ok('1 the link of a part answers, and says someone has the rest', l.ok === true && Array.isArray(l.rest_by), JSON.stringify({ rest_by: l.rest_by, asked: l.requested?.length }))
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, geolocation: { latitude: 25.80712, longitude: -80.20635, accuracy: 6 }, permissions: ['geolocation'] }), page = await ctx.newPage(), errs = []; page.on('pageerror', (e) => errs.push(String(e)))
  await page.goto('https://planner.unclogme.app/intake#code=' + B.token); await page.waitForFunction(() => document.querySelectorAll('.q').length > 0, null, { timeout: 30000 }); await page.waitForTimeout(1500)
  const card = (await page.locator('.card.part').innerText().catch(() => '')).replace(/\s+/g, ' '); ok('2 the live page shows the line', /^Your part: the truck spot, grease trap, lift station and water tank\. .* the rest of this survey\.$/.test(card), card); await page.screenshot({ path: OUT + '/live-part.png' })
  ok('3 and only its own 7 questions', await page.locator('.q').count() === 7)
  await page.locator('#who').fill('Test Person'); await page.locator('[data-q="site_map.truck_parking"]').getByRole('button', { name: /Use my location/ }).click(); await page.waitForTimeout(1500)
  for (const n of await page.locator('.q input[type=number]').all()) { await n.fill('0'); await n.press('Tab'); await page.waitForTimeout(250) }
  console.log('answered', await page.locator('#cnt').textContent()); await page.locator('#send').click(); await page.waitForTimeout(800); const any = page.getByRole('button', { name: /Submit anyway/ }); if (await any.count()) await any.click()
  await page.getByRole('heading', { name: 'Thank you' }).waitFor({ timeout: 30000 }); ok('4 sent from the live page', errs.length === 0, errs.join(' | ')); await ctx.close()
  let x = await staff(S); ok('5 one part in, one out', x.parts.length === 2 && x.parts.filter((p) => p.state === 'submitted').length === 1 && x.parts.every((p) => p.requested_at), JSON.stringify(x.parts.map((p) => [p.part, p.state, p.answered_count, p.applicable_count])))
  ok('6 the site reads Incomplete, although everything in that part is answered', x.site.intake_status === 'Incomplete', x.site.intake_status)
  ok('7 the Page Builder gets one survey with the answers that are in', x.builder?.length === 1 && x.builder[0].parts.length === 2 && x.builder[0].answers['site_map.truck_parking'] != null && !Object.keys(x.builder[0].answers).some((k) => k.startsWith('access_')) && Number(x.builder[0].intake_id) === Number(B.id), x.builder?.length)
  ok('8 the Forms list carries the parts on both rows', x.list?.length === 2 && x.list.every((r) => r.parts.length === 2)); let t = await slack(Number(B.id)); ok('9 the Slack text', /^Test Person · part 1 of 2, 1 part still out · Complete · 7 of 7 answered · 0 photos$/.test(t ?? ''), t)
  l = await form({ op: 'submit', token: A.token, collector: 'Second Person', answers: { 'access_entry.gate': 'no', 'access_entry.alarm': 'no' }, notes: {} }); ok('10 the other part, sent with blanks', l.ok === true && l.status === 'Incomplete', JSON.stringify({ s: l.s, status: l.status, m: l.message }))
  x = await staff(S); ok('11 both in: one survey with the answers of both, still the same form id', x.parts.every((p) => p.state === 'submitted') && x.builder?.length === 1 && x.builder[0].answers['access_entry.gate'] != null && x.builder[0].answers['site_map.truck_parking'] != null && Number(x.builder[0].intake_id) === Number(B.id) && x.site.intake_status === 'Incomplete', x.site.intake_status)
  t = await slack(Number(A.id)); ok('12 the Slack text of the last one', /^Second Person · part 2 of 2, the survey is all in · Incomplete · 2 of \d+ answered/.test(t ?? ''), t)
  l = await form({ op: 'submit', token: B.token, collector: 'Again', answers: {} }); ok('13 a part that is in cannot be sent again', l.ok === false && l.s === 409, l.message)
  const posts = (await sql(`select count(*)::int n from public.slack_event_posts where ref_id in (${A.id}, ${B.id}) and event_kind = 'form_back'`))[0].n; ok('14 nothing was posted to Slack', posts === 0, posts)
} finally {
  await b.close()
  if (!process.env.KEEP) {
    console.log(execFileSync(process.execPath, [fileURLToPath(new URL('./cleanup.mjs', import.meta.url)), String(A.id), String(B.id)], { encoding: 'utf8' }).split('\n').slice(0, 3).join(' | '))
    const left = (await sql(`select count(*)::int n from public.property_intakes where id in (${A.id}, ${B.id})`))[0].n, after = (await sql(`select to_jsonb(v) j from client.v_property_intake v where v.property_id = ${SITE}`))[0].j
    ok('15 cleaned up: the rows are gone and the site reads as before', left === 0 && JSON.stringify(after) === JSON.stringify(before), left)
  }
}
const bad = results.filter((r) => !r).length; console.log(`${results.length - bad} of ${results.length} pass`); process.exit(bad ? 1 : 0)
