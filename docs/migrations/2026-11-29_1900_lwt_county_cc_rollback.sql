-- Rollback of 2026-11-29_1900_lwt_county_cc.sql. Deploy the lwt-monthly version before the copy first, or a real send
-- simply goes without a copy (the function treats a missing key as no copy).
begin;
delete from public.app_config where key = 'lwt_county_cc';
commit;
