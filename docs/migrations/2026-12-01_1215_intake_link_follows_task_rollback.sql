-- 2026-12-01_1215_intake_link_follows_task_rollback.sql
-- Undoes 2026-12-01_1215_intake_link_follows_task.sql: drops the two triggers and the three functions. A form end the
-- triggers already moved stays where it is (each move is a row in audit.logs, table property_intakes, old_row.expires_at).
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP TRIGGER IF EXISTS zz_calendar_task_extends_intake ON ops.calendar_tasks;
DROP TRIGGER IF EXISTS aa_intake_link_follows_task ON public.property_intakes;
DROP FUNCTION IF EXISTS ops.fn_calendar_task_extends_intake();
DROP FUNCTION IF EXISTS public.fn_intake_link_follows_task();
DROP FUNCTION IF EXISTS public.fn_intake_end_for_task_day(date);
DO $v$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname IN ('zz_calendar_task_extends_intake', 'aa_intake_link_follows_task'))
     OR to_regprocedure('public.fn_intake_end_for_task_day(date)') IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFY: rollback left an object behind';
  END IF;
END $v$;
COMMIT;
