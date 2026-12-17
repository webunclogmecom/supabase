-- Standing check of derm.manifest_activity_lines (the Ops Portal Manifests Activity, A1): every stamp and every sheet completion
-- since the old Stamp Studio stopped writing its unnamed default "stamp-studio" (its last one: 2026-10-18) names who did it:
-- a person, "The robot" or "Automatic" (a script or a session; "Database maintenance" until 2026-12-17). Never "Not recorded".
-- Why (Fred, 2026-12-15, after the re-check of the weekend builds): "yes fix both". A Claude session wrote "Supabase 2 session (...)"
-- as completed_by on 11 sheets and the Activity showed "Not recorded marked the address sheet completed" (migration
-- 2026-12-15_2245_manifest_activity_session_labels in the vault).
-- Run as owner (the Management API), as ONE request. Reads only (rolled back), as an active admin's claims (no address in this file).
-- RAISES with the first manifest and line found. Control: run it after the old body of the function (that migration's rollback)
-- in the same transaction: it must RAISE on #848452.
begin;
select set_config('request.jwt.claims', (select json_build_object('sub', u.id::text, 'email', u.email, 'role', 'authenticated')::text
  from public.employees e join auth.users u on lower(btrim(u.email)) = lower(btrim(e.email))
  where e.status = 'ACTIVE' and e.access_level = 'admin' and u.email_confirmed_at is not null order by e.id limit 1), true);
do $check$
declare
  v_bad record;
  v_seen int := 0;
begin
  for v_bad in
    select m.n, l.value ->> 'kind' as line_kind, l.value ->> 'at' as line_at
      from (select white_manifest_number n from public.derm_manifests
             where white_manifest_number is not null and created_at > now() - interval '120 days'
             group by 1 order by max(created_at) desc limit 120) m,
           jsonb_array_elements(coalesce(derm.manifest_activity_lines(m.n), '[]'::jsonb)) l
     where l.value ->> 'kind' in ('stamped', 'sheet_completed')
       and (l.value ->> 'at')::timestamptz > '2026-10-19 04:00:00+00'
       and l.value ->> 'who' = 'Not recorded'
  loop
    raise exception 'activity_names_every_completion: manifest % has a % line at % that says Not recorded', v_bad.n, v_bad.line_kind, v_bad.line_at;
  end loop;
  select count(*) into v_seen from public.derm_manifests where created_at > now() - interval '120 days';
  if v_seen = 0 then raise exception 'activity_names_every_completion: no manifest in 120 days, the check read nothing'; end if;
end
$check$;
rollback;
