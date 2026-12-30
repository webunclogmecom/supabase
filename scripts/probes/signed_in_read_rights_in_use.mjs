// Which of the tables and views a signed-in person may read does a signed-in person really read?
// (Fred, 2026-12-30, after one unused read right was taken away: "check the other 216 lists too".)
//   node --env-file=.env scripts/probes/signed_in_read_rights_in_use.mjs <folder for the result files> [--days 7]
// READ ONLY, about 5 minutes. It changes nothing and takes no right away: it makes the list a person decides from.
// For every table and view of our schemas on which `authenticated` holds SELECT it answers from three places:
//   1. the live apps' published code (scripts/who-uses.mjs: readApps, uses): does an app name it?
//   2. the request log, 7 days at most: was it asked for with a signed-in person's token, directly or inside another table's select?
//   3. for the ones nobody names and nobody asked for: the full who-uses answer (server code, timed jobs, inside the database).
// First run, 2026-12-30: of 216, 122 named by a live app, 93 with no signed-in reader (87 of them proposed to Fred), 1 the log cannot place.
// Record: Supabase/docs/audits/2026-12-30_signed_in_read_rights_sweep.md in the vault. Before taking a right away, rehearse it rolled
// back: EXPLAIN every other readable list as the office login before and after (EXPLAIN checks the rights and runs nothing).
// 🛑 What it cannot see, so "nobody found" is never "safe to take away" by itself:
//   - a name built at run time; an app that is not in APPS of scripts/checks/app-rpc-contract.js and did not call in the window;
//   - which SCHEMA a logged request meant (the log keeps the path, not the profile header): a name that lives in two schemas counts for both;
//   - a page nobody opened in the window (a month-end screen in a holiday week) when its app's code is also unreadable;
//   - a right that is needed without being named: a view or function that runs with the CALLER's rights and reads the table.
//     Step 3 lists those ("needs the caller's right"), a person reads them.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { readApps, readDatabase, uses, whoUses } from '../who-uses.mjs'

