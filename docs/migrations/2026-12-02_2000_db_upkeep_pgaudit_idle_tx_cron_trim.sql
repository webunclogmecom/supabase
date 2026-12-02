-- 2026-12-02_2000_db_upkeep_pgaudit_idle_tx_cron_trim
-- Fred, on mockups/2026-12-02-supabase-check.html (version 4): "A1 B1 C1 D1 E1 F1 G1 H1, all defaults".
-- Row: docs/decisions-to-build.md section 2, "Supabase setup after the 2026-12-02 crash".
-- Evidence (7 days of logs, 2026-11-26 to 12-02): the pgaudit FUNCTION class wrote 1,109,062 lines / 566 MB of the
-- Postgres log in 24 hours (96%): one line per helper function call, each with the whole query text, even once per row
-- inside a view (top on Dec 1: derm._img_etag 311,948 lines, ops.fn_visit_pump_kinds 157,360, public.fn_request_gate
-- 99,456). Nobody reads them; row history is in audit.logs (ADR 010 layer 2), and writes, DDL and role changes stay
-- logged here. cron.job_run_details held 552,933 rows (156 MB) since 2026-05-17, never trimmed.
--
-- 1. C1, pgaudit: authenticator (the login PostgREST uses; its settings cover every API request) logs ddl, role,
--    write (was ddl, role, function, write). service_role keeps misc: ddl, role, write, misc (was + function).
--    log_statement_once on for both: a statement's text is written once, not again for each sub-statement.
--    Takes effect as PostgREST recycles its connections (db_pool_max_lifetime 1800 s): within about 30 minutes,
--    no restart. Undo: the rollback file beside this one.
-- 2. Default "idle-tx": a session left idle INSIDE a transaction for 5 minutes is closed by the database
--    (was never). It cannot end a running statement, a pg_dump, or an idle session outside a transaction.
-- 3. F1, retention: cron job `cron-history-trim`, at minute 47 of every hour, deletes at most 50,000
--    cron.job_run_details rows per run: succeeded runs older than 14 days, any run older than 90 days. The backlog
--    (about 470,000 rows) clears in about 10 runs, in batches so it never makes a burst (the server fell over today
--    under a burst). cron.job_run_details is pg_cron's own run history, not business data (rule 6 is about business
--    data); Fred picked F1.
-- Audit opt-in/out (rule 8): no table is created; cron.job_run_details is not audited and stays so.
-- Not touched: every #255 object Supabase 2 holds tonight. The schedule records are rewritten by
-- `node scripts/checks/timed-jobs-inventory.mjs --write` in the same commit.

begin;
set local lock_timeout = '3s';

alter role authenticator set pgaudit.log = 'ddl, role, write';
alter role authenticator set pgaudit.log_statement_once = 'on';
alter role service_role set pgaudit.log = 'ddl, role, write, misc';
alter role service_role set pgaudit.log_statement_once = 'on';

alter database postgres set idle_in_transaction_session_timeout = '5min';

select cron.schedule('cron-history-trim', '47 * * * *', $job$
  delete from cron.job_run_details
   where runid in (
     select runid from cron.job_run_details
      where end_time < now() - interval '14 days'
        and (status = 'succeeded' or end_time < now() - interval '90 days')
      order by runid
      limit 50000)
$job$);

do $verify$
declare
  v_auth text[]; v_svc text[]; v_db text[]; v_job int;
begin
  select s.setconfig into v_auth from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
   where r.rolname = 'authenticator' and s.setdatabase = 0;
  select s.setconfig into v_svc from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
   where r.rolname = 'service_role' and s.setdatabase = 0;
  select s.setconfig into v_db from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase
   where d.datname = 'postgres' and s.setrole = 0;
  if not ('pgaudit.log=ddl, role, write' = any(v_auth)) then raise exception 'VERIFY authenticator pgaudit.log: %', v_auth; end if;
  if not ('pgaudit.log_statement_once=on' = any(v_auth)) then raise exception 'VERIFY authenticator statement_once: %', v_auth; end if;
  if not ('pgaudit.log=ddl, role, write, misc' = any(v_svc)) then raise exception 'VERIFY service_role pgaudit.log: %', v_svc; end if;
  if not ('pgrst.db_pre_request=public.fn_request_gate' = any(v_auth)) then raise exception 'VERIFY the request gate setting was lost: %', v_auth; end if;
  if not ('idle_in_transaction_session_timeout=5min' = any(v_db)) then raise exception 'VERIFY idle tx: %', v_db; end if;
  select count(*) into v_job from cron.job where jobname = 'cron-history-trim' and active and schedule = '47 * * * *';
  if v_job <> 1 then raise exception 'VERIFY cron job: %', v_job; end if;
end
$verify$;

commit;
