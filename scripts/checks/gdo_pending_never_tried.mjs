// gdo_pending_never_tried.mjs: derm.fn_gdo_pending() names the GDO Online Reports the bot never tried (Trello #266,
// migration 2026-12-03_1400_gdo_pending_never_tried). Read only.
// Run: node scripts/checks/gdo_pending_never_tried.mjs   (reads SUPABASE_PAT from .env, never prints it)
//
// Why: when the county's Cloudflare check times the bot out, its breaker stops each run after 3 timeouts and the rest
// of the queue never gets an attempt row. The old rule listed only error rows, so 6 permits waited days with no
// screen naming them. Check 2 reads the bot's leases, a source the function never reads: on 2026-12-03 the old body
// failed it with 6 permits missing (the rehearsal), the new body passed. On a day with no stuck permit it has nothing
// to test, and it says so instead of passing quietly.
import { readFileSync } from "node:fs";

const env = Object.fromEntries(readFileSync(new URL("../../.env", import.meta.url), "utf8").split(/\r?\n/)
  .filter(l => /^[A-Z_]+=/.test(l)).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^"|"$/g, "")]));
const q = async (sql) => {
  const r = await fetch("https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query",
    { method: "POST", headers: { Authorization: `Bearer ${env.SUPABASE_PAT}`, "Content-Type": "application/json" }, body: JSON.stringify({ query: sql }) });
  if (!r.ok) { console.error(`query failed: HTTP ${r.status} ${(await r.text()).slice(0, 300)}`); process.exit(2); }
  return r.json();
};

const [row] = await q(`
with expected as (   -- permits the queue served (a lease), never attempted, manifest linked over a day, still queued
  select distinct l.visit_id, l.gdo_id
    from public.derm_portal_leases l
    join public.v_derm_portal_fields f on f.visit_id = l.visit_id and f.gdo_id = l.gdo_id
   where f.linked_at < now() - interval '24 hours'
     and not exists (select 1 from public.derm_portal_submissions s
                      where s.visit_id = l.visit_id and not s.dry_run and (s.gdo_id is null or s.gdo_id = l.gdo_id))),
pending as (select * from derm.fn_gdo_pending()),
old_rule as (
  select e.id from public.derm_portal_submissions e
   where e.status like 'ERROR%' and not e.dry_run and e.attempted_at >= now() - interval '30 days'
     and not exists (select 1 from public.derm_portal_submissions s
                      where s.manifest_id = e.manifest_id and not s.dry_run
                        and (s.status = 'SUCCESS' or s.portal_confirmation is not null)
                        and s.attempted_at > e.attempted_at
                        and (s.gdo_id = e.gdo_id or (e.gdo_id is null and s.visit_id = e.visit_id))))
select (select count(*) from public.derm_portal_leases) leases,
       (select count(*) from expected) expected,
       (select string_agg(x.visit_id||':'||x.gdo_id, ' ') from expected x
         where not exists (select 1 from pending p where p.visit_id = x.visit_id and p.gdo_id = x.gdo_id)) missing,
       (select count(*) from pending p where p.attempted_at is null) never_tried,
       (select string_agg(p.visit_id||':'||p.gdo_id, ' ') from pending p where p.attempted_at is null
          and exists (select 1 from public.derm_portal_submissions s where s.visit_id = p.visit_id and not s.dry_run
                       and (s.gdo_id is null or s.gdo_id = p.gdo_id))) tried_but_listed,
       (select count(*) from pending p where p.attempted_at is not null) error_rows,
       (select count(*) from old_rule) old_rule_rows`);

const checks = [
  [`control: the lease table is read (${row.leases} lease rows)`, Number(row.leases) > 0],
  [`every never-tried permit the bot was served is listed (${row.expected} expected${Number(row.expected) ? "" : ": none today, nothing to test"})`, !row.missing],
  [`no listed never-tried permit has an attempt (${row.never_tried} never-tried rows)`, !row.tried_but_listed],
  [`the error rows are the bot's digest rule exactly (${row.error_rows} = ${row.old_rule_rows})`, Number(row.error_rows) === Number(row.old_rule_rows)],
];
let bad = 0;
for (const [name, ok] of checks) { console.log(`${ok ? "ok  " : "FAIL"}  ${name}`); if (!ok) bad++; }
if (row.missing) console.log(`      missing (visit:permit): ${row.missing}`);
if (row.tried_but_listed) console.log(`      listed but tried (visit:permit): ${row.tried_but_listed}`);
process.exit(bad ? 1 : 0);
