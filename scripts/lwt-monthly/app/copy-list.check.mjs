// The CC / BCC rules of the send window (copy-list.ts). Run: node --experimental-strip-types copy-list.check.mjs
import assert from 'node:assert/strict'
import { addCopies, isOurs, outsideOf, settingCopies, splitTyped, warningWords, MAX_COPIES } from './copy-list.ts'

const county = 'county.person@miamidade.gov'
assert.deepEqual(splitTyped(' A@B.com, c@d.com;e@f.com\nG@h.com '), ['a@b.com', 'c@d.com', 'e@f.com', 'g@h.com'])
assert.deepEqual(splitTyped('Diego Perez <diego@unclogme.com>, Yan <y@ayache.com>'), ['diego@unclogme.com', 'y@ayache.com'], 'a pasted "Name <address>" keeps the address only')

let r = addCopies(['diego@unclogme.com'], 'Diego@Unclogme.com, x@example.com, not-an-email', [], county)
assert.deepEqual(r.list, ['diego@unclogme.com', 'x@example.com'], 'no repeat, lower case, real ones added')
assert.deepEqual(r.bad, ['not-an-email'])
r = addCopies([], `${county}, y@ayache.com`, ['y@ayache.com'], county)
assert.deepEqual(r.list, [], 'never the county address, never one already in the other field')
r = addCopies([], Array.from({ length: MAX_COPIES + 2 }, (_, i) => `p${i}@unclogme.com`).join(','), [], county)
assert.equal(r.list.length, MAX_COPIES); assert.equal(r.full, true)

assert.deepEqual(settingCopies(' diego@unclogme.com , '), ['diego@unclogme.com'])
assert.deepEqual(settingCopies(''), [])
assert.equal(isOurs('a@unclogme.com'), true); assert.equal(isOurs('a@AYACHE.com'), true)
assert.equal(isOurs('a@unclogme.com.evil.io'), false); assert.equal(isOurs('a@notunclogme.com'), false)
assert.deepEqual(outsideOf(['diego@unclogme.com', 'x@example.com'], ['z@gmail.com']), ['x@example.com', 'z@gmail.com'])

assert.equal(warningWords([]), null)
assert.deepEqual(warningWords(['x@example.com']), { lead: 'Make sure this is someone you trust.', rest: 'x@example.com does not belong to UnclogMe.' })
assert.equal(warningWords(['a@x.com', 'b@y.com', 'c@z.com']).rest, 'a@x.com, b@y.com and c@z.com do not belong to UnclogMe.')
console.log('copy-list: all checks pass')
