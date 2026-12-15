-- Standing check: on every COMPLETED sheet we printed, each card's saved band is the printed row the line rule finds on that
-- page's own scan, and every AI stamp sits inside its band (Fred, 2026-12-15: "fix the lines on 841935 and 847923", "build the
-- stamp fix"). Pages measured before a fix keep their old lines: this is what would have flagged 839776, 841935 and 847923.
-- It also checks that the stamp plan (derm.fn_generated_stamp_plan, migration 2026-12-15_1830, vault) never moves a person's
-- stamp. Run as owner (the Management API), as ONE request inside BEGIN ... ROLLBACK; it reads only and RAISES on a failure.
begin;
set transaction read only;
do $check$
declare n_pages int; n_bad int; v_bad text; n_person_moved int;
begin
  with t as (select derm.fn_generated_match_tolerances() t),
  pg as (
    select a.dump_folder, a.page, a.lines, derm.fn_generated_page_cards(a.dump_folder, a.page) cards
      from derm.generated_measure_attempts a
      join derm.stamp_sheet_status s on s.dump_folder = a.dump_folder and s.completed
     where a.lines is not null
       and a.image_url = (derm.ticket_page_images(replace(a.dump_folder, 'ticket-', '')))[a.page]
  ), plan as (
    select pg.dump_folder, pg.page, pg.cards,
           derm.fn_generated_stamp_plan(pg.lines,
             (select jsonb_agg(jsonb_build_object('row_id', c->'row_id', 'row', c->'row', 'y', c->'y', 'x', r.stamp_x_pct,
                                                  'ai', coalesce(r.stamp_placed_by = 'stamp-studio-ai', false)))
                from jsonb_array_elements(pg.cards->'cards') c join derm.address_row_map r on r.id = (c->>'row_id')::bigint),
             t.t) m
      from pg cross join t
     where pg.cards->>'refusal' is null
  ), cards as (
    select p.dump_folder, p.page, (c->>'row')::int rw, r.band_y0_pct b0, r.band_y1_pct b1, r.stamp_y_pct y, r.stamp_placed_by by_,
           (p.m->'boundaries'->>((c->>'row')::int - 1))::numeric e0, (p.m->'boundaries'->>((c->>'row')::int))::numeric e1, p.m
      from plan p, jsonb_array_elements(p.cards->'cards') c join derm.address_row_map r on r.id = (c->>'row_id')::bigint
     where coalesce((p.m->>'ok')::boolean, false)
  )
  select (select count(distinct (dump_folder, page)) from cards),
         (select count(distinct (dump_folder, page)) from cards
           where b0 is null or abs(b0 - e0) >= 0.8 or abs(b1 - e1) >= 0.8 or (by_ = 'stamp-studio-ai' and not (y > b0 and y < b1))),
         (select string_agg(distinct dump_folder || ' p' || page, ', ') from cards
           where b0 is null or abs(b0 - e0) >= 0.8 or abs(b1 - e1) >= 0.8 or (by_ = 'stamp-studio-ai' and not (y > b0 and y < b1))),
         (select count(*) from plan p, jsonb_array_elements(coalesce(p.m->'moves', '[]'::jsonb)) mv
            join derm.address_row_map r on r.id = (mv->>'row_id')::bigint
           where r.stamp_placed_by is distinct from 'stamp-studio-ai')
    into n_pages, n_bad, v_bad, n_person_moved;
  -- control: the rule must actually be measuring completed pages, or a pass means nothing
  if n_pages < 20 then raise exception 'CONTROL FAILED: only % completed printed-sheet pages could be checked', n_pages; end if;
  if n_person_moved > 0 then raise exception 'PERSON STAMP MOVED: the stamp plan would move % stamps placed by a person', n_person_moved; end if;
  if n_bad > 0 then raise exception 'ROWS DISAGREE on % of % completed pages (saved band or AI stamp not on the printed row): %', n_bad, n_pages, v_bad; end if;
  raise notice 'ok: % completed printed-sheet pages, every band on its printed row, every AI stamp inside its band, no person stamp moved', n_pages;
end $check$;
rollback;
