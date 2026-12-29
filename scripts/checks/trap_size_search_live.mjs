// The AI size search's door for staff, on the live function (2026-12-18, the Page Builder's grease traps). Reads only, unless you give
// a model that was never searched: that is a real search, about 25 cents, stored like the others.
//   from Supabase\:  node --env-file=.env scripts/checks/trap_size_search_live.mjs ["a new model"]
import { needEnv } from '../lib/need-env.mjs'
needEnv('SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY')
const U = process.env.SUPABASE_URL, SR = process.env.SUPABASE_SERVICE_ROLE_KEY, J = { apikey: SR, 'Content-Type': 'application/json' }, FN = `${U}/functions/v1/intake-size-lookup`
let bad = 0; const ok = (n, c, v) => { if (!c) bad++; console.log(c ? 'PASS' : 'FAIL', n, c ? '' : JSON.stringify(v ?? '').slice(0, 300)) }
const g = await (await fetch(`${U}/auth/v1/admin/generate_link`, { method: 'POST', headers: { ...J, Authorization: `Bearer ${SR}` }, body: JSON.stringify({ type: 'magiclink', email: 'fred@ayache.com' }) })).json()
const t = (await (await fetch(`${U}/auth/v1/verify`, { method: 'POST', headers: J, body: JSON.stringify({ type: 'magiclink', token_hash: g.hashed_token }) })).json()).access_token
const ask = async (body, origin = 'https://ops.unclogme.app', token = t) => { const t0 = Date.now(), r = await fetch(FN, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body) }); return { s: r.status, o: r.headers.get('access-control-allow-origin'), j: await r.json().catch(() => null), sec: Math.round((Date.now() - t0) / 100) / 10 } }
for (const o of ['https://ops.unclogme.app', 'https://planner.unclogme.app']) { const p = await fetch(FN, { method: 'OPTIONS', headers: { Origin: o, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,apikey,content-type,x-client-info,x-app-source' } }); ok(`a browser on ${o} may ask`, p.ok && p.headers.get('access-control-allow-origin') === o, [p.status, p.headers.get('access-control-allow-origin')]) }
let r = await ask({ kind: 'model', text: 'GB  75' }); ok('a model searched before answers at once, from the table', r.s === 200 && r.j?.answer?.gallons === 125 && r.sec < 5, r)
r = await ask({ kind: 'model', text: 'Is 50' }); ok('one that was not found says so', r.j?.answer?.status === 'not_found' && !r.j.answer.gallons, r)
r = await ask({ kind: 'model', text: '!!!' }); ok('no model: a plain sentence', r.s === 400 && /Type the model/.test(r.j?.message), r)
r = await ask({ limit: 5 }); ok('a person cannot run the server\'s own backlog', r.s === 400, r)
if (process.argv[2]) { r = await ask({ kind: 'model', text: process.argv[2] }); console.log(`"${process.argv[2]}" took ${r.sec} s:`, r.s, JSON.stringify(r.j).slice(0, 420)); ok('a new model was searched', r.s === 200 && r.j.ok === true, r); const again = await ask({ kind: 'model', text: process.argv[2] }); ok('and is kept: the second time is at once', again.sec < 5 && again.j?.answer?.status === r.j?.answer?.status, again) }
console.log(bad ? `${bad} failed` : 'all passed'); process.exit(bad ? 1 : 0)
