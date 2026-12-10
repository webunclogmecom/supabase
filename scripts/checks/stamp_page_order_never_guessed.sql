-- stamp_page_order_never_guessed.sql: read only. Healthy = one row, verdict 'ok'.
-- Trello #277 (2026-12-10_0153_page_order_never_guessed): a sheet with several scans is never stamped by guessing that scan 1
-- is printed page 1. Run it after any change to derm.fn_sheet_image_position or to the automatic stamping.
--   guessed       answers given for a ticket with several scans and no page number read. Must be 0.
--   one_scan_lost a single-scan ticket that no longer gets page 1 at once. Must be 0.
--   wrong_scan    stamps on one of our printed sheets that sit on another scan than their printed page. Must be 0.
--   the three *_tested counts are the populations: a 0 there means the check tested nothing, and it fails.
with f as (
  select r.dump_folder, coalesce(max(r.white_manifest_number), substring(r.dump_folder from '^ticket-(.+)$')) as ticket
    from derm.address_row_map r group by r.dump_folder
), x as (
  select f.*, coalesce(array_length(derm.ticket_page_images(f.ticket), 1), 0) as scans,
         exists (select 1 from derm.address_sheet_scan_reads sr
                  where sr.dump_folder = f.dump_folder and sr.confidence = 'high' and sr.sheet_no_read ~ '-[0-9]+$') as has_map
    from f
), a as (
  select x.*, g.p, derm.fn_sheet_image_position(x.dump_folder, g.p) as pos
    from x cross join lateral generate_series(1, x.scans) g(p)
   where not x.has_map
), s as (
  select r.dump_folder, r.stamp_page, derm.fn_sheet_image_position(r.dump_folder, ((derm.fn_card_printed_row(r.id) - 1) / 5) + 1) as should_be
    from derm.address_row_map r join x on x.dump_folder = r.dump_folder and x.has_map
   where r.stamp_placed_at is not null and derm.fn_sheet_is_generated(x.ticket)
), t as (
  select (select count(*) from a where scans > 1) as several_tested,
         (select count(*) from a where scans > 1 and pos is not null) as guessed,
         (select count(*) from a where scans = 1) as one_scan_tested,
         (select count(*) from a where scans = 1 and pos is distinct from 1) as one_scan_lost,
         (select count(*) from s where should_be is not null) as stamps_tested,
         (select count(*) from s where should_be is not null and should_be <> stamp_page) as wrong_scan,
         (select string_agg(distinct dump_folder, ', ') from s where should_be is not null and should_be <> stamp_page) as wrong_sheets
)
select case when guessed = 0 and one_scan_lost = 0 and wrong_scan = 0
             and several_tested > 0 and one_scan_tested > 0 and stamps_tested > 0 then 'ok' else 'FAIL' end as verdict, t.*
  from t;
