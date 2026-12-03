# The Jobber night route (Trello #255)

Fred, voice note of 2026-11-30: every visit of a night goes to Jobber on the date the shift STARTS, 15 minutes each, one
after the other, in the Calendar's order, and only the Start time is real (*"I don't want gaps. I don't want the correct
hours"*). The Calendar keeps every visit's real time; Jobber gets the route. The full plan, with every rule's number used
below: `Building Apps/Ops Portal/docs/specs/2026-11-30-255-night-shift-view-plan.md` (sections 2, 4, 8 and 12). Fred's picks
are in `docs/decisions-to-build.md` (#255).

**State on 2026-12-02 at 7:56 PM ET: STEP 7 DONE, THE NIGHT ROUTE IS ON** (Fred: "do it now"). Every Calendar night visit
from the night of Dec 2 on goes to Jobber as a route; the Calendar keeps the real times. How it went on: health check OK; Jobber
backup of the 36 night visits from Dec 2 to Dec 10 (all matched before; file in the workspace `backups/`,
`2026-12-02_night_route_before_go_live.json`); `2026-12-02_1430_night_guard_on` at 7:55 PM; `night_guard_ready.mjs 2026-12-02`
READY; `2026-12-02_1431_night_route_on` at 7:56 PM, its sweep asked 36 schedule pushes (sync_log `night_chain_sweep`); the
read-back at 7:57 PM: 36 checked, 0 different. Tonight Moises: Jobber 9:30, 9:45, 10:00, 10:15, 10:30 PM; real times 9:30 to
11:55 PM unchanged; the portal's night Day view showed the night's 5 visits with no error. ⚠ The message to Diego, Serena and
Viktor was still a draft in #new-app-issues when it went on. Switches now: `night_guard_from` and `night_chain_from`
'2026-12-02'; `night_guard_slack`, `night_chain_mode`, `night_start_mode` 'on'. Kill switch:
`2026-12-02_rollback_night_route_on.sql`, then the read-back (section Undo).

**State on 2026-12-02 about 1:05 PM ET: steps 1 to 6 are built, Fred's clicks are done (two rounds on a 112-YA test
night), the three things they found are fixed and live (section "After Fred's clicks" below), and everything is switched OFF
again. Next: step 7, going live, only with Fred's OK.** The paragraph below is the state of 2026-12-01 evening.

**State on 2026-12-01 about 7:30 PM ET: build steps 1 to 6 of 9 are built, and everything is switched OFF.** Step 6 (the route
follows every change, below) was smoke-tested on live Jobber with 112-YA from 7:13 to 7:27 PM ET and switched off again.
Earlier the same evening: step 5 (the night Start) is built and live in the database, the marker save path and the old Visit
Calendar. No visit is in a route
(`night_chain_mode` 'off'), no visit is guarded (`night_guard_from` ''), no night post is sent (`night_guard_slack` 'off'), no
Start is a night Start (`night_start_mode` 'off'), so Jobber still gets every visit's real date and time and every Start is a
day Start. Two things already act on every Calendar visit: `jobber-push-visit` writes the sent record after Jobber confirms a
schedule, and Rule B (below) uses it. Step 5 still waits for the portal's Start text (the session named Supabase), then Fred's
two clicks on a 112-YA test night. Next: step 6 (the route on 112-YA in `test` mode). Setting the guard date and going live
(step 7) need Fred's OK, and `scripts/checks/night_guard_ready.mjs` must pass first.

## The switches (`public.app_config`, changed only by migration)

| key | values | meaning |
|---|---|---|
| `night_chain_mode` | `off` (today), `test`, `on` | `off`: no route anywhere. `test`: a route only when every visit in it is a 112-YA visit. `on`: every night from `night_chain_from` |
| `night_chain_from` | `''` or a date | the first shift date sent as a route in `on` mode (`''` = no limit) |
| `night_guard_from` | `''` or a date | the first shift date whose night visits are GUARDED (Rule A); never moved back |
| `night_guard_slack` | `off` (today), `test`, `on` | the office's post when a night visit is put back. `test`: 112-YA events only, marked [TEST]. Off: the event is logged in `sync_log` only |
| `night_start_mode` | `off` (today), `test`, `on` | a new Start placed by truck whose first visit is a night visit becomes a NIGHT Start. `test`: only when that visit is a test client's (112-YA). Off: every Start is a day Start, exactly as before step 5 |

