// skip_makes_a_new_visit.mjs (Trello #267, 2026-12-30): a visit that was not done is SKIPPED and stays on its day; when it needs a new
// date a second visit is made, and only then the job's next visits move, from the new date (Yannick and Fred, 2026-12-29).
// Runs on 112-YA's job 2295 in one transaction that rolls back, with the push to Jobber off: nothing is saved or sent.
//   node scripts/checks/skip_makes_a_new_visit.mjs            healthy = every line PASS, exit 0
//   CONTROL=1 node scripts/checks/skip_makes_a_new_visit.mjs  the job does not repeat: the two lines about the next visit must FAIL
import fs from 'node:fs'
const PAT = fs.readFileSync(new URL('../../.env', import.meta.url), 'utf8').match(/^SUPABASE_PAT=["']?([^"'\r\n]+)/m)[1]
const r = await fetch('https://api.supabase.com/v1/projects/wbasvhvvismukaqdnouk/database/query', {
  method: 'POST', headers: { Authorization: `Bearer ${PAT}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: `begin; set local lock_timeout = '3s'; set local app.suppress_jobber_push = 'on';
    create temp table o (n serial, name text, ok boolean) on commit drop;
    select set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users where lower(email) = 'fred@ayache.com'), 'email', 'fred@ayache.com', 'role', 'authenticated')::text, true);
    update public.jobs set frequency_days = ${process.env.CONTROL ? 0 : 30} where id = 2295;
    do $d$ declare t date := (now() at time zone 'America/New_York')::date; c bigint; a bigint; b bigint; i jsonb; w jsonb; begin
      select client_id into c from public.jobs where id = 2295;
      a := (public.create_calendar_visit(c, 2295, array[1]::bigint[], t + 5, p_title => '[TEST] check')).id;
      b := (public.create_calendar_visit(c, 2295, array[1]::bigint[], t + 35, p_title => '[TEST] check')).id;
      begin perform ops.skip_calendar_visit(a, 'other', ' ', 'none'); insert into o(name, ok) values ('a skip with no reason is refused', false);
      exception when others then insert into o(name, ok) values ('a skip with no reason is refused', true); end;
      i := ops.skip_calendar_visit(a, 'truck_down', null, 'date', t + 8);
      insert into o(name, ok) select 'the skipped visit stays on its day', visit_status = 'skipped' and visit_date = t + 5 and deleted_at is null and skip_reason_code = 'truck_down' from public.visits where id = a;
      insert into o(name, ok) select 'a new visit is on the new day', count(*) = 1 from public.visits where id = (i #>> '{new_visit,visit_id}')::bigint and id <> a and visit_date = t + 8 and visit_status = 'scheduled' and deleted_at is null;
      insert into o(name, ok) select 'the next visit follows the new date', visit_date = t + 38 from public.visits where id = b;
      begin perform public.unskip_visit(a); insert into o(name, ok) values ('no un-skip while the new visit exists', false);
      exception when others then insert into o(name, ok) values ('no un-skip while the new visit exists', true); end;
      perform ops.undo_skipped_reschedule(a);
      insert into o(name, ok) select 'undo: the new visit is gone, the next one is back, the skip stays',
        (select visit_date = t + 35 from public.visits where id = b) and (select visit_status = 'skipped' from public.visits where id = a) and ops.skip_info(a) ->> 'new_visit' is null;
      w := ops.reschedule_skipped_visit(a);
      insert into o(name, ok) select 'no date yet: it waits in the list and nothing else moves', w #>> '{new_visit,visit_id}' is null
        and exists (select 1 from ops.v_visit_requests q where q.id = (w #>> '{new_visit,request_id}')::bigint and q.from_skipped is not null)
        and (select visit_date = t + 35 from public.visits where id = b);
      perform ops.schedule_visit_request((w #>> '{new_visit,request_id}')::bigint, t + 10);
      insert into o(name, ok) select 'its date is given: the next visit follows it', visit_date = t + 40 from public.visits where id = b;
    end $d$;
    select name, ok from o order by n; rollback;` }),
})
const rows = await r.json()
if (!Array.isArray(rows) || rows.length !== 8) { console.log('FAIL the check did not run:', JSON.stringify(rows).slice(0, 600)); process.exit(1) }
for (const x of rows) console.log(x.ok ? 'PASS' : 'FAIL', x.name)
process.exitCode = rows.every((x) => x.ok) ? 0 : 1
