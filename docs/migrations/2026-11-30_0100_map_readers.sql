-- 2026-11-30_0100_map_readers.sql
-- Trello #241, the Map tab of the Ops Portal. Fred picked the design on 2026-11-29 (Z1 B2 P2 N2 A2 X1 S1 H1 G1, all
-- defaults) and said "build it". The design record: Building Apps/Ops Portal/docs/specs/2026-11-25-map-tab-241/
-- (04-data-contract.md holds every rule these functions follow; 08-build-handoff.md section 4 the list of readers).
--
-- READ ONLY. Nothing that exists is changed: no view, function, table, grant or row is touched. Four new readers and
-- three pure geometry helpers:
--
--   client.map_sites()          Clients access. Every live site with its point, zone, GDO permits (the Clients page
--                               rule), the "billing address, not a site" flag (the Clients page rule), grease trap size,
--                               manholes, how often each service is agreed, its visiting hours (hours only), past due
--                               (Jobber's: invoice count and oldest due date, NEVER a dollar), its visits that need a
--                               manifest and have none linked (the Manifests > Visits rule, DV1), and its last visit;
--                               plus the yard, the two dump sites and the zones.
--   client.map_samsara()        Clients access. Every real Samsara place as our database holds it (shape, Samsara's
--                               point, name, address, verdict, as-of date; never its notes), and per site: its own place
--                               (its PROPERTY link), our pin inside or outside it, metres to its centre and to its edge,
--                               and the places the nightly time on site rule uses. That set is
--                               time-on-site-samsara-recheck's buildRows site(), ported line by line (property and client
--                               links together, an override drops, swaps or adds, a "moved" place or one our point is
--                               outside of AND over 150 m from is set aside unless the override names it), with the same
--                               earth (6,371,000 m) and the same ray casting, so the Map and time on site never disagree.
--   ops.map_visits(from, to)    Calendar access. The visits of a range (46 days at most, as ops.calendar_drive_days),
--                               cancelled left out, as ops.v_calendar_visit gives them, with the MEASURED time on site of
--                               public.visits (never the view's duration_minutes, which falls back to the planned slot),
--                               the paper state by the Manifests > Visits rule (not required / a live manifest linked /
--                               none), and the photo count Admin Review shows (public.v_visit_photo_counts).
--   ops.map_site_flags()        Calendar access. Each site's next scheduled visit with the Calendar's own Late / Will be
--                               late and its due date, and the requests waiting for a date (To Be Scheduled).
--
-- "Today" is the Eastern date, the Calendar page's own today (the Map's strip, its past and future). Late and Will be
-- late stay the Calendar view's own answer (it counts from the database's UTC date: Building Apps OPEN-95).
-- Access: SECURITY DEFINER, empty search_path, first statement hr.fn_require_app(<app>, 'view'), then the staff check,
-- word for word as derm.manifest_row_states. EXECUTE: authenticated and service_role only; the helpers: their owner only.
-- Each reader returns ONE jsonb, never SETOF (PostgREST cuts a row set at 1,000).
-- NEVER returned: phone, email, access notes, lock box, site map, notes of any kind, a request's title, notes or team,
-- skip_reason, driver and crew names, a dollar amount or balance, a CCN, Samsara place notes, an override's reason.
-- No table is created, so there is nothing to opt in or out of audit (rule 8), and no RLS policy is needed.
-- UNDO: 2026-11-30_0100_map_readers_rollback.sql. CHECK: the VERIFY block at the end; scripts/checks/map_samsara_rule.mjs
-- compares the Samsara answers with the nightly rule's own code.

set local lock_timeout = '3s';

-- =============================================================================
-- Geometry helpers, pure. The nightly rule's own maths (time-on-site-samsara-recheck, V15SITE metres and insideShape).
-- =============================================================================

create function client.fn_map_metres(a_lat float8, a_lng float8, b_lat float8, b_lng float8)
 returns float8
 language sql
 immutable parallel safe
 set search_path to ''
as $fn$
  -- haversine on a 6,371,000 m earth, as the nightly rule's metres()
  select 2 * 6371000 * asin(sqrt(power(sin(radians(b_lat - a_lat) / 2), 2)
         + cos(radians(a_lat)) * cos(radians(b_lat)) * power(sin(radians(b_lng - a_lng) / 2), 2)))
$fn$;

create function client.fn_map_inside(p_lat float8, p_lng float8, p_geofence jsonb)
 returns boolean
 language plpgsql
 immutable parallel safe
 set search_path to ''
as $fn$
declare
  vs jsonb; n int; j int;
  xi float8; yi float8; xj float8; yj float8;
  inside boolean := false;
