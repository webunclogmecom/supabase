-- Rollback of 2026-12-02_2000_db_upkeep_pgaudit_idle_tx_cron_trim: the values measured just before it.
-- Rows already trimmed from cron.job_run_details do not come back (pg_cron's run history, not business data).
begin;
alter role authenticator set pgaudit.log = 'ddl, role, function, write';
alter role authenticator reset pgaudit.log_statement_once;
alter role service_role set pgaudit.log = 'ddl, role, function, write, misc';
alter role service_role reset pgaudit.log_statement_once;
alter database postgres reset idle_in_transaction_session_timeout;
select cron.unschedule('cron-history-trim');
commit;
