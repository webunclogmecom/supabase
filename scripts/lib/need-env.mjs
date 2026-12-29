// need-env.mjs: a check loads its own keys, and stops before any call when one is missing.
//   import { needEnv } from '../lib/need-env.mjs'
//   needEnv('SUPABASE_PAT')            first line after the imports, before anything reads process.env
// Why (2026-12-29): run without --env-file=.env, a check called everything with "Bearer undefined" and printed the
// refusals as findings (service_caller_gateway.mjs on Dec 12 and Dec 15 read as a broken gateway). "Could not run" is
// neither a finding nor a pass: exit 2. It reads Supabase/.env (or ENV_FILE); a value already in the environment
// wins, so --env-file=.env and a variable set on the command line still work.
// Check: node scripts/checks/checks_load_their_keys.mjs (every check that reads a key gets its keys this way or its own).
import path from 'node:path'

export function needEnv(...names) {
  try { process.loadEnvFile(process.env.ENV_FILE || path.resolve(import.meta.dirname, '../../.env')) } catch { /* no file: the lines below name what is missing */ }
  const missing = names.filter((n) => !process.env[n])
  if (!missing.length) return
  console.log(`COULD NOT RUN: ${missing.join(' and ')} not set and not in Supabase/.env. Nothing was called, nothing is proven.`)
  process.exit(2)
}
