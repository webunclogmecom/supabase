// The names on the phone form of a split survey ("Fred D. collects the rest of this survey"), from the REAL restOfSurvey() of intake-submit with a
// stubbed database (Trello #278).      node scripts/checks/intake_rest_by_names.mjs [path to index.ts]
// Why: the first real split survey (2026-12-10) told Fred "Fred collects the rest": an initial was added only when two people of the OTHER parts
// shared a first name, not when one shared the reader's own.
import fs from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert'
import { edgeVmSource } from './edge_vm_source.mjs'
const src = fs.readFileSync(process.argv[2] ?? new URL('../../supabase/functions/intake-submit/index.ts', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const fn = /\nasync function restOfSurvey[\s\S]*?\n}\n/.exec(src)?.[0]; assert(fn, 'restOfSurvey not found in intake-submit')
const ask = async (parts, id = 1, survey_id = 1, blanks = 0) => { const supabase = { rpc: async () => ({ data: parts?.map((people, i) => ({ intake_id: i + 1, people, blanks: i + 1 === id ? blanks : 0 })) ?? null, error: parts ? null : {} }) }; const r = await vm.runInNewContext(edgeVmSource(fn + '\n;restOfSurvey'), { supabase })({ id, survey_id }); return r && (r.rest_by ? [...r.rest_by] : { ...r }) }
assert.deepEqual(await ask([['Fred'], ['Fred Driver']]), ['Fred D.'], "shares the reader's own first name")
assert.deepEqual(await ask([['Michael Escobar'], ['Michael Nailor']], 2), ['Michael E.'], 'the two Michaels on two parts')
assert.deepEqual(await ask([['Diego'], ['Michael Escobar', 'Michael Nailor']]), ['Michael E.', 'Michael N.'])
assert.deepEqual(await ask([['Diego'], ['Michael Escobar']]), ['Michael'], 'no initial when nobody shares the name')
assert.deepEqual(await ask([['Ana Paz'], ['Ana Paz', 'Diego']]), ['Ana', 'Diego'], 'the same person on both parts is one person')
assert.deepEqual(await ask([['Diego'], null]), [], 'nobody picked')
assert.equal(await ask([['Diego'], ['Ana']], 1, null), null, 'a form sent alone')
assert.equal(await ask(null), null, 'the read failed: the form works without the line')
assert.deepEqual(await ask([['Diego'], ['Ana']], 2, 1, 3), { again: 3 }, 'a part that asks again for blank answers names nobody (stage 6)')
console.log('ALL PASS')
