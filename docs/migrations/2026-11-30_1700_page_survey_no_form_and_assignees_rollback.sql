-- ROLLBACK of 2026-11-30_1700_page_survey_no_form_and_assignees.sql
-- Undoes the two anchored edits on the live bodies; refuses unless the result is byte-for-byte the body that migration
-- replaced (md5 of the old bodies), so it can never undo a later change by mistake.
-- A page saved WITH survey_no.<key>.intake_id is refused at its next Submit after this, until the key is removed.

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $rb$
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
  o_prob text; o_frm text;
BEGIN
  o_prob := replace(replace(d_prob, b2, a2), b1, a1);
  o_frm  := replace(replace(d_frm, b4, a4), b3, a3);
  IF md5(o_prob) <> '8c6dfcfcf232c801b1d086a895270a76' THEN RAISE EXCEPTION 'fn_page_content_problem is not the 2026-11-30_1700 body: not rolled back'; END IF;
  IF md5(o_frm)  <> 'd12b8a55532b550592f8b0f4266f071a' THEN RAISE EXCEPTION 'get_page_builder_forms is not the 2026-11-30_1700 body: not rolled back'; END IF;
  EXECUTE o_prob;
  EXECUTE o_frm;
  IF md5(pg_get_functiondef('public.fn_page_content_problem(bigint,jsonb)'::regprocedure)) <> '8c6dfcfcf232c801b1d086a895270a76'
     OR md5(pg_get_functiondef('client.get_page_builder_forms(bigint)'::regprocedure)) <> 'd12b8a55532b550592f8b0f4266f071a' THEN
    RAISE EXCEPTION 'VERIFY: the old bodies did not come back exactly';
  END IF;
END
$rb$;

COMMIT;
