# The Jobber night route (Trello #255)

Fred, voice note of 2026-11-30: every visit of a night goes to Jobber on the date the shift STARTS, 15 minutes each, one
after the other, in the Calendar's order, and only the Start time is real (*"I don't want gaps. I don't want the correct
hours"*). The Calendar keeps every visit's real time; Jobber gets the route. The full plan, with every rule's number used
below: `Building Apps/Ops Portal/docs/specs/2026-11-30-255-night-shift-view-plan.md` (sections 2, 4, 8 and 12). Fred's picks
are in `docs/decisions-to-build.md` (#255).

**State on 2026-12-01: build step 3 of 9 is done. Everything below exists in Prod, is switched OFF, and nothing reads it
yet.** No edge function calls it, no view uses it, and Jobber still gets every visit's real date and time. Steps 4 (the
protection and the Slack message) and 5 (the night Start) wire it in; step 6 tests the route on 112-YA in `test` mode;
step 7 (go live) needs Fred's OK.

## The switches (`public.app_config`, changed only by migration)

| key | values | meaning |
|---|---|---|
| `night_chain_mode` | `off` (today), `test`, `on` | `off`: no route anywhere. `test`: a route only when every visit in it is a 112-YA visit. `on`: every night from `night_chain_from` |
| `night_chain_from` | `''` or a date | the first shift date sent as a route in `on` mode (`''` = no limit) |
| `night_guard_from` | `''` or a date | from step 4: the first shift date whose night visits Jobber may not re-time in our database |

## The objects

| object | what it answers | who may run it |
|---|---|---|
| `public.fn_visit_shift(visit_date, start_at, end_at)` | Anytime, night, the shift (`day` / `night` / `anytime`) and the shift date. The ONE rule for D1 to D3 | authenticated, service_role |
| `public.fn_night_chain_plan(anchor_min, movable, held_mins, origin_min)` | the 15-minute places, pure arithmetic (J3 to J5, J10); NULL = not a route | authenticated, service_role |
| `sync.jobber_schedule_sent` + `public.fn_record_schedule_sent(...)` | the last schedule WE sent to Jobber and Jobber confirmed, per visit or Start (D15). Written from step 4 | service_role |
| `ops.fn_night_chain(shift_date, vehicle_id, as_if)` | one night's route of one truck (NULL = "No truck yet"), one row per item in route order | service_role |
| `public.fn_visit_jobber_slot(visit_id, as_if)` | what Jobber should hold for one visit. **No row = the push sends the real date and time exactly as today** | service_role |

Minutes count from 12:00 AM ET of the shift date: 1180 is 7:40 PM, 1424 is 11:44 PM, 1590 is 2:30 AM the next morning.
Every place falls on the evening of the shift date (6:00 PM to 11:59 PM), so none falls in a clock-change hour.

## Rules worth knowing before changing anything

- **Night** = an ET start at 6:00 PM or later, or before 6:00 AM. **Shift date** = the ET start minus 6 hours on the WALL
  clock, so 5:30 AM on a fall-back morning still belongs to the night before. **Anytime** is tested first: no start, or a
  12:00 AM start that ends 11:59 PM the same day or lasts 23 hours or more (the Nov 1 all-day rows last 24:59:59).
- **Members** of a route: not deleted, Calendar-owned (`source` `visit-calendar` or `supabase_cron`), timed, night, the
  shift date, the truck, `scheduled` or `completed`, and linked to Jobber.
- 🛑 **A finished stop that holds a route place belongs to the route and night it was SENT with** (`chain_vehicle_id` in
  the sent record, 0 = "No truck yet"), not to its current truck or real time. The GPS truck job and the completion job
  change those afterwards; grouping by them made the stops still to do move mid-route (found by check case 15, fixed by
  `2026-12-01_1500` before anything read it).
- Nothing held: the route begins at the Start's real minute (or the first stop's real start, Fred's C1) or earlier just
  enough to end by 11:59 PM. Something held: the stops still to do take the free places from the route's first sent place,
  skipping every held place, and count back from 11:59 PM if they would run past it. More than 22 stops with a Start, or 23
  without, is not a route: real times.
- A night is over at 6:00 AM ET of the next day; after that nothing of it is re-timed.
- Until step 5 reads the night Start from the markers, a Start is given only through `as_if`
  (`{"start_min": n, "start_sent_min": n}`); `{"visit": {"id": n, "start_at": "..."}}` answers as if a visit were moved
  (the drawer saves Jobber first).

## Checks

- `scripts/checks/night_chain_slots.mjs` (from `Supabase/`: `node --env-file=.env scripts/checks/night_chain_slots.mjs`): the
  plan's unit table on 112-YA fixtures in one rolled-back request, plus every real route of the next 60 days with the switch
  on (7 on 2026-12-01). `--with <migration>` runs a change first, to prove it before applying. Control: on the `1400` body,
  cases 11 and 15 fail. Not covered yet: case 20 (step 5), 23 to 25 (later steps).
- The migrations' own VERIFY blocks run the pure cases (1 to 8, 10, 11, 13, a sweep, the shift boundaries) and refuse two
  broken copies (no slide, no overflow).

## Undo

`docs/migrations/2026-12-01_rollback_night_chain_foundations.sql` drops all of it, and refuses while any other function or
view calls it (undo later steps first).
