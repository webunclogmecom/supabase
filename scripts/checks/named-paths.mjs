// NAMED PATHS: every docs path that a rules file, a memory note or a live doc names, and that does not exist.
// Trello #262 (the vault move), step 0: run it before the move and after; the after-run must list nothing new.
//   node scripts/checks/named-paths.mjs            the list, and exit 1 when a CLAUDE.md names a missing path
//   node scripts/checks/named-paths.mjs --all      also print every missing path of the docs and memory notes
//   UNCLOGME_VAULT=<folder> ...                     resolve the docs in the vault (it mirrors the workspace)
// Read-only. What it reads: the CLAUDE.md files of the workspace, the two repos and each app (they FAIL the run), the
// memory notes (top level) and the live docs (not _archive/, not migrations/: applied migrations and archives are
// history and are never rewritten), which it counts. A path is a token ending in a file extension with "docs/" in it.
// A path counts as present when it exists under the file's own folder, its repo or app folder, the workspace or the
// vault. "Archived" names the place the cleanup of 2026-12-02 moved it to (<docs root>/_archive/<same sub-path>).
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'

const n = (p) => p.split(path.sep).join('/')
const W = n(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', '..')) + '/'
const VAULT = process.env.UNCLOGME_VAULT ? n(path.resolve(process.env.UNCLOGME_VAULT)) + '/' : W
const MEM = process.env.UNCLOGME_VAULT ? VAULT + 'memory/'
  : n(path.join(process.env.USERPROFILE || process.env.HOME || '', '.claude', 'projects', W.slice(0, -1).replace(/[^A-Za-z0-9]/g, '-'), 'memory')) + '/'

// a token: optional leading segments, a docs/ segment, a file name with an extension. Spaces allowed (Building Apps).
const RX = /((?:[A-Za-z0-9_.-]+(?: [A-Za-z0-9_.-]+)*\/)*docs\/[A-Za-z0-9_./ -]*?[A-Za-z0-9_-]\.(?:md|sql|mjs|js|json|html|py|txt|csv|png|jpg))(?![A-Za-z0-9_])/g
const PLACEHOLDER = /YYYY|<|>|\*|\.\.\.|@@|\{|\$|NNN|xxx|\bfoo\b/i
const tokens = (txt) => [...txt.replace(/\\/g, '/').replace(/%20/g, ' ').matchAll(RX)].map((m) => m[1]).filter((t) => !PLACEHOLDER.test(t))
// positive control: the extractor must find these, and not the placeholder
assert.deepEqual(tokens('see `Supabase/docs/reference/a-b.md` and docs/migrations/2026-01-01_x.sql, Building Apps/Visit Calendar/docs/08-changelog.md.\n docs/migrations/YYYY-MM-DD_x.sql'),
  ['Supabase/docs/reference/a-b.md', 'docs/migrations/2026-01-01_x.sql', 'Building Apps/Visit Calendar/docs/08-changelog.md'])

const exists = (p) => fs.existsSync(p)
// the folders a token may be relative to, for a file at workspace-relative path rf
function bases(rf) {
  const out = [path.posix.dirname(rf) + '/']
  const m = rf.match(/^(Supabase\/|Building Apps\/(?:[^/]+\/)?)/); if (m) out.push(m[1])
  // notes and rules name an app by its folder alone ("Client App/docs/...") and the portal's code repo as "app/docs/..."
  out.push('Building Apps/', 'Building Apps/Ops Portal/', '')
  return [...new Set(out)]
}
// a docs path resolves in the vault after the move (mirror), everything else in the workspace
const at = (rel) => (/(^|\/)docs\//.test(rel) || rel.startsWith('handoffs/') ? [VAULT + rel, W + rel] : [W + rel])
const DOC_PARENTS = ['Supabase/', 'Building Apps/', '',
  ...fs.readdirSync(W + 'Building Apps', { withFileTypes: true }).filter((d) => fs.statSync(W + 'Building Apps/' + d.name).isDirectory()).map((d) => `Building Apps/${d.name}/`)]
function resolve(rf, tok) {
  // drop leading words one by one: "the Supabase/docs/x.md" -> "Supabase/docs/x.md"
  if (/^Users\//.test(tok) && exists('C:/' + tok)) return { ok: true } // an absolute path, cut at its drive letter
  const cands = [tok]; let t = tok; while (t.includes(' ') && t.indexOf(' ') < t.indexOf('docs/')) { t = t.slice(t.indexOf(' ') + 1); cands.push(t) }
  for (const c of cands) for (const b of bases(rf)) {
    const rel = path.posix.normalize(b + c)
    if (!rel.startsWith('..') && at(rel).some(exists)) return { ok: true }
  }
  // a bare docs/<x> in prose names "an app's" or "the Supabase" doc by its sub-path: present if any docs root holds it
  for (const c of cands) if (c.startsWith('docs/') && DOC_PARENTS.some((p) => at(p + c).some(exists))) return { ok: true }
  // archived by the 2026-12-02 cleanup?
  for (const c of cands) for (const b of bases(rf)) {
    const rel = path.posix.normalize(b + c).replace(/^((?:Supabase|Building Apps\/[^/]+|Building Apps)?\/?docs)\//, '$1/_archive/')
    if (rel.includes('/_archive/') && at(rel).some(exists)) return { ok: false, archived: rel }
  }
  return { ok: false }
}

// positive controls for the resolver: a real doc must resolve from a rules file, a made-up one must not
assert.equal(resolve('Supabase/CLAUDE.md', 'docs/schema.md').ok, true)
assert.equal(resolve('Building Apps/Visit Calendar/CLAUDE.md', 'docs/08-changelog.md').ok, true)
assert.equal(resolve('Supabase/CLAUDE.md', 'docs/reference/no-such-file-262.md').ok, false)

function* walk(d) {
  if (!exists(d)) return
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (['.git', 'node_modules', '.obsidian', '_archive', 'migrations', 'backups'].includes(e.name)) continue
    const p = n(path.join(d, e.name)); if (e.isDirectory()) yield* walk(p); else if (e.name.endsWith('.md')) yield p
  }
}
const rules = ['CLAUDE.md', 'Supabase/CLAUDE.md', 'Building Apps/CLAUDE.md',
  ...fs.readdirSync(W + 'Building Apps', { withFileTypes: true }).filter((d) => fs.statSync(W + 'Building Apps/' + d.name).isDirectory()).map((d) => `Building Apps/${d.name}/CLAUDE.md`)]
  .filter((f) => exists(W + f))
const docRoots = ['Supabase/docs', 'Building Apps/docs', 'docs',
  ...fs.readdirSync(W + 'Building Apps', { withFileTypes: true }).filter((d) => fs.statSync(W + 'Building Apps/' + d.name).isDirectory() && d.name !== 'Ops Portal')
    .map((d) => `Building Apps/${d.name}/docs`)]
const groups = {
  rules: rules.map((f) => [f, W + f]),
  memory: exists(MEM) ? fs.readdirSync(MEM).filter((f) => f.endsWith('.md')).map((f) => [`memory/${f}`, MEM + f]) : [],
  docs: docRoots.flatMap((r) => [...walk(VAULT + r)].map((p) => [p.slice(VAULT.length), p])),
}
if (groups.rules.length < 10 || groups.memory.length < 100 || groups.docs.length < 300)
  throw new Error(`read too little: ${groups.rules.length} rules files, ${groups.memory.length} memory notes, ${groups.docs.length} docs. Wrong address? UNCLOGME_VAULT=${process.env.UNCLOGME_VAULT || '(unset)'}`)

const all = process.argv.includes('--all')
let failRules = 0
for (const [g, files] of Object.entries(groups)) {
  let named = 0, missing = 0, archived = 0; const lines = []
  for (const [rf, abs] of files) {
    const txt = fs.readFileSync(abs, 'utf8')
    for (const tok of new Set(tokens(txt))) {
      named++
      const r = resolve(g === 'memory' ? 'memory/x.md' : rf, tok)
      if (r.ok) continue
      missing++; if (r.archived) archived++
      lines.push(`  ${rf}: ${tok}${r.archived ? `  (archived: ${r.archived})` : ''}`)
    }
  }
  if (g === 'rules') failRules = missing
  console.log(`${g}: ${files.length} files, ${named} paths named, ${missing} missing (${archived} of them archived)`)
  if (g === 'rules' || all) lines.forEach((l) => console.log(l))
}
process.exit(failRules ? 1 : 0)
