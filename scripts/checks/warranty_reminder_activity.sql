-- Standing check (Trello #290): a warranty job taken out of "Remind before it ends", and turned back on, shows in the job's
-- Activity (client.get_client_activity, block 12 reminder_entries, migration 2026-12-21_1930_warranty_reminder_activity in the
-- vault). Fred's default of 2026-12-21: "A click in Slack is saved under the person's Slack name; the job's Activity shows it."
-- Run as owner (the Management API), as ONE request: it stages rows on the test client 112-YA's job 766 only, signs in as an
-- active office person, RAISES on a failure, and ends in ROLLBACK, so nothing is kept.
begin;
do $check$
declare v_cid bigint; v_lines text; n int;
begin
  select c.id into v_cid from public.clients c where c.client_code = '112-YA';
  perform set_config('request.jwt.claims', (
    select json_build_object('sub', u.id::text, 'email', u.email, 'role', 'authenticated')::text
      from public.employees e join auth.users u on lower(btrim(u.email)) = lower(btrim(e.email))
     where e.status = 'ACTIVE' and e.access_level = 'office' and u.email_confirmed_at is not null
     order by e.id limit 1), true);
  -- control: before anything is staged, no reminder line (a line from nowhere would be a false pass)
  select count(*) into n from client.get_client_activity(v_cid, true) where key like 'wro:%'
     and key not in (select 'wro:' || o.id || ':' || k from client.warranty_reminder_off o, unnest(array['off','on']) k);
  if n > 0 then raise exception 'CONTROL FAILED: % reminder lines with no record behind them', n; end if;
  insert into client.warranty_reminder_off (job_id, off_at, off_by, off_via, back_on_at, back_on_by)
    values (766, now() - interval '2 hours', 'Slack: Check Person', 'slack', now() - interval '1 hour', (auth.jwt() ->> 'email'));
  insert into client.warranty_reminder_off (job_id, off_by, off_via) values (766, (auth.jwt() ->> 'email'), 'app');
  select string_agg(title || ' / ' || (actor_label like '% (from the Slack post)')::text || ' / ' || area, ' ;; ' order by at, key),
         count(*)
    into v_lines, n
    from client.get_client_activity(v_cid, true)
   where key like 'wro:%' and subject like '#99900535%' and at > now() - interval '3 hours';
  if n <> 3 then raise exception 'MISSING: % of 3 reminder lines on job 766 (%)', n, v_lines; end if;
  if v_lines <> 'Reminder before it ends turned off / true / job ;; Reminder before it ends turned back on / false / job ;; Reminder before it ends turned off / false / job' then
    raise exception 'WRONG LINES: %', v_lines;
  end if;
  raise notice 'ok: the Slack take-out, the turn-back-on and the app take-out each show on job 766, the Slack one as "(from the Slack post)"';
end $check$;
rollback;