const { APPS } = createRequire(import.meta.url)('../checks/app-rpc-contract.js')
const { SUPABASE_PROJECT_ID: REF, SUPABASE_PAT: PAT } = process.env
if (!REF || !PAT) { console.error('COULD NOT RUN: run it with node --env-file=.env (SUPABASE_PROJECT_ID, SUPABASE_PAT)'); process.exit(2) }
const args = process.argv.slice(2), dIdx = args.indexOf('--days')
const days = Math.min(7, dIdx >= 0 ? Number(args.splice(dIdx, 2)[1]) : 7), out = args[0]
if (!out) { console.error('Use: node --env-file=.env scripts/probes/signed_in_read_rights_in_use.mjs <folder> [--days 7]'); process.exit(2) }
fs.mkdirSync(out, { recursive: true })
const OURS = ['public', 'ops', 'derm', 'client', 'customer', 'hr']
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function api(p, o = {}) {
  for (let i = 0; ; i++) {
    const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/${p}`, { ...o, headers: { Authorization: `Bearer ${PAT}`, 'Content-Type': 'application/json' } })
    if (r.status === 429 && i < 3) { await sleep(61e3); continue } // the log takes 10 questions a minute
    const j = await r.json().catch(() => null)
    if (!r.ok || !j || j.error) throw new Error(`${p.split('?')[0]}: ${r.status} ${JSON.stringify(j?.error ?? j?.message ?? '').slice(0, 200)}`)
    return j
  }
}
const sql = (query) => api('database/query', { method: 'POST', body: JSON.stringify({ query: 'set default_transaction_read_only=on; ' + query }) })
const A = (k) => `log_attributes['${k}']`
const iso = (t) => new Date(t).toISOString().replace(/\.\d+Z/, 'Z')
// one question per day; an answer of 1000 lines was cut, and a cut answer must never pass for a whole one
async function logDays(query, what) {
  const end = Math.floor(Date.now() / 60e3) * 60e3, rows = []
  for (let d = 0; d < days; d++) {
    const r = await api('analytics/endpoints/logs?' + new URLSearchParams({ sql: query, iso_timestamp_start: iso(end - (d + 1) * 864e5), iso_timestamp_end: iso(end - d * 864e5) }))
    if ((r.result ?? []).length >= 1000) throw new Error(`the log answer for "${what}", day ${d}, has 1000 lines: it was cut. Ask a narrower question.`)
    rows.push(...(r.result ?? []).map((x) => ({ ...x, day: d })))
  }
  return rows
}

// ---------- 1. the rights ----------
const list = await sql(`
  select n.nspname as schema, c.relname as name, c.relkind,
         exists (select 1 from unnest(c.reloptions) o where o in ('security_invoker=true', 'security_invoker=on')) as invoker,
         c.relrowsecurity as rls,
         (select coalesce(string_agg(p, ',' order by p), '') from unnest(array['INSERT','UPDATE','DELETE']) p where has_table_privilege('authenticated', c.oid, p)) as also_may,
         has_table_privilege('anon', c.oid, 'SELECT') as anon_reads
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r','p','v','m','f') and n.nspname in (${OURS.map((s) => `'${s}'`).join(',')}) and has_table_privilege('authenticated', c.oid, 'SELECT')
   order by 1, 2`)
// controls: one list that must come out "nobody" (its right was taken away on 2026-12-30) is put through the same steps
const CONTROL_NOBODY = { schema: 'client', name: 'v_derm_no_recipient', relkind: 'v', control: true }
const rels = [...list, CONTROL_NOBODY]
console.log(`${list.length} tables and views of ours a signed-in person may read (${list.filter((r) => r.anon_reads).length} of them open to anon)`)

// ---------- 2. the live apps' code ----------
const problems = []
const [db, apps] = await Promise.all([readDatabase(), readApps()])
for (const a of apps) if (a.error) problems.push(`${a.label} could not be read (${a.error})`)
const obj = (r) => db.objs.find((o) => !o.fn && o.schema === r.schema && o.name === r.name)
for (const r of rels) {
  const o = obj(r)
  if (!o) { problems.push(`${r.schema}.${r.name} is not in the catalog read`); r.apps = []; continue }
  r.also = o.also
  r.apps = apps.flatMap((a) => { const u = uses(a.text, o, 'app'); return u ? [a.label + (u === 'maybe' ? ' (maybe)' : '')] : [] })
  // the widest net a search of the code has: the bare name between quotes, anywhere (a name kept in a list and passed to .from(x))
  r.quotedIn = apps.filter((a) => new RegExp('["\'`]' + r.name + '["\'`]').test(a.text)).map((a) => a.label)
}

// ---------- 3. the request log ----------
const ROLE = A('request.sb.jwt.authorization.payload.role'), OK = `toInt32OrZero(${A('response.status_code')}) < 400`
const TABLE_PATH = `match(${A('request.path')}, '^/rest/v1/[^/?]+$')`
const direct = await logDays(`select extract(${A('request.path')}, '^/rest/v1/([^/?]+)$') name, ${ROLE} role,
  if(${A('request.method')} in ('GET', 'HEAD'), 'read', 'write') kind, count() calls
  from logs where source = 'edge_logs' and ${TABLE_PATH} and ${OK} group by name, role, kind order by calls desc limit 1000`, 'tables asked for')
// a table named inside another table's select: "id, zones(code)", "client:clients!inner(name)". The log's SQL takes no backslash in a string.
const embedded = await logDays(`select arrayJoin(extractAll(decodeURLComponent(${A('request.search')}), '[(,=][ +]*(?:[A-Za-z_0-9]+:)?([a-z_][a-z_0-9]*)(?:![A-Za-z_0-9]+)*[(]')) name, ${ROLE} role, count() calls
  from logs where source = 'edge_logs' and ${TABLE_PATH} and ${OK} and position(${A('request.search')}, '(') > 0 group by name, role order by calls desc limit 1000`, 'tables inside a select')
const hosts = await logDays(`select domain(${A('request.headers.referer')}) host, count() calls
  from logs where source = 'edge_logs' and match(${A('request.path')}, '^/rest/v1/') and ${ROLE} = 'authenticated' group by host order by calls desc limit 1000`, 'where signed-in requests come from')
const rpc = await logDays(`select extract(${A('request.path')}, '^/rest/v1/rpc/([^/?]+)$') name, ${ROLE} role, count() calls
  from logs where source = 'edge_logs' and match(${A('request.path')}, '^/rest/v1/rpc/[^/?]+$') and ${OK} group by name, role order by calls desc limit 1000`, 'functions called')
const sum = (rows, f) => rows.filter(f).reduce((n, x) => n + Number(x.calls), 0)
for (const r of rels) {
  r.signedInReads = sum(direct, (x) => x.name === r.name && x.role === 'authenticated' && x.kind === 'read')
  r.signedInWrites = sum(direct, (x) => x.name === r.name && x.role === 'authenticated' && x.kind === 'write')
  r.signedInInside = sum(embedded, (x) => x.name === r.name && x.role === 'authenticated')
  r.otherCalls = sum(direct, (x) => x.name === r.name && x.role !== 'authenticated') + sum(embedded, (x) => x.name === r.name && x.role !== 'authenticated')
  r.signedIn = r.signedInReads + r.signedInWrites + r.signedInInside
  r.verdict = r.apps.length && r.signedIn ? 'named by an app and asked for' : r.apps.length ? 'named by an app, not asked for in the window' : r.signedIn ? 'asked for, named by no app' : 'NOBODY'
}
const appHost = Object.fromEntries(Object.values(APPS).map((a) => [new URL(a.url).host, a.label]))
const fromHosts = Object.entries(Object.groupBy(hosts, (h) => h.host || '(no page address)')).map(([h, l]) => ({ host: h, app: appHost[h] ?? null, calls: sum(l, () => true) })).sort((a, b) => b.calls - a.calls)

// ---------- 4. the ones nobody names and nobody asked for: the whole who-uses answer, and what runs with the caller's rights ----------
const nobody = rels.filter((r) => r.verdict === 'NOBODY')
const full = []
if (nobody.length) await sleep(62e3) // who-uses asks the log too, and waits only once when it is told to slow down
for (let i = 0; i < nobody.length; i += 30) {
  const { answers, problems: p } = await whoUses(nobody.slice(i, i + 30).map((r) => `${r.schema}.${r.name}`), { days })
  full.push(...answers); problems.push(...p)
  if (i + 30 < nobody.length) await sleep(62e3) // the log's 10 questions a minute
}
const names = nobody.map((r) => `'${r.schema}.${r.name}'`).join(',') || `'x.y'`
// views that read it and run with the CALLER's rights (security_invoker), and whether a signed-in person may read that view
const viaViews = await sql(`
  select t.nspname || '.' || tc.relname as o, vn.nspname || '.' || v.relname as view,
         exists (select 1 from unnest(v.reloptions) x where x in ('security_invoker=true', 'security_invoker=on')) as invoker,
         has_table_privilege('authenticated', v.oid, 'SELECT') as signed_in_reads_view
    from pg_depend d join pg_rewrite r on r.oid = d.objid join pg_class v on v.oid = r.ev_class join pg_namespace vn on vn.oid = v.relnamespace
    join pg_class tc on tc.oid = d.refobjid and d.refclassid = 'pg_class'::regclass join pg_namespace t on t.oid = tc.relnamespace
   where d.classid = 'pg_rewrite'::regclass and v.oid <> tc.oid and t.nspname || '.' || tc.relname in (${names}) group by 1, 2, 3, 4`)
// functions: who-uses names the ones whose body reads it. A function needs the caller's own right on the table only when it runs with
// the caller's rights: a plain one a signed-in person may call, or a trigger's function on a table a signed-in person may write directly
// (a trigger's function needs no EXECUTE right to fire, so that right says nothing about it).
const insideFns = (a) => (a.inside ?? []).filter((x) => x.startsWith('function ')).map((x) => { const [fn, on] = x.slice(9).split(', run by a trigger on '); return { fn, on: on ? on.split(', ') : [] } })
const fnNames = [...new Set(full.flatMap((a) => insideFns(a).map((x) => x.fn)))], trigTables = [...new Set(full.flatMap((a) => insideFns(a).flatMap((x) => x.on)))]
const inList = (l) => l.map((x) => `'${x}'`).join(',')
const fns = fnNames.length ? await sql(`
  select n.nspname || '.' || p.proname as fn, bool_or(not p.prosecdef) as some_run_as_caller, bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) as signed_in_may_call,
         bool_and(p.prorettype = 'trigger'::regtype) as is_trigger
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname in (${inList(fnNames)}) group by 1`) : []
const writable = trigTables.length ? (await sql(`
  select n.nspname || '.' || c.relname as o from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname || '.' || c.relname in (${inList(trigTables)})
     and (has_table_privilege('authenticated', c.oid, 'INSERT') or has_table_privilege('authenticated', c.oid, 'UPDATE') or has_table_privilege('authenticated', c.oid, 'DELETE'))`)).map((x) => x.o) : []
const verdictOf = (o) => rels.find((x) => `${x.schema}.${x.name}` === o)?.verdict ?? 'not readable by a signed-in person'
for (const r of nobody) {
  const me = `${r.schema}.${r.name}`, a = full.find((x) => x.object === me) ?? {}
  r.who = { serverCode: (a.code ?? []).filter((c) => !/^(check|script) /.test(c)), ourScripts: (a.code ?? []).filter((c) => /^(check|script) /.test(c)).length, cron: a.cron ?? [], through: a.through ?? [], calls: a.calls ?? [], inside: a.inside ?? [] }
  r.needsCallersRight = [
    ...viaViews.filter((v) => v.o === me && v.invoker && v.signed_in_reads_view).map((v) => `view ${v.view} runs with the caller's rights (that view: ${verdictOf(v.view)})`),
    ...insideFns(a).flatMap(({ fn, on }) => {
      const f = fns.find((y) => y.fn === fn); if (!f?.some_run_as_caller) return []
      if (f.is_trigger) { const w = on.filter((t) => writable.includes(t)); return w.length ? [`trigger function ${fn} runs with the caller's rights on ${w.join(', ')}, which a signed-in person may write directly`] : [] }
      if (!f.signed_in_may_call) return []
      const o = db.objs.find((y) => y.fn && `${y.schema}.${y.name}` === fn), named = o ? apps.filter((ap) => uses(ap.text, o, 'app')).map((ap) => ap.label) : []
      return [`function ${fn} runs with the caller's rights and a signed-in person may call it (called by signed-in people ${sum(rpc, (x) => x.name === fn.split('.')[1] && x.role === 'authenticated')} times in the window; named by ${named.length ? named.join(', ') : 'no app'})`]
    }),
    ...(a.inside ?? []).filter((x) => x.startsWith('access rule ')),
  ]
}

// the ones with no reader, by how sure that is
for (const r of nobody) r.group = r.needsCallersRight.length ? 'needed by something that runs with the caller\'s rights' : r.quotedIn.length ? 'the word is in an app\'s code: read that code' : 'no reader found anywhere'

// ---------- the answer ----------
const control = rels.find((r) => r.control), visits = rels.find((r) => r.schema === 'public' && r.name === 'visits')
const controls = {
  'a list with no reader comes out NOBODY (client.v_derm_no_recipient)': control?.verdict === 'NOBODY',
  'public.visits is named by an app and asked for by signed-in people': visits?.verdict === 'named by an app and asked for',
  'every app of the list was read': !apps.some((a) => a.error),
  'the log holds signed-in requests': sum(direct, (x) => x.role === 'authenticated') > 0,
  // the apps name no table inside another table's select (0 in 7 days on 2026-12-30), server code does: the search itself must find those
  'the log search sees a table named inside a select, from any caller': embedded.some((x) => x.name === 'properties' || x.name === 'clients'),
  'the log holds functions called by signed-in people': sum(rpc, (x) => x.role === 'authenticated') > 0,
}
const result = { at: new Date().toISOString(), days, counted: list.length, controls, problems, fromHosts, rolesSeen: Object.fromEntries(Object.entries(Object.groupBy(direct, (x) => x.role || '(a key, not a person)')).map(([k, l]) => [k, sum(l, () => true)])), rels }
fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 1))
fs.writeFileSync(path.join(out, 'log-direct.json'), JSON.stringify(direct)); fs.writeFileSync(path.join(out, 'log-embedded.json'), JSON.stringify(embedded)); fs.writeFileSync(path.join(out, 'log-rpc.json'), JSON.stringify(rpc))

