-- 2026-12-01_1215_intake_link_follows_task.sql
--
-- WHAT (Trello #256, https://trello.com/c/bTfDONN0): a site survey form's link follows its Calendar task. When the task's
--   day is later than the form's end (public.property_intakes.expires_at), the end moves to midnight ET at the end of the
--   day AFTER the task's day. Three new objects, nothing existing edited:
--   1. public.fn_intake_end_for_task_day(date): the one rule for that end (a night survey can run past midnight).
--   2. trigger zz_calendar_task_extends_intake, AFTER INSERT OR UPDATE OF task_date ON ops.calendar_tasks: the task moved.
--   3. trigger aa_intake_link_follows_task, BEFORE INSERT OR UPDATE OF calendar_task_id ON public.property_intakes: a form
--      linked to a task that is already later than its end (the Client App links the form after the task is made).
--   It never shortens a link, and never touches a form that was sent in, cancelled, or has already ended.
--
-- WHY: Fred, 2026-12-01, while making tasks draggable in the Calendar like visits ("yes, create the card and let's work on
--   it"), picked "Allow it, extend the link" for a survey task moved past its form's end. Until today a form's link lasted
--   30 days from its making (column default) and `intake-task-sync` DELETES the task of a form that ended unanswered (Fred,
--   2026-10-13: "treat expired forms like cancelled"), so a survey task moved past that day, by the task drawer already and
--   by a drag from today, would have vanished before its day. 0 open forms are in that state today (measured 12:05 PM ET).
--   In the database, so it covers every writer of the task's day: the drag and the drawer of both Calendars (through
--   save-calendar-task and ops.fn_record_calendar_task), the Client App's Schedule survey, and a move made in Jobber (the
--   task poll copies it).
--
-- READERS of expires_at (all read the column, so all follow): intake-submit (refuses an ended link), client.get_intake_link,
--   client.get_intake, client.list_intake_forms ("Link expires"), client.schedule_property_intake, client.fn_intake_who,
--   ops.portal_my_work, intake-task-sync (deletes the task of an ended form).
-- GUARDS read: public.fn_property_intake_immutable freezes SUBMITTED forms only (expires_at is not among its columns);
--   no CHECK on property_intakes names expires_at.
-- AUDIT (rule 8): no new table. public.property_intakes is audited (audit_property_intakes), so every moved end is a row in
--   audit.logs labelled by the request that moved the task.
-- ROLLBACK: 2026-12-01_1215_intake_link_follows_task_rollback.sql (drops the two triggers and three functions; ends already
--   moved stay moved).

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $pre$
BEGIN
  IF to_regprocedure('public.fn_intake_end_for_task_day(date)') IS NOT NULL
     OR to_regprocedure('ops.fn_calendar_task_extends_intake()') IS NOT NULL
     OR to_regprocedure('public.fn_intake_link_follows_task()') IS NOT NULL THEN
    RAISE EXCEPTION 'already applied: one of the three functions exists';
  END IF;
END $pre$;

-- 1. The end a survey link needs for a task on day p_day: midnight ET that ends the NEXT day.
CREATE FUNCTION public.fn_intake_end_for_task_day(p_day date)
RETURNS timestamptz
LANGUAGE sql IMMUTABLE
SET search_path = ''
AS $f$ select ((p_day + 2)::timestamp at time zone 'America/New_York') $f$;
COMMENT ON FUNCTION public.fn_intake_end_for_task_day(date) IS
  'Trello #256 (2026-12-01): the end of a site survey link whose task is on p_day: midnight ET at the end of the day after it. One rule, used by the two link-follows-task triggers.';

-- 2. The task moved: an open form linked to it ends after its new day.
CREATE FUNCTION ops.fn_calendar_task_extends_intake()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $f$
declare
  v_end timestamptz := public.fn_intake_end_for_task_day(new.task_date);
begin
  update public.property_intakes i
     set expires_at = v_end
   where i.calendar_task_id = new.id
     and i.submitted_at is null
     and i.cancelled_at is null
     and i.expires_at > now()
     and i.expires_at < v_end;
  return null;
