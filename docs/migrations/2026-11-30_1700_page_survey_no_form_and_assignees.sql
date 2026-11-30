-- 2026-11-30_1700_page_survey_no_form_and_assignees.sql
--
-- WHAT (Trello #244 part B): two anchored edits of LIVE bodies (pg_get_functiondef, md5 pinned), never retyped.
--   1. public.fn_page_content_problem: each `survey_no` entry may also carry `intake_id`, the form the No was given
--      against (a positive whole number or null), and that form must be a submitted form of THIS site.
--   2. client.get_page_builder_forms: each form also returns `assigned_to`, the names of the people its Calendar task
--      is assigned to (the join of client.fn_intake_assigned_to_me, the ONE assignment rule; [] when it has no task).
--
-- WHY: Fred picked part B on 2026-11-30 ("go with the defaults but for pick O go with O3"). Default "trail", from the
--   huddle of Nov 23 (Yan: "I want to know in 3 months ... we look and we see the trail"; Fred: "So for now it's going to
--   be just on the database"): each No keeps which form it answers, so who filled it (the typed name and the Calendar task's
--   assignee) and when can be read later. Until today a No kept only the form's value and the reason. Only the form id is
--   stored: the person and the date depend on the form and are read from it (rule 2).
--   Not enforced here on purpose: R1 (a reason required on every No) and N1 (every answer decided before Submit). The old
--   Picture Planner keeps its Nov 23 version (an optional reason) and submits through the same validator, so both rules
--   live in the Ops Portal's Page Builder.
--
-- READERS: fn_page_content_problem has one caller, client.submit_property_page (measured today). get_page_builder_forms is
--   read by the Page Builder (old Planner and portal); a new key is ignored by a reader that does not know it.
-- AUDIT (rule 8): no table changes.
-- ROLLBACK: 2026-11-30_1700_page_survey_no_form_and_assignees_rollback.sql (md5-guarded on the new bodies). A page saved
--   WITH intake_id would be refused at its next Submit after a rollback until the key is removed.

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $mig$
DECLARE
  d_prob text := pg_get_functiondef('public.fn_page_content_problem(bigint,jsonb)'::regprocedure);
  d_frm  text := pg_get_functiondef('client.get_page_builder_forms(bigint)'::regprocedure);
  a1 text := $a$or exists (select 1 from jsonb_object_keys(val) kk where kk not in ('form','note'))$a$;
  b1 text := $a$or exists (select 1 from jsonb_object_keys(val) kk where kk not in ('form','note','intake_id'))
                   -- Trello #244 part B (2026-11-30): the form the No was given against, a positive whole number or null.
                   or coalesce(jsonb_typeof(val -> 'intake_id'), 'null') not in ('number','null')
                   or (jsonb_typeof(val -> 'intake_id') = 'number' and (val ->> 'intake_id') !~ '^[1-9][0-9]{0,17}$')$a$;
  a2 text := $a$      return 'Each answer not taken from the form keeps the form''s value and a reason of 500 characters at most.';
    end if;
  end if;$a$;
  b2 text := $a$      return 'Each answer not taken from the form keeps the form''s value and a reason of 500 characters at most.';
    end if;
    -- Trello #244 part B: the form a No names is a submitted form of THIS site (the shapes above already passed).
    if exists (select 1 from jsonb_each(p -> 'survey_no') e(k, val)
                where jsonb_typeof(val -> 'intake_id') = 'number'
                  and not exists (select 1 from public.property_intakes i
                                   where i.id = (val ->> 'intake_id')::bigint
                                     and i.property_id = p_property_id
                                     and i.submitted_at is not null)) then
      return 'An answer not taken names a form of another site. Reload the Page Builder and try again.';
    end if;
  end if;$a$;
  a3 text := $a$             'photos',           ph.photos)$a$;
  b3 text := $a$             'photos',           ph.photos,
             -- Trello #244 part B: who the form's Calendar task is assigned to (client.fn_intake_assigned_to_me's join).
             'assigned_to',      asg.names)$a$;
  a4 text := $a$      ) ph
     where s.property_id = p_property_id$a$;
  b4 text := $a$      ) ph
      cross join lateral (
        select coalesce(jsonb_agg(e.full_name order by e.full_name), '[]'::jsonb) as names
          from ops.calendar_task_assignees ta
          join public.employees e on e.id = ta.employee_id
         where ta.task_id = i.calendar_task_id
      ) asg
     where s.property_id = p_property_id$a$;
  some_intake bigint; some_prop bigint;
  n int;
