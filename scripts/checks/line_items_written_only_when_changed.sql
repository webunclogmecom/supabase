-- Standing check for 2026-12-17_1045_line_items_rewritten_only_when_different (383-SCS: the history said "Line item removed" for
-- services still on the job). Run as postgres (Management API), reads only. Healthy = ONE row: problem = 'ok'.
-- The rule: a sync that brings the same services writes nothing. Every rewrite_*_line_items function compares first, and no
-- transaction of the last 24 hours deleted lines and wrote the same ones back.
with f as (
  select p.proname, p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname ~ '^rewrite_[a-z]+_line_items$'
), l as (
  select txid, operation, coalesce(new_row, old_row) as r, coalesce(new_row, old_row) ->> 'id' as id
    from audit.logs
   where table_name = 'line_items' and operation in ('DELETE', 'INSERT')
     and changed_at > greatest(now() - interval '24 hours', timestamptz '2026-12-17 16:00+00')
), k as (
  select txid, operation, coalesce('visit ' || (r ->> 'visit_id'), 'invoice ' || (r ->> 'invoice_id'), 'quote ' || (r ->> 'quote_id'), 'job ' || (r ->> 'job_id')) as of_what,
         array_agg(public.fn_line_item_key(r ->> 'name', r ->> 'description', (r ->> 'quantity')::numeric, (r ->> 'unit_price')::numeric, (r ->> 'total_price')::numeric, (r ->> 'taxable')::boolean) order by id::bigint) as lines
    from l group by 1, 2, 3
), fails as (
  select 'this function writes without comparing first' as problem, proname::text as detail from f where prosrc not like '%fn_line_item_key%'
  union all
  select 'a rewrite function is missing', (select string_agg(proname, ', ') from f) where (select count(*) from f) < 4
  union all
  select 'the same services were deleted and written back', d.of_what || ', transaction ' || d.txid
    from k d join k i using (txid, of_what) where d.operation = 'DELETE' and i.operation = 'INSERT' and d.lines = i.lines
)
select problem, detail from fails
union all
select 'ok', 'services are written only when they changed' where not exists (select 1 from fails);
