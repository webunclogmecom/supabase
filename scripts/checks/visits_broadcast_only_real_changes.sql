-- Standing check for 2026-12-15_2000_visits_broadcast_only_real_changes (server audit 2026-12-15, Fred's pick).
-- Run as postgres (Management API), reads only. Healthy = ONE row: problem = 'ok'. Any other row names what broke.
-- The rule: a change of public.visits that touches nothing but updated_at sends no "inval:visits" message (every open Calendar
-- reloads all its reads on one); new rows, removed rows and any real change still send.
-- pg_trigger.tgtype bits: 1 row-level, 4 insert, 8 delete, 16 update (read the bits, not the text, so the check holds its own words).
with t as (
  select t.tgname, t.tgtype::int as ty, t.tgoldtable, t.tgnewtable, t.tgfoid::regproc::text as fn
  from pg_trigger t where t.tgrelid = 'public.visits'::regclass and not t.tgisinternal and t.tgname like 'zzz_broadcast%'
), fails as (
  select 'zzz_broadcast_inval on visits must fire per statement on new and removed rows only, with tg_broadcast_inval' as problem,
         coalesce(max(fn || ' type ' || ty), 'missing') as detail
    from t where tgname = 'zzz_broadcast_inval'
    having coalesce(max(ty & 29), -1) <> 12 or coalesce(max(fn), '') <> 'tg_broadcast_inval'
  union all
  select 'zzz_broadcast_inval_upd on visits must fire per statement on changes, comparing old_rows and new_rows',
         coalesce(max(fn || ' type ' || ty || ' ' || coalesce(tgoldtable, '-') || '/' || coalesce(tgnewtable, '-')), 'missing')
    from t where tgname = 'zzz_broadcast_inval_upd'
    having coalesce(max(ty & 29), -1) <> 16 or coalesce(max(fn), '') <> 'tg_broadcast_inval_changed'
        or coalesce(max(tgoldtable), '') <> 'old_rows' or coalesce(max(tgnewtable), '') <> 'new_rows'
  union all
  select 'tg_broadcast_inval_changed must ignore updated_at and still send', p.oid::regprocedure::text
    from pg_proc p where p.proname = 'tg_broadcast_inval_changed'
      and (p.prosrc not like '%- ''updated_at''%' or p.prosrc not like '%realtime.send%' or not p.prosecdef)
  union all
  select 'tg_broadcast_inval_changed is missing', null where not exists (select 1 from pg_proc where proname = 'tg_broadcast_inval_changed')
  union all
  select 'tg_broadcast_inval_changed is callable by an app role', proacl::text
    from pg_proc where proname = 'tg_broadcast_inval_changed'
      and (has_function_privilege('anon', oid, 'execute') or has_function_privilege('authenticated', oid, 'execute'))
)
select problem, detail from fails
union all
select 'ok', 'visits broadcast only on real changes' where not exists (select 1 from fails);
