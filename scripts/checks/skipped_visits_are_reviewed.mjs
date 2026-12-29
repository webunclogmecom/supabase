// skipped_visits_are_reviewed.mjs (Trello #267, 2026-12-28): Reviews treats a skipped or cancelled visit like any other (Fred: "the
// skipped should go as any other visit at the Admin review, is just the status changed"). Reviewed and then un-skipped, it goes back
// to pending, or it would be done later and never reviewed; that works for a person with no Reviews access too.
// Runs on 112-YA's visit 9080 in one transaction that rolls back, with the push to Jobber off: nothing is saved or sent.
//   node scripts/checks/skipped_visits_are_reviewed.mjs            healthy = every line PASS, exit 0
//   CONTROL=1 node scripts/checks/skipped_visits_are_reviewed.mjs  the trigger does nothing: the lines "back to pending" must FAIL
import fs from 'node:fs'
const PAT = fs.readFileSync(new URL('../../.env', import.meta.url), 'utf8').match(/^SUPABASE_PAT=["']?([^"'\r\n]+)/m)[1]
const V = 9080
const as = (email) => `select set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users where lower(email) = lower('${email}')), 'email', '${email}', 'role', 'authenticated')::text, true);`
const review = `insert into public.visit_reviews (visit_id, review_status, bonus_status, bonus_denial_note, reviewed_at) values (${V}, 'approved', 'denied', 'check', now())
      on conflict (visit_id) do update set review_status = 'approved', bonus_status = 'denied', bonus_denial_note = 'check', reviewed_at = now();`
const r = await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', {
  method: 'POST', headers: { Authorization: `Bearer ${PAT}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: `begin; set local lock_timeout = '3s'; set local app.suppress_jobber_push = 'on';
    create temp table o (n int, name text, ok boolean) on commit drop;
    ${process.env.CONTROL ? 'create or replace function public.fn_review_again_after_skip() returns trigger language plpgsql as $c$ begin return null; end $c$;' : ''}
    ${as('fred@ayache.com')}
    insert into o select 1, 'the read gives every skipped and cancelled visit Reviews holds',
      (select count(*) from public.get_visits_not_done()) = (select count(*) from public.visits_with_review where visit_status in ('skipped', 'cancelled'));
    insert into o select 2, 'the bell counts what the queue shows', (ops.portal_waiting()->>'reviews_pending')::int =
      (select count(*) from public.visits_with_review where visit_status in ('completed', 'skipped', 'cancelled') and in_review_scope and review_status = 'pending'
        and visit_date <= (now() at time zone 'America/New_York')::date);
    update public.visits set visit_status = 'skipped', skip_reason = 'check' where id = ${V} and visit_status <> 'skipped';
    ${review}
    update public.visits set visit_status = 'scheduled', skip_reason = null where id = ${V};
    insert into o select 3, 'un-skipped: its review is back to pending', review_status = 'pending' and bonus_status = 'pending' and reviewed_at is null from public.visit_reviews where visit_id = ${V};
    update public.visits set visit_status = 'cancelled' where id = ${V};
    ${review}
    do $d$ declare e record; begin
      select m.id, u.id as uid, u.email into e from public.employees m join auth.users u on lower(u.email) = lower(m.email) where m.status = 'ACTIVE' and lower(u.email) <> 'fred@ayache.com' order by m.id limit 1;
      insert into hr.access_overrides (employee_id, app, level, set_by_email) values (e.id, 'admin_review', 'none', 'check') on conflict (employee_id, app) do update set level = 'none';
      perform set_config('request.jwt.claims', json_build_object('sub', e.uid, 'email', e.email, 'role', 'authenticated')::text, true);
      begin update public.visit_reviews set quality_flag_note = 'x' where visit_id = ${V}; insert into o values (4, 'no Reviews access: a direct change of a review is refused', false);
      exception when others then insert into o values (4, 'no Reviews access: a direct change of a review is refused', true); end;
      update public.visits set visit_status = 'scheduled' where id = ${V};
    end $d$;
    insert into o select 5, 'cancelled, then back on by that person: pending too', review_status = 'pending' from public.visit_reviews where visit_id = ${V};
    select name, ok from o order by n; rollback;` }),
})
const rows = await r.json()
if (!Array.isArray(rows) || rows.length !== 5) { console.log('FAIL the check did not run:', JSON.stringify(rows).slice(0, 400)); process.exit(1) }
for (const x of rows) console.log(x.ok ? 'PASS' : 'FAIL', x.name)
process.exitCode = rows.every((x) => x.ok) ? 0 : 1
