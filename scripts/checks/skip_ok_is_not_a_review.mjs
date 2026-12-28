// skip_ok_is_not_a_review.mjs (Trello #267, 2026-12-28): "Skip is OK" in Reviews is never a review. A visit un-skipped and then
// done still waits in To review, one skipped again asks again, and the list holds every skipped visit, closed jobs included.
// Runs on 112-YA's visit 9080 in one transaction that rolls back, with the push to Jobber off: nothing is saved or sent.
//   node scripts/checks/skip_ok_is_not_a_review.mjs            healthy = every line PASS, exit 0
//   CONTROL=1 node scripts/checks/skip_ok_is_not_a_review.mjs  the OK saved as an approval: the second line must FAIL
import fs from 'node:fs'
const PAT = fs.readFileSync(new URL('../../.env', import.meta.url), 'utf8').match(/^SUPABASE_PAT=["']?([^"'\r\n]+)/m)[1]
const V = 9080
const r = await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', {
  method: 'POST', headers: { Authorization: `Bearer ${PAT}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: `begin; set local lock_timeout = '3s'; set local app.suppress_jobber_push = 'on';
    select set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users where lower(email) = 'fred@ayache.com'),
      'email', 'fred@ayache.com', 'role', 'authenticated')::text, true);
    create temp table o (n int, name text, ok boolean) on commit drop;
    update public.visits set visit_status = 'skipped', skip_reason = 'check' where id = ${V} and visit_status <> 'skipped';
    insert into o select 0, 'the list holds every skipped visit, closed jobs included',
      (select count(*) from public.get_skipped_visits()) = (select count(*) from public.visits v where v.visit_status = 'skipped' and v.deleted_at is null
        and not exists (select 1 from public.v_non_customer_clients d where d.client_id = v.client_id and d.client_code <> '112-YA'));
    select public.save_skip_check(${V}, true, 'check');
    ${process.env.CONTROL ? `update public.visit_reviews set review_status = 'approved' where visit_id = ${V};` : ''}
    insert into o select 1, 'Skip is OK is saved with who', checked_by is not null from public.get_skipped_visits() where visit_id = ${V};
    update public.visits set visit_status = 'scheduled', skip_reason = null where id = ${V};
    update public.visits set visit_status = 'completed', completed_at = now() where id = ${V};
    insert into o select 2, 'un-skipped and done: still to review', review_status = 'pending' from public.visits_with_review where id = ${V};
    update public.visits set visit_status = 'scheduled', completed_at = null where id = ${V};
    update public.visit_reviews set skip_checked_at = now() - interval '1 hour' where visit_id = ${V};
    update public.visits set visit_status = 'skipped', skip_reason = 'check' where id = ${V};
    insert into o select 3, 'skipped again: asks again', checked_at is null from public.get_skipped_visits() where visit_id = ${V};
    select name, ok from o order by n; rollback;` }),
})
const rows = await r.json()
if (!Array.isArray(rows) || rows.length !== 4) { console.log('FAIL the check did not run:', JSON.stringify(rows).slice(0, 300)); process.exit(1) }
for (const x of rows) console.log(x.ok ? 'PASS' : 'FAIL', x.name)
process.exitCode = rows.every((x) => x.ok) ? 0 : 1
