// Does scripts/who-uses.mjs still see every user? (Trello #276)   node --env-file=.env scripts/checks/who_uses.mjs [days, default 1]
// 1. the shapes it must tell apart, on small fixtures   2. answers known by hand   3. the request log as an outside witness: every app and
// object pair that really called must be named by the tool (2026-12-10, 7 days: 239 of 239; one way of writing a name had been missed until then).
// Read only.
import assert from 'node:assert/strict'
import { objectsIn, readApps, readDatabase, readLog, strip, uses, whoUses } from '../who-uses.mjs'

const t = (name, schema = 'public', also = []) => ({ name, schema, also }), f = (name, schema = 'public', also = []) => ({ name, schema, also, fn: true })
for (const q of ['"', "'", '`']) assert.equal(uses(`x.rpc(${q}do_it${q})`, f('do_it'), 'app'), true, 'quote ' + q)
assert.equal(uses('x.rpc("do_it_now")', f('do_it'), 'app'), false, 'a longer name is another object')
assert.equal(uses('label:"visits"', t('visits'), 'app'), false, 'an everyday word is not a read')
assert.equal(uses('const Y="saved_views";x.from(Y)', t('saved_views'), 'app'), true, 'a table named by a constant')
assert.equal(uses('x.from("properties").select("id, zones(code)")', t('zones'), 'app'), true, 'a table inside another select')
const pub = t('zones', 'public', ['client']), cli = t('zones', 'client', ['public'])
assert.deepEqual([uses('x.schema("client").from("zones")', pub, 'app'), uses('x.schema("client").from("zones")', cli, 'app')], [false, true], 'the schema is said')
assert.deepEqual([uses('x.from("zones")', pub, 'app'), uses('x.from("zones")', cli, 'app')], [true, false], 'no schema = public')
assert.deepEqual([uses('db:{schema:"client"} x.from("zones")', pub, 'app'), uses('db:{schema:"client"} x.from("zones")', cli, 'app')], [false, true], "the client's own schema")
assert.equal(uses('db:{schema:s} x.from("zones")', cli, 'app'), 'maybe', 'the schema is a variable')
// 2026-12-30: two shapes of the newest apps that hid 18 real reads of the Ops Portal
const lib = 'console.warn(`The "schema" option must be nested under "db", e.g. createClient(url, key, { db: { schema: \'myschema\' } }).`);'
assert.deepEqual([uses(lib + 'x.from("zones")', pub, 'app'), uses(lib + 'x.from("zones")', cli, 'app')], [true, false], "the library's own example is not our setting")
const later = 'const c=()=>x.schema("client");c().from("zones")'
assert.deepEqual([uses(later, pub, 'app'), uses(later, cli, 'app')], ['maybe', 'maybe'], 'a schema picked now and used later')
assert.deepEqual([uses('fetch(u + "/rest/v1/zones?select=id")', pub, 'code'), uses('fetch(u + "/rest/v1/zones", { headers: { "Accept-Profile": "client" } })', cli, 'code')], [true, 'maybe'], 'a web address')
assert.deepEqual([uses('select 1 from zones z', pub, 'sql'), uses('select 1 from zones z', cli, 'sql'), uses('select 1 from zones z', cli, 'sql', ['client', 'public'])], [true, false, true], 'SQL with no schema follows the search path')
assert.equal(uses(strip('-- public.do_it() does this\nselect 1', 'sql'), f('do_it'), 'sql'), false, 'a comment is not a use')
assert.deepEqual(objectsIn('-- drop view ops.no;\ncreate or replace function ops.a() x; ALTER TABLE IF EXISTS public.b add c int; drop view derm.c; create table tmp.d()'), ['ops.a', 'public.b', 'derm.c'])
console.log('ok  the shapes')

const { answers, problems } = await whoUses(['customer.client_id_for_code', 'derm.fn_fog_documents', 'public.log_db_digest_health', 'public.zones', 'public.zz_not_real'], { days: 0 })
assert.deepEqual(problems, [], 'everything could be read')
const [helper, fog, cron, zones, made] = answers, has = (l, re) => assert.ok(l.some((x) => re.test(x)), `${re} missing in ${l.join(' | ').slice(0, 300)}`)
has(helper.code, /^edge function get-derm-doc$/) // named only in a _shared helper
has(helper.code, /^edge function get-permit-doc$/)
has(fog.inside, /^view customer\.work_orders$/)
has(fog.inside, /^function customer\.get_work_order$/)
has(fog.through, /^Field Portal, through/) // the app never names it
has(cron.cron, /^db-digest-health /)
has(zones.inside, /^foreign key from public\.properties$/)
has(zones.through, /^Client App, through client\./) // it reads the client views, never public.zones
assert.equal(made.kind, 'DOES NOT EXIST')
console.log('ok  answers known by hand')

const days = Number(process.argv[2] ?? 1), [db, apps, log] = await Promise.all([readDatabase(), readApps(), readLog(['[a-z_0-9]+'], days)])
const pairs = new Map(log.map((x) => [x.name + '|' + x.host, x])), missed = []
let sure = 0, maybe = 0
for (const x of pairs.values()) {
  const app = apps.find((a) => a.host === x.host), same = db.objs.filter((o) => o.name === x.name)
  if (!app || !same.length) continue // another site, or an object dropped since
  const r = same.map((o) => uses(app.text, o, 'app'))
  if (r.includes(true)) sure++
  else if (r.includes('maybe')) maybe++
  else missed.push(`${app.label}: ${x.name}`)
}
assert.ok(sure + maybe > 50, `only ${sure + maybe} real pairs in the log: the witness itself is broken`)
assert.deepEqual(missed, [], 'called for real, not named by the tool (or the app was republished without it since)')
console.log(`ok  ${sure + maybe} real app and object pairs of the last ${days} day(s), all named (${maybe} as maybe)`)
