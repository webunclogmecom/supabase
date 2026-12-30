// data_api_limit.mjs: the Data API lets at most 15 requests work at once on Prod (db_pool = 15).
//   node scripts/checks/data_api_limit.mjs        read only
// Why (Fred, 2026-12-30: "15, set it now"; audit docs/audits/2026-12-30_audit_of_what_i_stated.md in the vault):
// with Supabase's automatic value (40 on Medium) a sustained rush of Calendar reads ran a copy of the server out of memory
// and restarted it twice in 200 seconds, as on Prod on Dec 29 at 2:25 PM ET. A connection that has done every kind of read
// holds about 116 MB; Prod has about 2,100 MB free at rest; 15 x 116 fits, 20 x 116 does not. The speed is the same at 10,
// 12, 15 and 20 (two processors).
// It can come undone without anyone touching it: a plan or billing change resets project settings (rule "working here").
// To undo on purpose: PATCH /v1/projects/<ref>/postgrest {"db_pool": 40}. null is refused ("expected number").
import { needEnv } from '../lib/need-env.mjs'
needEnv('SUPABASE_PAT', 'SUPABASE_PROJECT_ID')
const WANT = 15
const r = await fetch(`https://api.supabase.com/v1/projects/${process.env.SUPABASE_PROJECT_ID}/postgrest`, { headers: { Authorization: `Bearer ${process.env.SUPABASE_PAT}` } })
if (!r.ok) { console.log(`COULD NOT RUN: Supabase answered HTTP ${r.status}. Nothing is proven.`); process.exit(2) }
const { db_pool: pool } = await r.json()
if (pool === WANT) { console.log(`PASS: the Data API limit is ${WANT}`); process.exit(0) }
console.log(`FAIL: the Data API limit is ${pool === null ? 'empty (Supabase then uses 40 on Medium)' : pool}, not ${WANT}. At 40 a rush can restart the server. Set it back: PATCH .../postgrest {"db_pool": ${WANT}}, or ask Fred if somebody changed it on purpose.`)
process.exit(1)