## The objects

| object | what it answers | who may run it |
|---|---|---|
| `public.fn_visit_shift(visit_date, start_at, end_at)` | Anytime, night, the shift (`day` / `night` / `anytime`) and the shift date. The ONE rule for D1 to D3 | authenticated, service_role |
| `public.fn_night_chain_plan(anchor_min, movable, held_mins, origin_min)` | the 15-minute places, pure arithmetic (J3 to J5, J10); NULL = not a route | authenticated, service_role |
| `sync.jobber_schedule_sent` + `public.fn_record_schedule_sent(...)` | the last schedule WE sent to Jobber and Jobber confirmed, per visit or Start (D15). Written from step 4 | service_role |
| `ops.fn_night_chain(shift_date, vehicle_id, as_if)` | one night's route of one truck (NULL = "No truck yet"), one row per item in route order | service_role |
| `public.fn_visit_jobber_slot(visit_id, as_if)` | what Jobber should hold for one visit. **No row = the push sends the real date and time exactly as today** | service_role |
| `ops.v_calendar_visit.shift`, `.shift_date` | the visit's shift and shift date, from `fn_visit_shift` (columns 83 and 84 since `2026-12-01_2100`, for the portal's night view) | authenticated (the view) |
| `ops.calendar_day_markers.shift`, `.shift_date` | a Start's shift (`day` default) and the night it belongs to (generated: a night Start before noon belongs to the evening before). The two unique rules are per (shift_date, shift) | authenticated (the Calendars read it) |
| `ops.start_first_visit(date, truck)` | the Calendars' first visit for a Start, plus `shift` and `block_minutes` (30 day, 0 night; `public.fn_start_block_minutes`) | authenticated, service_role |
| `ops.marker_shift_decide(values)` | the server's decision for a NEW Start: `{shift:'day'}`, or night with its date, minute (first visit of the night minus the drive, no block) and source visit | service_role |
| `public.fn_night_start_on(visit)`, `public.fn_night_first_visit(shift_date, truck)` | is this a night Start under `night_start_mode`; the first visit of a truck's night | service_role |

Minutes count from 12:00 AM ET of the shift date: 1180 is 7:40 PM, 1424 is 11:44 PM, 1590 is 2:30 AM the next morning.
Every place falls on the evening of the shift date (6:00 PM to 11:59 PM), so none falls in a clock-change hour.

## The guard (step 4): two rules, one place each

