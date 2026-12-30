# Supabase: the rules

One Postgres database for UnclogMe, Prod `wbasvhvvismukaqdnouk`. Jobber, Samsara and the drivers' Fillout forms feed it through edge
functions; our apps read and write it. Airtable and Odoo are retired: never read them, never wait on them.

This file has one line per rule. The full text of each rule (why, the traps, the exact names) is on its page in the docs vault:
[start page](../../UnclogMe/Supabase/docs/rules/database-rules.md). **Before you change something a line talks about, read its section there.**
The vault is `C:/Users/FRED/Desktop/Virtrify/Yannick/UnclogMe`, a private git repo that mirrors this workspace: `docs/x` is `Supabase/docs/x` there.

## Always

1. **This repo is PUBLIC.** No password, token, lock box or gate code, client file, or client name beside a removed value. Placeholder: `REDACTED-A`.
2. **No source names in columns** (`jobber_*`, `samsara_*`). Outside ids live in `entity_source_links`.
3. **3NF.** Each column depends on the whole key and nothing else; what can be worked out is a view.
4. **Jobber and Samsara are the truth** for what they own. An address is corrected in Jobber; visits are moved, renamed, closed and deleted through our apps, which tell Jobber.
5. **Every sync can run twice** (`ON CONFLICT` on a natural key).
6. **Never hard-delete business data.** Before a delete Fred allowed: check that the table has an audit trigger, or write a backup first.
7. **UTC in the database, Eastern for people. Money is `NUMERIC(12,2)`.** Never set `updated_at`.
8. **Every new table says in its migration whether it is audited.** Client, billing, DERM or secrets: always audited.
9. **A list of `visits` or `properties` filters `deleted_at IS NULL`.** Change only pending visits, never completed ones. Tests write only on 112-YA.
10. **Access:** `anon` reads nothing. A new table has RLS on and no policy. A new function in `public` can be called by EVERY signed-in user until you revoke it; in the other schemas by nobody until you `GRANT` it by name. Take access away with `REVOKE ALL`.
11. **What a view, function or filter is FOR is Fred's to say**, not something to work out from its code. Ask.
12. **Ask before** `DROP`, `DELETE`, `git reset --hard`, a force push, or any real email. Routine work needs no approval.

## Changing the database

- First `node --env-file=.env scripts/who-uses.mjs <schema.name>`: who uses it, live. "maybe" means yes, "Nobody found" does not mean safe to drop, and it does not see columns. A new app goes in `APPS` of `scripts/checks/app-rpc-contract.js`.
- Copy the LIVE body of a function or view and edit that copy, never retype it: what you leave out is deleted without a word. Run it in a rolled-back test, with the old body as a control that must fail.
- `SET LOCAL lock_timeout = '3s'`. Changing or dropping a view, and most `ALTER TABLE`, lock out the apps until the transaction ends, a rolled-back test too: heavy checks run outside it. Not at HH:17 UTC of an even hour (the backup).
- Migrations go in the vault, `Supabase/docs/migrations/YYYY-MM-DD_HHMM_name.sql`, with a rollback beside them and the reason in Fred's words. Never in this repo.
- Edge functions: keep `verify_jwt` as `config.toml` has it; after a deploy, read the deployed body back.

## Adding a rule

- The full text goes on its page in the vault (commit and push there). Here goes ONE line: what to do, with the exact name.
- A save that takes this file over 220 lines is refused (Fred, 2026-12-10): shorten or merge lines, and raise the limit only with Fred's yes.
- A new page is linked here and on the start page. Check: `node scripts/checks/rules-files.mjs`.
- An older note that says "Supabase CLAUDE.md" and a TITLE means the section with that title: search for it in the vault's `Supabase/docs/rules/`.

## Every rule in one line

