-- Pictures the crew posts late go to the visit they were TAKEN on (Trello #294, 2026-12-25, by date since 2026-12-26). READ ONLY. NO ROWS.
-- Rule: scripts/lib/late_note_owner.js (which visit), public.note_photo_late_until (until when), used by scripts/sync/sync_jobber_note_photos.js.
--   'on another visit' the job found the visit by the date taken, and the pictures are on a different one, put there afterwards.
--   'not placed'       the date gave a completed visit that may still take them, and more than 2 hours later it has none of them.
--   'nobody told'      pictures of a job note are on no visit and the health check does not list the note.
--   'too far'          the rule lets a visit wait more than 14 days.
--   'open to all'      a signed-in person can call the rule's functions.
with said as (
  select x.value ->> 'note' gid, (x.value ->> 'visit')::bigint visit_id, min(s.started_at) since
    from public.sync_log s cross join lateral jsonb_array_elements(s.details -> 'by_date') x
   where s.sync_source = 'jobber_note_photo_sync' and s.started_at > now() - interval '30 days' and x.value ->> 'visit' is not null
   group by 1, 2
), pics as (
  select e.source_id gid, n.id note_id, n.created_at, pl.photo_id, v.id visit_id, l.created_at linked
    from public.notes n
    join public.entity_source_links e on e.entity_type = 'note' and e.entity_id = n.id and e.source_system = 'jobber'
     and e.source_id like 'Z2lkOi8vSm9iYmVyL0pvYk5vdGUv%' -- base64 of gid://Jobber/JobNote/
    join public.photo_links pl on pl.entity_type = 'note' and pl.entity_id = n.id and pl.deleted_at is null
    join public.photos p on p.id = pl.photo_id and p.content_type ~ '^(image|video)/'
    left join public.photo_links l on l.photo_id = pl.photo_id and l.entity_type = 'visit' and l.deleted_at is null
    left join public.visits v on v.id = l.entity_id and v.deleted_at is null
   where n.created_at > now() - interval '30 days'
)
select distinct 'on another visit' problem, p.visit_id, p.note_id, s.visit_id should_be, p.linked at_time
  from said s join pics p using (gid) where p.visit_id <> s.visit_id and p.linked > s.since
union all
select 'not placed', s.visit_id, null, s.visit_id, s.since from said s join public.visits v on v.id = s.visit_id
 where s.since < now() - interval '2 hours' and v.visit_status = 'completed' and v.deleted_at is null and v.completed_at < now() - interval '2 hours'
   and public.note_photo_late_until(v.id) > now()
   and not exists (select 1 from pics p where p.gid = s.gid and p.visit_id = s.visit_id)
union all
select distinct 'nobody told', null::bigint, p.note_id, null::bigint, p.created_at from pics p
 where p.created_at between now() - interval '7 days' and now() - interval '2 hours'
   and not exists (select 1 from public.photo_links x where x.photo_id = p.photo_id and x.entity_type = 'visit')
   and not exists (select 1 from public.photo_links w join public.photo_links x on x.photo_id = w.photo_id and x.entity_type = 'visit'
                    where w.entity_type = 'note' and w.entity_id = p.note_id)
   and not exists (select 1 from (select details from public.sync_log where sync_source = 'note-photo-sync-health' order by started_at desc limit 1) h
                    where h.details -> 'items' @> jsonb_build_array(jsonb_build_object('kind', 'late_pictures_' || p.note_id)))
   and p.note_id not in (select n.id from public.notes n join public.v_non_customer_clients c on c.client_id = n.client_id)
union all
select 'too far', v.id, null, null, public.note_photo_late_until(v.id) from public.visits v
 where v.visit_status = 'completed' and v.deleted_at is null and v.visit_date >= current_date - 180
   and public.note_photo_late_until(v.id) > (v.visit_date + time '12:00') at time zone 'UTC' + interval '14 days'
union all
select 'open to all', null, null, null, now()
 where has_function_privilege('authenticated', 'public.note_photo_late_until(bigint)', 'execute')
    or has_function_privilege('authenticated', 'public.note_photo_sync_visit(bigint)', 'execute');
