-- Undo of 2026-12-01_1400_night_chain_foundations.sql (Trello #255 step 3).
-- Safe only while nothing calls these objects: steps 4 and later make jobber-push-visit and the drift run call
-- public.fn_visit_jobber_slot and public.fn_record_schedule_sent. If step 4 has shipped, undo it FIRST (redeploy the
-- previous jobber-push-visit, then its own rollback file), or this file refuses.
-- The sent record holds no business data (it is what we sent to Jobber, re-written on every send); it is dropped with it.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname IN ('public', 'ops', 'derm', 'client', 'hr', 'sync')
               AND p.proname NOT IN ('fn_visit_jobber_slot', 'fn_night_chain', 'fn_record_schedule_sent', 'fn_night_chain_plan', 'fn_visit_shift')
               AND p.prosrc ~ '(fn_visit_jobber_slot|fn_night_chain|fn_record_schedule_sent|fn_night_chain_plan|fn_visit_shift|jobber_schedule_sent)') THEN
    RAISE EXCEPTION 'a function still calls the night chain objects: undo the later steps first';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_depend d JOIN pg_rewrite r ON r.oid = d.objid
             JOIN pg_proc p ON p.oid = d.refobjid
             WHERE p.proname IN ('fn_visit_jobber_slot', 'fn_night_chain', 'fn_night_chain_plan', 'fn_visit_shift')) THEN
    RAISE EXCEPTION 'a view still reads the night chain functions: undo the later steps first';
  END IF;
END
$guard$;
DROP FUNCTION public.fn_visit_jobber_slot(bigint, jsonb);
DROP FUNCTION ops.fn_night_chain(date, bigint, jsonb);
DROP FUNCTION public.fn_record_schedule_sent(text, bigint, timestamptz, timestamptz, boolean, bigint);
DROP TABLE sync.jobber_schedule_sent;
DROP FUNCTION public.fn_night_chain_plan(integer, integer, integer[], integer);
DROP FUNCTION public.fn_visit_shift(date, timestamptz, timestamptz);
DELETE FROM public.app_config WHERE key IN ('night_chain_mode', 'night_chain_from', 'night_guard_from');
COMMIT;