BEGIN
  IF md5(d_prob) <> '8c6dfcfcf232c801b1d086a895270a76' THEN RAISE EXCEPTION 'fn_page_content_problem changed since this file was written: re-copy'; END IF;
  IF md5(d_frm)  <> 'd12b8a55532b550592f8b0f4266f071a' THEN RAISE EXCEPTION 'get_page_builder_forms changed since this file was written: re-copy'; END IF;
  -- control: the OLD validator refuses an intake_id (so the VERIFY below can tell the edit worked)
  SELECT i.id, i.property_id INTO some_intake, some_prop FROM public.property_intakes i WHERE i.submitted_at IS NOT NULL ORDER BY i.id DESC LIMIT 1;
  IF public.fn_page_content_problem(some_prop, jsonb_build_object('v',1,'facts','{}'::jsonb,'photos','[]'::jsonb,
       'survey_no', jsonb_build_object('cleanouts', jsonb_build_object('form',3,'note','x','intake_id',some_intake)))) IS NULL THEN
    RAISE EXCEPTION 'CONTROL: the old validator should refuse intake_id';
  END IF;
  n := (length(d_prob) - length(replace(d_prob, a1, ''))) / length(a1); IF n <> 1 THEN RAISE EXCEPTION 'anchor 1 found % times', n; END IF;
  n := (length(d_prob) - length(replace(d_prob, a2, ''))) / length(a2); IF n <> 1 THEN RAISE EXCEPTION 'anchor 2 found % times', n; END IF;
  n := (length(d_frm)  - length(replace(d_frm,  a3, ''))) / length(a3); IF n <> 1 THEN RAISE EXCEPTION 'anchor 3 found % times', n; END IF;
  n := (length(d_frm)  - length(replace(d_frm,  a4, ''))) / length(a4); IF n <> 1 THEN RAISE EXCEPTION 'anchor 4 found % times', n; END IF;
  EXECUTE replace(replace(d_prob, a1, b1), a2, b2);
  EXECUTE replace(replace(d_frm, a3, b3), a4, b4);
  -- nothing else moved: undoing the anchored edits on the NEW live bodies gives the old bodies exactly
  IF md5(replace(replace(pg_get_functiondef('public.fn_page_content_problem(bigint,jsonb)'::regprocedure), b2, a2), b1, a1)) <> '8c6dfcfcf232c801b1d086a895270a76' THEN
    RAISE EXCEPTION 'VERIFY: fn_page_content_problem differs by more than the two edits';
  END IF;
  IF md5(replace(replace(pg_get_functiondef('client.get_page_builder_forms(bigint)'::regprocedure), b4, a4), b3, a3)) <> 'd12b8a55532b550592f8b0f4266f071a' THEN
    RAISE EXCEPTION 'VERIFY: get_page_builder_forms differs by more than the two edits';
  END IF;
END
$mig$;

-- VERIFY
DO $verify$
DECLARE
  d_prob text := pg_get_functiondef('public.fn_page_content_problem(bigint,jsonb)'::regprocedure);
  d_frm  text := pg_get_functiondef('client.get_page_builder_forms(bigint)'::regprocedure);
  base jsonb := '{"v":1,"facts":{},"photos":[]}';
  bad text := 'Each answer not taken from the form keeps the form''s value and a reason of 500 characters at most.';
  other text := 'An answer not taken names a form of another site. Reload the Page Builder and try again.';
  own_intake bigint; own_prop bigint; foreign_intake bigint; waiting_intake bigint;
  r text;
  sn jsonb;