begin
  -- a circle by distance from its centre; a polygon by ray casting on longitude and latitude (insideShape)
  if jsonb_typeof(p_geofence -> 'circle') = 'object' then
    return client.fn_map_metres(p_lat, p_lng, (p_geofence #>> '{circle,latitude}')::float8,
                                (p_geofence #>> '{circle,longitude}')::float8)
           <= (p_geofence #>> '{circle,radiusMeters}')::float8;
  end if;
  vs := case when jsonb_typeof(p_geofence #> '{polygon,vertices}') = 'array' then p_geofence #> '{polygon,vertices}' else '[]'::jsonb end;
  n := jsonb_array_length(vs);
  j := n - 1;
  for i in 0 .. n - 1 loop
    xi := (vs -> i ->> 'longitude')::float8; yi := (vs -> i ->> 'latitude')::float8;
    xj := (vs -> j ->> 'longitude')::float8; yj := (vs -> j ->> 'latitude')::float8;
    if ((yi > p_lat) <> (yj > p_lat)) and p_lng < (xj - xi) * (p_lat - yi) / (yj - yi) + xi then
      inside := not inside;
    end if;
    j := i;
  end loop;
  return inside;
end $fn$;

create function client.fn_map_to_edge(p_lat float8, p_lng float8, p_geofence jsonb)
 returns float8
 language plpgsql
 immutable parallel safe
 set search_path to ''
as $fn$
declare
  -- metres from a point to the nearest edge, on a flat patch around the point (under 0.1 percent off at 2 km); the
  -- prototype's toEdge, the figure behind "Our pin is 31 m outside it". Display only: no rule reads it.
  vs jsonb; n int; j int;
  kx constant float8 := 111320 * cos(radians(p_lat));
  ky constant float8 := 110540;
  ax float8; ay float8; bx float8; by_ float8; dx float8; dy float8; t float8;
  best float8 := 'Infinity';
begin
  if jsonb_typeof(p_geofence -> 'circle') = 'object' then
    return client.fn_map_metres(p_lat, p_lng, (p_geofence #>> '{circle,latitude}')::float8,
                                (p_geofence #>> '{circle,longitude}')::float8)
           - (p_geofence #>> '{circle,radiusMeters}')::float8;
  end if;
  vs := case when jsonb_typeof(p_geofence #> '{polygon,vertices}') = 'array' then p_geofence #> '{polygon,vertices}' else '[]'::jsonb end;
  n := jsonb_array_length(vs);
  j := n - 1;
  for i in 0 .. n - 1 loop
    ax := ((vs -> j ->> 'longitude')::float8 - p_lng) * kx; ay := ((vs -> j ->> 'latitude')::float8 - p_lat) * ky;
    bx := ((vs -> i ->> 'longitude')::float8 - p_lng) * kx; by_ := ((vs -> i ->> 'latitude')::float8 - p_lat) * ky;
    dx := bx - ax; dy := by_ - ay;
    t := greatest(0, least(1, (dx * -ax + dy * -ay) / coalesce(nullif(dx * dx + dy * dy, 0), 1)));
    best := least(best, sqrt(power(ax + t * dx, 2) + power(ay + t * dy, 2)));
    j := i;
  end loop;
  return best;
end $fn$;

revoke all on function client.fn_map_metres(float8, float8, float8, float8) from public, anon, authenticated;
revoke all on function client.fn_map_inside(float8, float8, jsonb) from public, anon, authenticated;
revoke all on function client.fn_map_to_edge(float8, float8, jsonb) from public, anon, authenticated;

-- =============================================================================
-- client.map_sites()
-- =============================================================================

create function client.map_sites()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $fn$
declare
  v_today constant date := (now() at time zone 'America/New_York')::date;
  v_out jsonb;
begin
  -- The gate, word for word the one of derm.manifest_row_states.
  perform hr.fn_require_app('client_app', 'view');
  if nullif(current_setting('request.jwt.claims', true), '') is not null
     and coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    if auth.uid() is null then
      raise exception 'authentication required' using errcode = '28000';
    end if;
    if not public.fn_is_staff_email(lower(coalesce(auth.jwt() ->> 'email', ''))) then
      raise exception 'not a staff account' using errcode = '42501';
    end if;
  end if;

  with
  -- Every live site of a real client, as the Clients page reads it (client.properties: live rows only, its own zone
  -- code, job count and grease trap size). The yard and the dump sites (codes 000-) come apart, below.
  s as materialized (
    select p.id as pid, c.id as cid, coalesce(c.client_code, '') as code, c.name as client, c.status,
           nullif(btrim(p.name), '') as site, p.address, p.city, p.zip, p.county,
           coalesce(p.is_billing, false) as is_billing, coalesce(p.is_primary, false) as is_primary,
           coalesce(p.job_count, 0) as job_count,
           round(p.latitude::numeric, 6) as lat, round(p.longitude::numeric, 6) as lng, p.zone,
           p.access_schedule, p.grease_capacity_gallons as trap, p.grease_trap_manhole_count as manholes
      from client.properties p
      join public.clients c on c.id = p.client_id
     where coalesce(c.client_code, '') not like '000-%'
  ),
  -- GDO permits, the Clients page rule: type GDO, a real GDO number, not INACTIVE, at this site, or with no site and
  -- this is the client's main site. Type GDO only also keeps a CCN out (handled like an access code).
  permits as (
    select s.pid, jsonb_agg(jsonb_build_object('n', g.gdo_number, 'exp', g.permit_expiration) order by g.id) as list
      from s
      join public.gdos g
        on g.permit_type = 'GDO' and g.gdo_number ~ '^GDO-[0-9]+$' and g.status <> 'INACTIVE'
       and (g.property_id = s.pid or (g.property_id is null and g.client_id = s.cid and s.is_primary))
     group by s.pid
  ),
  -- A billing address is not a site unless it holds a permit (the Clients page's holdsPermit).
  holds as (
    select distinct g.property_id as pid
      from client.gdos g
     where not coalesce(g.is_placeholder, false) and g.property_id is not null
  ),
  -- How often: live "Service Agreement" jobs AT THIS SITE with frequency_days above 0. The kind is the catalogue code at
  -- the head of the job's own lines (no visit, invoice or quote): 01 to 04 pumping, 05 to 07 cleaning, 08 warranty (the
  -- FrequencyChip rule). The smallest number of days per kind wins. A job with no site counts only for a client with
  -- one site. Only a one or two digit code is a catalogue code, so a long number at the head of a line never breaks it.
  agreement as (
    select j.property_id, j.client_id, j.id as job_id, j.frequency_days,
           bool_or(k.code between 1 and 4) as pumping,
           bool_or(k.code between 5 and 7) as cleaning,
           bool_or(k.code = 8) as warranty
      from public.jobs j
      join public.line_items li on li.job_id = j.id and li.visit_id is null and li.invoice_id is null and li.quote_id is null
      cross join lateral (select substring(btrim(li.name) from '^([0-9]{1,2})([^0-9]|$)')::int as code) k
     where j.title ilike 'Service Agreement%' and j.job_status not in ('archived', 'destroyed') and j.frequency_days > 0
       and k.code is not null
     group by j.property_id, j.client_id, j.id, j.frequency_days
  ),
  nsites as (
    select p.client_id, count(*) as n from client.properties p group by p.client_id
  ),
  freq as (
    select s.pid,
           min(a.frequency_days) filter (where a.pumping) as pumping,
           min(a.frequency_days) filter (where a.cleaning) as cleaning,
           min(a.frequency_days) filter (where a.warranty) as warranty
      from s
      join nsites ns on ns.client_id = s.cid
      join agreement a on a.client_id = s.cid and (a.property_id = s.pid or (a.property_id is null and ns.n = 1))
     group by s.pid
  ),
  -- Visiting hours: hours only, one pair per weekday ("HH:MM" 24 hour; a pair may cross midnight). Never the notes.
  ho as (
    select s.pid, jsonb_object_agg(e.key, jsonb_build_array(e.value ->> 'open', e.value ->> 'close')) as hours
      from s
      cross join lateral jsonb_each(case when jsonb_typeof(s.access_schedule) = 'object' then s.access_schedule else '{}'::jsonb end) e
     where e.key in ('sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat') and jsonb_typeof(e.value) = 'object'
       and coalesce(e.value ->> 'open', '') ~ '^[0-2][0-9]:[0-5][0-9]$'
       and coalesce(e.value ->> 'close', '') ~ '^[0-2][0-9]:[0-5][0-9]$'
     group by s.pid
  ),
  -- Past due is Jobber's, per CLIENT: the count of invoices and the oldest due date. No dollar column is read.
  pd as (
    select distinct on (v.client_id) v.client_id, v.past_due_invoice_count, v.oldest_due_date
      from client.v_client_past_due v
     order by v.client_id, v.oldest_due_date
  ),
  -- Papers, the Manifests > Visits rule (DV1): a completed visit that needs a manifest (derm.visits.needs_manifest) and
  -- has no LIVE manifest linked. The last 365 days. derm.visits holds completed visits and leaves dump sites out.
  docs as (
    select pv.property_id as pid, pv.id as visit_id, pv.visit_date
      from derm.visits dv
      join public.visits pv on pv.id = dv.id
     where dv.needs_manifest and pv.property_id is not null and pv.visit_date >= v_today - 365
       and not exists (select 1 from public.manifest_visits mv
                         join public.derm_manifests dm on dm.id = mv.manifest_id and dm.deleted_at is null
                        where mv.visit_id = dv.id)
  ),
  docs_by as (
    select d.pid, count(*) as n_any,
           (array_agg(d.visit_id order by d.visit_date, d.visit_id))[1] as any_id, min(d.visit_date) as any_date,
           count(*) filter (where d.visit_date < v_today - 14) as n_over,
           (array_agg(d.visit_id order by d.visit_date, d.visit_id) filter (where d.visit_date < v_today - 14))[1] as over_id,
           min(d.visit_date) filter (where d.visit_date < v_today - 14) as over_date
      from docs d group by d.pid
  ),
  last as (
    select v.property_id as pid, max(v.visit_date) as last_done
      from public.v_visits_live v where v.visit_status = 'completed' and v.property_id is not null
     group by v.property_id
  )
  select jsonb_build_object(
    'today', v_today,
    'taken_at', now(),
    'sites', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'pid', s.pid, 'cid', s.cid, 'code', s.code, 'client', s.client, 'status', s.status, 'site', s.site,
               'address', s.address, 'city', s.city, 'zip', s.zip, 'county', s.county, 'primary', s.is_primary,
               'billing_only', s.is_billing and s.job_count = 0 and h.pid is null,
               'lat', s.lat, 'lng', s.lng, 'zone', s.zone, 'permits', pm.list,
               'trap', s.trap, 'manholes', s.manholes,
               'every', case when f.pid is not null then jsonb_strip_nulls(jsonb_build_object(
                          'pumping', f.pumping, 'cleaning', f.cleaning, 'warranty', f.warranty)) end,
               'hours', ho.hours,
               'past_due', case when pd.client_id is not null then jsonb_build_object(
                          'invoices', pd.past_due_invoice_count, 'oldest', pd.oldest_due_date,
                          'days', v_today - pd.oldest_due_date) end,
               'docs', case when d.pid is not null then jsonb_strip_nulls(jsonb_build_object(
                          'any', d.n_any, 'any_id', d.any_id, 'any_date', d.any_date,
                          'over14', d.n_over, 'over14_id', d.over_id, 'over14_date', d.over_date)) end,
               'last_done', l.last_done))
             order by (s.code = ''), s.code, s.pid)
        from s
        left join permits pm on pm.pid = s.pid
        left join holds h on h.pid = s.pid
        left join freq f on f.pid = s.pid
        left join ho on ho.pid = s.pid
        left join pd on pd.client_id = s.cid
        left join docs_by d on d.pid = s.pid
        left join last l on l.pid = s.pid), '[]'::jsonb),
    'yard', coalesce((
      select jsonb_agg(jsonb_build_object('pid', y.property_id, 'name', y.depot_name, 'address', y.address, 'city', y.city,
               'lat', round(y.latitude::numeric, 6), 'lng', round(y.longitude::numeric, 6)) order by y.property_id)
        from ops.v_depot y), '[]'::jsonb),
    'dumps', coalesce((
      select jsonb_agg(jsonb_build_object('pid', d.property_id, 'key', d.dump_key, 'name', d.label, 'address', d.address,
               'city', d.city, 'lat', round(d.latitude::numeric, 6), 'lng', round(d.longitude::numeric, 6)) order by d.label)
        from ops.v_dump_sites d), '[]'::jsonb),
    'zones', coalesce((
      select jsonb_agg(jsonb_build_object('code', z.code, 'label', z.label, 'short', z.short_label, 'hex', z.color_hex,
               'dot', z.color_dot_hex, 'active', z.is_active) order by z.sort_order, z.code)
        from public.zones z), '[]'::jsonb)
  ) into v_out;
  return v_out;
end $fn$;

-- =============================================================================
-- client.map_samsara()
-- =============================================================================

create function client.map_samsara()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $fn$
declare
  v_out jsonb;
begin
  -- The gate, word for word the one of derm.manifest_row_states. The place box follows the Clients app (stage 4
  -- decision 2 of the design).
  perform hr.fn_require_app('client_app', 'view');
  if nullif(current_setting('request.jwt.claims', true), '') is not null
     and coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    if auth.uid() is null then
      raise exception 'authentication required' using errcode = '28000';
    end if;
    if not public.fn_is_staff_email(lower(coalesce(auth.jwt() ->> 'email', ''))) then
      raise exception 'not a staff account' using errcode = '42501';
    end if;
  end if;

  with
  -- Every real place: the latest observation per place (the verdicts the nightly rule reads come from the same view).
  -- "[TEST] reconciler probe" is a row of our own, not a Samsara place.
  pl as materialized (
    select r.samsara_address_id::text as id, btrim(coalesce(r.place_name, '')) as name,
           nullif(btrim(coalesce(r.place_formatted_address, '')), '') as address,
           r.place_latitude::float8 as lat, r.place_longitude::float8 as lng, r.place_geofence as gf, r.verdict,
           (r.observed_at at time zone 'America/New_York')::date as observed
      from public.v_samsara_place_review r
     where coalesce(r.place_name, '') not like '[TEST]%'
  ),
  -- Every live site of a real client with a map point (the yard and the dump sites have no site box).
  s as materialized (
    select p.id as pid, p.client_id as cid, p.latitude::float8 as lat, p.longitude::float8 as lng
      from public.properties p
      join public.clients c on c.id = p.client_id
     where p.deleted_at is null and p.latitude is not null and p.longitude is not null
       and coalesce(c.client_code, '') not like '000-%'
  ),
  -- Fred's overrides (time_on_site_site_overrides), as the nightly rule's read gives them. Never the reason.
  o as (
    select o.property_id as pid, o.place_id::text as place_id, coalesce(o.place_unlink, false) as unlink,
           o.extra_place_id::text as extra, r.latitude::float8 as spot_lat, r.longitude::float8 as spot_lng
      from public.time_on_site_site_overrides o
      left join public.vehicle_telemetry_readings r on r.id = o.spot_fix_id
  ),
  -- The links, with the 'addr_' prefix taken off as the rule's norm() does.
  links as (
    select l.entity_type, l.entity_id, regexp_replace(l.source_id, '^addr_', '') as place_id
      from public.entity_source_links l
     where l.source_system = 'samsara' and l.entity_type in ('property', 'client')
  ),
  -- The site's own place: its PROPERTY link, when Samsara still has the place (2 links point at places gone).
  own as (
    select s.pid, min(pl.id) as id
      from s
      join links lk on lk.entity_type = 'property' and lk.entity_id = s.pid
      join pl on pl.id = lk.place_id
     group by s.pid
  ),
  -- The rule's set, buildRows site(). Steps 1 and 2: the property and client links together; an override with
  -- place_unlink drops them all, one with place_id puts that place in their stead.
  linked as (
    select s.pid, lk.place_id
      from s
      left join o on o.pid = s.pid
      join links lk on (lk.entity_type = 'property' and lk.entity_id = s.pid)
                    or (lk.entity_type = 'client' and lk.entity_id = s.cid)
     where o.pid is null or (not o.unlink and o.place_id is null)
    union
    select o.pid, o.place_id
      from o join s on s.pid = o.pid
     where not o.unlink and o.place_id is not null
  ),
  -- Steps 3 to 5: the point is the override's spot when there is one, else our map point; a place whose verdict is
  -- "moved" is set aside, and so is one our point is outside of AND more than 150 m from Samsara's own point, unless
  -- the override names it. Step 6: the override's extra place is added. Step 7 (below): only places Samsara has.
  kept as (
    select lk.pid, lk.place_id
      from linked lk
      join s on s.pid = lk.pid
      left join o on o.pid = lk.pid
      left join pl on pl.id = lk.place_id
     where not (coalesce(pl.verdict = 'moved', false)
                and lk.place_id is distinct from o.place_id and lk.place_id is distinct from o.extra)
       and not (pl.id is not null
                and lk.place_id is distinct from o.place_id and lk.place_id is distinct from o.extra
                and not client.fn_map_inside(coalesce(o.spot_lat, s.lat), coalesce(o.spot_lng, s.lng), pl.gf)
                -- a place with no point of its own is never "far" (in the rule, NaN > 150 is false)
                and coalesce(client.fn_map_metres(coalesce(o.spot_lat, s.lat), coalesce(o.spot_lng, s.lng), pl.lat, pl.lng) > 150, false))
    union
    select o.pid, o.extra
      from o join s on s.pid = o.pid
     where o.extra is not null
  ),
  rule as (
    select k.pid, jsonb_agg(distinct k.place_id order by k.place_id) as ids
      from kept k
      join pl on pl.id = k.place_id
     group by k.pid
  ),
  -- Per site: our pin against its own place. The distance is to the place's centre (a circle's centre; for a polygon,
  -- Samsara's own point); "outside" is measured to the EDGE, at least 1 m.
  per as (
    select s.pid, ow.id as own,
           case when ow.id is not null then client.fn_map_inside(s.lat, s.lng, p.gf) end as inside,
           case when ow.id is not null then round(client.fn_map_metres(s.lat, s.lng,
                  coalesce((p.gf #>> '{circle,latitude}')::float8, p.lat),
                  coalesce((p.gf #>> '{circle,longitude}')::float8, p.lng)))::int end as dist_m,
           case when ow.id is not null and not client.fn_map_inside(s.lat, s.lng, p.gf)
                then greatest(1, round(client.fn_map_to_edge(s.lat, s.lng, p.gf)))::int end as out_m,
           r.ids as rule
      from s
      left join own ow on ow.pid = s.pid
      left join pl p on p.id = ow.id
      left join rule r on r.pid = s.pid
  )
  select jsonb_build_object(
    'places', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'id', p.id, 'name', p.name, 'address', p.address, 'lat', p.lat, 'lng', p.lng,
               'shape', case when jsonb_typeof(p.gf -> 'circle') = 'object' then 'circle' else 'polygon' end,
               'c', case when jsonb_typeof(p.gf -> 'circle') = 'object' then jsonb_build_array(
                      (p.gf #>> '{circle,longitude}')::float8, (p.gf #>> '{circle,latitude}')::float8) end,
               'r', case when jsonb_typeof(p.gf -> 'circle') = 'object' then (p.gf #>> '{circle,radiusMeters}')::float8 end,
               'corners', case when jsonb_typeof(p.gf -> 'circle') is distinct from 'object' then (
                      select jsonb_agg(jsonb_build_array((v.x ->> 'longitude')::float8, (v.x ->> 'latitude')::float8) order by v.i)
                        from jsonb_array_elements(p.gf #> '{polygon,vertices}') with ordinality as v(x, i)) end,
               'verdict', p.verdict, 'observed', p.observed))
             order by p.id)
        from pl p), '[]'::jsonb),
    'sites', coalesce((
      select jsonb_object_agg(per.pid::text, jsonb_strip_nulls(jsonb_build_object(
               'own', per.own, 'inside', per.inside, 'dist_m', per.dist_m, 'out_m', per.out_m, 'rule', per.rule)))
        from per
       where per.own is not null or per.rule is not null), '{}'::jsonb)
  ) into v_out;
  return v_out;
end $fn$;

-- =============================================================================
-- ops.map_visits(from, to)
-- =============================================================================

create function ops.map_visits(p_from date, p_to date)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $fn$
declare
  v_out jsonb;
begin
  -- The gate, word for word the one of derm.manifest_row_states, on the Calendar (whose page these visits are).
  perform hr.fn_require_app('visit_calendar', 'view');
  if nullif(current_setting('request.jwt.claims', true), '') is not null
     and coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    if auth.uid() is null then
      raise exception 'authentication required' using errcode = '28000';
    end if;
    if not public.fn_is_staff_email(lower(coalesce(auth.jwt() ->> 'email', ''))) then
      raise exception 'not a staff account' using errcode = '42501';
    end if;
  end if;
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Pick a first day on or before the last day.' using errcode = '22023';
  end if;
  if (p_to - p_from) > 45 then
    raise exception 'The Map reads 46 days at most at a time.' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'id', v.id, 'pid', v.property_id, 'cid', v.client_id, 'date', v.visit_date, 'anytime', v.is_all_day,
           'start', v.start_at, 'end', v.end_at, 'status', v.visit_status, 'late', v.late_status,
           -- the due date is kept only where the Calendar says Late or Will be late
           'due', case when v.late_status in ('late', 'will_be_late') then v.expected_date end,
           'kind', v.service_kind, 'service', v.service_label,
           'truck_id', v.vehicle_id, 'truck', v.truck_name, 'truck_color', v.truck_color,
           'source', v.vehicle_source, 'basis', v.default_truck_basis,
           'lat', round(v.latitude::numeric, 6), 'lng', round(v.longitude::numeric, 6),
           -- measured on site: public.visits, never the view's duration_minutes (it falls back to the planned slot)
           'arrived', pv.actual_arrival_at, 'left', pv.actual_departure_at, 'minutes', pv.duration_minutes,
           -- the Manifests > Visits rule (DV1): not required first, then a live manifest linked, else none yet
           'papers', case when dv.id is null then null
                          when not dv.needs_manifest then 'not_required'
                          when exists (select 1 from public.manifest_visits mv
                                         join public.derm_manifests dm on dm.id = mv.manifest_id and dm.deleted_at is null
                                        where mv.visit_id = dv.id) then 'has'
                          else 'needs' end,
           'photos', coalesce(pc.total_images, 0)))
         order by v.visit_date, v.truck_name nulls last, v.is_all_day, v.start_at, v.id), '[]'::jsonb)
    into v_out
    from ops.v_calendar_visit v
    join public.visits pv on pv.id = v.id
    left join derm.visits dv on dv.id = v.id
    left join public.v_visit_photo_counts pc on pc.visit_id = v.id
   where v.visit_date between p_from and p_to
     and v.visit_status <> 'cancelled';
  return v_out;
end $fn$;

-- =============================================================================
-- ops.map_site_flags()
-- =============================================================================

create function ops.map_site_flags()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $fn$
declare
  v_today constant date := (now() at time zone 'America/New_York')::date;
  v_out jsonb;
begin
  perform hr.fn_require_app('visit_calendar', 'view');
  if nullif(current_setting('request.jwt.claims', true), '') is not null
     and coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    if auth.uid() is null then
      raise exception 'authentication required' using errcode = '28000';
    end if;
    if not public.fn_is_staff_email(lower(coalesce(auth.jwt() ->> 'email', ''))) then
      raise exception 'not a staff account' using errcode = '42501';
    end if;
  end if;

  select jsonb_build_object(
    'today', v_today,
    -- each site's next scheduled visit from today (Eastern), by date, then time (untimed last), then id
    'next', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'pid', n.property_id, 'id', n.id, 'date', n.visit_date, 'late', n.late_status,
               'due', case when n.late_status in ('late', 'will_be_late') then n.expected_date end,
               'truck', n.truck_name, 'source', n.vehicle_source, 'anytime', n.is_all_day))
             order by n.property_id)
        from (select distinct on (v.property_id) v.property_id, v.id, v.visit_date, v.late_status, v.expected_date,
                     v.truck_name, v.vehicle_source, v.is_all_day
                from ops.v_calendar_visit v
               where v.visit_status = 'scheduled' and v.visit_date >= v_today and v.property_id is not null
               order by v.property_id, v.visit_date, v.start_at nulls last, v.id) n), '[]'::jsonb),
    -- the Calendar's To Be Scheduled list; the site is on ops.visit_requests. Never the title, notes or team.
    'requests', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'id', r.id, 'pid', vr.property_id, 'cid', r.client_id, 'age_days', r.age_days, 'what', r.service_summary,
               'derm', r.requires_derm, 'truck', r.truck_name, 'call', r.call_required, 'kind', r.job_kind))
             order by r.id)
        from ops.v_visit_requests r
        join ops.visit_requests vr on vr.id = r.id), '[]'::jsonb)
  ) into v_out;
  return v_out;
