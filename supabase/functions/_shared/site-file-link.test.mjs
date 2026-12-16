// The check for site-file-link.ts (Trello #286). Offline.
//   node --test supabase/functions/_shared/site-file-link.test.mjs        (from Supabase/, Node 22.13+)
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const src = stripTypeScriptTypes(readFileSync(new URL('./site-file-link.ts', import.meta.url), 'utf8'))
const { siteFileUrl, withSiteFileLink, sameText } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'))

const A = siteFileUrl('codeAAAA1111'), B = siteFileUrl('codeBBBB_22-2')

test('empty Instructions get the one line', () => {
  assert.equal(withSiteFileLink(null, A), `Site file: ${A}`)
  assert.equal(withSiteFileLink('  \n', A), `Site file: ${A}`)
})
test('the line goes after what is there, nothing else moves', () => {
  assert.equal(withSiteFileLink('Gate on the left.\nCall first.', A), `Gate on the left.\nCall first.\n\nSite file: ${A}`)
  assert.equal(withSiteFileLink('Gate on the left.\r\n\r\n', A), `Gate on the left.\n\nSite file: ${A}`)
})
test('already there: unchanged, even when pasted by hand in the middle', () => {
  const s = `Driver: see ${A} before going.\nBack door.`
  assert.equal(withSiteFileLink(s, A), s)
})
test('an older or wrong link is replaced in place, every copy', () => {
  assert.equal(withSiteFileLink(`Site file: ${B}\nBack door.`, A), `Site file: ${A}\nBack door.`)
  assert.equal(withSiteFileLink(`${B} and again ${B}`, A), `${A} and again ${A}`)
  assert.equal(withSiteFileLink(`http://planner.unclogme.app/driver#code=old`, A), A)
})
test('other links are left alone', () => {
  const s = 'Map: https://maps.google.com/?q=1 and https://planner.unclogme.app/property/91'
  assert.equal(withSiteFileLink(s, A), `${s}\n\nSite file: ${A}`)
})
test('Jobber-style comparison', () => {
  assert.ok(sameText('a\r\nb  ', 'a\nb'))
  assert.ok(!sameText('a', 'b'))
})