BEGIN
  SELECT i.id, i.property_id INTO own_intake, own_prop FROM public.property_intakes i WHERE i.submitted_at IS NOT NULL ORDER BY i.id DESC LIMIT 1;
  SELECT i.id INTO foreign_intake FROM public.property_intakes i WHERE i.submitted_at IS NOT NULL AND i.property_id <> own_prop ORDER BY i.id DESC LIMIT 1;
  SELECT i.id INTO waiting_intake FROM public.property_intakes i WHERE i.submitted_at IS NULL AND i.property_id = own_prop ORDER BY i.id DESC LIMIT 1;
  IF own_intake IS NULL OR foreign_intake IS NULL THEN RAISE EXCEPTION 'VERIFY: no fixture forms'; END IF;
  sn := jsonb_build_object('cleanouts', jsonb_build_object('form',3,'note','Only 2 are ours.','intake_id',own_intake),
                           'gate', jsonb_build_object('form','yes','note',null),
                           'obstacles', jsonb_build_object('form',null,'note','x','intake_id',null));
  r := public.fn_page_content_problem(own_prop, base || jsonb_build_object('survey_no', sn));
  IF r IS NOT NULL THEN RAISE EXCEPTION 'VERIFY: a valid survey_no with intake_id is refused: %', r; END IF;
  IF public.fn_page_content_problem(own_prop, base || jsonb_build_object('survey_no', jsonb_build_object('cleanouts', jsonb_build_object('form',3,'note',null,'intake_id',foreign_intake)))) IS DISTINCT FROM other THEN RAISE EXCEPTION 'VERIFY: another site''s form passed'; END IF;
  IF waiting_intake IS NOT NULL AND public.fn_page_content_problem(own_prop, base || jsonb_build_object('survey_no', jsonb_build_object('cleanouts', jsonb_build_object('form',3,'note',null,'intake_id',waiting_intake)))) IS DISTINCT FROM other THEN RAISE EXCEPTION 'VERIFY: a waiting form passed'; END IF;
  IF public.fn_page_content_problem(own_prop, base || '{"survey_no":{"cleanouts":{"form":3,"note":null,"intake_id":"12"}}}') IS DISTINCT FROM bad THEN RAISE EXCEPTION 'VERIFY: a text intake_id passed'; END IF;
  IF public.fn_page_content_problem(own_prop, base || '{"survey_no":{"cleanouts":{"form":3,"note":null,"intake_id":1.5}}}') IS DISTINCT FROM bad THEN RAISE EXCEPTION 'VERIFY: 1.5 passed'; END IF;
  IF public.fn_page_content_problem(own_prop, base || '{"survey_no":{"cleanouts":{"form":3,"note":null,"intake_id":0}}}') IS DISTINCT FROM bad THEN RAISE EXCEPTION 'VERIFY: 0 passed'; END IF;
  IF public.fn_page_content_problem(own_prop, base || '{"survey_no":{"cleanouts":{"form":3,"note":null,"intake_id":-4}}}') IS DISTINCT FROM bad THEN RAISE EXCEPTION 'VERIFY: -4 passed'; END IF;
  IF public.fn_page_content_problem(own_prop, base || '{"survey_no":{"cleanouts":{"form":3,"note":null,"x":1}}}') IS DISTINCT FROM bad THEN RAISE EXCEPTION 'VERIFY: an extra field passed'; END IF;
  -- the Nov 23 shape (no intake_id) still passes, so the old Picture Planner keeps working
  IF public.fn_page_content_problem(own_prop, base || '{"survey_no":{"cleanouts":{"form":3,"note":"Only 2 are ours."},"gate":{"form":"yes","note":null}}}') IS NOT NULL THEN RAISE EXCEPTION 'VERIFY: the Nov 23 shape is refused'; END IF;
  IF public.fn_page_content_problem(own_prop, base || '{"other":1}') IS DISTINCT FROM 'The page could not be read. Reload the Page Builder and try again.' THEN RAISE EXCEPTION 'VERIFY: an unknown key now passes'; END IF;
  IF position('''form'',''note'',''intake_id''' in d_prob) = 0 OR position(other in d_prob) = 0 OR position('asg.names' in d_frm) = 0 THEN
    RAISE EXCEPTION 'VERIFY: an edit is missing';
  END IF;
END
$verify$;

COMMIT;
