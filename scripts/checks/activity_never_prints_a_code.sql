-- Standing check: a location's Activity never writes a lock box code (Fred, 2026-12-13, database review default "code": "A changed
-- code reads "Lock box code changed", never the code."). Migration 2026-12-14_0600_property_activity_lock_box_words (vault).
-- Run as owner (the Management API), as ONE request inside BEGIN ... ROLLBACK, like client_page_reads.sql: it reads only, signs in
-- as an active office person (client.get_property_activity is for staff), and RAISES on a failure. No code is ever printed here.
-- The apps' own list of what a version changed (page-diff.ts in the Ops Portal and the old Picture Planner) has its unit tests.
begin;
set transaction read only;
do $check$
declare n_acc int; n_seen int; n_leak int;
begin
  perform set_config('request.jwt.claims', (
    select json_build_object('sub', u.id::text, 'email', u.email, 'role', 'authenticated')::text
      from public.employees e join auth.users u on lower(btrim(u.email)) = lower(btrim(e.email))
     where e.status = 'ACTIVE' and e.access_level = 'office' and u.email_confirmed_at is not null
     order by e.id limit 1), true);
  with acc as (
    select property_id, old_value #>> '{}' as o, new_value #>> '{}' as n
      from public.property_intake_accepts where question_key = 'access_entry.lock_box_code'
  ), lines as (
    select p.property_id, e.v ->> 'text' as t
      from (select distinct property_id from acc) p, jsonb_array_elements(client.get_property_activity(p.property_id)) e(v)
  )
  select (select count(*) from acc),
         (select count(*) from lines where t like '%: Lock box code changed%'),
         (select count(*) from lines l join acc a using (property_id)
           where (length(a.n) >= 3 and position(a.n in l.t) > 0) or (length(a.o) >= 3 and position(a.o in l.t) > 0))
    into n_acc, n_seen, n_leak;
  -- control: there is a lock box answer to test, and its line is seen in the new words
  if n_acc = 0 then raise exception 'CONTROL FAILED: no accepted lock box answer on record to test'; end if;
  if n_seen < n_acc then raise exception 'CONTROL FAILED: % lock box answers, % lines read "Lock box code changed"', n_acc, n_seen; end if;
  if n_leak > 0 then raise exception 'CODE PRINTED: % Activity lines carry a lock box code', n_leak; end if;
  raise notice 'ok: % lock box answers, each line reads "Lock box code changed", 0 lines carry a code', n_acc;
end $check$;
rollback;
