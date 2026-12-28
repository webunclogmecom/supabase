// link_reads_paged.mjs - a function that reads ALL the Jobber links of one kind must read them in pages.
// Why (2026-12-28 audit): Prod answers at most 1,000 rows per request, with no error. poll-calendar-tasks read the
// address links in one request; from the 1,001st address on (Nov 28) it took our newest addresses for unknown ones.
// Use buildSourceMap in supabase/functions/_shared/entity-links.ts. A read by id, .in(), .limit(), .range() or a count is fine.
//   node scripts/checks/link_reads_paged.mjs [git ref for the control, default 274cd828]     Reads files only.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const BOUNDED = /\.range\(|\.limit\(|ingle\(|\.in\(|\.eq\(\s*["'](?:source_id|entity_id)["']|count:/
export const unpaged = (src) => [...src.matchAll(/\.from\(\s*["']entity_source_links["']\s*\)([\s\S]{0,500}?);/g)]
  .filter((m) => /\.select\(/.test(m[1]) && !BOUNDED.test(m[1])).map((m) => src.slice(0, m.index).split('\n').length)

const FN = 'supabase/functions/poll-calendar-tasks/index.ts'
const before = execFileSync('git', ['show', `${process.argv[2] || '274cd828'}:${FN}`], { encoding: 'utf8', maxBuffer: 1e8 })
if (unpaged(before).length !== 1) { console.error('BROKEN CHECK: it does not find the old fault'); process.exit(2) }

const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => /^(node_modules|_archive)$/.test(e.name) ? []
  : e.isDirectory() ? walk(path.join(d, e.name)) : /\.(js|mjs|ts)$/.test(e.name) ? [path.join(d, e.name)] : [])
const files = [...walk('supabase/functions'), ...walk('scripts/sync')]
const bad = files.flatMap((f) => unpaged(fs.readFileSync(f, 'utf8')).map((l) => `${f}:${l}`))
console.log(bad.length ? 'FAIL, reads at most 1,000 links:\n  ' + bad.join('\n  ') : `OK: ${files.length} files, every full read of the links is paged`)
process.exit(bad.length ? 1 : 0)
