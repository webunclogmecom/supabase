// A job deleted in Jobber stays in public.jobs as `destroyed` (since 2026-12-28 for good, before for minutes).
// So a test that leaves out only `archived` jobs reads a deleted job as an open one. This check finds such a test in every
// database function and view and in every edge function. Reads only.
//   node --env-file=.env scripts/checks/deleted_jobs_are_closed.mjs
import fs from 'node:fs'
import path from 'node:path'
import { needEnv } from '../lib/need-env.mjs'
needEnv('SUPABASE_PAT')

const root = path.resolve(import.meta.dirname, '../..')
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1')
// Leaves out archived: <> 'archived', != 'archived', !== "archived", .neq("job_status","archived"), with nothing on destroyed.
const LEAVES_OUT = /job_status[^;\n]{0,60}?(<>|!==?|not in\s*\(|not\s*\()[^;\n]{0,40}?['"]archived|neq\(\s*['"]job_status['"]\s*,\s*['"]archived/i
export const faults = (code) => {
  const c = noComments(code)
  // A whole body that names `destroyed` beside job_status elsewhere has taken deleted jobs out before the test.
  if (/job_status[^;\n]{0,120}destroyed/i.test(c)) return []
  return c.split('\n').filter((l) => LEAVES_OUT.test(l)).map((l) => l.trim().slice(0, 160))
}

const must = (ok, what) => { if (!ok) { console.error(`CONTROL FAILED: ${what}`); process.exit(2) } }
must(faults(`where j.job_status <> 'archived'`).length === 1, 'the old SQL test is not found')
must(faults(`WHERE (j.job_status <> 'archived'::text)`).length === 1, 'the old view test is not found')
must(faults(`filter((j: any) => j.job_status !== "archived")`).length === 1, 'the old edge test is not found')
must(faults(`.neq("job_status", "archived")`).length === 1, 'the old read is not found')
must(faults(`where j.job_status not in ('archived','closed','destroyed')`).length === 0, 'the right SQL test is refused')
must(faults(`!["archived", "closed", "destroyed"].includes(j.job_status)`).length === 0, 'the right edge test is refused')

const bad = []
const dir = path.join(root, 'supabase/functions')
const files = fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.ts'))
for (const f of files) for (const l of faults(fs.readFileSync(path.join(dir, f), 'utf8'))) bad.push(`${f}: ${l}`)

const r = await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', {
  method: 'POST',
  headers: { Authorization: `Bearer ${process.env.SUPABASE_PAT}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: `
    select n.nspname||'.'||p.proname o, pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where p.prokind='f' and n.nspname not in ('pg_catalog','information_schema','extensions') and p.prosrc ~ 'job_status'
    union all select schemaname||'.'||viewname, definition from pg_views where definition ~ 'job_status' and schemaname <> 'pg_catalog'
    union all select schemaname||'.'||matviewname, definition from pg_matviews where definition ~ 'job_status'` }),
})
if (!r.ok) { console.error(`the database did not answer: ${r.status}`); process.exit(2) }
const objects = await r.json()
must(objects.length >= 20, `only ${objects.length} database objects read job_status, about 33 expected`)
for (const { o, d } of objects) for (const l of faults(d)) bad.push(`${o}: ${l}`)

if (bad.length) { console.error(`FAIL: a deleted job reads as open in ${bad.length} place(s)\n  ${bad.join('\n  ')}`); process.exit(1) }
console.log(`OK: ${objects.length} database objects and ${files.length} edge files, none reads a deleted job as open`)
