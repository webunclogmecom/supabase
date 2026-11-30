-- ROLLBACK of 2026-11-30_0330_permit_files_236_five_rows.sql (Trello #236).
-- Points the five rows back at their old files and removes ONLY the note line that fix appended. Refuses a row that
-- has moved on since (another path, or no #236 note), so it never undoes a later change.
-- location_label: the gdo-permit-label reader rewrites it from whichever file the row points at, after this runs too.
-- The new files (gdo/GDO-0nnnnn.pdf) stay in storage; nothing is deleted.

do $rb$
declare
  r record;
  n int;
begin
  for r in
    select * from (values
      (27::bigint,  'gdo/GDO-02560.pdf', 'gdo/GDO-002560.pdf'),
      (85::bigint,  'gdo/GDO-05180.pdf', 'gdo/GDO-005180.pdf'),
      (89::bigint,  'gdo/GDO-11230.pdf', 'gdo/GDO-011230.pdf'),
      (94::bigint,  'gdo/GDO-08682.pdf', 'gdo/GDO-008682.pdf'),
      (147::bigint, 'gdo/GDO-12838.pdf', 'gdo/GDO-012838.pdf')
    ) as t(id, old_path, new_path)
  loop
    update public.gdos g set
      permit_document_path = r.old_path,
      notes = nullif(regexp_replace(g.notes, E'\\n?\\[2026-11-30 Trello #236\\][^\\n]*$', ''), '')
    where g.id = r.id and g.permit_document_path = r.new_path and g.notes like '%[2026-11-30 Trello #236]%';
    get diagnostics n = row_count;
    if n <> 1 then raise exception 'row % has moved on since the fix (path or note); roll it back by hand from the backup', r.id; end if;
  end loop;
end
$rb$;
