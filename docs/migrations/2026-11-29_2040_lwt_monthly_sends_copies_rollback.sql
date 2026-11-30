-- Rollback of 2026-11-29_2040_lwt_monthly_sends_copies.sql. Deploy lwt-monthly v7 (before the copies were recorded) FIRST,
-- or every county send fails on its log insert after the email has gone. The copy lists recorded since are lost.
begin;
set local lock_timeout = '3s';
alter table derm.lwt_monthly_sends drop column cc_emails, drop column bcc_emails;
commit;
