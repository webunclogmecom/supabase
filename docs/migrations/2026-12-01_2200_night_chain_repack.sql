-- 2026-12-01_2200_night_chain_repack.sql
-- Trello #255 (https://trello.com/c/Htly7kE8), build step 6: the route follows every change, switched OFF.
-- Fred, 2026-12-01: "go ahead with the fix and step 6". Plan: Building Apps/Ops Portal/docs/specs/2026-11-30-255-night-shift-view-plan.md,
-- rules P2, P3, P4, M9, M10, M11 and section 12 (two health items). Nothing here acts while night_chain_mode is 'off' (today).
--
-- WHAT (every function body below that already existed is its LIVE body, md5-guarded, with anchored edits only):
--  P2/P3 fan-out + re-pack: ops.request_night_chain_push(shift_date, truck, skip, with_start) makes Jobber follow one truck-night: each
--        place still to send whose slot differs from the SENT record gets one schedule-only push (the visit is marked pending first,
--        rows locked by someone else are skipped, a visit a person moved in Jobber after our last send is left for the drift run).
--        Callers: trigger trg_zz_night_chain_fanout (AFTER UPDATE statement on public.visits, transition tables: the old and new
--        truck-nights of rows whose date, times, truck, status, deletion or source changed); trg_zz_night_chain_link_fanout (a
--        Calendar visit's first Jobber link makes it a member of its route, so its neighbours follow); trg_zz_night_start_fanout
--        (a night Start placed, moved or removed). No INSERT trigger on visits: a new visit is not a member until it is linked.
--        A changed row whose own trigger asked a schedule push, or written under app.suppress_jobber_push, is not pushed again.
--  M9:   ops.fn_marker_push_stamp honours app.marker_chain_repack = 'on', so the re-pack's touch of a night Start stamps it and the
--        retry net carries a failed send.
--  M10:  public.fn_night_has_finished_stop + public.fn_night_start_held; ops.marker_shift_decide answers 'blocked' once a stop of
--        the night is finished; health item 4 of log_start_flags_health gets the frozen test.
--  M11:  public.fn_marker_has_task: a night End or Dump has no Jobber Task (pick 3), by its own minute, behind night_chain_mode
--        ('test' = only a night holding 112-YA visits and nothing else). ops.save_day_marker_step lets such a marker commit with no
--        Task and drops its link; health item 2 leaves it out. The saga (edge) reads the same function.
--  Health: public.fn_night_chain_stale_items(as_of) -> log_jobber_sync_health (a route visit whose last send differs from its place
--        for 45 minutes); fn_notification_health_items gains night_post_missing (15 minutes, the drift run's own post rule).
-- Not here, on purpose: the drift run needs no re-pack call (a difference it finds never moves a neighbour); jobber-push-visit is
-- unchanged (the link trigger re-packs after a create). A drawer save that moves a night visit's time AND truck at once leaves its
-- Jobber place for the drift run's Rule B (within 30 minutes; the 45-minute item would show it).
--
-- Rule 8: no new table. Grants: every new function revoked from PUBLIC, anon, authenticated; service_role where the saga calls it.
-- Locks: CREATE TRIGGER on public.visits and public.entity_source_links takes SHARE ROW EXCLUSIVE (blocks writes, not reads) until
-- COMMIT; the transaction holds only DDL and cheap checks; lock_timeout 3 s. Rollback: 2026-12-01_rollback_night_chain_repack.sql.
-- Proof: scripts/checks/night_repack_check.mjs (rolled-back 112-YA fixtures, --with this file, --control the old stamp trigger).

BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE f text := '';
BEGIN
  IF md5(pg_get_functiondef('ops.fn_marker_push_stamp()'::regprocedure)) <> 'ec137fb7df151bcac651d5d65fe39997' THEN f := f || ' ops.fn_marker_push_stamp()'; END IF;
  IF md5(pg_get_functiondef('ops.marker_shift_decide(jsonb)'::regprocedure)) <> '20c601755b05160124411d307cd03a16' THEN f := f || ' ops.marker_shift_decide(jsonb)'; END IF;
  IF md5(pg_get_functiondef('ops.save_day_marker_step(text,bigint,uuid,jsonb,jsonb,jsonb,jsonb)'::regprocedure)) <> '1b3771c8d665ba0662d739663c2180cb' THEN f := f || ' ops.save_day_marker_step(text,bigint,uuid,jsonb,jsonb,jsonb,jsonb)'; END IF;
  IF md5(pg_get_functiondef('public.log_start_flags_health()'::regprocedure)) <> 'fadc3a090add0d4a45bfcf91192c1f3b' THEN f := f || ' public.log_start_flags_health()'; END IF;
  IF md5(pg_get_functiondef('public.log_jobber_sync_health()'::regprocedure)) <> 'e145cbccb587da7ffb3e7c4f87d611ce' THEN f := f || ' public.log_jobber_sync_health()'; END IF;
  IF md5(pg_get_functiondef('public.fn_notification_health_items(jsonb,timestamp with time zone)'::regprocedure)) <> 'bad7a7645039e3e2c5779bf72738c44a' THEN f := f || ' public.fn_notification_health_items(jsonb,timestamp with time zone)'; END IF;
  IF f <> '' THEN RAISE EXCEPTION 'changed since read, re-read the live bodies:%', f; END IF;
END $guard$;

-- ==== the six edited bodies ====
CREATE OR REPLACE FUNCTION ops.fn_marker_push_stamp()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
begin
  -- A write made under app.suppress_marker_push never reached Jobber on purpose: leave the stamp as it
  -- was (NULL on an insert) so ops.retry_marker_pushes does not send it later.
  if coalesce(current_setting('app.suppress_marker_push', true), 'off') = 'on'
     and coalesce(current_setting('app.marker_push_verified', true), 'off') <> 'on' then   -- 2026-09-24_2100
    NEW.push_changed_at := case when tg_op = 'INSERT' then null else OLD.push_changed_at end;
  elsif tg_op = 'INSERT' then
    NEW.push_changed_at := now();
  elsif coalesce(current_setting('app.marker_chain_repack', true), 'off') = 'on' then   -- #255 M9 (2026-12-01_2200): the re-pack's door
    NEW.push_changed_at := now();
  elsif NEW.marker_date is distinct from OLD.marker_date
     or NEW.marker_type is distinct from OLD.marker_type
     or NEW.minutes     is distinct from OLD.minutes
     or NEW.vehicle_id  is distinct from OLD.vehicle_id
     or NEW.employee_id is distinct from OLD.employee_id
     or NEW.dump_site   is distinct from OLD.dump_site then
    NEW.push_changed_at := now();
  else
    NEW.push_changed_at := OLD.push_changed_at;
  end if;
  return NEW;
end
$function$;

CREATE OR REPLACE FUNCTION ops.marker_shift_decide(p_values jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
-- The server's decision for a NEW Start (M2, M5): night only for a Start by truck whose first visit is a night visit and while
-- night_start_mode allows it; then the Start is that night's first visit minus the drive (eta_minutes), with no block, on
-- the wall clock (it may land on the evening before a first visit after midnight). A Start typed by hand (no eta) keeps its
-- minute. Anything else, and every Start while the switch is off: 'day', exactly as before.
DECLARE
  v_date date := nullif(p_values ->> 'marker_date', '')::date;
  v_truck bigint := nullif(p_values ->> 'vehicle_id', '')::bigint;
  v_src bigint := nullif(p_values ->> 'source_visit_id', '')::bigint;
  v_eta integer := nullif(p_values ->> 'eta_minutes', '')::integer;
  v_min integer := nullif(p_values ->> 'minutes', '')::integer;
  v_shift_date date;
  f record;
  v_local timestamp;
BEGIN
  IF p_values ->> 'marker_type' IS DISTINCT FROM 'start' OR v_truck IS NULL OR v_date IS NULL THEN
    RETURN jsonb_build_object('shift', 'day');
  END IF;
  IF v_src IS NULL THEN SELECT x.id INTO v_src FROM public.fn_start_first_visit(v_date, v_truck) x; END IF;
  IF v_src IS NULL OR NOT public.fn_night_start_on(v_src) THEN RETURN jsonb_build_object('shift', 'day'); END IF;
  SELECT sh.shift_date INTO v_shift_date FROM public.visits v
    CROSS JOIN LATERAL public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh WHERE v.id = v_src;
  SELECT x.* INTO f FROM public.fn_night_first_visit(v_shift_date, v_truck) x;
  IF f.id IS NULL THEN RETURN jsonb_build_object('shift', 'day'); END IF;
  -- #255 M10 (2026-12-01_2200): once a stop of the night is finished, its Start can no longer be placed
  IF public.fn_night_has_finished_stop(v_shift_date, v_truck) THEN
    RETURN jsonb_build_object('shift', 'night', 'blocked', 'A stop of this night is already finished, so its Start can no longer be placed.');
  END IF;
  IF v_eta IS NOT NULL THEN
    v_local := (f.start_at AT TIME ZONE 'America/New_York') - make_interval(mins => v_eta);
    v_date := v_local::date;
    v_min := (extract(hour FROM v_local) * 60 + extract(minute FROM v_local))::integer;
  END IF;
  RETURN jsonb_build_object('shift', 'night', 'marker_date', v_date, 'minutes', v_min, 'source_visit_id', f.id,
    'shift_date', CASE WHEN v_min < 720 THEN v_date - 1 ELSE v_date END);
END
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
                             'source_visit_id', 'eta_minutes', 'eta_computed_at', 'shift']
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
                                          source_visit_id, eta_minutes, eta_computed_at, shift)
    values (v->>'marker_type', (v->>'marker_date')::date, (v->>'minutes')::smallint, v->>'dump_site',
            (v->>'vehicle_id')::bigint, (v->>'employee_id')::bigint, (v->>'source_visit_id')::bigint,
            (v->>'eta_minutes')::integer, (v->>'eta_computed_at')::timestamptz,
            coalesce(nullif(v->>'shift', ''), 'day'))   -- #255: the saga's decision (ops.marker_shift_decide), never the page's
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
      -- #255 M11 (2026-12-01_2200): a night End or Dump has no Jobber Task, so it needs none to commit
      if p_task is null and public.fn_marker_has_task(v_after.marker_type, v_after.marker_date, v_after.minutes, v_after.vehicle_id, v_after.employee_id)
                        and (v_after.marker_date is distinct from m.marker_date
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
  -- #255 M11: a marker moved into the night as an End or Dump loses its Task (the saga deleted it in Jobber first)
  elsif p_op = 'relink' or (p_op = 'update' and not public.fn_marker_has_task(v_after.marker_type, v_after.marker_date,
                                                                             v_after.minutes, v_after.vehicle_id, v_after.employee_id)) then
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

CREATE OR REPLACE FUNCTION public.log_start_flags_health()
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public', 'ops', 'pg_temp'
AS $function$
declare
  n       integer;
  v_items jsonb;
  v_today date := (now() at time zone 'America/New_York')::date;
  v_heal  boolean := public.fn_start_heal_enabled();
begin
  with l as (
    select * from public.entity_source_links where entity_type = 'calendar_day_marker' and source_system = 'jobber'
  ),
  mk as (
    select m.*, coalesce(v.name, 'no truck') as truck, e.full_name as driver,
           to_char(m.marker_date, 'Dy Mon FMDD') as day,
           to_char(date '2000-01-01' + make_interval(mins => m.minutes), 'FMHH12:MI AM') as at_time,
           case m.marker_type when 'start' then 'Start of day' when 'end' then 'End of day'
                              when 'dump' then 'Dump' else m.marker_type end as what
      from ops.calendar_day_markers m
      left join public.vehicles v on v.id = m.vehicle_id
      left join public.employees e on e.id = m.employee_id
  ),
  f as (
    -- 1. a truck Start still out of date 30 minutes after it was flagged (keyed by day + truck)
    select jsonb_build_object(
             'kind', 'start_unhealed:' || mk.marker_date || ':' || mk.vehicle_id,
             'issue', 'start_out_of_date',
             'reason', format('Truck %s, %s: the Start of day (%s, %s) has been out of date since %s ET because %s%s.',
                              mk.truck, mk.day, mk.at_time, coalesce(mk.driver, 'no driver'),
                              to_char(mk.stale_since at time zone 'America/New_York', 'FMHH12:MI AM'),
                              case when mk.stale_reason = 'no timed visit' then 'the truck has no visit with a set time left'
                                   when mk.stale_reason = 'first visit changed' then 'its first visit changed'
                                   when fv.driver_id is null then 'its first visit has no driver'
                                   when fv.id is distinct from mk.source_visit_id then 'its first visit is now another visit, with another driver'
                                   else 'the first visit has another driver' end,
                              case when not v_heal then ', and automatic fixing is switched off'
                                   when mk.stale_reason = 'driver changed' and fv.driver_id is null then ''
                                   when mk.stale_reason = 'driver changed' and fv.id is distinct from mk.source_visit_id
                                     then ', so a person has to choose (the Start''s time was typed by hand)'
                                   when a.outcome = 'no_driver' then ', and the new first visit has no driver'
                                   when a.outcome = 'eta_unknown' then ', and the drive time from the yard could not be computed'
                                   when a.outcome = 'eta_implausible' then ', and the drive time from the yard came back implausible'
                                   when a.outcome = 'before_midnight' then ', and the drive plus the 30-minute block would start before midnight'
                                   when a.outcome = 'too_late' then ', and the new start time has already passed'
                                   when a.outcome = 'unresolvable' then ', and the recompute could not make it match its first visit'
                                   when a.outcome = 'jobber_failed' then ', and Jobber did not accept the change (it is tried again every 10 minutes)'
                                   when a.outcome = 'failed' then ', and the automatic fix failed (sync_log start-flags-heal has the error; it is tried again every 10 minutes)'
                                   when not exists (select 1 from public.sync_log s
                                                         where s.sync_source = 'start-flags-heal'
                                                           and s.details->>'action' = 'recompute_run'
                                                           and s.started_at > mk.stale_since)
                                     then ', and the automatic fixing has not run since (check that heal-day-starts is deployed and the edge_invoke_service_key vault secret exists)'
                                   else ', and it was not fixed automatically' end),
             'what_to_do', case when mk.stale_reason = 'driver changed' and fv.driver_id is null
                                  then 'Put a driver on that visit, or Remove the Start in the Calendar.'
                                else 'Open that day in the Calendar and use Recompute, Update driver or Remove on the Start.' end,
             'marker_id', mk.id, 'marker_date', mk.marker_date, 'vehicle_id', mk.vehicle_id) as item
      from mk
      left join ops.start_heal_attempts a on a.marker_id = mk.id
      left join lateral public.fn_start_first_visit(mk.marker_date, mk.vehicle_id) fv on true
     where mk.marker_type = 'start' and mk.vehicle_id is not null and mk.stale_reason is not null
       and mk.marker_date >= v_today and mk.stale_since < now() - interval '30 minutes'
    union all
    -- 2. a marker that never reached Jobber
    select jsonb_build_object(
             'kind', 'marker_task_missing:' || mk.id,
             'issue', 'marker_not_in_jobber',
             'reason', format('The %s on %s at %s (%s, %s) has no Jobber Task: the push that creates it did not complete.',
                              mk.what, mk.day, mk.at_time, mk.truck, coalesce(mk.driver, 'no driver')),
             'what_to_do', 'Delete the marker in the Calendar and place it again. If it happens again, tell Fred.',
             'marker_id', mk.id, 'marker_date', mk.marker_date)
      from mk
     where mk.marker_date >= v_today and mk.created_at < now() - interval '10 minutes'
       and not exists (select 1 from l where l.entity_id = mk.id)
       and public.fn_marker_has_task(mk.marker_type, mk.marker_date, mk.minutes, mk.vehicle_id, mk.employee_id)   -- #255 M11
    union all
    -- 3. a Task whose marker is gone, after a retry has already tried and failed to delete it
    select jsonb_build_object(
             'kind', 'marker_task_orphan:' || l.id,
             'issue', 'marker_task_not_deleted',
             'reason', format('The Jobber Task "%s" belongs to a marker that was removed, and deleting it failed (%s tries). It may still be on the crew''s Jobber schedule.',
                              coalesce(l.source_name, 'with no title'), coalesce(r.attempts, 0)),
             'what_to_do', 'Delete that Task in Jobber by hand. The retry that runs every 6 hours then removes the link.',
             'link_id', l.id, 'marker_id', l.entity_id)
      from l
      join ops.marker_push_retries r on r.kind = 'delete' and r.ref_id = l.id and r.armed_at = l.synced_at
     where not exists (select 1 from ops.calendar_day_markers m where m.id = l.entity_id)
       and r.attempts >= 1 and r.last_attempt_at < now() - interval '4 minutes'
    union all
    -- 4. a marker that changed after its last successful push and was still not updated after the retries
    select jsonb_build_object(
             'kind', 'marker_task_out_of_date:' || mk.id,
             'issue', 'marker_task_not_updated',
             'reason', format('The %s on %s (%s, %s) changed at %s ET but its Jobber Task was not updated, so the crew sees the old version.',
                              mk.what, mk.day, mk.truck, coalesce(mk.driver, 'no driver'),
                              to_char(mk.push_changed_at at time zone 'America/New_York', 'FMHH12:MI AM')),
             'what_to_do', 'Check the Task in Jobber. If it is missing, delete the marker in the Calendar and place it again.',
             'marker_id', mk.id, 'marker_date', mk.marker_date)
      from mk join l on l.entity_id = mk.id
     where mk.marker_date >= v_today and mk.push_changed_at > l.synced_at
       and mk.push_changed_at < now() - interval '20 minutes'
       and public.fn_start_frozen(mk.marker_date, mk.minutes) is not true   -- #255 M10: a held marker is left alone, as the retry net does
    union all
    -- 4b. a change sent to Jobber and never committed, still not repaired after 20 minutes (2026-09-24_2100)
    select jsonb_build_object(
             'kind', 'marker_sync_interrupted:' || c.marker_id,
             'issue', 'marker_sync_interrupted',
             'reason', case when mk.id is null
                           then format('A marker (id %s) was removed while its Jobber Task was being changed, at %s ET, and the Task may still be on the crew''s Jobber schedule.',
                                       c.marker_id, to_char(c.first_claimed_at at time zone 'America/New_York', 'FMHH12:MI AM'))
                           else format('A change to the %s on %s (%s, %s) was being sent to Jobber at %s ET and did not finish, so Jobber may show another version than the Calendar.',
                                       mk.what, mk.day, mk.truck, coalesce(mk.driver, 'no driver'),
                                       to_char(c.first_claimed_at at time zone 'America/New_York', 'FMHH12:MI AM')) end,
             'what_to_do', 'Open that day in the Calendar and check the marker against Jobber; save it again if they differ. If it keeps happening, tell Fred.',
             'marker_id', c.marker_id)
      from ops.marker_jobber_claims c
      left join mk on mk.id = c.marker_id
     where c.first_claimed_at < now() - interval '20 minutes'
    union all
    -- 5. errors in the last 26 hours (a Start that began while out of date is one of them)
    select jsonb_build_object(
             'kind', 'start_errors:' || s.sync_source,
             'issue', 'start_errors',
             'reason', format('%s problem(s) in the last 26 hours in %s. The latest: %s',
                              s.n, case s.sync_source when 'start-flags-heal' then 'the automatic Start of day fixing'
                                                      when 'start-flags-judge' then 'the Start of day checker'
                                                      when 'start-recheck-queue' then 'the Start of day queue'
                                                      else 'the Jobber Task retry' end,
                              s.last_msg),
             'what_to_do', 'Read public.sync_log for sync_source ' || s.sync_source || ' (status error).',
             'count', s.n)
      from (select sl.sync_source, count(*) as n,
                   (array_agg(coalesce(sl.error_details->>'message', sl.details->>'error', sl.status)
                              order by sl.started_at desc))[1] as last_msg
              from public.sync_log sl
             where sl.sync_source in ('start-flags-heal', 'start-flags-judge', 'start-recheck-queue', 'start-flags-push-retry')
               and sl.status in ('error', 'partial')
               and coalesce(sl.details->>'action', '') <> 'froze_while_stale'
               and sl.started_at > now() - interval '26 hours'
             group by sl.sync_source) s
    union all
    -- 5b. each Start that began while it was still out of date, one item per incident (a per-source key
    --     would email the first one and then swallow every later one for a week)
    select jsonb_build_object(
             'kind', 'start_began_out_of_date:' || x.marker_id || ':' || x.marker_date,
             'issue', 'start_began_out_of_date',
             'reason', x.msg,
             'what_to_do', 'Check that crew''s Day Start Task in Jobber and tell them the right time if it is still wrong.',
             'marker_id', x.marker_id, 'marker_date', x.marker_date)
      from (select distinct on (sl.details->>'marker_id', sl.details->>'marker_date')
                   sl.details->>'marker_id' as marker_id, sl.details->>'marker_date' as marker_date,
                   sl.error_details->>'message' as msg
              from public.sync_log sl
             where sl.sync_source = 'start-flags-judge' and sl.details->>'action' = 'froze_while_stale'
               and sl.started_at > now() - interval '26 hours'
             order by sl.details->>'marker_id', sl.details->>'marker_date', sl.started_at desc) x
    union all
    -- 5c. the retry sweep itself has stopped (then items 3 and 4 could never appear)
    select jsonb_build_object(
             'kind', 'start_push_retry_not_running',
             'issue', 'start_push_retry_not_running',
             'reason', 'The Jobber Task retry (cron start-push-retry) has not completed a run in the last 30 minutes, so a failed Task push would not be re-sent.',
             'what_to_do', 'Check cron.job_run_details for start-push-retry.')
     where not exists (select 1 from cron.job_run_details d join cron.job j on j.jobid = d.jobid
                        where j.jobname = 'start-push-retry' and d.status = 'succeeded'
                          and d.end_time > now() - interval '30 minutes')
       and exists (select 1 from cron.job j where j.jobname = 'start-push-retry'
                     and j.jobid in (select jobid from cron.job_run_details))
    union all
    -- 6. the judge is switched off, so nothing is checked or fixed (and items 1-4 read as clear)
    select jsonb_build_object(
             'kind', 'start_recheck_disabled',
             'issue', 'start_recheck_disabled',
             'reason', 'Start of day checking is switched off (app_config start_recheck_enabled), so no Start is checked or fixed.',
             'what_to_do', 'Set public.app_config start_recheck_enabled back to true.')
     where not public.fn_start_recheck_enabled()
    union all
    -- 7. a marker's Jobber Task lost its link and was imported as a Calendar Task (a duplicate)
    select jsonb_build_object(
             'kind', 'marker_task_leaked:' || t.id,
             'issue', 'marker_task_duplicate',
             'reason', format('A Jobber Task made for a route marker ("%s" on %s) was imported as a Calendar Task, so the crew may see it twice.',
                              t.title, to_char(t.task_date, 'Dy Mon FMDD')),
             'what_to_do', 'Delete the extra Task in Jobber; the Calendar Task then disappears on the next poll.',
             'calendar_task_id', t.id)
      from ops.calendar_tasks t
     where t.instructions like 'Route marker from the UnclogMe Visit Calendar%'
       and t.task_date >= v_today - 30
  )
  select count(*), coalesce(jsonb_agg(item order by item->>'kind'), '[]'::jsonb) into n, v_items from f;

  insert into public.sync_log (sync_source, started_at, finished_at, rows_errored, status, details)
  values ('start-flags-health', clock_timestamp(), clock_timestamp(), n,
          case when n > 0 then 'attention' else 'ok' end,
          jsonb_build_object('count', n, 'items', v_items));
  return n;
end
$function$;

CREATE OR REPLACE FUNCTION public.log_jobber_sync_health()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'sync', 'pg_temp'
AS $function$
declare
  v_items    jsonb := '[]'::jsonb;
  v_conflict int := 0;
  v_stuck    int := 0;
  v_skipped  int := 0;
  v_total    int := 0;
  v_chain_stale int := 0;    -- #255 (2026-12-01_2200)
  v_chain_rows  jsonb;
  v_drift_visit_completion_lost      int := 0;
  v_drift_visit_crew                 int := 0;
  v_unresolvable_jobber_user_90d     int := 0;
  v_orphan_visit_shadow_match        int := 0;
  v_drift_client_archived_not_inactive int := 0;
  v_drift_client_inactive_not_archived_unpinned int := 0;
  v_drift_client_inactive_not_archived_pinned int := 0;
  v_drift_client_class_unpinned      int := 0;
  v_drift_client_class_pinned        int := 0;
  v_drift_client_name                int := 0;
  v_drift_property_grease_trap_jobber_only int := 0;
  v_drift_property_grease_trap_both_set int := 0;
  v_drift_property_grease_trap_ours_only int := 0;
  v_drift_property_lock_box          int := 0;
  v_shadow_seeded_never_adopted      int := 0;
  v_ss_failed  int := 0;
  v_ss_stalled int := 0;
  v_ss_stuck   int := 0;
  v_ss_crash   int := 0;
  v_bill_verdict   text;
  v_bill_observed  int := 0;
  v_bill_drift     int := 0;
  v_bill_unmapped  int := 0;
  v_bill_neverconf int := 0;
  v_bill_ids       bigint[] := '{}';
  v_link_orphans   int := 0;
  v_link_legacy    int := 0;
  v_link_shown     int := 0;
  v_tank_verdict   text;      -- M7
  v_tank_flags     jsonb;     -- M7
begin
  -- 1. A conflict the sync recorded and nobody has decided. This is the whole point of the
  --    mechanism: both sides moved, so it refused to guess. Refusing to guess is correct;
  --    refusing to guess in silence is the defect.
  with c as (
    select jsonb_build_object(
             'kind',   'shadow_conflict:' || s.entity_type || ':' || s.entity_id::text || ':' || coalesce(s.field_label, s.field_key),
             'issue',  'shadow_conflict',
             'reason', 'Both we and Jobber changed ' || coalesce(s.field_label, s.field_key) ||
                       ' on ' || s.entity_type || ' ' || s.entity_id::text ||
                       ' since the last sync, so neither value was copied. Ours reads ' ||
                       coalesce(s.conflict_our_value #>> '{}', 'null') || ', Jobber reads ' ||
                       coalesce(s.conflict_source_value #>> '{}', 'null') ||
                       '. Nothing is blocked and the app still works; the two systems will simply stay '
                       'different until someone makes them agree, which releases it automatically.',
             'entity_type',   s.entity_type,
             'entity_id',     s.entity_id,
             'field',         coalesce(s.field_label, s.field_key),
             'our_value',     s.conflict_our_value,
             'jobber_value',  s.conflict_source_value,
             'conflict_at',   s.conflict_at,
             'conflict_count', s.conflict_count) as item
      from sync.source_field_shadow s
     where s.conflict_at is not null
  )
  select coalesce(jsonb_agg(item), '[]'::jsonb), count(*) into v_items, v_conflict from c;

  -- 2. A push to Jobber that did not land. Deliberately NOT keyed on one status string: the only
  --    status this table has ever held is 'done', so hard-coding a failure name would be guessing
  --    at a value that has never occurred. Anything that is neither done nor a deliberate skip and
  --    is older than 30 minutes has missed 15 cycles of a */2 cron, and anything carrying an error
  --    or 3+ attempts is reported whatever its status says.
  with q as (
    select jsonb_build_object(
             'kind',   'outbound_stuck:' || o.id::text,
             'issue',  'outbound_stuck',
             'reason', 'A ' || coalesce(o.field_label, o.field_key) || ' change for ' || o.entity_type ||
                       ' ' || o.entity_id::text || ' has not reached Jobber. Status ' || o.status ||
                       ', ' || o.attempts::text || ' attempt(s), queued ' ||
                       round(extract(epoch from (now() - o.created_at)) / 60.0)::text || ' minutes ago' ||
                       case when o.last_error is not null then '. Last error: ' || left(o.last_error, 200) else '' end ||
                       '. Jobber still holds the old value.',
             'queue_id',    o.id,
             'entity_type', o.entity_type,
             'entity_id',   o.entity_id,
             'field',       coalesce(o.field_label, o.field_key),
             'status',      o.status,
             'attempts',    o.attempts,
             'last_error',  o.last_error,
             'queued_minutes', round(extract(epoch from (now() - o.created_at)) / 60.0)) as item
      from sync.outbound_queue o
     where o.status not in ('done', 'skipped')
       and ( o.created_at < now() - interval '30 minutes'
             or o.last_error is not null
             or coalesce(o.attempts, 0) >= 3 )
  )
  select v_items || coalesce(jsonb_agg(item), '[]'::jsonb), count(*) into v_items, v_stuck from q;

  -- 3. A deliberate skip that a person still needs to know about. Clearing a lock box here does
  --    NOT blank it in Jobber (blanking a field from an unattended process is the most destructive
  --    write this path can make), so the driver keeps seeing a code that no longer applies. The
  --    row is recorded as skipped rather than dropped precisely so it can be surfaced here.
  with s as (
    select jsonb_build_object(
             'kind',   'outbound_skipped_clear:' || o.id::text,
             'issue',  'outbound_skipped_clear',
             'reason', coalesce(o.field_label, o.field_key) || ' was CLEARED here for ' || o.entity_type ||
                       ' ' || o.entity_id::text || ', and a clear is deliberately never pushed, so '
                       'Jobber still shows the old value to a driver. Clear it in Jobber too, or put '
                       'the value back here.',
             'queue_id',    o.id,
             'entity_type', o.entity_type,
             'entity_id',   o.entity_id,
             'field',       coalesce(o.field_label, o.field_key),
             'skipped_at',  o.processed_at) as item
      from sync.outbound_queue o
     where o.status = 'skipped'
  )
  select v_items || coalesce(jsonb_agg(item), '[]'::jsonb), count(*) into v_items, v_skipped from s;

  -- STEP 2 DRIFT COUNTERS. One statement, 15 scalar subqueries, each executed read-only
  -- against Prod before shipping and each reproducing its stated expected value exactly.
  -- 🛑 COUNT-ONLY. None of these appends to v_items and none influences v_total, so none can
  --    make this check alert. Fred asked for a week of numbers before any threshold is set.
  select
    (SELECT count(*) FROM raw.jobber_pull_visits r JOIN public.entity_source_links l ON l.entity_type='visit' AND l.source_system='jobber' AND l.source_id = r.data->>'id' JOIN public.visits v ON v.id = l.entity_id WHERE v.deleted_at IS NULL AND v.visit_status = 'completed' AND v.completed_at IS NOT NULL AND (nullif(r.data->>'completedAt','') IS NULL OR r.data->>'visitStatus' <> 'COMPLETED') AND v.visit_date >= date '2026-05-05'),
    (WITH crew AS (SELECT v.id, count(*) FILTER (WHERE n.value IS NOT NULL) AS j_mentions, coalesce(array_agg(DISTINCT el.entity_id) FILTER (WHERE el.entity_id IS NOT NULL), '{}') AS j_ids, coalesce((SELECT array_agg(DISTINCT t.employee_id ORDER BY t.employee_id) FROM public.visit_team t WHERE t.visit_id = v.id), '{}') AS our_ids FROM raw.jobber_pull_visits r JOIN public.entity_source_links l ON l.entity_type='visit' AND l.source_system='jobber' AND l.source_id = r.data->>'id' JOIN public.visits v ON v.id = l.entity_id LEFT JOIN LATERAL jsonb_array_elements(coalesce(r.data->'assignedUsers'->'nodes','[]'::jsonb)) n ON true LEFT JOIN public.entity_source_links el ON el.entity_type='employee' AND el.source_system='jobber' AND el.source_id = n->>'id' WHERE v.deleted_at IS NULL AND (r.data->>'completedAt') IS NOT NULL AND v.visit_date >= date '2026-08-01' GROUP BY v.id) SELECT count(*) FROM crew WHERE j_mentions <> coalesce(array_length(our_ids,1),0) OR (SELECT array_agg(x ORDER BY x) FROM unnest(j_ids) x) IS DISTINCT FROM our_ids),
    (SELECT count(*) FROM raw.jobber_pull_visits r WHERE nullif(r.data->>'startAt','') IS NOT NULL AND (r.data->>'startAt')::timestamptz >= now() - interval '90 days' AND EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(r.data->'assignedUsers'->'nodes','[]'::jsonb)) n WHERE NOT EXISTS (SELECT 1 FROM public.entity_source_links el WHERE el.entity_type='employee' AND el.source_system='jobber' AND el.source_id = n->>'id'))),
    (SELECT count(*) FROM raw.jobber_pull_visits r JOIN public.entity_source_links cl ON cl.entity_type='client' AND cl.source_system='jobber' AND cl.source_id = r.data->'client'->>'id' JOIN public.visits v ON v.client_id = cl.entity_id AND v.deleted_at IS NULL AND nullif(r.data->>'startAt','') IS NOT NULL AND v.start_at IS NOT NULL AND abs(extract(epoch FROM (v.start_at - nullif(r.data->>'startAt','')::timestamptz))) < 3600 WHERE NOT EXISTS (SELECT 1 FROM public.entity_source_links l2 JOIN public.visits v2 ON v2.id = l2.entity_id AND v2.deleted_at IS NULL WHERE l2.entity_type='visit' AND l2.source_system='jobber' AND l2.source_id = r.data->>'id') AND NOT EXISTS (SELECT 1 FROM public.entity_source_links l3 WHERE l3.entity_type='visit' AND l3.source_system='jobber' AND l3.entity_id = v.id)),
    (SELECT count(*) FROM public.clients c JOIN public.entity_source_links l ON l.entity_type='client' AND l.source_system='jobber' AND l.entity_id = c.id JOIN raw.jobber_pull_clients r ON r.data->>'id' = l.source_id WHERE (r.data->>'isArchived')::boolean IS TRUE AND c.status <> 'INACTIVE'),
    (SELECT count(*) FROM public.clients c JOIN public.entity_source_links l ON l.entity_type='client' AND l.source_system='jobber' AND l.entity_id = c.id JOIN raw.jobber_pull_clients r ON r.data->>'id' = l.source_id WHERE c.status = 'INACTIVE' AND (r.data->>'isArchived')::boolean IS FALSE AND coalesce(c.status_source,'') <> 'manual'),
    (SELECT count(*) FROM public.clients c JOIN public.entity_source_links l ON l.entity_type='client' AND l.source_system='jobber' AND l.entity_id = c.id JOIN raw.jobber_pull_clients r ON r.data->>'id' = l.source_id WHERE c.status = 'INACTIVE' AND (r.data->>'isArchived')::boolean IS FALSE AND coalesce(c.status_source,'') = 'manual'),
    (SELECT count(*) FROM public.clients c JOIN public.entity_source_links l ON l.entity_type='client' AND l.source_system='jobber' AND l.entity_id = c.id JOIN raw.jobber_pull_clients r ON r.data->>'id' = l.source_id WHERE c.client_class IS DISTINCT FROM (CASE WHEN (r.data->>'isCompany')::boolean THEN 'commercial' ELSE 'residential' END) AND coalesce(c.client_class_source,'') <> 'manual'),
    (SELECT count(*) FROM public.clients c JOIN public.entity_source_links l ON l.entity_type='client' AND l.source_system='jobber' AND l.entity_id = c.id JOIN raw.jobber_pull_clients r ON r.data->>'id' = l.source_id WHERE c.client_class IS DISTINCT FROM (CASE WHEN (r.data->>'isCompany')::boolean THEN 'commercial' ELSE 'residential' END) AND coalesce(c.client_class_source,'') = 'manual'),
    (SELECT count(*) FROM public.clients c JOIN public.entity_source_links l ON l.entity_type='client' AND l.source_system='jobber' AND l.entity_id = c.id JOIN raw.jobber_pull_clients r ON r.data->>'id' = l.source_id WHERE c.name IS DISTINCT FROM (SELECT CASE WHEN v ~ '^(.*)\s+-\s+[0-9]{2,3}\s*-\s*[A-Za-z0-9&]+\s*$' THEN btrim(regexp_replace(v,'^(.*?)\s+-\s+[0-9]{2,3}\s*-\s*[A-Za-z0-9&]+\s*$','\1')) WHEN v ~ '^(.*)[([]\s*[0-9]{2,3}\s*-\s*[A-Za-z0-9&]+\s*[)\]]\s*$' THEN btrim(regexp_replace(v,'^(.*?)\s*[([]\s*[0-9]{2,3}\s*-\s*[A-Za-z0-9&]+\s*[)\]]\s*$','\1')) WHEN v ~ '^\s*[0-9]{2,3}\s*-\s*[A-Za-z0-9&]+[\s,:-]+.+$' THEN btrim(regexp_replace(v,'^\s*[0-9]{2,3}\s*-\s*[A-Za-z0-9&]+[\s,:-]+(.+)$','\1')) WHEN v ~ '^\s*[0-9]{3}-\s+' THEN btrim(regexp_replace(v,'^\s*[0-9]{3}-\s+','')) ELSE btrim(v) END FROM (SELECT coalesce(nullif(btrim(CASE WHEN (r.data->>'isCompany')::boolean THEN coalesce(r.data->>'companyName','') ELSE btrim(coalesce(r.data->>'firstName','')||' '||coalesce(r.data->>'lastName','')) END),''), nullif(r.data->>'companyName','')) AS v) q)),
    (SELECT count(*) FROM raw.jobber_pull_properties r JOIN public.entity_source_links l ON l.entity_type='property' AND l.source_system='jobber' AND l.source_id = r.data->>'id' JOIN public.properties p ON p.id = l.entity_id WHERE p.deleted_at IS NULL AND l.source_id NOT LIKE '%\_billing' AND p.grease_trap_size_gallons IS NULL AND coalesce((SELECT nullif(cf->>'valueNumeric','')::numeric FROM jsonb_array_elements(coalesce(r.data->'customFields','[]'::jsonb)) cf WHERE cf->'customFieldConfiguration'->>'id' = 'Z2lkOi8vSm9iYmVyL0N1c3RvbUZpZWxkQ29uZmlndXJhdGlvbk51bWVyaWMvMzA2MTExMQ=='),0) <> 0),
    (SELECT count(*) FROM raw.jobber_pull_properties r JOIN public.entity_source_links l ON l.entity_type='property' AND l.source_system='jobber' AND l.source_id = r.data->>'id' JOIN public.properties p ON p.id = l.entity_id WHERE p.deleted_at IS NULL AND l.source_id NOT LIKE '%\_billing' AND p.grease_trap_size_gallons IS NOT NULL AND coalesce((SELECT nullif(cf->>'valueNumeric','')::numeric FROM jsonb_array_elements(coalesce(r.data->'customFields','[]'::jsonb)) cf WHERE cf->'customFieldConfiguration'->>'id' = 'Z2lkOi8vSm9iYmVyL0N1c3RvbUZpZWxkQ29uZmlndXJhdGlvbk51bWVyaWMvMzA2MTExMQ=='),0) <> 0 AND p.grease_trap_size_gallons::numeric <> (SELECT nullif(cf->>'valueNumeric','')::numeric FROM jsonb_array_elements(coalesce(r.data->'customFields','[]'::jsonb)) cf WHERE cf->'customFieldConfiguration'->>'id' = 'Z2lkOi8vSm9iYmVyL0N1c3RvbUZpZWxkQ29uZmlndXJhdGlvbk51bWVyaWMvMzA2MTExMQ==')),
    (SELECT count(*) FROM raw.jobber_pull_properties r JOIN public.entity_source_links l ON l.entity_type='property' AND l.source_system='jobber' AND l.source_id = r.data->>'id' JOIN public.properties p ON p.id = l.entity_id WHERE p.deleted_at IS NULL AND l.source_id NOT LIKE '%\_billing' AND coalesce(p.grease_trap_size_gallons,0) <> 0 AND (SELECT nullif(cf->>'valueNumeric','')::numeric FROM jsonb_array_elements(coalesce(r.data->'customFields','[]'::jsonb)) cf WHERE cf->'customFieldConfiguration'->>'id' = 'Z2lkOi8vSm9iYmVyL0N1c3RvbUZpZWxkQ29uZmlndXJhdGlvbk51bWVyaWMvMzA2MTExMQ==') = 0),
    (SELECT count(*) FROM raw.jobber_pull_properties r JOIN public.entity_source_links l ON l.entity_type='property' AND l.source_system='jobber' AND l.source_id = r.data->>'id' JOIN public.properties p ON p.id = l.entity_id WHERE p.deleted_at IS NULL AND l.source_id NOT LIKE '%\_billing' AND (SELECT nullif(btrim(cf->>'valueText'),'') FROM jsonb_array_elements(coalesce(r.data->'customFields','[]'::jsonb)) cf WHERE cf->'customFieldConfiguration'->>'id' = 'Z2lkOi8vSm9iYmVyL0N1c3RvbUZpZWxkQ29uZmlndXJhdGlvblRleHQvMzA2MTExMg==') IS NOT NULL AND (SELECT nullif(btrim(cf->>'valueText'),'') FROM jsonb_array_elements(coalesce(r.data->'customFields','[]'::jsonb)) cf WHERE cf->'customFieldConfiguration'->>'id' = 'Z2lkOi8vSm9iYmVyL0N1c3RvbUZpZWxkQ29uZmlndXJhdGlvblRleHQvMzA2MTExMg==') <> 'N/A' AND coalesce(p.lock_box_key,'') <> (SELECT nullif(btrim(cf->>'valueText'),'') FROM jsonb_array_elements(coalesce(r.data->'customFields','[]'::jsonb)) cf WHERE cf->'customFieldConfiguration'->>'id' = 'Z2lkOi8vSm9iYmVyL0N1c3RvbUZpZWxkQ29uZmlndXJhdGlvblRleHQvMzA2MTExMg==')),
    (SELECT count(*) FROM sync.source_field_shadow s JOIN public.properties p ON p.id = s.entity_id AND p.deleted_at IS NULL WHERE s.adopted_at IS NULL AND s.conflict_at IS NULL AND jsonb_typeof(s.our_value) = 'null' AND jsonb_typeof(s.source_value) IS DISTINCT FROM 'null' AND s.source_value::text NOT IN ('0','""','"N/A"'))
  into
    v_drift_visit_completion_lost,
    v_drift_visit_crew,
    v_unresolvable_jobber_user_90d,
    v_orphan_visit_shadow_match,
    v_drift_client_archived_not_inactive,
    v_drift_client_inactive_not_archived_unpinned,
    v_drift_client_inactive_not_archived_pinned,
    v_drift_client_class_unpinned,
    v_drift_client_class_pinned,
    v_drift_client_name,
    v_drift_property_grease_trap_jobber_only,
    v_drift_property_grease_trap_both_set,
    v_drift_property_grease_trap_ours_only,
    v_drift_property_lock_box,
    v_shadow_seeded_never_adopted;

  -- ==========================================================================================
  -- SYNC SURFACE HEALTH (added 2026-09-07)
  --
  -- WHY: everything above this line compares FIELD VALUES. None of it asks whether the syncs that
  -- produce those values are still running. They were not: sync-jobber-job-drift died on 30 of its
  -- last 671 runs over 14 days and nothing could tell anyone, because ops.v_health_items watches
  -- five sources and no Jobber sync surface was one of them.
  --
  -- 🛑 'attention' IS NOT A FAILURE. It means the check ran and FOUND something. jobber_visit_drift
  --    reads 'attention' on 70% of runs because it is finding drift, which is it working. The real
  --    failure statuses are 'partial' and 'error'. Testing status <> 'success' conflates the two and
  --    would report the healthiest reconciler in the estate as the sickest.
  -- 🛑 AND 'ok' IS A CLEAN WORD TOO (2026-09-16_2350). calendar-task-poll writes 'ok' / 'attention',
  --    never 'success', so the stuck arm's status <> 'success' would have called a healthy poll stuck
  --    on its fourth clean day. Its real failures are 'attention' rows that carry error_details, which
  --    the failed arm below now counts alongside 'partial' and 'error'.
  --
  -- Thresholds are measured, not chosen. Over the 14 days to 2026-09-06, worst single day of
  -- partial/error: job_drift 8, upcoming_visits 13, poll 2, note_photo 1. A bare count >= 2 would
  -- fire on the poll's 2-of-288 (0.7%), which is noise, so the rate arm is what excludes it while
  -- still catching job_drift at 8-of-48 (17%).
  with watched(src, stale_after) as (values
      ('jobber_poll_pgcron',            interval '25 minutes'),
      ('jobber_upcoming_visits_pgcron', interval '50 minutes'),
      ('jobber_job_drift',              interval '95 minutes'),
      ('jobber_visit_drift',            interval '95 minutes'),
      -- 2026-10-22 (Trello KqGyoiKQ): the time sheet sync (every 30 min) and its nightly 35-day re-read.
      ('jobber_timesheets',             interval '95 minutes'),
      ('jobber_timesheets_window',      interval '26 hours'),
      -- 2026-10-26_1700 (new hires): Jobber's team list, every 15 minutes
      ('jobber_users',                  interval '45 minutes'),
      -- 2026-11-14 (the payments copy): sync-jobber-payments every 15 minutes (50 min = 3 missed runs), and its
      -- nightly 35-day window.
      ('jobber_payments',               interval '50 minutes'),
      ('jobber_payments_window',        interval '26 hours'),
      -- added 2026-09-09 with the reconciler itself, so the surface and its watchdog ship together.
      -- Cadence is 25 */6 * * *, so 7h allows exactly one missed run before it reads stale.
      ('jobber-invoice-drift',          interval '7 hours'),
      ('calendar-task-poll',            interval '25 minutes'),
      -- weekly (Sunday 07:15 UTC), read-only; 8 days allows one missed run before it reads stale.
      ('jobber-client-state-sweep',     interval '8 days'),
      -- 2026-11-24 (Trello #247): hourly on Railway (service note-photo); 2 hours = one missed run. The script's
      -- own row and the Railway runner's row (exit code, stderr tail) are both watched.
      ('jobber_note_photo_sync',        interval '2 hours'),
      ('railway_note_photo',            interval '2 hours'),
      -- Railway cron service (UnclogMe Timed Jobs), every 5 minutes; 30 minutes = 6 missed runs.
      ('railway_samsara_gps',           interval '30 minutes'),
      -- Railway cron service samsara-readings (tank sensors + truck events), every 5 minutes.
      ('railway_samsara_readings',      interval '30 minutes'),
      ('time_on_site_samsara_recheck',  interval '26 hours'),   -- 2026-10-14_1630: nightly 03:50 ET
      -- M7 (2026-10-12): the hourly stop-facts refresh (cron vehicle-stop-facts, :35) writes four sources;
      -- 2 hours = one missed run. Process failure and data findings are separate sources on purpose.
      ('stop_facts_refresh',            interval '2 hours'),
      ('tank_feed_freshness',           interval '2 hours'),
      ('stop_facts_integrity',          interval '2 hours'),
      ('tank_geometry_drift',           interval '2 hours'),
      -- 2026-10-13_1235: intake-task-sync (cron intake-task-sync, every 5 minutes); 25 minutes = 4 missed runs.
      ('intake_task_sync',              interval '25 minutes'),
      -- 2026-10-15_1150: Calendar grease freezer (cron calendar-grease-freeze, hourly at :05); 3 hours = 2 missed runs.
      ('calendar_grease_freeze',        interval '3 hours'),
      -- 2026-10-15_2230: the Samsara feed watchdog itself (cron samsara-feed-health, every 10 minutes); 30 minutes = 2 missed runs.
      ('samsara-feed-health',           interval '30 minutes')
  ),
  agg as (
    select w.src, w.stale_after,
           count(*) filter (where l.started_at > now() - interval '24 hours')            as runs_24h,
           count(*) filter (where l.started_at > now() - interval '24 hours'
                              and (l.status in ('partial','error')
                                   or l.error_details is not null))                      as fails_24h,
           count(*) filter (where l.started_at > now() - interval '24 hours'
                              and coalesce(l.details->'error_samples'->>0, '')
                                  ilike '%Cannot read properties of undefined%')         as crash_24h,
           max(l.started_at)                                                             as last_run
      from watched w
      left join public.sync_log l
        on l.sync_source = w.src and l.started_at > now() - interval '30 days'
     group by w.src, w.stale_after
  ),
  grp as (
    select l.sync_source, l.status, l.started_at,
           row_number() over (partition by l.sync_source order by l.started_at desc)
         - row_number() over (partition by l.sync_source, l.status order by l.started_at desc) as g
      from public.sync_log l join watched w on w.src = l.sync_source
     where l.started_at > now() - interval '30 days'
  ),
  cur as (
    select sync_source, status, count(*) as runs, min(started_at) as since, max(started_at) as until
      from grp group by sync_source, status, g
  ),
  stuck as (
    -- The CURRENT streak only, and only if it is still the newest run for that source. A source that
    -- was stuck last week and recovered is not a finding.
    select c.* from cur c
     where c.status not in ('success', 'ok')
       and c.until = (select max(l3.started_at) from public.sync_log l3 where l3.sync_source = c.sync_source)
       and now() - c.since >= interval '72 hours'
       -- a weekly source reports through its own items; one 'attention' run is not a streak (2026-09-18)
       and c.sync_source not in ('jobber-client-state-sweep',
                                 'samsara-feed-health',   -- 2026-10-15_2230: a long outage is a legitimate 'attention' streak
                                 'stop_facts_integrity', 'tank_feed_freshness')   -- 2026-10-22_1415_health_items_per_check: per check, below
  ),
  findings as (
    select jsonb_build_object(
             'kind',   'sync_failed:' || a.src, 'issue', 'sync_failed', 'source', a.src,
             'fails_24h', a.fails_24h, 'runs_24h', a.runs_24h,
             'reason', 'The ' || a.src || ' sync failed ' || a.fails_24h || ' of its ' || a.runs_24h ||
                       ' runs in the last 24 hours (status partial or error, or a run that logged errors). Those runs did not '
                       'reconcile anything, so whatever drifted during them is still drifted.') as item
      from agg a
     where a.runs_24h > 0 and a.fails_24h >= 2 and a.fails_24h::numeric >= 0.02 * a.runs_24h
       and a.src not in ('stop_facts_integrity', 'tank_feed_freshness')   -- 2026-10-22_1415_health_items_per_check: per check, below
    union all
    select jsonb_build_object(
             'kind',   'sync_stalled:' || a.src, 'issue', 'sync_stalled', 'source', a.src,
             'last_run', a.last_run,
             'reason', 'The ' || a.src || ' sync has not run since ' ||
                       coalesce(to_char(a.last_run at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI') || ' ET',
                                'never in the last 30 days') ||
                       ', which is past its expected interval. It is not merely slow, it has stopped.')
      from agg a
     where a.stale_after is not null and (a.last_run is null or now() - a.last_run > a.stale_after)
    union all
    select jsonb_build_object(
             'kind',   'sync_crash_regression:' || a.src, 'issue', 'sync_crash_regression', 'source', a.src,
             'occurrences_24h', a.crash_24h,
             'reason', 'The ' || a.src || ' sync logged the undefined-dereference crash signature ' ||
                       a.crash_24h || ' time(s) in 24 hours. This is the exact defect fixed on '
                       '2026-09-06 (a missing Jobber answer read as data), so treat it as a regression '
                       'and re-check the content-type and data-key guards in that function''s gql().')
      from agg a where a.crash_24h > 0
    union all
    select jsonb_build_object(
             'kind',   'sync_stuck:' || s.sync_source, 'issue', 'sync_stuck', 'source', s.sync_source,
             'streak_runs', s.runs, 'since', s.since,
             'reason', 'The ' || s.sync_source || ' sync has reported ''' || s.status || ''' on every one of '
                       'its last ' || s.runs || ' runs, continuously since ' ||
                       to_char(s.since at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI') || ' ET. '
                       'It is running fine and reporting the same unresolved item over and over, which '
                       'nobody sees, because sync_log has no dedup. Resolve the item or it repeats forever.')
      from stuck s
    union all
    -- 2026-10-22_1415_health_items_per_check (water audit 2, M1/M2; Fred: "Alarms"): the two hourly data-check sources raise one item PER
    -- CHECK CODE from their newest run, so one long-open check cannot mute a new one. Measured: T1 on visit 8854 kept
    -- sync_failed:stop_facts_integrity open from 10/20, so a new Z2 (a stop not measured) or Z4 (a bad link) would have
    -- raised no email; T5 (the deep pass request) kept tank_feed_freshness red since 10/14, so both sensors going silent
    -- for 2 h on 10/21 (T1) opened nothing. Their generic sync_failed / sync_stuck items are left out above; sync_stalled
    -- (the hourly job stopped running) stays per source.
    select jsonb_build_object(
             'kind', 'check_failed:' || x.sync_source || ':' || kv.key, 'issue', 'check_failed',
             'source', x.sync_source, 'check', kv.key, 'count', kv.value,
             'visits', x.details->'T_detail'->kv.key,
             'reason', 'The ' || x.sync_source || ' check ' || kv.key || ' found ' || (kv.value #>> '{}') ||
                       ' on its run of ' || to_char(x.started_at at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI') ||
                       ' ET: ' || coalesce(m.what, 'see public.fn_stop_facts_checks') || '.')
      from (select distinct on (l.sync_source) l.sync_source, l.details, l.started_at from public.sync_log l
             where l.sync_source in ('stop_facts_integrity', 'tank_feed_freshness') and l.started_at > now() - interval '1 day'
             order by l.sync_source, l.started_at desc) x
      cross join lateral jsonb_each(x.details) kv
      left join (values ('stop_facts_integrity', 'Z1', 'a tank sensor that does not have exactly one Samsara link'),
               ('stop_facts_integrity', 'Z2', 'a truck stop still not measured 4 hours after the truck left'),
               ('stop_facts_integrity', 'Z3', 'a stored tank level that no longer matches its stop, sensor installation or tank configuration'),
               ('stop_facts_integrity', 'Z4', 'a visit-to-stop link that breaks the linking rules (wrong truck, too far, a visit not completed, a dump link at the wrong place)'),
               ('stop_facts_integrity', 'Z7', 'a sensor still installed on a deleted tank'),
               ('stop_facts_integrity', 'Z8', 'a customer, DERM or Client App object that reads the tank data'),
               ('stop_facts_integrity', 'Z9', 'a completed visit that lost all its stop links while a stop near it exists'),
               ('stop_facts_integrity', 'T1', 'a visit 3 or more days old, not settled in the corrections record, whose time on site is blank or much shorter than its truck stop'),
               ('stop_facts_integrity', 'T2', 'the control visit 6509 lost its 34-minute stop: the matching rule was narrowed'),
               ('stop_facts_integrity', 'T3', 'a time on site written without a source or a reason'),
               ('stop_facts_integrity', 'T4', 'a stop-based or reviewed time overwritten by a GPS fallback'),
               ('stop_facts_integrity', 'T5', 'the 11 AM time-on-site alert would miss a stop the stop table has'),
               ('stop_facts_integrity', 'T6', 'a visit that is not completed still carries a time on site'),
               ('stop_facts_integrity', 'T7', 'a time corrected by the 2026 duration fix that a writer moved again'),
               ('stop_facts_integrity', 'T8', 'a visit the 2026 duration fix corrected that moved under it (truck, date, completion)'),
               ('stop_facts_integrity', 'T12', 'a time on site the nightly check marked settled although another visit of the same truck was completed inside that stay: a person should check which visit the stay belongs to'),
               ('stop_facts_integrity', 'T9', 'a finished client visit 11 or more days old that the nightly time on site check never closed (it has no settled or held row): run the close-out for its date or settle it on the person page'),
               ('stop_facts_integrity', 'T10', 'a time on site the nightly check held for a person more than 8 days ago that nobody has answered: it waits on the person page'),
               ('tank_feed_freshness', 'T1', 'a tank sensor that has sent nothing for over 2 hours'),
               ('tank_feed_freshness', 'T2', 'an hour of engine running with no GPS'),
               ('tank_feed_freshness', 'T3', 'a Samsara level sensor that is not linked to a tank'),
               ('tank_feed_freshness', 'T4', 'the readings collector skipped a stream in the last 2 hours'),
               ('tank_feed_freshness', 'T5', 'late readings were recovered by the daily deep pass on 2 or more of the last 14 days: the collector should switch to feed=true')) m(src, code, what)
        on m.src = x.sync_source and m.code = kv.key
     where jsonb_typeof(kv.value) = 'number' and (kv.value #>> '{}')::numeric > 0
    union all
    select jsonb_build_object(
             'kind', 'check_failed:stop_facts_integrity:Z8_control', 'issue', 'check_failed',
             'source', 'stop_facts_integrity', 'check', 'Z8_control',
             'reason', 'The stop_facts_integrity control for check Z8 was not found on its run of ' ||
                       to_char(x.started_at at time zone 'America/New_York', 'YYYY-MM-DD HH24:MI') ||
                       ' ET, so a zero from Z8 proves nothing until the control is fixed.')
      from (select l.details, l.started_at from public.sync_log l
             where l.sync_source = 'stop_facts_integrity' and l.started_at > now() - interval '1 day'
             order by l.started_at desc limit 1) x
     where (x.details->>'Z8_control_found') = 'false'
  )
  select v_items || coalesce(jsonb_agg(f.item), '[]'::jsonb),
         count(*) filter (where f.item->>'issue' in ('sync_failed', 'check_failed')),
         count(*) filter (where f.item->>'issue' = 'sync_stalled'),
         count(*) filter (where f.item->>'issue' = 'sync_stuck'),
         count(*) filter (where f.item->>'issue' = 'sync_crash_regression')
    into v_items, v_ss_failed, v_ss_stalled, v_ss_stuck, v_ss_crash
    from findings f;

  -- ==========================================================================================
  -- BILLING OBSERVATION (added 2026-09-07). COUNT-ONLY, BY DESIGN.
  -- Nothing here is appended to v_items or added to v_total, so it cannot alert, cannot change
  -- this check's status and cannot mail anyone. Fred's precedent for the 15 drift counters was a
  -- week of numbers before any threshold, and every phase-A finding is unresolvable by
  -- construction anyway: the only writer of those columns is fn_record_client_job, and the
  -- operator's obvious move (re-save in the Client App) derives billing from the job TITLE and
  -- pushes OUR value over Jobber's.
  --
  -- 🛑 THE VERDICT IS READ FIRST AND UNCONDITIONALLY. If the observer has never succeeded this
  --    reports NO_EVIDENCE rather than a comforting zero. A drift count taken from an empty or
  --    frozen observation table is silence from an instrument that never ran, which is this
  --    estate's single most-repeated defect.
  select f.verdict, coalesce(f.observed_job_ids, '{}')
    into v_bill_verdict, v_bill_ids
    from sync.v_billing_observation_freshness f;

  if v_bill_verdict is distinct from 'NO_EVIDENCE' then
    select
      count(*),
      count(*) filter (where not o.norm_ok),
      count(*) filter (where o.norm_ok and j.billing_type is null),
      count(*) filter (where o.norm_ok and j.billing_type is not null and (
             o.norm_billing_type is distinct from j.billing_type
          -- Compare the periodic CLASS, not the label. 'monthly_last_day' and 'custom' are both
          -- PERIODIC to Jobber, so comparing labels manufactures drift on a rule we ourselves
          -- accept. The cost is a known blind spot: a pure label divergence is invisible.
          or o.norm_periodic_class is distinct from case j.invoice_frequency
               when 'per_visit' then 'PER_VISIT' when 'once_closed' then 'ON_COMPLETION'
               when 'as_needed' then 'NEVER' else 'PERIODIC' end
          -- BOTH sides canonicalised: our stored bytes are Jobber's own part order and are NOT
          -- canonical, so a raw compare reports false drift on 24 live rows.
          or sync.fn_canonical_rrule(o.norm_invoice_rrule)
             is distinct from sync.fn_canonical_rrule(j.invoice_rrule)))
      into v_bill_observed, v_bill_unmapped, v_bill_neverconf, v_bill_drift
      from sync.jobber_billing_observed o
      join public.jobs j on j.id = o.job_id
     -- Only rows the LAST SUCCESSFUL run actually saw. A stale row is not evidence, and this is
     -- what stops a half-drained sweep leaving old observations to be read as current.
     where o.job_id = any(v_bill_ids);
  end if;

  -- N. A ROW NO JOBBER SYNC CAN EVER REACH AGAIN. It has no entity_source_links row, so every
  --    handler resolves its Jobber GID to a DIFFERENT row and this one is frozen where it stands:
  --    it can never receive an update, a job, a visit or an invoice, and it never self-heals.
  --
  --    🛑 THIS EXISTS BECAUSE NOTHING COULD SEE IT. weekly_dedup_audit.js has three detectors and
  --    all three are structurally blind to this shape: #1 filters client_code IS NOT NULL (an
  --    orphan's is NULL), #2 joins properties (an orphan has none), and #3 selects FROM
  --    entity_source_links, so it can only ever see rows that HAVE a link -- the exact complement
  --    of the defect. Measured 2026-09-08: those three returned 4 / 65 / 465 rows overall and
  --    0 of the 8 orphans. The audit ran 2026-09-06 and reported nothing while Bibi's burgers sat
  --    in the Client App as four rows.
  --
  --    The cause was fixed the same day for CLIENTS (fn_jobber_resolve_client, migration
  --    2026-09-08_1100). It is NOT yet fixed for invoices or quotes, which is exactly why this
  --    detector is generic over the entity types rather than hard-wired to clients.
  --
  --    ⚠ THE FLOOR IS THE REGIME CHANGE, NOT AN ARBITRARY DATE. Real Jobber webhooks began
  --      working 2026-08-21 (the nested-payload fix), which is when a second concurrent driver
  --      joined the */5 poll. Rows older than that are a different, closed story and are counted
  --      separately as link_orphans_legacy so they cannot cause daily noise -- but they are still
  --      COUNTED, so they can never silently disappear either.
  declare
    r_ent   record;
    v_n     bigint;
    v_rows  jsonb;
  begin
    for r_ent in
      -- 🛑 THE 4th COLUMN IS NOT DECORATION. "Unlinked" only means ORPHAN for an entity we
      --    NEVER create ourselves. Measured 2026-09-08, link coverage by visits.source:
      --      jobber         795 rows, 99.7% linked  <- an unlinked one here IS suspicious
      --      supabase_cron 1000 rows, 47.9% linked  <- NORMAL: SA-generated, waiting on
      --                                                sa-visit-promote. Not orphans.
      --      visit-calendar 199 rows, 96.0% linked  <- the unlinked ones are cancelled before
      --                                                they were ever pushed
      --      manual           3 rows,  0.0% linked  <- never pushed, by design
      --    Without this filter the detector reported 202 orphans, of which 136 were our own
      --    unpushed visits. A check that cries wolf 136 times a day buries the 66 real ones, so
      --    the filter is what makes the number worth reading at all.
      --    Clients / invoices / quotes / jobs need no filter: Jobber masters them and the only
      --    writer is the matching handle* in webhook-jobber.
      --    Properties need none EITHER, but only since 2026-08-21: client.create_property used to
      --    mint DB-only rows with no link and now RAISES 22023, so every property created after
      --    the floor goes through save-client-property -> Jobber first -> handleProperty.
      select * from (values
        ('client','public.clients',false,''), ('invoice','public.invoices',false,''),
        ('quote','public.quotes',false,''),   ('job','public.jobs',false,''),
        ('property','public.properties',true,''),
        ('visit','public.visits',true,'and t.source = ''jobber'' and t.visit_status not in (''completed'',''skipped'')')
      ) as t(entity_type, tbl, has_deleted, extra_where)
    loop
      -- Cap the sample at 25 per entity and SAY SO in details. A silent cap reads as -that is all
      -- of them-, which is the same lie this detector exists to stop.
      execute format($q$
        select count(*), coalesce(jsonb_agg(x.item) filter (where x.rn <= 25), '[]'::jsonb)
          from (
            select row_number() over (order by t.created_at desc) rn,
                   jsonb_build_object(
                     'kind',   'jobber_link_orphan:%1$s:' || t.id::text,
                     'issue',  'jobber_link_orphan',
                     'entity_type', '%1$s',
                     'entity_id',   t.id,
                     'created_at',  t.created_at,
                     'reason', 'This %1$s row has no entity_source_links row for Jobber, so no sync '
                               'can ever find it again: every handler resolves the Jobber id to a '
                               'different row. It was almost certainly created by two handlers '
                               'racing on the same Jobber object. It is invisible debris, not a '
                               'customer record - look for a twin with the same name, and remove '
                               'this one.') as item
              from %2$s t
             where not exists (select 1 from public.entity_source_links e
                                where e.entity_type = '%1$s' and e.entity_id = t.id
                                  and e.source_system = 'jobber')
               and t.created_at >= timestamptz '2026-08-21 00:00:00+00'
               %3$s %4$s
          ) x $q$,
        r_ent.entity_type, r_ent.tbl,
        case when r_ent.has_deleted then 'and t.deleted_at is null' else '' end,
        r_ent.extra_where)
      into v_n, v_rows;

      v_link_orphans := v_link_orphans + v_n;
      v_link_shown   := v_link_shown + least(v_n, 25);
      v_items := v_items || v_rows;

      execute format($q$
        select count(*) from %2$s t
         where not exists (select 1 from public.entity_source_links e
                            where e.entity_type = '%1$s' and e.entity_id = t.id
                              and e.source_system = 'jobber')
           and t.created_at < timestamptz '2026-08-21 00:00:00+00'
           %3$s %4$s$q$,
        r_ent.entity_type, r_ent.tbl,
        case when r_ent.has_deleted then 'and t.deleted_at is null' else '' end,
        r_ent.extra_where)
      into v_n;
      v_link_legacy := v_link_legacy + v_n;
    end loop;
  end;
  -- M7 (2026-10-12): TANK SENSOR BUSINESS FLAGS, COUNT-ONLY like the billing observation above. Not in
  --    v_items, not in v_total: it cannot alert or mail anyone. The verdict is read FIRST, so a refresh
  --    that never ran reads NO_EVIDENCE and an old one STALE, never a comforting zero.
  select case when max(l.started_at) is null then 'NO_EVIDENCE'
              when max(l.started_at) < now() - interval '2 hours' then 'STALE' else 'CURRENT' end
    into v_tank_verdict
    from public.sync_log l where l.sync_source = 'stop_facts_refresh' and l.status = 'success';
  if v_tank_verdict is distinct from 'NO_EVIDENCE' then
    select jsonb_build_object('F1', l.details->'flags'->'F1', 'F1b', l.details->'flags'->'F1b',
                              'F3', l.details->'flags'->'F3')
      into v_tank_flags
      from public.sync_log l where l.sync_source = 'stop_facts_refresh' and l.status = 'success'
     order by l.started_at desc limit 1;
  end if;

  -- #255 (2026-12-01_2200, plan section 12): a night route visit whose last send differs from its place for 45 minutes
  select coalesce(jsonb_agg(i.value), '[]'::jsonb), count(*) into v_chain_rows, v_chain_stale
    from jsonb_array_elements(public.fn_night_chain_stale_items(now())) i;
  v_items := v_items || v_chain_rows;
  v_total := v_conflict + v_stuck + v_skipped + v_ss_failed + v_ss_stalled + v_ss_stuck + v_ss_crash + v_link_orphans + v_chain_stale;

  -- ðŸ›‘ clock_timestamp(), NOT now(). now() is the TRANSACTION timestamp, so two runs inside one
  --    transaction get identical started_at values and ops.v_health_items' DISTINCT ON ... ORDER BY
  --    started_at DESC ties between them, silently returning the wrong run. That is not theoretical:
  --    this migration's own positive control hit it and reported "the conflict did not reach
  --    ops.v_health_items", which reads exactly like a missed registration site. The siblings use
  --    now() only because cron calls them once per transaction. The ordering key has to be able to
  --    tell two runs apart.
  insert into public.sync_log (sync_source, started_at, finished_at, rows_errored, status, details)
  values ('jobber-sync-health', clock_timestamp(), clock_timestamp(), v_total,
          case when v_total > 0 then 'attention' else 'ok' end,
          jsonb_build_object(
            'shadow_conflicts',       v_conflict,
            'outbound_stuck',         v_stuck,
            'outbound_skipped_clear', v_skipped,
            'items',                  v_items,
            'drift_visit_completion_lost',  v_drift_visit_completion_lost,
            'drift_visit_crew',         v_drift_visit_crew,
            'unresolvable_jobber_user_90d',  v_unresolvable_jobber_user_90d,
            'orphan_visit_shadow_match',  v_orphan_visit_shadow_match,
            'drift_client_archived_not_inactive',  v_drift_client_archived_not_inactive,
            'drift_client_inactive_not_archived_unpinned',  v_drift_client_inactive_not_archived_unpinned,
            'drift_client_inactive_not_archived_pinned',  v_drift_client_inactive_not_archived_pinned,
            'drift_client_class_unpinned',  v_drift_client_class_unpinned,
            'drift_client_class_pinned',  v_drift_client_class_pinned,
            'drift_client_name',        v_drift_client_name,
            'drift_property_grease_trap_jobber_only',  v_drift_property_grease_trap_jobber_only,
            'drift_property_grease_trap_both_set',  v_drift_property_grease_trap_both_set,
            'drift_property_grease_trap_ours_only',  v_drift_property_grease_trap_ours_only,
            'drift_property_lock_box',  v_drift_property_lock_box,
            'shadow_seeded_never_adopted',  v_shadow_seeded_never_adopted,
            'link_orphans',            v_link_orphans,
            'link_orphans_listed',     v_link_shown,
            'link_orphans_legacy',     v_link_legacy,
            'sync_surface_failed',    v_ss_failed,
            'sync_surface_stalled',   v_ss_stalled,
            'sync_surface_stuck',     v_ss_stuck,
            'sync_surface_crash',     v_ss_crash,
            -- Count-only. Deliberately NOT in items and NOT in v_total: see the block above.
            'billing_observation',     v_bill_verdict,
            'billing_observed',        v_bill_observed,
            'billing_drift',           v_bill_drift,
            'billing_unmappable',      v_bill_unmapped,
            'billing_never_confirmed', v_bill_neverconf,
            -- M7: count-only, deliberately NOT in items and NOT in v_total.
            'tank_flags_observation', v_tank_verdict,
            'tank_flags',             v_tank_flags,
            -- Coverage is stated on every run so a clean verdict can never be read as
            -- "the whole Jobber sync is healthy". It is not: it is two fields.
            'covers', 'It also counts rows carrying NO entity_source_links row for Jobber across clients, invoices, quotes, jobs, properties and visits - rows no sync can ever reach again. That half is keyed on the LINK, not on any column, and is the one check weekly_dedup_audit.js cannot make: its stale-GID detector selects FROM entity_source_links and so can only see rows that already have one. At most 25 per entity are listed; link_orphans is the true count and link_orphans_listed is how many are shown. SEPARATELY it compares 13 columns of 93 across four Jobber-synced entities (visits 3 of 36, clients 4 '
                      'of 12, properties 2 of 28, jobs 0 of 17) against the payload the poll already staged, never '
                      'against live Jobber: 1,173 of 1,972 live visits are comparable at all and only 214 fall '
                      'inside the crew era floor, 462 of 473 clients, 477 of 939 properties, and 0 jobs; and '
                      'because the visits poll pages Jobber by completion time, the staged payload can only ever '
                      'contain COMPLETED visits, so a scheduled visit, any Jobber-side edit made after a visit '
                      'completed, and every job field are structurally invisible here - a zero on this report is a '
                      'zero on what it looks at, not an all-clear on the Jobber sync. '
                      'SEPARATELY it now also watches whether seven Jobber sync surfaces are still '
                      'RUNNING (failed / stalled / stuck / crash-signature). That half is about the '
                      'pipes, not the values, and it is deliberately blind to any sync surface not '
                      'named in its watched list. ',
            'what_it_means', case when v_total > 0
              then 'Something in the two-way sync needs a person. A shadow_conflict means both sides '
                   'changed and neither value was copied - nothing is blocked, the app works, the two '
                   'systems just stay different until someone makes them agree. An outbound_stuck '
                   'means a change made here never reached Jobber. An outbound_skipped_clear means a '
                   'field was emptied here and Jobber still shows the old value.'
              else 'No unresolved conflicts, no stuck pushes, no skipped clears on the two two-way fields.' end));

  return v_total;
end $function$;

CREATE OR REPLACE FUNCTION public.fn_notification_health_items(p_city jsonb, p_as_of timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH cfg AS (
    SELECT public.fn_city_email_delay() AS delay,
           coalesce((SELECT nullif(btrim(value), '')::timestamptz FROM public.app_config WHERE key = 'city_email_start_from'),
                    'infinity'::timestamptz) AS go_live,
           -- the first visit date the city email covers: the same constant as public.fn_admin_review_pending
           DATE '2026-09-15' AS scope_from,
           (p_as_of AT TIME ZONE 'America/New_York')::date AS today
  ),
  listed AS (
    SELECT DISTINCT (e->>'visit_id')::bigint AS visit_id
    FROM jsonb_array_elements(coalesce(p_city, '[]'::jsonb)) e
  ),
  -- real Admin Review sends (send-visit-photos-email)
  ar_rows AS (
    SELECT s.visit_id, s.sent_at, s.include_manifest IS TRUE AS with_manifest
    FROM public.visit_photo_email_sends s
    WHERE s.status = 'sent' AND NOT coalesce(s.is_test, false) AND s.sent_at <= p_as_of
  ),
  -- real city sends from the DERM Tracker or the automatic email, for a LIVE manifest linked to the visit and the
  -- visit's own client (derm_email_sends has no visit_id; that pair is the finest grain it has). A row whose reason
  -- starts 'attachment:manifest_images' is a letter that went with NOTHING attached (send-derm-email could build no
  -- report), so it does not count as the city having the manifest. A client copy (recipient_type 'client') never counts.
  dt_rows AS (
    SELECT mv.visit_id, d.sent_at, (d.sent_by_email IS NULL AND d.sent_at >= cfg.go_live) AS automatic
    FROM public.manifest_visits mv
    JOIN public.derm_manifests dm ON dm.id = mv.manifest_id AND dm.deleted_at IS NULL
    JOIN public.visits v ON v.id = mv.visit_id
    JOIN public.derm_email_sends d ON d.manifest_id = mv.manifest_id AND d.client_id = v.client_id
    CROSS JOIN cfg
    WHERE d.recipient_type = 'city' AND d.status = 'sent' AND NOT coalesce(d.is_test, false)
      AND coalesce(d.reason, '') NOT LIKE 'attachment:manifest_images%'
      AND d.sent_at <= p_as_of
  ),
  ar AS (
    SELECT visit_id, min(sent_at) AS first_at, bool_or(with_manifest) AS any_with_manifest,
           max(sent_at) FILTER (WHERE NOT with_manifest) AS last_without_at
    FROM ar_rows GROUP BY visit_id
  ),
  dt AS (
    SELECT visit_id, min(sent_at) AS first_at, (array_agg(automatic ORDER BY sent_at))[1] AS first_automatic
    FROM dt_rows GROUP BY visit_id
  ),
  base AS (
    SELECT v.id AS visit_id FROM public.visits v, cfg
     WHERE v.deleted_at IS NULL AND v.visit_status = 'completed' AND v.visit_date >= cfg.scope_from
    UNION SELECT visit_id FROM listed
    UNION SELECT ar.visit_id FROM ar, cfg WHERE ar.last_without_at >= cfg.go_live
  ),
  f AS (
    SELECT b.visit_id, v.client_id, c.client_code, v.property_id, coalesce(p.city, 'no city') AS city,
           v.visit_date, v.visit_status, v.deleted_at, v.derm_required,
           EXISTS (SELECT 1 FROM listed l WHERE l.visit_id = b.visit_id) AS listed,
           EXISTS (SELECT 1 FROM unnest(coalesce(p.city_emails, '{}'::text[])) e
                    WHERE e IS NOT NULL AND position('@' IN e) > 0) AS has_inbox,
           EXISTS (SELECT 1 FROM public.v_visit_not_for_city n WHERE n.visit_id = b.visit_id) AS grey_water,
           EXISTS (SELECT 1 FROM public.manifest_visits mv
                     JOIN public.derm_manifests dm ON dm.id = mv.manifest_id AND dm.deleted_at IS NULL
                    WHERE mv.visit_id = b.visit_id) AS has_manifest,
           coalesce(public.fn_is_non_customer(v.client_id, ARRAY['test', 'fixture']), false) AS test_client,
           ar.first_at AS ar_first_at, coalesce(ar.any_with_manifest, false) AS ar_with_manifest, ar.last_without_at,
           dt.first_at AS dt_first_at, dt.first_automatic,
           coalesce(pc.total_images, 0) AS photos_total, coalesce(pc.classified_images, 0) AS photos_sorted
    FROM base b
    LEFT JOIN public.visits v ON v.id = b.visit_id
    LEFT JOIN public.clients c ON c.id = v.client_id
    LEFT JOIN public.properties p ON p.id = v.property_id
    LEFT JOIN ar ON ar.visit_id = b.visit_id
    LEFT JOIN dt ON dt.visit_id = b.visit_id
    LEFT JOIN public.v_visit_photo_counts pc ON pc.visit_id = b.visit_id
  ),
  label AS (
    SELECT f.*, format('Visit %s (%s, %s, %s)', f.visit_id, coalesce(f.client_code, 'no client'), f.city,
                       coalesce(to_char(f.visit_date, 'Mon FMDD'), 'no date')) AS who
    FROM f
  ),
  -- A. listed, although the raw tables say no city email is due or one already went
  a AS (
    SELECT l.*, array_remove(ARRAY[
             CASE WHEN l.visit_status IS DISTINCT FROM 'completed' OR l.deleted_at IS NOT NULL
                  THEN 'the visit is not a live completed visit' END,
             CASE WHEN l.visit_date < cfg.scope_from
                  THEN 'it is dated before the city email started (Sep 15)' END,
             CASE WHEN l.test_client THEN 'it belongs to a test client' END,
             CASE WHEN l.derm_required IS FALSE
                  THEN 'it is not a DERM job (DERM required is off), so no city email is due' END,
             CASE WHEN l.ar_first_at IS NOT NULL
                  THEN 'Admin Review already sent its city email on ' || to_char(l.ar_first_at AT TIME ZONE 'America/New_York', 'Mon FMDD') END,
             CASE WHEN l.dt_first_at IS NOT NULL
                  THEN 'its manifest already went to the city on ' || to_char(l.dt_first_at AT TIME ZONE 'America/New_York', 'Mon FMDD')
                       || CASE WHEN l.first_automatic THEN ' (the automatic email)' ELSE ' (DERM Tracker, Send to city)' END END,
             CASE WHEN l.grey_water THEN 'it is grey water, which never goes to the city' END,
             CASE WHEN NOT l.has_inbox THEN 'its property has no city inbox on file' END
           ], NULL) AS why
    FROM label l CROSS JOIN cfg WHERE l.listed
  ),
  -- C. the city has the report but not the manifest, the manifest IS linked, and it has not followed well past the
  --    automatic email's delay. (No manifest linked at all is F, not C.) Dated since go-live only.
  c0 AS (
    SELECT l.* FROM label l, cfg
    WHERE l.last_without_at IS NOT NULL AND NOT l.ar_with_manifest AND l.dt_first_at IS NULL AND l.has_manifest
      AND l.deleted_at IS NULL AND l.visit_status = 'completed' AND l.visit_date >= cfg.scope_from AND NOT l.test_client
      AND l.derm_required IS NOT FALSE AND NOT l.grey_water
      AND l.last_without_at >= cfg.go_live
      AND l.last_without_at < p_as_of - (cfg.delay + interval '2 days')
  ),
  c AS (
    SELECT c0.*,
           (SELECT string_agg(DISTINCT k.status, ', ')
              FROM public.manifest_visits mv
              JOIN public.derm_manifests dm ON dm.id = mv.manifest_id AND dm.deleted_at IS NULL
              JOIN derm.v_city_email_candidates k ON k.manifest_id = mv.manifest_id AND k.client_id = c0.client_id
             WHERE mv.visit_id = c0.visit_id) AS sweep_status
    FROM c0
  ),
  -- D. a property with a DERM visit since go-live and no city inbox, in a city where 3+ other properties have one
  props AS (
    SELECT p.id, p.client_id, p.city, lower(btrim(p.city)) AS ck,
           EXISTS (SELECT 1 FROM unnest(coalesce(p.city_emails, '{}'::text[])) e
                    WHERE e IS NOT NULL AND position('@' IN e) > 0) AS has_inbox
    FROM public.properties p
    WHERE p.deleted_at IS NULL AND NOT coalesce(p.is_billing, false) AND nullif(btrim(p.city), '') IS NOT NULL
  ),
  d0 AS (
    SELECT x.id, x.city, x.ck, cl.client_code,
           (SELECT string_agg(v.id || ' (' || to_char(v.visit_date, 'Mon FMDD') || ')', ', ' ORDER BY v.visit_date, v.id)
              FROM public.visits v, cfg
             WHERE v.property_id = x.id AND v.deleted_at IS NULL AND v.visit_status = 'completed'
               AND v.derm_required IS TRUE AND v.visit_date >= cfg.scope_from) AS derm_visits
    FROM props x
    JOIN public.clients cl ON cl.id = x.client_id
    WHERE NOT x.has_inbox
      AND NOT coalesce(public.fn_is_non_customer(x.client_id, ARRAY['test', 'fixture']), false)
  ),
  d AS (
    SELECT d0.*, (SELECT count(*) FROM props y WHERE y.ck = d0.ck AND y.id <> d0.id AND y.has_inbox) AS city_inboxes
    FROM d0 WHERE d0.derm_visits IS NOT NULL
  ),
  -- E. the two 11 AM reminders' own run records (one public.sync_log row per real run, written by the edge functions
  --    and, when the vault key is missing, by the cron wrappers). A [TEST] run logs under '<source>_test' and carries
  --    details.test = true, and never counts. Clean word 'success'; failure word 'error'.
  e AS (
    SELECT s.src, s.label, s.job, r.last_at, r.last_status, r.last_error
    FROM (VALUES ('admin_review_reminder', 'Admin Review', 'admin-review-reminder'),
                 ('stamp_sheets_reminder', 'Stamp Studio', 'stamp-sheets-reminder'),
                 ('time_on_site_reminder', 'time on site', 'time-on-site-reminder'),
                 ('unopened_email_reminder', 'unopened email', 'unopened-email-reminder')) s(src, label, job)
    LEFT JOIN LATERAL (
      SELECT l.started_at AS last_at, l.status AS last_status,
             coalesce(l.error_details->>'message', l.details->>'reason', 'no reason recorded') AS last_error
      FROM public.sync_log l
      WHERE l.sync_source = s.src AND coalesce(l.details->>'test', 'false') <> 'true' AND l.started_at <= p_as_of
      ORDER BY l.started_at DESC LIMIT 1) r ON true
  ),
  items AS (
    SELECT jsonb_build_object(
             'kind', 'city_list_false_positive:visit-' || a.visit_id, 'issue', 'city_list_false_positive',
             'visit', a.visit_id, 'client_code', a.client_code, 'property', a.property_id,
             'reason', a.who || ' is on the Admin Review "city email not sent" list, but ' || array_to_string(a.why, '; ') || '.',
             'what_to_do', 'Do not send it to the city before checking. The 11 AM list (public.fn_admin_review_pending) and '
                           'this check disagree about this visit: find which of the two is wrong and fix that one.') AS item
      FROM a WHERE cardinality(a.why) > 0
    UNION ALL
    SELECT jsonb_build_object(
             'kind', 'city_list_missed:visit-' || l.visit_id, 'issue', 'city_list_missed',
             'visit', l.visit_id, 'client_code', l.client_code, 'property', l.property_id,
             'reason', l.who || ' is a completed DERM job with a city inbox, a manifest and all ' || l.photos_total
                       || ' photos sorted, and nothing has gone to the city, but the Admin Review list leaves it out, so nobody is reminded.',
             'what_to_do', 'Send it to the city from Admin Review, then find out why public.fn_admin_review_pending skipped it.')
      FROM label l CROSS JOIN cfg
     WHERE NOT l.listed AND l.deleted_at IS NULL AND l.visit_status = 'completed' AND l.visit_date >= cfg.scope_from
       AND l.derm_required IS TRUE AND NOT l.test_client AND l.has_inbox AND NOT l.grey_water AND l.has_manifest
       AND l.ar_first_at IS NULL AND l.dt_first_at IS NULL
       AND l.photos_total > 0 AND l.photos_sorted >= l.photos_total
    UNION ALL
    SELECT jsonb_build_object(
             'kind', 'manifest_follow_stalled:visit-' || c.visit_id, 'issue', 'manifest_follow_stalled',
             'visit', c.visit_id, 'client_code', c.client_code, 'property', c.property_id, 'sweep_status', c.sweep_status,
             'reason', c.who || ': Admin Review sent the city report without the manifest on '
                       || to_char(c.last_without_at AT TIME ZONE 'America/New_York', 'Mon FMDD') || ', and the manifest has still not gone to the city '
                       || floor(extract(epoch FROM p_as_of - c.last_without_at) / 86400)::int || ' days later. '
                       || CASE WHEN c.sweep_status IS NULL THEN 'Its manifest has no blacked-out copy yet, so the automatic email cannot send it.'
                               ELSE 'The automatic email for its manifest reads "' || c.sweep_status || '".' END,
             'what_to_do', 'Open the manifest in the DERM Tracker and press Send to city, or fix what holds the automatic email.')
      FROM c
    UNION ALL
    SELECT jsonb_build_object(
             'kind', 'city_inbox_missing:property-' || d.id, 'issue', 'city_inbox_missing',
             'property', d.id, 'client_code', d.client_code,
             'reason', 'Property ' || d.id || ' (' || d.client_code || ', ' || d.city || ') has DERM visits but no city inbox, while '
                       || d.city_inboxes || ' other ' || d.city || ' properties have one, so its city emails cannot go and the 11 AM list never shows them. '
                       || 'Completed DERM visits since Sep 15: ' || d.derm_visits || '.',
             'what_to_do', 'Add the city inbox to property ' || d.id || ' (the address the other ' || d.city
                           || ' properties use), then send its DERM visits to the city from Admin Review.')
      FROM d WHERE d.city_inboxes >= 3
    UNION ALL
    SELECT jsonb_build_object(
             'kind', 'reminder_not_run:' || e.src, 'issue', 'reminder_not_run', 'source', e.src,
             'reason', 'The ' || e.label || ' 11 AM Slack reminder has written no run record since '
                       || to_char(e.last_at AT TIME ZONE 'America/New_York', 'Mon FMDD FMHH12:MI AM') || ' ET. It writes one every day, '
                       'also when there is nothing to post, so the cron job did not run or the call never reached the reminder.',
             'what_to_do', 'Check cron job ' || e.job || ' in cron.job_run_details, the pg_net responses, and the logs of the edge function ' || e.job || '.')
      FROM e WHERE e.last_at IS NOT NULL AND e.last_at < p_as_of - interval '26 hours'
    UNION ALL
    SELECT jsonb_build_object(
             'kind', 'reminder_failed:' || e.src, 'issue', 'reminder_failed', 'source', e.src,
             'reason', 'The ' || e.label || ' 11 AM Slack reminder failed on its last run ('
                       || to_char(e.last_at AT TIME ZONE 'America/New_York', 'Mon FMDD FMHH12:MI AM') || ' ET): ' || left(e.last_error, 300) || '.',
             'what_to_do', 'Read that run''s row in public.sync_log (sync_source ' || e.src || ') and the logs of the edge function '
                           || e.job || ', fix the cause, and check Slack got the next post.')
      FROM e WHERE e.last_status = 'error'
    UNION ALL
    SELECT jsonb_build_object(
             'kind', 'no_manifest_after_14_days:visit-' || l.visit_id, 'issue', 'no_manifest_after_14_days',
             'visit', l.visit_id, 'client_code', l.client_code, 'property', l.property_id,
             'reason', l.who || ' is a completed DERM job with a city inbox, and ' || (cfg.today - l.visit_date)
                       || ' days later no manifest is linked to it, so its city email cannot go and the 11 AM list holds it.'
                       || coalesce(' Admin Review sent the city report without the manifest on '
                                   || to_char(l.last_without_at AT TIME ZONE 'America/New_York', 'Mon FMDD') || '.', ''),
             'what_to_do', 'Link this pumping''s manifest to the visit (DERM Tracker, or log the dump in the DUMP app) so the city '
                           'email can go. If there is no manifest for it, ask Fred whether the visit still needs a city email.')
      FROM label l CROSS JOIN cfg
     WHERE l.deleted_at IS NULL AND l.visit_status = 'completed' AND l.visit_date >= cfg.scope_from
       AND l.derm_required IS TRUE AND NOT l.test_client AND l.has_inbox AND NOT l.grey_water
       AND NOT l.has_manifest AND NOT l.ar_with_manifest
       AND l.visit_date < cfg.today - 14
    UNION ALL
    -- 2026-10-14_1505: what Resend reported back (public.v_email_delivery). Real sends to real customers only, last 7
    -- days, so a stale item ages out. Never an address in the text: bounce_reason is masked in the view.
    SELECT jsonb_build_object(
             'kind', 'email_not_delivered:' || ed.source_table || '-' || ed.send_id, 'issue', 'email_not_delivered',
             'client_code', cl.client_code, 'visit', ed.visit_id, 'manifest', ed.manifest_id, 'target', ed.target,
             'reason', CASE ed.target WHEN 'city' THEN 'The city email' ELSE 'The client email' END || ' for '
                       || coalesce(cl.client_code, 'no client') || ' sent '
                       || to_char(ed.sent_at AT TIME ZONE 'America/New_York', 'Mon FMDD FMHH12:MI AM') || ' ET '
                       || CASE ed.delivery_status
                            WHEN 'spam' THEN 'was reported as spam by the receiving email system.'
                            WHEN 'partly_bounced' THEN 'was refused by ' || ed.refused_count || ' of ' || ed.to_count || ' inboxes'
                                                       || coalesce(': ' || ed.bounce_reason, '') || '.'
                            ELSE 'was not delivered' || coalesce(': ' || ed.bounce_reason, '') || '.' END,
             'what_to_do', CASE ed.target
                             WHEN 'city' THEN 'Check the city emails on the property in the Client App, then send it to the city again.'
                             ELSE 'Check the client''s report email in the Client App, then send it again.' END)
      FROM public.v_email_delivery ed
      LEFT JOIN public.clients cl ON cl.id = ed.client_id
     WHERE NOT ed.is_test AND NOT coalesce(public.fn_is_non_customer(ed.client_id, ARRAY['test', 'fixture']), false)
       AND ed.delivery_status IN ('not_delivered', 'partly_bounced', 'spam')
       AND ed.sent_at > p_as_of - interval '7 days' AND ed.sent_at <= p_as_of
    UNION ALL
    SELECT jsonb_build_object(
             'kind', 'email_status_missing:' || ed.source_table || '-' || ed.send_id, 'issue', 'email_status_missing',
             'client_code', cl.client_code, 'visit', ed.visit_id, 'manifest', ed.manifest_id, 'target', ed.target,
             'reason', 'The ' || ed.target || ' email for ' || coalesce(cl.client_code, 'no client') || ' sent '
                       || to_char(ed.sent_at AT TIME ZONE 'America/New_York', 'Mon FMDD FMHH12:MI AM')
                       || ' ET has no delivery report from Resend after 2 hours, so the Resend webhook may have stopped.',
             'what_to_do', 'Check the webhook in the Resend dashboard (Webhooks, its recent attempts) and the logs of the edge '
                           'function webhook-resend. Once it works, run its backfill ({"backfill": true} with the service key) to fill the gap.')
      FROM public.v_email_delivery ed
      LEFT JOIN public.clients cl ON cl.id = ed.client_id
     WHERE NOT ed.is_test AND NOT coalesce(public.fn_is_non_customer(ed.client_id, ARRAY['test', 'fixture']), false)
       AND ed.delivery_status = 'no_status'
       AND ed.sent_at > p_as_of - interval '7 days' AND ed.sent_at < p_as_of - interval '2 hours'
    UNION ALL
    SELECT jsonb_build_object(
             'kind', 'email_delivery_incomplete:' || ed.source_table || '-' || ed.send_id, 'issue', 'email_delivery_incomplete',
             'client_code', cl.client_code, 'visit', ed.visit_id, 'manifest', ed.manifest_id, 'target', ed.target,
             'reason', 'The ' || ed.target || ' email for ' || coalesce(cl.client_code, 'no client') || ' sent '
                       || to_char(ed.sent_at AT TIME ZONE 'America/New_York', 'Mon FMDD FMHH12:MI AM') || ' ET reached '
                       || ed.delivered_count || ' of ' || ed.to_count || ' inboxes and is still '
                       || CASE ed.delivery_status WHEN 'delayed' THEN 'being held by the receiving email system' ELSE 'waiting for the rest' END
                       || ' a day later.',
             'what_to_do', 'Look the email up in the Resend dashboard (Emails). If an inbox keeps refusing it, check that address on the '
                           'property or client, then send again.')
      FROM public.v_email_delivery ed
      LEFT JOIN public.clients cl ON cl.id = ed.client_id
     WHERE NOT ed.is_test AND NOT coalesce(public.fn_is_non_customer(ed.client_id, ARRAY['test', 'fixture']), false)
       AND ed.delivery_status IN ('partly_delivered', 'delayed')
       AND ed.sent_at > p_as_of - interval '7 days' AND ed.sent_at < p_as_of - interval '24 hours'
    UNION ALL
    -- 2026-10-20_1900 (D5): since D5 the archive copy of a city email is its OWN email to derm@ayache.com, sent right
    -- after the city email. A real city send whose archive copy did not go (archive_resend_email_id NULL) is listed here,
    -- 15 minutes after the send, for 7 days. The city has its email; only our archive copy is missing.
    SELECT jsonb_build_object(
             'kind', 'city_email_archive_missing:' || x.src || '-' || x.id, 'issue', 'city_email_archive_missing',
             'client_code', cl.client_code, 'visit', x.visit_id, 'manifest', x.manifest_id,
             'reason', 'The city email for ' || coalesce(cl.client_code, 'no client') || ' sent '
                       || to_char(x.sent_at AT TIME ZONE 'America/New_York', 'Mon FMDD FMHH12:MI AM') || ' ET reached the city, but our archive copy '
                       || 'to derm@ayache.com did not go out' || coalesce(': ' || left(x.archive_error, 200), '') || '.',
             'what_to_do', 'Nothing is owed to the city. Keep a copy for the archive: the email is in the Resend dashboard (Emails) for 30 days. '
                           || 'Then read the logs of the edge function ' || x.fn || ' to see why the archive copy failed.')
      FROM (SELECT 'derm_email_sends'::text AS src, d.id, NULL::bigint AS visit_id, d.manifest_id, d.client_id, d.sent_at,
                   d.archive_error, 'send-derm-email'::text AS fn
              FROM public.derm_email_sends d
             WHERE d.recipient_type = 'city' AND d.status = 'sent' AND NOT coalesce(d.is_test, false)
               AND d.hidden_copies_separate IS TRUE AND d.archive_resend_email_id IS NULL
            UNION ALL
            SELECT 'visit_photo_email_sends', s.id, s.visit_id, NULL::bigint, v.client_id, s.sent_at,
                   s.archive_error, 'send-visit-photos-email'
              FROM public.visit_photo_email_sends s
              LEFT JOIN public.visits v ON v.id = s.visit_id
             WHERE s.status = 'sent' AND NOT coalesce(s.is_test, false)
               AND s.hidden_copies_separate IS TRUE AND s.archive_resend_email_id IS NULL) x
      LEFT JOIN public.clients cl ON cl.id = x.client_id
     WHERE NOT coalesce(public.fn_is_non_customer(x.client_id, ARRAY['test', 'fixture']), false)
       AND x.sent_at > p_as_of - interval '7 days' AND x.sent_at < p_as_of - interval '15 minutes'
    UNION ALL
    -- night_post_missing (#255, 2026-12-01_2200): a night route put-back whose Slack post was due and did not go out, from 15
    -- minutes after the event, for 7 days. Due = night_guard_slack 'on', or 'test' and the event is a test (the drift run's rule).
    -- The visits were put back; only the message is missing.
    SELECT jsonb_build_object(
             'kind', 'night_post_missing:' || e.id, 'issue', 'night_post_missing',
             'reason', 'The night route message for ' || coalesce(e.details ->> 'truck', 'no truck') || ', night of '
                       || to_char((e.details ->> 'shift_date')::date, 'Dy Mon FMDD') || ' ('
                       || to_char(e.started_at AT TIME ZONE 'America/New_York', 'Mon FMDD FMHH12:MI AM') || ' ET), did not reach Slack'
                       || coalesce(': ' || left(sp.error, 200), '') || '.',
             'what_to_do', 'The visits were put back in Jobber; only the message is missing. Tell the office in #apps-notifications, '
                           || 'then read the logs of the edge function sync-jobber-visit-drift.')
      FROM public.sync_log e
      LEFT JOIN public.slack_event_posts sp ON sp.event_kind = 'night_route_guard' AND sp.ref_id = e.id
     WHERE e.sync_source = 'night_route_guard' AND sp.posted_at IS NULL
       AND (SELECT value FROM public.app_config WHERE key = 'night_guard_slack') IN ('on', 'test')
       AND ((SELECT value FROM public.app_config WHERE key = 'night_guard_slack') = 'on' OR coalesce((e.details ->> 'test')::boolean, false))
       AND e.started_at > p_as_of - interval '7 days' AND e.started_at < p_as_of - interval '15 minutes'
    UNION ALL
    -- intake_post_missing (2026-11-05): a form back or a Site file version waiting whose Slack post did not go out, from 15
    -- minutes after the event, for 7 days. Only the alert is missing: the form or the version is saved and shows in its app.
    SELECT jsonb_build_object(
             'kind', 'intake_post_missing:' || y.event_kind || '-' || y.ref_id, 'issue', 'intake_post_missing',
             'client_code', cl.client_code, 'property', y.property_id,
             'reason', CASE y.event_kind WHEN 'form_back' THEN 'The intake form' ELSE 'The Site file version' END
                       || ' for ' || coalesce(cl.client_code, 'no client') || ' came in '
                       || to_char(y.event_at AT TIME ZONE 'America/New_York', 'Mon FMDD FMHH12:MI AM') || ' ET and its Slack post did not go out'
                       || coalesce(': ' || left(sp.error, 200), '') || '.',
             'what_to_do', 'Nothing is lost, but nobody was told. Open it in the Picture Planner (Forms, or Page Builder, Waiting) and tell the office. '
                           || 'Then read the logs of the edge function intake-slack-post.')
      FROM (SELECT 'form_back'::text AS event_kind, i.id AS ref_id, i.property_id, i.submitted_at AS event_at
              FROM public.property_intakes i
             WHERE i.submitted_at IS NOT NULL AND i.cancelled_at IS NULL
            UNION ALL
            SELECT 'version_waiting', pg.id, pg.property_id, pg.submitted_at
              FROM public.property_pages pg
             WHERE pg.approved_at IS NULL AND pg.rejected_at IS NULL) y
      JOIN public.properties pr ON pr.id = y.property_id
      LEFT JOIN public.clients cl ON cl.id = pr.client_id
      LEFT JOIN public.slack_event_posts sp ON sp.event_kind = y.event_kind AND sp.ref_id = y.ref_id
     WHERE sp.posted_at IS NULL
       AND NOT coalesce(public.fn_is_non_customer(pr.client_id, ARRAY['test', 'fixture']), false)
       AND y.event_at >= coalesce((SELECT nullif(btrim(value), '')::timestamptz FROM public.app_config WHERE key = 'intake_slack_posts_since'),
                                  'infinity'::timestamptz)
       AND y.event_at > p_as_of - interval '7 days' AND y.event_at < p_as_of - interval '15 minutes'
  )
  -- one item per key: the health scan upserts on (check, key), and a repeated key in one run would abort it
  SELECT coalesce(jsonb_agg(u.item ORDER BY u.item->>'kind'), '[]'::jsonb)
  FROM (SELECT DISTINCT ON (i.item->>'kind') i.item FROM items i ORDER BY i.item->>'kind') u
$function$;

-- ==== new functions and triggers ====
-- M10: has a stop of this truck-night been finished? (the night's members by its own real time and truck, or by the route a
-- finished stop was SENT with, as ops.fn_night_chain counts them)
CREATE FUNCTION public.fn_night_has_finished_stop(p_shift_date date, p_vehicle_id bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.visits v
      CROSS JOIN LATERAL public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh
     WHERE v.deleted_at IS NULL AND v.visit_status = 'completed' AND v.source IN ('visit-calendar', 'supabase_cron')
       AND v.visit_date BETWEEN p_shift_date AND p_shift_date + 1 AND sh.is_night AND sh.shift_date = p_shift_date
       AND v.vehicle_id IS NOT DISTINCT FROM p_vehicle_id)
  OR EXISTS (
    SELECT 1 FROM sync.jobber_schedule_sent s JOIN public.visits v ON v.id = s.entity_id
     WHERE s.entity_type = 'visit' AND v.deleted_at IS NULL AND v.visit_status = 'completed'
       AND nullif(s.chain_vehicle_id, 0) IS NOT DISTINCT FROM p_vehicle_id AND s.chain_vehicle_id IS NOT NULL
       AND s.sent_start_at >= (p_shift_date + time '06:00') AT TIME ZONE 'America/New_York'
       AND s.sent_start_at <  (p_shift_date + 1 + time '06:00') AT TIME ZONE 'America/New_York')
$fn$;

-- M11 (Fred's pick 3): at night only the Start goes to Jobber; a night End or Dump has no Jobber Task.
CREATE FUNCTION public.fn_marker_has_task(p_type text, p_date date, p_minutes integer, p_vehicle_id bigint, p_employee_id bigint)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
-- Night by the marker's own minute: 6:00 PM or later, or before 6:00 AM (the night of the evening before). Behind
-- night_chain_mode: 'off' = every marker has a Task, as before; 'test' = only a night of that truck (with no truck, of that
-- person) that holds a 112-YA visit and no other client's; 'on' = from night_chain_from. Read by the saga (create, update, the
-- net), the commit step and health item 2: one rule, every place that assumes a Task.
DECLARE
  v_mode text := coalesce((SELECT nullif(value, '') FROM public.app_config WHERE key = 'night_chain_mode'), 'off');
  v_from date := (SELECT nullif(value, '')::date FROM public.app_config WHERE key = 'night_chain_from');
  v_sd date;
BEGIN
  IF p_type IS NULL OR p_type NOT IN ('end', 'dump') OR p_minutes IS NULL OR p_date IS NULL
     OR (p_minutes >= 360 AND p_minutes < 1080) OR v_mode NOT IN ('test', 'on') THEN
    RETURN true;
  END IF;
  v_sd := CASE WHEN p_minutes >= 1080 THEN p_date ELSE p_date - 1 END;
  IF v_mode = 'on' THEN RETURN v_from IS NOT NULL AND v_sd < v_from; END IF;
  RETURN NOT (EXISTS (SELECT 1 FROM public.visits v JOIN public.clients c ON c.id = v.client_id
                       CROSS JOIN LATERAL public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh
                      WHERE v.deleted_at IS NULL AND v.visit_status IN ('scheduled', 'completed')
                        AND v.visit_date BETWEEN v_sd AND v_sd + 1 AND sh.is_night AND sh.shift_date = v_sd
                        AND CASE WHEN p_vehicle_id IS NOT NULL THEN v.vehicle_id = p_vehicle_id
                                 ELSE v.assigned_driver_id = p_employee_id
                                      OR EXISTS (SELECT 1 FROM public.visit_team t WHERE t.visit_id = v.id AND t.employee_id = p_employee_id) END
                        AND c.client_code = '112-YA')
          AND NOT EXISTS (SELECT 1 FROM public.visits v JOIN public.clients c ON c.id = v.client_id
                           CROSS JOIN LATERAL public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh
                          WHERE v.deleted_at IS NULL AND v.visit_status IN ('scheduled', 'completed')
                            AND v.visit_date BETWEEN v_sd AND v_sd + 1 AND sh.is_night AND sh.shift_date = v_sd
                            AND CASE WHEN p_vehicle_id IS NOT NULL THEN v.vehicle_id = p_vehicle_id
                                     ELSE v.assigned_driver_id = p_employee_id
                                          OR EXISTS (SELECT 1 FROM public.visit_team t WHERE t.visit_id = v.id AND t.employee_id = p_employee_id) END
                            AND c.client_code <> '112-YA'));
END $fn$;

-- M10: a night Start is held from its real minute, or from the first finished stop of its night: the re-pack leaves it alone
-- (ops.fn_night_chain returns no Start row then) and a person cannot move it (the saga refuses). Removing it stays possible.
CREATE FUNCTION public.fn_night_start_held(p_marker_id bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT coalesce((SELECT m.shift = 'night' AND m.marker_type = 'start'
                          AND (public.fn_start_frozen(m.marker_date, m.minutes) OR public.fn_night_has_finished_stop(m.shift_date, m.vehicle_id))
                     FROM ops.calendar_day_markers m WHERE m.id = p_marker_id), false)
$fn$;

-- P3: make Jobber follow one truck-night's route.
CREATE FUNCTION ops.request_night_chain_push(p_shift_date date, p_vehicle_id bigint, p_skip bigint[] DEFAULT '{}', p_with_start boolean DEFAULT true)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
-- For each place still to send (not held) whose slot differs from the SENT record (sync.jobber_schedule_sent; never from what
-- Jobber was last seen holding, so a person's move in Jobber stays visible to the drift run), ask ONE schedule-only push. Skipped:
-- visits in p_skip (their own trigger asked already, or their write was suppressed), a visit a person moved in Jobber after our last
-- send (the drift run puts it back and tells the office), rows another writer holds. The night Start's task goes through the M9
-- door (p_with_start). Only linked visits are members (ops.fn_night_chain), so an unlinked visit is never pushed here. Returns the
-- number of pushes asked; 0 at once while night_chain_mode is off.
DECLARE
  v_mode text := coalesce((SELECT nullif(value, '') FROM public.app_config WHERE key = 'night_chain_mode'), 'off');
  v_lt text;
  r record;
  n integer := 0;
  v_ids bigint[] := '{}';
BEGIN
  IF v_mode NOT IN ('test', 'on') OR p_shift_date IS NULL THEN RETURN 0; END IF;
  -- one writer per truck-night: two people editing one night wait for each other (3 s at most), never deadlock
  v_lt := current_setting('lock_timeout');
  PERFORM set_config('lock_timeout', '3s', true);
  PERFORM pg_advisory_xact_lock(hashtext('night_chain'), hashtext(p_shift_date::text || '|' || coalesce(p_vehicle_id, 0)::text));
  PERFORM set_config('lock_timeout', v_lt, true);
  FOR r IN
    SELECT c.kind, c.item_id, c.slot_start, c.slot_end, s.sent_start_at, s.sent_end_at, s.sent_at,
           o.start_at AS seen_start, o.value_first_seen_at AS seen_since
      FROM ops.fn_night_chain(p_shift_date, p_vehicle_id, NULL) c
      LEFT JOIN sync.jobber_schedule_sent s
        ON s.entity_type = CASE c.kind WHEN 'start' THEN 'calendar_day_marker' ELSE 'visit' END AND s.entity_id = c.item_id
      LEFT JOIN sync.jobber_visit_schedule_observed o ON c.kind = 'visit' AND o.visit_id = c.item_id
     WHERE c.pending AND NOT c.held
  LOOP
    CONTINUE WHEN r.sent_start_at IS NOT NULL
      AND date_trunc('minute', r.sent_start_at) = date_trunc('minute', r.slot_start)
      AND date_trunc('minute', r.sent_end_at) IS NOT DISTINCT FROM date_trunc('minute', r.slot_end);
    IF r.kind = 'visit' THEN
      CONTINUE WHEN r.item_id = ANY (coalesce(p_skip, '{}'));
      CONTINUE WHEN r.seen_start IS NOT NULL AND r.sent_start_at IS NOT NULL
        AND date_trunc('minute', r.seen_start) <> date_trunc('minute', r.sent_start_at)
        AND date_trunc('minute', r.seen_start) <> date_trunc('minute', r.slot_start)
        AND r.seen_since > r.sent_at + interval '2 minutes';
      PERFORM 1 FROM public.visits v WHERE v.id = r.item_id FOR UPDATE SKIP LOCKED;
      CONTINUE WHEN NOT FOUND;
      UPDATE public.visits SET sync_state = 'pending' WHERE id = r.item_id AND sync_state IS DISTINCT FROM 'pending';
      PERFORM public.fn_request_jobber_push(r.item_id, 'upsert', '["schedule"]'::jsonb);
      v_ids := v_ids || r.item_id;
      n := n + 1;
    ELSIF p_with_start AND r.item_id IS NOT NULL THEN
      PERFORM 1 FROM ops.calendar_day_markers m WHERE m.id = r.item_id FOR UPDATE SKIP LOCKED;
      CONTINUE WHEN NOT FOUND;
      -- M9: a plain touch keeps the push stamp; the door stamps it, so the retry net carries a send that fails
      PERFORM set_config('app.marker_chain_repack', 'on', true);
      UPDATE ops.calendar_day_markers SET minutes = minutes WHERE id = r.item_id;
      PERFORM set_config('app.marker_chain_repack', 'off', true);
      PERFORM public.fn_request_marker_push(r.item_id, 'upsert');
      n := n + 1;
    END IF;
  END LOOP;
  IF n > 0 THEN
    INSERT INTO public.sync_log (sync_source, started_at, finished_at, status, rows_updated, details)
    VALUES ('night_chain_repack', clock_timestamp(), clock_timestamp(), 'success', n,
            jsonb_build_object('shift_date', p_shift_date, 'vehicle_id', p_vehicle_id, 'visits', to_jsonb(v_ids),
                               'start', n - cardinality(v_ids)));
  END IF;
  RETURN n;
END $fn$;

-- P2: the fan-out after every UPDATE statement on public.visits.
CREATE FUNCTION public.fn_night_chain_fanout()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
-- One visit's change moves its neighbours' places while their rows stay the same. A row counts when it is Calendar-owned,
-- scheduled before or after, and its date, times, truck, status, deletion or source changed (compared here, never "UPDATE OF": a
-- date-only write moves start_at in a BEFORE trigger). Its old and new truck-nights are re-packed once each, in sorted order.
-- Exits at once while night_chain_mode is off. An error is logged to sync_log and the visit write goes through (the drift run is
-- the net). A changed row whose own trigger asked a schedule push (its times changed) is skipped, and under
-- app.suppress_jobber_push every changed row is (P2: obeyed for the changed row only; neighbours are always re-packed).
DECLARE
  v_mode text := coalesce((SELECT nullif(value, '') FROM public.app_config WHERE key = 'night_chain_mode'), 'off');
  v_suppress boolean := coalesce(current_setting('app.suppress_jobber_push', true), 'off') = 'on';
  g record;
BEGIN
  IF v_mode NOT IN ('test', 'on') THEN RETURN NULL; END IF;
  BEGIN
    FOR g IN
      WITH ch AS (
        SELECT n.id, o.visit_date AS od, o.start_at AS os, o.end_at AS oe, o.vehicle_id AS ov,
               n.visit_date AS nd, n.start_at AS ns, n.end_at AS ne, n.vehicle_id AS nv,
               (o.visit_date IS DISTINCT FROM n.visit_date OR o.start_at IS DISTINCT FROM n.start_at
                OR o.end_at IS DISTINCT FROM n.end_at) AS own_push
          FROM new_rows n JOIN old_rows o ON o.id = n.id
         WHERE (o.visit_date, o.start_at, o.end_at, o.vehicle_id, o.visit_status, o.deleted_at, o.source)
               IS DISTINCT FROM (n.visit_date, n.start_at, n.end_at, n.vehicle_id, n.visit_status, n.deleted_at, n.source)
           AND (o.visit_status = 'scheduled' OR n.visit_status = 'scheduled')
           AND (o.source IN ('visit-calendar', 'supabase_cron') OR n.source IN ('visit-calendar', 'supabase_cron'))
      ), grp AS (
        SELECT sh.shift_date AS sd, ch.ov AS vh FROM ch CROSS JOIN LATERAL public.fn_visit_shift(ch.od, ch.os, ch.oe) sh WHERE sh.is_night
        UNION
        SELECT sh.shift_date, ch.nv FROM ch CROSS JOIN LATERAL public.fn_visit_shift(ch.nd, ch.ns, ch.ne) sh WHERE sh.is_night
      )
      SELECT grp.sd, grp.vh,
             (SELECT coalesce(array_agg(ch.id), '{}') FROM ch WHERE v_suppress OR ch.own_push) AS skip
        FROM grp ORDER BY grp.sd, grp.vh NULLS FIRST
    LOOP
      PERFORM ops.request_night_chain_push(g.sd, g.vh, g.skip, true);
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    BEGIN
      INSERT INTO public.sync_log (sync_source, started_at, finished_at, status, rows_errored, error_details)
      VALUES ('night_chain_repack', now(), now(), 'error', 1,
              jsonb_build_object('where', 'visits fan-out', 'sqlstate', SQLSTATE, 'message', SQLERRM));
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'night chain fan-out failed and could not be logged: %', SQLERRM;
    END;
  END;
  RETURN NULL;
END $fn$;
CREATE TRIGGER trg_zz_night_chain_fanout AFTER UPDATE ON public.visits
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_night_chain_fanout();

-- P4: a Calendar visit becomes a member of its route when it is linked to Jobber (the create push links it). Its own create
-- sent its place "as if"; the neighbours follow here.
CREATE FUNCTION public.fn_night_chain_link_fanout()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_mode text := coalesce((SELECT nullif(value, '') FROM public.app_config WHERE key = 'night_chain_mode'), 'off');
  v public.visits;
  sh record;
BEGIN
  IF v_mode NOT IN ('test', 'on') THEN RETURN NULL; END IF;
  BEGIN
    SELECT * INTO v FROM public.visits WHERE id = NEW.entity_id;
    IF FOUND AND v.deleted_at IS NULL AND v.visit_status = 'scheduled' AND v.source IN ('visit-calendar', 'supabase_cron') THEN
      SELECT * INTO sh FROM public.fn_visit_shift(v.visit_date, v.start_at, v.end_at);
      IF sh.is_night THEN PERFORM ops.request_night_chain_push(sh.shift_date, v.vehicle_id, ARRAY[v.id], true); END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    BEGIN
      INSERT INTO public.sync_log (sync_source, started_at, finished_at, status, rows_errored, error_details)
      VALUES ('night_chain_repack', now(), now(), 'error', 1,
              jsonb_build_object('where', 'link fan-out', 'visit_id', NEW.entity_id, 'sqlstate', SQLSTATE, 'message', SQLERRM));
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'night chain link fan-out failed and could not be logged: %', SQLERRM;
    END;
  END;
  RETURN NULL;
END $fn$;
CREATE TRIGGER trg_zz_night_chain_link_fanout AFTER INSERT ON public.entity_source_links
  FOR EACH ROW WHEN (NEW.entity_type = 'visit' AND NEW.source_system = 'jobber')
  EXECUTE FUNCTION public.fn_night_chain_link_fanout();

-- P4: a night Start placed, moved or removed moves the places of its night's visits (the route begins at the Start). Its own
-- task is sent by its save, so the Start itself is not re-sent here (p_with_start false).
CREATE FUNCTION ops.fn_night_start_fanout()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_mode text := coalesce((SELECT nullif(value, '') FROM public.app_config WHERE key = 'night_chain_mode'), 'off');
  v_old boolean := false;
  v_new boolean := false;
BEGIN
  IF v_mode NOT IN ('test', 'on') THEN RETURN NULL; END IF;
  BEGIN
    IF TG_OP = 'DELETE' THEN
      v_old := OLD.marker_type = 'start' AND OLD.shift = 'night';
    ELSIF TG_OP = 'INSERT' THEN
      v_new := NEW.marker_type = 'start' AND NEW.shift = 'night';
    ELSIF (OLD.marker_date, OLD.minutes, OLD.shift, OLD.vehicle_id, OLD.marker_type)
          IS DISTINCT FROM (NEW.marker_date, NEW.minutes, NEW.shift, NEW.vehicle_id, NEW.marker_type) THEN
      v_old := OLD.marker_type = 'start' AND OLD.shift = 'night'
               AND (OLD.shift_date, OLD.vehicle_id) IS DISTINCT FROM (NEW.shift_date, NEW.vehicle_id);
      v_new := NEW.marker_type = 'start' AND NEW.shift = 'night';
    END IF;
    IF v_old THEN PERFORM ops.request_night_chain_push(OLD.shift_date, OLD.vehicle_id, '{}', false); END IF;
    IF v_new THEN PERFORM ops.request_night_chain_push(NEW.shift_date, NEW.vehicle_id, '{}', false); END IF;
  EXCEPTION WHEN OTHERS THEN
    BEGIN
      INSERT INTO public.sync_log (sync_source, started_at, finished_at, status, rows_errored, error_details)
      VALUES ('night_chain_repack', now(), now(), 'error', 1,
              jsonb_build_object('where', 'night Start fan-out', 'sqlstate', SQLSTATE, 'message', SQLERRM));
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'night Start fan-out failed and could not be logged: %', SQLERRM;
    END;
  END;
  RETURN NULL;
END $fn$;
CREATE TRIGGER trg_zz_night_start_fanout AFTER INSERT OR UPDATE OR DELETE ON ops.calendar_day_markers
  FOR EACH ROW EXECUTE FUNCTION ops.fn_night_start_fanout();

-- Health (plan section 12): a route visit still to do whose last send differs from its place, 45 minutes on.
CREATE FUNCTION public.fn_night_chain_stale_items(p_as_of timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'kind', 'night_chain_stale:' || x.id, 'issue', 'night_chain_stale', 'visit_id', x.id, 'client_code', x.client_code,
           'reason', format('Night visit %s, night of %s: Jobber was last sent %s, but its place in the route is %s, for 45 minutes or more.',
                            x.client_code, to_char(x.shift_date, 'Dy Mon FMDD'),
                            coalesce(to_char(x.sent_start_at AT TIME ZONE 'America/New_York', 'Mon FMDD FMHH12:MI AM'), 'nothing'),
                            to_char(x.slot_start AT TIME ZONE 'America/New_York', 'Mon FMDD FMHH12:MI AM')),
           'what_to_do', 'Open the visit in the Calendar. A red dot means the send failed: press Push to Jobber. If it stays, tell Fred.')
           ORDER BY x.id), '[]'::jsonb)
  FROM (SELECT v.id, c.client_code, s.shift_date, s.slot_start, s.slot_end, ss.sent_start_at, ss.sent_end_at, ss.sent_at
          FROM public.visits v
          JOIN public.clients c ON c.id = v.client_id
          CROSS JOIN LATERAL public.fn_visit_jobber_slot(v.id, NULL) s
          LEFT JOIN sync.jobber_schedule_sent ss ON ss.entity_type = 'visit' AND ss.entity_id = v.id
         WHERE v.deleted_at IS NULL AND v.visit_status = 'scheduled' AND v.source IN ('visit-calendar', 'supabase_cron')
           AND v.visit_date BETWEEN (p_as_of AT TIME ZONE 'America/New_York')::date - 1 AND (p_as_of AT TIME ZONE 'America/New_York')::date + 60
           AND s.chained
           AND (ss.sent_start_at IS NULL OR date_trunc('minute', ss.sent_start_at) <> date_trunc('minute', s.slot_start)
                OR date_trunc('minute', ss.sent_end_at) IS DISTINCT FROM date_trunc('minute', s.slot_end))
           AND coalesce(ss.sent_at, '-infinity'::timestamptz) < p_as_of - interval '45 minutes'
           AND v.updated_at < p_as_of - interval '45 minutes') x
$fn$;

REVOKE ALL ON FUNCTION public.fn_night_has_finished_stop(date, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_marker_has_task(text, date, integer, bigint, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_night_start_held(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION ops.request_night_chain_push(date, bigint, bigint[], boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_night_chain_fanout() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_night_chain_link_fanout() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION ops.fn_night_start_fanout() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_night_chain_stale_items(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_marker_has_task(text, date, integer, bigint, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_night_start_held(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION ops.request_night_chain_push(date, bigint, bigint[], boolean) TO service_role;

-- ==== cheap checks inside the transaction (behaviour: scripts/checks/night_repack_check.mjs) ====
DO $verify$
DECLARE f text := '';
BEGIN
  IF (SELECT count(*) FROM pg_trigger WHERE tgname IN ('trg_zz_night_chain_fanout', 'trg_zz_night_chain_link_fanout', 'trg_zz_night_start_fanout')) <> 3 THEN f := f || ' triggers'; END IF;
  IF pg_get_functiondef('ops.fn_marker_push_stamp()'::regprocedure) !~ 'marker_chain_repack' THEN f := f || ' stamp'; END IF;
  IF pg_get_functiondef('ops.marker_shift_decide(jsonb)'::regprocedure) !~ 'fn_night_has_finished_stop' THEN f := f || ' decide'; END IF;
  IF (SELECT count(*) FROM regexp_matches(pg_get_functiondef('ops.save_day_marker_step(text,bigint,uuid,jsonb,jsonb,jsonb,jsonb)'::regprocedure), 'fn_marker_has_task', 'g')) <> 2 THEN f := f || ' step'; END IF;
  IF pg_get_functiondef('public.log_jobber_sync_health()'::regprocedure) !~ 'fn_night_chain_stale_items' THEN f := f || ' sync'; END IF;
  IF pg_get_functiondef('public.fn_notification_health_items(jsonb,timestamp with time zone)'::regprocedure) !~ 'night_post_missing' THEN f := f || ' notif'; END IF;
  -- with the switch off (today) every marker has a Task and nothing re-packs
  IF public.fn_marker_has_task('end', date '2026-12-19', 1260, 4, 59) IS NOT TRUE THEN f := f || ' has_task_off'; END IF;
  IF ops.request_night_chain_push(date '2026-12-19', 4) <> 0 THEN f := f || ' repack_off'; END IF;
  IF has_function_privilege('authenticated', 'ops.request_night_chain_push(date,bigint,bigint[],boolean)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_marker_has_task(text,date,integer,bigint,bigint)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_marker_has_task(text,date,integer,bigint,bigint)', 'EXECUTE') THEN f := f || ' grants'; END IF;
  IF f <> '' THEN RAISE EXCEPTION 'VERIFY failed:%', f; END IF;
END $verify$;

COMMIT;