### [The data and its sources](../../UnclogMe/Supabase/docs/rules/data-model.md)
- Drivers' shift inspections are a live feed: Fillout forms, edge function `fillout-inspection`, `public.inspections`. A second form replaces an earlier one only when `public.fn_inspection_redo_of` says it is a redo, never by date alone.
- The list of audited tables is a query on `pg_trigger` (function `audit.log_change`), never a list typed by hand.
- `clients.status` is ACTIVE / RECURRING / PAUSED / INACTIVE (no `active`); `employees.full_name`; `visits.visit_status = 'completed'` (no `status`, no `is_complete`); `derm_manifests.white_manifest_number`; `vehicles.fuel_tank_capacity_gallons` / `grease_tank_capacity_gallons`.
- `service_type` holds real names (Pumping, Cleaning...), never GT / CL / WD; on a visit NULL is allowed and honest. `service_kind` is only SA / SC, in `ops.v_calendar_visit` and three more views: never find-and-replace it.
- The third argument of `ops.fn_service_group` is `location_target`, whatever its name says. A visit's label comes from `public.service_line_items`, never from a list of codes typed by hand.
- New work leaves out dumps and test clients through `public.v_non_customer_clients`, never a filter of your own. Leave the older filters (`dump_route_today`, `derm.visits`) as they are: some pick dumps on purpose.
- Truck names (Moises, David, Goliath...) are not people.

### [Who changed what](../../UnclogMe/Supabase/docs/rules/audit-log.md)
- `app_source` comes from a header, then the web address. A new app or address is added to `audit.log_change` BEFORE it goes live.
- No rows under a label does not prove an app stopped writing: look at the `other:` labels and `request_context->>'origin'`, and check that the table has an audit trigger, before taking access away.
- Never grant `audit.logs` to a browser role or expose schema `audit`: whole rows hold gate and lock box codes. A new reader is a SECURITY DEFINER function or an owner-rights view like `client.job_activity`, with only the fields it needs.
- Who did it = `jwt_claims->>'email'`. `changed_by` is always empty.

### [Who may read and write](../../UnclogMe/Supabase/docs/rules/access.md)
- Never grant `anon` a table or view, `customer.*` included, whatever an older line says. Files are another matter: check a storage bucket's `public` setting before putting a private file in it.
- Staff = `public.fn_is_staff_email(email)`, never an email domain (edge functions: `isStaffEmail` in `_shared/staff.ts`; apps: `hr.get_my_access()`). A missing email gives NULL: refuse with `IS NOT TRUE`. The domain checks on who RECEIVES an email stay.
- Field people read only the survey forms assigned to them: every new reader calls `client.fn_intake_assigned_to_me`. In `public.fn_request_gate` never open a view or table path for them: it would hand out lock box codes.
- A person with no app may set only their own photo, through `hr.set_employee_photo`. Never widen that door.
- A signed-in person uploads or reads a file of `GT - Visits Images`, never deletes, replaces or moves one (K1): a new need is a server function, never a policy again.
- A person with no app reads only their own day (`ops.portal_my_work()`). A new count for the bell goes in `ops.portal_waiting()`, a new kind of line of the Home's board in `ops.portal_board()` (its app in `ops.fn_board_app` and `ops.fn_board_sees`), behind the same app test, never in `ops.portal_home_lists()`: an open tab of the older page breaks on a kind it does not know. The board never decides a line is done: it leaves when its own list drops it. No money reaches the office: only the Admin group gets `business` in `ops.portal_home()`.
- GDO reports still waiting = `derm.fn_gdo_pending()`, the one rule behind the bell, the Manifests filter and the health email. Never rebuild it from the bot's error rows: that misses the reports never tried.
- A view lends its owner's rights to tables, not to a function inside it: make that function `SECURITY DEFINER` with a pinned `search_path` and grant EXECUTE to the view's readers.
- RLS does not protect an owner-rights view, and new objects get grants nobody wrote: read `relacl` after creating one and `REVOKE ALL` the rest. Test with `SET LOCAL ROLE authenticated`: `postgres` skips every grant. A browser role gets a right on a list only when an app reads it: 26 unread ones are closed (2026-12-30, `closed` in `scripts/checks/unused_rights_stay_away.sql`); to open one, `GRANT` it and take its name out of that list in the same commit.
- With `verify_jwt = false` a decoded token proves nothing: match the function's own server key exactly, or call `auth.getUser(token)`. With `true`, a gate that reads the role still starts with `isSecretKeyCaller(req)`: the server key is not a JWT.
- A SECURITY DEFINER function skips RLS: compare what the caller could reach before and after.

