// RULES FILES: each short rules file stays short, and no rule sits on a page nobody is sent to. Trello #261 (Fred, 2026-12-10:
// "A1 B1, all defaults"): one line per rule in the CLAUDE.md, the full text on pages in the docs vault, <folder>/docs/rules/.
//   node scripts/checks/rules-files.mjs            all the sets; exit 1 with what to do
//   node scripts/checks/rules-files.mjs Supabase   one set (the pre-commit hooks of the code repos and the vault call it)
// It fails when: a short file is over 220 lines or 40,000 characters; a page is not linked from its short file or its start page;
// a link to a file, from the short file or a page, opens nothing (a page renamed or moved in Obsidian shows up here).
// Read only. Without the vault (another computer, GitHub) it checks the length alone and says so.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'

const n = (p) => p.split(path.sep).join('/')
const W = n(path.resolve(import.meta.dirname, '..', '..', '..')) + '/', V = n(path.resolve(process.env.UNCLOGME_VAULT || W + '../UnclogMe')) + '/'
const MAX_LINES = 220, MAX_CHARS = 40000 // the lines are Fred's pick; the characters stop the same text in longer lines
const SETS = [
  { name: 'Supabase', short: 'Supabase/CLAUDE.md', pages: 'Supabase/docs/rules/', start: 'database-rules.md' },
  { name: 'Building Apps', short: 'Building Apps/CLAUDE.md', pages: 'Building Apps/docs/rules/', start: 'app-rules.md' },
  { name: 'workspace', short: 'CLAUDE.md', pages: 'docs/rules/', start: 'workspace-rules.md' },
]
// real links only: not those shown as an example inside a code block or between backticks
const links = (t) => t.replace(/^\s*```[\s\S]*?^\s*```/gm, '').split('\n').flatMap((l) => [...l.matchAll(/\[(?:[^\[\]]|\[[^\]]*\])*\]\(([^)\s]+)\)/g)].filter((m) => (l.slice(0, m.index).split('`').length - 1) % 2 === 0)).map((m) => m[1]).filter((u) => !/^([a-z]+:|#)/i.test(u)).map((u) => decodeURIComponent(u.replace(/#.*$/, '')))
export function check({ short, shortDir, pagesDir, start, pages }, exists = fs.existsSync) { // pages: { 'x.md': text }, null without the vault
  const out = [], lines = short.replace(/\r?\n$/, '').split('\n').length
  if (lines > MAX_LINES || short.length > MAX_CHARS) out.push(`the short file has ${lines} lines and ${short.length} characters (at most ${MAX_LINES} and ${MAX_CHARS}). Put the details on the page in ${pagesDir}, keep one line here, or merge two lines`)
  if (!pages) return out
  const abs = (dir, u) => path.posix.normalize(dir + u), fromShort = new Set(links(short).map((u) => abs(shortDir, u)))
  if (!pages[start]) return [...out, `the start page ${start} is missing in ${pagesDir}`]
  const fromStart = new Set(links(pages[start]).map((u) => abs(pagesDir, u)))
  for (const p of Object.keys(pages)) if (p !== start) { if (!fromShort.has(pagesDir + p)) out.push(`${p} is not linked from the short file`); if (!fromStart.has(pagesDir + p)) out.push(`${p} is not linked from ${start}`) }
  for (const u of fromShort) if (!exists(u)) out.push(`the short file links to ${u}, which does not exist`)
  for (const [p, t] of Object.entries(pages)) for (const u of new Set(links(t))) if (!exists(abs(pagesDir, u))) out.push(`${p} links to ${u}, which does not exist`)
  return out
}
// controls: a good set passes, and each fault is found
{ const ok = { short: '- a [p](../v/p.md)\n', shortDir: '/c/', pagesDir: '/v/', start: 's.md', pages: { 's.md': '[p](p.md)', 'p.md': 'x [o](../o.md)' } }, ex = (u) => ['/v/p.md', '/o.md', '/v/s.md'].includes(u), bad = (o) => check({ ...ok, ...o }, ex).length
  assert.equal(bad({}), 0); assert.equal(bad({ short: ok.short + 'x\n'.repeat(220) }), 1); assert.equal(bad({ short: ok.short + 'x'.repeat(40000) }), 1); assert.equal(bad({ short: '- none\n' }), 1)
  assert.equal(bad({ pages: { ...ok.pages, 'new.md': '' } }), 2); assert.equal(bad({ pages: { ...ok.pages, 'p.md': '[o](gone.md)' } }), 1); assert.equal(bad({ short: ok.short + '[q](../v/q.md)\n' }), 1); assert.equal(bad({ pages: null }), 0)
  assert.equal(bad({ short: ok.short + 'write `[name](no/such.md)`\n' }), 0); assert.equal(bad({ short: ok.short + '[`x`](../v/gone.md)\n' }), 1) }

const want = process.argv[2], sets = SETS.filter((s) => !want || s.name === want); if (!sets.length) throw new Error(`no set called ${want}: ${SETS.map((s) => s.name).join(', ')}`)
let failed = 0
for (const s of sets) {
  const short = fs.readFileSync(W + s.short, 'utf8').replace(/\r\n/g, '\n'), dir = V + s.pages, vault = fs.existsSync(V)
  const pages = !vault ? null : Object.fromEntries((fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => f.endsWith('.md')).map((f) => [f, fs.readFileSync(dir + f, 'utf8')]))
  const bad = check({ short, shortDir: path.posix.dirname(W + s.short) + '/', pagesDir: dir, start: s.start, pages }); failed += bad.length
  console.log(`${s.short}: ${short.replace(/\n$/, '').split('\n').length} lines, ${short.length} characters, ${pages ? Object.keys(pages).length - 1 + ' pages' : 'pages not checked (no vault here)'}: ${bad.length ? bad.length + ' to fix' : 'ok'}`); bad.forEach((b) => console.log('  ✗ ' + b))
}
process.exit(failed ? 1 : 0)