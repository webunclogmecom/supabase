// checks_load_their_keys.mjs - every script check that reads a key gets it by itself and stops without it.
// Reads only the files of this folder: no key needed, nothing is called.
//   node scripts/checks/checks_load_their_keys.mjs [another folder]        exit 0 clean, 1 a check is named, 2 UNKNOWN
// Why (2026-12-29): a check started without --env-file=.env called everything with "Bearer undefined" and printed the
// refusals as findings; service_caller_gateway.mjs read as a broken gateway on Dec 12 and Dec 15, and 22 more checks
// had the same trap. A check that reads a key passes here when it calls needEnv (scripts/lib/need-env.mjs: the way for
// a new check), or loads an env file itself, or stops on a missing key.
// Control: point it at a folder holding the gateway check as it was (git show 443dc102:scripts/checks/service_caller_gateway.mjs):
// it must be named.
import fs from 'node:fs'
import path from 'node:path'

const dir = path.resolve(process.argv[2] ?? import.meta.dirname)
const KEY = /process\.env\.(SUPABASE_PAT|SUPABASE_SERVICE_ROLE_KEY|[A-Z_]*SECRET_KEY|[A-Z_]*TOKEN|[A-Z_]*API_KEY|JT)\b|\b(SUPABASE_PAT|SUPABASE_SERVICE_ROLE_KEY)\b[^}\n]*\}\s*=\s*process\.env/
const LOADS = /needEnv\(|loadEnvFile|ENV_FILE|['"`/]\.env['"`]/
const STOPS = /if\s*\(\s*!\s*[^)]*(PAT|KEY|TOKEN|SECRET|process\.env)[^)]*\)\s*(\{[^}]*)?(throw|process\.exit|console\.(error|log)\([^)]*\);?\s*process\.exit)/s
const files = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.(mjs|js|cjs)$/.test(f) && !/\.test\./.test(f))
const readers = files.filter((f) => KEY.test(fs.readFileSync(path.join(dir, f), 'utf8')))
if (!readers.length) { console.log(`UNKNOWN: no check in ${dir} reads a key: pointed at nothing`); process.exit(2) }
const bare = readers.filter((f) => { const t = fs.readFileSync(path.join(dir, f), 'utf8'); return !LOADS.test(t) && !STOPS.test(t) })
console.log(`${files.length} script checks; ${readers.length} read a key; ${bare.length} neither load it nor stop without it`)
if (bare.length) { console.log('FAIL: run without --env-file=.env these call with "Bearer undefined". Add needEnv(...) after the imports:\n  ' + bare.join('\n  ')); process.exit(1) }
console.log('ok')
