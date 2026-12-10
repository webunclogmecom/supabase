// Standing check of the GDO lookup's fallback (Trello #279): _shared/county-open-list.ts against fixed street cases and against
// the county's live open list. Read only, 7 requests to the list, no key needed.
//   node scripts/checks/gdo_lookup_open_list.mjs
import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
const src = fs.readFileSync(new URL('../../supabase/functions/_shared/county-open-list.ts', import.meta.url), 'utf8')
const { countyLink, houseFits, openList, sameStreet, whereOf } = await import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(src, { mode: 'transform' })).toString('base64'))
let bad = 0
const ok = (what, pass, got = '') => { if (!pass) bad++; console.log(`${pass ? 'ok  ' : 'FAIL'} ${what}${pass ? '' : ' ' + JSON.stringify(got)}`) }

// Ours, the county's, the same street? The "no" rows are the controls: direction and type must count.
for (const [a, b, same] of [
  ['Harding Ave, Surfside', ' HARDING AVE  ', true], ['Northwest 36th Street', 'NW 36 ST', true], ['Sunset Drive', 'SW 72 ST', true],
  ['North Kendall Drive', 'SW 88 ST', true], ['Miracle Mile', 'CORAL WAY', true], ['Española Way', 'ESPANOLA WAY', true],
  ['Biscayne Blvd Suite 5', 'BISCAYNE BLVD', true], ['South Dixie Highway', 'S DIXIE HWY', true], ['Harding', 'HARDING AVE', true],
  ['SW 57 Ave', 'SW 57 CT', false], ['NW 7 St', 'SW 7 ST', false], ['NW 7 St', 'NW 7 ST RD', false], ['Collins Ave', 'HARDING AVE', false], ['', 'HARDING AVE', false],
]) ok(`"${a}" ${same ? 'is' : 'is not'} "${b.trim()}"`, sameStreet(a, b) === same)

for (const [p, h, fits] of [['6766', '6766', true], ['6766-70', '6766', true], ['6766-70', '6770', true], ['6766-70', '6768', true], ['2501-2507', '2507', true], ['7118-26', '7126', true], ['8100-C', '8100', true], ['6766-70', '6772', false], ['5650', '650', false], ['8100-C', '8101', false], ['100-200-300', '200', false]]) ok(`house ${h} ${fits ? 'is' : 'is not'} in "${p}"`, houseFits(p, h) === fits)
ok('nothing to look for never asks for the whole list', whereOf({}) === null && whereOf({ facilityName: " '% " }) === null)
ok('a house number with no street is refused (the list has no ZIP)', whereOf({ houseNumber: '9455', zipCode: '33154' }) === null)
const w = whereOf({ facilityName: "x' OR 1=1 --", line: '' }); ok('typed text cannot change the filter', !/'\s*OR|--|=1/.test(w.replace("PERMITTYPE='GDO'", '')), w)
ok('the county link has 5 digits', countyLink('GDO-05189').includes('caseNumber=GDO-05189&'))

// Live: GDO-15232 (Oakberry Surfside), whose address the county writes with two spaces.
const L = openList(), has = (r, n) => r.rows.some((x) => x.caseNumber === n)
const num = await L.all({ caseNumber: 'GDO-15232' }); ok('by number', num.rows.length === 1 && has(num, 'GDO-15232') && num.rows[0].streetName === 'HARDING AVE', num)
const adr = await L.all({ houseNumber: '9455', zipCode: '33154', line: 'Harding Ave' }); ok('by address, only that street', has(adr, 'GDO-15232') && adr.rows.every((x) => x.streetName === 'HARDING AVE'), adr)
const dix = await L.all({ houseNumber: '9455', line: 'S Dixie Hwy' }); ok('the same house number on another street is another permit', dix.rows.length > 0 && !has(dix, 'GDO-15232'), dix)
const nam = await L.all({ facilityName: 'OAKBERRY SURFSIDE' }); ok('by business name', has(nam, 'GDO-15232'), nam)
const fol = await L.all({ folio: num.rows[0]?.folio ?? '' }); ok('by parcel', has(fol, 'GDO-15232'), fol)
const rng = await L.all({ houseNumber: '6770', line: 'Collins Avenue' }); ok('an address the county writes as a range ("6766-70 COLLINS AVE")', has(rng, 'GDO-05305'), rng)
const non = await L.all({ caseNumber: 'GDO-999999' }); ok('a number that does not exist finds nothing', non.rows.length === 0, non)
console.log(bad ? `${bad} FAILED` : `all ok, ${L.calls()} requests`); process.exit(bad ? 1 : 0)
