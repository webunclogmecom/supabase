// The Ask window can never change data (Fred, 2026-12-22, voice note: "they can read, but they cannot change data or delete data ... with the AI").
// Postgres itself refuses a write inside a STABLE function, so every function the AI can reach must be one. Run from Supabase/: node scripts/checks/ask-reads-only.mjs
import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
const { LOOKUPS } = await import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(fs.readFileSync('supabase/functions/portal-ask/ask-core.ts', 'utf8'))).toString('base64'))
const pat = fs.readFileSync('.env', 'utf8').match(/^SUPABASE_PAT=(.*)$/m)[1].trim().replace(/^['"]|['"]$/g, '')
const query = async (q) => (await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', { method: 'POST', headers: { Authorization: 'Bearer ' + pat, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: q }) })).json()
const want = [...Object.keys(LOOKUPS), 'codes', 'link_facts'].map((n) => 'ask_' + n)
const rows = await query(`select proname, provolatile::text v from pg_proc where pronamespace = 'ops'::regnamespace and proname like 'ask\\_%'`)
const bad = want.filter((n) => { const hits = rows.filter((r) => r.proname === n); return !hits.length || hits.some((r) => r.v === 'v') })
// The control: ask_start writes the question, so it must show as one that can write, or this check sees nothing.
if (rows.find((r) => r.proname === 'ask_start')?.v !== 'v') bad.push('the control failed: ask_start')
console.log(bad.length ? 'FAIL: can write, or is not there: ' + bad.join(', ') : `OK: the ${want.length} functions Ask can reach only read`)
process.exit(bad.length ? 1 : 0)
