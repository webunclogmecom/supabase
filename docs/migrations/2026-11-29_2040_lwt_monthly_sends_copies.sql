-- 2026-11-29_2040 Trello #238 A4: who got a copy of each Monthly Report sent to the county.
-- Fred, 2026-11-29, on the send window: "any email can get a copy if it's typed out, but put a message warning-like about
-- sending something outside the @ayache or @unclogme, BCC empty", then "go with A4 ... Build it".
--
-- Adds to derm.lwt_monthly_sends: cc_emails and bcc_emails (text[], empty when none), written by lwt-monthly v8 with the
-- lists it sent, so a report's every recipient is on record beside to_email. Rows before this keep '{}' (the one real
-- copy before it would have been the setting's, and no real county send had happened yet: 0 rows with is_test = false).
-- Audit (rule 8): the table stays OPTED OUT (2026-11-21_1100: an append-only machine log written by one function; it IS
-- the record). Grants unchanged; VERIFY reads them back. Rollback beside this file.

begin;
set local lock_timeout = '3s';

alter table derm.lwt_monthly_sends
  add column cc_emails  text[] not null default '{}',
  add column bcc_emails text[] not null default '{}';
comment on column derm.lwt_monthly_sends.cc_emails is 'Trello #238 A4: the Cc addresses this send carried (lower case), empty when none.';
comment on column derm.lwt_monthly_sends.bcc_emails is 'Trello #238 A4: the Bcc addresses this send carried (lower case), empty when none.';

do $v$
declare v_acl text;
begin
  select string_agg(a.grantee::regrole::text || ':' || a.privilege_type, ',' order by 1)
    into v_acl from pg_class c join pg_namespace n on n.oid = c.relnamespace, aclexplode(c.relacl) a
   where n.nspname = 'derm' and c.relname = 'lwt_monthly_sends' and a.grantee <> c.relowner;
  if v_acl is distinct from 'db_backup_reader:SELECT,service_role:INSERT,service_role:SELECT,service_role:UPDATE' then
    raise exception 'VERIFY: unexpected grants on derm.lwt_monthly_sends: %', v_acl;
  end if;
  if (select count(*) from information_schema.columns where table_schema = 'derm' and table_name = 'lwt_monthly_sends'
        and column_name in ('cc_emails', 'bcc_emails') and is_nullable = 'NO') <> 2 then
    raise exception 'VERIFY: the two copy columns are missing';
  end if;
end $v$;

commit;