end $fn$;

-- =============================================================================
-- Grants
-- =============================================================================

revoke all on function client.map_sites() from public, anon;
revoke all on function client.map_samsara() from public, anon;
revoke all on function ops.map_visits(date, date) from public, anon;
revoke all on function ops.map_site_flags() from public, anon;
grant execute on function client.map_sites() to authenticated, service_role;
grant execute on function client.map_samsara() to authenticated, service_role;
grant execute on function ops.map_visits(date, date) to authenticated, service_role;
grant execute on function ops.map_site_flags() to authenticated, service_role;

notify pgrst, 'reload schema';

-- VERIFY. Raises unless: each reader is SECURITY DEFINER, STABLE, empty search_path, executable by authenticated and
-- service_role only, the helpers by no browser role; a signed-in person without Clients access is refused the Clients
-- readers and one without Calendar access the Calendar readers, the usual way; a signed-in admin gets every live site
-- of a real client exactly once, the yard, both dump sites, every zone, every real Samsara place, the visits of a week
-- equal to the Calendar view's count, a 47 day range refused, and no email address in any answer.
do $verify$
declare
  v_fn text;
  v_uid uuid; v_email text; v_state text; v_msg text; v_res jsonb; v_n bigint; v_want bigint; v_bad bigint;
  v_today constant date := (now() at time zone 'America/New_York')::date;
  r record;
  v_sites jsonb; v_sam jsonb; v_vis jsonb; v_flags jsonb;