- **Rule A, `public.fn_visit_guarded(visit)`:** Calendar-owned, timed, night, shift date on or after `night_guard_from`.
  Jobber's time is never copied over ours, whatever the status or the mode (it stays after completion and after the kill
  switch). Readers: the adopt function, the drift run, the completion job, `jobber-push-visit` (a guarded finished visit keeps
  Jobber's time), the push-health card, and the "Use Jobber's schedule" button ("Night visits keep the Calendar's time.
  Change it in the Calendar."). Granted to `authenticated` because the push-health view calls it.
- **Rule B, `public.fn_schedule_is_our_stale_send(visit, date, start, end, all_day)`:** Jobber holds the LAST schedule we sent
  (`sync.jobber_schedule_sent`, minute precision; all-day at ET midnight, the instant Jobber reports) and it differs from what
  we would send now. That is our own late write: never adopted, never filled into an empty hour, re-sent instead. Applies to
  every Calendar-owned visit, switch or no switch.
- **Every path from Jobber to our times** (plan section 6):
  - `adopt_visit_schedule_from_jobber` refuses A and B.
  - The drift run (`sync-jobber-visit-drift` v55) checks B first and only ever puts A (and route) visits back: fresh facts
    (`fn_night_guard_facts`), a settled night, two live reads, the event row (`sync_log`, `night_route_guard`) first, the put
    back and its read-back, then the post through `fn_night_route_slack_claim`. It never adopts or cards a visit whose push is
    in flight, and compares a route visit with its place.
  - `webhook-jobber` v155 never fills an empty hour with B, and fills only while ours is still empty.
  - The completion job keeps the schedule of A and B (status and `completed_at` only).
  - The Keep button verifies a route visit against its place; the drawer save writes the sent record.
  - The upcoming-visits poll starts 12 hours back; both push requests wait 30 s.
- **Proven live once (Fred: "yes, test post", 2026-12-01 about 2:13 PM ET):** migration `_1900` guarded the test night Fri
  2027-01-29 (no real night visit) and set the post to `test`; a 112-YA visit moved by hand in Jobber to 9:40 PM was put back
  to 9:00 PM by one drift run (event `sync_log` 185186, verified, nothing adopted), and the post reached #apps-notifications
  as "Visit Calendar", [TEST], tagging nobody. `_1910` switched both off again about 4 minutes later; the visit was removed.
  Deno writes a narrow no-break space before AM/PM; the drift run (v56) turns it into a plain space.
- **The post's words** live in `supabase/functions/_shared/night-route-message.ts`, every shape tested: Diego tagged from 7 AM
  to 10 PM ET only (pick D3); a test marked [TEST] and tagging nobody; later events of a night in the first post's thread.
- **Built in step 6 (2026-12-01):** the two health items (a night post missing after 15 minutes; a route visit whose sent
  record differs from its place for 45 minutes) and P14 (a route visit's drawer save sends its place). See the step 6 section.

## The night Start (step 5, switched off)

Fred's pick 1: a night Start is the night's first visit minus the drive from the yard, with NO 30-minute block; its Jobber task
is 15 minutes, titled with the real time, `Night Start 9:00 PM (Moises, Fred Driver)`. Day Starts stay drive + 30, 30-minute
task, `Day Start (...)`, exactly as before.
- **The server decides, never the page (V14).** `save-day-marker` (and `heal-day-starts`, `jobber-push-task`, which share
  `_shared/day-marker-task.ts`, deployed 2026-12-01 6:09 PM ET, Supabase `158a1a97`) asks `ops.marker_shift_decide` before
  anything else on a create; a night answer replaces the page's date, minute and source visit. So the same drop gives the
  same Start from the portal, the old Calendar or a future night view.
- With the route on, the task sits at the route's Start place (`ops.fn_night_chain` asked for that night with the new minute);
  otherwise at the real time. The place Jobber confirmed is recorded (`fn_record_schedule_sent`, entity
  `calendar_day_marker`), so a held Start keeps its place; `fn_night_chain` reads the truck's night Start marker of that
  shift date (no `as_if` needed any more).
- The freshness judge and the healer (`fn_start_judge`, `fn_judge_starts`, `preview_start_impact`, `start_heal_candidates`)
  look at day Starts only (`shift = 'day'`). The 7 Starts that existed stay day Starts.
- **The Calendars' text:** each must take the block from the database (`start_first_visit.block_minutes` for a new Start, the
  marker's `shift` for a saved one), or a night Start's "leaves" and "from X at" times read 30 minutes off. Old Visit Calendar:
  LIVE 2026-12-01 about 6:20 PM ET (its changelog). Ops Portal: the session named Supabase (not yet on 2026-12-01 6:30 PM ET).
- Not in step 5 (step 6): a night End or Dump gets no task (pick 3, M11), the re-pack when the Start moves (M9), the held
  Start (M10).

## The route follows every change (step 6, switched off)

Migrations `2026-12-01_2200_night_chain_repack` and `_2210_night_chain_asif_any_date` (Supabase `4704c9e0`), `jobber-push-visit`
v87 (`d2062888`). Nothing acts while `night_chain_mode` is 'off'.
- **The re-pack, `ops.request_night_chain_push(shift_date, truck, skip, with_start)`:** for each place still to send whose slot
  differs from the SENT record, one schedule-only push (the visit marked pending first). Never over a person's own move in
  Jobber after our last send (left for the drift run, which puts it back and tells the office); never a row another writer
  holds; never an unlinked visit; one writer per truck-night (advisory lock, 3 s). Logged in `sync_log` as `night_chain_repack`.
- **Who calls it (P4):** `trg_zz_night_chain_fanout` (statement trigger after an UPDATE of `public.visits`: the old and new
  truck-nights of a Calendar visit whose date, times, truck, status, deletion or source changed; a row whose own trigger
  already sent its schedule, or written under `app.suppress_jobber_push`, is skipped); `trg_zz_night_chain_link_fanout` (a
  visit's first Jobber link makes it a member, so its neighbours follow); `trg_zz_night_start_fanout` (a night Start placed,
  moved or removed). No INSERT trigger on visits: a new visit is not a member until linked. 🛑 A NEW night visit asks its place
  "as if" it were a member (`jobber-push-visit` passes `p_as_if` when creating, v87): before that it went to Jobber at its real
  time (found by the smoke test).
- **M9:** the re-pack touches a night Start through `app.marker_chain_repack`, which `ops.fn_marker_push_stamp` honours, so the
  retry net carries a failed send; the net (`syncMarkerTask`) records the Start's sent place.
- **M10 (held):** `public.fn_night_start_held` (its time has passed, or a stop of its night is finished,
  `public.fn_night_has_finished_stop`): not moved ("This night Start is held ... You can still remove it."), not re-sent by the
  net; a new night Start is refused once a stop of the night is finished (`marker_shift_decide` 'blocked': "A stop of this night
  is already finished, so its Start can no longer be placed."). Health item 4 got the frozen test.
- **M11 (pick 3):** `public.fn_marker_has_task(type, date, minutes, truck, person)`: a night End or Dump (by its own minute) has
  no Jobber Task; 'test' = a night holding 112-YA visits only. The saga creates it with no Task, removes the Task of one moved
  into the night (Jobber first), the commit step lets it commit and drops the link, health item 2 leaves it out.
- **P14 (drawer save, `save-calendar-visit` v48):** a night route visit is sent, verified and recorded at its route PLACE "as if"
  at its new time; our row keeps the real time; the commit re-packs the neighbours. `_2210`: the "as if" visit counts from any
  stored date (a move from another day). A slot that cannot be read stops a night save only. Known gap: a save that changes a
  night visit's time AND truck at once leaves its Jobber place for the drift run's Rule B (within 30 minutes).
- **Health:** `night_chain_stale` (in `log_jobber_sync_health`, from `public.fn_night_chain_stale_items(as_of)`): a route visit
  whose last send differs from its place for 45 minutes. `night_post_missing` (notification health): a put-back whose Slack
  post was due (the switch 'on', or 'test' and a test event) and did not go out, after 15 minutes.
- **Smoke test, live Jobber, 112-YA, Sat Dec 19 night on David:** A 9:00, B 9:30, C 10:00 PM went to Jobber as 9:00 / 9:15 /
  9:30 PM; A moved to 10:30 PM gave B 9:30, C 9:45, A 10:00; D added at 11:00 PM was created once, straight at 10:15 PM;
  removal deleted all four in Jobber. 4 re-packs, 0 errors, 0 stale. Run with a person on 2026-12-02 (next section): a night
  Start from each Calendar, a night End with no task, drawer saves of night visits. A real drag of a night visit is still not
  done by a person.

## After Fred's clicks (2026-12-02): three fixes, LIVE

Fred's first round, 11:06 to 11:12 AM ET, live Jobber, 112-YA, Sat Dec 19 night on David (recorder
`mockups/2026-12-01-night-shift-mockups-src/clicks_watch.log`): a night Start from the Ops Portal (8:32 PM, its Task "Night
Start 8:32 PM (David, Fred Driver)"), removed, placed again from the old Visit Calendar, a night End at 11 PM with no Task,
two drawer saves, the Start and End removed. Every change reached Jobber within 20 seconds. He found three things:
1. *"they're not perfect"*: the stops were packed right after the Start's 15-minute Task (8:47, 9:02, 9:17). He picked
   **"Visits at their own time"**: with a night Start the stops begin at the first stop's real time and follow in 15-minute
   places; the Start keeps its own minute in front (it ends by the first stop's place: a drive under 15 minutes, or stops
   counted back from 11:59 PM, moves it earlier, and its title keeps the real time); the drive is a gap. A held Start keeps its
   place and no longer pulls the stops onto it (the origin of the free places is the stops' own first sent place). One
   consequence on purpose: a night Start before 6 PM now makes a route (before, that night went at real times).
2. The night Start *"didn't"* follow its first visit: the Start healer (#245) took day Starts only (`m.shift = 'day'` in six
   places). It now judges and heals a night Start against its NIGHT's first visit (`public.fn_night_first_visit`), no block, and
   may move it to the other date of its night (`ops.apply_start_heal` returns `to_marker_date`; `heal-day-starts` v31 sends it).
   A held night Start (its time passed, or a stop finished, M10) is frozen. Day Starts are unchanged (compared case by case).
3. A second card beside the green chip: `poll-calendar-tasks` had imported the night Start's own Jobber Task as a Calendar task
   (task 530), because its run came before the marker link was written. v39 skips any Task carrying the marker instructions
   text. He picked **"Keep it in Jobber"**: the night Start keeps its Task for the driver; the Calendar shows only the chip.

Built in `2026-12-02_1300_night_start_follows_route_own_time` (Supabase `64c0b2d3`, rollback beside it, rehearsed): edits
`ops.fn_night_chain`, `ops.fn_start_judge`, `ops.fn_judge_starts`, `ops.start_heal_candidates`, `ops.apply_start_heal`,
`ops.save_day_marker_step`, `public.log_start_flags_health`; new `public.fn_marker_first_visit`, `public.fn_start_frozen_any`,
`public.fn_start_verdict_shift` (service_role; a day Start goes through the day functions as they are).

Round 2, 12:51 to 12:52 PM ET (`clicks_watch2.log`): the night Start placed at 8:32 PM with no extra card, Jobber Start 8:32,
A 9:00, B 9:15, C 9:30; A moved to 10:30 PM: Jobber B 9:30, C 9:45, A 10:00 within 16 seconds, and the healer moved the Start
to 9:02 PM (its Task "Night Start 9:02 PM") about 15 seconds later; the Start removed, its Task gone in Jobber. The task poll
never ran while that Start existed, so fix 3 was proven live separately: two unlinked Tasks on the test night, one with the
marker text and a control without it; the 12:56 PM run imported the control and left the marker one out; both removed.

## Step 7 preparation and the pre-go-live audit (2026-12-02)

Fred: "go ahead with step 7", then *"make sure everything works ... all the tests and everything possible ... like commands,
code, actions, reactions, responses, everything"*. Built for step 7: `ops.night_chain_sweep(p_dry_run)` (`2026-12-02_1400`, the
go-live sweep AND the kill switch, planned in section 11 and missing until then; check `night_sweep_check.mjs` 5/5), the switch
migrations `2026-12-02_1430_night_guard_on` and `_1431_night_route_on` (prepared, rehearsed, applied only after Fred's message to
Diego, Serena and Viktor goes out), the kill switch `2026-12-02_rollback_night_route_on`, and the read-back
`scripts/checks/night_route_jobber_readback.mjs` (Jobber against what it should hold, `--backup` before a switch).

The audit: six independent auditors (route logic, Start healer, edge functions, go-live and kill switch, both Calendars and every
reader of visit times, alerts and posts), each finding re-checked by an adversarial verifier, then a completeness critic; 13
agents, 511 tool calls, everything read-only or rolled back. Every standing check passed plain and with the go-live migrations;
the go-live sweep queued exactly the 28 schedule pushes and nothing else; no blocker. Fixed the same afternoon:
- **S2 / CAL-3** (major): the Calendars' Recompute and day-drag read the clock date's first visit, so a night Start could be moved
  onto the night before (and removed) or onto a day. The marker save now refuses moving a night Start to another night
  (`night_start_other_night`, in words); within its night, across midnight too, it still moves. save-day-marker v32,
  heal-day-starts v32, jobber-push-task v48.
- **S3** (major): a moved night Start's task place was asked for its OLD night (stale `shift_date`); now from the values sent.
- **S1** (minor): `public.fn_queue_start_recheck` (`2026-12-02_1500`) matches a night Start by either date of its night.
- Offline tests 13/13 (the code before fails the 2 new), `night_start_follow_check.mjs` 8/8 (the old queue fails F7).
Also the same afternoon, at the request of the session named Supabase: rule V11 in `public.ripple_reschedule_visit`, the two
`late_status` lines, and `ops.night_route_slots(from, to)` for the portal night view (`2026-12-02_1600`, check
`night_ripple_late_check.mjs` 8/8).

**Not built, known and accepted for go-live (each a later item, none puts a wrong time in Jobber or reaches a client):**
- A1 / A2 / GL-3: a route push that fails at night tells nobody that night (the plan's "could not send" post, P11, is not built;
  `night_chain_stale` runs once a day at 8:13 AM ET and only for visits still scheduled). The visit stays at its real time and the
  Calendar shows the red dot. Mitigation tonight: the read-back after the switch and again in the evening.
- A3: the put-back check waits a fixed 8 s; a slow put-back is posted as "differs in Jobber" (no wrong time; nobody tagged at night).
- A4: no health item for a 3rd put-back in one night (G8) or a night too long to be a route (J10).
- EDGE-1: a put-back post whose Slack call fails is not retried (`night_post_missing` reports it after 15 minutes).
- EDGE-3: `adopt-visit-from-jobber` shows "changed while you were looking" when its night-rule reads fail (the database still refuses).
- S4: `ops.preview_start_impact` does not warn about night Starts. S5: the Start health items say "Start of day" for a night Start.
- CAL-2: the Ops Portal still refuses a night Start whose first stop is just after midnight (hand-off section 3, the session named
  Supabase). C2: a visit deleted in Jobber also queues a delete push back (pre-#255 behaviour). C3: a route stop after midnight sits
  on the evening's date in Jobber (by design: one route on the shift date).
- Prod stalled twice during the audit (pg_cron "job startup timeout"); apply switches with no check running, never at HH:17 UTC on
  even hours or at :35, and read Jobber back after.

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
- Nothing held: the stops begin at the first stop's real start (Fred's C1, and since 2026-12-02 also with a night Start: "Visits
  at their own time") or earlier just enough to end by 11:59 PM; a night Start keeps its own minute, ending by the first stop's
  place (before 2026-12-02 the route began at the Start's minute and the stops were packed right after it). Something held: the stops still to do take the free places from the route's first sent place,
  skipping every held place, and count back from 11:59 PM if they would run past it. More than 22 stops with a Start, or 23
  without, is not a route: real times.
- A night is over at 6:00 AM ET of the next day; after that nothing of it is re-timed.
- Since step 5 `fn_night_chain` reads the truck's night Start marker of the shift date (its minute, plus 1440 when the
  marker's date is the day after; its held place from the sent record). `as_if` still overrides it
  (`{"start_min": n, "start_sent_min": n}`, which the saga uses for a Start not saved yet); `{"visit": {"id": n, "start_at":
  "..."}}` answers as if a visit were moved (the drawer saves Jobber first).

## Checks

- `scripts/checks/night_chain_slots.mjs` (from `Supabase/`: `node --env-file=.env scripts/checks/night_chain_slots.mjs`): the
  plan's unit table on 112-YA fixtures in one rolled-back request, plus every real route of the next 60 days with the switch
  on (7 on 2026-12-01). `--with <migration>` runs a change first, to prove it before applying. Control: on the `1400` body,
  cases 11 and 15 fail. Not covered yet: case 20 (step 5), 23 to 25 (later steps).
- The migrations' own VERIFY blocks run the pure cases (1 to 8, 10, 11, 13, a sweep, the shift boundaries) and refuse two
  broken copies (no slide, no overflow).

- `scripts/checks/night_guard_paths.mjs`: Rules A and B on the adopt function, the drift candidates, the push-health card, the
  fresh facts and the Slack claim, 11 cases on 112-YA, rolled back. `--control` puts the old adopt function and view back: A1,
  B1, B2 and V2 must fail.
- Offline tests with the previous body as the control (`HANDLER_SOURCE=<old index.ts>`): `jobber-push-visit/night-route.test.mjs`
  (9; the v85 body fails 7), `sync-jobber-visit-drift/night-guard.test.mjs` (7; the v54 body fails 7),
  `_shared/night-route-message.test.mjs` (11 shapes).
- `scripts/checks/night_start_check.mjs`: the night Start in the database, S1 to S7 on 112-YA fixtures (Goliath, 2026-12-19),
  rolled back: S1 a night Start with no block, S2 switch off = day as today, S3 test mode leaves a real client's visit day,
  S4 the Calendars read night / block 0, S5 a saved night Start keeps its night date and is not flagged, S6 a day and a
  night Start on one truck and date (a second night Start refused), S7 the route reads the night Start. `--control` (after
  `--with`): the old judge makes S5 fail.
- `scripts/checks/night_repack_check.mjs`: step 6, R1 to R11 on rolled-back 112-YA fixtures; the pushes are read from pg_net's
  queue inside the transaction, so nothing is sent. Controls: the old stamp trigger fails R7 (`--control`), the body before
  `_2210` failed R11.
- `scripts/checks/night_start_follow_check.mjs` (2026-12-02): the Start healer on a night Start, F1 to F6 rolled back: F1 Fred's
  case (the first visit moves, the Start is flagged and healed to the new first visit minus the drive), F2 a move across
  midnight (the Start moves to the next date, same night), F3 a held night is never healed, F4 a matching Start stays fresh,
  F5 the healed values are fresh and the same minute on the old date is another night, F6 day Starts give the same verdict
  and first visit as the day functions (every truck Start on record and every truck-day of the next 30 days). Control: on
  the bodies before `2026-12-02_1300` F1, F2, F3 and F5 fail. `night_chain_slots.mjs` cases 1 and 26 to 29 cover the route
  change (the older body fails all five); `night_start_check.mjs` S7 now expects the stop at its own time.
- `_shared/day-marker-task.night.test.mjs` (offline, 10 since 2026-12-02; the step 5 body fails the 4 step 6 cases): a day Start exactly as before; a night Start's title, 15 minutes,
  route place, after-midnight night and sent record. On the pre-step-5 file the day test passes and the 4 night tests fail.
  Test 10 pins `poll-calendar-tasks`'s copy of the marker instructions text and its skip before the import
  (`POLL_SOURCE=<older index.ts>` fails it).
- `scripts/checks/night_guard_ready.mjs [date]`: the gate before the guard date. It checks the needles in every deployed
  function, the completion job's run since its change, the switches, and the night visits whose Jobber time differs today.

## Undo

Newest first: the KILL SWITCH `2026-12-02_rollback_night_route_on.sql` (route and night Start off, real times sent back by the
sweep, then `night_route_jobber_readback.mjs` must show 0 differences; the guard date stays),
`2026-12-02_rollback_night_ripple_late_route_read.sql`, `2026-12-02_rollback_night_start_recheck_queue.sql`,
`2026-12-02_rollback_night_chain_sweep.sql` (only with the route off), `2026-12-02_rollback_night_start_follows_route_own_time.sql` (the seven previous bodies, md5-guarded, then the
three helpers dropped; `heal-day-starts` v31 and `poll-calendar-tasks` v39 are harmless with it, redeploy the previous ones only
to undo the task-poll skip), `2026-12-01_2210_night_chain_asif_any_date_rollback.sql`, `2026-12-01_rollback_night_chain_repack.sql` (redeploy
`save-day-marker`, `heal-day-starts`, `jobber-push-task` and `save-calendar-visit` from before `4704c9e0` first: they call its
functions), `2026-12-01_2100_calendar_visit_shift_columns_rollback.sql` (keeps the two view columns, makes them NULL),
`2026-12-01_rollback_night_start.sql` (redeploy the three marker functions from before `158a1a97` first: they call
`marker_shift_decide`), `2026-12-01_rollback_push_timeout_30s.sql`, then `2026-12-01_rollback_night_guard_events.sql` and
`2026-12-01_rollback_night_guard_rules.sql` (redeploy the previous edge bodies first: they call these functions), then
`docs/migrations/2026-12-01_rollback_night_chain_foundations.sql`, which drops all of it, and refuses while any other function or
view calls it (undo later steps first).
