-- Trello #255 (Htly7kE8), build step 5: the night Start, SWITCHED OFF (new switch night_start_mode = 'off').
-- Fred's pick 1: a night Start is the first visit's time minus the drive from the yard, with NO 30-minute block; its Jobber
-- task is 15 minutes, titled with the real time ("Night Start 9:00 PM (truck, driver)"). Fred, 2026-12-01: "go with step 5";
-- routing: "Supabase portal, me old" (both Calendars drop the block from their Start text before the switch goes on).
-- Plan: Building Apps/Ops Portal/docs/specs/2026-11-30-255-night-shift-view-plan.md, section 7 (M1 to M8). Design and what
-- moved to step 6 (night End/Dump without a task, the re-pack door, the held Start): mockups/.../step5_design.md.
-- While the switch is off every Start is decided 'day', so nothing changes for anyone: the 7 existing markers stay 'day'.
-- What changes (live bodies copied, anchored edits, md5-guarded):
--   1. ops.calendar_day_markers: + shift ('day' | 'night', default 'day'), + shift_date (generated: a night marker before noon
--      belongs to the evening before). The two unique indexes are rebuilt on (shift_date, shift, ...), so a truck can hold a
--      day Start and a night Start, and a 12:30 AM night Start no longer collides with the next day's Start.
--   2. NEW public.fn_start_block_minutes(shift) (30 day, 0 night), public.fn_night_start_on(visit) (the switch, 'test' = test
--      clients only), public.fn_night_first_visit(shift date, truck) (the first visit of the truck's night, the same members as
--      the route), ops.marker_shift_decide(values) (the server's decision for a new Start: shift, date, minute).
--   3. ops.start_first_visit: two more columns, shift and block_minutes (the Calendars' Start text reads them). Re-created.
--   4. ops.save_day_marker_step: a create may carry shift (set by the saga from ops.marker_shift_decide).
--   5. The Start judge and healer are for DAY Starts: ops.fn_start_judge, ops.fn_judge_starts, ops.preview_start_impact and
--      ops.start_heal_candidates skip a night Start (it follows its route, not the clock date's first visit).
--   6. ops.fn_night_chain reads the truck's real night Start marker (before: only an "as if" minute).
-- Rule 8: the table is already audited or not as before; adding columns is captured by any existing trigger.
-- Undo: 2026-12-01_rollback_night_start.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
BEGIN
  IF md5(pg_get_functiondef('ops.fn_start_judge()'::regprocedure)) <> md5('CREATE OR REPLACE FUNCTION ops.fn_start_judge()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''public'', ''ops'', ''pg_temp''
AS $function$
declare
  v_reason text;
  v_since  timestamptz;
begin
  -- The judge''s own write: it computed the flags itself and marked the write with this GUC.
  if coalesce(current_setting(''app.start_judge_write'', true), ''off'') = ''on'' then
    return NEW;
  end if;

  -- 2026-11-30 (#245): a TYPED truck Start (no ETA) remembers the first visit it was typed against, so the verdict can
  -- tell when that visit moves; a worked-out Start carries none. Only this trigger writes source_start_at.
  if NEW.marker_type = ''start'' and NEW.vehicle_id is not null and NEW.employee_id is not null then
    if NEW.eta_minutes is not null then
      NEW.source_start_at := null;
    elsif tg_op = ''INSERT'' then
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
  if NEW.marker_type = ''start'' and NEW.vehicle_id is not null and NEW.employee_id is not null
     and public.fn_start_recheck_enabled()
     and public.fn_start_frozen(NEW.marker_date, NEW.minutes) is not true then
    v_reason := public.fn_start_verdict(NEW.marker_date, NEW.vehicle_id, NEW.employee_id,
                                        NEW.source_visit_id, NEW.minutes, NEW.eta_minutes, NEW.source_start_at);
  end if;

  if v_reason is null then
    NEW.stale_reason := null;
    NEW.stale_since  := null;
  else
    if tg_op = ''UPDATE'' then           -- never read OLD on an INSERT
      if OLD.stale_reason is not null then v_since := OLD.stale_since; end if;
    end if;
    NEW.stale_reason := v_reason;
    NEW.stale_since  := coalesce(v_since, now());
  end if;
  return NEW;
end
$function$
') THEN RAISE EXCEPTION 'fn_start_judge changed since it was read: rebuild this file'; END IF;
  IF md5(pg_get_functiondef('ops.fn_judge_starts(date[])'::regprocedure)) <> md5('CREATE OR REPLACE FUNCTION ops.fn_judge_starts(p_dates date[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''public'', ''ops'', ''pg_temp''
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
     where m.marker_type = ''start'' and m.vehicle_id is not null and m.employee_id is not null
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
        select ''start-flags-judge'', clock_timestamp(), clock_timestamp(), ''error'', 1,
               jsonb_build_object(''message'', format(
                 ''The Start of day of truck %s on %s (%s, %s) began while it was still out of date (%s), so the crew had a wrong Jobber Task.'',
                 coalesce(v.name, r.vehicle_id::text), to_char(r.marker_date, ''Dy Mon FMDD''),
                 to_char(date ''2000-01-01'' + make_interval(mins => r.minutes), ''FMHH12:MI AM''),
                 coalesce(e.full_name, r.employee_id::text), r.stale_reason)),
               jsonb_build_object(''action'', ''froze_while_stale'', ''marker_id'', r.id, ''marker_date'', r.marker_date,
                                  ''vehicle_id'', r.vehicle_id, ''employee_id'', r.employee_id,
                                  ''minutes'', r.minutes, ''stale_reason'', r.stale_reason)
          from (select 1) one
          left join public.vehicles v on v.id = r.vehicle_id
          left join public.employees e on e.id = r.employee_id;
      end if;

      -- 2026-09-24_2100: removal and the driver swap moved to heal-day-starts, which changes the Jobber
      -- Task first and commits through ops.save_day_marker. The judge only flags.

      if v_reason is distinct from r.stale_reason then
        perform set_config(''app.start_judge_write'', ''on'', true);
        update ops.calendar_day_markers
           set stale_reason = v_reason,
               stale_since  = case when v_reason is null then null else coalesce(stale_since, now()) end
         where id = r.id;
        perform set_config(''app.start_judge_write'', ''off'', true);
        v_n := v_n + 1;
      end if;
    exception when others then        -- one bad marker is logged and skipped, never blocks the rest
      perform set_config(''app.start_judge_write'', ''off'', true);
      insert into public.sync_log (sync_source, started_at, finished_at, status, rows_errored, error_details, details)
      values (''start-flags-judge'', now(), now(), ''error'', 1,
              jsonb_build_object(''sqlstate'', sqlstate, ''message'', sqlerrm),
              jsonb_build_object(''marker_id'', r.id, ''marker_date'', r.marker_date));
    end;
  end loop;
  return v_n;
end
$function$
') THEN RAISE EXCEPTION 'fn_judge_starts changed since it was read: rebuild this file'; END IF;
  IF md5(pg_get_functiondef('ops.preview_start_impact(jsonb)'::regprocedure)) <> md5('CREATE OR REPLACE FUNCTION ops.preview_start_impact(p_changes jsonb)
 RETURNS TABLE(marker_id bigint, marker_date date, vehicle_id bigint, truck_name text, minutes smallint, employee_id bigint, driver_name text, leaving jsonb, anytime_codes text[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''public'', ''ops'', ''pg_temp''
AS $function$
begin
  perform hr.fn_require_app(''visit_calendar'', ''view'');   -- 2026-10-21_0900 access phase 5
  -- p_changes: one object per visit the gesture writes, with the keys the write changes:
  --   {"visit_id": 5994, "visit_date": "2026-09-26"}                 a date move (a ripple link too);
  --   {"visit_id": 5994, "start_at": "...", "end_at": "..."}         a time change; start_at null = Anytime;
  --   {"visit_id": 5994, "vehicle_id": 2 | null}                     a truck change (null = No truck);
  --   {"visit_id": 5994, "visit_status": "completed" | "skipped"}   a status change;
  --   {"visit_id": 5994, "deleted": true}                            a delete or an unschedule.
  -- As in the real write: a date move without start_at keeps the ET wall-clock time
  -- (ripple_reschedule_visit), and a start_at without visit_date moves the date with it
  -- (trg_aa_reconcile_operating_date). Returns one row per unfrozen truck Start whose truck-day HAS a
  -- timed visit now and would have NONE after the gesture.
  if p_changes is null or jsonb_typeof(p_changes) <> ''array'' then
    raise exception ''The Start of day check needs the list of visit changes.''
      using errcode = ''22023'', detail = ''blocker=bad_changes in ops.preview_start_impact'';
  end if;

  return query
  with ch as (
    select v.id, v.visit_date as old_date, v.vehicle_id as old_vehicle,
           v.visit_status as old_status, v.start_at as old_start, v.end_at as old_end,
           d.nd as new_date,
           case when c ? ''start_at'' then (c->>''start_at'')::timestamptz
                else ((v.start_at at time zone ''America/New_York'') + make_interval(days => d.nd - v.visit_date))
                       at time zone ''America/New_York'' end as new_start,
           case when c ? ''end_at'' then (c->>''end_at'')::timestamptz
                else ((v.end_at at time zone ''America/New_York'') + make_interval(days => d.nd - v.visit_date))
                       at time zone ''America/New_York'' end as new_end,
           case when c ? ''vehicle_id'' then (c->>''vehicle_id'')::bigint else v.vehicle_id end as new_vehicle,
           coalesce(c->>''visit_status'', v.visit_status) as new_status,
           coalesce((c->>''deleted'')::boolean, false) as new_deleted,
           coalesce(prop.latitude, pp.latitude) is not null
             and coalesce(prop.longitude, pp.longitude) is not null as has_coords,
           cl.client_code, cl.name as client_name
      from jsonb_array_elements(p_changes) as x(c)
      join public.visits v on v.id = (c->>''visit_id'')::bigint and v.deleted_at is null
      join public.clients cl on cl.id = v.client_id
      left join public.properties prop on prop.id = v.property_id
      left join public.properties pp on pp.client_id = v.client_id and pp.is_primary = true
     cross join lateral (select coalesce((c->>''visit_date'')::date,
                                         case when c ? ''start_at'' and c->>''start_at'' is not null
                                              then ((c->>''start_at'')::timestamptz at time zone ''America/New_York'')::date end,
                                         v.visit_date) as nd) d
  ),
  -- the same timed-visit test as public.fn_start_first_visit, applied to the proposed state
  q as (
    select ch.*,
           (ch.new_status = ''scheduled'' and not ch.new_deleted and ch.new_start is not null and ch.has_coords
            and not ((ch.new_start at time zone ''America/New_York'')::time = ''00:00:00''::time
                     and ch.new_end is not null and (ch.new_end - ch.new_start) >= ''23:00:00''::interval)) as new_timed,
           (ch.old_status = ''scheduled'' and ch.old_start is not null and ch.has_coords
            and not ((ch.old_start at time zone ''America/New_York'')::time = ''00:00:00''::time
                     and ch.old_end is not null and (ch.old_end - ch.old_start) >= ''23:00:00''::interval)) as old_timed
      from ch
  ),
  starts as (
    select distinct m.id, m.marker_date, m.vehicle_id, m.minutes, m.employee_id
      from ops.calendar_day_markers m
      join q on q.old_date = m.marker_date and q.old_vehicle = m.vehicle_id and q.old_timed
     where m.marker_type = ''start'' and m.vehicle_id is not null and m.employee_id is not null
       and public.fn_start_frozen(m.marker_date, m.minutes) is not true
  )
  select s.id, s.marker_date, s.vehicle_id, t.name, s.minutes, s.employee_id, e.full_name,
         (select jsonb_agg(jsonb_build_object(''visit_id'', q.id, ''client_code'', q.client_code,
                                              ''client_name'', q.client_name, ''new_date'', q.new_date,
                                              ''new_vehicle_id'', q.new_vehicle, ''new_status'', q.new_status,
                                              ''deleted'', q.new_deleted, ''anytime'', q.new_start is null)
                           order by q.old_start, q.id)
            from q where q.old_date = s.marker_date and q.old_vehicle = s.vehicle_id and q.old_timed),
         array(select distinct c2.client_code
                 from public.visits v2 join public.clients c2 on c2.id = v2.client_id
                where v2.deleted_at is null and v2.visit_status = ''scheduled''
                  and v2.visit_date = s.marker_date and v2.vehicle_id = s.vehicle_id
                  and v2.id not in (select q.id from q)
                  and (v2.start_at is null
                       or ((v2.start_at at time zone ''America/New_York'')::time = ''00:00:00''::time
                           and v2.end_at is not null and (v2.end_at - v2.start_at) >= ''23:00:00''::interval))
                order by c2.client_code)
    from starts s
    left join public.vehicles t on t.id = s.vehicle_id
    left join public.employees e on e.id = s.employee_id
   where exists (select 1 from public.fn_start_first_visit(s.marker_date, s.vehicle_id))
     and not exists (select 1 from public.fn_start_first_visit(s.marker_date, s.vehicle_id,
                                                               array(select q.id from q)))
     and not exists (select 1 from q where q.new_date = s.marker_date and q.new_vehicle = s.vehicle_id
                                         and q.new_timed)
   order by s.marker_date, s.vehicle_id;
end
$function$
') THEN RAISE EXCEPTION 'preview_start_impact changed since it was read: rebuild this file'; END IF;
  IF md5(pg_get_functiondef('ops.start_heal_candidates()'::regprocedure)) <> md5('CREATE OR REPLACE FUNCTION ops.start_heal_candidates()
 RETURNS TABLE(kind text, marker_id bigint, marker_date date, vehicle_id bigint, employee_id bigint, minutes smallint, eta_minutes integer, first_visit_id bigint, first_start_at timestamp with time zone, latitude numeric, longitude numeric, driver_id bigint, driver_name text, client_code text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''public'', ''ops'', ''pg_temp''
AS $function$
  -- Truck Starts the healer can fix, not frozen, whose link is older than 10 s:
  --   remove     flagged ''no timed visit''; with a link, or never linked and older than 10 minutes (then
  --              there is no Task to delete).
  --   driver     flagged ''driver changed'', and its first visit is still the one it was made for, with a driver.
  --   recompute  a truck Start flagged ''first visit changed'' (worked out, or typed by hand since 2026-11-30, #245).
  -- A refused Start waits while its first visit (same id and start) is unchanged: 10 minutes for a missing
  -- driver or a Jobber refusal, 1 hour for a drive time that could not be computed, and until the first
  -- visit changes for a refusal that cannot improve. A marker another writer is changing is left for the
  -- next run. At most 10 per run.
  select case m.stale_reason when ''no timed visit'' then ''remove'' when ''driver changed'' then ''driver''
                             else ''recompute'' end,
         m.id, m.marker_date, m.vehicle_id, m.employee_id, m.minutes, m.eta_minutes,
         f.id, f.start_at, f.latitude, f.longitude, f.driver_id, f.driver_name, f.client_code
    from ops.calendar_day_markers m
    left join public.entity_source_links l
      on l.entity_type = ''calendar_day_marker'' and l.source_system = ''jobber'' and l.entity_id = m.id
    left join lateral public.fn_start_first_visit(m.marker_date, m.vehicle_id) f on true
   where public.fn_start_heal_enabled()
     and m.marker_type = ''start'' and m.vehicle_id is not null and m.employee_id is not null
     and public.fn_start_frozen(m.marker_date, m.minutes) is not true
     and not exists (select 1 from ops.marker_jobber_claims c where c.marker_id = m.id and c.until >= now())
     and (   (m.stale_reason = ''no timed visit''
              and ((l.id is not null and l.synced_at < now() - interval ''10 seconds'')
                   or (l.id is null and m.created_at < now() - interval ''10 minutes'')))
          or (m.stale_reason = ''driver changed'' and l.synced_at < now() - interval ''10 seconds''
              and f.id = m.source_visit_id and f.driver_id is not null)
          or (m.stale_reason = ''first visit changed'' and f.id is not null
              and l.synced_at < now() - interval ''10 seconds''))
     and not exists (select 1 from ops.start_heal_attempts a
                      where a.marker_id = m.id and a.outcome <> ''healed''
                        and a.attempted_at > now() - case a.outcome
                                                       when ''no_driver'' then interval ''10 minutes''
                                                       when ''jobber_failed'' then interval ''10 minutes''
                                                       when ''failed'' then interval ''10 minutes''
                                                       when ''eta_unknown'' then interval ''1 hour''
                                                       when ''eta_implausible'' then interval ''1 hour''
                                                       else interval ''100 years'' end
                        and a.first_visit_id is not distinct from f.id
                        and a.first_start_at is not distinct from f.start_at)
   order by m.marker_date, m.id
   limit 10
$function$
') THEN RAISE EXCEPTION 'start_heal_candidates changed since it was read: rebuild this file'; END IF;
  IF md5(pg_get_functiondef('ops.save_day_marker_step(text,bigint,uuid,jsonb,jsonb,jsonb,jsonb)'::regprocedure)) <> md5('CREATE OR REPLACE FUNCTION ops.save_day_marker_step(p_op text, p_marker_id bigint, p_token uuid, p_expect jsonb, p_values jsonb, p_task jsonb, p_heal jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''public'', ''ops'', ''pg_temp''
AS $function$
declare
  v       jsonb := coalesce(p_values, ''{}''::jsonb);
  e       jsonb := coalesce(p_expect, ''{}''::jsonb);
  v_kind  text  := p_heal->>''kind'';
  v_keys  text[];
  v_bad   text;
  v_gid   text;
  v_plan  jsonb;
  m       ops.calendar_day_markers%rowtype;
  v_after ops.calendar_day_markers%rowtype;
  f       record;
begin
  -- ---- the call itself -------------------------------------------------------------------------------
  if p_op is null or p_op not in (''create'', ''update'', ''delete'', ''relink'') then
    raise exception using errcode = ''22023'', message = ''Unknown marker operation.'',
      detail = format(''blocker=bad_op (%s) in ops.save_day_marker'', p_op);
  end if;
  if v_kind is not null and not ((v_kind = ''remove'' and p_op = ''delete'')
                                 or (v_kind in (''driver'', ''recompute'') and p_op = ''update'')) then
    raise exception using errcode = ''22023'', message = ''Unknown automatic fix.'',
      detail = format(''blocker=bad_heal (%s for %s) in ops.save_day_marker'', v_kind, p_op);
  end if;
  if jsonb_typeof(v) <> ''object'' or jsonb_typeof(e) <> ''object'' then
    raise exception using errcode = ''22023'', message = ''The marker values must be an object.'',
      detail = ''blocker=bad_shape in ops.save_day_marker'';
  end if;
  -- What a caller may write. Never the flags (the judge''s), push_changed_at (the stamp''s), the ids, or
  -- dump_visit_id (the Calendar sets it directly after create_dump_visit). A marker''s type, truck and dump
  -- site never change after it is placed: a move of a dump marker is a delete and a new place.
  v_keys := case p_op
    when ''create'' then array[''marker_type'', ''marker_date'', ''minutes'', ''dump_site'', ''vehicle_id'', ''employee_id'',
                             ''source_visit_id'', ''eta_minutes'', ''eta_computed_at'']
    when ''update'' then array[''marker_date'', ''minutes'', ''employee_id'', ''source_visit_id'', ''eta_minutes'', ''eta_computed_at'']
    else array[]::text[] end;
  select string_agg(k, '', '' order by k) into v_bad from jsonb_object_keys(v) k where k <> all (v_keys);
  if v_bad is not null then
    raise exception using errcode = ''22023'', message = format(''These marker fields cannot be written here: %s.'', v_bad),
      detail = ''blocker=bad_field in ops.save_day_marker'';
  end if;
  if v_kind = ''driver'' and exists (select 1 from jsonb_object_keys(v) k where k <> ''employee_id'') then
    raise exception using errcode = ''22023'', message = ''A driver fix may only change the driver.'',
      detail = ''blocker=bad_heal_patch in ops.save_day_marker'';
  end if;
  if p_task is not null and (jsonb_typeof(p_task) <> ''object''
                             or coalesce(p_task->>''gid'', '''') = '''' or coalesce(p_task->>''title'', '''') = '''') then
    raise exception using errcode = ''22023'', message = ''The Jobber Task must have an id and a title.'',
      detail = ''blocker=bad_task in ops.save_day_marker'';
  end if;

  -- ---- create -----------------------------------------------------------------------------------------
  if p_op = ''create'' then
    insert into ops.calendar_day_markers (marker_type, marker_date, minutes, dump_site, vehicle_id, employee_id,
                                          source_visit_id, eta_minutes, eta_computed_at)
    values (v->>''marker_type'', (v->>''marker_date'')::date, (v->>''minutes'')::smallint, v->>''dump_site'',
            (v->>''vehicle_id'')::bigint, (v->>''employee_id'')::bigint, (v->>''source_visit_id'')::bigint,
            (v->>''eta_minutes'')::integer, (v->>''eta_computed_at'')::timestamptz)
    returning * into v_after;
    m := v_after;
  else
    -- ---- the claim: only the writer holding it may commit (an existing marker has no other writer) ----
    -- 2026-09-24_2145: the claim row is LOCKED, so a take-over waits for this commit and vice versa.
    perform 1 from ops.marker_jobber_claims c where c.marker_id = p_marker_id and c.token = p_token for update;
    if p_token is null or not found then
      raise exception using errcode = ''ZZ005'', message = ''This marker was taken over by another save.'',
        detail = ''blocker=claim_lost in ops.save_day_marker'';
    end if;
    -- ---- the row, locked, and the compare-and-swap ------------------------------------------------------
    select * into m from ops.calendar_day_markers where id = p_marker_id for update;
    if not found then
      if p_op = ''delete'' then
        delete from ops.marker_jobber_claims where marker_id = p_marker_id and token = p_token;
        return jsonb_build_object(''outcome'', ''gone'', ''marker_id'', p_marker_id);
      end if;
      raise exception using errcode = ''P0002'', message = ''This marker was already removed.'',
        detail = ''blocker=gone in ops.save_day_marker'';
    end if;
    select l.source_id into v_gid from public.entity_source_links l
     where l.entity_type = ''calendar_day_marker'' and l.source_system = ''jobber'' and l.entity_id = m.id;
    -- Each key present in p_expect must still hold: what the caller read before it pushed to Jobber. The
    -- claim keeps other savers out; this catches a direct SQL write in between (a script, an old Calendar
    -- tab until the revoke), and the caller then puts Jobber back to the committed row.
    if    (e ? ''marker_date'' and m.marker_date is distinct from (e->>''marker_date'')::date)
       or (e ? ''marker_type'' and m.marker_type is distinct from e->>''marker_type'')
       or (e ? ''minutes''     and m.minutes     is distinct from (e->>''minutes'')::smallint)
       or (e ? ''vehicle_id''  and m.vehicle_id  is distinct from (e->>''vehicle_id'')::bigint)
       or (e ? ''employee_id'' and m.employee_id is distinct from (e->>''employee_id'')::bigint)
       or (e ? ''dump_site''   and m.dump_site   is distinct from e->>''dump_site'')
       or (e ? ''link_gid''    and v_gid         is distinct from e->>''link_gid'') then
      raise exception using errcode = ''ZZ002'',
        message = ''This marker was changed somewhere else while you were saving.'',
        detail = ''blocker=changed_elsewhere in ops.save_day_marker'';
    end if;

    -- ---- the healer: re-check the fix under the lock ------------------------------------------------
    if v_kind is not null then
      if not public.fn_start_heal_enabled() then
        return jsonb_build_object(''outcome'', ''off'', ''marker_id'', m.id);
      elsif m.marker_type <> ''start'' or m.vehicle_id is null or m.employee_id is null then
        return jsonb_build_object(''outcome'', ''not_derived'', ''marker_id'', m.id);
      elsif public.fn_start_frozen(m.marker_date, m.minutes) is true then
        return jsonb_build_object(''outcome'', ''frozen'', ''marker_id'', m.id);
      end if;
      if v_kind = ''remove'' then
        if public.fn_start_verdict(m.marker_date, m.vehicle_id, m.employee_id, m.source_visit_id, m.minutes,
                                   m.eta_minutes, m.source_start_at) is distinct from ''no timed visit'' then
          return jsonb_build_object(''outcome'', ''changed'', ''marker_id'', m.id);
        end if;
      elsif v_kind = ''driver'' then
        select * into f from public.fn_start_first_visit(m.marker_date, m.vehicle_id);
        if f.id is null or f.id is distinct from m.source_visit_id
           or f.id is distinct from (p_heal->>''first_visit_id'')::bigint
           or f.driver_id is null or f.driver_id is distinct from (v->>''employee_id'')::bigint then
          return jsonb_build_object(''outcome'', ''changed'', ''marker_id'', m.id);
        end if;
      else
        v_plan := ops.apply_start_heal(m.id, (p_heal->>''first_visit_id'')::bigint,
                                       (p_heal->>''first_start_at'')::timestamptz, (p_heal->>''driver_id'')::bigint,
                                       (p_heal->>''eta_minutes'')::integer, true);
        if v_plan->>''outcome'' is distinct from ''ready'' then return v_plan; end if;
        if (v_plan->>''to_minutes'')::integer is distinct from (v->>''minutes'')::integer
           or (v_plan->>''to_employee_id'')::bigint is distinct from (v->>''employee_id'')::bigint
           or (p_heal->>''first_visit_id'')::bigint is distinct from (v->>''source_visit_id'')::bigint
           or (p_heal->>''eta_minutes'')::integer is distinct from (v->>''eta_minutes'')::integer then
          return jsonb_build_object(''outcome'', ''changed'', ''marker_id'', m.id);
        end if;
      end if;
    end if;

    -- ---- delete -----------------------------------------------------------------------------------
    if p_op = ''delete'' then
      delete from ops.calendar_day_markers where id = m.id;
      delete from public.entity_source_links
       where entity_type = ''calendar_day_marker'' and source_system = ''jobber'' and entity_id = m.id;
      delete from ops.marker_jobber_claims where marker_id = m.id and token = p_token;
      return jsonb_build_object(''outcome'', case when v_kind is null then ''deleted'' else ''healed'' end,
                                ''marker'', to_jsonb(m));
    end if;

    -- ---- update -------------------------------------------------------------------------------------
    if p_op = ''update'' then
      begin
        update ops.calendar_day_markers
           set marker_date     = case when v ? ''marker_date''     then (v->>''marker_date'')::date            else marker_date end,
               minutes         = case when v ? ''minutes''         then (v->>''minutes'')::smallint            else minutes end,
               employee_id     = case when v ? ''employee_id''     then (v->>''employee_id'')::bigint          else employee_id end,
               source_visit_id = case when v ? ''source_visit_id'' then (v->>''source_visit_id'')::bigint      else source_visit_id end,
               eta_minutes     = case when v ? ''eta_minutes''     then (v->>''eta_minutes'')::integer         else eta_minutes end,
               eta_computed_at = case when v ? ''eta_computed_at'' then (v->>''eta_computed_at'')::timestamptz else eta_computed_at end
         where id = m.id
        returning * into v_after;
        -- The trigger judges the row as written: a fix that does not leave it fresh is undone (the block
        -- is a savepoint) and recorded, so the Start backs off instead of being tried on every kick.
        if v_kind is not null and v_after.stale_reason is not null then
          raise exception using message = ''START_HEAL_UNRESOLVABLE'';
        end if;
      exception when raise_exception then
        if sqlerrm <> ''START_HEAL_UNRESOLVABLE'' then raise; end if;
        insert into ops.start_heal_attempts (marker_id, first_visit_id, first_start_at, outcome, attempted_at)
        values (m.id, (p_heal->>''first_visit_id'')::bigint, (p_heal->>''first_start_at'')::timestamptz,
                ''unresolvable'', now())
        on conflict (marker_id) do update
           set first_visit_id = excluded.first_visit_id, first_start_at = excluded.first_start_at,
               outcome = excluded.outcome, attempted_at = excluded.attempted_at;
        return jsonb_build_object(''outcome'', ''unresolvable'', ''marker_id'', m.id);
      end;
      -- 🛑 A change Jobber can see is never committed without the Task that shows it. Under the
      -- suppression it would not be pushed, and unstamped it would never be retried: a silent divergence.
      if p_task is null and (v_after.marker_date is distinct from m.marker_date
                             or v_after.minutes is distinct from m.minutes
                             or v_after.employee_id is distinct from m.employee_id) then
        raise exception using errcode = ''ZZ003'', message = ''A change Jobber can see needs its Jobber Task first.'',
          detail = ''blocker=unpushed_change in ops.save_day_marker'';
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
    values (''calendar_day_marker'', v_after.id, ''jobber'', p_task->>''gid'', p_task->>''title'', ''calendar_saga'', now())
    on conflict (entity_type, entity_id, source_system) do update
       set source_id = excluded.source_id, source_name = excluded.source_name,
           match_method = excluded.match_method, synced_at = excluded.synced_at;
  elsif p_op = ''relink'' then
    delete from public.entity_source_links
     where entity_type = ''calendar_day_marker'' and source_system = ''jobber'' and entity_id = v_after.id;
  end if;

  if v_kind is not null then
    insert into ops.start_heal_attempts (marker_id, first_visit_id, first_start_at, outcome, attempted_at)
    values (v_after.id, (p_heal->>''first_visit_id'')::bigint, (p_heal->>''first_start_at'')::timestamptz, ''healed'', now())
    on conflict (marker_id) do update
       set first_visit_id = excluded.first_visit_id, first_start_at = excluded.first_start_at,
           outcome = excluded.outcome, attempted_at = excluded.attempted_at;
  end if;

  return jsonb_build_object(''outcome'', case when v_kind is not null then ''healed''
                                            when p_op = ''relink'' then ''relinked'' else ''saved'' end,
                            ''marker'', to_jsonb(v_after),
                            ''before'', case when p_op = ''create'' then null else to_jsonb(m) end);
end
$function$
') THEN RAISE EXCEPTION 'save_day_marker_step changed since it was read: rebuild this file'; END IF;
  IF md5(pg_get_functiondef('ops.start_first_visit(date,bigint)'::regprocedure)) <> md5('CREATE OR REPLACE FUNCTION ops.start_first_visit(p_date date, p_vehicle_id bigint)
 RETURNS TABLE(id bigint, start_at timestamp with time zone, latitude numeric, longitude numeric, driver_id bigint, driver_name text, client_code text, client_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''public'', ''pg_temp''
AS $function$ select * from public.fn_start_first_visit(p_date, p_vehicle_id) $function$
') THEN RAISE EXCEPTION 'ops.start_first_visit changed since it was read: rebuild this file'; END IF;
  IF md5(pg_get_functiondef('public.fn_start_first_visit(date,bigint,bigint[])'::regprocedure)) <> md5('CREATE OR REPLACE FUNCTION public.fn_start_first_visit(p_date date, p_vehicle_id bigint, p_exclude_visit_ids bigint[] DEFAULT NULL::bigint[])
 RETURNS TABLE(id bigint, start_at timestamp with time zone, latitude numeric, longitude numeric, driver_id bigint, driver_name text, client_code text, client_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''public'', ''pg_temp''
AS $function$
  -- The truck''s first timed, scheduled, geo-coded visit that day, on the ASSIGNED truck only (Fred,
  -- 2026-09-23: "go by assigned trucks only"). Driver, coordinates and the all-day rule are copied
  -- verbatim from ops.v_calendar_visit (lines 90-91, 110-112, 127 and the fa lateral), so the only
  -- intended difference from the view is visits.vehicle_id in place of the effective truck.
  select v.id, v.start_at,
         coalesce(prop.latitude, pp.latitude), coalesce(prop.longitude, pp.longitude),
         d.driver_id, e.full_name, c.client_code, c.name
    from public.visits v
    join public.clients c on c.id = v.client_id
    left join public.properties prop on prop.id = v.property_id
    left join public.properties pp on pp.client_id = v.client_id and pp.is_primary = true
    cross join lateral (
      select coalesce(
        (select min(e1.id) from public.visit_assignments va join public.employees e1 on e1.id = va.employee_id
          where va.visit_id = v.id and e1.status = ''ACTIVE''),
        (select min(va.employee_id) from public.visit_assignments va where va.visit_id = v.id),
        (select e2.id from public.inspections i join public.employees e2 on e2.id = i.employee_id
          where i.vehicle_id = v.vehicle_id
            and i.shift_date >= v.visit_date - 1 and i.shift_date <= v.visit_date + 1
          order by (i.shift_date = v.visit_date) desc, (e2.status = ''ACTIVE'') desc,
                   abs(i.shift_date - v.visit_date), e2.id
          limit 1),
        v.assigned_driver_id) as driver_id
    ) d
    left join public.employees e on e.id = d.driver_id
   where v.deleted_at is null
     and v.visit_date = p_date
     and v.vehicle_id = p_vehicle_id
     and v.visit_status = ''scheduled''
     and v.start_at is not null
     and not ((v.start_at at time zone ''America/New_York'')::time = ''00:00:00''::time
              and v.end_at is not null and (v.end_at - v.start_at) >= ''23:00:00''::interval)
     and coalesce(prop.latitude, pp.latitude) is not null
     and coalesce(prop.longitude, pp.longitude) is not null
     and (p_exclude_visit_ids is null or v.id <> all (p_exclude_visit_ids))
   order by v.start_at, v.id
   limit 1
$function$
') THEN RAISE EXCEPTION 'fn_start_first_visit changed since it was read: rebuild this file'; END IF;
  IF pg_get_functiondef('ops.fn_night_chain(date,bigint,jsonb)'::regprocedure) !~ 'on_route'
     OR pg_get_functiondef('ops.fn_night_chain(date,bigint,jsonb)'::regprocedure) ~ 'v_start_id' THEN
    RAISE EXCEPTION 'ops.fn_night_chain is not the 2026-12-01_1500 body: rebuild this file'; END IF;
END
$pre$;

-- 1. the shift of a marker, and its night's date
ALTER TABLE ops.calendar_day_markers
  ADD COLUMN shift text NOT NULL DEFAULT 'day' CONSTRAINT calendar_day_markers_shift_chk CHECK (shift IN ('day', 'night')),
  ADD COLUMN shift_date date GENERATED ALWAYS AS (CASE WHEN shift = 'night' AND minutes < 720 THEN marker_date - 1 ELSE marker_date END) STORED;
DROP INDEX ops.calendar_day_markers_start_truck_uniq;
CREATE UNIQUE INDEX calendar_day_markers_start_truck_uniq ON ops.calendar_day_markers (shift_date, shift, vehicle_id)
  WHERE marker_type = 'start' AND vehicle_id IS NOT NULL;
DROP INDEX ops.calendar_day_markers_start_end_driver_uniq;
CREATE UNIQUE INDEX calendar_day_markers_start_end_driver_uniq ON ops.calendar_day_markers (shift_date, shift, employee_id, marker_type)
  NULLS NOT DISTINCT WHERE marker_type IN ('start', 'end') AND vehicle_id IS NULL;

-- 2. the switch and the new helpers
INSERT INTO public.app_config (key, value) VALUES ('night_start_mode', 'off') ON CONFLICT (key) DO NOTHING;
CREATE FUNCTION public.fn_start_block_minutes(p_shift text) RETURNS integer
LANGUAGE sql STABLE SET search_path = '' AS $fn$
  SELECT CASE WHEN p_shift = 'night' THEN 0 ELSE public.fn_start_block_minutes() END   -- Fred's pick 1: no block at night
$fn$;
CREATE FUNCTION public.fn_night_start_on(p_visit_id bigint) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT coalesce((
    SELECT sh.is_night AND v.source IN ('visit-calendar', 'supabase_cron')
       AND (m.v = 'on' OR (m.v = 'test' AND coalesce(public.fn_is_non_customer(v.client_id, array['test', 'fixture']), false)))
      FROM public.visits v
      CROSS JOIN LATERAL public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh
      CROSS JOIN (SELECT value AS v FROM public.app_config WHERE key = 'night_start_mode') m
     WHERE v.id = p_visit_id AND v.deleted_at IS NULL), false)
$fn$;
CREATE FUNCTION public.fn_night_first_visit(p_shift_date date, p_vehicle_id bigint)
 RETURNS TABLE(id bigint, start_at timestamp with time zone, latitude numeric, longitude numeric, driver_id bigint, driver_name text, client_code text, client_name text)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  -- The first visit of the truck's NIGHT (#255, M4): the route's members (Calendar-owned, night, the shift date, this truck,
  -- scheduled or completed), in route order. Driver and coordinates by public.fn_start_first_visit's own rule, copied.
  -- No coordinates filter: the route's first stop is the first stop, and a Start without its map location says so.
  select v.id, v.start_at,
         coalesce(prop.latitude, pp.latitude), coalesce(prop.longitude, pp.longitude),
         d.driver_id, e.full_name, c.client_code, c.name
    from public.visits v
    join public.clients c on c.id = v.client_id
    cross join lateral public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh
    left join public.properties prop on prop.id = v.property_id
    left join public.properties pp on pp.client_id = v.client_id and pp.is_primary = true
    cross join lateral (
      select coalesce(
        (select min(e1.id) from public.visit_assignments va join public.employees e1 on e1.id = va.employee_id
          where va.visit_id = v.id and e1.status = 'ACTIVE'),
        (select min(va.employee_id) from public.visit_assignments va where va.visit_id = v.id),
        (select e2.id from public.inspections i join public.employees e2 on e2.id = i.employee_id
          where i.vehicle_id = v.vehicle_id
            and i.shift_date >= v.visit_date - 1 and i.shift_date <= v.visit_date + 1
          order by (i.shift_date = v.visit_date) desc, (e2.status = 'ACTIVE') desc,
                   abs(i.shift_date - v.visit_date), e2.id
          limit 1),
        v.assigned_driver_id) as driver_id
    ) d
    left join public.employees e on e.id = d.driver_id
   where v.deleted_at is null
     and v.visit_date between p_shift_date and p_shift_date + 1
     and v.vehicle_id = p_vehicle_id
     and v.visit_status in ('scheduled', 'completed')
     and v.source in ('visit-calendar', 'supabase_cron')
     and sh.is_night and sh.shift_date = p_shift_date
   order by v.start_at, v.id
   limit 1
$function$;
CREATE FUNCTION ops.marker_shift_decide(p_values jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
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
  IF v_eta IS NOT NULL THEN
    v_local := (f.start_at AT TIME ZONE 'America/New_York') - make_interval(mins => v_eta);
    v_date := v_local::date;
    v_min := (extract(hour FROM v_local) * 60 + extract(minute FROM v_local))::integer;
  END IF;
  RETURN jsonb_build_object('shift', 'night', 'marker_date', v_date, 'minutes', v_min, 'source_visit_id', f.id,
    'shift_date', CASE WHEN v_min < 720 THEN v_date - 1 ELSE v_date END);
END
$fn$;

-- 3. the Calendars' call: two more columns (dropped and re-created: its result type changes)
DROP FUNCTION ops.start_first_visit(date, bigint);
CREATE FUNCTION ops.start_first_visit(p_date date, p_vehicle_id bigint)
 RETURNS TABLE(id bigint, start_at timestamp with time zone, latitude numeric, longitude numeric, driver_id bigint, driver_name text,
               client_code text, client_name text, shift text, block_minutes integer)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  select f.*, s.shift, public.fn_start_block_minutes(s.shift)
    from public.fn_start_first_visit(p_date, p_vehicle_id) f
    cross join lateral (select case when public.fn_night_start_on(f.id) then 'night' else 'day' end as shift) s
$function$;

-- 4. the commit step (live body, three anchored edits)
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

-- 5. the Start judge and healer: day Starts only (live bodies, one anchored edit each; two in the row trigger)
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
  if NEW.marker_type = 'start' and NEW.vehicle_id is not null and NEW.employee_id is not null and NEW.shift = 'day' then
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
  if NEW.marker_type = 'start' and NEW.vehicle_id is not null and NEW.employee_id is not null and NEW.shift = 'day'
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
     where m.marker_type = 'start' and m.vehicle_id is not null and m.employee_id is not null and m.shift = 'day'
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
CREATE OR REPLACE FUNCTION ops.preview_start_impact(p_changes jsonb)
 RETURNS TABLE(marker_id bigint, marker_date date, vehicle_id bigint, truck_name text, minutes smallint, employee_id bigint, driver_name text, leaving jsonb, anytime_codes text[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'ops', 'pg_temp'
AS $function$
begin
  perform hr.fn_require_app('visit_calendar', 'view');   -- 2026-10-21_0900 access phase 5
  -- p_changes: one object per visit the gesture writes, with the keys the write changes:
  --   {"visit_id": 5994, "visit_date": "2026-09-26"}                 a date move (a ripple link too);
  --   {"visit_id": 5994, "start_at": "...", "end_at": "..."}         a time change; start_at null = Anytime;
  --   {"visit_id": 5994, "vehicle_id": 2 | null}                     a truck change (null = No truck);
  --   {"visit_id": 5994, "visit_status": "completed" | "skipped"}   a status change;
  --   {"visit_id": 5994, "deleted": true}                            a delete or an unschedule.
  -- As in the real write: a date move without start_at keeps the ET wall-clock time
  -- (ripple_reschedule_visit), and a start_at without visit_date moves the date with it
  -- (trg_aa_reconcile_operating_date). Returns one row per unfrozen truck Start whose truck-day HAS a
  -- timed visit now and would have NONE after the gesture.
  if p_changes is null or jsonb_typeof(p_changes) <> 'array' then
    raise exception 'The Start of day check needs the list of visit changes.'
      using errcode = '22023', detail = 'blocker=bad_changes in ops.preview_start_impact';
  end if;

  return query
  with ch as (
    select v.id, v.visit_date as old_date, v.vehicle_id as old_vehicle,
           v.visit_status as old_status, v.start_at as old_start, v.end_at as old_end,
           d.nd as new_date,
           case when c ? 'start_at' then (c->>'start_at')::timestamptz
                else ((v.start_at at time zone 'America/New_York') + make_interval(days => d.nd - v.visit_date))
                       at time zone 'America/New_York' end as new_start,
           case when c ? 'end_at' then (c->>'end_at')::timestamptz
                else ((v.end_at at time zone 'America/New_York') + make_interval(days => d.nd - v.visit_date))
                       at time zone 'America/New_York' end as new_end,
           case when c ? 'vehicle_id' then (c->>'vehicle_id')::bigint else v.vehicle_id end as new_vehicle,
           coalesce(c->>'visit_status', v.visit_status) as new_status,
           coalesce((c->>'deleted')::boolean, false) as new_deleted,
           coalesce(prop.latitude, pp.latitude) is not null
             and coalesce(prop.longitude, pp.longitude) is not null as has_coords,
           cl.client_code, cl.name as client_name
      from jsonb_array_elements(p_changes) as x(c)
      join public.visits v on v.id = (c->>'visit_id')::bigint and v.deleted_at is null
      join public.clients cl on cl.id = v.client_id
      left join public.properties prop on prop.id = v.property_id
      left join public.properties pp on pp.client_id = v.client_id and pp.is_primary = true
     cross join lateral (select coalesce((c->>'visit_date')::date,
                                         case when c ? 'start_at' and c->>'start_at' is not null
                                              then ((c->>'start_at')::timestamptz at time zone 'America/New_York')::date end,
                                         v.visit_date) as nd) d
  ),
  -- the same timed-visit test as public.fn_start_first_visit, applied to the proposed state
  q as (
    select ch.*,
           (ch.new_status = 'scheduled' and not ch.new_deleted and ch.new_start is not null and ch.has_coords
            and not ((ch.new_start at time zone 'America/New_York')::time = '00:00:00'::time
                     and ch.new_end is not null and (ch.new_end - ch.new_start) >= '23:00:00'::interval)) as new_timed,
           (ch.old_status = 'scheduled' and ch.old_start is not null and ch.has_coords
            and not ((ch.old_start at time zone 'America/New_York')::time = '00:00:00'::time
                     and ch.old_end is not null and (ch.old_end - ch.old_start) >= '23:00:00'::interval)) as old_timed
      from ch
  ),
  starts as (
    select distinct m.id, m.marker_date, m.vehicle_id, m.minutes, m.employee_id
      from ops.calendar_day_markers m
      join q on q.old_date = m.marker_date and q.old_vehicle = m.vehicle_id and q.old_timed
     where m.marker_type = 'start' and m.vehicle_id is not null and m.employee_id is not null and m.shift = 'day'
       and public.fn_start_frozen(m.marker_date, m.minutes) is not true
  )
  select s.id, s.marker_date, s.vehicle_id, t.name, s.minutes, s.employee_id, e.full_name,
         (select jsonb_agg(jsonb_build_object('visit_id', q.id, 'client_code', q.client_code,
                                              'client_name', q.client_name, 'new_date', q.new_date,
                                              'new_vehicle_id', q.new_vehicle, 'new_status', q.new_status,
                                              'deleted', q.new_deleted, 'anytime', q.new_start is null)
                           order by q.old_start, q.id)
            from q where q.old_date = s.marker_date and q.old_vehicle = s.vehicle_id and q.old_timed),
         array(select distinct c2.client_code
                 from public.visits v2 join public.clients c2 on c2.id = v2.client_id
                where v2.deleted_at is null and v2.visit_status = 'scheduled'
                  and v2.visit_date = s.marker_date and v2.vehicle_id = s.vehicle_id
                  and v2.id not in (select q.id from q)
                  and (v2.start_at is null
                       or ((v2.start_at at time zone 'America/New_York')::time = '00:00:00'::time
                           and v2.end_at is not null and (v2.end_at - v2.start_at) >= '23:00:00'::interval))
                order by c2.client_code)
    from starts s
    left join public.vehicles t on t.id = s.vehicle_id
    left join public.employees e on e.id = s.employee_id
   where exists (select 1 from public.fn_start_first_visit(s.marker_date, s.vehicle_id))
     and not exists (select 1 from public.fn_start_first_visit(s.marker_date, s.vehicle_id,
                                                               array(select q.id from q)))
     and not exists (select 1 from q where q.new_date = s.marker_date and q.new_vehicle = s.vehicle_id
                                         and q.new_timed)
   order by s.marker_date, s.vehicle_id;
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
     and m.marker_type = 'start' and m.vehicle_id is not null and m.employee_id is not null and m.shift = 'day'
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

-- 6. the route reads the real night Start
CREATE OR REPLACE FUNCTION ops.fn_night_chain(p_shift_date date, p_vehicle_id bigint, p_as_if jsonb DEFAULT NULL)
RETURNS TABLE (kind text, item_id bigint, stop_no integer, stops integer, slot_start timestamptz, slot_end timestamptz,
  held boolean, pending boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_mode text := coalesce((SELECT nullif(value, '') FROM public.app_config WHERE key = 'night_chain_mode'), 'off');
  v_from date := (SELECT nullif(value, '')::date FROM public.app_config WHERE key = 'night_chain_from');
  v_day0 timestamp := p_shift_date::timestamp;                          -- 12:00 AM of D, wall clock
  v_over timestamptz := ((p_shift_date + 1)::timestamp + interval '6 hours') AT TIME ZONE 'America/New_York';
  v_asif_id bigint := nullif(p_as_if #>> '{visit,id}', '')::bigint;
  v_asif_start timestamptz := nullif(p_as_if #>> '{visit,start_at}', '')::timestamptz;
  v_start_min integer := nullif(p_as_if ->> 'start_min', '')::integer;
  v_start_sent integer := nullif(p_as_if ->> 'start_sent_min', '')::integer;   -- an "as if" held place (tests)
  v_start_id bigint;
  v_members jsonb;
  v_n integer;
  v_any_done boolean;
  v_start_held boolean;
  v_held integer[] := '{}';
  v_movable integer;
  v_anchor integer;
  v_origin integer;
  v_places integer[];
  v_i integer := 0;
  v_k integer := 0;
  r record;
BEGIN
  IF v_mode NOT IN ('test', 'on') THEN RETURN; END IF;
  IF v_mode = 'on' AND v_from IS NOT NULL AND p_shift_date < v_from THEN RETURN; END IF;
  IF now() >= v_over THEN RETURN; END IF;
  -- Step 5: the truck's real night Start (its marker; a Start after midnight counts from the shift date), unless the
  -- caller asks "as if" (the saga describes a Start's Jobber task before its row exists). Its held place is its sent record.
  IF NOT (coalesce(p_as_if, '{}'::jsonb) ? 'start_min') AND p_vehicle_id IS NOT NULL THEN
    SELECT m.id, (m.marker_date - p_shift_date) * 1440 + m.minutes INTO v_start_id, v_start_min
      FROM ops.calendar_day_markers m
     WHERE m.marker_type = 'start' AND m.shift = 'night' AND m.vehicle_id = p_vehicle_id AND m.shift_date = p_shift_date
     ORDER BY m.id LIMIT 1;
    IF v_start_id IS NOT NULL AND v_start_sent IS NULL THEN
      SELECT ((extract(epoch FROM ((s.sent_start_at AT TIME ZONE 'America/New_York') - v_day0)) / 60))::integer INTO v_start_sent
        FROM sync.jobber_schedule_sent s WHERE s.entity_type = 'calendar_day_marker' AND s.entity_id = v_start_id;
    END IF;
  END IF;                                -- D8: a night that is over is never re-timed

  -- D7 members, D11 route order (real instant, then id). A visit counts only once linked to Jobber, except the one a
  -- running push is creating (as-if).
  SELECT coalesce(jsonb_agg(m ORDER BY m.st, m.id), '[]'::jsonb) INTO v_members
  FROM (
    SELECT v.id, v.visit_status, c.client_code,
      coalesce(CASE WHEN v.id = v_asif_id THEN v_asif_start END, v.start_at) AS st,
      ss.sent_start_at AS sent_st, ss.chain_vehicle_id AS sent_chain
    FROM public.visits v
    JOIN public.clients c ON c.id = v.client_id
    CROSS JOIN LATERAL public.fn_visit_shift(v.visit_date,
      coalesce(CASE WHEN v.id = v_asif_id THEN v_asif_start END, v.start_at),
      CASE WHEN v.id = v_asif_id AND v_asif_start IS NOT NULL THEN v_asif_start + (v.end_at - v.start_at) ELSE v.end_at END) AS sh
    LEFT JOIN sync.jobber_schedule_sent ss ON ss.entity_type = 'visit' AND ss.entity_id = v.id
    -- a finished stop that holds a route place belongs to the route and night it was SENT with (D13, case 15): the GPS
    -- truck job or the completion job may change its truck or real time afterwards, and the stops still to do must not move
    CROSS JOIN LATERAL (SELECT v.visit_status = 'completed' AND ss.chain_vehicle_id IS NOT NULL AND ss.sent_start_at IS NOT NULL AS on_route) AS h
    WHERE v.deleted_at IS NULL
      AND v.visit_date BETWEEN p_shift_date - 1 AND p_shift_date + 2
      AND v.source IN ('visit-calendar', 'supabase_cron')
      AND v.visit_status IN ('scheduled', 'completed')
      AND CASE WHEN h.on_route
            THEN ((ss.sent_start_at AT TIME ZONE 'America/New_York') - interval '6 hours')::date = p_shift_date
                 AND nullif(ss.chain_vehicle_id, 0) IS NOT DISTINCT FROM p_vehicle_id
            ELSE sh.is_night AND sh.shift_date = p_shift_date AND v.vehicle_id IS NOT DISTINCT FROM p_vehicle_id END
      AND (v.id = v_asif_id OR EXISTS (SELECT 1 FROM public.entity_source_links l
             WHERE l.entity_type = 'visit' AND l.source_system = 'jobber' AND l.entity_id = v.id))
  ) AS m;
  v_n := jsonb_array_length(v_members);
  IF v_n = 0 THEN RETURN; END IF;
  IF v_mode = 'test' AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_members) e WHERE e ->> 'client_code' <> '112-YA') THEN RETURN; END IF;

  -- D13: finished stops keep the place Jobber holds for them (the sent record); a Start is held once its real time has
  -- passed or a stop of its night is finished (M10).
  v_any_done := EXISTS (SELECT 1 FROM jsonb_array_elements(v_members) e WHERE e ->> 'visit_status' = 'completed');
  v_start_held := v_start_min IS NOT NULL AND (v_any_done OR now() >= (v_day0 + make_interval(mins => v_start_min)) AT TIME ZONE 'America/New_York');
  SELECT coalesce(array_agg(((extract(epoch FROM ((e ->> 'sent_st')::timestamptz AT TIME ZONE 'America/New_York') - v_day0)) / 60)::integer), '{}')
    INTO v_held
  FROM jsonb_array_elements(v_members) e
  WHERE e ->> 'visit_status' = 'completed' AND e ->> 'sent_st' IS NOT NULL AND e ->> 'sent_chain' IS NOT NULL;
  -- a held Start keeps its place too: from step 5 its sent record, until then the as-if start_sent_min
  IF v_start_held AND v_start_sent IS NOT NULL THEN v_held := v_held || v_start_sent; END IF;
  -- J4's origin: the first place this route was last sent with (held or not); the plan falls back to the first held place
  SELECT min(((extract(epoch FROM ((e ->> 'sent_st')::timestamptz AT TIME ZONE 'America/New_York') - v_day0)) / 60)::integer)
    INTO v_origin
  FROM jsonb_array_elements(v_members) e
  WHERE e ->> 'sent_st' IS NOT NULL AND e ->> 'sent_chain' IS NOT NULL;
  IF v_start_held AND v_start_sent IS NOT NULL THEN v_origin := least(coalesce(v_origin, v_start_sent), v_start_sent); END IF;

  v_movable := (SELECT count(*) FROM jsonb_array_elements(v_members) e WHERE e ->> 'visit_status' = 'scheduled')::integer
               + CASE WHEN v_start_min IS NOT NULL AND NOT v_start_held THEN 1 ELSE 0 END;
  IF cardinality(v_held) = 0 THEN
    v_anchor := coalesce(CASE WHEN NOT coalesce(v_start_held, false) THEN v_start_min END,
      (SELECT ((extract(epoch FROM ((e ->> 'st')::timestamptz AT TIME ZONE 'America/New_York') - v_day0)) / 60)::integer
         FROM jsonb_array_elements(v_members) WITH ORDINALITY AS x(e, o) WHERE e ->> 'visit_status' = 'scheduled' ORDER BY o LIMIT 1));
  END IF;
  v_places := public.fn_night_chain_plan(v_anchor, v_movable, v_held, CASE WHEN cardinality(v_held) > 0 THEN v_origin END);
  IF v_places IS NULL THEN RETURN; END IF;                               -- J10: not a route, real times

  IF v_start_min IS NOT NULL AND NOT v_start_held THEN
    v_k := 1;
    kind := 'start'; item_id := v_start_id; stop_no := NULL; stops := v_n;
    slot_start := (v_day0 + make_interval(mins => v_places[1])) AT TIME ZONE 'America/New_York';
    slot_end := slot_start + interval '15 minutes'; held := false; pending := true;
    RETURN NEXT;
  END IF;
  FOR r IN SELECT e, o FROM jsonb_array_elements(v_members) WITH ORDINALITY AS x(e, o) ORDER BY o LOOP
    kind := 'visit'; item_id := (r.e ->> 'id')::bigint; stop_no := r.o::integer; stops := v_n;
    IF r.e ->> 'visit_status' = 'completed' THEN
      held := true; pending := false;
      slot_start := (r.e ->> 'sent_st')::timestamptz;
      slot_end := slot_start + interval '15 minutes';
    ELSE
      v_k := v_k + 1;
      held := false; pending := true;
      slot_start := (v_day0 + make_interval(mins => v_places[v_k])) AT TIME ZONE 'America/New_York';
      slot_end := slot_start + interval '15 minutes';
    END IF;
    RETURN NEXT;
  END LOOP;
END
$fn$;

-- grants
REVOKE ALL ON FUNCTION public.fn_start_block_minutes(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_night_start_on(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_night_first_visit(date, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION ops.marker_shift_decide(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION ops.start_first_visit(date, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_start_block_minutes(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_night_start_on(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_night_first_visit(date, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION ops.marker_shift_decide(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION ops.start_first_visit(date, bigint) TO authenticated, service_role;

DO $verify$
DECLARE f text := ''; j jsonb; r record;
BEGIN
  IF (SELECT value FROM public.app_config WHERE key = 'night_start_mode') <> 'off' THEN f := f || ' switch'; END IF;
  IF EXISTS (SELECT 1 FROM ops.calendar_day_markers WHERE shift <> 'day' OR shift_date <> marker_date) THEN f := f || ' existing_rows'; END IF;
  IF public.fn_start_block_minutes('day') <> 30 OR public.fn_start_block_minutes('night') <> 0 THEN f := f || ' block'; END IF;
  -- a real night visit with the switch off: decided 'day'
  SELECT v.id, v.vehicle_id, v.visit_date INTO r FROM public.visits v CROSS JOIN LATERAL public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) sh
   WHERE v.deleted_at IS NULL AND v.visit_status = 'scheduled' AND sh.is_night AND v.vehicle_id IS NOT NULL AND v.start_at > now() LIMIT 1;
  IF r.id IS NOT NULL THEN
    j := ops.marker_shift_decide(jsonb_build_object('marker_type', 'start', 'marker_date', r.visit_date, 'vehicle_id', r.vehicle_id,
                                                    'source_visit_id', r.id, 'minutes', 1200, 'eta_minutes', 20));
    IF j ->> 'shift' <> 'day' THEN f := f || ' decide_off'; END IF;
    IF EXISTS (SELECT 1 FROM ops.start_first_visit(r.visit_date, r.vehicle_id) x WHERE x.shift <> 'day' OR x.block_minutes <> 30) THEN f := f || ' sfv_off'; END IF;
  END IF;
  IF NOT has_function_privilege('authenticated', 'ops.start_first_visit(date, bigint)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'ops.marker_shift_decide(jsonb)', 'EXECUTE') THEN f := f || ' grants'; END IF;
  IF f <> '' THEN RAISE EXCEPTION 'VERIFY failed:%', f; END IF;
END
$verify$;
COMMIT;