end
$f$;
CREATE TRIGGER zz_calendar_task_extends_intake
  AFTER INSERT OR UPDATE OF task_date ON ops.calendar_tasks
  FOR EACH ROW WHEN (new.task_date IS NOT NULL)
  EXECUTE FUNCTION ops.fn_calendar_task_extends_intake();

-- 3. A form linked to a task that is already later than the form's end.
CREATE FUNCTION public.fn_intake_link_follows_task()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $f$
declare
  v_day date;
  v_end timestamptz;
begin
  if new.calendar_task_id is null or new.submitted_at is not null or new.cancelled_at is not null
     or new.expires_at <= now() then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.calendar_task_id is not distinct from old.calendar_task_id then
    return new;
  end if;
  select t.task_date into v_day from ops.calendar_tasks t where t.id = new.calendar_task_id;
  if v_day is null then
    return new;
  end if;
  v_end := public.fn_intake_end_for_task_day(v_day);
  if new.expires_at < v_end then
    new.expires_at := v_end;
  end if;
  return new;
end
$f$;
CREATE TRIGGER aa_intake_link_follows_task
  BEFORE INSERT OR UPDATE OF calendar_task_id ON public.property_intakes
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_intake_link_follows_task();

-- Trigger functions are never called directly; the date rule is harmless but owner-only too.
REVOKE ALL ON FUNCTION public.fn_intake_end_for_task_day(date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION ops.fn_calendar_task_extends_intake() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_intake_link_follows_task() FROM PUBLIC, anon, authenticated, service_role;

-- VERIFY (catalog only: the behaviour is proven by the rolled-back rehearsal beside this file).
DO $verify$
DECLARE r record;
BEGIN
  IF public.fn_intake_end_for_task_day('2026-12-01') <> '2026-12-03 05:00:00+00'::timestamptz THEN
    RAISE EXCEPTION 'VERIFY: end for Dec 1 is %, want Dec 3 00:00 ET (EST)', public.fn_intake_end_for_task_day('2026-12-01');
  END IF;
  IF public.fn_intake_end_for_task_day('2026-07-01') <> '2026-07-03 04:00:00+00'::timestamptz THEN
    RAISE EXCEPTION 'VERIFY: end for Jul 1 is %, want Jul 3 00:00 ET (EDT)', public.fn_intake_end_for_task_day('2026-07-01');
  END IF;
  FOR r IN SELECT p.oid::regprocedure AS f, p.prosecdef, p.proconfig
             FROM pg_proc p
            WHERE p.oid IN ('ops.fn_calendar_task_extends_intake()'::regprocedure,
                            'public.fn_intake_link_follows_task()'::regprocedure) LOOP
    IF NOT r.prosecdef OR r.proconfig IS DISTINCT FROM ARRAY['search_path=""'] THEN
      RAISE EXCEPTION 'VERIFY: % must be SECURITY DEFINER with an empty search_path (%)', r.f, r.proconfig;
    END IF;
    IF has_function_privilege('authenticated', r.f, 'EXECUTE') OR has_function_privilege('anon', r.f, 'EXECUTE') THEN
      RAISE EXCEPTION 'VERIFY: % is executable by a browser role', r.f;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname IN ('zz_calendar_task_extends_intake', 'aa_intake_link_follows_task')) <> 2 THEN
    RAISE EXCEPTION 'VERIFY: both triggers must exist';
  END IF;
  IF EXISTS (SELECT 1 FROM public.property_intakes i JOIN ops.calendar_tasks t ON t.id = i.calendar_task_id
              WHERE i.submitted_at IS NULL AND i.cancelled_at IS NULL AND i.expires_at > now()
                AND t.task_date IS NOT NULL AND i.expires_at < public.fn_intake_end_for_task_day(t.task_date)) THEN
    RAISE NOTICE 'open forms ending before their task: they move at the task''s next change (0 on Dec 1)';
  END IF;
END $verify$;

COMMIT;
