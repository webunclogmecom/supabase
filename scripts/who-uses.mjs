// Who uses a database object, right now? (Trello #276)
//   node --env-file=.env scripts/who-uses.mjs customer.get_client_portal [more names] [--days 7]
//   node --env-file=.env scripts/who-uses.mjs --migration <file.sql>     every object that migration creates, changes or drops
// Read only, about 40 seconds. It answers from four places, at the moment it is asked:
//   1. the live apps (their published code, not a copy)
//   2. the database (views, functions, triggers, access rules, foreign keys, defaults, cron jobs)
//   3. our server code (edge functions, timed jobs, the PDF service, the Slack GDO bot), as it is in these folders
//   4. the request log, 7 days: who really called it, callers outside our code included (Viktor, a bot)
// and it follows the database upwards: a helper inside a view an app reads is a change that app feels ("through").
// Why a command and not a page: of a page made one day earlier, 42 objects had already changed (2026-12-10).
// 🛑 An empty answer is "nobody found", never "safe to drop". It cannot see: a name built at run time (`rpc(prefix + x)`,
//    `execute format(...)`), a caller outside our code that did not call in 7 days, or which COLUMNS are read.
// Check: scripts/checks/who_uses.mjs
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { crawl } from './client-app/base.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { APPS } = createRequire(import.meta.url)('./checks/app-rpc-contract.js')
const { SUPABASE_PROJECT_ID: REF, SUPABASE_PAT: PAT } = process.env
const SCHEMAS = ['public', 'ops', 'derm', 'client', 'customer', 'hr', 'leads', 'audit']
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const full = (o) => `${o.schema}.${o.name}`

async function api(p, o = {}) {
  const ask = () => fetch(`https://api.supabase.com/v1/projects/${REF}/${p}`, { ...o, headers: { Authorization: `Bearer ${PAT}`, 'Content-Type': 'application/json' } })
  let r = await ask()
  if (r.status === 429) { await new Promise((z) => setTimeout(z, 61e3)); r = await ask() } // the log takes 10 questions a minute
  const j = await r.json().catch(() => null)
  if (!r.ok || !j || j.error) throw new Error(`${p.split('?')[0]}: ${r.status} ${JSON.stringify(j?.error ?? j?.message ?? '').slice(0, 160)}`)
  return j
}
const sql = (query) => api('database/query', { method: 'POST', body: JSON.stringify({ query: 'set default_transaction_read_only=on; ' + query }) })

// ---------- is this name used in this text? true, false or 'maybe' ----------
export function strip(t, kind) { // without comments: a comment is not a use
  if (kind === 'sql') return t.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, '')
  if (kind === 'py') return t.replace(/(^|\s)#[^\n]*/g, '$1')
  return t.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:"'`\\])\/\/[^\n]*/g, '$1').replace(/^\s*assert[.(][^\n]*/gm, '')
}

const Q = '["\'`]'
// the name in a web address, or inside another table's select: "id, zones(code)"
const byPath = (n) => `/rest/v1/(?:rpc/)?${n}(?!\\w)|${Q}[^"'\`\\n]*(?<![\\w$])${n}(?:!\\w+)*\\([\\w*,:\\s()!]+\\)`

