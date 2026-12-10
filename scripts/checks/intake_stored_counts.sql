-- A form's blanks are counted once, when it is written (property_intakes.missing_keys, applicable_count: generated columns, Trello #278 stage 6).
-- After a change of public.fn_intake_missing, fn_intake_required, fn_intake_applicable or fn_intake_answered the old rows keep the old counts: run this.
-- Expect 0. If not: update public.property_intakes set form_snapshot = form_snapshot where id in (...);  which counts them again.
select count(*) as wrong, array_agg(i.id) as forms
  from public.property_intakes i
 where i.missing_keys is distinct from public.fn_intake_missing(i.form_snapshot, i.requested, i.answers)
    or i.applicable_count is distinct from public.fn_intake_asked_count(i.form_snapshot, i.requested, i.answers);
