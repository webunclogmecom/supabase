// The docs address book (Trello #262, vault move step 0).
// Every script that opens a doc while it runs (a rollback file, a migration folder, an audit state file) asks here,
// never by its own '../../docs' path, so the docs can move without breaking the scripts.
//   Today: this repo's docs/ folder.
//   UNCLOGME_VAULT=<folder>: the vault, which mirrors the workspace, so the docs are <vault>/Supabase/docs.
//   Move day makes the vault the default here (one line), and the step 1 rehearsal sets the variable on copies.
// CommonJS so both the .js scripts (require) and the .mjs checks (import { docPath } from '../lib/docs-root.js') load it.
const fs = require('node:fs')
const path = require('node:path')

// Since move day the docs live in the vault, the workspace's sibling folder UnclogMe (Trello #262)
const DOCS = path.join(process.env.UNCLOGME_VAULT || path.resolve(__dirname, '..', '..', '..', '..', 'UnclogMe'), 'Supabase', 'docs')

// A doc's path. Reading a missing file throws by itself.
exports.docPath = (...parts) => path.join(DOCS, ...parts)

// A docs folder that must exist and hold at least `min` entries. A wrong address must fail loudly: on the Dec 1
// rehearsal a check pointed at a half-moved folder ran without error and checked 24 spots instead of 29.
exports.docsDir = (sub, min = 1) => {
  const dir = path.join(DOCS, sub)
  let n = 0
  try { n = fs.readdirSync(dir).length } catch { /* missing: n stays 0 */ }
  if (n < min) throw new Error(`docs folder ${dir} holds ${n} entries, expected at least ${min}. Wrong docs address? UNCLOGME_VAULT=${process.env.UNCLOGME_VAULT || '(unset)'}`)
  return dir
}

exports.DOCS = DOCS

// Self-check: node scripts/lib/docs-root.js
if (require.main === module) {
  const assert = require('node:assert/strict')
  assert.ok(exports.docsDir('migrations', 1000).endsWith(path.join('docs', 'migrations')))
  assert.throws(() => exports.docsDir('no-such-folder'), /holds 0 entries/)
  assert.throws(() => exports.docsDir('migrations', 1e6), /expected at least/)
  console.log('docs-root ok:', DOCS)
}
