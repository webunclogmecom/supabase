-- Page Builder drafts on our server (Trello #285, migration 2026-12-16_1907). Read only. Every row returned is a problem.
-- node --env-file=.env scripts/run-sql.mjs is not needed: paste in the SQL editor, or send through the Management API.
select 'a browser role can read the table' as problem, t as what
  from unnest(array['client.property_page_drafts', 'client.property_page_editors']) t, unnest(array['anon', 'authenticated']) r
 where has_table_privilege(r, t, 'select') or has_table_privilege(r, t, 'insert') or has_table_privilege(r, t, 'update') or has_table_privilege(r, t, 'delete')
union all
select 'an inner function or a signed-out caller can be reached', p.oid::regprocedure::text
  from pg_proc p
 where p.pronamespace = 'client'::regnamespace and p.proname ~ 'page_drafts?'
   and (has_function_privilege('anon', p.oid, 'execute') or (p.proname like 'fn\_%' and has_function_privilege('authenticated', p.oid, 'execute')))
union all
select 'the drafts table lost its change record', 'audit_property_page_drafts'
 where not exists (select 1 from pg_trigger where tgrelid = 'client.property_page_drafts'::regclass and tgname = 'audit_property_page_drafts' and tgenabled <> 'D')
union all
select 'sending a page no longer ends its draft', 'client.submit_property_page'
 where not exists (select 1 from pg_proc where pronamespace = 'client'::regnamespace and proname = 'submit_property_page' and prosrc like '%delete from client.property_page_drafts%')
union all
select 'a draft on a location that is gone', d.property_id::text
  from client.property_page_drafts d join public.properties p on p.id = d.property_id where p.deleted_at is not null;
