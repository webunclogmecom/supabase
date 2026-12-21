// Check of the daily warranty post (Trello #290): runs the REAL supabase/functions/warranty-end-reminder/message.ts (Node type
// stripping) on made-up jobs and asserts what the post must be. It tests the message and the job picker, never the data.
// Run: node --experimental-strip-types scripts/checks/warranty_end_reminder.mjs   (exit 1 on any failure)
// Mutation test: node --experimental-strip-types scripts/checks/warranty_end_reminder.mjs --mutate  (each mutant must fail)
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '../..')
const FN = path.join(ROOT, 'supabase/functions/warranty-end-reminder/message.ts')
const SHARED = path.join(ROOT, 'supabase/functions/_shared/slack-notify.ts')

const job = (n, days, extra = {}) => ({ issue: 'ends_soon', reminder_off: false, job_id: n, job_number: String(10000000 + n), client_id: 900 + n,
  client_code: `${String(n).padStart(3, '0')}-TST`, client_name: `Test & <Client> ${n}`, end_on: new Date(Date.UTC(2027, 6, 1 + days)).toISOString().slice(0, 10), days_left: days, ...extra })

async function load(src) {
  // a copy beside a copy of the shared helper, so a mutant never touches the real files
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wer-'))
  fs.mkdirSync(path.join(dir, 'warranty-end-reminder')); fs.mkdirSync(path.join(dir, '_shared'))
  fs.writeFileSync(path.join(dir, '_shared/slack-notify.ts'), fs.readFileSync(SHARED, 'utf8'))
  fs.writeFileSync(path.join(dir, 'warranty-end-reminder/message.ts'), src)
  return import(pathToFileURL(path.join(dir, 'warranty-end-reminder/message.ts')).href)
}

async function check(m) {
  const bad = []
  const ok = (cond, what) => { if (!cond) bad.push(what) }
  // the picker
  const items = [job(1, 0), job(2, 30), job(3, 31), job(4, -1), job(5, 12, { reminder_off: true }), job(6, 5), job(6, 5, { issue: 'late' }), job(7, 9, { end_on: null })]
  const picked = m.listed(items).map((j) => j.job_id).sort()
  ok(JSON.stringify(picked) === JSON.stringify([1, 2, 6]), `picker keeps 0 to 30 days, not taken out, once per job: got ${picked}`)
  // a real post
  const real = m.warrantyEndMessage(m.listed([job(1, 20), job(2, 28), job(3, 0)]))
  const blocks = real.blocks, all = JSON.stringify(blocks)
  ok(blocks[0]?.type === 'header' && blocks[0].text.type === 'plain_text' && /Warranties ending/.test(blocks[0].text.text), 'the header block comes first')
  ok(blocks[1]?.text?.text.includes('<@U0AL9JZ4V7C>') && blocks[1].text.text.includes('<@U0BKM57UPSS>'), 'a real post tags Diego and Serena')
  ok(!real.text.includes('<@'), 'the text line tags nobody')
  ok(blocks.filter((b) => b.accessory?.action_id === 'warranty_not_renewing').length === 3, 'one Not renewing button per job')
  ok(blocks[2]?.text?.text.startsWith('<https://ops.unclogme.app/clients/903?tab=jobs|003-TST'), 'the soonest end comes first, linked to the client in the Ops Portal')
  ok(all.includes('Test &amp; &lt;Client&gt;') && !all.includes('<Client>'), 'names are escaped for Slack')
  ok(/ends Jul \d+ \*\((today|\d+ days?)\)\*/.test(blocks[2].text.text), 'the short line: ends <date> (<days>)')
  ok(!/job #/.test(all), 'no "job #" in the lines (shortened, Fred 2026-12-21)')
  ok(!/\u2014/.test(all + real.text), 'no long dash')
  ok(['001-TST', '002-TST', '003-TST'].every((c) => real.text.includes(c)), 'the text carries the whole list (Viktor reads text)')
  // a test post tags nobody
  const test = m.warrantyEndMessage(m.listed([job(1, 20)]), { test: true, previewOf: '2027-07-01' })
  ok(!JSON.stringify(test.blocks).includes('<@') && !test.text.includes('<@'), 'a test tags nobody')
  ok(JSON.stringify(test.blocks).includes('[TEST]') && test.text.includes('[TEST]'), 'a test is marked [TEST] in the blocks and the text')
  // Slack's limits
  const many = m.warrantyEndMessage(m.listed(Array.from({ length: 60 }, (_, i) => job(i + 1, i % 31))))
  ok(many.blocks.length <= 50, `at most 50 blocks: ${many.blocks.length}`)
  ok(many.blocks.filter((b) => b.accessory).length === 40 && /and \d+ more/.test(JSON.stringify(many.blocks.at(-1))), '40 lines, then how many more')
  ok(many.blocks.every((b) => !b.text || b.text.text.length <= 3000), 'every section under 3,000 characters')
  return bad
}

const src = fs.readFileSync(FN, 'utf8')
if (process.argv.includes('--mutate')) {
  const mutants = [
    ['window 31', (s) => s.replace('i.days_left <= WINDOW_DAYS', 'i.days_left <= WINDOW_DAYS + 1')],
    ['taken out kept', (s) => s.replace('i.reminder_off !== true && ', '')],
    ['tags in a test', (s) => s.replace('opts.test ? "Diego" : DIEGO', 'DIEGO')],
    ['no cap', (s) => s.replace('all.slice(0, MAX_LINES)', 'all.slice(0)')],
    ['no escape', (s) => s.replace('const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");', 'const esc = (s: string) => s;')],
  ]
  let alive = 0
  for (const [name, f] of mutants) {
    const m2 = f(src); if (m2 === src) { console.log(`MUTANT NOT APPLIED: ${name}`); alive++; continue }
    const bad = await check(await load(m2))
    console.log(bad.length ? `killed  ${name} (${bad[0]})` : `ALIVE   ${name}`); if (!bad.length) alive++
  }
  console.log(alive ? `${alive} mutant(s) survived` : 'every mutant killed'); process.exit(alive ? 1 : 0)
}
const bad = await check(await load(src))
for (const b of bad) console.log('FAIL', b)
console.log(bad.length ? `FAILED ${bad.length}` : 'ALL PASS'); process.exit(bad.length ? 1 : 0)
