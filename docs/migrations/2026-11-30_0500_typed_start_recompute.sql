-- 2026-11-30_0500_typed_start_recompute.sql  (Trello #245 3zg60EbJ)
--
-- WHY. Fred, 2026-11-24: "it should recalculate everytime depending on the visits, but yesterday i had to recalculate
-- manually". The Start in his screenshot (Tue Nov 24, Moises, 8:30 PM) had its time typed by hand: the Calendar's popover
-- Save clears the ETA, and from then on nothing judged it against the visits (13q: "a hand-typed minute belongs to the
-- user"), so its first visit moving never moved it. Fred, 2026-11-29 (ET), asked what a typed Start should do when the truck's
-- first visit changes: "Recompute it automatically". This reverses guard 3 of the start-freshness design.
-- Plan: Building Apps/Visit Calendar/docs/specs/2026-11-30-245-typed-start-recompute.md.
--
-- WHAT (every function is its LIVE body with anchored edits, md5-guarded below):
--   1. ops.calendar_day_markers.source_start_at: for a TYPED truck Start only, the start of the first visit it was typed
--      against. Written only by the BEFORE trigger ops.fn_start_judge (insert, a new minute, day or truck, or the ETA
--      cleared: it takes the truck's current first visit into source_visit_id and source_start_at; a worked-out Start
--      carries NULL; any other write keeps the stored value). Not a 3NF breach: it is the past state of another row,
--      which nothing else keeps.
--   2. public.fn_start_verdict gains p_source_start_at (DEFAULT NULL), so it is dropped and created again (postgres-only
--      EXECUTE, as before; no object depends on it). A typed Start whose first visit is another visit or at another time
--      than its snapshot is 'first visit changed'. Worked-out Starts are judged exactly as before.
--   3. ops.fn_start_judge, ops.fn_judge_starts, ops.save_day_marker_step pass the snapshot to the verdict.
--   4. ops.start_heal_candidates and ops.apply_start_heal no longer require an ETA, so heal-day-starts recomputes a
--      typed Start like a worked-out one (Jobber first). After the heal it is worked out again (ETA set, no snapshot).
--   Unchanged: a Start whose time has passed is never moved; a typed Start whose first visit did not move keeps its
--   time; End and Dump markers.
-- Rule 8 (audit): ops.calendar_day_markers carries no audit trigger (unchanged); a new column, nothing to opt in or out.
-- RLS: on, unchanged. Grants: the table's SELECT for authenticated covers the new column (it holds a visit's time only).
-- ROLLBACK: 2026-11-30_0500_typed_start_recompute_rollback.sql (old bodies verbatim, then drops the column).

begin;
set local lock_timeout = '3s';

do $guard$ begin
  if md5(pg_get_functiondef('public.fn_start_verdict(date,bigint,bigint,bigint,integer,integer)'::regprocedure)) <> 'aac6f5dc41a35b0ce856cf7469a121af' then
    raise exception 'GUARD: public.fn_start_verdict(date,bigint,bigint,bigint,integer,integer) changed since this file was written; regenerate it from the live body';
  end if;
  if md5(pg_get_functiondef('ops.fn_start_judge()'::regprocedure)) <> '4cb5995657af7cf9cc44295946cc1f3b' then
    raise exception 'GUARD: ops.fn_start_judge() changed since this file was written; regenerate it from the live body';
  end if;
  if md5(pg_get_functiondef('ops.fn_judge_starts(date[])'::regprocedure)) <> '46b747ca11e3792510b9542d0feb6043' then
    raise exception 'GUARD: ops.fn_judge_starts(date[]) changed since this file was written; regenerate it from the live body';
  end if;
  if md5(pg_get_functiondef('ops.save_day_marker_step(text,bigint,uuid,jsonb,jsonb,jsonb,jsonb)'::regprocedure)) <> '3c4e390d3f3e0d122e35d9db959c3de9' then
    raise exception 'GUARD: ops.save_day_marker_step(text,bigint,uuid,jsonb,jsonb,jsonb,jsonb) changed since this file was written; regenerate it from the live body';
  end if;
  if md5(pg_get_functiondef('ops.start_heal_candidates()'::regprocedure)) <> '570b3a870cb6ce484ddba0e75df91a2e' then
    raise exception 'GUARD: ops.start_heal_candidates() changed since this file was written; regenerate it from the live body';
  end if;
  if md5(pg_get_functiondef('ops.apply_start_heal(bigint,bigint,timestamp with time zone,bigint,integer,boolean)'::regprocedure)) <> 'db1cef749f592669673b515988e14580' then
    raise exception 'GUARD: ops.apply_start_heal(bigint,bigint,timestamp with time zone,bigint,integer,boolean) changed since this file was written; regenerate it from the live body';
  end if;
end $guard$;

alter table ops.calendar_day_markers add column source_start_at timestamptz;
comment on column ops.calendar_day_markers.source_start_at is
  'Typed truck Start only: the start of the first visit its time was typed against (set by ops.fn_start_judge; NULL on a worked-out Start). Trello #245.';

drop function public.fn_start_verdict(date,bigint,bigint,bigint,integer,integer);

CREATE OR REPLACE FUNCTION public.fn_start_verdict(p_marker_date date, p_vehicle_id bigint, p_employee_id bigint, p_source_visit_id bigint, p_minutes integer, p_eta_minutes integer, p_source_start_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select case
           when f.id is null then 'no timed visit'
           when p_eta_minutes is not null     -- DERIVED only: a hand-typed minute belongs to the user
                and (f.id is distinct from p_source_visit_id
                     or date_trunc('minute', f.start_at at time zone 'America/New_York') is distinct from
                        (p_marker_date + make_interval(mins => p_minutes + p_eta_minutes
                                                               + public.fn_start_block_minutes())))
             then 'first visit changed'
           when p_eta_minutes is null and p_source_start_at is not null   -- TYPED (2026-11-30, #245): Fred, "Recompute it automatically"
                and (f.id is distinct from p_source_visit_id or f.start_at is distinct from p_source_start_at)
             then 'first visit changed'
           when f.driver_id is distinct from p_employee_id then 'driver changed'
         end
    from (select 1) one
    left join lateral public.fn_start_first_visit(p_marker_date, p_vehicle_id) f on true
$function$;

revoke all on function public.fn_start_verdict(date,bigint,bigint,bigint,integer,integer,timestamp with time zone) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION ops.fn_start_judge()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'ops', 'pg_temp'
AS $function$
declare
  v_reason text;
  v_since  timestamptz;
begin
  -- The judge's own write: it computed the flags itself and marked the write with this GUC.
  if coalesce(current_setting('app.start_judge_write', true), 'off') = 'on' then
    return NEW;
  end if;

  -- 2026-11-30 (#245): a TYPED truck Start (no ETA) remembers the first visit it was typed against, so the verdict can
  -- tell when that visit moves; a worked-out Start carries none. Only this trigger writes source_start_at.
  if NEW.marker_type = 'start' and NEW.vehicle_id is not null and NEW.employee_id is not null then
    if NEW.eta_minutes is not null then
      NEW.source_start_at := null;
    elsif tg_op = 'INSERT' then
      select f.id, f.start_at into NEW.source_visit_id, NEW.source_start_at
        from public.fn_start_first_visit(NEW.marker_date, NEW.vehicle_id) f;
    elsif NEW.minutes is distinct from OLD.minutes or OLD.eta_minutes is not null
          or NEW.marker_date is distinct from OLD.marker_date or NEW.vehicle_id is distinct from OLD.vehicle_id then
      select f.id, f.start_at into NEW.source_visit_id, NEW.source_start_at
        from public.fn_start_first_visit(NEW.marker_date, NEW.vehicle_id) f;
    else
      NEW.source_start_at := OLD.source_start_at;
    end if;
  else
    NEW.source_start_at := null;
  end if;

  -- Anyone else: whatever they sent in the flag columns is replaced by the verdict.
  if NEW.marker_type = 'start' and NEW.vehicle_id is not null and NEW.employee_id is not null
     and public.fn_start_recheck_enabled()
     and public.fn_start_frozen(NEW.marker_date, NEW.minutes) is not true then
    v_reason := public.fn_start_verdict(NEW.marker_date, NEW.vehicle_id, NEW.employee_id,
                                        NEW.source_visit_id, NEW.minutes, NEW.eta_minutes, NEW.source_start_at);
  end if;

  if v_reason is null then
    NEW.stale_reason := null;
    NEW.stale_since  := null;
  else
    if tg_op = 'UPDATE' then           -- never read OLD on an INSERT
      if OLD.stale_reason is not null then v_since := OLD.stale_since; end if;
    end if;
    NEW.stale_reason := v_reason;
    NEW.stale_since  := coalesce(v_since, now());
  end if;
  return NEW;
end
$function$;

CREATE OR REPLACE FUNCTION ops.fn_judge_starts(p_dates date[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'ops', 'pg_temp'
AS $function$
declare
  r        record;
  f        record;                   -- PHASE 2
  v_reason text;
  v_n      integer := 0;
  v_heal   boolean;                  -- PHASE 2
  v_frozen boolean;                  -- PHASE 2
  v_link   timestamptz;              -- PHASE 2
  v_after  text;                     -- PHASE 2
begin
  if not public.fn_start_recheck_enabled() or p_dates is null then return 0; end if;
  v_heal := public.fn_start_heal_enabled();                                     -- PHASE 2
  -- LOCK FIRST, THEN JUDGE: the verdict is read by a later statement, so under read committed it sees
  -- whatever a concurrent writer committed while we waited for the lock.
  for r in
    select m.id, m.marker_date, m.minutes, m.vehicle_id, m.employee_id, m.source_visit_id,
           m.eta_minutes, m.stale_reason, m.created_at, m.source_start_at
      from ops.calendar_day_markers m
     where m.marker_type = 'start' and m.vehicle_id is not null and m.employee_id is not null
       and m.marker_date = any (p_dates)
     order by m.id
       for update
  loop
    begin
      v_frozen := public.fn_start_frozen(r.marker_date, r.minutes) is true;     -- PHASE 2
      v_reason := case when v_frozen then null
                       else public.fn_start_verdict(r.marker_date, r.vehicle_id, r.employee_id,
                                                    r.source_visit_id, r.minutes, r.eta_minutes, r.source_start_at) end;

      -- PHASE 2: a Start whose minute passed while it was still flagged: the crew started from a
      -- Jobber Task that was out of date. Logged as an error (the health check reads it for 26 hours);
      -- the flag itself is cleared below, as in phase 1 (frozen means frozen).
      if v_frozen and r.stale_reason is not null then
        insert into public.sync_log (sync_source, started_at, finished_at, status, rows_errored, error_details, details)
        select 'start-flags-judge', clock_timestamp(), clock_timestamp(), 'error', 1,
               jsonb_build_object('message', format(
                 'The Start of day of truck %s on %s (%s, %s) began while it was still out of date (%s), so the crew had a wrong Jobber Task.',
                 coalesce(v.name, r.vehicle_id::text), to_char(r.marker_date, 'Dy Mon FMDD'),
                 to_char(date '2000-01-01' + make_interval(mins => r.minutes), 'FMHH12:MI AM'),
                 coalesce(e.full_name, r.employee_id::text), r.stale_reason)),
               jsonb_build_object('action', 'froze_while_stale', 'marker_id', r.id, 'marker_date', r.marker_date,
                                  'vehicle_id', r.vehicle_id, 'employee_id', r.employee_id,
                                  'minutes', r.minutes, 'stale_reason', r.stale_reason)
          from (select 1) one
          left join public.vehicles v on v.id = r.vehicle_id
          left join public.employees e on e.id = r.employee_id;
      end if;

      -- 2026-09-24_2100: removal and the driver swap moved to heal-day-starts, which changes the Jobber
      -- Task first and commits through ops.save_day_marker. The judge only flags.

      if v_reason is distinct from r.stale_reason then
        perform set_config('app.start_judge_write', 'on', true);
        update ops.calendar_day_markers
           set stale_reason = v_reason,
               stale_since  = case when v_reason is null then null else coalesce(stale_since, now()) end
         where id = r.id;
        perform set_config('app.start_judge_write', 'off', true);
        v_n := v_n + 1;
      end if;
    exception when others then        -- one bad marker is logged and skipped, never blocks the rest
      perform set_config('app.start_judge_write', 'off', true);
      insert into public.sync_log (sync_source, started_at, finished_at, status, rows_errored, error_details, details)
      values ('start-flags-judge', now(), now(), 'error', 1,
              jsonb_build_object('sqlstate', sqlstate, 'message', sqlerrm),
              jsonb_build_object('marker_id', r.id, 'marker_date', r.marker_date));
    end;
  end loop;
  return v_n;
end
$function$;

CREATE OR REPLACE FUNCTION ops.save_day_marker_step(p_op text, p_marker_id bigint, p_token uuid, p_expect jsonb, p_values jsonb, p_task jsonb, p_heal jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'ops', 'pg_temp'
AS $function$
declare
  v       jsonb := coalesce(p_values, '{}'::jsonb);
  e       jsonb := coalesce(p_expect, '{}'::jsonb);
  v_kind  text  := p_heal->>'kind';
  v_keys  text[];
  v_bad   text;
  v_gid   text;
  v_plan  jsonb;
  m       ops.calendar_day_markers%rowtype;
  v_after ops.calendar_day_markers%rowtype;
  f       record;
begin
  -- ---- the call itself -------------------------------------------------------------------------------
  if p_op is null or p_op not in ('create', 'update', 'delete', 'relink') then
    raise exception using errcode = '22023', message = 'Unknown marker operation.',
      detail = format('blocker=bad_op (%s) in ops.save_day_marker', p_op);
  end if;
  if v_kind is not null and not ((v_kind = 'remove' and p_op = 'delete')
                                 or (v_kind in ('driver', 'recompute') and p_op = 'update')) then
    raise exception using errcode = '22023', message = 'Unknown automatic fix.',
      detail = format('blocker=bad_heal (%s for %s) in ops.save_day_marker', v_kind, p_op);
  end if;
  if jsonb_typeof(v) <> 'object' or jsonb_typeof(e) <> 'object' then
    raise exception using errcode = '22023', message = 'The marker values must be an object.',
      detail = 'blocker=bad_shape in ops.save_day_marker';
  end if;
  -- What a caller may write. Never the flags (the judge's), push_changed_at (the stamp's), the ids, or
  -- dump_visit_id (the Calendar sets it directly after create_dump_visit). A marker's type, truck and dump
  -- site never change after it is placed: a move of a dump marker is a delete and a new place.
  v_keys := case p_op
    when 'create' then array['marker_type', 'marker_date', 'minutes', 'dump_site', 'vehicle_id', 'employee_id',
                             'source_visit_id', 'eta_minutes', 'eta_computed_at']
    when 'update' then array['marker_date', 'minutes', 'employee_id', 'source_visit_id', 'eta_minutes', 'eta_computed_at']
    else array[]::text[] end;
  select string_agg(k, ', ' order by k) into v_bad from jsonb_object_keys(v) k where k <> all (v_keys);
  if v_bad is not null then
    raise exception using errcode = '22023', message = format('These marker fields cannot be written here: %s.', v_bad),
      detail = 'blocker=bad_field in ops.save_day_marker';
  end if;
  if v_kind = 'driver' and exists (select 1 from jsonb_object_keys(v) k where k <> 'employee_id') then
    raise exception using errcode = '22023', message = 'A driver fix may only change the driver.',
      detail = 'blocker=bad_heal_patch in ops.save_day_marker';
  end if;
  if p_task is not null and (jsonb_typeof(p_task) <> 'object'
                             or coalesce(p_task->>'gid', '') = '' or coalesce(p_task->>'title', '') = '') then
    raise exception using errcode = '22023', message = 'The Jobber Task must have an id and a title.',
      detail = 'blocker=bad_task in ops.save_day_marker';
  end if;

  -- ---- create -----------------------------------------------------------------------------------------
  if p_op = 'create' then
    insert into ops.calendar_day_markers (marker_type, marker_date, minutes, dump_site, vehicle_id, employee_id,
                                          source_visit_id, eta_minutes, eta_computed_at)
    values (v->>'marker_type', (v->>'marker_date')::date, (v->>'minutes')::smallint, v->>'dump_site',
            (v->>'vehicle_id')::bigint, (v->>'employee_id')::bigint, (v->>'source_visit_id')::bigint,
            (v->>'eta_minutes')::integer, (v->>'eta_computed_at')::timestamptz)
    returning * into v_after;
    m := v_after;
  else
    -- ---- the claim: only the writer holding it may commit (an existing marker has no other writer) ----
    -- 2026-09-24_2145: the claim row is LOCKED, so a take-over waits for this commit and vice versa.
    perform 1 from ops.marker_jobber_claims c where c.marker_id = p_marker_id and c.token = p_token for update;
    if p_token is null or not found then
      raise exception using errcode = 'ZZ005', message = 'This marker was taken over by another save.',
        detail = 'blocker=claim_lost in ops.save_day_marker';
    end if;
    -- ---- the row, locked, and the compare-and-swap ------------------------------------------------------
    select * into m from ops.calendar_day_markers where id = p_marker_id for update;
    if not found then
      if p_op = 'delete' then
        delete from ops.marker_jobber_claims where marker_id = p_marker_id and token = p_token;
        return jsonb_build_object('outcome', 'gone', 'marker_id', p_marker_id);
      end if;
      raise exception using errcode = 'P0002', message = 'This marker was already removed.',
        detail = 'blocker=gone in ops.save_day_marker';
    end if;
    select l.source_id into v_gid from public.entity_source_links l
     where l.entity_type = 'calendar_day_marker' and l.source_system = 'jobber' and l.entity_id = m.id;
    -- Each key present in p_expect must still hold: what the caller read before it pushed to Jobber. The
    -- claim keeps other savers out; this catches a direct SQL write in between (a script, an old Calendar
    -- tab until the revoke), and the caller then puts Jobber back to the committed row.
    if    (e ? 'marker_date' and m.marker_date is distinct from (e->>'marker_date')::date)
       or (e ? 'marker_type' and m.marker_type is distinct from e->>'marker_type')
       or (e ? 'minutes'     and m.minutes     is distinct from (e->>'minutes')::smallint)
       or (e ? 'vehicle_id'  and m.vehicle_id  is distinct from (e->>'vehicle_id')::bigint)
       or (e ? 'employee_id' and m.employee_id is distinct from (e->>'employee_id')::bigint)
       or (e ? 'dump_site'   and m.dump_site   is distinct from e->>'dump_site')
       or (e ? 'link_gid'    and v_gid         is distinct from e->>'link_gid') then
      raise exception using errcode = 'ZZ002',
        message = 'This marker was changed somewhere else while you were saving.',
        detail = 'blocker=changed_elsewhere in ops.save_day_marker';
    end if;

    -- ---- the healer: re-check the fix under the lock ------------------------------------------------
    if v_kind is not null then
      if not public.fn_start_heal_enabled() then
        return jsonb_build_object('outcome', 'off', 'marker_id', m.id);
      elsif m.marker_type <> 'start' or m.vehicle_id is null or m.employee_id is null then
        return jsonb_build_object('outcome', 'not_derived', 'marker_id', m.id);
      elsif public.fn_start_frozen(m.marker_date, m.minutes) is true then
        return jsonb_build_object('outcome', 'frozen', 'marker_id', m.id);
      end if;
      if v_kind = 'remove' then
        if public.fn_start_verdict(m.marker_date, m.vehicle_id, m.employee_id, m.source_visit_id, m.minutes,
                                   m.eta_minutes, m.source_start_at) is distinct from 'no timed visit' then
          return jsonb_build_object('outcome', 'changed', 'marker_id', m.id);
        end if;
      elsif v_kind = 'driver' then
        select * into f from public.fn_start_first_visit(m.marker_date, m.vehicle_id);
        if f.id is null or f.id is distinct from m.source_visit_id
           or f.id is distinct from (p_heal->>'first_visit_id')::bigint
           or f.driver_id is null or f.driver_id is distinct from (v->>'employee_id')::bigint then
          return jsonb_build_object('outcome', 'changed', 'marker_id', m.id);
        end if;
      else
        v_plan := ops.apply_start_heal(m.id, (p_heal->>'first_visit_id')::bigint,
                                       (p_heal->>'first_start_at')::timestamptz, (p_heal->>'driver_id')::bigint,
                                       (p_heal->>'eta_minutes')::integer, true);
        if v_plan->>'outcome' is distinct from 'ready' then return v_plan; end if;
        if (v_plan->>'to_minutes')::integer is distinct from (v->>'minutes')::integer
           or (v_plan->>'to_employee_id')::bigint is distinct from (v->>'employee_id')::bigint
           or (p_heal->>'first_visit_id')::bigint is distinct from (v->>'source_visit_id')::bigint
           or (p_heal->>'eta_minutes')::integer is distinct from (v->>'eta_minutes')::integer then
          return jsonb_build_object('outcome', 'changed', 'marker_id', m.id);
        end if;
      end if;
    end if;

    -- ---- delete -----------------------------------------------------------------------------------
    if p_op = 'delete' then
      delete from ops.calendar_day_markers where id = m.id;
      delete from public.entity_source_links
       where entity_type = 'calendar_day_marker' and source_system = 'jobber' and entity_id = m.id;
      delete from ops.marker_jobber_claims where marker_id = m.id and token = p_token;
      return jsonb_build_object('outcome', case when v_kind is null then 'deleted' else 'healed' end,
                                'marker', to_jsonb(m));
    end if;

    -- ---- update -------------------------------------------------------------------------------------
    if p_op = 'update' then
      begin
        update ops.calendar_day_markers
           set marker_date     = case when v ? 'marker_date'     then (v->>'marker_date')::date            else marker_date end,
               minutes         = case when v ? 'minutes'         then (v->>'minutes')::smallint            else minutes end,
               employee_id     = case when v ? 'employee_id'     then (v->>'employee_id')::bigint          else employee_id end,
               source_visit_id = case when v ? 'source_visit_id' then (v->>'source_visit_id')::bigint      else source_visit_id end,
               eta_minutes     = case when v ? 'eta_minutes'     then (v->>'eta_minutes')::integer         else eta_minutes end,
               eta_computed_at = case when v ? 'eta_computed_at' then (v->>'eta_computed_at')::timestamptz else eta_computed_at end
         where id = m.id
        returning * into v_after;
        -- The trigger judges the row as written: a fix that does not leave it fresh is undone (the block
        -- is a savepoint) and recorded, so the Start backs off instead of being tried on every kick.
        if v_kind is not null and v_after.stale_reason is not null then
          raise exception using message = 'START_HEAL_UNRESOLVABLE';
        end if;
      exception when raise_exception then
        if sqlerrm <> 'START_HEAL_UNRESOLVABLE' then raise; end if;
        insert into ops.start_heal_attempts (marker_id, first_visit_id, first_start_at, outcome, attempted_at)
        values (m.id, (p_heal->>'first_visit_id')::bigint, (p_heal->>'first_start_at')::timestamptz,
                'unresolvable', now())
        on conflict (marker_id) do update
           set first_visit_id = excluded.first_visit_id, first_start_at = excluded.first_start_at,
               outcome = excluded.outcome, attempted_at = excluded.attempted_at;
        return jsonb_build_object('outcome', 'unresolvable', 'marker_id', m.id);
      end;
      -- 🛑 A change Jobber can see is never committed without the Task that shows it. Under the
      -- suppression it would not be pushed, and unstamped it would never be retried: a silent divergence.
      if p_task is null and (v_after.marker_date is distinct from m.marker_date
                             or v_after.minutes is distinct from m.minutes
                             or v_after.employee_id is distinct from m.employee_id) then
        raise exception using errcode = 'ZZ003', message = 'A change Jobber can see needs its Jobber Task first.',
          detail = 'blocker=unpushed_change in ops.save_day_marker';
      end if;
    else
      v_after := m;                     -- relink: the row stays as it is
    end if;
    -- 2026-09-24_2145: a DIRTY claim (an interrupted save may have changed the Task) survives a commit that
    -- did not verify the Task: it is left expired for start-push-retry, the only thing that can repair it.
    if p_task is null and exists (select 1 from ops.marker_jobber_claims c
                                   where c.marker_id = m.id and c.token = p_token and c.dirty) then
      update ops.marker_jobber_claims set until = least(until, now()) where marker_id = m.id and token = p_token;
    else
      delete from ops.marker_jobber_claims where marker_id = m.id and token = p_token;
    end if;
  end if;

  -- ---- the link, in the same transaction as the row -------------------------------------------------
  if p_task is not null then
    insert into public.entity_source_links (entity_type, entity_id, source_system, source_id, source_name,
                                            match_method, synced_at)
    values ('calendar_day_marker', v_after.id, 'jobber', p_task->>'gid', p_task->>'title', 'calendar_saga', now())
    on conflict (entity_type, entity_id, source_system) do update
       set source_id = excluded.source_id, source_name = excluded.source_name,
           match_method = excluded.match_method, synced_at = excluded.synced_at;
  elsif p_op = 'relink' then
    delete from public.entity_source_links
     where entity_type = 'calendar_day_marker' and source_system = 'jobber' and entity_id = v_after.id;
  end if;

  if v_kind is not null then
    insert into ops.start_heal_attempts (marker_id, first_visit_id, first_start_at, outcome, attempted_at)
    values (v_after.id, (p_heal->>'first_visit_id')::bigint, (p_heal->>'first_start_at')::timestamptz, 'healed', now())
    on conflict (marker_id) do update
       set first_visit_id = excluded.first_visit_id, first_start_at = excluded.first_start_at,
           outcome = excluded.outcome, attempted_at = excluded.attempted_at;
  end if;

  return jsonb_build_object('outcome', case when v_kind is not null then 'healed'
                                            when p_op = 'relink' then 'relinked' else 'saved' end,
                            'marker', to_jsonb(v_after),
                            'before', case when p_op = 'create' then null else to_jsonb(m) end);
end
$function$;

CREATE OR REPLACE FUNCTION ops.start_heal_candidates()
 RETURNS TABLE(kind text, marker_id bigint, marker_date date, vehicle_id bigint, employee_id bigint, minutes smallint, eta_minutes integer, first_visit_id bigint, first_start_at timestamp with time zone, latitude numeric, longitude numeric, driver_id bigint, driver_name text, client_code text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'ops', 'pg_temp'
AS $function$
  -- Truck Starts the healer can fix, not frozen, whose link is older than 10 s:
  --   remove     flagged 'no timed visit'; with a link, or never linked and older than 10 minutes (then
  --              there is no Task to delete).
  --   driver     flagged 'driver changed', and its first visit is still the one it was made for, with a driver.
  --   recompute  a truck Start flagged 'first visit changed' (worked out, or typed by hand since 2026-11-30, #245).
  -- A refused Start waits while its first visit (same id and start) is unchanged: 10 minutes for a missing
  -- driver or a Jobber refusal, 1 hour for a drive time that could not be computed, and until the first
  -- visit changes for a refusal that cannot improve. A marker another writer is changing is left for the
  -- next run. At most 10 per run.
  select case m.stale_reason when 'no timed visit' then 'remove' when 'driver changed' then 'driver'
                             else 'recompute' end,
         m.id, m.marker_date, m.vehicle_id, m.employee_id, m.minutes, m.eta_minutes,
         f.id, f.start_at, f.latitude, f.longitude, f.driver_id, f.driver_name, f.client_code
    from ops.calendar_day_markers m
    left join public.entity_source_links l
      on l.entity_type = 'calendar_day_marker' and l.source_system = 'jobber' and l.entity_id = m.id
    left join lateral public.fn_start_first_visit(m.marker_date, m.vehicle_id) f on true
   where public.fn_start_heal_enabled()
     and m.marker_type = 'start' and m.vehicle_id is not null and m.employee_id is not null
     and public.fn_start_frozen(m.marker_date, m.minutes) is not true
     and not exists (select 1 from ops.marker_jobber_claims c where c.marker_id = m.id and c.until >= now())
     and (   (m.stale_reason = 'no timed visit'
              and ((l.id is not null and l.synced_at < now() - interval '10 seconds')
                   or (l.id is null and m.created_at < now() - interval '10 minutes')))
          or (m.stale_reason = 'driver changed' and l.synced_at < now() - interval '10 seconds'
              and f.id = m.source_visit_id and f.driver_id is not null)
          or (m.stale_reason = 'first visit changed' and f.id is not null
              and l.synced_at < now() - interval '10 seconds'))
     and not exists (select 1 from ops.start_heal_attempts a
                      where a.marker_id = m.id and a.outcome <> 'healed'
                        and a.attempted_at > now() - case a.outcome
                                                       when 'no_driver' then interval '10 minutes'
                                                       when 'jobber_failed' then interval '10 minutes'
                                                       when 'failed' then interval '10 minutes'
                                                       when 'eta_unknown' then interval '1 hour'
                                                       when 'eta_implausible' then interval '1 hour'
                                                       else interval '100 years' end
                        and a.first_visit_id is not distinct from f.id
                        and a.first_start_at is not distinct from f.start_at)
   order by m.marker_date, m.id
   limit 10
$function$;

CREATE OR REPLACE FUNCTION ops.apply_start_heal(p_marker_id bigint, p_first_visit_id bigint, p_first_start_at timestamp with time zone, p_driver_id bigint, p_eta_minutes integer, p_dry_run boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'ops', 'pg_temp'
AS $function$
declare
  m         record;
  f         record;
  v_minutes integer;
  v_after   text;
  v_outcome text;
begin
  perform set_config('lock_timeout', '3s', true);
  select * into m from ops.calendar_day_markers where id = p_marker_id for update;
  if not found then return jsonb_build_object('outcome', 'gone', 'marker_id', p_marker_id); end if;
  select * into f from public.fn_start_first_visit(m.marker_date, m.vehicle_id);

  if not public.fn_start_heal_enabled() then
    v_outcome := 'off';
  elsif m.marker_type <> 'start' or m.vehicle_id is null or m.employee_id is null then   -- a typed Start heals too since 2026-11-30 (#245)
    v_outcome := 'not_derived';
  elsif m.stale_reason is distinct from 'first visit changed' then
    v_outcome := 'not_flagged';
  elsif public.fn_start_frozen(m.marker_date, m.minutes) is true then
    v_outcome := 'frozen';           -- it has begun: frozen means frozen (the judge logs it as began out of date)
  elsif f.id is null or f.id is distinct from p_first_visit_id or f.start_at is distinct from p_first_start_at
        or f.driver_id is distinct from p_driver_id then
    v_outcome := 'changed';          -- the ETA was computed for another first visit; the next run retries
  elsif f.driver_id is null then
    v_outcome := 'no_driver';
  elsif p_eta_minutes is null then
    v_outcome := 'eta_unknown';
  elsif p_eta_minutes < 1 or p_eta_minutes > 600 then
    v_outcome := 'eta_implausible';
  else
    -- 13p, exactly as the Calendar derives it: the first visit's ET minute of day - ETA - the block.
    v_minutes := extract(hour from f.start_at at time zone 'America/New_York')::integer * 60
               + extract(minute from f.start_at at time zone 'America/New_York')::integer
               - p_eta_minutes - public.fn_start_block_minutes();
    if v_minutes < 0 then
      v_outcome := 'before_midnight';
    elsif public.fn_start_frozen(m.marker_date, v_minutes) is true then
      v_outcome := 'too_late';
    else
      if p_dry_run then                -- 2026-09-24_2100: the plan only
        v_outcome := 'ready';
      else
      -- The BEFORE trigger judges the row as written. If the verdict still is not NULL, undo the write
      -- (the inner block is a savepoint) and record the refusal, so the Start backs off instead of being
      -- offered again on every kick.
      begin
        update ops.calendar_day_markers
           set minutes = v_minutes, employee_id = f.driver_id, source_visit_id = f.id,
               eta_minutes = p_eta_minutes, eta_computed_at = now()
         where id = p_marker_id
        returning stale_reason into v_after;
        if v_after is not null then
          raise exception using message = 'START_HEAL_UNRESOLVABLE';
        end if;
        v_outcome := 'healed';
      exception when raise_exception then
        if sqlerrm <> 'START_HEAL_UNRESOLVABLE' then raise; end if;
        v_outcome := 'unresolvable';
      end;
      end if;                          -- 2026-09-24_2100: end of the dry-run branch
    end if;
  end if;

  if v_outcome not in ('gone', 'changed', 'off', 'not_derived', 'not_flagged', 'frozen', 'ready') then
    insert into ops.start_heal_attempts (marker_id, first_visit_id, first_start_at, outcome, attempted_at)
    values (p_marker_id, f.id, f.start_at, v_outcome, now())
    on conflict (marker_id) do update
       set first_visit_id = excluded.first_visit_id, first_start_at = excluded.first_start_at,
           outcome = excluded.outcome, attempted_at = excluded.attempted_at;
  end if;

  return jsonb_build_object('outcome', v_outcome, 'marker_id', p_marker_id, 'marker_date', m.marker_date,
                            'vehicle_id', m.vehicle_id, 'first_visit_id', f.id,
                            'from_minutes', m.minutes, 'to_minutes', v_minutes,
                            'from_employee_id', m.employee_id, 'to_employee_id', f.driver_id,
                            'eta_minutes', p_eta_minutes);
end
$function$;

-- The pre-#245 verdict and healer, as controls for the VERIFY below (session-only copies, dropped after it).
CREATE FUNCTION pg_temp.old_fn_start_verdict(p_marker_date date, p_vehicle_id bigint, p_employee_id bigint, p_source_visit_id bigint, p_minutes integer, p_eta_minutes integer)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select case
           when f.id is null then 'no timed visit'
           when p_eta_minutes is not null     -- DERIVED only: a hand-typed minute belongs to the user
                and (f.id is distinct from p_source_visit_id
                     or date_trunc('minute', f.start_at at time zone 'America/New_York') is distinct from
                        (p_marker_date + make_interval(mins => p_minutes + p_eta_minutes
                                                               + public.fn_start_block_minutes())))
             then 'first visit changed'
           when f.driver_id is distinct from p_employee_id then 'driver changed'
         end
    from (select 1) one
    left join lateral public.fn_start_first_visit(p_marker_date, p_vehicle_id) f on true
$function$;

CREATE FUNCTION pg_temp.old_apply_start_heal(p_marker_id bigint, p_first_visit_id bigint, p_first_start_at timestamp with time zone, p_driver_id bigint, p_eta_minutes integer, p_dry_run boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'ops', 'pg_temp'
AS $function$
declare
  m         record;
  f         record;
  v_minutes integer;
  v_after   text;
  v_outcome text;
begin
  perform set_config('lock_timeout', '3s', true);
  select * into m from ops.calendar_day_markers where id = p_marker_id for update;
  if not found then return jsonb_build_object('outcome', 'gone', 'marker_id', p_marker_id); end if;
  select * into f from public.fn_start_first_visit(m.marker_date, m.vehicle_id);

  if not public.fn_start_heal_enabled() then
    v_outcome := 'off';
  elsif m.marker_type <> 'start' or m.vehicle_id is null or m.employee_id is null or m.eta_minutes is null then
    v_outcome := 'not_derived';
  elsif m.stale_reason is distinct from 'first visit changed' then
    v_outcome := 'not_flagged';
  elsif public.fn_start_frozen(m.marker_date, m.minutes) is true then
    v_outcome := 'frozen';           -- it has begun: frozen means frozen (the judge logs it as began out of date)
  elsif f.id is null or f.id is distinct from p_first_visit_id or f.start_at is distinct from p_first_start_at
        or f.driver_id is distinct from p_driver_id then
    v_outcome := 'changed';          -- the ETA was computed for another first visit; the next run retries
  elsif f.driver_id is null then
    v_outcome := 'no_driver';
  elsif p_eta_minutes is null then
    v_outcome := 'eta_unknown';
  elsif p_eta_minutes < 1 or p_eta_minutes > 600 then
    v_outcome := 'eta_implausible';
  else
    -- 13p, exactly as the Calendar derives it: the first visit's ET minute of day - ETA - the block.
    v_minutes := extract(hour from f.start_at at time zone 'America/New_York')::integer * 60
               + extract(minute from f.start_at at time zone 'America/New_York')::integer
               - p_eta_minutes - public.fn_start_block_minutes();
    if v_minutes < 0 then
      v_outcome := 'before_midnight';
    elsif public.fn_start_frozen(m.marker_date, v_minutes) is true then
      v_outcome := 'too_late';
    else
      if p_dry_run then                -- 2026-09-24_2100: the plan only
        v_outcome := 'ready';
      else
      -- The BEFORE trigger judges the row as written. If the verdict still is not NULL, undo the write
      -- (the inner block is a savepoint) and record the refusal, so the Start backs off instead of being
      -- offered again on every kick.
      begin
        update ops.calendar_day_markers
           set minutes = v_minutes, employee_id = f.driver_id, source_visit_id = f.id,
               eta_minutes = p_eta_minutes, eta_computed_at = now()
         where id = p_marker_id
        returning stale_reason into v_after;
        if v_after is not null then
          raise exception using message = 'START_HEAL_UNRESOLVABLE';
        end if;
        v_outcome := 'healed';
      exception when raise_exception then
        if sqlerrm <> 'START_HEAL_UNRESOLVABLE' then raise; end if;
        v_outcome := 'unresolvable';
      end;
      end if;                          -- 2026-09-24_2100: end of the dry-run branch
    end if;
  end if;

  if v_outcome not in ('gone', 'changed', 'off', 'not_derived', 'not_flagged', 'frozen', 'ready') then
    insert into ops.start_heal_attempts (marker_id, first_visit_id, first_start_at, outcome, attempted_at)
    values (p_marker_id, f.id, f.start_at, v_outcome, now())
    on conflict (marker_id) do update
       set first_visit_id = excluded.first_visit_id, first_start_at = excluded.first_start_at,
           outcome = excluded.outcome, attempted_at = excluded.attempted_at;
  end if;

  return jsonb_build_object('outcome', v_outcome, 'marker_id', p_marker_id, 'marker_date', m.marker_date,
                            'vehicle_id', m.vehicle_id, 'first_visit_id', f.id,
                            'from_minutes', m.minutes, 'to_minutes', v_minutes,
                            'from_employee_id', m.employee_id, 'to_employee_id', f.driver_id,
                            'eta_minutes', p_eta_minutes);
end
$function$;

-- VERIFY, rolled back: everything inside the inner block is undone by the sentinel exception at its end.
-- Fixture: real truck days with no Start (measured 2026-11-30): Moises (1) on Thu Dec 3, first visit 8791 at 8:30 PM ET,
-- driver 40; truck 3 on Fri Dec 4, first visit 6785 at 6:30 AM ET, driver 1. Controls: the old verdict and the old
-- apply_start_heal, copied into pg_temp from the pre-#245 bodies, must NOT flag or heal the typed Start.
do $verify$
declare
  v_typed bigint; v_derived bigint; m record; v text; v_old text; p jsonb; p_old jsonb; f record;
begin
  if (select proacl::text from pg_proc where oid = 'public.fn_start_verdict(date,bigint,bigint,bigint,integer,integer,timestamp with time zone)'::regprocedure)
     is distinct from '{postgres=X/postgres}' then
    raise exception 'VERIFY: fn_start_verdict grants are not postgres only';
  end if;
  if to_regprocedure('public.fn_start_verdict(date,bigint,bigint,bigint,integer,integer)') is not null then
    raise exception 'VERIFY: the 6-argument fn_start_verdict still exists';
  end if;
  begin
    perform set_config('app.suppress_marker_push', 'on', true);
    -- A. a TYPED Start (no ETA) at 8:30 PM: the trigger snapshots its first visit; not flagged.
    insert into ops.calendar_day_markers (marker_date, marker_type, minutes, vehicle_id, employee_id)
    values ('2026-12-03', 'start', 1230, 1, 40) returning id into v_typed;
    select * into m from ops.calendar_day_markers where id = v_typed;
    if m.source_visit_id is distinct from 8791 or m.source_start_at is distinct from '2026-12-04T01:30:00Z'::timestamptz then
      raise exception 'VERIFY A: snapshot % % (want 8791 2026-12-04 01:30Z)', m.source_visit_id, m.source_start_at;
    end if;
    if m.stale_reason is not null then raise exception 'VERIFY A: typed Start flagged at once (%)', m.stale_reason; end if;
    -- B. a WORKED-OUT Start on truck 3 (6:30 AM - 20 - 30 = 5:40 AM): no snapshot, not flagged.
    insert into ops.calendar_day_markers (marker_date, marker_type, minutes, vehicle_id, employee_id, source_visit_id, eta_minutes, eta_computed_at)
    values ('2026-12-04', 'start', 340, 3, 1, 6785, 20, now()) returning id into v_derived;
    select * into m from ops.calendar_day_markers where id = v_derived;
    if m.source_start_at is not null or m.stale_reason is not null then
      raise exception 'VERIFY B: worked-out Start % %', m.source_start_at, m.stale_reason;
    end if;
    -- C. a driver-only edit keeps the typed snapshot.
    update ops.calendar_day_markers set employee_id = 40 where id = v_typed;
    select * into m from ops.calendar_day_markers where id = v_typed;
    if m.source_start_at is distinct from '2026-12-04T01:30:00Z'::timestamptz then raise exception 'VERIFY C: snapshot lost'; end if;
    -- D. both first visits move 30 minutes later; the judge flags BOTH Starts.
    update public.visits set start_at = start_at + interval '30 minutes', end_at = end_at + interval '30 minutes' where id in (8791, 6785);
    perform ops.fn_judge_starts(array['2026-12-03', '2026-12-04']::date[]);
    select * into m from ops.calendar_day_markers where id = v_typed;
    if m.stale_reason is distinct from 'first visit changed' then raise exception 'VERIFY D: typed Start not flagged (%)', m.stale_reason; end if;
    v_old := pg_temp.old_fn_start_verdict(m.marker_date, m.vehicle_id, m.employee_id, m.source_visit_id, m.minutes, m.eta_minutes);
    if v_old is not null then raise exception 'VERIFY D control: the old verdict flags the typed Start too (%), so the test proves nothing', v_old; end if;
    select * into m from ops.calendar_day_markers where id = v_derived;
    if m.stale_reason is distinct from 'first visit changed' then raise exception 'VERIFY D: worked-out Start not flagged (%)', m.stale_reason; end if;
    v_old := pg_temp.old_fn_start_verdict(m.marker_date, m.vehicle_id, m.employee_id, m.source_visit_id, m.minutes, m.eta_minutes);
    if v_old is distinct from 'first visit changed' then raise exception 'VERIFY D: worked-out verdict changed (old %)', v_old; end if;
    -- E. the healer: a recompute candidate (with a Jobber link older than 10 s), then a ready plan with the worked-out minute.
    insert into public.entity_source_links (entity_type, entity_id, source_system, source_id, synced_at)
    values ('calendar_day_marker', v_typed, 'jobber', 'Z2lkOi8vSm9iYmVyL1Rhc2svMjQ1MDAwMDAw', now() - interval '1 minute');
    if not exists (select 1 from ops.start_heal_candidates() c where c.marker_id = v_typed and c.kind = 'recompute') then
      raise exception 'VERIFY E: the typed Start is not a recompute candidate';
    end if;
    select * into f from public.fn_start_first_visit('2026-12-03', 1);
    p := ops.apply_start_heal(v_typed, f.id, f.start_at, f.driver_id, 26, true);
    if p->>'outcome' <> 'ready' or (p->>'to_minutes')::int <> 1204 then raise exception 'VERIFY E: plan %', p; end if;   -- 9:00 PM (1260) - 26 - 30
    p_old := pg_temp.old_apply_start_heal(v_typed, f.id, f.start_at, f.driver_id, 26, true);
    if p_old->>'outcome' <> 'not_derived' then raise exception 'VERIFY E control: the old healer answers % (want not_derived)', p_old->>'outcome'; end if;
    -- F. the heal itself: worked out again, no snapshot, not flagged.
    p := ops.apply_start_heal(v_typed, f.id, f.start_at, f.driver_id, 26, false);
    select * into m from ops.calendar_day_markers where id = v_typed;
    if p->>'outcome' <> 'healed' or m.minutes <> 1204 or m.eta_minutes <> 26 or m.source_start_at is not null or m.stale_reason is not null then
      raise exception 'VERIFY F: % minutes % eta % snapshot % stale %', p->>'outcome', m.minutes, m.eta_minutes, m.source_start_at, m.stale_reason;
    end if;
    -- G. a typed Start whose first visit moves again is flagged again.
    update ops.calendar_day_markers set minutes = 1250, eta_minutes = null, eta_computed_at = null where id = v_typed;
    select * into m from ops.calendar_day_markers where id = v_typed;
    select * into f from public.fn_start_first_visit('2026-12-03', 1);   -- at 9:00 PM 8791 ties with an earlier id, which wins
    if m.source_visit_id is distinct from f.id or m.source_start_at is distinct from f.start_at or m.stale_reason is not null then
      raise exception 'VERIFY G: retyped % % % (first visit %)', m.source_visit_id, m.source_start_at, m.stale_reason, f.id;
    end if;
    update public.visits set start_at = start_at + interval '5 hours', end_at = end_at + interval '5 hours' where id = f.id;
    perform ops.fn_judge_starts(array['2026-12-03']::date[]);
    select * into m from ops.calendar_day_markers where id = v_typed;
    if m.stale_reason is distinct from 'first visit changed' then raise exception 'VERIFY G: moved first visit not flagged (%)', m.stale_reason; end if;
    raise exception 'VERIFY_ROLLBACK';
  exception when raise_exception then
    if sqlerrm <> 'VERIFY_ROLLBACK' then raise; end if;
  end;
  if exists (select 1 from ops.calendar_day_markers where marker_date in ('2026-12-03', '2026-12-04'))
     or (select start_at from public.visits where id = 8791) <> '2026-12-04T01:30:00Z'::timestamptz
     or exists (select 1 from public.entity_source_links where entity_type = 'calendar_day_marker' and source_id = 'Z2lkOi8vSm9iYmVyL1Rhc2svMjQ1MDAwMDAw') then
    raise exception 'VERIFY: the test left something behind';
  end if;
  raise notice 'VERIFY ok: typed Start snapshots, flags, is a candidate, heals; old bodies do not; worked-out Starts unchanged';
end $verify$;

drop function pg_temp.old_fn_start_verdict(date,bigint,bigint,bigint,integer,integer);
drop function pg_temp.old_apply_start_heal(bigint,bigint,timestamp with time zone,bigint,integer,boolean);

commit;
