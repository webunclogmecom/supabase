// gdo_pending_never_tried.mjs: derm.fn_gdo_pending() names the GDO Online Reports the bot never tried, and Fred's
// health run names every waiting visit (Trello #266,
// migrations 2026-12-03_1400_gdo_pending_never_tried and 2026-12-07_1200_health_names_waiting_gdo_reports). Read only.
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
old_rule as (   -- since 2026-12-07_1430 any filing on the manifest + permit settles an error, whatever its date
  select e.id from public.derm_portal_submissions e
   where e.status like 'ERROR%' and not e.dry_run and e.attempted_at >= now() - interval '30 days'
     and not exists (select 1 from public.derm_portal_submissions s
                      where s.manifest_id = e.manifest_id and not s.dry_run
                        and (s.status = 'SUCCESS' or s.portal_confirmation is not null)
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

// Step 2 (2026-12-07_1200): Fred's health run names every waiting visit. Run the logger inside a savepoint that is always
// rolled back (nothing is kept), then compare its gdo_report_waiting items with the rule's visits. The DO block always
// ends in an exception, so the answer is read from the error text.
const hr = await fetch("https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query",
  { method: "POST", headers: { Authorization: `Bearer ${env.SUPABASE_PAT}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: `do $c$ declare v jsonb; n_items int; n_visits int; begin
  begin
    perform public.log_rpa_derm_health();
    select s.details into v from public.sync_log s where s.sync_source = 'rpa-derm-health' order by s.id desc limit 1;
    raise exception using errcode = 'P0099', message = v::text;
  exception when sqlstate 'P0099' then v := sqlerrm::jsonb;
  end;
  select count(*) into n_items from jsonb_array_elements(v -> 'reasons') e where e ->> 'kind' = 'gdo_report_waiting';
  select count(distinct visit_id) into n_visits from derm.fn_gdo_pending();
  raise exception 'HEALTH % %', n_items, n_visits;
end $c$` }) });
const hm = (await hr.text()).match(/HEALTH (\d+) (\d+)/);

const checks = [
  [`the health run names every waiting visit (${hm ? `${hm[1]} items, ${hm[2]} visits` : "could not run"})`, !!hm && hm[1] === hm[2]],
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
