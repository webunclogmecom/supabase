-- 2026-11-29_1900 Trello #238: a copy of the Monthly Report's county email goes to the office.
-- Diego, in the card's Slack thread, after giving the county's address: "could you please CC to contact email also?",
-- then "Sorry so only copy to <his own address>"; Fred: "Okay".
--
-- Adds public.app_config 'lwt_county_cc': the addresses (comma separated) that get a copy (Cc) of a REAL county send from
-- the lwt-monthly edge function. Never on a test copy. Empty means no copy. The values of this key and of
-- 'lwt_county_email' are set with one UPDATE each on the audited table and are NOT written in this public repo.
-- Rollback beside this file.

begin;
set local lock_timeout = '3s';

insert into public.app_config (key, value) values ('lwt_county_cc', '') on conflict (key) do nothing;

do $v$
begin
  if (select value from public.app_config where key = 'lwt_county_cc') is null then
    raise exception 'VERIFY: app_config lwt_county_cc is missing';
  end if;
end $v$;

commit;