### [Changing the database](../../UnclogMe/Supabase/docs/rules/changing-the-database.md)
- Test a trigger from every starting state of the flags it reads (locked AND unlocked), each time with a value that changes, and with the old body as a control that must fail. Triggers fire in name order.
- Before dropping or renaming a column: code that returns the whole row uses it without naming it. Look for `returning * into`, `%ROWTYPE`, `to_jsonb(v_row)`, `select * from` in functions, and `select("*")` in the apps.
- `customer.work_orders` shows only DERM jobs, plus grey water and lift station pumping, on purpose: keep that filter as it is. If it changes, rebuild its twin `customer.work_orders_all` (service_role only). Staff read other visits through `derm.get_visit_report`.
- `derm_required = false` takes any other visit's whole record off the client's Field Portal; NULL still shows it. Never unlock visits 1260 and 1476: the nightly run would write `false`.
- `public.zones_hard_delete` is meant to exist: do not close it.
- A handler that never ran is not a working one: run `scripts/checks/never-executed.mjs` before trusting a dispatch path.
- `.upsert([...])` with a LIST writes NULL in every column one object has and another lacks. Filling the gap with `null` empties it too, and `defaultToNull: false` does not help: to keep stored values, save one object at a time.

### [Server functions, files, messages](../../UnclogMe/Supabase/docs/rules/edge-functions.md)
- A storage picture asked by width alone is cropped: add `resize=contain`.
- The std `encodeBase64` kills an edge function at about 5 MB and leaves no trace: use `encodeBase64Chunked` (in `send-derm-email` and `send-visit-photos-email`, kept identical).
- A PDF printed by Chromium stores photos as huge bitmaps: `pdf_service/pdf_shrink.py` makes them JPEG again afterwards. Keep that step, and never shrink the pictures: GDO numbers on a scan must stay readable.
- Any message staff can see is a plain sentence: what is wrong, what to do, with no tech word (server, database, Gemini, key, request). The code goes in DETAIL (`blocker=...`), never in the message.
- A picture on a "reason for this change" is saved only by `client.attach_reason_photo`, never by writing `photos` or `photo_links`. To remove it: `client.remove_reason_photo`, then delete the file it returns through the Storage API.
- A read that decides something takes its `error` first: supabase-js answers `{ data: null, error }` on a refused or failed read, and that is never "no row" (`must()` in `jobber-push-visit`; tests `failed-read.test.mjs` in both Jobber functions).

