-- 2026-11-30_0330 · Trello #236 (focSCbGP): five GDO permits get their OWN permit file
--
-- Fred, 2026-11-29 ~10 PM ET: "go with #236, fix the 5 clean ones".
--
-- WHAT WAS WRONG. The standing check scripts/checks/gdo_permit_pdf_numbers.mjs (Trello #227) failed on these rows:
-- each stored PDF printed ANOTHER permit's number, so the Field Portal ("Permits & Frequency") showed the client another
-- business's permit, and the DERM sheets used it. Trello #240's check (2026-11-21/22, every county document read)
-- judged all five "our number is right, only the file is wrong":
--   row  27  GDO-002560  file printed GDO-011228
--   row  85  GDO-005180  file printed GDO-003278 (the same file as row 94, byte for byte; INACTIVE row 66 points at it too)
--   row  89  GDO-011230  file printed GDO-016296
--   row  94  GDO-008682  file printed GDO-003278
--   row 147  GDO-012838  file printed GDO-010891
-- The other five failing rows of #236 (091-SB, 176-SOU, 058-SOH, 114-CI, 193-FRK) are NOT touched: they wait on #240's
-- answers (no current county permit, or the county's only copy is a picture).
--
-- WHAT THIS DOES. Before it ran, the county's own 2026 permit for each number (public county documents, read with
-- pdftotext: our number, our address, valid 01-JAN-2026 to 31-DEC-2026) was stored in bucket gdo-permits at
-- gdo/GDO-0nnnnn.pdf, the name parse-gdo-permit gives an upload (never over a file). This points each row at it and
-- appends a dated note. Nothing else: number, status, expiration (2026-12-31) and cleaning days already match the
-- county. The OLD files stay in storage (one is shared). location_label is NOT set here: zz_gdo_permit_label_on_path
-- asks the gdo-permit-label reader, which writes it from the new PDF (the rule, not a hand edit).
-- Rows 89 and 94 carry "DEMOTED" notes, so notes are append-only (client.upsert_gdo_permit's rule): checked below.
--
-- WHY NOT client.upsert_gdo_permit: it needs a signed-in staff token; faking one would label the audit row as a person.
-- This runs through the Management API and is audited as app_source 'sql'.
--
-- Audit (rule 8): public.gdos is audited (audit_gdos); no schema change.
-- Backup: workspace backups/2026-11-29_236_gdos_five_rows_before.json (local, not in this public repo).
-- Rollback: 2026-11-30_0330_rollback_permit_files_236_five_rows.sql.

do $fix$
declare
  r record;
  n int;
  v_old_notes text;
begin
  for r in
    select * from (values
      (27::bigint,  'GDO-002560', 'gdo/GDO-02560.pdf', 'gdo/GDO-002560.pdf', 'GDO-011228', '0902a1349b4a02c3'),
      (85::bigint,  'GDO-005180', 'gdo/GDO-05180.pdf', 'gdo/GDO-005180.pdf', 'GDO-003278', '0902a1349b2c5550'),
      (89::bigint,  'GDO-011230', 'gdo/GDO-11230.pdf', 'gdo/GDO-011230.pdf', 'GDO-016296', '0902a1349d3be162'),
      (94::bigint,  'GDO-008682', 'gdo/GDO-08682.pdf', 'gdo/GDO-008682.pdf', 'GDO-003278', '0902a1349ba5fc7b'),
      (147::bigint, 'GDO-012838', 'gdo/GDO-12838.pdf', 'gdo/GDO-012838.pdf', 'GDO-010891', '0902a1349b4a0eea')
    ) as t(id, num, old_path, new_path, printed, county_doc)
  loop
    select g.notes into v_old_notes from public.gdos g
     where g.id = r.id and g.gdo_number = r.num and g.status = 'ACTIVE' and g.permit_document_path = r.old_path
     for update;
    if not found then
      raise exception 'row % is not in the state this fix was written for (number %, ACTIVE, path %)', r.id, r.num, r.old_path;
    end if;

    update public.gdos g set
      permit_document_path = r.new_path,
      notes = concat_ws(E'\n', nullif(btrim(coalesce(g.notes, '')), ''),
        format('[2026-11-30 Trello #236] Stored file replaced with the county''s own 2026 permit for %s (county document %s, valid to 2026-12-31). The old file %s printed another permit (%s) and is kept in storage.',
               r.num, r.county_doc, r.old_path, r.printed))
    where g.id = r.id;
    get diagnostics n = row_count;
    if n <> 1 then raise exception 'row %: % rows updated', r.id, n; end if;

    -- VERIFY inside: append-only notes, nothing else moved
    perform 1 from public.gdos g
     where g.id = r.id and g.status = 'ACTIVE' and g.gdo_number = r.num and g.permit_document_path = r.new_path
       and position(btrim(coalesce(v_old_notes, '')) in g.notes) = 1;
    if not found then raise exception 'row %: verify failed after update', r.id; end if;
  end loop;
end
$fix$;
