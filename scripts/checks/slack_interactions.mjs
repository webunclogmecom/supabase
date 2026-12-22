// Check of the Slack click door (Trello #290): runs the REAL supabase/functions/slack-interactions/verify.ts (Node type stripping).
// Slack's own example from its docs must pass, and every forged, old or unsigned request must fail. Uses only made-up secrets.
// Run: node --experimental-strip-types --no-warnings scripts/checks/slack_interactions.mjs   (exit 1 on any failure)
// Mutants: add --mutate (each must fail).
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '../..')
const SRC = path.join(ROOT, 'supabase/functions/slack-interactions/verify.ts')
const load = async (src) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'si-')); fs.writeFileSync(path.join(d, 'verify.ts'), src); return import(pathToFileURL(path.join(d, 'verify.ts')).href) }
const sign = (secret, ts, body) => 'v0=' + crypto.createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex')

async function check(m) {
  const bad = [], ok = (c, w) => { if (!c) bad.push(w) }
  // Slack's documented example (api.slack.com/authentication/verifying-requests-from-slack)
  const exSecret = '8f742231b10e8888abcd99yyyzzz85a5', exTs = '1531420618'
  const exBody = 'token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c'
  const exSig = 'v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503'
  ok(await m.signedBySlack(exSecret, exTs, exSig, exBody, Number(exTs) + 10), "Slack's own example passes")
  const now = 1797900000, body = 'payload=%7B%22type%22%3A%22block_actions%22%7D', secret = 'made-up-secret-for-the-check'
  const good = sign(secret, String(now), body)
  ok(await m.signedBySlack(secret, String(now), good, body, now + 5), 'a fresh signed request passes')
  ok(!(await m.signedBySlack('another-secret', String(now), good, body, now)), 'a request signed with another secret fails')
  ok(!(await m.signedBySlack(secret, String(now), good, body + 'x', now)), 'a changed body fails')
  ok(!(await m.signedBySlack(secret, String(now), good, body, now + 301)), 'a request older than 5 minutes fails')
  ok(!(await m.signedBySlack(undefined, String(now), good, body, now)), 'with no secret stored, everything fails')
  ok(!(await m.signedBySlack(secret, null, good, body, now)) && !(await m.signedBySlack(secret, String(now), null, body, now)), 'a missing timestamp or signature fails')
  ok(!(await m.signedBySlack(secret, 'abc', good, body, now)), 'a timestamp that is not a number fails')
  // the done line
  const line = m.doneLine({ type: 'section', accessory: { type: 'button', action_id: 'warranty_not_renewing', value: '118' }, text: { text: '<https://ops.unclogme.app/clients/281?tab=jobs|061-TCE The carrot express 71st Collins> · #10000069 · ends Jul 21 *(20 days)*' } }, 'U0AL9JZ4V7C', 'Jul 1, 11:20 AM ET')
  ok(line.type === 'section' && !line.accessory, 'the done line has no button')
  ok(line.text.text === '✅ ~061-TCE The carrot express 71st Collins · #10000069 · ends Jul 21 (20 days)~ · taken out by <@U0AL9JZ4V7C>, Jul 1, 11:20 AM ET: not renewing', 'the done line: struck through, no link, who and when')
  return bad
}

const src = fs.readFileSync(SRC, 'utf8')
if (process.argv.includes('--mutate')) {
  const mutants = [
    ['no age limit', (s) => s.replace('if (Math.abs(nowSeconds - Number(ts)) > MAX_AGE_SECONDS) return false;', '')],
    ['any signature', (s) => s.replace('return sameText(`v0=${hex(mac)}`, sig);', 'return true;')],
    ['no secret allowed', (s) => s.replace('if (!secret || !ts', 'if (!ts')],
    ['button kept', (s) => s.replace('return { type: "section", text:', 'return { ...b, type: "section", text:')],
  ]
  let alive = 0
  for (const [name, f] of mutants) {
    const m2 = f(src); if (m2 === src) { console.log('MUTANT NOT APPLIED: ' + name); alive++; continue }
    let bad; try { bad = await check(await load(m2)) } catch (e) { bad = ['threw: ' + e.message] }
    console.log(bad.length ? `killed  ${name} (${bad[0]})` : `ALIVE   ${name}`); if (!bad.length) alive++
  }
  console.log(alive ? `${alive} mutant(s) survived` : 'every mutant killed'); process.exit(alive ? 1 : 0)
}
const bad = await check(await load(src))
for (const b of bad) console.log('FAIL', b)
console.log(bad.length ? `FAILED ${bad.length}` : 'ALL PASS'); process.exit(bad.length ? 1 : 0)
