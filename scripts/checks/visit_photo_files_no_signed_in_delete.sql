-- Standing check: no signed-in person may delete, replace or move a file of the bucket "GT - Visits Images" (Fred, 2026-12-13,
-- database review pick K1; migration 2026-12-14_0625_visit_photo_files_no_signed_in_delete in the vault). Uploads and reads stay.
-- A permissive DELETE, UPDATE or ALL policy for a browser role opens the bucket when it names it, or when it names no bucket at all.
-- Healthy = one row, status 'ok'. Read-only.
with w as (
  select policyname, cmd, coalesce(qual, '') || ' ' || coalesce(with_check, '') as body
    from pg_policies
   where schemaname = 'storage' and tablename = 'objects' and permissive = 'PERMISSIVE' and cmd in ('DELETE', 'UPDATE', 'ALL')
     and roles && array['authenticated', 'anon', 'public']::name[]
)
select case
         -- control: the instrument sees the other buckets' write policies (5 on 2026-12-14: manifests delete and update,
         -- reason photos delete, rpa evidence update, and so on)
         when (select count(*) from w) < 3 then 'CONTROL FAILED: ' || (select count(*) from w) || ' signed-in write policies seen'
         when exists (select 1 from w where body like '%GT - Visits Images%' or body not like '%bucket_id%')
           then 'OPEN AGAIN: ' || (select string_agg(cmd || ' "' || policyname || '"', ', ') from w
                                    where body like '%GT - Visits Images%' or body not like '%bucket_id%')
         else 'ok'
       end as status;