### [Jobber](../../UnclogMe/Supabase/docs/rules/jobber.md)
- Payments: read through `client.list_payments`, `client.get_payment`, `client.get_invoice_payments`; write only through `public.sync_jobber_payments` / `sync_jobber_payouts`. Jobber shows one payment under two ids: ours is always the encoded `PaymentRecord/N` (`public.fn_jobber_gid`).
- A Jobber link in `entity_source_links` holds the encoded id (base64 `gid://Jobber/...`), never the bare number.
- Jobber has two limits, requests (2,500 per 300 s) and query cost. An answer with no `data` never means the record is gone. A null beside an `errors` entry means gone only when that error says "not found": it can also be hidden from us.
- Removing a property with Jobber's `clientEdit(propertiesToDelete:)` also deletes its jobs; their docs do not say so. If a delete is refused, read Jobber again before saying nothing happened.
- Jobber answers HTTP 200 with an HTML "waiting room" when busy: no `data` means try later, never "not found".
- Jobber webhooks come in groups, in any order: write only what you just read from Jobber. Replace lines only through `public.rewrite_invoice_line_items` / `rewrite_visit_line_items` / `rewrite_job_line_items` (the same lines again write nothing, since 2026-12-17: never take that out). Identical lines can be real: never dedupe `line_items`.
- Changing `visits.visit_status` or `deleted_at` by hand goes to Jobber (it can recreate or DELETE the visit there). To change only our side, in ONE transaction: `set local app.suppress_jobber_push = 'on'`, your update, then a second update that puts `sync_state` back.
- Property addresses come from Jobber by an hourly poll: correct an address in Jobber, not here.
- Never copy a Jobber custom field because it differs: an untouched one reads 0 and wipes ours. Values come in only through `public.fn_sync_property_custom_field`. A staff edit in the Client App goes OUT to Jobber in about 2 minutes.
- A person missing from the Calendar's crew is a Jobber user with no link to `employees`: the crew sync drops an unknown one without an error. Link the person, then re-read their visits.
- Job billing columns (`jobs.billing_type`, `invoice_frequency`, `invoice_rrule`) are "last confirmed by us", not live. Never run `scripts/backfill_job_billing.js`: it clears `invoice_rrule`.
- Job 1720's billing stays as it is; do not fill or retitle job 576. Never store `fixed` on a job whose title does not start with "Service Agreement": the app's next save sends a wrong billing type to Jobber.
- The line-item sync skips archived jobs on purpose (Fred: "leave it"): do not extend it.
- Recurring visits come from a live `Service Agreement` job with `frequency_days` and a line other than code 08, not from `clients.status`. Set that one only through `client.update_client_status`: `status_source = 'manual'` stops the sync from reactivating. `jobs.job_status` copies Jobber.
- Read Jobber invoices only at API version 2026-09-09 (at 2026-04-16 a voided one reads as unpaid), the same in `webhook-jobber` and `sync-jobber-invoice-drift`.
- A Jobber note belongs to the JOB (JobNote) or the client (ClientNote), not to the visit: every visit of the job returns it. Match a photo to a visit only within that note's job, by the date it was TAKEN (`scripts/lib/late_note_owner.js`; only `NoteFile.downloadUrl` keeps it), and never widen the 2-day window: a late post waits as long as `public.note_photo_late_until` says.
- `jobs.notes` (a job's Instructions) is filled only by our own saves: no sync brings Jobber's edits in. `site-file-link-to-jobber` puts each live Site file link into every open job of its location (10 minutes; hourly a full read of Jobber).

### [Visits and the Calendar](../../UnclogMe/Supabase/docs/rules/visits-calendar.md)
- "Call first" clients: a row by hand in `ops.client_call_policy`; `ops.fn_file_due_call_requests()` files a request with no date when the call is due.
- Unschedule = `ops.unschedule_calendar_visit`: it makes a request, soft-deletes the visit here AND removes it from Jobber. It refuses an agreement's last future visit: do not work around that. `visit_date` is never empty.
- While Jobber itself is down, `public.fn_calendar_push_auto_retry` tries a visit every 10 minutes and counts no try; a real refusal stops after 4. Never count an outage as a refusal (check `calendar_retry_waits_for_jobber.mjs`).
- `service_configs` is gone: frequency, price and last visit come from `public.v_client_agreement_services` (the live agreement job).
- The apps refresh by a private broadcast (`public.tg_broadcast_inval`, topic `inval:<table>`), not `postgres_changes`. It fails without an error: a new table needs the trigger `zzz_broadcast_inval`. On `visits` and `clients` a change of nothing but `updated_at` sends nothing (`zzz_broadcast_inval_upd`): never "touch" a row to make Calendars reload.
- `visit_date` = the Eastern clock date of `start_at`, also at 2 AM; never bring back the 6 AM cutoff. On a visit with a time, write `start_at` and the date follows: writing `visit_date` alone moves the start.
- Hours worked on the Calendar = `ops.calendar_hours_estimates`, worked out live: changing a visit's `duration_minutes`, `service_type`, `property_id` or `visit_status` moves the hours of later visits at that place, past days included.
- Hours driven = `ops.calendar_drive_days`: a Google-timed route yard, visits, yard, per truck per day. Never the gaps between visits.
- Viktor changes one thing only, the truck on a COMPLETED visit, through `viktor-visit-update`; who asked and why are required.

### [Clients and properties](../../UnclogMe/Supabase/docs/rules/clients-properties.md)
- The Map has four readers: `client.map_sites()` (never a dollar amount), `client.map_samsara()`, `ops.map_visits(from, to)`, `ops.map_site_flags()`. The Samsara rule also lives in `time-on-site-samsara-recheck`: change both.
- Client activity = `client.get_client_activity`. Never add or change a `clients` or `visits` row in `audit.entity_render_config` for it: the Calendar's history prints every row there. Never grant `audit.render_value` to PUBLIC.
- A billing property's Jobber link is the CLIENT's id plus `_billing`: a plain "still in Jobber?" comparison retires all of them. A deleted job is `job_status = 'destroyed'`: leave it out wherever you leave out `archived`.
- A view of visits, work orders or manifests that joins `properties` never gets `WHERE p.deleted_at IS NULL`: it removes the visit; in the `LEFT JOIN`'s ON it blanks the address. Filter only where `properties` is the main table.
- Access hours: write only `properties.access_schedule`, per day, 24-hour: `{"mon":{"open":"21:00","close":"06:00"}}`, never AM / PM. `access_hours_start` / `_end` are worked out from it: read only. A close before the open is the next morning.
- The Invoice tick on a contact (`client_communication_prefs`) is only our record: Jobber sends to the address used last time, so the office types the new one on the next invoice.
- Who gets the DERM service report = the `service_report` rows there, read through `client.fn_derm_recipients` (never `fn_derm_recipient`: it drops all but the first). Editing such a contact's email moves the report at once. Write through `client.save_contact_settings`.
- The star on a Jobber client never chooses who gets invoices: never write it for that. Moving it can redirect the DERM service report: `webhook-jobber` copies the starred address into `client_contacts.email`.
- Warranty reminder (#290): one list, `public.fn_warranty_billing_items_for`; take a job out only through `client.set_warranty_reminder` or `client.set_warranty_reminder_from_slack`, never by hand, never by closing the job early.

### [Permits](../../UnclogMe/Supabase/docs/rules/permits.md)
- `public.gdos` holds every kind of permit: a DERM reader filters `permit_type = 'GDO'` and compares numbers by digits. County or BSI Online: ask `public.fn_client_files_with_bsi(client)`, never the city. BSI filings are made by hand.
- Never read or write `derm_manifests.gdo_id`: it is frozen and often wrong. A manifest counts for every ACTIVE GDO permit of its client.
- The GDO lookup (`gdo-lookup`) never returns a permit page as text (page 1 holds a password), and a county that does not answer is never "no permit".
- A GDO stays with its place when the business changes and keeps its number on renewal; an expired permit keeps its row. Several businesses at one address: match by tenant (`gdos.client_location_id`), never by address.
- GDO numbers for a person or a DERM form: `public.dump_visit_gdo_numbers(bigint[])`, never `fn_resolve_gdo_id` / `fn_resolve_gdo_number` (they can return another business's permit). After a change: `scripts/checks/gdo_permit_sets_agree.sql`.
- The bot files every row of `public.v_derm_portal_queue` with the county for real, each hour. Changing the view, or adding or reactivating a GDO permit, can release many visits at once: read the rows first. Only to look: `rpa-derm-queue` with `?mode=peek`.
- A report missing from that queue: `v_derm_portal_queue_held` says why. To send it again after a fix at the county: `public.fn_requeue_derm_portal(visit_id, gdo_id, reason, by)`, never a hand edit.
- `customer.permits.our_frequency_days` can be the county's maximum, not ours (`frequency_source` says which): never work out `compliant` from it. In `frequency_days`, 0 means not recurring: treat it as NULL.

### [DERM manifests](../../UnclogMe/Supabase/docs/rules/derm-manifests.md)
- The state of a manifest row has one set of rules. An app reads `derm.manifest_row_states()`; a new function calls `derm.fn_manifest_row_states_core()` from behind its own access check. Never grant the core, never copy its rules.
- Archive or restore manifests only through `public.derm_archive_manifests` / `derm_restore_manifests`, whole tickets: any other way reopens completed stamp sheets, and part of a ticket can take a sheet page with it.
- Who printed a DERM visit and when: `derm.v_visit_prints` ("printed" = Generate was pressed). Never count from the sheet registers. Never press Generate to test: it uses up a real sheet number.
- Linking a visit to a manifest is guarded: same client, one white number, visit completed, at most 1 day after the dump. A ticket shared by several clients goes through `public.file_manifest_on_shared_ticket`.
- A linked visit can still be moved or un-completed, on purpose: never add a block on `visits`. `derm.v_manifest_link_date_conflicts` lists the links that went bad: read it before a county filing. Undoing a filed link is Fred's call.
- A DERM sheet is a government form: fill it, never add anything to it (no QR code).
- A sheet we printed has one row per PERMIT, not per client: read `derm.v_sheet_printed_rows`. Never recount from today's permits and never change `address_sheet_clients.rows_printed`: stamps would land on another client's row, with no error.
- Extra permit cards come from `derm.fn_ensure_permit_cards`. An unstamped card added by hand stops every client copy of that sheet. A sheet that will not resolve is waiting for a person: never force it.
- Does a visit need DERM? `visits.derm_required IS NOT FALSE` (empty still owes). `public.fn_visit_requires_derm` fills it from the line items: codes 01, 02 and 09 need it; grey water and lift station do not. Never judge by service type.
- Linking a manifest to a visit marked not required makes it required, locked, and puts it in the county filing: never link one just to clear a gap.
- The county's monthly report counts per PICKUP: picked up in Dade OR offloaded in Dade. Read `derm.v_lwt_monthly_rows` with its own `in_scope` column. Never rewrite that test, never filter by ticket: one ticket can mix counties.
- Its pickup date is `visits.visit_date`, never `derm_manifests.service_date` (the dump date). Never fill `gallons` on a Miami-Dade offload row: the bot would file it over the county's invoice.

### [Stamping](../../UnclogMe/Supabase/docs/rules/stamp-studio.md)
- By hand, the page's lines come before the stamps: `derm.save_page_bands`, then `derm.place_stamp_in_row`.
- Never drop the test in `derm.fn_blackout_targets` and `derm.v_blackout_blocked_sheets` that a client's part holds only its own rows: the copy would show another client. Send `second_look` only after the person clicks "Save these bands anyway?".
- A sheet with no scan is skipped with a reason through `derm.set_sheet_skipped`, never completed.
- Sheets we printed are measured by `generated-sheet-finisher` every 10 minutes. The switch `app_config` `generated_sheet_auto_complete` (read by all three completion paths) is back on since 2026-12-15 5:39 PM ET (Fred: "switch it on", after the line finder and copy check were fixed and stress-tested); `false` stops it. When an AI stamp sits on a row line, the finisher moves the AI's own stamps of that page to the centre of their printed rows (`derm.fn_generated_stamp_plan`, 2026-12-15): never a person's stamp. Check: `scripts/checks/ai_sheet_rows_follow_the_rule.sql`. What stops one: `blocker` in `derm.v_generated_complete_backlog`. Never widen `derm.fn_generated_match_tolerances` to let a page pass.
- No stamp on a page that has no scan: `derm.fn_sheet_image_position` answers NULL on purpose. Upload the page.
- An automatic writer on a stamp sheet asks `derm.fn_person_working_on_sheet` first.
- The order of several scans is read from the paper, never guessed.
- A tool or session that completes a sheet or places a stamp writes its own label in `completed_by` / `stamp_placed_by`, never empty, never `stamp-studio`: the Activity shows it as "Automatic" ("Database maintenance" until 2026-12-17). Check `scripts/checks/activity_names_every_completion.sql`.
- `stamp_page` is a position in a list that moves. When a scan is removed, a trigger sets it again from `stamp_image_url`: never rewrite that column, and never move `page_block_extents` to match (that leaked once). Severity 1 in `derm.v_stamp_placement_health` stays empty.

### [Client copies of DERM sheets](../../UnclogMe/Supabase/docs/rules/blackout.md)
- A client sees only their own row of a DERM sheet. Never add page limits (`derm.page_block_extents`) while a band on that page is a guess (`band_y0_pct` / `band_y1_pct` NULL in `derm.address_row_map`): the limits start publishing, and clients saw their neighbours.
- Page limits cover every printed row, empty ones too, measured on that page's own scan, never copied from another page. Too narrow shows other clients.
- To withdraw a wrong client copy, its row in `derm.redacted_manifest_docs` must go (ask Fred, back it up): removing the page limits leaves it served. Undo in this order: limits, bands, copies.
- A client copy is one document per page: `derm.redacted_manifest_docs` is keyed (`manifest_id`, `effective_page`). Show every entry of `fog_documents`; `derm_manifest_url` is only the first page.
- The copy is cut from scan `COALESCE(stamp_page, page)` of `derm.address_row_map`. Never change `page` to move a stamp, and open the scan before changing `stamp_page`: nothing checks it.
- One card with no stamp point (`stamp_y_pct` NULL) stops every new copy of its sheet while the old copies stay served. A person places it in Stamp Studio: never fill it yourself. See `derm.v_blackout_blocked_sheets` and `derm.v_blackout_completed_unpublished`.
- Before measuring a sheet of several pages, even a fully stamped one, check that its pages are not swapped: run `ocr-address-sheet-rows` with `{"ticket":"<number>"}` and compare `derm.address_sheet_row_reads` with the cards.
- Before publishing, use `derm.check_page_geometry`. `derm.v_band_edges_off_rule` sees only bands that already have a published copy: on a new sheet it is empty even when the bands are wrong.
- Fill any "who did it" column in `derm` with `derm._actor(text)`, never from `request.jwt.claim.email`, which the API never sets. `band_set_by` names no person before 2026-08-27.
- A tool writes bands and page limits only through `derm.save_page_geometry`, a whole page at a time, never with a direct UPDATE or `derm.set_row_band` (no overlap check). A person draws them in Stamp Studio.
- Once the new copies are made, read `derm.v_band_edges_off_rule` and open each one: most rows there are right bands (record them in `derm.band_review`, do not move them), and nothing detects a client printed on the sheet who has no card of ours.

### [The email to the city](../../UnclogMe/Supabase/docs/rules/city-email.md)
- 🛑 Every send is real: `send-derm-email` mails the city or the client unless the call carries a staff `test_recipient` (test with `scripts/probes/derm_email_smoke.js`), and `send-visit-photos-email` has no test mode. In both, nothing after the city send may throw.
- The city's email is automatic (`city-email-sweep`, hourly), but only after a person sent the Job Completion Report WITHOUT the manifest, and with the same photo choice. With the manifest on it, the city email is skipped.
- Grey water never goes to the city (`public.v_visit_not_for_city`). The inbox is `properties.city_emails` of the visit's own property: never put a test address there. `city_email_start_from` = `infinity` stops only the automatic email, not a send by a person.
- Has the city email gone, or is it still owed? Only `public.v_visit_city_email_state` (`state`) answers, never a send log.
- `sent` does not mean it arrived: delivered or opened = `public.v_email_delivery` (apps: `public.v_visit_city_email_sends`, `public.v_client_email_sends`). "Opened" is a hint, never proof.

### [The site survey](../../UnclogMe/Supabase/docs/rules/intake.md)
- Link survey photos in `photo_links` as `property_intake`, NEVER as `property` or `client`: either one publishes them on the client's page.
- Never copy `property_intakes.token` into a path, a caption, a log or a column staff can read: whoever holds it can answer in the person's place. The link is shown again only through `client.get_intake_link`.
- A grease trap's measurements are ONE answer per trap, kept as one line (`48 x 24 x 36 in`) under `capacity_measure`; the form's three boxes come from the question's `dims`. Never one key per box: the size lookup reads that one text.
- A grease trap's photo keeps its trap from the form to the driver: `grease_trap.photos` is trap 1's own since question list 11 (before, every trap's: read `list`), a page holds `content.traps` and `photos[].trap`, and edge fn `driver-page` picks a photo's fields BY NAME: a new one is added there too. Both Page Builders change that part within the same hour.
- A survey question with `needs` (a grease trap's `size_how`) is answered by ONE of the questions it names: `public.fn_intake_missing` and `needOk` in `form-page.ts` read it, change both. Raise the list's `version` with every change of questions: a page drawn from another version is told to reload.

### [Tanks and Samsara](../../UnclogMe/Supabase/docs/rules/tanks-samsara.md)
- Tank gallons, measured or estimated, never go into a DERM or monthly county filing. Apps never read the tank views: they call `public.get_pumping_figures`, `public.get_water_visits` or (Calendar) `ops.calendar_grease_estimates`.
- On the server: a truck's levels = `v_tank_levels` (slow); a visit's gallons = `public.v_visit_tank_service`, trusted only at high or medium confidence. A trap size of 0 means none on file.
- No job overwrites a time on site where `public.fn_time_on_site_is_locked(visit)` is true; a change by hand also updates `public.visit_time_on_site_corrections`. A job that writes from Samsara data first asks `public.fn_samsara_data_complete_through`.

### [Leads](../../UnclogMe/Supabase/docs/rules/frozen-leads.md)
- Schema `leads` is private by Fred's choice: no app role reads it, `service_role` included, not through a new view either. Viktor's three views (`public.v_frozen_leads`, `v_lead_interceptors`, `v_lead_review`) never show a contact's name, email, phone or CCN.
- Write `leads` only through `leads.decide_client` and `scripts/leads/load_bsi.mjs`. Never put contact data in a statement that can fail, a test included: the server log keeps its whole text.

### [Field Portal codes](../../UnclogMe/Supabase/docs/rules/field-portal.md)
- A door that takes a client code goes through the limit on wrong codes: `_shared/client-for-code.ts`, or the shape of `customer.get_client_portal`. Never `.ilike` on a code. Test codes start with `000-test-`.

### [The daily health email](../../UnclogMe/Supabase/docs/rules/health-email.md)
- A check that must reach Fred: its `log_*_health()` writes to `public.sync_log`, and you add its source to the list AND the CASE of both `ops.v_health_items` and `ops.v_health_status`. Left out, it never emails and nothing says so.
- An item that carries `lines` is shown as the morning digest (no what to do, no silence, not an issue): an issue's detail goes in `list`.

### [This computer, HR, commits](../../UnclogMe/Supabase/docs/rules/working-here.md)
- Message Viktor only when Fred asks. He must not create clients in Jobber, but his connection can. Moves, renames, closes and deletes go through our apps: a date moved in Jobber may not reach us by webhook.
- Git times here are 6 hours ahead of Eastern: a commit at 00:54 was made at 6:54 PM the day before.
- After a schedule change: `node scripts/checks/timed-jobs-inventory.mjs --write`, and commit the record. A script finds the docs through `scripts/lib/docs-root.js`, never `../../docs`. A check that reads a key starts with `needEnv(...)` (`scripts/lib/need-env.mjs`): its "COULD NOT RUN" is neither a finding nor a pass (check `checks_load_their_keys.mjs`).
- A plan or billing change strips Prod's add-ons: check `ci_medium`, the sign-in timeouts and `max_connections` after it. A direct database connection needs `sslmode=require`.
- The Data API lets 15 requests work at once (`db_pool` 15; Fred, 2026-12-30): at 40 a rush restarts the server. Never raise it without a test on a copy; to undo set 40, `null` is refused. Check: `scripts/checks/data_api_limit.mjs`.
- Pay and bonuses change only through `hr` functions (`hr.set_person_bonus`, `hr.set_visit_bonus`, `hr.set_shift_bonus`). Amounts are per person, an approved bonus is never re-priced by itself, and only people with the `hr_pay` switch see rates and pay.
- Price a day with `hr.fn_rate_on`, a pending bonus with `hr.fn_visit_rate_on` / `hr.fn_shift_rate_on`, never from `hr.pay_rates` (replaced amounts stay in it). Approved bonuses = `hr.bonus_events` net of its reversals: a changed bonus has more than one grant.
- The day (so the pay week and the price) of a visit bonus = `hr.fn_visit_work_day(person, visit)`, the day that person's shift began, never `visits.visit_date`, the night of the arrival or a PRE form.
- Hours worked for pay = `hr.fn_hours_worked(person, from, to)`. A shift = `public.v_inspection_shifts`, never grouped by `inspections.shift_date`: a night shift has two dates.
- Access is set with `hr.set_access`. An action checks `hr.fn_check_app(app, level, what)`, a read `hr.fn_require_app(app, level)`, an edge function `_shared/access-check.ts`.
- Change `public.employees` through `hr.update_employee`, not by hand: `email` and `access_level` decide who gets in, and INACTIVE turns the sign-in off.
- The HR Sandbox (`klgtrdwrasrlxbmfyvdh`) is not the HR App's database: never write to its `frozen_leads`, it is Yannick's. No assistant gets a connector or token on the Unclogme organization, except Yannick's read-only one.
- Commit: imperative, the why, the co-author line; push every commit; never skip hooks.