const mine = rels.filter((r) => !r.control), count = (v) => mine.filter((r) => r.verdict === v).length
console.log('\nCONTROLS'); for (const [k, v] of Object.entries(controls)) console.log(' ', v ? 'PASS' : 'FAIL', k)
console.log('\nSigned-in requests came from:', fromHosts.slice(0, 20).map((h) => `${h.app ?? h.host} ${h.calls}`).join(' | '))
console.log('Requests by who asked:', JSON.stringify(result.rolesSeen))
console.log(`\nOF ${mine.length}:`)
for (const v of ['named by an app and asked for', 'named by an app, not asked for in the window', 'asked for, named by no app', 'NOBODY']) console.log(' ', String(count(v)).padStart(4), v)
for (const [g, l] of Object.entries(Object.groupBy(mine.filter((r) => r.group), (r) => r.group))) console.log('        of NOBODY:', String(l.length).padStart(3), g)
for (const v of ['asked for, named by no app', 'NOBODY']) {
  console.log(`\n== ${v}`)
  for (const r of mine.filter((x) => x.verdict === v)) {
    console.log(`${r.schema}.${r.name}  [${r.relkind === 'v' ? (r.invoker ? 'view, caller rights' : 'view, owner rights') : 'table' + (r.rls ? '' : ', NO row rules')}${r.also_may ? ', may also ' + r.also_may : ''}${r.also?.length ? ', same name in ' + r.also.join('+') : ''}]` + (r.signedIn ? `  signed-in: ${r.signedInReads} reads, ${r.signedInWrites} writes, ${r.signedInInside} inside a select` : '') + (r.otherCalls ? `  with a key: ${r.otherCalls}` : '') + (r.quotedIn?.length ? `  THE WORD IS IN THE CODE OF: ${r.quotedIn.join(', ')}` : ''))
    if (r.who) {
      if (r.who.serverCode.length) console.log('    server code:', r.who.serverCode.join('; '))
      if (r.who.cron.length) console.log('    timed job:', r.who.cron.join('; '))
      if (r.who.through.length) console.log('    felt through:', r.who.through.slice(0, 6).join('; ') + (r.who.through.length > 6 ? ` (+${r.who.through.length - 6})` : ''))
      if (r.who.calls.length) console.log('    called by:', r.who.calls.join('; '))
      if (r.needsCallersRight.length) console.log('    NEEDS THE CALLER\'S RIGHT:', r.needsCallersRight.join('; '))
      if (r.who.inside.length) console.log(`    inside the database: ${r.who.inside.length} (${r.who.inside.slice(0, 4).join('; ')}${r.who.inside.length > 4 ? '; ...' : ''})`)
    }
  }
}
for (const p of [...new Set(problems)]) console.log(`\n⚠ THIS ANSWER IS INCOMPLETE: ${p}`)
const allOk = Object.values(controls).every(Boolean) && !problems.length
console.log(allOk ? '\nControls pass, nothing unread.' : '\nNOT A WHOLE ANSWER: a control failed or something could not be read.')
process.exitCode = allOk ? 0 : 1
