-- Standing check for H1 (migration 2026-12-02_2215_default_function_execute_not_public): a function the role
-- postgres creates is not callable by PUBLIC (so not by anon) unless its migration grants it by name.
-- One row: status 'ok', or 'FAIL' with what is wrong. Run as owner (Management API query endpoint).
-- Control: in a rolled-back transaction, `alter default privileges for role postgres grant execute on functions
-- to public;` then run this file: it must read FAIL.
with d as (
  select d.defaclacl
    from pg_default_acl d
   where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 0 and d.defaclobjtype = 'f'
)
select case
         when not exists (select 1 from d) then 'FAIL'
         when exists (select 1 from d, lateral aclexplode(d.defaclacl) a where a.grantee = 0) then 'FAIL'
         else 'ok'
       end as status,
       coalesce((select defaclacl::text from d), 'no global function default for postgres: new functions get PUBLIC EXECUTE') as detail;