begin
  foreach v_fn in array array['client.map_sites()', 'client.map_samsara()', 'ops.map_visits(date,date)', 'ops.map_site_flags()'] loop
    if has_function_privilege('anon', v_fn, 'execute') then raise exception 'verify_fail: anon can execute %', v_fn; end if;
    if exists (select 1 from pg_proc p cross join lateral aclexplode(p.proacl) a
                where p.oid = v_fn::regprocedure and a.grantee = 0) then raise exception 'verify_fail: PUBLIC holds a grant on %', v_fn; end if;
    if not has_function_privilege('authenticated', v_fn, 'execute') then raise exception 'verify_fail: authenticated cannot execute %', v_fn; end if;
    if not has_function_privilege('service_role', v_fn, 'execute') then raise exception 'verify_fail: service_role cannot execute %', v_fn; end if;
    if not (select p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=""'] from pg_proc p where p.oid = v_fn::regprocedure) then
      raise exception 'verify_fail: % is not SECURITY DEFINER, STABLE, with an empty search_path', v_fn;
    end if;
  end loop;
  foreach v_fn in array array['client.fn_map_metres(float8,float8,float8,float8)', 'client.fn_map_inside(float8,float8,jsonb)', 'client.fn_map_to_edge(float8,float8,jsonb)'] loop
    if has_function_privilege('anon', v_fn, 'execute') or has_function_privilege('authenticated', v_fn, 'execute') then
      raise exception 'verify_fail: a browser role can execute %', v_fn;
    end if;
  end loop;

  -- The geometry, against known answers: a 0.001 degree square, a point inside it, one 0.0005 degree east of it; a 50 m
  -- circle; and the haversine of one degree of latitude.
  if not client.fn_map_inside(0.0005, 0.0005, '{"polygon":{"vertices":[{"latitude":0,"longitude":0},{"latitude":0,"longitude":0.001},{"latitude":0.001,"longitude":0.001},{"latitude":0.001,"longitude":0}]}}')
     or client.fn_map_inside(0.0005, 0.0015, '{"polygon":{"vertices":[{"latitude":0,"longitude":0},{"latitude":0,"longitude":0.001},{"latitude":0.001,"longitude":0.001},{"latitude":0.001,"longitude":0}]}}')
     or abs(client.fn_map_to_edge(0.0005, 0.0015, '{"polygon":{"vertices":[{"latitude":0,"longitude":0},{"latitude":0,"longitude":0.001},{"latitude":0.001,"longitude":0.001},{"latitude":0.001,"longitude":0}]}}') - 55.66) > 0.5
     or not client.fn_map_inside(25.8, -80.2, '{"circle":{"latitude":25.8,"longitude":-80.2,"radiusMeters":50}}')
     or abs(client.fn_map_to_edge(25.8, -80.199, '{"circle":{"latitude":25.8,"longitude":-80.2,"radiusMeters":50}}') - 50.3) > 1
     or abs(client.fn_map_metres(25, -80, 26, -80) - 111194.9) > 1 then
    raise exception 'verify_fail: the geometry self check failed (inside, edge, circle or distance)';
  end if;

  -- Refusals: a signed-in person without the app, for each app.
  foreach v_fn in array array['client_app', 'visit_calendar'] loop
    v_uid := null;
    for r in
      select u.id, u.email
        from public.employees e
        join auth.users u on lower(btrim(u.email)) = lower(btrim(e.email))
       where e.status = 'ACTIVE' and u.email_confirmed_at is not null and (u.banned_until is null or u.banned_until <= now())
       order by (e.access_level = 'field') desc, e.id
    loop
      perform set_config('request.jwt.claims', json_build_object('sub', r.id, 'email', r.email, 'role', 'authenticated')::text, true);
      if hr.fn_app_level(v_fn) = 'none' then v_uid := r.id; v_email := r.email; exit; end if;
    end loop;
    if v_uid is null then raise exception 'verify_fail: no signed-in person without % to test the refusal with', v_fn; end if;
    perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'email', v_email, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin
      if v_fn = 'client_app' then v_res := client.map_sites(); else v_res := ops.map_site_flags(); end if;
      v_state := 'no error';
    exception when others then
      v_state := sqlstate; v_msg := sqlerrm;
    end;
    reset role;
    if v_state is distinct from '42501' or v_msg not like 'You do not have access%' then
      raise exception 'verify_fail: a person without % was not refused the usual way (% %)', v_fn, v_state, v_msg;
    end if;
    set local role authenticated;
    begin
      if v_fn = 'client_app' then v_res := client.map_samsara(); else v_res := ops.map_visits(v_today, v_today); end if;
      v_state := 'no error';
    exception when others then
      v_state := sqlstate; v_msg := sqlerrm;
    end;
    reset role;
    if v_state is distinct from '42501' then
      raise exception 'verify_fail: a person without % was not refused the second reader (% %)', v_fn, v_state, v_msg;
    end if;
  end loop;

  -- A signed-in admin.
  select u.id, u.email into v_uid, v_email
    from public.employees e
    join auth.users u on lower(btrim(u.email)) = lower(btrim(e.email))
   where e.status = 'ACTIVE' and e.access_level = 'admin' and u.email_confirmed_at is not null
     and (u.banned_until is null or u.banned_until <= now())
   order by e.id limit 1;
  if v_uid is null then raise exception 'verify_fail: no admin sign-in to test with'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'email', v_email, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_sites := client.map_sites();
  v_sam := client.map_samsara();
  v_vis := ops.map_visits(v_today - extract(dow from v_today)::int, v_today - extract(dow from v_today)::int + 6);
  v_flags := ops.map_site_flags();
  begin
    v_res := ops.map_visits(v_today, v_today + 46);
    v_state := 'no error';
  exception when others then
    v_state := sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  if v_state is distinct from '22023' then raise exception 'verify_fail: a 47 day range was not refused (%)', v_state; end if;

  -- Sites: every live site of a real client exactly once (positive control: more than 400).
  select count(*) into v_want from public.properties p join public.clients c on c.id = p.client_id
   where p.deleted_at is null and coalesce(c.client_code, '') not like '000-%';
  select count(*), count(distinct (x ->> 'pid')) into v_n, v_bad from jsonb_array_elements(v_sites -> 'sites') x;
  if v_want <= 400 or v_n is distinct from v_want or v_bad is distinct from v_want then
    raise exception 'verify_fail: % sites (% distinct) for % live sites of real clients', v_n, v_bad, v_want;
  end if;
  if jsonb_array_length(v_sites -> 'yard') <> 1 or jsonb_array_length(v_sites -> 'dumps') <> 2 then
    raise exception 'verify_fail: % yard and % dump sites, expected 1 and 2', jsonb_array_length(v_sites -> 'yard'), jsonb_array_length(v_sites -> 'dumps');
  end if;
  -- every live site of a 000- record is the yard or a dump site (the Map draws them as squares, never as client pins)
  select count(*) into v_bad from public.properties p join public.clients c on c.id = p.client_id
   where p.deleted_at is null and c.client_code like '000-%'
     and p.id not in (select y.property_id from ops.v_depot y union all select d.property_id from ops.v_dump_sites d);
  if v_bad <> 0 then raise exception 'verify_fail: % live 000- sites are neither the yard nor a dump site', v_bad; end if;
  if jsonb_array_length(v_sites -> 'zones') is distinct from (select count(*) from public.zones)::int then
    raise exception 'verify_fail: the zones differ';
  end if;
  -- positive controls of the joined facts: some sites carry permits, hours, a trap size, an agreed frequency
  select count(*) filter (where x ? 'permits'), count(*) filter (where x ? 'hours'), count(*) filter (where x ? 'trap'),
         count(*) filter (where x ? 'every')
    into v_n, v_want, v_bad, v_msg from jsonb_array_elements(v_sites -> 'sites') x;
  if v_n < 50 or v_want < 50 or v_bad < 50 or v_msg::int < 50 then
    raise exception 'verify_fail: too few sites with permits (%), hours (%), a trap size (%) or a frequency (%)', v_n, v_want, v_bad, v_msg;
  end if;
  -- past due: exactly the sites of the clients the Clients page calls past due
  select count(*) into v_n from jsonb_array_elements(v_sites -> 'sites') x where x ? 'past_due';
  select count(*) into v_want from public.properties p join public.clients c on c.id = p.client_id
   where p.deleted_at is null and coalesce(c.client_code, '') not like '000-%'
     and p.client_id in (select v.client_id from client.v_client_past_due v);
  if v_n is distinct from v_want then raise exception 'verify_fail: % sites past due, % by the view', v_n, v_want; end if;
  -- papers: the site level equals the Manifests > Visits rule read through its own views (derm.*)
  select coalesce(sum((x #>> '{docs,any}')::int), 0) into v_n from jsonb_array_elements(v_sites -> 'sites') x;
  select count(*) into v_want
    from derm.visits dv join public.visits pv on pv.id = dv.id
    join public.properties p on p.id = pv.property_id and p.deleted_at is null
    join public.clients c on c.id = p.client_id and coalesce(c.client_code, '') not like '000-%'
   where dv.needs_manifest and pv.visit_date >= v_today - 365
     and not exists (select 1 from derm.manifest_visits mv join derm.manifests m on m.id = mv.manifest_id
                       join public.derm_manifests dm on dm.id = m.id and dm.deleted_at is null
                      where mv.visit_id = dv.id);
  if v_n is distinct from v_want then raise exception 'verify_fail: % visits with no manifest by the reader, % by the derm views', v_n, v_want; end if;

  -- Samsara: every real place once, each one circle (radius above 0) or one polygon of 3 corners or more.
  select count(*) into v_want from public.v_samsara_place_review pr where coalesce(pr.place_name, '') not like '[TEST]%';
  select count(*), count(*) filter (where not ((x ->> 'shape' = 'circle' and (x ->> 'r')::float8 > 0 and x ? 'c')
                                               or (x ->> 'shape' = 'polygon' and jsonb_array_length(x -> 'corners') >= 3)))
    into v_n, v_bad from jsonb_array_elements(v_sam -> 'places') x;
  if v_want <= 200 or v_n is distinct from v_want or v_bad <> 0 then
    raise exception 'verify_fail: % places (% badly shaped) for % in the view', v_n, v_bad, v_want;
  end if;
  -- sites with their own place (positive control), every own and rule id among the places
  select count(*) filter (where e.value ? 'own'),
         count(*) filter (where (e.value ? 'own') and not exists (select 1 from jsonb_array_elements(v_sam -> 'places') p where p ->> 'id' = e.value ->> 'own'))
    into v_n, v_bad from jsonb_each(v_sam -> 'sites') e;
  if v_n < 150 or v_bad <> 0 then raise exception 'verify_fail: % sites with their own place (% not among the places)', v_n, v_bad; end if;
  select count(*) into v_bad from jsonb_each(v_sam -> 'sites') e cross join lateral jsonb_array_elements_text(coalesce(e.value -> 'rule', '[]'::jsonb)) i(id)
   where not exists (select 1 from jsonb_array_elements(v_sam -> 'places') p where p ->> 'id' = i.id);
  if v_bad <> 0 then raise exception 'verify_fail: % rule places are not among the places', v_bad; end if;
  -- the overrides do what the rule does: place_unlink keeps only the extra place, place_id leaves exactly that place
  -- (plus the extra), extra_place_id is in the set (when Samsara has the place)
  for r in select o.property_id as pid, o.place_id::text as place_id, coalesce(o.place_unlink, false) as unlink, o.extra_place_id::text as extra
             from public.time_on_site_site_overrides o
             join public.properties p on p.id = o.property_id and p.deleted_at is null and p.latitude is not null
  loop
    v_res := coalesce(v_sam #> array['sites', r.pid::text, 'rule'], '[]'::jsonb);
    if r.unlink and exists (select 1 from jsonb_array_elements_text(v_res) i(id) where i.id is distinct from r.extra) then
      raise exception 'verify_fail: site % has place_unlink and still uses %', r.pid, v_res;
    end if;
    if r.place_id is not null and exists (select 1 from jsonb_array_elements_text(v_res) i(id)
                                            where i.id is distinct from r.place_id and i.id is distinct from r.extra) then
      raise exception 'verify_fail: site % names place % and uses %', r.pid, r.place_id, v_res;
    end if;
    if r.extra is not null and exists (select 1 from jsonb_array_elements(v_sam -> 'places') p where p ->> 'id' = r.extra)
       and not v_res ? r.extra then
      raise exception 'verify_fail: site % adds place % and does not use it', r.pid, r.extra;
    end if;
  end loop;

  -- Visits: the week of today, every non-cancelled visit of the Calendar view once (positive control: more than 0).
  select count(*) into v_want from ops.v_calendar_visit v
   where v.visit_date between v_today - extract(dow from v_today)::int and v_today - extract(dow from v_today)::int + 6
     and v.visit_status <> 'cancelled';
  select count(*), count(distinct (x ->> 'id')) into v_n, v_bad from jsonb_array_elements(v_vis) x;
  if v_want = 0 or v_n is distinct from v_want or v_bad is distinct from v_want then
    raise exception 'verify_fail: % visits (% distinct) for % in the Calendar view this week', v_n, v_bad, v_want;
  end if;
  select count(*) into v_bad from jsonb_array_elements(v_vis) x
   where (x ? 'papers' and x ->> 'papers' not in ('not_required', 'has', 'needs'))
      or (x ? 'papers' and x ->> 'status' <> 'completed')
      or (x ? 'due' and x ->> 'late' not in ('late', 'will_be_late'));
  if v_bad <> 0 then raise exception 'verify_fail: % visits carry a paper state or a due date they should not', v_bad; end if;

  -- Flags: one next visit per site at most, never before today; the requests equal the Calendar's list.
  select count(*), count(distinct (x ->> 'pid')), count(*) filter (where (x ->> 'date')::date < v_today)
    into v_n, v_want, v_bad from jsonb_array_elements(v_flags -> 'next') x;
  if v_n = 0 or v_n is distinct from v_want or v_bad <> 0 then
    raise exception 'verify_fail: % next visits for % sites, % before today', v_n, v_want, v_bad;
  end if;
  if jsonb_array_length(v_flags -> 'requests') is distinct from (select count(*) from ops.v_visit_requests)::int then
    raise exception 'verify_fail: the requests differ from the Calendar''s list';
  end if;

  -- no email address in any answer (an address or a name may hold a plain "@", so test the shape of an email)
  if (v_sites::text || v_sam::text || v_vis::text || v_flags::text) ~ '[[:alnum:]._%+-]+@[[:alnum:].-]+[.][[:alpha:]]{2,}' then
    raise exception 'verify_fail: an answer holds an email address';
  end if;

  raise notice 'verify ok: % sites, % places (% sites with their own), % visits this week, % next visits, % requests',
    jsonb_array_length(v_sites -> 'sites'), jsonb_array_length(v_sam -> 'places'),
    (select count(*) from jsonb_each(v_sam -> 'sites') e where e.value ? 'own'),
    jsonb_array_length(v_vis), jsonb_array_length(v_flags -> 'next'), jsonb_array_length(v_flags -> 'requests');
end $verify$;
