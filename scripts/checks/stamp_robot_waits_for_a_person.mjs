// stamp_robot_waits_for_a_person.mjs (Trello #277, #280): the stamping robot leaves a sheet a person changed alone until 3 AM
// Eastern (A to G), and stamps a sheet of several pages the moment its page numbers are read, never before (H, I).
// It replays Diego's steps of 2026-12-09 on sheet 847757 through the real functions, as a signed-in person, inside ONE
// transaction that always fails at the end: nothing is saved, nothing is sent (pg_net and realtime roll back with it).
//   node scripts/checks/stamp_robot_waits_for_a_person.mjs            healthy = every line PASS, exit 0
//   CONTROL=1 node scripts/checks/stamp_robot_waits_for_a_person.mjs  the helper answers "nobody": B, C, D and F must FAIL
//   CONTROL=2 node scripts/checks/stamp_robot_waits_for_a_person.mjs  without the trigger on the readings: I must FAIL
// PRE=<file.sql> runs that SQL first in the same transaction (to rehearse a migration).
import fs from 'node:fs'
const E = Object.fromEntries(fs.readFileSync(new URL('../../.env', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).replace(/^"|"$/g, '').trim()]))
const F = 'ticket-847757', T = '847757'
const pre = process.env.PRE ? fs.readFileSync(process.env.PRE, 'utf8').replace(/\r\n/g, '\n').replace('\nbegin;\n', '\n').replace('\ncommit;\n', '\n') : ''
const control = process.env.CONTROL === '2' ? 'drop trigger zz_place_when_page_read on derm.address_sheet_scan_reads;' : process.env.CONTROL ? `create or replace function derm.fn_person_working_on_sheet(p_dump_folder text) returns boolean language sql stable security definer set search_path to 'derm','public' as $c$ select false $c$;` : ''
const sql = `begin;
set local lock_timeout = '3s'; set local statement_timeout = '60s';
${pre}
${control}
create temp table res(o serial, k text, ok boolean, got text) on commit drop;
do $t$
declare
  v_sub text; v_key text; v_n int; v_txt text; r record; v_claims text;
begin
  -- a signed-in person with Stamp Studio Edit (the office sign-in), and the header value the app sends (never printed)
  select u.id::text into v_sub from auth.users u where u.email = 'contact@unclogme.com';
  v_key := (regexp_match(pg_get_functiondef('derm._require_stamp_key()'::regprocedure), '<>[[:space:]]*''([^'']+)'''))[1];
  if v_key is null then v_key := (regexp_match(pg_get_functiondef('derm._require_stamp_key()'::regprocedure), 'distinct from[[:space:]]*''([^'']+)''', 'i'))[1]; end if;
  if v_sub is null or v_key is null then raise exception 'SETUP: no sign-in or no stamp key'; end if;
  v_claims := json_build_object('sub', v_sub, 'role', 'authenticated', 'email', 'contact@unclogme.com')::text;

  -- the sheet as it was before the robot's first try: no stamp, not completed; its page numbers, rows and bands are read
  create temp table keep on commit drop as select id, stamp_page, stamp_x_pct x, stamp_y_pct y, matched_client_id c from derm.address_row_map where dump_folder = '${F}';
  grant select on keep to authenticated;
  create temp table sr on commit drop as select * from derm.address_sheet_scan_reads where dump_folder = '${F}';
  if (select count(*) from keep) <> 6 then raise exception 'SETUP: sheet ${T} no longer has its 6 cards'; end if;
  delete from audit.logs where changed_at > now() - interval '26 hours' and table_schema = 'derm' and coalesce(new_row, old_row)->>'dump_folder' = '${F}';
  update derm.address_row_map set stamp_page=null, stamp_x_pct=null, stamp_y_pct=null, stamp_placed_at=null, stamp_placed_by=null, stamp_image_url=null, band_y0_pct=null, band_y1_pct=null, band_source=null, band_set_at=null, band_set_by=null, slot_index=null where dump_folder = '${F}';
  delete from derm.stamp_sheet_status where dump_folder = '${F}';

  -- A. a sheet nobody is working on: the robot stamps it. A filing in the DERM Tracker does not hold it back.
  perform set_config('request.jwt.claims', v_claims, true), set_config('request.headers', '{"x-app-source":"derm-tracker","origin":"https://derm.unclogme.app"}', true);
  update derm.address_row_map set row_index = row_index where dump_folder = '${F}';
  perform set_config('request.jwt.claims', '', true), set_config('request.headers', '', true);
  perform derm.fn_place_cards_awaiting_page_map(100);
  select count(stamp_placed_at) into v_n from derm.address_row_map where dump_folder = '${F}';
  insert into res(k, ok, got) values ('A nobody is working on it (only a DERM Tracker filing): the robot stamps it', v_n = 6, v_n || ' of 6 stamped');

  -- B. the person removes the stamps in Stamp Studio; the 10-minute job comes by
  perform set_config('request.jwt.claims', v_claims, true), set_config('request.headers', json_build_object('x-app-source','derm-stamp-studio','origin','https://stamp.unclogme.app','x-stamp-key',v_key)::text, true), set_config('role', 'authenticated', true);
  for r in select id from keep loop perform derm.clear_stamp_position(r.id); end loop;
  perform set_config('role', 'postgres', true), set_config('request.jwt.claims', '', true), set_config('request.headers', '', true);
  v_txt := derm.fn_place_cards_awaiting_page_map(100)->'skipped'->0->>'reason';
  select count(stamp_placed_at) into v_n from derm.address_row_map where dump_folder = '${F}';
  insert into res(k, ok, got) values ('B the person removed the stamps: the robot does not put them back', v_n = 0, v_n || ' put back; reason: ' || coalesce(v_txt, 'none'));

  -- C. the person drops the five cards of the second scan in their rows; the job comes by again
  perform set_config('request.jwt.claims', v_claims, true), set_config('request.headers', json_build_object('x-app-source','derm-stamp-studio','origin','https://stamp.unclogme.app','x-stamp-key',v_key)::text, true), set_config('role', 'authenticated', true);
  for r in select * from keep where stamp_page = 2 loop perform derm.place_stamp_in_row(r.id, 2, r.x, r.y); end loop;
  perform set_config('role', 'postgres', true), set_config('request.jwt.claims', '', true), set_config('request.headers', '', true);
  perform derm.fn_place_cards_awaiting_page_map(100);
  select count(*) filter (where stamp_placed_by = 'stamp-studio-ai') into v_n from derm.address_row_map where dump_folder = '${F}';
  select string_agg(distinct coalesce(stamp_placed_by, 'nobody'), ' + ') into v_txt from derm.address_row_map where dump_folder = '${F}';
  insert into res(k, ok, got) values ('C five dropped by hand: the robot leaves the sixth to the person', v_n = 0, v_n || ' by the robot; placed by: ' || v_txt);

  -- D. the person drops the last one; the robot neither measures nor completes the sheet under them
  perform set_config('request.jwt.claims', v_claims, true), set_config('request.headers', json_build_object('x-app-source','derm-stamp-studio','origin','https://stamp.unclogme.app','x-stamp-key',v_key)::text, true), set_config('role', 'authenticated', true);
  for r in select * from keep where stamp_page = 1 loop perform derm.place_stamp_in_row(r.id, 1, 14, 29); end loop;
  perform set_config('role', 'postgres', true), set_config('request.jwt.claims', '', true), set_config('request.headers', '', true);
  v_txt := derm.fn_complete_generated_sheet('${F}')->>'reason';
  insert into res(k, ok, got) values ('D all six by hand: the robot does not complete the sheet under the person', not coalesce((select completed from derm.stamp_sheet_status where dump_folder = '${F}'), false), v_txt);

  -- E. the person presses Mark completed: that always works
  delete from derm.stamp_sheet_status where dump_folder = '${F}';
  perform set_config('request.jwt.claims', v_claims, true), set_config('request.headers', json_build_object('x-app-source','derm-stamp-studio','origin','https://stamp.unclogme.app','x-stamp-key',v_key)::text, true), set_config('role', 'authenticated', true);
  perform derm.set_sheet_completed('${F}', true);
  perform set_config('role', 'postgres', true), set_config('request.jwt.claims', '', true), set_config('request.headers', '', true);
  select completed_by into v_txt from derm.stamp_sheet_status where dump_folder = '${F}' and completed;
  insert into res(k, ok, got) values ('E the person presses Mark completed: it works', v_txt is not distinct from 'contact@unclogme.com', 'completed by ' || coalesce(v_txt, 'nobody'));

  -- F. a page waiting to be measured; G. the same page the day after the person's last change
  delete from derm.stamp_sheet_status where dump_folder = '${F}';
  delete from derm.page_rule_scans where dump_folder = '${F}'; delete from derm.page_block_extents where dump_folder = '${F}';
  if not exists (select 1 from derm.v_generated_measure_backlog where dump_folder = '${F}') then raise exception 'SETUP: the sheet is not waiting for a measurement, so F and G would test nothing'; end if;
  select count(*) into v_n from derm.fn_generated_measure_targets(5) where dump_folder = '${F}';
  insert into res(k, ok, got) values ('F a page waiting to be measured is not asked for while the person works', v_n = 0, v_n || ' pages asked for');
  update audit.logs set changed_at = changed_at - interval '24 hours' where changed_at > now() - interval '5 minutes' and table_schema = 'derm' and coalesce(new_row, old_row)->>'dump_folder' = '${F}';
  select count(*) into v_n from derm.fn_generated_measure_targets(5) where dump_folder = '${F}';
  insert into res(k, ok, got) values ('G the next day: the robot carries on', v_n = 2, v_n || ' pages asked for');

  -- H. filed before any page number is read; I. the two numbers are read (this sheet was scanned back to front)
  update derm.address_row_map set stamp_page=null, stamp_x_pct=null, stamp_y_pct=null, stamp_placed_at=null, stamp_placed_by=null, stamp_image_url=null, band_y0_pct=null, band_y1_pct=null, band_source=null, band_set_at=null, band_set_by=null, slot_index=null where dump_folder = '${F}';
  delete from derm.address_sheet_scan_reads where dump_folder = '${F}'; delete from derm.stamp_sheet_status where dump_folder = '${F}';
  perform derm.fn_resolve_generated_sheet_for_ticket('${T}');
  select count(stamp_placed_at) into v_n from derm.address_row_map where dump_folder = '${F}';
  insert into res(k, ok, got) values ('H filed, no page number read yet: nothing is guessed', v_n = 0, v_n || ' of 6 stamped');
  insert into derm.address_sheet_scan_reads select * from sr order by page;
  select count(*) filter (where a.stamp_placed_at is not null and a.stamp_page = k.stamp_page) into v_n from derm.address_row_map a join keep k using (id);
  insert into res(k, ok, got) values ('I the page numbers are read: every card is stamped at once, on its own page', v_n = 6, v_n || ' of 6 on the right page');

  raise exception 'RESULT:%', (select json_agg(json_build_object('k', k, 'ok', ok, 'got', got) order by o)::text from res);
end $t$;
rollback;`
const r = await fetch(`https://api.supabase.com/v1/projects/${E.SUPABASE_PROJECT_ID}/database/query`, { method: 'POST', headers: { Authorization: `Bearer ${E.SUPABASE_PAT}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: sql }) })
const text = await r.text(); let msg = text; try { msg = JSON.parse(text).message || text } catch { /* not JSON */ }
const m = /RESULT:(\[.*?\])(?:\n|$)/s.exec(msg)
if (!m) { console.log('COULD NOT RUN:', msg.slice(0, 900)); process.exit(2) }
const out = JSON.parse(m[1]); for (const x of out) console.log(x.ok ? 'PASS' : 'FAIL', x.k, '|', x.got)
process.exit(out.every((x) => x.ok) ? 0 : 1)
