-- Pictures the crew posts late reach their visit (Trello #294, 2026-12-25). READ ONLY. Expect NO ROWS.
-- Rule: public.note_photo_late_until (migration 2026-12-25_1015), used by scripts/sync/sync_jobber_note_photos.js.
--   'waiting'    pictures of a late job note are on no visit, though a visit of that client could still take them. Up to 2 hours
--                after the post is normal (the job runs hourly); longer = the job is not doing it. The note's job is not in our
--                database, so this looks at the client: a row can also be a note of another job of that client.
--   'too far'    the rule lets a visit take pictures past 14 days, or inside the window of its job's next visit.
--   'open to all' a signed-in person can call the rule's function.
with late as (
  select v.id, v.client_id, v.job_id, v.visit_date, (v.visit_date + time '12:00') at time zone 'UTC' noon, public.note_photo_late_until(v.id) until
    from public.visits v
   where v.visit_status = 'completed' and v.deleted_at is null and v.visit_date >= current_date - 180
)
select 'waiting' problem, l.id visit_id, n.id note_id, n.note_date at_time
  from late l
  join public.notes n on n.client_id = l.client_id and n.visit_id is null
   and n.note_date > l.noon + interval '2 days' and n.note_date <= l.until
   and n.created_at < now() - interval '2 hours'
  join public.entity_source_links e on e.entity_type = 'note' and e.entity_id = n.id and e.source_system = 'jobber'
   and e.source_id like 'Z2lkOi8vSm9iYmVyL0pvYk5vdGUv%' -- base64 of gid://Jobber/JobNote/
 where exists (select 1 from public.photo_links pl join public.photos p on p.id = pl.photo_id
                where pl.entity_type = 'note' and pl.entity_id = n.id and pl.deleted_at is null and p.content_type ~ '^(image|video)/'
                  and not exists (select 1 from public.photo_links x where x.photo_id = pl.photo_id and x.entity_type = 'visit'))
union all
select 'too far', l.id, null, l.until from late l
 where l.until > l.noon + interval '14 days'
    or exists (select 1 from public.visits s where s.job_id = l.job_id and s.id <> l.id and s.deleted_at is null and s.visit_date >= l.visit_date
                  and l.until > (s.visit_date + time '12:00') at time zone 'UTC' - interval '2 days')
union all
select 'open to all', null, null, now() where has_function_privilege('authenticated', 'public.note_photo_late_until(bigint)', 'execute');