// 45 names live in more than one schema (public.zones, client.zones). Which one does this code mean? .schema("x") right before
// the call says it; without it, the schemas its clients are set to; when that leaves several: 'maybe', never a silent yes or no.
const schemaSets = new Map() // asked once per text: the texts are megabytes and the question comes back for every name
function clientSchemas(full) {
  if (schemaSets.has(full)) return schemaSets.get(full)
  // 2026-12-30: supabase-js 2.118 carries a warning that reads "{ db: { schema: 'myschema' } }". Taken for the app's own setting, it hid
  // every read the Ops Portal and the Picture Planner make of a name that lives in two schemas (18 real pairs missed by the check).
  const text = full.replace(/db:\s*\{\s*schema:\s*'myschema'\s*\}/g, '')
  const set = new Set([...text.matchAll(/(?:=\s*[\w$.]+\.schema\(\s*|\bdb:\s*\{\s*schema:\s*|-profile["'`]?\s*[:,]\s*)["'`](\w+)["'`]/gi)].map((m) => m[1]))
  // a schema picked now and used later: const c = () => x.schema("client") ... c().from("zones")
  for (const m of text.matchAll(/\.schema\(\s*["'`](\w+)["'`]\s*\)(?!\s*\.(?:from|rpc)\()/g)) set.add(m[1])
  const db = /\bdb:\s*\{\s*schema:\s*(["'`]?)/.exec(text)
  if (!db) set.add('public')
  else if (!db[1]) SCHEMAS.forEach((x) => set.add(x)) // the schema is a variable
  schemaSets.set(full, set)
  return set
}
function whichSchema(text, o) {
  const set = clientSchemas(text)
  const unsaid = set.has(o.schema) && (set.size === 1 || 'maybe')
  let best = new RegExp(byPath(esc(o.name))).test(text) && unsaid
  for (const m of text.matchAll(new RegExp(`(${Q})${esc(o.name)}\\1`, 'g'))) {
    const said = /\.schema\(\s*["'`](\w+)["'`]\s*\)\s*\.(?:from|rpc)\(\s*$/.exec(text.slice(Math.max(0, m.index - 90), m.index))
    const r = said ? said[1] === o.schema : unsaid
    if (r === true) return true
    best ||= r
  }
  return best
}

// o = { schema, name, fn (a function?), also (the other schemas holding this name) }; where = 'app' | 'code' | 'sql'
// A function's name is distinctive: the quoted name is enough. A table is often an everyday word ("visits"): only a read or a write counts.
export function uses(text, o, where, searchPath = ['public']) {
  if (!text.includes(o.name)) return false // most texts, and far cheaper than the patterns below
  const n = esc(o.name), word = `"?${n}"?(?![\\w$])`
  if (where !== 'app') {
    if (new RegExp(`(?<![\\w$.])"?${esc(o.schema)}"?\\.${word}${o.fn && where === 'sql' ? '\\s*\\(' : ''}`, 'i').test(text)) return true
    // SQL with no schema in front means the first schema of the search path that has the name
    const first = searchPath.find((p) => p === o.schema || o.also?.includes(p)) === o.schema
    const bare = o.fn ? `(?<![\\w$."'\`])${word}\\s*\\(` : `\\b(?:from|join|into|update|only|table|using|references)\\s+${word}(?!\\s*[.(])`
    if (first && new RegExp(bare, 'i').test(text)) return true
    if (where === 'sql') return false
  }
  const call = o.fn ? `(${Q})${n}\\1` : `\\.(?:from|table)\\(\\s*(${Q})${n}\\1`
  const byConst = () => [...text.matchAll(new RegExp(`([\\w$]+)\\s*=\\s*(${Q})${n}\\2`, 'g'))].some((m) => new RegExp(`\\.from\\(\\s*${esc(m[1])}\\s*\\)`).test(text)) // const T = "saved_views"; .from(T)
  const hit = new RegExp(`${call}|${byPath(n)}`).test(text) || (!o.fn && byConst())
  return hit && o.also?.length ? whichSchema(text, o) : hit
}

// ---------- 1. the live apps ----------
export const readApps = () => Promise.all(Object.values(APPS).map(async (a) => {
  const app = { label: a.label, host: new URL(a.url).host }
  try {
    const files = await crawl(['/'], { base: a.url, html: /\/assets\/[A-Za-z0-9._-]+\.js/g, chunk: /(["'`])(?:\.\/|\/assets\/)([A-Za-z0-9._-]+\.js)\1/g })
    app.text = [...files.values()].join('\n')
    if (!app.text.includes(REF)) throw new Error('its code does not name our database') // an empty read must not pass for "does not use it"
  } catch (e) { app.text = ''; app.error = e.message }
  return app
}))

// ---------- 2. the database ----------
export async function readDatabase() {
  const list = SCHEMAS.map((s) => `'${s}'`).join(',')
  const [objs, deps, triggers, rules, cron] = await Promise.all([
    sql(`select n.nspname "schema", p.proname "name", true fn, string_agg(p.prosrc, E'\\n') body,
                string_agg((select string_agg(substr(x, 13), ',') from unnest(p.proconfig) x where x like 'search_path=%'), ',') sp
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in (${list}) and p.prokind in ('f','p') group by 1, 2
         union all select n.nspname, c.relname, false, null, null from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in (${list}) and c.relkind in ('r','v','m','p','f')`),
    sql(`with f as (select p.oid, n.nspname||'.'||p.proname o from pg_proc p join pg_namespace n on n.oid = p.pronamespace),
              t as (select c.oid, n.nspname||'.'||c.relname o from pg_class c join pg_namespace n on n.oid = c.relnamespace)
         select distinct 'view' kind, v.o "by", coalesce(t.o, f.o) o from pg_depend d join pg_rewrite r on r.oid = d.objid join t v on v.oid = r.ev_class
           left join t on d.refclassid = 'pg_class'::regclass and t.oid = d.refobjid left join f on d.refclassid = 'pg_proc'::regclass and f.oid = d.refobjid
          where d.classid = 'pg_rewrite'::regclass and coalesce(t.o, f.o) is not null and coalesce(t.o, f.o) <> v.o
         union select 'foreign key from', a.o, b.o from pg_constraint k join t a on a.oid = k.conrelid join t b on b.oid = k.confrelid where k.contype = 'f' and k.conparentid = 0
         union select 'constraint on', a.o, f.o from pg_depend d join pg_constraint k on k.oid = d.objid join t a on a.oid = k.conrelid join f on f.oid = d.refobjid where d.classid = 'pg_constraint'::regclass and d.refclassid = 'pg_proc'::regclass
         union select 'default or computed column of', a.o, f.o from pg_depend d join pg_attrdef k on k.oid = d.objid join t a on a.oid = k.adrelid join f on f.oid = d.refobjid where d.classid = 'pg_attrdef'::regclass and d.refclassid = 'pg_proc'::regclass
         union select 'index on', a.o, f.o from pg_depend d join pg_index k on k.indexrelid = d.objid join t a on a.oid = k.indrelid join f on f.oid = d.refobjid where d.classid = 'pg_class'::regclass and d.refclassid = 'pg_proc'::regclass`),
    sql(`select n.nspname||'.'||c.relname "on", g.tgname "name", fn.nspname||'.'||f.proname runs from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace
           join pg_proc f on f.oid = g.tgfoid join pg_namespace fn on fn.oid = f.pronamespace where not g.tgisinternal and n.nspname <> 'pg_catalog'`),
    sql(`select schemaname||'.'||tablename "on", policyname "name", coalesce(qual, '')||' '||coalesce(with_check, '') body from pg_policies`),
    sql(`select jobname "name", schedule, command body from cron.job where active`),
  ])
  const sameName = Map.groupBy(objs, (o) => o.name)
  for (const o of objs) {
    o.body = strip(o.body ?? '', 'sql')
    o.path = o.sp == null ? ['public'] : [...new Set(o.sp.split(',').map((x) => x.replace(/["\s]/g, '')))]
    o.also = sameName.get(o.name).map((x) => x.schema).filter((x) => x !== o.schema)
  }
  return { objs, deps, triggers, rules, cron: cron.map((c) => ({ ...c, body: strip(c.body, 'sql') })) }
}
function usersInDatabase(db, o) {
  const me = full(o), out = new Map(db.deps.filter((d) => d.o === me).map((d) => [d.by, d.kind]))
  for (const f of db.objs) if (f.fn && full(f) !== me && uses(f.body, o, 'sql', f.path)) out.set(full(f), 'function')
  return out
}

// ---------- 3. our server code ----------
function readCode(problems) {
  const units = [], top = path.resolve(ROOT, '..'), rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/')
  const skip = /^(node_modules|\.git|_archive|probes|tests?|dist|__pycache__|\.venv|venv)$/
  const walk = (dir, label, ext = /\.(ts|js|mjs|cjs|sql)$/) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { if (!skip.test(e.name)) walk(p, label, ext) }
      else if (ext.test(e.name) && e.name !== 'who-uses.mjs' && e.name !== 'who_uses.mjs') units.push({ unit: label(p), file: p, text: strip(fs.readFileSync(p, 'utf8'), /\.(py|sql)$/.exec(p)?.[1]) })
    }
  }
  const FN = path.join(ROOT, 'supabase/functions'), flows = path.join(ROOT, '.github/workflows')
  walk(FN, (p) => 'edge function ' + path.relative(FN, p).split(path.sep)[0])
  // a helper in _shared is used by whoever imports it, directly or through another helper
  const importers = (f, seen = new Set()) => {
    const re = new RegExp(`from\\s*["'][^"']*/${esc(path.basename(f))}["']`)
    for (const u of units) if (u.file !== f && !seen.has(u) && re.test(u.text)) { seen.add(u); if (u.unit.endsWith('_shared')) importers(u.file, seen) }
    return seen
  }
  for (const s of units.filter((u) => u.unit.endsWith('_shared'))) s.via = [...importers(s.file)].map((u) => u.unit).filter((u) => !u.endsWith('_shared'))
  const timed = [path.join(ROOT, 'services/timed-jobs/services.json'), ...fs.readdirSync(flows).map((f) => path.join(flows, f))].map((f) => fs.readFileSync(f, 'utf8')).join('\n')
  walk(path.join(ROOT, 'scripts'), (p) => (timed.includes(rel(p)) ? 'timed job ' : /^scripts\/checks\//.test(rel(p)) ? 'check ' : 'script ') + rel(p))
  walk(path.join(ROOT, 'services'), (p) => 'service ' + rel(p))
  for (const [dir, label, ext] of [['Building Apps/unclogme-pdf-service', 'PDF service', /\.(py|js|mjs)$/], ['Slack/GDO Bot', 'Slack GDO bot', /\.py$/]]) {
    if (fs.existsSync(path.join(top, dir))) walk(path.join(top, dir), () => label, ext)
    else problems.push(`${label}: its code is not in ${dir}`)
  }
  return units
}

// ---------- 4. the request log ----------
export async function readLog(names, days) {
  const A = (k) => `log_attributes['${k}']`, iso = (t) => new Date(t).toISOString().replace(/\.\d+Z/, 'Z'), now = Date.now()
  const query = `select extract(${A('request.path')}, '^/rest/v1/(?:rpc/)?([^/?]+)$') name, domain(coalesce(nullIf(${A('request.headers.origin')}, ''), ${A('request.headers.referer')})) host,
    ${A('request.sb.apikey.apikey.prefix')} key, count() calls from logs where source = 'edge_logs' and match(${A('request.path')}, '^/rest/v1/(rpc/)?(${names.join('|')})$')
    and toInt32OrZero(${A('response.status_code')}) < 400 group by name, host, key order by calls desc limit 1000`
  const perDay = await Promise.all(Array.from({ length: Math.min(days, 7) }, (_, d) => api('analytics/endpoints/logs?' + new URLSearchParams({ sql: query, iso_timestamp_start: iso(now - (d + 1) * 864e5), iso_timestamp_end: iso(now - d * 864e5) })))) // one day per question; 7 are kept
  return perDay.flatMap((x) => x.result)
}
async function callers(names, days) {
  const keys = Object.fromEntries((await api('api-keys')).map((k) => [k.prefix, k.name !== 'default' ? `key "${k.name}"` : k.type === 'secret' ? 'our server code' : "the apps' public key, no web page"]))
  const apps = Object.fromEntries(Object.values(APPS).map((a) => [new URL(a.url).host, a.label])), out = {}
  for (const x of await readLog(names, days)) {
    const who = apps[x.host] ?? (x.host || (x.key ? keys[x.key] ?? 'a key that no longer exists' : 'no key')), m = (out[x.name] ??= {})
    m[who] = (m[who] ?? 0) + Number(x.calls)
  }
  return out
}

// ---------- the answer ----------
const MAYBE = ' (maybe: its code does not say which schema)', OURS = /^(check|script) /
export async function whoUses(names, { days = 7 } = {}) {
  const problems = [], code = readCode(problems), [db, apps] = await Promise.all([readDatabase(), readApps()])
  for (const a of apps) if (a.error) problems.push(`${a.label} could not be read (${a.error})`)
  const asked = names.flatMap((q) => {
    const [name, schema] = q.split('.').reverse(), found = db.objs.filter((o) => o.name === name && (!schema || o.schema === schema))
    return found.length ? found : [{ schema: schema ?? 'public', name, fn: !/^v_/.test(name), also: [], missing: true }]
  })
  const log = days ? await callers([...new Set(asked.map((o) => o.name))], days).catch((e) => { problems.push(`the request log could not be read (${e.message})`); return {} }) : {}

  const say = (list, x, where) => [...new Set(list.flatMap((u) => { const r = uses(u.text, x, where); return r ? (u.via ?? [u.unit ?? u.label]).map((w) => w + (r === 'maybe' ? MAYBE : '')) : [] }))]
  const outside = (x) => ({ apps: say(apps, x, 'app'), code: say(code, x, 'code'), cron: db.cron.filter((c) => uses(c.body, x, 'sql')).map((c) => `${c.name} (${c.schedule})`) })
  const answers = asked.map((o) => {
    const me = full(o), mine = outside(o), inside = usersInDatabase(db, o), base = (w) => w.replace(MAYBE, '')
    const have = new Set(Object.values(mine).flat().map(base)), through = new Map(), seen = new Set([me]), queue = [o]
    while (queue.length) for (const [u, kind] of usersInDatabase(db, queue.shift())) {
      if (seen.has(u) || (kind !== 'view' && kind !== 'function')) continue // a foreign key does not pass a change on
      seen.add(u)
      const x = db.objs.find((y) => full(y) === u)
      if (!x) continue
      queue.push(x)
      const far = outside(x)
      for (const w of [...far.apps, ...far.code.filter((c) => !OURS.test(c)), ...far.cron.map((c) => 'cron job ' + c)]) {
        const k = base(w), old = through.get(k)
        if (!have.has(k) && (!old || (old.w !== k && w === k))) through.set(k, { w, u }) // a sure one replaces a maybe
      }
    }
    const runBy = (u) => [...new Set(db.triggers.filter((t) => t.runs === u).map((t) => t.on))].join(', ')
    return {
      object: me, kind: o.missing ? 'DOES NOT EXIST' : o.fn ? 'function' : 'table or view', also: o.also, ...mine,
      inside: [...[...inside].map(([u, kind]) => `${kind} ${u}${runBy(u) ? `, run by a trigger on ${runBy(u)}` : ''}`),
        ...db.triggers.filter((t) => t.runs === me).map((t) => `trigger ${t.name} on ${t.on}`), ...db.triggers.filter((t) => t.on === me).map((t) => `its trigger ${t.name} runs ${t.runs}`),
        ...db.rules.filter((p) => uses(p.body, o, 'sql')).map((p) => `access rule "${p.name}" on ${p.on}`)],
      through: [...through.values()].map(({ w, u }) => `${w}, through ${u}`),
      calls: Object.entries(log[o.name] ?? {}).sort((a, b) => b[1] - a[1]).map(([w, c]) => `${w}: ${c}`),
    }
  })
  return { answers, problems }
}

// the objects a migration creates, changes or drops
export const objectsIn = (text) => [...new Set([...strip(text, 'sql').matchAll(/\b(?:create(?:\s+or\s+replace)?|alter|drop)\s+(?:materialized\s+)?(?:function|procedure|view|table)\s+(?:if\s+(?:not\s+)?exists\s+)?(?:only\s+)?"?(\w+)"?\."?(\w+)"?/gi)].map((m) => `${m[1]}.${m[2]}`.toLowerCase()))].filter((x) => SCHEMAS.includes(x.split('.')[0]))

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const a = process.argv.slice(2), take = (f) => { const i = a.indexOf(f); return i < 0 ? null : a.splice(i, 2)[1] }
  const file = take('--migration'), days = Math.min(7, Number(take('--days') ?? 7)), names = file ? objectsIn(fs.readFileSync(file, 'utf8')) : a
  if (!names.length || names.some((n) => !/^\w+(\.\w+)?$/.test(n))) { console.error(file ? 'That file creates, changes or drops no function, view or table of ours.' : 'Use: node --env-file=.env scripts/who-uses.mjs <schema.name> [more] | --migration <file.sql>'); process.exit(2) }
  const { answers, problems } = await whoUses(names, { days })
  const line = (title, l) => l.length && console.log(`  ${title}${l.length > 15 ? ` (${l.length})` : ''}:\n${l.length > 15 ? '    ' + l.join('; ') : l.map((x) => '    - ' + x).join('\n')}`) // never cut
  for (const x of answers) {
    console.log(`\n${x.object}  (${x.kind})`)
    line('Live apps', x.apps)
    line('Server code', x.code.filter((c) => !OURS.test(c)))
    line('Cron jobs', x.cron)
    line('Inside the database', x.inside)
    line('Feel it without naming it', x.through)
    line(`Really called in the last ${days} days${x.also.length ? ` (the log does not say which schema: ${x.also.join(', ')} counted too)` : ''}`, x.calls)
    line('Our own checks and scripts', x.code.filter((c) => OURS.test(c)))
    if (x.kind === 'DOES NOT EXIST') console.log('  No function, view or table has this name today. Anything listed above still asks for it.')
    else if (![x.apps, x.code, x.cron, x.inside, x.calls].some((l) => l.length)) console.log('  Nobody found. That is not proof that it is safe to drop (see the top of this script).')
  }
  for (const p of problems) console.log(`\n⚠ THIS ANSWER IS INCOMPLETE: ${p}`)
  process.exitCode = problems.length ? 1 : 0
}
