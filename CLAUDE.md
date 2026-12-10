# CLAUDE.md — AI Agent Operating Manual

**Unclogme Centralized Database (v2)** · *Maintained by Fred Zerpa*

Non-negotiable rules + quick reference for any AI agent working on this repo. **Read every session before touching anything.** Everything else is in [`docs/`](docs/).

---

## What this project is

Single source-of-truth Postgres warehouse for Unclogme LLC on Supabase project `wbasvhvvismukaqdnouk`. Webhooks from Jobber and Samsara land in Edge Functions and normalize into a 28-table 2NF/3NF schema. The third handler, `webhook-airtable`, is retired: Airtable was fully retired 2026-07-24 and is no longer a live inbound feed. Cross-system IDs live in one polymorphic bridge table (`entity_source_links`) — never as source-prefixed columns. Jobber + Airtable visit-gen sunset May 2026 (visit-gen already done 2026-05-13). **DERM capture moved to the DERM Tracker app** — it writes `derm_manifests` directly to Supabase; Airtable is retired for DERM, and as of **2026-07-21 that is finally true in code**: `'derm_manifest'` was removed from `ENTITY_TO_HANDLER` in `webhook-airtable` (Fred's explicit call). ⚠ **The 2026-06-26 "verified" note was wrong and is a lesson worth keeping**: it checked that *recent inserts* carried `app_source='derm-tracker'`, which they did, and concluded the feed was dead. The handler was still wired and still fired **55 times in the 30 days to 2026-07-14**, inserting manifests with a NULL `disposal_facility_id` (a column that appeared nowhere in that file) and wiping dump dates via null-valued keys in its `.update(row)`. **Absence of recent bad rows is not absence of a live writer** (they had been backfilled away). To retire a feed, cut the dispatch and prove a synthetic event returns `skipped`, don't infer it from data. Severing also ended Airtable PDF doc-mirroring (accepted: 545/546 live manifests already mirrored, 0 point at Airtable); stray events now land in `webhook_events_log` as `status='skipped'` rather than vanishing. **⚠ AIRTABLE IS FULLY RETIRED — we do not use Airtable anymore (Fred, 2026-07-24).** Never cite an "Airtable / AT sunset" as a reason to defer or gate ANY work — that gate no longer exists. **Shift inspections do not use Airtable either (Fred, 2026-10-05): drivers' pre/post shift inspections come from the Fillout (Zite) forms straight into the DB** through the edge function `fillout-inspection` into `public.inspections`, which is the system of record. Do not read Airtable for them. The history was imported from Airtable once, on 2026-09-23 (`public.inspections` 319 -> 425 via `scripts/migrate/airtable_inspection_backfill.js`, keyed on the Airtable record id in `entity_source_links` so a re-run imports nothing, plus 1,585 attachments via `scripts/migrate/airtable_inspection_attachments.js`; 19 records deliberately left out: 10 with no Pre/Post answer, 9 a driver redoing a form for a shift we already hold). ⚠ **75 rows written before 2026-09-23 carry a UTC-sliced `shift_date` where the operating-date rule says the ET clock date** (100% of legacy rows match UTC, 100% of the backfilled ones match ET). Re-dating them is OPEN with Fred: `public.inspections` has no audit trigger (the `idx_inspections_shift_unique` collision blocker is gone: that index was replaced on 2026-10-21). 🛑 **A second Fillout form merges into a held inspection ONLY when it is a real redo** (`public.fn_inspection_redo_of`: same truck, driver, type and ET date AND nothing filed in between by that driver or on that truck), and the redo's photos replace the earlier ones (`fn_supersede_inbound_files`). Until `2026-10-21_1630` the merge keyed on the ET date alone and folded Michael's 19:00 POST into his 07:30 POST (inspection 545, each photo role twice); 545 was split, the 19:00 form is inspection 552. Read [docs/reference/fillout-inspection-intake.md](docs/reference/fillout-inspection-intake.md) before touching either form, the function or the photo-role vocabulary. (The Admin Review app remains the inspections review surface, reading canonical Supabase, not Airtable.) `derm_manifests` were already severed from Airtable in code 2026-07-21. **Odoo.sh is DROPPED (Fred 2026-07-08)** — CRM/client management moved to in-house apps (the Client App, live since 2026-07-24 and inside the Ops Portal at `ops.unclogme.app/clients` since 2026-11-15; the Jobber sunset once expected for Aug-Sep 2026 has not happened: Jobber still feeds the DB through webhooks and a 5-minute poll); Samsara is permanent.

---

## The 8 non-negotiable rules

### 1. Source-agnostic schema
**Zero `jobber_*` / `airtable_*` / `samsara_*` / `fillout_*` / `odoo_*` columns on any business table.** Cross-system identity lives in `entity_source_links`. If you're tempted to propose a source-prefixed column, stop and use the bridge table. Fred is the explicit guardrail on this. See [ADR 002](docs/decisions/002-entity-source-links.md).

### 2. 3NF standing check
Every schema proposal states, per column: *"Does this depend on the whole key, and nothing else?"* If a column depends on another column in the same table (2NF) or via FK transitive dep (3NF), **it does not get stored**. It's computed on read via a view. See [ADR 005](docs/decisions/005-3nf-standing-check.md).

### 3. Reference all data
Related data via FK, never copied. No snapshot columns duplicating join-available values. Intentional denormalization ([ADR 004](docs/decisions/004-intentional-denormalization.md)) is the only exception — documented, one-time.

### 4. Source-of-truth trust hierarchy (revised 2026-04-29)
- **Jobber + Samsara = 100% trusted.** Jobber owns identity, addresses, contacts, jobs, visits, invoices, line_items, quotes, notes/photos, employees. Samsara owns vehicles, drivers (field), GPS/telemetry, geofences.
- **DO NOT use Airtable, full stop (hard rule: Fred 2026-06-30, hardened 2026-07-24 when Airtable was fully retired).** Airtable is not merely stale, it is dead: never read it, write it, or use it as a source or reference for a task. Use Jobber / Samsara / the Supabase DB instead, or ask Fred. This overrides the "best-effort enrichment" latitude below.
- **Airtable = FULLY RETIRED, not a data source (Fred, 2026-07-24).** We do not use Airtable as a warehouse source (`webhook-airtable` is retired; `derm_manifests` severed in code 2026-07-21). Shift inspections do not use it either: they come from the Fillout (Zite) forms straight into the DB via `fillout-inspection`. Do not read/write/reference it, and **never cite an "AT sunset" as a reason to defer work — that gate is gone; schedule the work on its own internal merits.** (Historically it was best-effort enrichment for service configs + client zone/hours/days/county; all superseded by Jobber / Samsara / the DB.)
- **`ops.*` merge views** COALESCE Jobber-first over Samsara. Any Airtable-sourced column one of them still falls back to is frozen history, not a live feed (Airtable fully retired 2026-07-24).
- Dropped sources: Airtable, entirely (retired 2026-07-24; since 2026-10-05 shift inspections do not use it either, Fred). **Fillout is a LIVE inbound feed**: the drivers' pre/post shift inspection forms (Fillout / Zite) post straight to the `fillout-inspection` edge function. Drivers&Team/Past due/Route Creation/Leads were dropped earlier.

### 5. Idempotent upserts only
Every sync/population script uses `ON CONFLICT` on natural keys. Re-runnable with zero data corruption. No exceptions.

### 6. Never hard-delete
Business data uses `status = 'INACTIVE'` or equivalent. Hard deletes break `entity_source_links` and historical joins. Only deletes allowed: `webhook_events_log` retention trimming + legacy `entity_source_links` archival post-sunset.

🛑 **WHEN A DELETE *IS* SANCTIONED, CHECK WHETHER THE TABLE IS AUDITED FIRST — THAT IS WHAT DECIDES
IF IT IS RECOVERABLE (2026-08-14).** The `zones_hard_delete` note below argues a delete is acceptable
partly *because* `zones` carries audit triggers, so `audit.logs.old_row` can restore it. **That
reasoning silently transfers to tables where it is false.** `public.entity_source_links` has **zero
triggers**: a DELETE there leaves **no record of any kind**, and the only recovery is a file you
remembered to write beforehand. Measured when Fred approved clearing 2 dead link rows; they were
backed up to `backups/` first, and that file is now the sole restore path.
⇒ Run the rule-8 trigger query against the specific table **before** deleting, and if it comes back
empty, write a JSON backup with a restore hint or do not proceed. Do not infer recoverability from
the fact that *other* tables in `public` are audited: the audited set is a subset, so run the query.
⇒ And pin the statement to primary keys **while re-asserting the predicate that made the rows
deletable** (`... WHERE id IN (...) AND NOT EXISTS (<the thing that makes it an orphan>)`), so it
cannot fire if the world changed between your read and your write.

### 7. Timestamps in UTC, money in `NUMERIC(12,2)`
All `TIMESTAMPTZ` stored UTC; display layer converts. All money `NUMERIC(12,2)`. `updated_at` trigger-managed — **never set it manually**.

### 8. Audit-trail standing check (since 2026-05-17, see [ADR 010](docs/decisions/010-audit-trail.md))
Every new business table or schema change must **explicitly opt-in or opt-out** of `audit.logs` triggers, documented in the migration header.

- **Default for tables with human-editable fields** → opt-in. Add `CREATE TRIGGER audit_<table> AFTER INSERT OR UPDATE OR DELETE ON public.<table> FOR EACH ROW EXECUTE FUNCTION audit.log_change();`
- **Default for sync-only append tables (Jobber/AT/Samsara)** → opt-out, document why in migration header.
- **Adding a column** to an already-audited table is automatically captured (full-row JSONB) — no action needed.
- **Renaming an audited table** requires updating the trigger reference.
- **Disabling audit on an existing table** requires explicit Fred sign-off in the migration header.
- **No table that touches `customer.*`, billing, DERM compliance, or webhook secrets is allowed to skip audit.** Hard rule.

**🛑 DO NOT TRUST A HAND-MAINTAINED LIST HERE — GENERATE IT.** This spot used to carry a list of 15
table names. **The real audited set was 31**, and the 16 omissions included **`public.zones` and
`public.gdos`**, the two tables that two separate 2026-07-29 arguments leaned on for recoverability.
Since §5.5(b) below tells you to *confirm a table is audited before treating audit silence as
evidence*, a stale list here manufactures the exact false negative that rule exists to prevent.
Always run:

```sql
select n.nspname||'.'||c.relname as audited_table
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
join pg_proc p on p.oid = t.tgfoid
join pg_namespace pn on pn.oid = p.pronamespace
where pn.nspname = 'audit' and p.proname = 'log_change' and not t.tgisinternal
order by 1;
```

Measured 2026-07-30: **31 tables** — 26 in `public`, 4 in `derm`
(`address_row_map`, `address_sheet_manifests`, `address_sheets`, `stamp_sheet_status`), 1 in `client`
(`saved_views`). See ADR 010 for the exclusion list + rationale.

⚠ **`client.saved_views` was opted in 2026-07-29 (Fred approved, `2026-07-29_2236`)** and the reason is
worth keeping: it is the ONE documented direct-write exception for the Client App (no SECDEF RPC),
justified on it being "the user's own UI preferences". **`is_shared` broke that justification** — a
shared view drives what a *different* staff member sees, so a rename/reshare/delete is cross-user state.
Before the trigger, `audit.logs` held **0** rows for it, which was a false all-clear of exactly the
§5.5(b) kind: nothing was watching, so provenance had to come from `owner_user_id`. Probed as
`SET LOCAL ROLE authenticated` before shipping: INSERT, UPDATE and DELETE all captured with
`table_schema='client'`.
*(A correction: the commit that added it claimed it was "the first audited table outside `public`".
That was false — the four `derm.*` tables above have carried the trigger since 2026-07-01. It is the
first outside `public` **for the Client App**, nothing more.)*

After ANY change to Prod schema, re-check this rule before declaring the migration done.

#### App-source attribution (added 2026-05-23 — see [ADR 016](docs/decisions/016-audit-app-source-attribution.md))

Every audit row now carries `app_source` and `request_context`. To find "who wrote this":
- `app_source = 'derm-tracker'` — DERM Tracker UI (derm.unclogme.app, and `ops.unclogme.app/derm` since 2026-11-05: the same header, so group by `request_context->>'origin'` to tell them apart)
- `app_source = 'field-portal'` — Field Portal (fp.unclogme.app)
- `app_source = 'admin-review'` — Admin Review (**`admin.unclogme.app`** since 2026-08-04; previously
  `review.unclogme.app`, and before that `grease-buddy-dash`). ⚠ It moved because Yannick's new **Review
  Builder** app took **`reviews.unclogme.app`** (plural) and the two hosts read almost identically.
  ⚠ **FOUR patterns map to `admin-review`, not three** (corrected 2026-08-07; the earlier "all three
  Admin Review hosts" wording undercounted). Read off `2026-08-04_1439`:
  `%admin.unclogme.app%`, `%audit.unclogme.app%`, `%grease-buddy-dash%`, `%review.unclogme.app%`.
  The old hosts stay mapped so historical rows keep their meaning and a rollback is free; **`audit.*`
  is a candidate replacement host pinned in ADVANCE** and has never served traffic, so Fred renaming
  the app again does not need a DB change. Do not "clean up" an arm because it has zero rows: that is
  the point of it. **`reviews.unclogme.app` is a DIFFERENT APP** and maps to `review-builder`; it runs on its own
  Supabase project (`rkgzdvktclalevibuubb`), not Prod, so that branch is a guard and never fires today.
  - ⚠ **HISTORICAL GAP 2026-07-03 → 2026-07-29: these writes landed as `other:review.unclogme.app`, NOT `admin-review`.** The app moved to its custom domain but the trigger's CASE still matched only `%grease-buddy-dash%`, so 232 rows across 4 tables fell through to the `other:` branch. Fixed forward in `2026-07-29c`; **the historical rows were deliberately NOT relabelled** (an audit trail is a record of what was observed, and rewriting it needs Fred's explicit OK). **When running the §5.5(b) "is this grant still used" check over historical data, query `app_source IN ('admin-review','other:review.unclogme.app')` or you will conclude the app went dead on 2026-07-08 when it is writing today.** This is the §5.5(b) detector failing in exactly the way §5.5(b) exists to prevent — see also the `X-App-Source` caveat below.
- `app_source = 'visit-calendar'` — Visit Calendar Lovable preview
- `app_source = 'send-derm-email'` — the DERM email edge fn ("Send DERM to city/clients"); the row also carries `sent_by_email`/`sent_by_user_id` (the human who clicked, from the app-forwarded JWT — 2026-07-21h)
- `app_source = 'gdo-report-bot'`: the Automated GDO Reporting bot (rpa-derm-queue/result edge fns; 2026-07-21i). Machine actor, not a person. ✅ **Since the 2026-10-08 handoff the bot and its Railway project (`unclogme-gdo-report-bot`) are OURS (Fred owns it, Diego operates it). Before answering anything about how or when it runs, read [docs/reference/gdo-report-bot.md](docs/reference/gdo-report-bot.md)** (the full map, the live Railway switches, how to read its Slack warnings). [docs/reference/gdo-rpa-bot-triggers.md](docs/reference/gdo-rpa-bot-triggers.md) is Jonathan's July copy, history only. Traps: it runs on **3 timer threads plus a manual button**, not a webhook (a **60-minute poll of the LIVE queue**, an hourly email harvest, the 08:00 New York time Slack digest, and `/run` on its own dashboard that nothing calls automatically); `SHADOW_MODE=true` forces every run to a dry run and then fetches `rpa-derm-queue?mode=dryrun`, a **separate 25-row historical sample** that never leases; production runs `SHADOW_MODE=false`.
- `app_source = 'ops-portal'`: the Ops Portal's shell (`ops.unclogme.app` and its Lovable project id `9f6cf384`). Pinned 2026-11-04 BEFORE the DNS change (`2026-11-04_2141`). The shell writes nothing; each app that moves in keeps its own `X-App-Source` header, so a write from the portal is labelled by the app it belongs to, not `ops-portal`. To see that a write came through the portal, group by `request_context->>'origin'`. The shell's database calls of its own: the header's bell and the Home's "Needs you", `ops.portal_waiting()` (`2026-11-05_0135`, `2026-11-16_1915`, SECURITY DEFINER, counts only, read-only), which calls `fn_admin_review_pending`, `fn_unopened_emails`, `fn_time_on_site_gaps`, `derm.fn_stamp_open_sheets`, `derm.fn_manifest_row_states_core` and (since `2026-11-24_1430`) `derm.fn_gdo_pending`, so changing what one of those returns changes the bell too; the Home's `ops.portal_home()` and `ops.portal_my_work()` (`2026-11-16_1915`, read-only, the My work door below); search, `ops.portal_search(text)` (`2026-11-05_0230`, read-only, no email, phone or pay; since `2026-11-17_1735` (Trello #225, Fred: "No truck") a visit's `truck` is its ASSIGNED truck only, null for the Calendar's guess; since `2026-11-14_0203` it also returns the keys `properties`, `invoices` and `quotes` for a person with the Client App, which the live portal's search ignores until its next publish: [docs/reference/client-page-reads.md](docs/reference/client-page-reads.md), B4); and its one write, a person's own photo from `/profile`, labelled `ops-portal`.
- `app_source = 'picture-planner'`: Picture Planner (`planner.unclogme.app`, its `unclogme-pics-organizer` Lovable hosts and project id `d9464151`). Pinned 2026-09-24 BEFORE the DNS change (`2026-09-24_0301`), when the app wrote nothing yet. It has written since 2026-09-25 (first row: a `property_pages` INSERT at 14:36 ET), always through SECURITY DEFINER RPCs called with a staff JWT: `client.submit_property_page` (`property_pages`, and can also insert into `property_page_links`), `client.approve_property_page` (`property_pages`, `properties.site_map`), `client.rotate_driver_link` (`property_page_links`) and `client.cancel_intake` (`property_intakes.cancelled_at`). It also writes through `client.get_intake_link`, which logs every reveal in `public.property_intake_link_reveals`; that table has NO audit trigger, so those writes never show under this label. Since 2026-09-28 also `client.accept_intake_answers` (the form page's Property record tab, page approvers only): `properties` (operational columns and gallons), `property_intake_accepts`, `property_intakes.accepted`, and `sync.outbound_queue` through `trg_properties_enqueue_outbound`. Since 2026-11-17 (`2026-11-17_1300`, Trello #219) also `client.add_site_photo`: `public.photos` (not audited) and `public.photo_links` (`entity_type 'property'`, audited), after the builder's own upload to `intake-photos/site/<property id>/` under the storage rule `site_photos_staff_insert` (Picture Planner Edit). 🛑 Those photos never reach the Field Portal: `customer.client_access_photos` leaves out `photos.source = 'site_file_upload'` and anything in `intake-photos/` since `2026-11-23_1700` (Fred: "No, hide them"); before it they showed there as broken images captioned with a staff email.
- `app_source = 'intake-collector'`: the public site-survey collector, i.e. the `intake-submit` edge function. Its own service-role client sends the header `x-app-source: intake-collector` (v19, since about 06:40 ET 2026-09-27), so it is a header label, not an Origin CASE arm: do not add one. It covers the submit PATCH on `property_intakes` (answers, collector, submitted_at), the `photo_links` INSERTs, and since v21/v22 (2026-09-29/30) the `photo_links` UPDATEs (the caption written at submit, and the `remove` op's soft delete). Collector writes before v19 landed as `sql` (service_role, paths `/property_intakes` and `/photo_links`), so for history before 2026-09-27 query both labels
- `app_source = 'client-app'`: the Client App (`clients.unclogme.app`; Origin CASE since `2026-07-29c`, and the `x-app-source: client-app` header its edge functions send). For the intake it is the label on `property_intakes` INSERTs (`client.schedule_property_intake`), and since 2026-09-29 on the intake task: `ops.calendar_tasks`, `calendar_task_assignees` and the `property_intakes.calendar_task_id` UPDATE, written by `save-calendar-task` when the Client App sends `app: "client-app"`
- `app_source = 'driver-page'`: the `driver-page` edge function's service client (header). Its only write is the open log `public.property_page_opens` (through `public.fn_driver_page`), which has NO audit trigger, so zero rows under this label is expected and proves nothing
- `app_source = 'sql'` — direct Management API / psql / scripts (no PostgREST context)
- `app_source = 'other:<host>'` — unmapped origin (add to the trigger CASE when an app subdomain is added)
- explicit `X-App-Source: <name>` header overrides everything — use for scripts, bots, one-off curl
- ⚠ **DO NOT ASSUME AN APP'S `X-App-Source` HEADER COVERS ITS WRITES.** An app can build more than one Supabase client, and the header is per-client. Admin Review set `X-App-Source: admin-review` on **only** its secondary (legacy "prod mirror") client; the client that performed the writes that actually landed sent no header at all, so attribution fell through to the Origin CASE — which was stale.
  - 🛑 **THAT DESCRIPTION IS NOW HISTORICAL, AND THE RISK HAS INVERTED (measured 2026-08-04).** Since **2026-07-28 19:18 ET** every `admin-review` write carries `app_source_hint=admin-review`, so attribution today rides on the **header**, with the Origin CASE as the backup. That is the reverse of the sentence above. Keep both correct: the header is per-client and can silently disappear on a rebuild, the CASE is per-host and silently breaks on a domain move. **Neither alone is trustworthy.**
  - 🛑 **VERIFYING A DOMAIN MOVE: `app_source` CANNOT ANSWER IT.** After a move, both the old and new hosts are deliberately mapped to the SAME label, so grouping by `app_source` shows nothing changed. Group by the origin instead:
    `select request_context->>'origin', count(*), max(changed_at) from audit.logs where app_source='admin-review' group by 1;`
    Measured 2026-08-04 after the `review.unclogme.app` → `admin.unclogme.app` move: **zero rows have ever originated from the new host.** The branch is proven correct against the live function, but has never fired on real traffic. ⚠ And because the writing client now sends the header, a casual click is labelled by the header and does **not** exercise the Origin branch at all — so check the recorded `origin`, not the label. **Origin-based mapping is the durable source and the header is the override, so keep the CASE correct even for apps that "have a header."** As of `2026-07-29c` the CASE pins all four custom domains (`review` / `studio` / `dump` / `clients`.unclogme.app) so a header removal cannot silently open a new `other:` bucket. Specific hosts MUST stay above the `%lovable.app%` catch-all.

Old rows (pre-2026-05-23 18:30 UTC) have `app_source IS NULL` — no attribution available retroactively.

#### 🛑 `anon` READS NOTHING TODAY, INCLUDING `customer.*`. "Field Portal stays anon read-only" is STALE (measured 2026-08-10)

Triggered by Lovable flagging *"Client contact details (phone, email) exposed publicly"* as a
**critical** issue on the Visit Calendar. **At the database layer that is not true.** Measured with
`has_table_privilege`, which does not depend on a role switch behaving:

| object | anon | authenticated |
|---|---|---|
| `public.clients`, `client_contacts`, `properties`, `visits` | **no** | yes |
| `ops.v_calendar_visit`, `ops.v_route_today` | **no** | yes |
| **all 9 `customer.*` views** | **no (0 of 9)** | yes |

Every `customer.*` view reads `authenticated=r` + `service_role=r` and nothing else.

⚠ **This contradicts two statements elsewhere in this file** ("Field Portal stays anon read-only",
"only FP `customer.*` reads + pure immutable helpers remain anon-callable"). The drift is in the
SAFE direction, the surface is tighter than documented, but a reader planning work on the assumption
that `anon` can serve the Field Portal would be wrong. **Do not widen anything back to `anon` on the
strength of those older lines without re-measuring.**

⚠ **HOW I NEARLY MISREAD THIS.** My first probe used `SET LOCAL ROLE anon` with `customer.clients`
as the must-pass control, on the assumption the docs were right. The control **failed**, and the
honest reading of a failed control is "the instrument is untrusted, conclude nothing". Re-measuring
with `has_table_privilege` showed the instrument was fine and **the control's PREMISE was wrong**.
A failing control means stop, not "the target is broken".

**Scope of that measurement, stated so nobody over-reads it:** it covers DB grants only. It does NOT
cover the PUBLIC storage buckets (`gdo-permits`, `manifests`, `GT - Visits Images` are all
`public: true`), edge functions running `verify_jwt = false`, or what a signed-in staff user can see
(which for an internal ops tool is the point). The Lovable finding is most likely the scanner
reasoning from client-side code without knowing about the auth gate, but **"the DB does not leak it"
is not the same claim as "nothing leaks it"**.

✅ **Since `2026-10-21_1624` anon holds NOTHING on any table or view in `public`, `ops`, `client`, `derm`,
`customer`, `hr`** (aclexplode over all 336 objects: 0 anon entries, 0 PUBLIC entries). The last 34 objects, all in
`public`, still held `x`, `t` and `m`. 🛑 **On Postgres 17 the ACL letter `m` is MAINTAIN, not TRUNCATE (`D`)**:
`anon=xtm` is REFERENCES, TRIGGER, MAINTAIN. They survived because every earlier revoke NAMED its privileges
(`2026-07-12` INSERT/UPDATE/DELETE, `2026-07-28y` SELECT, and lists like `2026-06-10_batch_a`'s "INSERT, UPDATE,
DELETE, TRUNCATE, TRIGGER, REFERENCES", which was all of ALL before PG17 and misses MAINTAIN since).
⇒ **To take a role off an object, write `REVOKE ALL`, never a list.** Re-check with `aclexplode(relacl)` (or
`has_table_privilege(..., 'MAINTAIN')`), never by reading the letters by eye.

#### 🛑 NO BROWSER ROLE READS `audit.logs` DIRECTLY (since 2026-11-23, `2026-11-23_1950`; Fred: "Remove it + its rule")

`audit.logs` keeps WHOLE old/new rows: gate and lock box codes inside `property_pages` content, the #244 `survey_no`
reasons, and `audit.redacted_columns` can only redact whole columns. Until 2026-11-23 `authenticated` held SELECT, schema
USAGE and a `USING (true)` policy, and only PostgREST's `db_schema` (no `audit`) kept it out of a browser. Now
authenticated / anon / PUBLIC hold nothing on the table or the schema, and the table has RLS on with NO policy.
- Every app reader is an owner-rights view (`client.job_activity`, `derm.gdo_report_activity`, `derm.manifest_activity`,
  `derm.v_orphan_manifests`) or a SECURITY DEFINER function. 🛑 **A new reader must be one of those two.** A
  `security_invoker` view or an INVOKER function a browser calls gets 42501 (the asymmetry below). The one INVOKER
  reader, `derm.fn_manifest_row_states_core()`, is owner-only and called only from definer functions.
- 🛑 Never add `audit` to PostgREST's exposed schemas, and never grant it back to fix a reader: make the reader a definer.
- Check: `scripts/checks/audit_logs_not_signed_in_readable.sql` (one row `ok`; names a grant, policy or invoker reader
  that comes back).

#### 🛑 `audit.logs.changed_by` HAS NEVER BEEN POPULATED. Read `jwt_claims->>'email'` instead (2026-08-07)

Measured across the whole table, with a control: **54,756 rows, `changed_by` non-null in 0 of them**,
`count(distinct changed_by) = 0`. The control is `app_source`, non-null on 49,551 rows in the same
query, so this is not a reader returning NULL for everything.

**Why:** `audit.log_change` reads `current_setting('request.jwt.claim.sub')`, **singular `claim`**.
PostgREST sets `request.jwt.claims` (plural, a JSON object). The singular key is never set, so the
column has been NULL since the trigger was written.

⚠ **Do not over-correct this into "audit.logs cannot tell us who did it."** It can, just not through
that column: `jwt_claims->>'email'` is populated on **4,578** rows. So the query is

```sql
select changed_at, table_name, operation, app_source, jwt_claims->>'email' as who
  from audit.logs where ... ;      -- NOT changed_by, which is always NULL
```

Two consequences worth carrying:
- Any past reasoning of the form *"audit.logs will record who did this"* that leaned on `changed_by`
  was wrong. Re-check anything that concluded a table was safe on that basis.
- `db_role` does not help either: `audit.log_change` is SECURITY DEFINER owned by `postgres` and
  stores `CURRENT_USER`, so **every** row reads `db_role = 'postgres'` regardless of the writing
  role. A write made as `authenticated` through PostgREST is captured (with `old_row` intact, so it
  is recoverable) but `db_role` will not reveal that a browser rather than an edge function did it.

---

## 🛑 WHO IS STAFF: ONE RULE, `public.fn_is_staff_email`, NEVER AN EMAIL DOMAIN (2026-10-26)

Fred: *"remember we can also use personal emails too, some user @yahoo or @hotmail even not just @gmail"*, then *"go
ahead with personal addresses"*. Staff = a company address (@ayache.com / @unclogme.com) OR the email of exactly ONE
Active employee. Before this, the domain test was copied in ~60 places and a personal-address hire would have been
refused everywhere as "not staff".
- **Database:** `public.fn_is_staff_email(email)` (`2026-10-26_2000`; NULL in, NULL out so every caller keeps its old
  behaviour for a missing email; EXECUTE authenticated, service_role, supabase_auth_admin). 42 functions call it.
- **Edge functions:** `_shared/staff.ts` `isStaffEmail(token, email)` (17 functions): answers the company domains itself,
  asks the rule as the caller for anything else, fails closed.
- **Apps:** all 8 staff logins decide from `hr.get_my_access()` (`employee_id` not null), never a domain list
  (Building Apps CLAUDE.md rule 0b).
- **Sign-up rule** (`public.fn_restrict_signup_domains`, the before-user-created hook, `2026-10-26_2100`): calls the same
  rule, so an invite can create a sign-in at an Active person's own address. Self sign-up stays OFF (D16).
  `log_access_health` pins its fingerprint (497d2f8a) and flags a sign-in only when it is not staff.
- 🛑 **A new staff check calls the rule; it never re-types the two domains.** Two domain checks stay ON PURPOSE because they
  are about where an email GOES, not who signs in: `send-derm-email` / `send-visit-photos-email` test and recipient
  domains, and the matching address fields in Admin Review and the DERM Tracker.
- Rollbacks, newest first: `2026-10-26_rollback_personal_addresses_signup_rule.sql`, then
  `2026-10-26_rollback_staff_email_rule.sql` (the 42 previous bodies, verbatim, md5-pinned).

## 🛑 THE FORMS DOOR: "See their assigned forms" (`pp_forms`), THE FIRST SWITCH THAT GIVES ACCESS (2026-10-27, Trello AIwCYcmn; named "See submitted forms" until 2026-11-04)

Fred (to Viktor, 2026-10-23): *"... to add in the accordion of the privileges so they can specifically log in in the
Picture Planner App but just to see the Forms Tab. ex: the field team"*. His answers 2026-10-27: signed-in link only
(the form's own address), look and share only, submitted AND waiting forms (waiting: status and expiry only), the whole
Field group by default. Migration `2026-10-27_2130_pp_forms_see_submitted` (applied 23:14 ET), rollback beside it,
standing probe `scripts/checks/hr_app/probe_pp_forms.sql` (35 cases since 2026-11-05; the 2026-10-27 bodies fail its 8 assigned-only cases, and the gate body before them its 3 door cases).
Spec `Building Apps/Picture Planner/docs/specs/2026-10-27-share-forms-and-forms-only.md`.
- `hr.access_apps` row `pp_forms` under `picture_planner` with `needs = 'none'` (the CHECK now allows it); defaults
  office `no`, field `yes`. `fn_access_rank('none') = 0`, so the switch is never turned off by a low parent level.
- 🛑 **D17's code is unchanged; its stated reason ("a switch grants nothing at None") is no longer true for `pp_forms`.**
  Field people read the forms assigned to them, gate and lock box codes included. Decided by Fred (Q4, narrowed 2026-11-04, next bullet).
- 🛑 **A Forms-only person reads ONLY the forms assigned to them (2026-11-04, `2026-11-04_1500_pp_forms_assigned_only`, applied 14:24
  ET, rollback beside it).** Fred: *"when being an Field members who opens it and shows all the forms for them to only show the
  ones assigned to them, only office or admin people can see all the forms."* Assigned = an assignee of the form's Calendar task
  (`property_intakes.calendar_task_id` -> `ops.calendar_task_assignees`, read live, so moving the task moves the form).
  `client.fn_intake_assigned_to_me(bigint)` is the ONE rule; `list_intake_forms`, `get_intake` (42501, `blocker=not_assigned`,
  "This form is not assigned to you.") and `fn_intake_photo_shown` all call it. The typed collector name is never used: anyone with
  the link types what they like. A form with no task has no assignee, so no Forms-only person sees it (measured that day: 356-MAS
  form 1123, filled by Grecia). The rule is by LEVEL, not group: a person of any group with the switch and Picture Planner below
  View sees only their own; nobody is in that state outside Field today. A new reader for Forms-only people must call the helper.
- `hr.fn_pp_forms_open()` (switch yes AND row mode on; an OFF row reads CLOSED, the opposite of `fn_require_app`) and
  `hr.fn_pp_forms_only()` (that AND Picture Planner level below View). "Forms-only" is tested by LEVEL, never through
  `fn_require_app` / `fn_app_open`, which pass everyone while an app is not on.
- `client.get_intake_link` (since `2026-11-04_1930`, Fred: Open form "sure"): a Forms-only caller gets the link of a form ASSIGNED to them and is refused any other (`blocker=not_assigned`); everyone else still needs Picture Planner Edit. Each call still writes a reveal row.
- `public.fn_request_gate`: a door on the REFUSAL branch only, for exactly `/rpc/get_intake`, `/rpc/list_intake_forms` and (since `2026-11-04_1930`) `/rpc/get_intake_link`,
  with the schema header PostgREST uses for the method (GET/HEAD `accept-profile`, else `content-profile`) equal to
  `client`, no fallback. 🛑 **Never open a view path in this door**: PostgREST embedding (`select=*,properties(*)`) would
  hand out `properties.lock_box_key`. Never add a `get_intake` or `list_intake_forms` to another exposed schema.
- `storage_access_gate` is a CASE: staff stop at the first arm exactly as before; a Forms-only caller reaches only
  `intake-photos` objects `client.fn_intake_photo_shown(name)` allows (live, roled link on a submitted, not cancelled
  intake), so listing the bucket never shows a waiting or cancelled form's photos.
- `client.list_intake_forms()` (jsonb, never SETOF) is the Planner's list for everyone; Forms-only callers get waiting rows
  as status and expiry only. `client.get_intake` Forms-only branch: no accept history (it holds old lock box values), no
  value of a question that did not apply, a waiting form's status only, cancelled/expired refused (`blocker=not_available`).
- A `pp_forms` holder is deliberately NOT a health-email line (a decided access, shown in the HR App); `field_with_view`
  still means top-level View or Edit only.
- **Undo, in order:** (1) `update hr.access_apps set mode = 'off' where app = 'pp_forms'` (closes the door at the next
  request; a PAUSE: the HR App hides off rows and the Yes settings come back when it is set on); (2) the rollback file.
  🛑 NOT `docs/runbooks/access-undo.md` section 3: its step 3b bans every sign-in with no top-level View, which is every
  Forms-only person.

## 🛑 THE PHOTO DOOR: a person with no app open may set their OWN photo (2026-11-05)

Fred: *"Build a small Profile page"*, and on the camera button *"Yes, keep the button"* (Ops Portal `/profile`). Migration `2026-11-05_0310_portal_profile_for_everyone`, rollback beside it. Three things, all for a person with no top-level View:
- `hr.get_my_access()` also returns `me` (`full_name`, `color_hex`, `photo_path`), own row only. It already passes the gate, which refuses that person `public.employees`.
- `public.fn_request_gate`: a door for exactly `POST /rpc/set_employee_photo` with `content-profile: hr`. `hr.set_employee_photo` refuses anyone else's photo (`hr.fn_can_set_photo`) and a path outside the person's folder.
- `storage_access_gate`: an arm `WHEN bucket_id = 'employee-photos' THEN hr.fn_can_set_photo_path(name)`, so they read and upload in their own folder only. Staff with an app open stop at the first arm as before.
🛑 Never widen this door to a view path or another function. Its VERIFY runs as a real field person, with four controls that must fail (no door, no arm, whole bucket open, door open to any path).

## 🛑 THE MY WORK DOOR: a person with no app open reads their OWN day (2026-11-16, Trello #210)

Fred's picks for the Ops Portal Home by role (HF1 for drivers, HO1 for the office with NO money, HA1 for admins): *"Go with
recommended but HO1, it doesn't needs to see the like revenue and stuff like that, for the "Day value""*. Migration
`2026-11-16_1915_portal_home_by_role` (applied 7:14 PM ET), rollback beside it. Four things:
- `ops.portal_waiting()` gains `late_today`, `requests_open` (Visit Calendar), `reviews_pending` (Admin Review) and
  `manifests_need_someone` (DERM Tracker, from `derm.fn_manifest_row_states_core()` with the Manifests list's own "Needs
  someone" rule). The bell and the Home's "Needs you" read this ONE answer; a new count goes here, behind its app's v_closed test.
  Since `2026-11-17_1720` (Fred, round B of Yan's review: the menu counts and the bell follow what we notify in Slack
  #apps-notifications) also `gdo_pending` (DERM Tracker: the GDO bot's ERROR attempts in 30 days with no later SUCCESS on the
  same permit and manifest, from `public.derm_portal_submissions`; replayed against the bot's 8 AM digest every day from
  10-30 to 11-17, all equal) and `intake_back` (Site file approvers only: returned, not cancelled site surveys of real
  clients with no approved Site file version made after they came back; Fred: "All 24 forms").
  🛑 **Since `2026-11-24_1430` (Trello #215/#216, Supabase `2ded7025`) the `gdo_pending` rule lives ONCE, in
  `derm.fn_gdo_pending()`** (moved word for word out of `ops.portal_waiting`; SECURITY INVOKER, EXECUTE revoked from
  public, anon and authenticated), with two readers: `ops.portal_waiting()` counts it, and
  `derm.portal_waiting_visits(p_key text)` (SECURITY DEFINER, `search_path ''`, EXECUTE for `authenticated` only) returns
  the visit ids behind `'gdo_pending'` (from that function) or `'unopened_emails'` (from `public.fn_unopened_emails(now())`,
  the same call `portal_waiting` counts), ids only, for a person whose DERM Tracker is not closed (`portal_waiting`'s own
  gate). The portal's Manifests > Visits tab reads it for the bell's and the Home's filters (`?f=gdo`, `?f=email`), because
  a browser can read neither source (`public.derm_portal_submissions` has RLS and no policy; `fn_unopened_emails` is not
  executable by `authenticated`). Whoever changes the bot's pending rule (the digest in the bot's own repo,
  `docs/reference/gdo-report-bot.md` section 6) changes `derm.fn_gdo_pending()` in the same cycle, and the count and the
  list follow together. 🛑 **Since `2026-12-03_1400` (Trello #266; Fred: "Yes, list them by name") the function is a
  SUPERSET of the digest:** its error rows are still the digest's rule word for word, plus one row per (manifest,
  permit) the bot NEVER tried, waiting over 24 h (`attempted_at` NULL). Why: Miami-Dade's Cloudflare check times the bot
  out at the county login, its breaker stops each run after 3 timeouts, and the rest of the queue (leased, never
  attempted) was named nowhere. Readers use counts and distinct ids, never `attempted_at`. Standing check
  `scripts/checks/gdo_pending_never_tried.mjs` (its lease-based expectation failed on the old body with 6 missing).
  Since `2026-12-07_1200` (#266 step 2) Fred's 4 AM health run `public.log_rpa_derm_health()` names every waiting visit
  from this function: item `gdo_report_waiting`, one per visit (keyed on visit_id), with the client, the visit date and
  each permit with its tries ("not tried yet" or "N failed tries, last <date>"), so the health email lists them by name
  and resolves each when it is filed or recorded. A change to this function changes that email too. 🛑 Since `2026-12-07_1430` ANY filing (SUCCESS or a confirmation) on the same manifest + permit settles the error rows, whatever its date (a hand filing dated before the bot's failed tries left them pending: Mila 9246); the same migration adds `public.fn_correct_manual_gdo_filing_date(visit, run, date)` (Trello #272: hand filings only, not in the future, not before the visit, DERM Tracker Edit; the Ops Portal's Edit calls it). Rehearsed rolled back with fake bot attempts (old body 1 = new 1); the bell's whole answer for Fred
  was identical before and after applying. Rollback beside the migration. The portal decides which
  key goes on which menu item and which the bell shows; the Home's "Needs you" keeps its rows. Since `2026-11-18_0840`
  (Fred: "E 2") `site_files` counts LOCATIONS with a Site file version waiting, not versions, so the menu, the bell and the
  Home say what the Page Builder list's "Waiting for approval" says; the Slack post stays one per version.
- `ops.portal_home()`: today, today's trucks with their crew, the next 7 days (Visit Calendar), and `business` for the
  Admin group ONLY (invoices by `sent_at`, voided and destroyed left out; past due with the top 3; gallons with the trucks
  measured). 🛑 No money reaches the office: the group test is in the function, not only in the app.
  🛑 **Since `2026-11-17_1615` (Trello #224) a truck's crew never names the people of a visit whose truck is only the
  Calendar's GUESS** (`ops.v_calendar_visit.vehicle_source = 'default'`); the visit still counts on that truck's tally, and
  the "No truck" row (`'none'`) keeps its people. Found when the Home put Grecia on Moises (visit 8597; GPS said David).
  Standing check `scripts/checks/portal_home_crew_assigned.sql`. The same flaw is still in `ops.portal_search()` (it names
  "<guessed truck> with <driver>"): its own card.
- `ops.portal_my_work()`: the caller (`hr.fn_access_caller`) gets their own visits by the Calendar's crew rule (driver or
  `visit_team`), the truck of those visits with its last tank readings, the forms `client.fn_intake_assigned_to_me` allows,
  and visits done in 7 days. No amount, note, lock box or gate code. Since `2026-11-17_1615` "my truck" is the truck of
  the first stop with an ASSIGNED truck, never a guess; a person whose stops are all on guessed trucks has no truck that
  day, so no My truck card and no Book a dump (Fred, 2026-11-17: "No truck when none is assigned"). Since `2026-11-17_1745`
  (Trello #226) its tank readings no longer read `public.v_tank_levels` (a `lag()` window the truck filter cannot enter, so
  it computed all ~300,000 readings: over 20 s for any truck); it reads each live installation's newest reading by the
  primary key (about 100 ms). The view's join now lives in two places: change them together (the body comment says so).
  The day starts at 6 AM ET (a night truck's visit date
  runs to about 5 AM). ⚠ On 2026-11-16 only "Fred Driver" of the Field group had a confirmed sign-in, so the drivers cannot
  use it until their invites are accepted.
- `public.fn_request_gate`: a door for exactly `POST /rpc/portal_my_work` with `content-profile: ops`, beside the Photo door.
🛑 Never widen it to another function, a GET or another schema (the VERIFY refuses all three). Checks: the migration's VERIFY,
and the portal's standing check `scripts/shared-session/live-portal-tiles.mjs` (each group's Home, the reads it asks, the door).

## ✅ THE MANIFESTS ROWS READ: `derm.manifest_row_states()` (2026-11-13, Ops Portal Stage C)

Fred, on the Manifests rows: *"make it instead be icons, when hovered it displays a tooltip giving the key info"*, then *"H: I think for the rows with icons,  i want IC1."* (a row in order carries one green tick, a row that needs someone one icon per thing to do). One read function gives every row of the portal's Manifests list its state: papers, stamps, client copies, city, a visit dated after the dump, each with its tooltip words. Migration `2026-11-13_0148_derm_manifest_row_states.sql` (read only, nothing existing changed), rollback beside it, standing check `scripts/checks/manifest_row_states.sql`. About 0.15 s for the whole list, as authenticated.
- **Shape:** ONE jsonb object keyed by the list's own row key ("Miami-Dade #<number>", "Broward #<number>", "No number"); each entry carries `manifest_ids`, so an app joins by id. Never SETOF: PostgREST cuts a row set at 1,000.
- **Access:** SECURITY DEFINER, empty `search_path`; first statement `hr.fn_require_app('derm_tracker', 'view')`, then the staff check, as `derm.get_visit_report`. EXECUTE: authenticated and service_role only. It returns ticket numbers, sheet folders, counts, dates and fixed sentences: no client name, email, phone, code or note text.
- 🛑 **A row finds its address sheets through the stamp cards' own manifest rows, never by the sheet's number** (three sheets sit under a number one digit off their real ticket). Only a sheet no card places on any live row falls back to its number, and says `"via": "number"` (0 on 2026-11-13).
- 🛑 **Grey never counts as "needs someone":** a noted gap, a ticket before 2026 kept for the record, a skipped sheet, nothing to stamp, not sent to the city before 2026-09-15, no city program, copies being made. A visit dated ONE day after the dump says nothing.
- **A missing client copy** is a second fact (`copies`), only on a completed sheet. Under 20 minutes after the later of Mark completed and the stamp it reads "Copies being made" (grey); from 20 minutes on it is red. 20 minutes is the line `derm.v_blackout_completed_unpublished` already draws, so the row and the health email turn together. Change one, change the other.
- **Words that now live twice:** the five skip reasons (also in the portal's `modules/stamp/StampStudio.tsx`) and "Not sent to city (before Sep 15)". The reason a copy was not made comes from `derm.fn_sheet_publishable` and `derm.fn_publishable_hint`, for at most 3 sheets per read (about 0.1 s each); `derm.fn_stamp_sheet_wait_reason` is not called, it cost 0.5 s for one sheet.
- **Not in it:** a client row with no visit (pick E archived them instead, below), archive and restore (their own functions, below).
- **An email that did not arrive (since `2026-11-14_2150`, Stage C step 2):** the place `email`, present ONLY when the newest client
  email of a client of the row (`public.v_client_email_sends`) or its newest city email that carried the manifest
  (`public.v_visit_city_email_sends`) did not arrive. The words are the delivery chip's own (Building Apps rule 1e, so they live
  twice, with the app's `emailDeliveryPresentation`): "Not delivered", "Bounced N of M" bad; "Marked as spam", "Delayed" warn;
  "No report" grey (never counts). Group "Check an email". 0 rows have one on the day it shipped.
- **Archive with a reason, and Restore (`2026-11-14_2140`, Fred's default 7):** `public.derm_archive_manifests(ids, reason, note)`
  and `public.derm_restore_manifests(ids)`, the checks of `public.derm_delete_manifests` word for word (DERM Tracker Edit). The
  reason lives on the row: `derm_manifests.archive_reason` (test_data | duplicate | not_ours | other, the Monthly page's four),
  `archive_note`, `archived_by` (email; never returned to an app). `derm.archived_manifest_rows()` is the page's Archived list,
  one element per archive (ticket + deleted_at), DERM Tracker View, names not emails. The old host's "Delete manifest" is
  unchanged (a row it deletes shows with no reason, and can be restored from the portal).
  🛑 **`derm.fn_dirty_on_card_change` skips a card whose ONLY change is its manifest link while the transaction setting
  `derm.card_link_only` is 'on'.** Only the two writers above and pick E set it: without it, archive + restore of a ticket left
  its completed sheet REOPENED (measured on #111111), and pick E would have reopened four completed sheets. Every other writer,
  the old Delete included, reopens exactly as before. A wholly archived ticket's sheet leaves `derm.v_stamp_sheets` by the view's
  own last WHERE, so "every sheet has a row" holds and the sheet comes back with Restore.
- **Pick E done (`2026-11-14_2200`):** 8 of the 9 live client rows with no visit archived with a reason (backup in `backups/`).
  🛑 Row 898 (#813222) is HELD: it alone carries page 2 of that ticket's sheet (`derm.ticket_page_images` keeps a page only while
  a live row carries its picture), so archiving it raised STAMP_PAGE_PAST_END. **A partial archive must never take a row whose
  picture is a page no other live row of the ticket carries** (the portal's Archive and the old Delete act on whole tickets, so
  only a one-time cleanup can meet this). Since `2026-11-15_0750` (pick PP) row 898 carries a note saying so in
  `derm_manifests.notes` (the accepted-gap column); `derm.v_orphan_manifests` keeps listing it by design.
  ✅ **Pick QQ done AS A RULE (`2026-11-15_1240`, applied 12:36 ET; Fred: "Change the rule (Recommended)").** 🛑 **A card with
  NO manifest link and NO stamp time, on a page with no measured extent, does not count as "stamped but unmeasured": it has no
  copy to make.** So it neither lists its sheet in `derm.v_blackout_blocked_sheets` (arm 1, and the same condition in the two
  guards that keep arms 2 and 3 off a sheet arm 1 lists) nor makes `derm.fn_sheet_publishable` answer `needs_extent` (its step
  3). A LINKED card with no stamp time still counts (a withheld client), and so does an unlinked card WITH a stamp time.
  The record was NOT touched: clearing card 234's point (`derm.clear_stamp_position`, the first plan) was rehearsed and made it
  worse (the dirty trigger reopened the completed sheet `window5-sheet3` into `frozen_closed_world` and Mark completed was
  refused). By the rule `window5-sheet3` (#822919, card 234's point on unmeasured page 1, 1 client, 0 manifests) left the
  list and stays completed; measured before and after, nothing else moved (view rows, `fn_sheet_publishable` for all 189
  sheets, the Manifests rows core 180 of 180, the unpublished view, `fn_blackout_targets`, every status and copy row); the
  health email went 3 -> 2 blocked sheets, 12 -> 11 clients, 11 manifests. Standing check
  `scripts/checks/stamp_blocked_list_unlinked_card.mjs` (CONTROL=1 must fail A and D). ⚠ Change the condition in all four
  places together (fixture D: with arm 1 alone, a sheet holding such a card AND a withheld linked card is listed by no arm).
  Not changed on purpose: arm 2's own unsafe-card test (it mirrors the closed-world gate in `fn_blackout_targets`, which
  counts every card with a point) and `fn_sheet_publishable_detail`'s `pages_needing_extent` (still lists such a page; it is
  shown only beside a blocker).
- **Since `2026-11-14_0135` the rules live in ONE ungated core, `derm.fn_manifest_row_states_core()`** (SECURITY INVOKER, EXECUTE
  for the owner only). `derm.manifest_row_states()` keeps its gate and calls it (same answer on every row, compared in the migration);
  `derm.manifest_row_states_for_client(bigint)` reads it for one client's tickets behind the Client App OR DERM Tracker gate (the
  portal's Clients pages, pick BB), and `derm.get_manifest_dialog(text)` (`2026-11-14_0155`, the manifest dialog, B2) for one
  ticket behind the Client App, DERM Tracker or Stamp Studio gate. A new reader calls the core from behind its own gate;
  never copy the rules. Contracts:
  [docs/reference/client-page-reads.md](docs/reference/client-page-reads.md).

## ✅ THE PAYMENTS COPY: every Jobber payment and bank payout in our database (2026-11-14)

Fred: *"Build the copy now ... see if there is a way to have a good way to have that realtime, like with the webhook but
if we need to have cronjob then decide the frequency"*. **Read [docs/reference/payments-copy.md](docs/reference/payments-copy.md)
before touching any of it.** Migrations `2026-11-14_0620_payments_copy` and `2026-11-14_0720_payments_copy_schedule`
(undo the schedule first).
- `public.payments`, `payment_allocations`, `payouts`, `payout_lines`: RLS on with NO policy and NO grant to anon,
  authenticated or service_role. Written only by `public.sync_jobber_payments` / `sync_jobber_payouts` (raw Jobber nodes
  in; the field mapping lives there and nowhere else); read only by `client.list_payments`, `client.payment_months`,
  `client.get_payment`, `client.get_invoice_payments` (Client App at View). Links: `entity_source_links` types
  `payment`, `payout`, which `client.entity_source_links` leaves out.
- 🛑 **A payment is its NUMBER**: Jobber shows `OtherPaymentRecord/N` in the ledger and `PaymentRecord/N` under an
  invoice. The stored id is always base64 `gid://Jobber/PaymentRecord/N` (`public.fn_jobber_gid`).
- Real time: `webhook-jobber` (v154) handles the six `PAYMENT_*` / `PAYOUT_*` topics by re-reading the object by id
  (null = removed); they fire only once Fred adds them in Jobber's Developer Center. The net: `sync-jobber-payments`
  every 15 minutes (`jobber-payments-sync`: the 50 records changed last, those entered in 2 days, payouts updated in 2
  days) and nightly (`jobber-payments-window`, 35 days, the only path that removes; `fn_jobber_payments_unseen`
  refuses an empty or mass answer, every removal is confirmed by a read by id). Both in `log_jobber_sync_health`.
- The three callers (the webhook, the net, `scripts/sync/backfill_jobber_payments.mjs`) share
  `supabase/functions/_shared/jobber-payments.ts`; `scripts/checks/jobber_payments_write_loop.mjs` checks its write loop.
- Since the same change `webhook-jobber` writes `invoices.paid_at` (Jobber `receivedDate`), tax, discount, the tax rate
  name, viewed and void details, and the REAL `quotes.sent_at` (it held the creation time), approved and converted
  dates and the quote's lines (`public.sync_jobber_invoice_extras` / `sync_jobber_quote_extras`). `public.quotes` is
  audited since then. Its `gql()` throws on a reply that is not JSON or has no `data` (it threw before too, less clearly).

## 🛑 A JOBBER LINK HOLDS THE ENCODED ID; THE DATABASE REFUSES THE BARE NUMBER (2026-11-14)

Fred: *"Merge duplicate quote rows from two Jobber id forms"*. CHECK `entity_source_links_jobber_id_encoded`
(`2026-11-14_0805`): a `source_system = 'jobber'` link whose `source_id` is digits only raises 23514. Two forms of one
Jobber record never collide in `idx_esl_source_id` (it compares text), which is how quotes #3158 and #3159 were each
stored twice before 2026-04-29 (removed 2026-11-14). A double is two rows for ONE decoded Jobber id; the same quote
NUMBER on two rows can be two different quotes (Jobber reuses a deleted quote's number). Read
[docs/reference/jobber-client-identity-and-links.md](docs/reference/jobber-client-identity-and-links.md) section 1;
check `scripts/checks/jobber_links_one_id_form.sql`.

## 🛑 PERMITS: `public.gdos` HOLDS EVERY PERMIT TYPE; THE DERM READERS STAY GDO-ONLY (2026-11-02)

Fred (Client App, Grove Kosher, Boca Raton): *"One table for every permit now ... the DERM sheets, the filing bot and the
portal still see only GDO"*; the PDF is optional for every type; CCN (Boca Raton) is just a number. Trello sWPaXFZO, plan
`docs/specs/2026-11-02-permits-one-table-plan.md`, migrations `2026-11-02_1800` / `_1810` / `_1820`, rollback beside them.
- `gdos.permit_type` (FK `public.permit_types.code`: GDO, CCN; PSO RETIRED 2026-11-02_2030, Fred: *"we don't have a PSO
  miami remove it"*: type INACTIVE, its one permit, 057-BAY row 141, INACTIVE, and `trg_aa_permit_number_matches_type`
  refuses a live permit on a retired type, `blocker=permit_type_retired`) and `gdos.permit_effective`. Names kept on purpose
  (`client.get_client_activity` keys history on `table_name = 'gdos'`; the names are literal in apps, bots, pdf-service).
- 🛑 **A GDO number is `GDO-` plus 6 digits since 2026-11-19 (Trello #227, `2026-11-19_1935`, `_1945`; Fred: "One form,
  6 digits").** The county prints 6 (`GDO-011226`); 189 numbers were rewritten from 5. `permit_types.number_pattern`
  is `^GDO-[0-9]{6}$` and the trigger refuses other lengths in words ("GDO-14769 has 5 digits ... type GDO-014769"),
  on a live permit and on any NEW or CHANGED number of an inactive one. `client.upsert_gdo_permit` finds a copy BY ITS
  DIGITS among live permits and names the address that holds it. `gdos_client_gdo_unique` is a partial unique INDEX
  (`WHERE status <> 'INACTIVE'`), no longer a constraint. `parse-gdo-permit` (v44) stores 6. Before it the county
  login was proved by hand with 6 digits; the GDO report bot (zero-blind ledger key, 6-digit login) and the `@GDO`
  lookup bot went live first. Never compare a GDO number to an outside value by exact text: compare digits.
  Plan and record: `docs/specs/2026-11-19-gdo-numbers-six-digits-plan.md`.
- 🛑 **A reader that means "the Miami-Dade DERM permit" filters `permit_type = 'GDO'` or `gdo_number ~ '^GDO-[0-9]+$'`.**
  The two are equal for every non-INACTIVE row because `trg_aa_permit_number_matches_type` refuses a GDO-looking number
  on another type and a non-`GDO-n` number on a GDO. Never write a new DERM reader that filters only on `status`: before
  `_1810` nine did, and 057-BAY's sewer permit (PSO-00025, row 141) showed as its GDO in the DERM Tracker, the compliance
  board and the portal link. Standing check `scripts/checks/permits_gdo_only.sql` (run as owner; its control fails without
  a non-GDO row).
- Every-type readers: `client.gdos` (+ `client.permit_types`), `customer.permits` (Field Portal "Permits & Frequency"),
  `ops.v_gdo_expiry`, `ops.v_client_call_policy`; `ops.v_route_today` / `ops.v_service_due` show the GDO first.
- 🛑 **Permit STATUS differs by reader.**
  - The bot files ACTIVE and EXPIRED permits (`v_derm_portal_fields`, 2026-10-30).
  - The Field Portal's GDO report block (`customer.gdo_reports`) shows ACTIVE permits, plus an EXPIRED one only when a
    report was filed on it (`2026-11-03_1600`, Fred: "Show it when filed"). Its date (`reported_at`) is the filing date
    (`attempted_at`) since `2026-12-07_1530` (Trello #272, Fred: "The filing date"), never the day it was recorded.
  - `customer.permits` and `customer.clients` show ACTIVE only.
  - A new filing reader must decide expired permits on purpose. Check: `scripts/checks/fp_gdo_reports_complete.sql`.
- 🛑 **A manifest's permit is worked out on read: `public.derm_manifests.gdo_id` is FROZEN (2026-11-14, Fred: "Yes, work
  it out").** Only two one-time fills wrote it (2026-05-19/20, `2026-08-24_1600`) and nothing keeps it up: no filing sets
  it, so manifests filed since have none, and a link can name a permit made INACTIVE since. A manifest is evidence for
  every ACTIVE GDO permit of its client (the DERM sheets' one row per permit). `derm.gdos.manifest_count` and
  `derm.audit_pack` work it out from the client since `2026-11-14_0100`. Never read or write the column in new work;
  `client.derm_manifests` and `customer.work_orders` / `work_orders_all` still select it and never use it, so a drop
  goes with them. Check: `scripts/checks/derm_manifest_permit_on_read.sql`.
- 🛑 **`parse-gdo-permit` with `accept_unread: true` (since 2026-11-24, Trello #227) never drops a real permit PDF.** A PDF
  its text reader cannot read goes to Claude (`_shared/gdo-permit-scan.ts`, the GDO lookup's reader): a GDO permit is
  kept at `gdo/unread/<date>-<id>.pdf` and answered `ok:true, read:false` with the fields it read and a note to check
  them; a picture that is not a permit is refused as before and nothing is kept. A scan does NOT mean "no text" (the
  148-MOR scan unpacks into 510,170 characters of noise), so never gate the picture read on a character count. Without
  the flag the replies are the old ones; the old Client App sends it, the portal not yet.
- `parse-gdo-permit` reads only GDO PDFs; with another `permit_type` it stores the PDF unread at `<type>/<date>-<random>.pdf`.
  Its refusal `message` is the sentence staff read, shown as it is by both permit dialogs. Since v43 (2026-11-18, Trello #227)
  a fields-missing reply names the fields in words and carries the codes as `missing_fields`: never `missing`, which both
  dialogs print after the sentence as "Missing: <codes>" (that showed staff `gdo_number, permit_expiration, ...`).
  `fn_gdo_permit_label_targets` keeps to `permit_types.reads_pdf`, so a CCN PDF never reaches the DERM prompt.
- Boca Raton is Palm Beach since `2026-11-02_1830` (15 rows) and `webhook-jobber` v151 (`inferCountyFromCity`).
- 🛑 **Line 27 routes by CLIENT since ~16:53 ET 2026-11-03 (`2026-11-03_1830`, Trello #169).**
  `public.fn_client_files_with_bsi(client)`: no live GDO (a live GDO always wins) AND a live property whose city reads
  "Boca Raton" (or a test client with a live CCN: 112-YA). "Reads Boca Raton" is ONE test since `2026-11-03_2039`,
  `public.fn_city_is_boca_raton(city)`: its a-z letters, case-blind, START WITH "bocaraton" ("Boca Raton, FL" and a
  non-breaking space count; "Boca" alone, "West Boca Raton" and an accented "Ratón" do not; "Boca Raton West" does). The
  rule, its health items and the check call it, never a copy of the expression (the check's row for a city NEAR Boca
  Raton repeats its letters-only normalization on purpose, to list the plain spellings); service_role may run it since
  `_2255` (the health logger runs as its caller). The CCN plays no part for a real client. Those clients'
  line-27 visits are kept out of `v_derm_portal_fields` (so the bot's queue, the held view and the `gdo_no_permit`
  items), `v_gdo_reporting_derm_mismatch`, `derm.gdo_report_status` (since `2026-11-03_1848`) and the
  `line27_no_permit_clients` part of `log_rpa_derm_health()`. **This had to ship before the office puts line 27 on a
  Boca job**, or every Boca visit would be held as `no_permit` and emailed as "enter the GDO permit".
  - **Where they are filed: nowhere automatic yet.** They are meant for BSI Online (City of Boca Raton): Yan files by
    hand (plan S5), the BSI bot comes later (S6-S8, not built). Nothing files or tracks these visits; since `_2039` the
    health item `bsi_route_unfiled` puts each routed client with line 27 in Fred's health email ("Yan: file ... on BSI
    Online by hand"), so the parking is not silent. 0 today (no routed client has line 27).
  - 🛑 **The three `bsi_route_*` items are keyed `<kind>:<client id>:<completed visits>:<which completed visits>` since
    `2026-11-04_0042`** (applied 00:40 ET; e.g. `bsi_route_unfiled:44:2:ea924bf8`: the last part is the first 8 hex of
    the md5 of the completed line-27 visits' ids, sorted as text and joined with commas, `0` when there is none; the
    text names the count and the newest date). Nothing records a BSI filing yet, so a key that does not change never
    resolves: keyed on the client alone (`_2039`), or on the count and the highest visit id (`_2255`, which a swap of
    one visit for another with a lower id than the highest kept), a silence would have hidden the client's later line-27 visits (found in review; no
    routing item has fired in production yet). Now any change to WHICH completed line-27 visits there are is a NEW item
    and the old key is listed under "Resolved"; a silence covers only the set it was shown. A newly scheduled line-27
    visit raises an item (keyed `:0:0`) if the client has none of that kind yet; otherwise it changes no key until it is
    completed.
  - **The rule keys on the city name, not on BSI.** It routes 10 real clients today. 5 have no BSI record: 081-TCE and
    319-CAP sit in ZIP 33498, where BSI lists nobody (likely outside the City), and 135-BB, 361-SFG and Olympus are not
    in the scrape. 🛑 **A client counts as matched only once Yan's 'same' decision is recorded through
    `leads.decide_client`.** Matched since `2026-11-04_1338`: 022-GRO, 064-TCE, 225-PV and 240-TUR. 361-SFG is recorded
    absent (Yan: rain water, not required for compliance). `bsi_routing.sql` fails on line-27 work on any other routed
    client (not line 27 on a skipped or cancelled visit, or a visit before the cutoff); the 5 with no BSI record can
    never pass. Yan does not know why 135-BB, 319-CAP and 081-TCE are missing, so that stays open. The next steps are
    at the top of the plan.
  - **Two client shapes it cannot route** (per client, not per property): line-27 WORK at a Boca Raton property of a
    client with a live GDO (`bsi_route_gdo_and_boca`; its Boca Raton visits are filed with Miami-Dade), and line-27 work
    at a property elsewhere, or with no property, of a routed client (`bsi_route_other_city`). `log_rpa_derm_health()` raises each in Fred's
    health email (since `_1848`). Line-27 work = an open job's own lines (at the job's property) OR a GDO-reporting visit
    since the launch cutoff (2026-07-21), by its visit, invoice or job line (`fn_visit_is_gdo_reporting`, the routing's
    own test), at the visit's property, that was not skipped or cancelled (since `2026-11-04_0042`: such a visit never
    happened, and with the fixed cutoff its item could never resolve). Since `_2255` each item looks only at the work it is about, so an address with no
    work never raises one; before, any live property counted, and client 245's "Beverly Hills" row, which is its BILLING
    address (no job, no visit), would have raised other_city (seen in a rolled-back fixture). A billing row cannot simply be skipped: 1 of 19 live billing rows has
    visits. Never a test client.
  - **Timing, a decision for Fred:** a GDO + Boca Raton client's line-27 visits enter the Miami-Dade queue at once; the
    item comes from the 09:00 UTC logger run and reaches Fred in the 13:30 UTC email (04:00 / 08:30 ET in winter), so
    the bot, which polls hourly, may file first. Holding
    such visits in the queue until a person clears them is a change to the bot's queue: not built. 0 such clients today.
  - **Not covered, a decision for Fred:** the DERM Tracker offers "Record a manual filing" (with Miami-Dade) on every
    visit (Fred 2026-08-19), a Boca one included (`derm.visit_gdo_manual_eligibility`, `fn_record_manual_gdo_report`).
    A refusal there must be keyed on `public.fn_client_files_with_bsi(client)`: that visit-level view serves every visit
    with no permit block (about 95% of visit pages, Miami-Dade ones included), not only Boca Raton visits.
  - Standing check `scripts/checks/bsi_routing.sql` (18 rows since 2026-11-04; also: the DERM fields hold exactly
    the line-27 visits WITH A LIVE MANIFEST of clients that file with DERM, `derm.gdo_report_status` exactly those
    visits with or without one, no line 27 on a routed client not yet matched, no city near "Boca Raton" that does not
    read plainly as it, and the newest logger run names no routed client as a no-permit client; its CONTROLs read
    function code with `--` and `/* */` comments removed, so a comment cannot stand in for a call (a string literal still
    could); one pins the md5 of the logger's routing block, so changing that block on purpose means proving it and
    updating the pin; one fails when the newest logger run is over 26 hours old), and
    `scripts/checks/bsi_routing_mutations.mjs`, which proves every row can fail (37 cases, each undone; the suite itself
    fails if any row never failed). Three of its cases assume no routed client has line 27 on a visit with a live
    manifest: its header says what to do the day one does. Behaviour proofs
    in the VERIFY blocks of `_1848` (its case c2 had no old-body control), `_2039` (cases 1 to 4; case 5 had none),
    `_2255` (A, B and D; E's control was the pre-grant 42501; C had none) and `2026-11-04_0042` (A to D, each with the
    old body as a control that must fail; E a regression check); `_1830`'s old-body control is in
    `docs/migrations/2026-11-03_1830_*_PROOF.sql` (ends in ROLLBACK). The routing rollbacks refuse a wrong order by md5
    guard since `_2255`. A new DERM reader that does not go through `v_derm_portal_fields` must apply the rule itself.

## ✅ WHO PRINTED WHICH DERM VISIT: `derm.visit_prints` (2026-11-25, Trello #248)

Diego: *"a status indicator for the DERM manifests, showing either "Printed" or "Missing Document." Every time someone
prints a manifest, the system should automatically update its status"*; Fred: a printer icon with a card (when, the
address sheet number, who), a warning before printing again, no "mark not printed", then "build it".
- 🛑 **"Printed" = pressing Generate** (`generate-derm-address-preview`). A browser never sees paper leave a printer.
- One row per visit per print in `derm.visit_prints` (audited), written ONLY by `derm.fn_record_prints`, which the edge fn
  calls with the CALLER's token after the PDF (pdf-service 0.9.1 names each visit's sheet in `X-Printed-Sheets`). The
  person is `hr.fn_access_caller()`; a pair must exist in the sheet register and be under 15 minutes old. History from
  the registers (2026-07-28 on) has no person. Apps read `derm.v_visit_prints` only.
- 🛑 **Never count prints from the registers**: a Broward reprint re-uses the visit's number and `regenerate_count`
  moves twice per print.
- 🛑 **Never press Generate to test it**: each press uses up a real sheet number. The office's next Generate proves the
  path (`select * from derm.visit_prints where source = 'generate'`).
- Live in the old DERM Tracker and the Ops Portal (`2f9b447`). Read [docs/reference/derm-visit-prints.md](docs/reference/derm-visit-prints.md).

## ✅ THE GDO LOOKUP: edge function `gdo-lookup` (2026-11-24, Trello #242)

Fred: *"go with D1 and all recommended, build it"*. The Ops Portal searches Miami-Dade's public permit list, reads a permit
(text by `_shared/gdo-permit-read.ts`, the reader `parse-gdo-permit` uses, moved there verbatim; a scan by Claude), shows the
county's file (passed through as a PDF) and copies it into `gdo-permits` to add it to a site (`take`, never over a file).
Access rows `gdo_lookup` (Client App or DERM Tracker View) and `gdo_lookup_take` (Client App Edit) in
`hr.check_app_action` (`2026-11-23_1845`). 🛑 It never returns a permit page as text (page 1 holds a contact and the county's
reporting password), fetches files only from the county's store, keeps only rows at the EXACT house number (the county's
filter is not exact: 650 brings 5650), and a county that does not answer is never "no permit". Places refuses the server
key (HTTP 403), so the portal sends the Google Maps addresses. Since 2026-12-09 (Trello #279), while the county refuses automated
requests, a search with `open_list: true` is answered from the county's open permit list (`_shared/county-open-list.ts`; the county is
asked first every time). Read [docs/reference/gdo-lookup.md](docs/reference/gdo-lookup.md) before changing it.

## ✅ THE MAP TAB'S READERS (2026-11-30, Trello #241)

Fred picked the Ops Portal Map's design on 2026-11-29 and said "build it". Migration `2026-11-30_0100_map_readers.sql`
(applied 6:54 PM ET 11-29, read only, nothing existing changed), rollback beside it. The portal's Map (`ops.unclogme.app/map`,
label `ops-portal-map`) reads them since about 9:30 PM ET 11-29 (portal `9a20255`). Four readers, each SECURITY DEFINER,
empty `search_path`, `hr.fn_require_app` then the staff check, ONE jsonb (never SETOF), EXECUTE authenticated + service_role:
- `client.map_sites()` (Client App View): every live site of a real client (permits by the Clients rule, the billing-only
  flag by the Clients rule, trap, manholes, agreed frequency, hours only, past due as count and oldest due date, NEVER a
  dollar, visits needing a manifest with none linked by the Manifests > Visits rule, last visit), the yard, the dump sites,
  the zones.
- `client.map_samsara()` (Client App View): every real place and, per site, its own place, inside, metres to the centre and
  to the edge, and the set the nightly time on site rule uses, ported line by line from `time-on-site-samsara-recheck`
  (`buildRows` site(), same earth, same ray casting). 🛑 **Change the rule there and here together.** Standing check
  `scripts/checks/map_samsara_rule.mjs` runs the edge function's own site builder on the same data and compares every site
  (`CONTROL=1` must disagree).
- `ops.map_visits(from, to)` (Visit Calendar View, 46 days at most): the visits of a range with the MEASURED time on site
  (`public.visits`, never the view's `duration_minutes`), the paper state by the Manifests > Visits rule, photo counts.
- `ops.map_site_flags()` (Visit Calendar View): each site's next scheduled visit (Late / Will be late, due date) and the
  requests waiting for a date.
"Today" is the Eastern date. Helpers `client.fn_map_metres`, `fn_map_inside`, `fn_map_to_edge`: owner only.

## 🛑 FROZEN LEADS: the private schema `leads` (2026-11-03, Trello #165 / #166)

**Boca Raton and BSI Online, the whole picture (what exists, who is matched, how to file by hand, what is waiting):
[docs/reference/bsi-online-filing.md](docs/reference/bsi-online-filing.md).**

Fred: *"i want a generic leads one with 3NF as well, in case we get like another source of leads too, so they merge,
including a reference for their source"*; then "Keep all [CCNs], privately" and "Load [BSI contacts] privately now".
Plan `docs/specs/2026-11-03-boca-bsi-leads-and-filing-plan.md`; ADR 020; migrations `2026-11-03_1700` (M1), `_1730`
(M2), `_1800` (M3), `_1848_leads_privacy_fixes`, `_2039_leads_label_mask_and_quiet_load`, rollbacks beside them (run
newest first; each header says the order). (The names `_1700` to `_1830` are later than their apply times: 16:33, 16:40,
16:46 and 16:53 ET; `_2039` applied at 20:38.)
- **Shape.** `leads.establishments` (a restaurant; holds ONLY our decision: `property_id` = it IS that property of ours),
  `leads.source_records` (one outside record; its id lives in `entity_source_links`, type `source_record`),
  `leads.source_versions` (what the source said, append-only: a new row only when content changes, else `last_seen_at`
  moves), `leads.match_decisions` (insert-only). **"Frozen" is computed** in `leads.v_establishment_state`, never stored.
- **Writers.** `leads.ingest()` creates records, versions and their source links (re-runs change nothing);
  `leads.decide_client()` writes decisions and `establishments.property_id`, and moves records between restaurants
  (same / different / absent; refuses a non-staff `p_by` and test clients). Both postgres-only. The loader
  `scripts/leads/load_bsi.mjs` calls `leads.ingest_quiet()` (below), never `ingest` directly. Never UPDATE the tables by
  hand; DELETE and TRUNCATE are refused (`fn_append_only_guard`).
- 🛑 **Private by design.** The schema is NOT exposed to the API and no API role (anon / authenticated / service_role)
  reads a leads table or view or runs a leads function (service_role: the three pure helpers only). Payloads hold CCNs
  and BSI's personal contacts (Fred's choice). Who CAN read them: postgres, `db_backup_reader` (the leads default
  privileges cover views too, `leads.v_src_bsi` included) and Supabase's platform roles (`supabase_admin`, and
  `supabase_read_only_user` / `supabase_etl_admin` through `pg_read_all_data`), as for every table; and every backup
  copy. For Viktor: `public.v_frozen_leads`, `public.v_lead_interceptors` (the #169 bridge) and `public.v_lead_review`:
  postgres-owned, SELECT for service_role (and `db_backup_reader`), never anon or authenticated, his first read not
  tested yet. Viktor's REST tools see only `public` (his `ops.v_ar_aging` read returned 404), which is why they live there.
- 🛑 **No contact value in Viktor's views, checked by VALUE in EVERY cell (since `_2039`).** No CCN, contact email or
  phone. A BSI value that IS a contact's name is blank: `owner_company` (BSI's mailing name; 19 frozen leads) since
  `_1848`, and the BSI label (`name` in `v_frozen_leads` / `v_lead_interceptors`, `source_name` in `v_lead_review`; 3
  records) since `_2039`, compared on `leads.fn_name_key` (`leads.v_bsi_contact_names`). ⚠ `_1848` masked
  `owner_company` only and its check tested `owner_company` / `location` only, so it passed while 3 labels were contact
  names: test every cell, as `scripts/checks/leads_integrity.sql` now does (with a control that finds the names in the
  private source). Accepted by design and not blanked: a contact's name INSIDE a longer business name (a company named
  after its owner): counting contact names of two words or more, 2 labels and 2 mailing names; with a one-word name
  inside its own record's label or mailing name too, 3 and 3, and owner names that look like a person's but are not BSI
  contacts (the plan keeps the mailing name, not the mailing street).
- 🛑 **Signed-in staff never see the BSI links; service_role does.** `client.entity_source_links` (a pass-through
  `authenticated` reads) leaves out `entity_type = 'source_record'` since `_1848`. `service_role` still reads all 431
  in `public.entity_source_links` (its grant and a `USING (true)` policy): since `_2039` they carry only BSI's record
  id, never the label (`leads.ingest` writes `source_name` NULL; the label stays in the private payload). Any new
  generic reader of `entity_source_links` must filter `entity_type`: a reader with no filter never contains the text
  'source_record', so a grep for it finds nothing.
- 🛑 **The payload must never travel in a statement that FAILS, or waits on a lock.** Postgres writes a failing
  statement's full text to its server log (`log_min_error_statement = error`), and also a statement that waits over
  1 s for a lock (`log_lock_waits = on`), even one that then succeeds. The loader's first dry run (a DO block that
  raised, 16:41 ET 11-03) put every CCN and contact in the csvlog: readable only by `supabase_admin`, rotated out
  after about a day, impossible to purge. Its ERROR line reached Logs Explorer with its message (2,487 characters) and
  838 characters of its statement: the DO block's code without the line that carried the payload (0 CCN- or
  email-shaped values; re-measured 2026-11-03). Why that line was left out is not known, so a shorter failing statement
  may be shipped whole: the protection is that the loader's statement never fails, not the log shipper. The loader now calls `leads.ingest_quiet(text, text, text, text, boolean)` (since `_2039`; `_1848`
  made it): the run start and records arrive as TEXT and are cast inside its handler, it runs with `lock_timeout`
  500 ms, it catches a cancel by name, and every error comes back as data (a dry run undoes itself inside); the loader
  checks the function exists before sending and prints only the first line of the API's error message, cut before any
  `LINE n:` quote of the statement. Proven live: a dry run, a busy
  lock (55P03) and a statement timeout (57014) all came back as HTTP 201 data with 0 errors, 0 lock waits and 0
  private values in the log, and the same scan saw a planted lock wait and a planted failing call. Still logged: a
  statement that runs 10 s or more (`auto_explain`, its text included); a load takes under 1 s.
- 🛑 **A new schema needs FOUR edits or it silently misses something:** `public.rls_auto_enable()` (RLS on new tables),
  `scripts/checks/rls_on_app_tables.sql`, `services/db-backup/backup.sh` `SCHEMAS` (`--strict-names`: push it only
  AFTER the schema and `db_backup_reader`'s USAGE exist, or every dump fails), and the backup grants (tables AND
  sequences, by default privileges).
- 🛑 **The link to a client sits on the PROPERTY.** The Boca clients' `client_locations` have no `property_id`, every
  visit has one, and the filing bot joins visit -> property -> BSI record. One link, set only by `decide_client`.
- **Speed lesson (M3).** An inlined CTE runs its select-list functions per JOINED row: the candidate view ran five
  regexp key functions per (record x property) pair, 3.4 s, and the review view re-ran it per property (25.9 s, over
  PostgREST's 8 s). `MATERIALIZED` CTEs fixed it (0.26 s, rows identical). Time every view as service_role before
  calling it done.

## 🛑 FIELD PORTAL CODES: 20 WRONG ONES A DAY PER CONNECTION (2026-12-10, `2026-12-10_0215`, Trello #263)

After 20 different wrong client codes in one Eastern day, `customer.get_client_portal`, `customer.get_client_by_code`, `get-derm-doc` and
`get-permit-doc` stop answering that connection until the next day. One count for all of them (`customer.wrong_codes`, `customer.stopped_visitors`).
- **A new door that takes a client code goes through the same gate**: in SQL, the shape of `get_client_portal`; in an edge function,
  `_shared/client-for-code.ts`. Never `.ilike('client_code', <caller's text>)`: the caller's `%` is a wildcard, and `112-%` found a client until that day.
- **The visitor's address is `cf-connecting-ip`, never `x-forwarded-for`** (the caller writes its first entry; measured).
- The two functions are VOLATILE and refuse a GET: in a read-only transaction a wrong code could not be counted. Never make them STABLE again.
- The server key is never limited, and `000-report` never counts (every printed report asks for it).
- Let a connection back in: `update customer.stopped_visitors set lifted_at = now() where id = ...`. Test only with codes `000-test-...`: they never post to Slack.
- Check: `scripts/checks/field_portal_code_limit.mjs`. More: security.md in the docs vault.

## 🛑 STORAGE IMAGE TRANSFORMS: A WIDTH ALONE CROPS (2026-11-23)

The render endpoint asked for a width with no height and no `resize=contain` returns WIDTH x the ORIGINAL HEIGHT, the
middle columns of the photo (810x1080 asked `width=400&resize=cover` -> 400x1080). `resize=contain` returns the whole
photo. `customer.thumbnail_url` asked for `cover` until `2026-11-23_1610`; its readers (Field Portal, the DERM report,
the pdf-service printing both) rewrote it to `contain` in the browser, so no screen showed it. A new SQL helper, edge
function or app request asks for `contain` (or width + height + cover for a known box). Check:
`scripts/checks/storage_transform_contain.mjs` (database, edge functions, every live app). Since the evening of 2026-11-23 (#244) the old
Picture Planner and `driver-page` (v26, the literal `resize=contain` the check reads) are green; it stays red on the Ops
Portal's copy of the Planner until the session named Supabase ports commit `20936db` of `unclogme-pics-organizer`.

## 🛑 This repo is PUBLIC: no secrets, codes or client files in it (2026-10-05)

- Never commit a password, token, connection string with a password, real lock box / gate / access code, or a
  client-data file (backups, PDFs, client or price lists). In this public repo use a placeholder that does NOT name the client (`REDACTED-A`, `REDACTED-B`, one per value
  within a file so VERIFY pairs still hold, or `<a client's lock box code>` in prose), or invented values on 112-YA:
  naming the client next to a removed value turns the public history into a labelled list (it happened in `d11a7cd`).
- Client data and PDFs are git-ignored (`docs/backups/`, `*.pdf`, OPS lists, `reports/`); copies go to the
  workspace-level `backups/`. To untrack: check `git diff --cached`, then `git commit` with NO path list (a
  path-list commit re-tracks files still on disk).
- Record, and what is still open: [docs/audits/2026-10-05_public_repo_security_cleanup.md](docs/audits/2026-10-05_public_repo_security_cleanup.md).
- 🛑 **GitHub secret scanning and push protection are ON for this repo since 2026-11-04** (Trello W9foAe9k; Dependabot alerts are on
  for all 8 repos). A push holding something shaped like a secret can be refused: take the value out, never bypass. The first scan's
  2 alerts were both `scripts/checks/svix_verify_check.mjs` (Svix's published test vector and a made-up wrong secret) and were closed
  as used in tests.

---

## Collaboration rules

### With Fred (user)
- **No approval for routine actions.** Fred pre-approves; never pause for "can I do this?" confirmation.
- **Ask before destructive ops.** `DROP`, `DELETE`, `git reset --hard`, `git push --force`, etc. → explicit confirmation.
- **Save tokens.** Don't generate Excel/screenshots/markdown unless asked.
- **Critical reasoning over agreement.** Fred values pushback. If his proposal has a flaw, say so with reasoning.

### With Viktor (AI coworker in Slack) — on-demand only
- **Contact Viktor ONLY when Fred explicitly asks.** The old "ask Viktor first on every dev change + poll every 3 min for a reply" protocol is **retired (2026-06-09)** — no automatic consults, no auto-scheduled polling crons. Implement dev changes directly (modular, non-breaking, verified); Fred is the reviewer.
- If Fred DOES tell you to message Viktor: tag him `<@U0AKTMAMWP9>` in `#viktor-supabase` (`C0B08S21HHD`) and reason critically on his replies (he sometimes uses wrong column names — verify against [docs/schema.md](docs/schema.md)).
- **What he may do in Jobber (Fred, 2026-11-06):** he never creates a client, whoever asks; he may create a job or a visit on an existing client when clearly asked; moves, renames, closes and deletes go to the apps. It is only his word, in his own skills: his connection can still create clients, and a client made through it shows lead source "Field Unclogme Viktor Integration". Before trusting a change made in Jobber to reach us, read [docs/reference/jobber-change-sync-paths.md](docs/reference/jobber-change-sync-paths.md): a date move on a Calendar or generator visit does NOT land by webhook, and a lost delete waits for the daily GitHub job.

### With Yan (founder)
Yan owns strategy, budget, business rules. Fred owns architecture + implementation. Route accordingly.

---

## Environment

- **OS:** Windows. Use forward-slash inside code strings; tool calls use `C:\Users\FRED\Desktop\Virtrify\Yannick\Claude\Supabase\...`
- 🛑 **GIT TIMESTAMPS IN THIS REPO ARE 6 HOURS AHEAD OF ET (measured 2026-08-25).** The machine runs
  **UTC+02:00 (RDT)**, ET is UTC-04:00, and `git log -1 --format=%aI` returns e.g.
  `2026-08-25T21:13:17+02:00` for the instant the database calls **15:13 ET**.
  ⇒ **A commit stamped 21:13 happened at 15:13 ET, and one stamped `00:54` happened at 18:54 ET on
  the PREVIOUS DAY.** Several commits therefore carry a date one day ahead of the ET day they belong
  to, which is worth knowing before you reconstruct a sequence of events from `git log`.
  ⇒ **Never correlate a commit time against an ET business event, a `sync_log` row, or `audit.logs`
  (which is UTC) without converting**, and note that `git log --since="<date> 00:00"` selects a
  window shifted 6 hours earlier than intended. The root `CLAUDE.md` §3 "always work in ET" rule has
  never covered git; this is the gap it leaves.
- **Node ≥ 20**, npm, Supabase CLI, `gh` CLI (keyring-authed — never embed PATs in URLs).
- **Git hooks live in `.githooks/` and are enabled per clone with `git config core.hooksPath .githooks`**
  (done on this machine 2026-09-18). Today there is one, `pre-commit`: it refuses a commit that touches
  `postman/README.md` or the Postman collection while the collection's generated `info.description` is
  stale, and prints the one command that fixes it (`node scripts/postman/sync_collection_description.js`).
  It never stages or modifies anything. The `postman-doc-drift` workflow runs the same check in CI. Why:
  the Postman Overview read "THIS DESCRIPTION IS A FROZEN SNAPSHOT FROM 2026-07-23" for eight weeks
  while the README moved eleven times (Fred, 2026-09-18: "everytime we do an update on the docs it
  should also update as well"). On a push to `main` the same workflow then PUSHES the collection into the
  Postman workspace through the Postman API and reads it back (`scripts/postman/publish_collection.js`,
  repository secret `POSTMAN_API_KEY`, uid pinned in the workflow), so no re-import is needed; a push
  blanks the INITIAL value of `rpaBotKey`, which therefore lives in the `UnclogMe - RPA (Prod)` environment.
- **Any schedule change (a pg_cron job, `services/timed-jobs/services.json`, a workflow `- cron:`): run
  `node scripts/checks/timed-jobs-inventory.mjs --write` and commit `scripts/checks/scheduled-jobs.json` (the record)
  and `docs/reference/scheduled-jobs.md` (its printout) in the same cycle.** `.github/workflows/scheduled-jobs-doc-drift.yml`
  runs `--check` daily (runtime, job name, schedule) against the RECORD, never the docs (since 2026-12-02, Trello #262
  pick C3: the docs move to a private vault the runner cannot read), and posts to #viktor-supabase on every run while
  they differ or the check cannot run. It reads what the generator reads, so a schedule edited in the Railway dashboard
  shows only in `services/timed-jobs/apply.js`. ⚠ It was red every day from 2026-11-25 to 12-02 because
  `2026-11-24_1340` made `note-photo-sync-health` hourly without a `--write`: a red run nobody reads is no check.
- 🛑 **A script that opens a doc while it runs gets the path from `scripts/lib/docs-root.js`, never from its own
  `../../docs` (2026-12-02, Trello #262, the vault move).** `docPath('migrations', '<file>')` for a file,
  `docsDir('<folder>', <at least N entries>)` for a folder (it refuses a missing or nearly empty one, so a wrong
  address fails instead of checking less: on the Dec 1 rehearsal `orphaned-prose.mjs` checked 24 spots instead of 29
  with no error). Unset, it answers this repo's `docs/`; `UNCLOGME_VAULT=<folder>` answers `<folder>/Supabase/docs`
  (the vault mirrors the workspace). A link from a doc into the code is a GitHub link (pick D1); between docs, a
  relative one. `node scripts/checks/named-paths.mjs` lists every docs path a CLAUDE.md, a memory note or a live doc
  names that does not exist, and fails on a CLAUDE.md one (2026-12-02: rules 0, memory 17, docs 62, mostly another
  repo's files or plans). Not on it yet: `night_guard_paths.mjs`, `night_repack_check.mjs`, `night_start_check.mjs`
  (Supabase 2's #255 files, one line each when it is free) and the one-off `scripts/probes/`.
- **Fred records his asks.** When he types `/speech-to-text`, follow the root `CLAUDE.md`, section 3b
  (the workspace manual every session loads): it has the tool names, the never-call-it-twice rule and
  how to get the transcript. His transcript is the spec: quote it in the migration header and the docs.
- **Supabase projects (us-east-1). Since 2026-11-24 they sit in TWO organizations:** Prod alone in **Unclogme** (`ollsldgefginswbujzgw`, Pro); the HR Sandbox alone (beside the paused old "frozen leads" project) in **UNCLOGME frozen leads** (`xanzndsuyjqajmfcqwsq`, upgraded to Pro the same day; the sandbox is 1,078 MB, over the free plan's 500 MB). Fred moved it so that Yannick's Supabase connector can be given the sandbox's organization only. The ref, URL and keys did not change. 🛑 Never authorise a Supabase connector or a personal access token for an assistant on the **Unclogme** organization: it would act on Prod with that person's full role. The ONE exception (Fred, 2026-11-24): Yannick's Prod connector by its own address with `read_only=true` (queries run as `supabase_read_only_user`); details in `docs/hr-sandbox.md` section 1.
  - 🛑 **A PLAN CHANGE STRIPS ADD-ONS AND PRO-ONLY SETTINGS, AND GOING BACK DOES NOT RESTORE THEM (2026-10-06).** An accidental Pro -> Free -> Pro left Prod on **Nano** (406 MiB, no `ci_medium`) and zeroed Auth `sessions_timebox` / `sessions_inactivity_timeout` (720 / 168 HOURS): an hour of 5xx and 20 to 120 s reads in every app. After ANY plan or billing change check `billing/addons` (Prod = `ci_medium`), `config/auth` (720 / 168) and `max_connections` (120), and the spend cap in the dashboard. Record: [docs/audits/2026-10-06_plan_downgrade_incident.md](docs/audits/2026-10-06_plan_downgrade_incident.md).
  - 🛑 **Prod runs Postgres 17.12.0.002 with SSL ENFORCED since 2026-12-02** (pick E1, 8 minutes offline). A new direct Postgres client (a script, a Railway service, `psql`) must connect with `sslmode=require` or stricter, or it is refused; the HTTP APIs are unaffected. Today's direct clients: db-backup and `sync-jobber-poll`. The upgrade API takes `target_version: "17"` (the major), never the image name. Before the next upgrade, keep the full sorted grant list, not a hash. Record: [docs/audits/2026-12-02_postgres_upgrade_and_ssl.md](docs/audits/2026-12-02_postgres_upgrade_and_ssl.md).
  - **Prod** `wbasvhvvismukaqdnouk` — source of truth, Pro plan, RLS hardened. **The staff Lovable apps Visit Calendar, Admin Review, DERM Tracker, and the Client App (`clients.unclogme.app`, 2026-07-24) are Supabase-Auth-gated (Google + email/pw, `@ayache.com`/`@unclogme.com`-restricted, email-confirm enforced). ✅ **DERM Stamp Studio IS NOW AUTH-GATED TOO (changed 2026-07-30, supersedes the 2026-07-24 "it is PUBLIC" note).** It moved to **`stamp.unclogme.app`** (`studio.unclogme.app` redirects there) and serves the canonical Command Deck login. Verified live 2026-07-30 while signed in: "Sign out" in the header, and the bundle builds ONE client with `db:{schema:'derm'}` + `persistSession`/`autoRefreshToken` and carries `signInWithPassword`/`signInWithOAuth`. **⇒ Its reads run as `authenticated`, so an anon-key replay of its requests correctly returns `42501` — that is the revoke working, NOT a broken app.** `x-stamp-key` is NOT an access control. `derm._require_stamp_key()` does enforce it (a missing or wrong header raises `unauthorized`), but the expected value is a constant in the function body that also ships in the public Stamp bundle and in two committed migrations in the public `supabase` repo, so anyone who can call the RPCs can send it. The real gate on the 16 stamp write RPCs is the EXECUTE grant (`authenticated` + `service_role` only, anon false) plus Supabase Auth's server-side domain hook (`fn_restrict_signup_domains`: ayache.com / unclogme.com, anonymous sign-ins off). The header only stops a different app's client that doesn't send it. service_role and direct SQL bypass it. Never grant `anon` EXECUTE on these RPCs on the strength of the key. Verified 2026-10-05. A session hit exactly that on 2026-07-30 and read "anon is revoked yet the public app renders" as a contradiction; the premise had simply expired. ✅ **DONE, DO NOT RE-DO IT: `stamp.unclogme.app` is pinned in `audit.log_change`'s Origin CASE** (`2026-07-30_2030`, applied the same day). This paragraph used to carry a "pin the new host in the CASE" TODO; it was completed on 2026-07-30 and the instruction is retired here (2026-08-07) because a stale TODO sends a reader to do work that is already done. **Both patterns are kept**: `%studio.unclogme.app%` still matches 71 historical rows and a redirect can be undone. Worth keeping is *why it was urgent while nothing looked broken*: 16 rows were already arriving from the new origin and were labelled correctly ONLY because the Studio's single client sends `X-App-Source`, which ADR 016 makes a per-CLIENT override. Add a second Supabase client or drop that header and Studio writes would have started landing as `other:stamp.unclogme.app`, which is the per-client header dependency this file warns about below and the exact shape that cost Admin Review 232 mislabelled rows over 26 days.** **`visits` lifecycle is RPC-only as of Phase 3 (2026-07-11):** anon/authenticated can NO LONGER directly UPDATE `visit_status`/`completed_at`, nor EXECUTE the create/edit/delete/ripple/skip/unskip lifecycle RPCs (revoked in **both** `public.*` and `ops.*`); the Calendar drives lifecycle through the `set_visit_status` / `ops.set_visit_status` SECDEF wrappers (authenticated-only). **As of the 2026-07-12 anon-surface harden, anon is READ-ONLY on all business data** — it can no longer write any table/column or EXECUTE any write/exposure RPC (all revoked → authenticated + service_role). Since then `anon` lost table reads too, `customer.*` included: see "`anon` READS NOTHING TODAY" above. This also closed an owner-rights auto-updatable-view bypass of the Phase-3 visits lock (`v_visits_live`). Full model + negative-test matrix: [docs/security.md](docs/security.md#publicvisits--anonauthenticated-write-model-2026-07-09-159e1c6).
  - **Sandbox #1 `ubtlwpcyntelgbykdatn` — DELETED 2026-06-11.** Verified zero consumers (0 API requests/7d; every Lovable app runs on Prod or Lovable Cloud; review data migrated to Prod canonical 2026-06-08). `sandbox-refresh.yml` retired (schedule removed + disabled; file deleted 2026-10-07, timed-jobs move step 0); audit parity checks retired. Final backup of its unique tables: `..\backups\sandbox1_final_backup_2026-06-11.json` (parent folder, outside repo).
  - **HR Sandbox** `klgtrdwrasrlxbmfyvdh` (renamed from *Field Portal Sandbox*) — 🛑 **NO LONGER the HR app's backend.** The SHIPPED **HR App** (`hr.unclogme.app`, live 2026-09-01) reads **Prod `public.employees` DIRECTLY** (read-only, nine columns), NOT this sandbox; it needed no DB work (`authenticated` already held SELECT). This project keeps its legacy April-clone schema (data re-seeded 2026-06-11: full employees/vehicles/inspections + live subset visits) and the `frozen_leads` schema (Yannick's Miami-Dade prospecting data, the only Dade frozen-leads copy in Supabase) — don't touch either. 🛑 Since 2026-11-16 everything in `frozen_leads` except `v_active_clients` is OWNED by Yannick's own login `yannick_leads` (Trello #211; Fred: "Tables too, on the HR Sandbox"): he reads, writes and changes its structure, and no session writes to it as postgres (his triggers would run as postgres). Kill switch is TWO lines, `alter role yannick_leads nologin;` plus terminating his connections (the pooler keeps them open). PUBLIC lost CREATE on the sandbox's `public` schema the same day. His Claude chat reaches it over HTTPS through `leads_rpc.run` (SECURITY DEFINER on purpose: it blocks `set role service_role`; kill switch `revoke leads_caller from authenticator;`). All in [docs/hr-sandbox.md](docs/hr-sandbox.md) sections 6 and 6b. One-time-seed model, no periodic refresh; effectively idle for the HR app now.
  - ✅ **The Prod `hr` schema holds the HR App's write path and pay since 2026-10-18** (`2026-10-18_0320`, `_0400`): `hr.update_employee` (the only app write path to `public.employees`), `hr.pay_rates` and `hr.bonus_events` (insert-only, opted out of audit), the triggers `zz_hr_bonus_sync` on `public.visit_reviews` / `public.shift_reviews` (Admin Review's bonus decisions become HR history), cron `hr-bonus-sweep`, and the daily health check `hr-bonus-health` (`2026-10-18_1626`: drift, sweep repairs, a stopped sweep; never the $0 forms-issue shift). Since `2026-10-18_1410` Admin Review READS the company bonus amounts through `hr.get_bonus_amounts()` (any staff sign-in) and admins change them in the HR App through `hr.set_company_bonus` (from today or later, never backdated); there is no $10 / $25 constant left in any app. No `hr` table is granted to anon/authenticated/service_role; the apps call eight SECDEF functions. 🛑 **Since `2026-10-19_1200` bonuses are PER PERSON** (Fred: "Grecia can have a bonus of $15 and $30 ... Michael can have $10 and $20"): every ACTIVE person was seeded with their own rows from the company amount on 2026-01-01, `hr.fn_rate_on(person, bonus kind, day)` no longer falls back to the company row (a person with no amount of their own earns $0, and the health check lists them as `hr_bonus:no_amount:e<id>:<kind>`), admins change one person's amount through `hr.set_person_bonus` (today or later, $0 to $1,000, reason required), `hr.get_employee_record` returns `bonus_amounts` (today + the next change), `hr.get_pay_summary` gives office the two bonus amounts and never pay, Admin Review is to read `hr.get_person_bonus_amounts(ids)`, and `hr.set_company_bonus` now refuses in words (`blocker=company_bonus_retired`). Admin Review reads `hr.get_person_bonus_amounts` since the same day, and `hr.get_bonus_amounts` and `hr.set_company_bonus` were DROPPED by `2026-10-19_1240` (Fred: "yes remove them"; rollback beside it). Former INACTIVE crew were never given amounts and stay at $0 (Fred: "leave them at $0"). The company rows in `hr.pay_rates` stay as history; nothing pays from them. 🛑 Since `2026-10-19_1815` a pay amount may start on ANY date from 2020 (Fred) and a past date changes ONLY pending bonuses: an approved bonus is recorded once in `hr.bonus_events` and nothing recalculates it, so never add code that re-prices one on its own. Two deliberate, person-made exceptions: a custom visit amount (`2026-10-20_1935`) and, since `2026-10-21_0359`, `hr.set_person_bonus(..., p_update_approved => true)` (the HR App's "Also update approved bonuses since <date>" checkbox, Fred): `hr.fn_bonus_reprice_rows` is the ONE rule for which approved bonuses move (every date from the start date on since `2026-10-21_0511`; custom visit amounts and $0 forms-issue shifts left out; `hr.preview_person_bonus` counts them for the app), each moved bonus is a reversal plus a new grant carrying `reprice_rate_id` (filled_by `rate_change`), Activity counts them, and `log_hr_bonus_health` gives ONE net item per change touching an ended week (`repriced_paid_weeks`) instead of per-row late take-backs. Probe `scripts/checks/hr_app/probe_bonus_reprice.sql`. 🛑 **Since `2026-10-21_0511` a bonus amount set "since" a date REPLACES every later dated amount** (Fred: "make since replace later amounts too"): rows written by `hr.set_person_bonus` carry `hr.pay_rates.replaces_later`, and `hr.fn_rate_superseded(id, person, kind, from)` is the ONE rule (an older row stops counting once a newer replaces_later row starts on or before its date). Every reader of dated amounts must call it: `fn_rate_on`, `get_person_bonus_amounts` (Admin Review prices from those rows), the record's next change, the setter, the preview (`replaces`). A new reader of `hr.pay_rates` that skips it will price with replaced amounts. Hourly pay (`set_pay_rates`) does not set the flag. **All bonus rules on one page: [docs/reference/hr-bonus-rules.md](docs/reference/hr-bonus-rules.md).** Rate changes appear in the record's `activity` (operation `RATE`), not in `history`. New: `hr.fn_pending_bonus` (`get_pay_summary.pending_bonus`) and `hr.get_review_bonuses` (Admin Review: the Calendar crew `visit_team`, which is the crew HR pays, and recorded amounts). Since `2026-10-19_2130` each person has their own 7-day payroll week (`public.employees.payroll_week_start_day`, 0 Sunday .. 6 Saturday, default 5 = Friday; Fred: "A for all"): `hr.fn_payroll_week_start(date, start_day)` groups the record's history, `bonus_weeks`, `get_pay_summary.bonus_this_week` and the late take-back health item; the 1-argument form stays the company Friday week; admins change it through `hr.set_payroll_week` (Activity: "Payroll week: Fri to Thu -> Thu to Wed"). It never changes an amount. Admin Review's own payroll filter is untouched (it runs Friday noon to Friday noon and lists both Fridays: a separate task). 🛑 **Since `2026-10-19_2145` / `_2200` / `_2230` access is stored per app** (Fred: "go ahead with all recommended"; plan `Building Apps/HR App/docs/specs/2026-10-19-access-privileges-plan.md`): `hr.access_apps` (7 apps + 3 Yes/No switches, `mode` off / watch / on, changed only by migration), `hr.access_group_defaults` (Office, Field; Admin fixed at everything), `hr.access_overrides` (a person's own setting), all audited. The caller is `auth.uid()` -> a CONFIRMED sign-in -> exactly one active employee (`hr.fn_access_caller`, never the token's email claim); no request claims (timed jobs, SQL) and the server key get everything. Other functions call `hr.fn_require_app(app, level)`, which passes while the app's mode is not 'on'. Checked today: the HR App, Pay rates and bonus settings, See bonus amounts, and Approve site files (`public.fn_page_approver_ids()` now reads that switch; `app_config.page_approvers` was retired). Writers `hr.set_access` / `hr.set_group_access` (admins only, never their own row, the hr.access advisory lock FIRST, stale-version refusal, an HR App own setting never above the group, the last active admin who can sign in protected); only an admin changes a person's email or status (decision 10). Probes `scripts/checks/hr_app/probe_access.sql` (they sign in with REAL sign-in ids from auth.users; a made-up `sub` is refused by the new caller rule). **Since `2026-10-19_2300` admins manage sign-ins from the HR App** through edge fn `hr-sign-in` (verify_jwt pinned): it calls `hr.request_sign_in_action` AS THE CALLER (admin, never their own sign-in, never an admin's turn-off, no reset on a Google-only or turned-off sign-in, one reset per person per 15 minutes), then with the server key sends Supabase Auth's own reset email (to the account's own address; never `admin/generate_link`, which hands the link to the caller) or sets / clears a long `ban_duration` (never a delete), and records the result in `hr.sign_in_changes` (refusals too; opted out of audit, it is the record). A turned-off sign-in counts as no sign-in for the access check and the last-admin count. The email of a person with a sign-in is locked in `hr.update_employee`, and no email may be set to one that signs in; `webhook-samsara` no longer fills employee emails. Auth `rate_limit_email_sent` raised 2 -> 30 an hour (Fred, 2026-10-19). Decision 22 (`security_update_password_require_reauthentication`, the emailed code) was REPLACED 2026-10-27 (Fred, Trello JlxV47sS): it stays OFF; instead `security_update_password_require_current_password` is ON (a password change from a normal session must send the current password; a reset-link session and a sign-in with no password are exempt, read in Supabase Auth's source), the minimum length is 8, and the "Your UnclogMe password was updated" email is on (`docs/reference/auth-email-templates/password-changed.html`). Standing check `scripts/checks/auth_password_settings.mjs`; record `docs/reference/auth-settings-changes.md`. 🛑 **Since 2026-10-26 (`2026-10-26_1000` + hr-sign-in v9, `297f5a3`) it also sends an INVITE**: Supabase Auth's own `inviteUserByEmail` to the person's address, return page `hub.unclogme.app/reset-password/invite`, only while `public.app_config` `hr_invites_on` is `true` (ON since 2026-10-26 14:24 ET, after the live test; missing or anything else = OFF; the off line is in `docs/runbooks/access-undo.md`). Self sign-up is OFF since 14:21 ET the same day (D16, `disable_signup`): a sign-in is created only by an invite, and a first Google sign-in with no sign-in is refused. Measured live in that test: the invite counts as accepted at the CLICK (`confirmed_at` is set by `/verify`, before the password is saved), and the email that went out was Supabase's DEFAULT because its template fetch returned 502 (`auth-settings-changes.md`). 🛑 **Since `hr-sign-in` v10 (same day, Fred: "B, send it ourselves") the invite email is OURS** (design B, `hr-sign-in/invite-email.ts`, sent through Resend from noreply@unclogme.com; the link from `auth.admin.generateLink` type invite, which runs the sign-up rule and sets `invited_at`); the Auth invite template is no longer used by it. Invites wait 60 seconds per person, at most 5 in 24 hours, and an unaccepted invite's email can be changed (the old sign-in is turned off). **New hires (`2026-10-26_1700`, `_1730`, plan `Building Apps/HR App/docs/specs/2026-10-26-new-hires-plan.md`):** `hr.create_employee` is the HR App's Add person (admins; since `2026-10-29_1850` an email whose sign-in no person owns is refused `blocker=email_sign_in_unclaimed` until the admin confirms with `link_sign_in: true`, reply `linked_sign_in`); Jobber's API cannot create a user, change a user's status or set a pay rate, so `hr.jobber_users` mirrors Jobber's team every 15 minutes (edge fn `sync-jobber-users`, cron `sync-jobber-users`, `hr.sync_jobber_users`, watched as source `jobber_users`), links an ACTIVE person to the ONE unlinked Jobber user with the same email (`entity_source_links` match_method `email`), and `hr.fn_jobber_person` / `hr.get_jobber_people` / `log_access_health` (`access:jobber_*`) show what to do in Jobber. A first invite whose user Auth did not just create (`created_at` vs `invited_at`, both Auth's clock) is turned off and reported; `finish_sign_in_action` returns `ban` when the person went Inactive meanwhile and the invite is withdrawn. Plan: `Building Apps/HR App/docs/specs/2026-10-26-send-invite-implementation-plan.md`. The invite email (subject "Set Up Your UnclogMe Account", branded, 1 hour) is an Auth setting since 2026-10-26: `docs/reference/auth-settings-changes.md` (every Auth settings change is recorded there). **Since `2026-10-20_1400` / `_1430` / `_1500` access phase 2 (Admin Review) is in WATCH**: `hr.fn_check_app(app, level, what)` (VOLATILE: off passes, watch passes and logs to `hr.access_refusals`, on refuses), triggers `aa_access_admin_review` on visit_reviews / shift_reviews / photo_classifications / review_scope_inclusions, Admin Review's shared-table writes behind `public.review_set_visit_manholes` / `review_set_property_counts` / `review_add_visit_photo`, its 3 edge functions call `hr.check_app_action` as the caller (`_shared/access-check.ts`), the bonus readers follow See bonus amounts, and `log_hr_bonus_health` lists the watch log (issue `access_watch`). **Since `2026-10-20_1600` access phase 3 (Picture Planner) is in WATCH too**: its 6 changing `client.*` functions (`accept_intake_answers`, `approve_property_page`, `cancel_intake`, `get_intake_link`, `rotate_driver_link`, `submit_property_page`) call `hr.fn_check_app('picture_planner','edit',...)` right after their staff check, its 7 readers (`get_intake`, `get_intake_compare`, `get_page_builder`, `get_page_builder_forms`, `get_page_versions`, `get_property_activity`, `page_builder_list`) call `hr.fn_require_app('picture_planner','view')`, and `client.v_intake_submissions` hides its rows below View once on, through `hr.fn_app_open(app, level)` (since `2026-11-14_0213` the Client App at View opens it too: the Clients pages' Schedule survey dialog reads a site's waiting forms, pick BB) (STABLE SECDEF yes/no for views; granted to authenticated, service_role, pg_read_all_data, db_backup_reader). 🛑 A watch-mode log row is written only when the call SUCCEEDS: a call that fails afterwards rolls its own log row back (in a probe too), so test watch logging with calls that succeed. **Since `2026-10-20_1700` access phase 4 (DERM Tracker + Stamp Studio) is in WATCH**: DERM Tracker's 10 changing `public.*` functions call `hr.fn_check_app('derm_tracker','edit',...)` (`set_visit_derm_required_manual` only when `pg_trigger_depth() = 0`, because the filed-manifest trigger calls it for every writer), `derm.get_visit_report` needs View, and its four direct browser writes moved behind NEW `public.derm_link_visits` / `derm_unlink_visit` / `derm_delete_manifests` / `derm_set_manifest_photos` (SECURITY DEFINER, which widens nothing: authenticated holds those writes with unrestricted policies; revoke the table grants at switch-on). Stamp Studio's 11 changing `derm.*` functions call `hr.fn_check_app('stamp_studio','edit',...)` as their first statement, never a table trigger (a DERM Tracker filing creates Stamp cards by trigger). `hr.check_app_action` covers `record-manual-gdo-report`, `generate-derm-address-pdf` (Edit), `generate-derm-address-preview`, `derm-visit-report` (View); `send-derm-email` is listed but its function is edited after the D5 work. `get-derm-doc` stays unchecked (the Field Portal uses it). List views are not filtered yet (last phase). **Since `2026-10-21_0900` / `_0915` access phase 5 (Client App + Visit Calendar) is in WATCH**: new `hr.fn_check_any_app(apps[], level, what)` / `hr.fn_require_any_app(apps[], level)` (allowed with the level in ANY of the apps; an app still off passes) for actions two apps share: `cancel_intake` (Picture Planner or Client App; phase 3 had missed the Client App caller), `update_property_capacity` / `update_property_operational` (Client App or Picture Planner, whose `accept_intake_answers` calls them), `get_record_history` (View in either), and the edge actions `create_client` / `save_calendar_task` (Client App or Calendar). 14 Client App `client.*` writers and 14 Calendar `ops.*` / `public.*` writers check Edit; their automatic readers (`refresh_start_flags`, `request_drive_fill`, the contact refresh `refresh_client_contacts`, previews, drive days, grease and the clash check) need View only, so a viewer is never logged. `hr.check_app_action` now stores an app ARRAY per action; 14 edge functions call it (`save-client-contact` decides refresh vs save after reading the body). `public.zones` writes are checked by trigger `aa_access_zones`; the Calendar's last direct marker write moves behind NEW `ops.link_day_marker_dump_visit` (revoke the `dump_visit_id` column grant at switch-on). 🛑 Two edge deploys said "Deployed" and did not update (`save-client-job`, `parse-gdo-permit`): always read the body back with `scripts/probes/edge_deployed_body.js`. And the reverse: a function's `version` can move with NO deploy (measured 2026-10-30: every function gained up to 3 versions between 10-28 and 10-30, while `updated_at`, the body bytes and the needles stayed the same; hr-sign-in v12 to v15). A new `version` is not evidence of a deploy; `updated_at` and the body are. 🛑 **Since `2026-10-21_0145` / `_0215` (access phase 6 part 1) EVERY PostgREST request passes `public.fn_request_gate()`, a pre-request hook (`pgrst.db_pre_request` on the `authenticator` role).** Measured first: `authenticated` reads 65 tables AND 149 postgres-owned views that BYPASS RLS, so the plan's per-table policy change could not close the shared lists. The gate: anon and service_role pass; a signed-in request passes while `hr.fn_any_app_open()` is true (service_role / no claims, OR any top-level app is not 'on', OR View/Edit in an app that is on), else 403 42501 "You do not have access to any UnclogMe app. Ask Fred or Yannick to change it." (DETAIL `blocker=no_access app=any`); `/rpc/get_my_access` always passes so an app can still show its no-access card. ⇒ **Nobody is refused while any app is in watch; the gate engages by itself when the last app switches on.** It is SECURITY INVOKER on purpose (inside a definer body `current_user` is the owner and it passed everyone, caught by VERIFY). Rehearsal header `x-access-rehearsal`: `all-on` judges the request as if every app were on, `refuse-me` refuses the caller's own request (the live negative control); both can only make a request stricter. Every response carries `x-access-gate: pass` (CORS does not expose it to a browser; read it server-side). Not covered: Storage objects, Realtime, edge functions reading with the server key. **Kill switch, one statement:** `alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';` (rollback file `2026-10-21_rollback_hr_access_shared_read_gate.sql`). Proven live 2026-10-21: service 200 with the header, Field Portal (anon) loads, Fred's session 200 plain and all-on, `refuse-me` on `public.zones` and on `ops.v_calendar_visit` 403 with the sentence, `get_my_access` 200 with `refuse-me`. 🛑 **SWITCH-ON (Fred, 2026-10-21: "go ahead with all recommended"; plan `Building Apps/HR App/docs/specs/2026-10-21-access-switch-on-and-invite-plan.md`): apps go from watch to ON one at a time.** Stamp Studio ON 05:17 ET (`2026-10-21_0540`), Picture Planner ON 06:17 (`_0620`), Admin Review ON 07:17 (`_0720`), DERM Tracker ON 12:15 (`_0830`; its direct table grants and 7 policies removed 2026-10-22 ~11:40 ET by `_1000`, after real 200s on the new functions and no direct browser write since 10-20), Client App ON 16:24 (`_0930`), Visit Calendar ON 19:05 (`_1900`, day-marker grant `_1920`). 🛑 **The read gate is LIVE since 19:10 (`_1910`): every app is on, so a signed-in person with View in no app is refused every PostgREST request.** 🛑 **Storage gate LIVE since 2026-10-22 ~10:58 ET (`_1915`): restrictive policy `storage_access_gate` = `(select hr.fn_storage_open())` on every command for `authenticated`. Keep the sub-select: as a bare call it ran once per file and a staff count of the 33,146 visit photos hit the 8 s timeout.** Storage requests are logged in `storage_logs`, not `edge_logs`. Day record: `Building Apps/HR App/docs/_archive/specs/2026-10-21-access-switch-on-log.md`. Who has what is set in the HR App; the watch log is not a gate (Fred: "Yannick can decide"). Each switch-on closes its app's side doors in the same migration: Stamp (`file_manifest_and_link`, `set_row_reviewed`, `fn_resolve_generated_sheet_for_ticket` closed to authenticated), Planner (`update_property_capacity` / `_operational` need Client App Edit when called directly and Picture Planner Edit only through `accept_intake_answers`, which sets the transaction-local marker `unclogme.intake_accept`; nothing else may set it), Admin Review (`soft_delete_photo_link` checked, `set_visit_manholes` closed), DERM (`fn_requeue_derm_portal` closed), Client App (`get_property_activity` accepts View in either app), Calendar (`skip_visit` x2 closed). Shipped the same morning: `send-derm-email` checks `preview_derm_email` (View) / `send_derm_email` (Edit) for a person, never for the city sweep (v68); print (`generate_derm_address_preview`) needs Edit; `generate-fog-manifest` is server key only; DERM refusals carry the sentence in `error`; `save-client-job` checks `create_service_call_job` (Client App or Calendar Edit) for the automatic Service Call job and `save_client_job` for everything else; `hr.set_group_access` refuses taking an app that is on from the whole office in one save (`blocker=office_app_to_none`, D9); five tables lost their direct write grants and policies (`2026-10-21_0650`: dump_sites, the June backfill snapshot, visit_locations, visit_assignments, derm_manifest_number_proposals). Tools: `scripts/checks/access-switch-on.mjs <app> [--as-is|--all-on]` (walks the live bundle, including calls through wrapper helpers like the Client App's `Ct("name", {...})`, and probes every called function as Fred, Diego, jon.v and Aaron with View / None inside one rolled-back transaction, plus Aaron with View / None in every partner app of a shared check, which judges the shared calls; a plain `select f(...)`, never `count(*)` around it, which skips STABLE functions), `scripts/checks/access-watch.mjs [hours]` (staff 403s, refused edge checks, writes per app). Undo: `docs/runbooks/access-undo.md` (paste into the dashboard SQL editor). Since `2026-10-20_1230` setting an employee INACTIVE bans their sign-in (trigger `zz_hr_status_sign_in`; back to Active lifts only that automatic block). **Since `2026-10-20_0100` a person has a photo and the Security tab lists devices**: `public.employees.photo_path` in the PRIVATE bucket `employee-photos` (set or cleared only through `hr.set_employee_photo`; Edit in the HR App, or the person themselves, `hr.fn_can_set_photo`, which is also the bucket's upload rule; files are never updated or deleted by the app), and `hr.get_sign_in_devices` / `hr.sign_out_devices` (own page, or an admin) read and delete `auth.sessions` of the person's one confirmed sign-in, recorded as `sign_out` in `hr.sign_in_changes`; an already-issued access token works up to an hour after a sign out. Slack photos for Fred, Yannick, Diego and Serena were imported once (our Slack bot has no `users:read`). Since `2026-10-19_0215` `hr.get_employee_record`'s history lines carry separate fields (client code and name, ET dates, payroll week, `counts_in_total`) and the full Admin Review address from `hr.fn_admin_review_url` (owner only); `link` and `detail` stay unchanged until the HR App's new table ships. 🛑 **Since `2026-10-20_1935` (Trello bZvoo91Z) a visit bonus can have a CUSTOM amount per person, and approving one needs every photo sorted.** Fred: "put the bonus on the Admin Review App to be able to be changed manually ... all the pictures there has to be sorted and Approved before the drivers get the bonus from now on". `hr.visit_bonus_overrides` (append-only; newest row per visit and person wins; amount NULL = back to the normal amount; who / when / optional why) is written only by `hr.set_visit_bonus(visit, employee, amount, reason)` (the `set_person_bonus` people plus Edit in Admin Review; the person must be on the Calendar crew) and read through `hr.fn_visit_rate_on` (owner only), which the sync, `fn_pending_bonus` and the record's pending rows use. A change after the bonus was recorded takes it back and records it again (`hr.bonus_events.override_id`); this is the ONE re-price there is, and only for a change to THAT visit's custom amount (the 2026-10-19_1815 rule for normal amounts is unchanged). The person's `activity` lists each change (RATE, app Admin Review). `hr.get_review_bonuses` returns `custom` per visit and `can_set_amounts`. Trigger `ab_bonus_needs_sorted_photos` (BEFORE INSERT OR UPDATE on `public.visit_reviews`) refuses moving `bonus_status` TO approved while `v_visit_photo_counts` shows a photo not sorted (an upsert fires the INSERT trigger first, so it reads the stored row); an already approved bonus stays and saves again. Since `2026-10-21_0337` a custom amount on a TEST client visit (`fn_is_non_customer`) stays out of the person's Activity, so 112-YA is the place to smoke test it (Fred: "can't they be changed or smoke tested?"; steps in Admin Review `docs/07-smoke-tests.md`). Probe `scripts/checks/hr_app/probe_visit_bonus_custom.sql`. 🛑 **Since `2026-10-21_1250` a SHIFT bonus can have a custom amount per person too** (Fred: "same with the custom bonus for the Visit Bonus ... let's do it for the Shift bonus"): `hr.shift_bonus_overrides` (append-only, keyed (employee_id, shift_date) like `shift_reviews`), written only by `hr.set_shift_bonus(person, date, amount, reason)` (same people; the shift must have a form), read through `hr.fn_shift_rate_on`; `bonus_events.shift_override_id`; `get_review_bonuses.shifts_custom` ("<employee_id>|<YYYY-MM-DD>"); Activity "Shift bonus, <date>"; the HR checkbox leaves a custom shift alone. 🛑 **Since `2026-10-21_1553` (Trello ZEYkT63t) which PRE and POST make one shift is `public.v_inspection_shifts`** (a night shift's PRE is filed one evening and its POST the next morning, so `inspections.shift_date` differs; never group by it): a POST closes the person's latest PRE within 24 hours, the shift is dated by its PRE, a lone POST before noon ET goes to the night before. All hr shift functions read it, and an APPROVED shift is paid even with a form missing or reporting an issue (Fred's picks; Admin Review asks first when a form is missing); only a shift with no form records $0. Michael's two orphan denials (Oct 3, Oct 20) were removed (audited) and his Oct 5 re-recorded at $25. Probe `probe_shift_pairing.sql`. Probe `probe_shift_bonus_custom.sql`. 🛑 **Since `2026-10-22_1940` / `_2000` (Trello KqGyoiKQ; Fred: "for the hours worked from each of them we can use the Jobber timesheet") HOURS WORKED come from Jobber's time sheet**: `hr.time_entries` (one row per Jobber entry, Jobber id in `entity_source_links` kind `time_entry`; no duration column, `ended_at` NULL = still clocked in, `timer_target` NULL = a clock-in, because Jobber files VISIT timers under GENERAL too; `removed_at` = Jobber no longer has it), written ONLY by `hr.sync_time_entries` (service_role) from edge fn `sync-jobber-timesheets` (crons `jobber-timesheets-sync` 10,40 and `jobber-timesheets-window` 08:20 UTC, 35 days, which marks removals and refuses an empty or mass-removal answer; both watched by `log_jobber_sync_health`). `hr.fn_hours_worked(person, from, to)` is the ONE rule (owner only): a day with a clocked shift = Jobber's total; else a complete PRE + POST pair = POST - PRE (Fred: "Fall back to his shift forms", for Mark); else the entries as they are; flags (`no_work_behind`, `high_hours`, `still_clocked_in`, `half_shift`, `no_shift_clocked_in`) never change the count; every entry counts, approved or not; pay = hours x `fn_rate_on(person, 'hourly', day)`. `get_employee_record.hours` (26 weeks) and `get_pay_summary.hours_this_week` / `hourly_pay_this_week` carry it; since `2026-10-22_2100` (Fred: "both") the hours also reach "See bonus amounts", the rate and pay only `v_pay`. Since `2026-10-22_2230` each day also carries `day_start` / `day_end` (the shift forms' PRE / POST on a shift-forms day); the HR App's Hours worked card shows them. Standing check `scripts/checks/hr_app/timesheets_vs_jobber.mjs [days]` (our copy = a fresh Jobber read per person per ET day). Never re-implement the day rule in an app. ⚠ The HR probes pick their office fixture live (an active office person with no access settings of their own): Serena (42) got Pay rates and bonus settings on 2026-10-21 and 19 checks failed for that alone. Since 2026-10-26 each probe also PINS its premise inside its own rolled-back run (the office fixture gets `hr_pay = no`; `probe_access` sets the Office defaults `hr_pay` and `pp_approve` to `no`), because Fred set both Office defaults to yes on 2026-10-23 and 27 checks failed for that; and a probe's own expectation must apply the same exclusions as the rule it checks (a real custom visit amount, a reviewed shift that is a real shift). Read `docs/schema.md` (employees, hr schema) before touching any of it. 🛑 Until 2026-12-02 every new `hr` function was EXECUTE-able by PUBLIC by default (no function default ACL for `hr`), so `_0320` / `_0400` revoke by name; since H1 (`2026-12-02_2215`) a new one is callable by its owner only, so grant EXECUTE by name to the role that calls it.
  - 🛑 **`public.employees.access_level` is now LOAD-BEARING (`2026-08-31_1330`; enforced since `2026-10-18_0320` by `hr.fn_require_level`: admin + office edit records, admin alone sees pay; the caller is the ONE active employee whose email is the JWT email, so `employees.email` is load-bearing too and unique since that migration).** It gates the HR App (admin + office), is CHECK-pinned (`employees_access_level_chk`) to `admin | office | field` or NULL — the old `dev` value was **RETIRED** (now rejected `23514`) and `admin` added — NULL is **fail-safe**, and it is **no longer derived from Jobber** (the `populate.js` writer changed `dev`→`admin`). Live: office 11 / field 8 / admin 2. See `docs/schema.md`.
  - **Client App Mirror `mjxjhwxktedrrnochwli` — DELETED 2026-08-10** (Fred's instruction). It was the hourly full-snapshot mirror of Prod's client domain (19 tables) for the Client App build phase; the app was repointed to Prod 2026-07-24 and the live bundle carries only the Prod ref, so it had no consumer for 17 days. Verified before deleting: **0** ids in the mirror absent from Prod (clients/properties/client_contacts/jobs/gdos), 0 auth users, 0 storage objects, so nothing needed backing up. Its refresh workflow had failed **154 consecutive runs** while `mirror_meta.last_refresh_at` kept advancing, leaving ~3,600 phantom rows (`visit_team` 1,453 vs 131, `visit_locations` 2,501 vs 182) that the circuit breaker refused to delete. Workflow removed in `7f0ac2f` before deletion. Final metadata snapshot: `..\backups\client_app_mirror_final_2026-08-10.json`. Full record: [docs/reference/client-app-mirror.md](docs/reference/client-app-mirror.md).
- **Docs snapshot:** 2026-07-08. Visit-gen was cut over from Airtable 2026-05-13. **DERM: the DERM Tracker app writes `derm_manifests` directly; the Airtable handler was finally severed in code 2026-07-21** (the 2026-06-26 "verified" note was wrong, see the project summary above). **ZERO Airtable → Supabase automations remain**, and Airtable is fully retired (Fred, 2026-07-24). Shift inspections come from the Fillout (Zite) forms straight into the DB through `fillout-inspection` (Fred, 2026-10-05; see the project summary above).

---

## ⚠ Grants, views and functions — the asymmetry that has bitten three times

**TABLES LAUNDER THROUGH AN OWNER-RIGHTS VIEW. FUNCTIONS DO NOT.**

A view owned by `postgres` with `reloptions = NULL` (i.e. **not** `security_invoker`) runs with the
OWNER's privileges, so a low-privilege caller can read base tables it holds no grant on. That is the
whole basis of the schema-per-app pattern — `customer.*`, `client.*`, `ops.*` all work this way.

**But a SECURITY INVOKER *function* called from inside that same view still executes with the
CALLER's privileges** and raises `42501` if the caller lacks SELECT on what the function touches.
The view laundering the table grant makes it look safe right up until the function fires. Three hits:

| Date | Object | What would have broken |
|---|---|---|
| 2026-07-28h | `fn_resolve_gdo_id` granted to `service_role` only | Visit Calendar 42501 for **every** staff user — caught by a rolled-back probe, not by reading the view |
| 2026-07-28t | `fn_visit_is_gdo_reporting` (INVOKER) inside `customer.gdo_reports` | Field Portal's GDO Permits section, customer-facing, on the `public` anon revoke |
| ongoing | any anon/authenticated-EXECUTE function that reads a table | the next one |

**Rules:**
- Before revoking a grant, test **every** view/RPC the affected role uses — not a sample. The Field
  Portal check passed clean on 4 of 9 views; only the full 9-view sweep found the break. **A passing
  partial check is not a passing check.**
- A helper called from an anon-reachable owner-rights view should be `SECURITY DEFINER` with a
  **pinned `search_path`** (pinning is the actual hardening; SECDEF without it is the footgun).
- Auditing "who can reach this data" means auditing function EXECUTE separately from table grants.
  `REVOKE ... ON ALL TABLES` does nothing to `EXECUTE`.
- Supabase's `ALTER DEFAULT PRIVILEGES` hands out grants nobody wrote: new tables in an exposed
  schema come out anon-readable, new `public` functions come out `authenticated`-EXECUTABLE. Check
  every new object, and revoke explicitly. (`derm.address_sheet_clients` and a SECDEF wrapper both
  needed this on 2026-07-28.)
  - 🛑 **Since 2026-12-02 (H1, `2026-12-02_2215`) a NEW function made by postgres is NOT callable by PUBLIC.** In
    `public` it comes out EXECUTE for postgres, authenticated and service_role only (no anon); in every OTHER schema
    (ops, derm, client, hr, customer, ...) for its owner only. ⇒ **A migration that adds a function an app, an edge
    function or a view's caller runs must `GRANT EXECUTE ... TO <role>` by name** (authenticated, service_role, and
    anon only on purpose, e.g. a Field Portal reader), or the caller gets 42501. Trigger functions need no grant.
    Existing functions kept their grants (87 in the app schemas still have PUBLIC EXECUTE, all known). Standing check
    `scripts/checks/default_function_execute_not_public.sql`.
  - 🛑 **IT HAPPENED AGAIN ON 2026-08-07, TO SOMEONE WHO HAD READ THIS BULLET THAT MORNING**, so
    the rule as written is not enough and here is the missing half. `public.job_frequency_changes`
    shipped with `authenticated` holding **SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES and
    TRIGGER**, RLS off, no policies: a signed-in staff browser could edit, delete or truncate a
    compliance history table through PostgREST. The migration's own header asserted the opposite
    ("`authenticated` holds nothing"), and its GRANT statements were all correct. `CREATE TABLE` had
    already handed out everything **before** they ran, and a GRANT cannot remove what it did not
    create. Fixed by `2026-08-07_1420`.
  - ⇒ **A migration that verifies its own GRANT statements passes while the table stays wide open.**
    The pre-apply probe tested the constraints, the audit trigger and the grants that were WRITTEN.
    It never asked what else was there. **Read `relacl` AFTER the fact and compare it against the
    INTENDED set**, in the migration itself, with a sibling table as the control:
    ```sql
    select c.relacl from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname = '<new_table>';
    -- must equal the sibling's, and has_table_privilege('authenticated', ..., 'SELECT') must be false
    ```
  - ✅ **SINCE 2026-10-28 EVERY NEW TABLE IN `public`/`derm`/`ops`/`client`/`customer`/`hr` COMES OUT WITH RLS ON**
    (event trigger `rls_auto_enable`, `2026-10-28_1804`, Trello FFSF71BI; Fred: "Turn it on automatically"; all 152
    existing tables there have RLS on). So the default grants above still land, but a signed-in browser reads
    **0 rows** from a new table until a policy exists. ⇒ A table an app reads DIRECTLY needs its policy in the same
    migration (`derm.page_slots_staff_read` is the pattern: SELECT to authenticated USING (true); the access gate
    `fn_request_gate` runs first). Views and SECDEF functions owned by `postgres` are unaffected (BYPASSRLS). Supabase's
    weekly advisor email (`rls_disabled_in_public`) is the outside alarm; `scripts/checks/rls_on_app_tables.sql` is
    ours. A new exposed schema must be added to `public.rls_auto_enable()` AND that check.
  - 🛑 **AND A PROBE OVER THE MANAGEMENT API CANNOT SEE THIS AT ALL.** That transport runs as
    `postgres`, which is the table OWNER and holds `rolbypassrls`, and **an owner bypasses the GRANT
    system entirely**. So "a valid row inserts cleanly" is true no matter what the ACL says, and
    every permission probe written that way is measuring nothing. `SET LOCAL ROLE authenticated`
    (and `anon`) before asserting anything grant-shaped, or use `has_table_privilege(<role>, ...)`
    which does not depend on who is asking.

### 🛑 A TOKEN'S CLAIMS ARE ONLY TRUE BEHIND `verify_jwt = true` (2026-09-27)

A function with `verify_jwt = false` receives the token exactly as the caller sent it. Decoding its
payload (`JSON.parse(atob(tok.split('.')[1]))`) proves NOTHING: anyone can write
`{"role":"service_role"}` and sign it with garbage. `get-derm-doc` did exactly that from 2026-07-29 to
2026-09-27 to recognise service_role on its raw-sheet gate, and a hand-made token got the raw DERM
address sheet (measured: HTTP 200 and a signed URL). Fixed in v26.

- In a `verify_jwt = false` function: recognise service_role only by an EXACT match with the function's
  own key, and a user only through `auth.getUser(token)` (the auth server checks the signature).
- `bearerRole()`-style decoding is fine ONLY with `verify_jwt = true`, which makes the gateway verify
  the signature first. Pin it in `config.toml` next to the function and never deploy those functions
  with `--no-verify-jwt`.
- Checked LIVE the same day (Management API, not config.toml): every other function that decodes a
  role claim runs with `verify_jwt = true`. Re-check when adding one.
- The three DERM generators (`generate-derm-address-preview`, `generate-fog-manifest`,
  `generate-derm-address-pdf`) now take service_role or a signed-in staff email, gateway pinned on.
  ⚠ Their role decode never saw the server key (`sb_secret_`, not a JWT), so from the legacy-key switch-off on
  2026-10-27 until 2026-11-17 all three answered it 401, and `generate-fog-manifest` (server only) refused everyone.
  Each gate now starts with `isSecretKeyCaller(req)`; a new decode-the-role gate needs the same line.
- 🛑 **The edge access check sends a server key (`sb_secret_...`) as the apikey AND the bearer (2026-11-17).**
  `_shared/access-check.ts` (26 functions on 2026-12-06) used to send the anon apikey with it, PostgREST refused the non-JWT
  (`PGRST301`), and every server-key caller got "Access could not be checked" (503). Now the gateway verifies the key
  and `hr.check_app_action` runs as service_role. Never skip the check on a prefix or a claim instead.
  [docs/security.md](docs/security.md) "Edge functions: the access check and the server key"; standing check
  `scripts/checks/edge_access_check_server_key.mjs`.

### ⚠ A SECDEF function BYPASSES RLS — so wrapping a write in one can silently WIDEN it (2026-08-05)

**`postgres` has `rolbypassrls = true`** (measured; it is not a superuser, but it holds the attribute).
RLS is **enabled AND FORCED** on `public.visits` and `public.manifest_visits`. So moving a statement
the app runs as `authenticated` into a `SECURITY DEFINER` function owned by `postgres` **removes every
policy that was constraining it** — the caller gains reach they never had, and nothing errors.

This is the same privilege-laundering shape as the view/function asymmetry above, one level up: the
table grant is not the control, the *policy* is, and SECDEF drops the policy silently.

**⇒ Before wrapping any write in SECDEF, check the caller's POLICIES, not just their grants**, and probe
`SET LOCAL ROLE authenticated` both ways (direct statement vs through the function) to prove the
reachable set is unchanged. Two traps that make reading the catalogue give the wrong answer:

- **🛑 PERMISSIVE POLICIES `OR` TOGETHER, so a narrow one can be DEAD while looking like the control.**
  `visits_authenticated_update_derm_required USING (visit_status = 'completed')` reads like the guard on
  who may write that compliance column. It restricts **nothing**: `visits_app_update_authn
  USING (deleted_at IS NULL)` is OR'd alongside it and swallows it whole. Measured — `authenticated`
  updates `derm_required` on a **scheduled** visit fine (1 row). **Never quote one policy as the limit;
  enumerate every permissive policy for that role+command and OR them in your head.**
- **🛑 POLICY NAMES LIE ABOUT WHICH ROLE THEY TARGET.** Every policy on `public.manifest_visits` is named
  `anon_*` (`anon_delete_manifest_visits_authn`, `anon_insert_…`, `Allow anon read on …`) and **every one
  has `polroles = {authenticated}`**. A sweep answering "what can anon do" from policy names reports the
  opposite of the truth. **Read `polroles`, never the name.**

Worked example, and why it did NOT block the change: folding the `manifest_visits` unlink into
`set_visits_derm_required_manual` was safe **because it was measured** — `authenticated` already held both
the DELETE grant and an unrestricted DELETE policy, so the function laundered nothing. Had that policy
been anon-only, the same code would have handed every staff user a delete they did not have.
(`2026-08-05_0508_derm_manual_lock_bulk_rpc.sql`.)

### ⚠ Verifying a TRIGGER GUARD: both baselines, a changing value, and the old body as control (2026-08-05)

Three lessons from one defect, all cheap, all learned the expensive way. **This lives here and not only
in a memory folder because the repo is what every reader of this file is guaranteed to load.**

- **🛑 A guard predicated on `OLD.<col>` CAN ONLY FIRE FROM ONE BASELINE. Test both.**
  `fn_lock_manual_derm_required`'s revert leg needs `OLD.derm_required_locked IS TRUE`. I verified
  `set_visit_derm_required_manual` against the right variable (a non-derm origin) but from an
  **unlocked** baseline, where that branch is unreachable. The test passed and proved nothing.
  164 rows were locked, so the baseline I skipped was the COMMON one, and the RPC turned out to honour
  requests only from the DERM origin — the exact dependency it existed to remove.
- **🛑 IT IS ALSO VALUE-DEPENDENT.** Requesting `false` on a row already `false` PASSED even on the
  broken body, because `NEW.… IS DISTINCT FROM OLD.…` never fired. So picking the right baseline and a
  no-op value still misses. Enumerate **combinations** (baseline value × baseline flag × requested
  value × origin), not one cell per variable.
- **✅ KEEP THE OLD BODY AS A POSITIVE CONTROL.** A matrix reporting 0 failures is an untested
  instrument. Re-create the previous implementation under a temp name, run the identical assertions,
  and confirm it FAILS. Mine went 24/24 on the new body and 4-pass/2-fail on the old; the second number
  is what made the first mean anything. Drop the temp object and verify it is gone.
- **🛑 TRIGGER FIRING ORDER IS ALPHABETICAL, AND IT IS LOAD-BEARING FOR ANY OBSERVER.**
  `trg_aa_derm_required_shadow` must sort BEFORE `trg_derm_required_lock`, or it would inspect
  `NEW.derm_required` *after* the revert, match nothing, and **log zero forever while looking healthy.**
  Renaming such a trigger is a breaking change. (`2026-08-05_0556`.)

### 🛑 `CREATE OR REPLACE`: COPY THE WHOLE BODY, NEVER RETYPE IT (2026-08-06)

`CREATE OR REPLACE FUNCTION` takes the **entire** body. So "I changed one clause" and "I rewrote the
function from memory" produce migrations that look identical, and **everything you fail to reproduce is
silently deleted**. The header will then honestly describe the change you *intended*, which is why this
class of defect survives review: the file reads correctly and the object does not match it.

**What it cost on live Prod.** `2026-08-06_1316` replaced `derm.fn_resolve_generated_sheet_for_ticket`.
Its header said the anti-AI auto-complete clause was the only change and that the rest was restated in
full *"not because any of it moved."* The body had been retyped rather than copied, and it lost:

| what the retype dropped | consequence |
|---|---|
| candidate selection became `select s.sheet_id … having count(*) = 1` with **no GROUP BY** | `42803` at runtime. The resolver **RAISED for every unresolved ticket for ~3.5 hours** (13:16 to 16:55) instead of returning null. |
| the `derm_manifests.derm_address_no` write | resolved tickets stopped recording which sheet number they landed on |
| `deleted_at is null` on `address_sheets`, in both the already-resolved lookup and candidacy | a soft-deleted sheet could be resolved onto |
| `on conflict (sheet_id, manifest_id) do update set slot` flipped to `do nothing` | a corrected slot stopped being applied |
| the sheet-number gate inside CANDIDATE SELECTION | kept only at placement, so a wrong candidate could be chosen |
| `and s.o_y_pct is not null` on placement, and the not-completed upsert guard | placement and completion guards gone |
| `min(m.service_date)` became `max(m.dump_ticket_date)` | causality moved from "when the work happened" to the dump date, which is not the same question |

Corrected forward (not rewritten, per the audit-trail rule) in
[`docs/migrations/2026-08-06_1655_stamp_row_confirmed_placement.sql`](docs/migrations/2026-08-06_1655_stamp_row_confirmed_placement.sql).
**Its PART 0 is the primary record: read that file, do not re-derive this list.** Re-deriving from
memory is the exact failure being documented here.

**Procedure, every time:**
1. **Copy the previous body. Do not retype it.**
   `awk '/^CREATE OR REPLACE FUNCTION <name>/,/^\$function\$;/' docs/migrations/<previous>.sql`
   and edit THAT copy. Editing the live `pg_get_functiondef` output is equally good and is what
   `2026-07-30_2030` did: anchor asserted to match exactly once, every other byte unchanged.
2. **Diff old against new** and confirm every removed line was meant to go.
3. **EXERCISE the new body** in a rolled-back probe. PL/pgSQL is **not parsed at creation time**, so
   "the migration applied" says nothing about whether the function runs. A `42803` sails straight
   through `CREATE OR REPLACE` and only fires on the first real call.
4. **"Nothing else moved" is a CLAIM, not a note.** Prove it with the diff, or delete the sentence.

### 🛑 DDL ON A VIEW AN APP READS LOCKS OUT ITS READERS UNTIL COMMIT, SO KEEP THAT TRANSACTION SHORT (2026-09-30)

`CREATE OR REPLACE VIEW`, `DROP` and most `ALTER TABLE` forms take ACCESS EXCLUSIVE, which queues
**every** reader of the object until the transaction ends, and PostgREST reads give up at the 8 s
`statement_timeout` (HTTP 500 in the app). This is the ONLY thing measured to block app reads in the
2026-09-24..30 logs: `2026-09-24_1615_derm_visits_grey_water_pumping_own_lines_first` ran
`CREATE OR REPLACE VIEW derm.visits` and then a ~27 s `DO $verify$` in the same transaction. The DERM
Tracker's reads waited, and 4 failed. A rolled-back dry run holds the lock just as long.
**Do:** put the DDL and only cheap checks in the transaction, and run heavy VERIFY blocks (full-view
scans, per-row comparisons) BEFORE it against a copy, or AFTER the commit as a read-only check with a
forward fix ready. Or apply outside ET business hours.
⚠ **Since 2026-10-05 a backup dump runs every 2 hours at HH:17 UTC (even hours)** (`services/db-backup/`) and holds
ACCESS SHARE on every business table and view until it ends, so DDL on one of them waits behind it and app reads queue
behind the DDL. Start such a migration with `SET LOCAL lock_timeout = '3s'` and retry if it times out.
**And the reverse, when an app is "slow":** a Stamp Studio completion or blackout sweep does NOT block
readers (only row locks; proven 2026-09-30 with a rolled-back probe and live sampling). Before blaming
the DB, split the time. `origin_time - x_envoy_upstream_service_time` in `edge_logs` is time spent in
front of the database. On 2026-09-30 that gap was 29 to 56 s while the DB took 22 to 29 ms (Supabase
incident `w91bvbjhqf0f`). Full method, queries and the new logs API syntax:
[`docs/audits/2026-09-30_complete_blackout_read_stall_audit.md`](docs/audits/2026-09-30_complete_blackout_read_stall_audit.md).

### 🛑 BEFORE CHANGING OR DROPPING A FUNCTION, VIEW OR TABLE: ASK WHO USES IT (2026-12-10, Trello #276)

`node --env-file=.env scripts/who-uses.mjs <schema.name> [more]`, or `--migration <file.sql>` for everything a migration
touches. Read only, about 40 s. It reads the LIVE apps, the database, our server code and 7 days of real calls at that moment,
and names who feels the change without naming the object (an app behind a view behind a helper).
- "maybe" = the code does not say which schema (45 names live in more than one). Treat it as yes.
- "Nobody found" is not "safe to drop", and a ⚠ INCOMPLETE line means ask again. It does not see columns: next section.
- A new app goes in `APPS` of `scripts/checks/app-rpc-contract.js`, or both scripts are blind to it.
- Check: `scripts/checks/who_uses.mjs [days]`. Why a command and not a page: [docs/reference/who-uses.md](docs/reference/who-uses.md).

### 🛑 "WHO READS THIS COLUMN?" — A WHOLE-ROW RPC READS IT WITHOUT NAMING IT (2026-08-10)

Before dropping or renaming a column, the two obvious sweeps are a regex over `pg_proc.prosrc` and a
`pg_depend` walk. **Both return a confident ZERO for a function shaped like this**, which is the
standard Client App RPC shape in this repo:

```sql
declare v_row public.properties;                 -- a %ROWTYPE local
insert into public.properties (...) returning * into v_row;
return to_jsonb(v_row);                          -- emits every column, names none
```

Measured on `client.create_property` (2026-08-10): the body contains the string `access` **zero**
times, `pg_depend` holds **0** `pg_proc` rows against `public.properties`, and `to_jsonb(v_row)`
returns **27 keys, 5 of them `access*`**. A regex sweep found 1 of the 2 real function consumers.

⇒ **Dropping a column silently changes the JSON an app receives, with no error at either end.**
So enumerate whole-row returns separately: grep for `returning * into`, `%ROWTYPE`,
`to_jsonb(v_row)` and `select * from`, and treat every hit as a consumer of **every** column.
The same applies to `select("*")` on the app side and to any full-table mirror job.

⚠ **And a string match is not a measurement.** My check of this very finding matched
`'%v_row public.properties%'` with one space; the declaration uses five, so the probe returned
`false` and briefly looked like a refutation of a correct finding. **Read `pg_get_functiondef` and
look at it** rather than asking a `LIKE` whether something is there. Compare the §5 regex-transport
trap in the root `CLAUDE.md`: same failure class, different layer.

### 🛑 STRUCTURE TELLS YOU WHAT A THING DOES, NEVER WHAT IT IS FOR — ask Fred (2026-08-05)

**Fred:** *"don't drop the derm_required filter from work_orders, because we only show derms required
jobs to the work orders."* `customer.work_orders` is the client's **DERM compliance surface by design**,
not a service history; a non-DERM job is CORRECTLY absent. There was nothing to remediate.

Both Supabase sessions recommended widening it. **Every number was right** (367 completed visits
excluded by `COALESCE(derm_required,true)=true`; 39 scheduled queued to be excluded; ~20/week, which is
simply the normal rate of non-pumping work completing). The reasoning was: `customer.scheduled_visits`
applies no DERM filter while `customer.work_orders` does, *therefore* the filter is unintentional.
**That does not follow — two views can simply have different jobs.**

- ✅ **THE DERM TRACKER'S OWN REPORT READS `derm.get_visit_report(bigint)` (2026-09-24, `2026-09-24_1347`).**
  Staff JWT or service_role only (body gate + grants; anon gets 42501 through PostgREST). It returns
  `customer.get_work_order_internal(public_id)` plus the visit's own `client` (by id, never by slug) and
  `derm_required`, NULL for a missing, deleted or not-completed visit. Edge fn `derm-visit-report` reads it
  and hands it to the pdf-service (`/generate/derm-visit-report`), which answers the DERM page's one RPC
  call with it. So the twin below is load-bearing for the DERM report too.
- ✅ **A STAFF-ONLY TWIN EXISTS, AND IT DOES NOT CHANGE THAT RULE (2026-09-24).**
  `customer.work_orders_all` + `customer.get_work_order_internal(text)` are the same objects without the
  derm_required predicate, **service_role only**. Their one reader is `derm.get_visit_report` (bullet
  above). The pdf-service `work_order_override` path they were first built for (edge fn
  `derm-visit-report`, non-DERM visits) ran for a few hours on 2026-09-24 and was removed in pdf-service 0.8.0 that evening. Copied from the live
  definitions, md5-pinned: if the originals change, rebuild the twin
  (`docs/migrations/2026-09-24_1150_customer_work_order_internal.sql`). Never grant either to anon or
  authenticated.
- **Warning signs you are deducing intent:** "X has no such filter, therefore Y's is accidental";
  "no comment explains it"; "this looks like a service history". Measure freely; **recommend only with
  a source.** Asking costs one question.
- **⚠ CORRELATED BLINDNESS — the reason cross-checking did not save us.** Both sessions reached the
  same wrong conclusion independently and then each verified the *asymmetry*, which felt like
  corroboration but was two parties re-measuring the half never in doubt. One session ran 5 probes with
  5 adversarial refuters and got zero refutations; **all ten agents were pointed at a MEASUREMENT**, so
  no amount of them could catch it. **Redundancy scales confidence, not coverage.**
  ⇒ For anything ending in a recommendation, put one reviewer on the **CONCLUSION**, briefed to attack
  the inference and assume the numbers are right.
- Compare the mirror-image failure the same day: a probe returned REFUTED against a body that had
  already been fixed, i.e. stale numbers with sound reasoning. **Both errors sat in the layer nobody
  was auditing.**

**⚠ THIS SHAPE HIT THREE TIMES IN ONE DAY (2026-08-05), AND NOT ONE WAS A BAD NUMBER:**

| # | the measurement (correct) | the sentence wrapped around it (wrong) |
|---|---|---|
| 1 | `scheduled_visits` has no DERM filter, `work_orders` does | "therefore the filter is unintentional" |
| 2 | 9 of the 21 manifest links fall in the May bulk window | "therefore they mostly trace to it" (a plurality is not a concentration; 7 have no audit trail, 5 are July, by 3 writers) |
| 3 | one RPC call writes 2/3/1 audit rows | stated unconditionally — it holds only for the DERM origin, and **inverts the hour step 3 ships** |

⇒ **The number is almost never the weak link; the claim built on it is.** Verifying a measurement
harder cannot catch any of these. Only #2 was caught in-flight, and only because a reviewer was
briefed to attack the conclusions with the numbers assumed correct. **Instrument the inference.**

⚠ **STILL OPEN and NOT part of the closed view question:** completed visits carrying a
`manifest_visits` link while `derm_required = false`. **21 total, but scoped down to 3 that are
load-bearing (1260, 1476, 3923)** — the other 18 sit on manifests that already carry a correct pumping
link, so they are not evidence of a missing obligation. (An earlier version of this note said "21,
18 derived / 3 human-marked" and implied all 21 needed investigation; that was instance #2 above.)
A manifest on file is evidence DERM work happened, so for those 3 either the flag or the link is
wrong. Nobody has been asked to investigate; do not let it get filed under the view scoping question
and disappear.

> 🛑 **CORRECTED 2026-08-07, AND THE CORRECTION IS A SAFETY ONE. "`derm_required = false`" above is
> wrong for two of the three, and the wrong version invites the harmful action.**
> **1260 (083-SHUL) and 1476 (133-MUT) are `derm_required IS NULL` and LOCKED**, not `false`. Only
> **3923 (165-LPB)** is actually `false`, and it is **not** locked, so it is a genuinely different
> situation. Do not treat the three as one shape.
> **🛑 DO NOT UNLOCK 1260 OR 1476.** They were deliberately held back from
> `2026-08-05_0620_derm_unlock_seven_null_locked_visits.sql` (commit `35fdb13`, which unlocked the
> other seven: 1334, 1547, 1597, 5100, 5101, 5745, 5830, all of which re-derived to `true` with no
> client-visible change). Both of these derive **`false`** from `fn_visit_requires_derm`, and
> `customer.work_orders` filters `COALESCE(derm_required, true) = true` **by design** (Fred,
> 2026-08-05). So unlocking either lets the nightly re-derive write `false` and the client's **entire**
> service record for that visit leaves their Field Portal (driver, truck, decal, manholes, ticket, trap
> condition, facility), not just a DERM chip, while a real manifest sits on file. **`NULL` is fail-safe
> here and `false` is not.** 1533 (175-PV) was skipped for the opposite reason: it derives NULL, so
> unlocking it is inert.
> ⚠ **This open question is NOT licence to unlock them.** Investigating "is the flag or the link
> wrong?" is a question for a person; clearing the lock is an action that answers it destructively.
> Full workings, including the "two trios in circulation" trap:
> [docs/reference/derm_required_by_line_item.md](docs/reference/derm_required_by_line_item.md).

### ✅ `public.zones_hard_delete` is INTENTIONAL admin tooling — do NOT "harden" it (settled 2026-07-29)

Recorded because it **looks** exactly like a finding and was flagged as one (by me) before being
measured. It is SECURITY DEFINER, `authenticated` can EXECUTE it, and it bulk-NULLs `properties.zone_id`
then hard-deletes a `zones` row. An auditor sees "any staff user can null 247 properties". The measured
picture says leave it:

- **It is careful, deliberate tooling**: `search_path` pinned to `public`, raises `no_data_found` on an
  unknown code, and **RETURNS `unlinked_properties`** so the caller sees the blast radius.
- **The delete is audited** (`zones` carries audit triggers; the function body says so), so a mistaken
  delete is recoverable from `audit.logs.old_row`. Reversible, not destructive.
- **Small and deliberate**: 11 zones exist, it takes an exact `code`, one zone per call, and there have
  been **2 deletes ever** across 64 zone audit rows.
- **Zones are a staff taxonomy, not client business data**, and staff already manage them
  (`app_source='visit-calendar'` is a recorded writer).
- Nulling `zone_id` when its zone is deleted is **correct cascade semantics**, not corruption — including
  for the Client App wave-1 surface that now edits `zone_id`.

The one real tension is rule #6 (never hard-delete). Narrowing it would require inventing a role model,
and **parent Building Apps rule #7 explicitly defers role-gated delete until auth roles land**, so
changing it now would be a policy decision rather than a fix. Revisit with the role work, not before.

### ✅ WHAT JOBBER'S OWN DOCS SAY ABOUT ERRORS, NULLS AND LIMITS (read 2026-09-18)

**Fred, 2026-09-18: read `https://developer.getjobber.com/docs` alongside introspecting the schema.**
Introspection says what EXISTS and a probe says what happened ONCE; only the docs state intent. The
pages that matter here are **API Rate Limits**, **Handling API Errors** and **API Versioning**.
⚠ The docs 403 to `WebFetch`; they render fine in the browser, which is how these were read.

**1. A NULL FROM A FIND-BY-ID IS DOCUMENTED, AND IT HAS THREE CAUSES, NOT ONE.** Verbatim: a
find-by-unique-identifier query is nullable *"because the item doesn't belong to the account, the
item doesn't exist or the item has been deleted"*, and *"instead of causing the entire query to
fail, only the requested field will return null"*. So reading `property(id:) -> null` as "gone" is
the vendor's own semantics **only once you know the reply is an answer** - which is the whole point
of the guards below.

**2. 🛑 "This account is not active" USES SINGULAR `error`, NOT AN `errors` ARRAY, AND CARRIES NO
`data` KEY.** Documented shape: `{"error": {"message": "This account is not active"}}`. Every
`gql()` helper in this repo tests `Array.isArray(j.errors)`, which does **not** match it, so before
the 2026-09-18 hardening that reply reached callers as `ok:true` with `data: undefined` and every
`?.thing ? live : gone` branch read it as **absence**. This is independent vendor confirmation that
the `!("data" in j)` guard is necessary and not belt-and-braces. The docs also say to treat this
error as a disconnect and **stop making requests on that token**.
- Same family, all carrying an `errors` array so they land as `rejected`: a permissions/scope miss
  (`"data": null` + `"... was hidden due to permissions"`), an app disconnect (*"User has
  disconnected this app from their account"*), a scalar coercion failure, and Jobber's own
  **"Service temporarily unavailable"** - which is a TRANSIENT backend state that looks like a hard
  refusal. ⇒ On a destructive path, never report a `rejected` as "nothing happened" without
  re-reading; `save-client-property`'s remove arm does exactly that.

**3. THERE ARE TWO RATE LIMITERS, AND THIS FILE ONLY KNEW ABOUT ONE.**
- **DDoS middleware (Rack::Attack): 2,500 requests / 300 s, per APP+ACCOUNT, not per IP.** Exceeding
  it returns **429**. This is a REQUEST-COUNT limit and is entirely independent of query cost, so a
  fleet of cheap queries can trip it while the cost bucket looks healthy.
- **Query cost: leaky bucket, `maximumAvailable` 10,000, `restoreRate` 500/s**, reported on every
  reply under `extensions.cost.throttleStatus`. This matches what the poll already measures.
- `requestedQueryCost` is an estimate and `actualQueryCost` is what is billed; the docs say they
  differ because a query may return less than it asked for (measured here once at +53%).

**4. WHAT THE DOCS DO *NOT* COVER, so a probe stays the only source.** There is no per-object
reference in the docs nav (object docs live in GraphiQL's schema browser), and **nothing documents
that `clientEdit(propertiesToDelete:)` cascades to the property's jobs.** That was established by
running it on live Jobber (property + job both re-read `null`, `userErrors []`). ⇒ Docs = CONTRACT,
live probe = BEHAVIOUR. Never let a doc page replace a probe on a destructive path.

### 🛑 JOBBER SHEDS LOAD WITH AN HTML "WAITING ROOM" AT **HTTP 200** — AND 12 OF OUR 13 CALLERS MISREAD IT (2026-08-13)

Observed live: `POST https://api.getjobber.com/api/graphql` returned **HTTP 200**,
`content-type: text/html`, body `<title>Jobber | Waiting Room</title>`. **Not 429. Not 5xx. No
`errors` array.** Every signal our helpers check says "success".

The `gql` helper copied across these functions does:

```ts
let j: any = {};
try { j = await r.json(); } catch { j = {}; }      // <- the HTML becomes {}
if (r.status >= 500) ...                            // 200, so no
if (Array.isArray(j.errors) && j.errors.length) ... // undefined, so no
return { ok: true, data: j.data };                  // data === UNDEFINED, ok === TRUE
```

So the caller receives **`ok: true` with `data: undefined`**, reads `data?.client` (or `?.job`,
`?.visit`) as null, and reports *its own* not-found message. `save-client-contact` said
**"Jobber has no client at that id — the link is stale"**, which sends a person to repair a link that
is perfectly healthy. **An outage gets reported as data corruption.**

**⇒ Check the RESPONSE content-type. The status code lies.**

```ts
const ctype = r.headers.get("content-type") ?? "";
if (!ctype.includes("json")) return { ok: false, kind: "busy", detail: `Jobber returned ${ctype} at HTTP ${r.status}` };
```

**Measured 2026-08-13 with a control** (`grep 'headers.get("content-type")'`, response-side only —
the naive grep also matches the *request* header and reports everything as fine):

| inspects response content-type | functions |
|---|---|
| **yes (6)** | `save-client-contact`, `save-calendar-visit`, `jobber-push-task`, `sync-jobber-poll` (v26, 2026-09-03), `sync-jobber-job-drift` (v16, 2026-09-06), `create-client` |
| **no (7)** | `adopt-visit-from-jobber`, `jobber-push-visit`, `save-client-fields`, `save-client-job`, `sync-jobber-upcoming-visits`, `sync-jobber-visit-drift`, `webhook-jobber` |

⚠ **THE 2026-08-13 CENSUS IS A DATED OBSERVATION AND WENT STALE TWICE WITHOUT THE TABLE MOVING.**
The poll was fixed on 2026-09-03 and the correction was written into the prose below while this
table kept listing it under "no" for three days. Re-measure rather than quoting the row, and note
the grep is quote-sensitive: `sync-jobber-poll` uses `'content-type'` in single quotes, so a
double-quoted pattern reports it as UNGUARDED. That false negative was produced live on
2026-09-06 and briefly "refuted" a correct finding.

🛑 **`sync-jobber-job-drift` WAS THE ONE STILL FAILING IN PRODUCTION, AND IT WAS NOT A COSMETIC
ERROR MESSAGE (fixed 2026-09-06, v16).** Measured over the 14 days to 2026-09-06: **30 non-success
runs of 671**, every one carrying the sample `run failed: Cannot read properties of undefined
(reading 'jobs')`, and every one still reporting **`checked: 480` with `updated: 0`**. Three
distinct defects, and the third is the one to remember:
1. `gql()` did `await r.json().catch(() => ({}))` with no content-type and no `data`-key guard, so
   an HTML waiting room returned **`undefined`**.
2. The caller's `const byGid = new Map((data.jobs?.nodes ?? []).map(...))` sat **OUTSIDE** the
   per-batch `try`, so that `undefined` killed the **whole sweep** rather than one batch, despite
   a comment three lines above promising "a failed batch skips ITS jobs only".
3. 🛑 **`?? []` coerced a MISSING answer into an EMPTY one, and the branch it fed ARCHIVES JOBS.**
   Had `gql` returned `{}` instead of `undefined`, every job in the slice would have missed the
   lookup and fallen into the "gone on Jobber's side" arm, archiving up to 25 live jobs per batch
   with no error. **This never fired only because defect 2 threw first**: `gone_archived` has been
   1, twice, ever. ⇒ **Fixing the crash alone would have ARMED the mass archive.** Same shape as
   the `JSON.parse`-was-accidentally-protective note in the reconciler section above.

`stats.checked` is now incremented per row actually compared (`stats.candidates` holds the old
"rows we intended to check" meaning), and a **3-consecutive-batch-failure circuit breaker** stops a
sweep that cannot reach Jobber, because each `gql` now retries a busy Jobber 5 times with backoff
to 30s and ~20 batches of that would push a 26s job past the wall clock, where the invocation dies
before writing its `sync_log` row.

✅ **Re-runnable proof: `node scripts/probes/job_drift_gql_guard_test.mjs [pre-fix-ref]`.** It
extracts `gql()` from the working tree **and** from a git ref, runs identical assertions against
both, and **requires the pre-fix body to FAIL** the two guard cases (it returns `undefined` and
`null`) while still passing a valid payload. A suite that only exercises the fixed body cannot
tell a real guard from a no-op.

🛑 **JOB DRIFT CLEARS A DATE ONLY ON JOBBER'S REAL "NO DATE" (v45, 2026-11-06, Trello #177).** A job whose last visit went
and whose webhook was lost kept its old dates, because a date was copied only when Jobber had one. `dateDrift` now treats
exactly `null` as the answer: it can only reach there on a node returned for its own id in a reply `gql()` validated, and a
field Jobber could not resolve arrives null WITH an `errors` entry, which throws. A missing key or anything else that is not
a date string clears nothing. More than 3 clears in one batch of 25 are refused (`date_clears_refused`, run reads `partial`,
sentence in `error_samples`), because per-row tests cannot catch a whole reply gone quiet. No "no visits" witness: 138 live
jobs hold visits with no date in Jobber, and 27 hold dates with none. Measured first against live Jobber: 1 job of 529
differed (test job 2194). `node scripts/checks/job_drift_date_clear.mjs`: runs the real function on stubs, working tree and
pre-fix body, which must fail exactly the 3 real-answer cases, plus 3 mutants.

🛑 **A REFUSED WRITE WAS COUNTED AS A WRITE, AND A FAILED READ AS AN EMPTY ONE (fixed 2026-09-26, v19).**
The three writes (the gone arm's archive, the status/title/date/frequency patch, and the
`rewrite_job_line_items` call) discarded their `error`, so a write PostgREST refused was counted in
`updated` / `gone_archived` / `line_syncs` and its change was lost with no trace. Proven live on
112-YA before the fix: 765 marked `archived` in our DB only, and a [TEST] fixture holding its number
with a live status, so the patch back to Jobber's `active` hit `jobs_active_job_number_uniq` (23505).
Pre-fix v18 logged `updated: 1`, status `success` (sync_log 61466) and 765 never changed; v19 logged
`updated: 0`, `errors: 1`, `write_errors: 1`, sample "job 765: update of job_status refused (23505)",
status `partial` (61469), with all 509 jobs still checked. Both test rows were removed afterwards
(61466 recorded an update that never happened; 61469 would have counted toward a real alert), so
the figures above are their record: `public.sync_log` has no audit trigger, the ids are gaps. The
fixture was deleted and 765 restored by a JOB_UPDATE re-read (every field matches its pre-test row;
the rig window 09:59:48-10:03:42 UTC overlapped the :00 SA generation and the :01 poll, neither of
which touched 765). The first scheduled v19 run (10:15 UTC) was `success`, 509 of 509.
- Now: each write checks its error; a failure goes to `errors` (so the run reads `partial` and
  `log_jobber_sync_health` can see it: it alerts at 2+ failed runs in 24 h and at least 2%) and to the
  new `write_errors`, with the SQLSTATE in the sample, and the row carries on to its next step. One
  failing row never aborts the batch.
- ⚠ **A row refused on EVERY run makes every run `partial`.** That is intended: sync_failed fires within
  the hour and sync_stuck after 72 h. Two things to know when it happens: the alert text says "Those runs
  did not reconcile anything", which is wrong for a write-error partial (508 of 509 were reconciled, read
  `details->>'write_errors'`); and a refused row in the 14-day recent-terminal arm leaves the candidate
  set after 14 days (a refused write does not bump `updated_at`), so the runs go back to `success` while
  the row is still wrong.
- After a refused patch the row still gets its line-item step, decided from Jobber's title: the lines
  follow Jobber (the source of truth) and the refused fields are retried next run. Pre-existing.
- `getReadToken` also discarded its read error (a DB failure read as "no jobber read token"); fixed in v20.
  `scripts/probes/job_drift_gql_guard_test.mjs` now defaults its control to `a98fd5a^` (defaulting to
  HEAD compared the fixed body with itself and printed a false "NOT PROVEN").
- The same shape in READS, fixed in the same change: the two candidate reads and the link read
  discarded their errors, so a failed read became "0 candidates" and a `success` run that compared
  nothing; the read of our own job-scope lines did the same and would have rewritten lines on a
  comparison with nothing. They now throw (the run, or that row, lands as an error). The `sync_log`
  insert's own error is reported in the edge log and the reply (`sync_log_error`).

**Every path that WROTE on an unanswered Jobber has been closed (2026-08-14).** The remaining 10
produce a misleading error message and nothing worse — each was traced to a named stopper (an
unhandled TypeError, a positive-match verify, or an early return), not merely "no path was found".
The three fixed ones were fixed because they wrote:

| what was fixed | it used to |
|---|---|
| `scripts/sync/cron_jobber_reconcile_anomalies.js` | soft-delete **756 visits** (512 completed, 269 with DERM links) — see the note below |
| `save-calendar-visit` | commit a cleared notes/crew save and hard-`DELETE` `visit_team`, reporting "Saved." |
| `jobber-push-task` (delete) | drop the `entity_source_links` row and report `verified_gone: true` |

🛑 **THE SHAPE THEY ALL SHARED, and it is the thing to check in the remaining 10 before trusting
them: a MISSING answer was coerced into a NEUTRAL value and then compared.** `String(undefined ?? "")`
is `""`; `(undefined || []).map(...)` is `[]`; `undefined?.task?.id` is falsy exactly like a real
`null`. So the verify passed by comparing nothing to nothing. **This is invisible to normal testing
because it only bites when the intended new value is EMPTY** — every test that sets a real value
passes. Clearing is the untested half of every field.
⇒ Require the read to have HAPPENED (a selected `id`, a `data` key) *before* comparing any field.
A content-type guard alone is NOT sufficient: a well-formed `{"data":{"visit":null}}` still needs it.

🛑 **The bad error message was the MILD case. The dangerous case was the sync layer, and it is
CLOSED (2026-08-14, `09fc892`).** For the drift reconcilers and the poll, "Jobber returned nothing for
this entity" is exactly the shape of "this entity was deleted upstream", and that is a branch which
**soft-deletes visits** (`visits.deleted_at` is set when Jobber reports a visit missing). The orphan
branch in `scripts/sync/cron_jobber_reconcile_anomalies.js` fired on
`isNotFound(res.errors) || !res.data?.visit`, which cannot tell "Jobber answered no" from "Jobber did
not answer".

⚠ **AND THE MECHANISM WAS NOT WHAT THIS SECTION FIRST ASSUMED. Do not carry the original guess
forward.** The HTML waiting room never reached that branch at all: the script's bare `JSON.parse`
throws on HTML, which was accidentally protective. The reachable shape was a **well-formed JSON reply
with no `data` key** (a throttle or an error payload), which parses cleanly and then reads as
"missing". A content-type guard alone would not have caught it.

**What closed it**, both in `gqlVisit`, both THROWING so the orphan branch can never see the value:
a non-JSON content-type is rejected, and a reply with no `data` key is rejected. Plus a
**10-consecutive-failure circuit breaker** so a real outage stops the run instead of walking the
fleet. Mutation-tested with the pre-fix body as the control.

⇒ Still true and still the rule: **do not widen any Jobber-absence branch** without proving it can
distinguish an answer of "no" from no answer at all.

⚠ A verified refusal is the SAFE outcome here and it is worth keeping: during the live event
`save-client-contact` returned `jobber_unavailable` and wrote **nothing**, leaving the contact intact.
Fail-closed is what you want when the upstream is unreadable.

### 🛑 JOB_CLOSED RE-READS JOBBER, AND LINE-ITEM REWRITES ARE ATOMIC (webhook-jobber v121, 2026-09-25)

Both were found live during the 112-YA void test and both come from the same fact about Jobber's webhooks:
**they arrive at least once, in GROUPS, a few hundred ms apart (p50 0.15 s, p90 1 s), with one
second-precision `occurredAt`, and in either order.** A close is one JOB_CLOSED plus TWO JOB_UPDATEs (JOB_CLOSED
logged first in 29 of 32); an invoice change is 2 or 4 INVOICE_UPDATEs (up to 10). Jobber's webhooks page (read
in the browser 2026-09-25; it 403s to WebFetch) promises only at-least-once delivery and says to query the API
for the object. So: **a handler must never write a value it did not just read from Jobber, and a
wipe-and-replace must be ONE transaction.**

**JOB_CLOSED RE-READS JOBBER.** It used to be `softStatusFlip('closed')`, a blind write. 🛑 **`closed` is not a
Jobber job status**: `JobStatusTypeEnum` (identical at 2026-04-16 and 2026-09-09) is requires_invoicing,
archived, late, today, upcoming, action_required, on_hold, unscheduled, active, expiring_within_30_days, and
every `closed` ever stored was invented by that flip (audit.logs on `jobs` starts 2026-07-30). Over the **32
real JOB_CLOSED events** (2026-08-26 to 09-25, nested payloads) Jobber reported, after the close, `archived`
for most, `requires_invoicing` (uninvoiced work) 5 times, and an OPEN status 5 times because the job had been
reopened before the late event landed (e.g. job 1514, reopened in the Client App 10 s earlier). The flip
landed on an already-correct status 8 times: 5 over `archived` (2 written by a handleJob re-read, 3 by the
Client App) and 3 over a Client App reopen. Only once was it the LAST write: job 765 on 2026-09-25 stayed
`closed` over Jobber's `archived` for 78 s. An archived-to-closed flip also puts the row back into
`jobs_active_job_number_uniq` (it excluded only `archived` then; since `2026-09-26_0358` it excludes `archived`
and `destroyed`, still not `closed`), so on an archived job whose number a live job
shares it raises 23505: reproduced by the control on 1850, latent in live traffic (1850/1851 and 1768/1769),
never observed.
- **Now `JOB_CLOSED` runs `handleJob`**, exactly like JOB_UPDATE, so what it stores is Jobber's `jobStatus` as
  of that read. A failed read throws before writing (logged `failed`); a job Jobber no longer has throws "not
  found" and writes nothing.
- ⚠ **Not a total ordering.** Nothing orders the three concurrent re-reads of one close, so a read taken just
  before a close-and-reopen within a second or two can still land last. Only the drift heals that (below).
- **What a close now also does**, as every JOB_UPDATE already did: an unknown gid is IMPORTED through
  `fn_jobber_resolve_job` (the flip did nothing; 0 of 32 real events hit one; since `2026-09-26_0313` it
  takes `p_job_status`, so a recycled job number held by a live job refuses INSIDE the function instead of
  stranding a linked NULL-status job; see `docs/reference/jobber-client-identity-and-links.md`), and an SA job's job-scope lines
  are rewritten (about 2 x N audit rows). Jobber-originated closes now audit as `sql` ("System" in
  `client.job_activity`) instead of `jobber`, because handleJob writes through the plain client.
- 🛑 **Do not "fix" this with a generic guard in `softStatusFlip`.** A `NOT IN ('archived','destroyed')`
  predicate there would stop JOB_DESTROY and QUOTE_DESTROY moving archived rows to `destroyed`, and a
  job-only guard still lets `closed` land over requires_invoicing or a reopened job.
- `closed` now has no writer. `jobs_job_status_chk` and `public.visits_with_review` (the one reader that treats
  `closed` as terminal) still name it: dead but harmless, deliberately left alone.
- **Who repairs a status the webhooks got wrong: only the drift.** The poll pulls JOBS by `createdAt` (Jobber's
  job filter has no `updatedAt`), so it never re-reads an existing job. `sync-jobber-job-drift`'s 14-day
  recent-terminal arm would, at :15/:45 (up to ~30 min, ~60 if a run aborts). That heal is read from the code
  and has never been observed: every real case so far was healed by the next webhook re-read, and 765 by a reopen.
- Proof (112-YA, signed replays, no Jobber writes): pre-fix v120 wrote `closed` over `archived` (1283) and over
  `action_required` (766), and raised 23505 on 1850; v121 kept `archived`, kept `action_required`, and failed
  1850 with "not found" (Jobber has deleted it) with no write.
- ⚠ **Synthetic control artefacts, exclude them from any rate:** audit.logs 225596/225597 (1283) and
  225648/225649 (766), webhook_events_log 410984-410986 and 411032-411040, all 2026-09-26 03:45-04:00 UTC and
  all with FLAT payloads (real Jobber deliveries are nested `{data:{webHookEvent:...}}`).

**LINE-ITEM REWRITES ARE ATOMIC** (migration `2026-09-25_2350`). handleInvoice and handleVisit replaced an
owner's lines as `.delete()` then `.insert()`, two transactions, so a webhook pair interleaved as delete,
delete, insert, insert. Now `public.rewrite_invoice_line_items(p_invoice_id, p_lines)` and
`public.rewrite_visit_line_items(p_visit_id, p_lines)` (SECDEF, service_role only) take a per-owner advisory
lock and do both in one transaction, same predicate as before, rows in Jobber's order. They are siblings of
`rewrite_job_line_items`, which already did this for jobs; handleJob now also checks that RPC's error.
Jobber does expose `InvoiceLineItem.id`; we do not store it, so the set is replaced under a lock, not diffed.
- Measured BEFORE: group-by (invoice_id, name, unit_price, quantity) found 32 groups on 27 invoices, but line
  by line against Jobber **21 of those invoices hold exactly what Jobber holds**. 🛑 **Identical lines are
  real; never dedupe `line_items` DB-side.** 6 invoices held 8 extra lines (all since 2026-08-31), among them
  275-MLP #3065 ($349 + fee counted twice) and 076-TCE #3087.
- AFTER (the fix plus one INVOICE_UPDATE replay per affected invoice, Jobber read only, 0 invoice rows changed):
  25 groups on 22 invoices, of which 21 are the genuine ones and 1 is #3134 (id 2719, 323-CHA), two $0 lines
  on an invoice Jobber has deleted, so it cannot be re-read. Invoice lines 4,251 -> 4,244. Visits: 3 groups;
  1319 and 6815 match Jobber; 6357 (152-DAV) holds two extra $0 lines inserted in ONE transaction on
  2026-09-03 (stale completed-visit data, not this race).
- Proof: pre-fix control, 4 concurrent replays of invoice 2836 duplicated in 3 of 5 rounds; post-fix 8
  concurrent, 0 of 8. Visit RPC: 8 concurrent calls x 5 rounds on test visit 8208, 0 of 5, while the SAME
  harness running the old delete-then-insert duplicated in 4 of 5 (up to 8 lines).
- ⚠ **Limits, stated so nobody over-reads the fix.** (1) The lock serialises only callers of these RPCs:
  `public.edit_calendar_visit` still rewrites visit lines without it (measured 2026-09-26: 2 open
  Jobber-sourced visits, 0 Calendar line edits on Jobber-sourced visits in 90 days, so they do not meet
  today). (2) It orders the WRITES, not the Jobber READS: a stale read can take the lock last (last writer
  wins, no duplicate). (3) The non-array RAISE protects direct SQL callers only; in the handler a missing
  `lineItems` becomes `[]` and clears the lines, and only the first 50 are read (both pre-existing).
- An invoice line rewrite failure now marks the event `failed` (re-thrown at the end of handleInvoice, after
  the invoice row and visit links are written); a visit line failure is still only logged, because the DERM
  derivation and visit_locations steps after it must run. Nothing reads `failed` rows automatically and a
  real webhook is never retried (ACK first): visible to a query, replay by hand.
- 🛑 **`rewrite_job_line_items` was EXECUTE-able by `authenticated` from 2026-09-01 until `2026-09-26_0018`**
  (SECDEF; any staff browser could rewrite any job's lines). Revoked; its callers are service_role and
  `fn_record_client_job` (SECDEF, runs as owner). All three rewrite functions are now service_role only.

### 🛑 THE NEVER-EXECUTED REPORT: `scripts/checks/never-executed.mjs` (added 2026-08-21)

**Run it before trusting any dispatch surface, and after adding one.** `node scripts/checks/never-executed.mjs`

**Why it exists.** `handlePropertyDestroy` was structurally incapable of succeeding for the entire
life of this integration and nothing knew, because **the handler had never once executed**. We found
out when it fired on a real customer property and failed. The same audit found **13 of 22 Jobber
webhook handlers with no execution on record at all**: the poll only ever synthesised `*_UPDATE`
events, so every CREATE / DESTROY / CLOSED / SENT / APPROVED path was unreachable dead code, and all
of them became reachable at once the moment the payload-shape fix landed. Production was doing our
testing. This report makes "this code has never run" a state a person can see.

**It covers 259 surfaces:** the 22 webhook topics (parsed from `TOPIC_HANDLERS` in the live source,
never hardcoded), 20 pg_cron jobs, 34 edge functions, 160 app-reachable RPCs, 23 GitHub workflows.

**🛑 THE DESIGN RULE, AND THE REASON TO TRUST THE OUTPUT: THREE VERDICTS, NEVER TWO.**

| verdict | meaning |
|---|---|
| `RAN` | evidence exists and shows execution (plus a `⏳ Nd ago` annotation past 30 days) |
| `NEVER` | an evidence source covers this surface and shows zero |
| `NO EVIDENCE` | **nothing in this system can answer the question** |

Collapsing `NO EVIDENCE` into `NEVER`, or into "fine", is the exact false all-clear this estate keeps
paying for. Every section prints its own evidence source and window, and every section carries a
**positive control that must report RAN**; if a control does not fire the section says its clean rows
prove nothing and the process exits 2. Mutation-tested both ways: pointing section 1's control at a
never-run topic correctly poisons that section, and breaking the topic parser throws instead of
reporting a clean zero.

**⚠ Two detectors in the first version were WRONG and both are worth knowing, because they are the
shapes any successor will hit:**
- **A pg_cron command does not name the edge function.** It calls a SQL wrapper
  (`SELECT public.fn_request_jobber_sync('poll')`) whose BODY holds `.../functions/v1/sync-jobber-poll`.
  Matching the cron command alone reported **29 of 34 functions unevidenced, including
  `sync-jobber-poll`, whose cron has 20,953 successes.** The report now resolves wrapper bodies too.
  **The tell was implausibility, not an error.**
- **PostgREST renders an RPC as a `pgrst_call` CTE with the function SCHEMA-QUALIFIED**
  (`"derm"."fn_blackout_targets"`) and **no opening paren after the closing quote**. Matching
  `"name"(` found zero of 160, which reads exactly like a healthy-but-idle surface.

**⚠ KNOWN BLIND SPOTS, stated so a clean run is not over-read:**
- **RPCs are structurally blind.** `track_functions = none`, so `pg_stat_user_functions` is empty and
  the only signal is `pg_stat_statements`, a volatile ~16h buffer any restart clears. 144 of 160 RPCs
  report NO EVIDENCE and that is not a finding. **Setting `track_functions = pl` is the one change
  that would make this section real** - a project config decision, not something the report assumes.
- **Edge functions have no invocation counter at all.** That section is PROXY evidence only (cron
  chain, `audit.logs.app_source`, `sync_log.sync_source`, `webhook_events_log`). A function invoked
  only from a browser leaves no trace any of those tables can see, so 22 sit at NO EVIDENCE.
- **`webhook_events_log` is trimmed** (30-day retention since 2026-10-07: pg_cron `daily-cleanup` -> `public.fn_daily_cleanup()`, which also clears stuck `needs_populate` flags on Jobber "not found" rows; was a 90-day job). So
  webhook `NEVER` means "no delivery in the retained window", not "never in history".

**✅ Measured 2026-08-21 on the removal handlers, so nobody re-does it:** all six `softStatusFlip`
writes complete against real rows (rolled back, with a control proving junk status is rejected
`23514`), the GID round-trip resolves for **6 of 6** entity types, and the one real `JOB_DESTROY`
demonstrably wrote (`audit.logs`: job 1848 `action_required -> destroyed` at 05:24:57, which the poll
then converged to `archived` 20 minutes later). **No second `handlePropertyDestroy`-class defect.**
⚠ That last detail matters on its own: `job_status='destroyed'` is TRANSIENT, so a query looking for
it finds nothing even though the handler worked.

### 🛑 `std/encoding/base64.ts` OOM-KILLS AN EDGE FUNCTION AT ~5MB, AND LEAVES NO TRACE (2026-08-25)

`send-visit-photos-email` could not email any Service Report over roughly **5MB**. Fred asked for
a test send on visit 6568 and it failed every time. **The cliff sat just above the median**: of the
46 successful sends ever logged, the median attachment was 2.71MB and the largest **5.19MB**, so
this was not an exotic edge case, it was the next slightly-bigger report.

**The cause is the encoder, not the PDF.** `encodeBase64` from `deno.land/std@0.224.0` builds its
output with `result += ...` **four times per three input bytes**. Each `+=` allocates a V8
ConsString rope node. Measured: **32.0 bytes of heap per base64 character**, linear across four
input sizes. A 15.6MB input therefore *demands* ~708MB.

```
Shutdown  reason=Memory  cpu=877  total=277.7MB  heap=262.1MB  external=15.6MB
```

⚠ **`heap=262.1MB` is the CEILING AT THE MOMENT OF THE KILL, NOT THE DEMAND.** The worker dies
partway through the encode loop. Reading that number as "it needed 262MB" understates it by 2.7x.

🛑 **THE FAILURE IS STRUCTURALLY INVISIBLE, WHICH IS WHY IT LOOKED RARE.** An OOM is a **platform
kill, not an exception**: no `catch` runs, no `finally` runs, and `logSend()` never fires. So
`visit_photo_email_sends` holds **zero** rows with a memory-related reason and never will. The
send log cannot record this class of failure at all, so a clean log is not evidence of health.
⇒ The only place it is visible is the **edge log**, via the Management API analytics endpoint.
`scripts/probes/edge_logs.js` is the reader and `function_logs` is the source. ⚠ Since 2026-09-24
the endpoint is ClickHouse over ONE table: `select timestamp, event_message from logs where source =
'function_logs' ...`, nested fields as `log_attributes['a.b']`; the old `cross join unnest(metadata)`
no longer runs. A missing COLUMN is an error, but a missing `log_attributes` KEY silently returns `''`,
so a failing query is no longer a way to discover the schema: list keys with
`arrayJoin(mapKeys(log_attributes))`. The reader's header comment has the rest (bounds required,
1,000-row cap, 10 calls per 60 s per token).

**Fixed** in `5320e4a` by encoding in 48KB blocks with `btoa` and joining once.
- 🛑 **THE CHUNK SIZE MUST STAY A MULTIPLE OF 3.** Base64 encodes 3 bytes to 4 chars; slice
  anywhere else and `btoa` emits `=` padding **mid-stream**, producing a corrupt PDF that is still
  valid base64 and still sends. A `4*ceil(n/3)` length assertion at the call site is the control,
  and it refuses rather than sends. `scripts/probes/b64_chunked_test.js` extracts the encoder from
  the source file (never retyped), proves 19 sizes byte-identical to Node's base64 including every
  chunk boundary, and **mutation-tests a chunk size of 49150 to confirm the guard actually bites**.
- `MAX_PDF_BYTES` is **25 MiB**, and the arithmetic is the point. Base64 is `4*ceil(n/3)`, so
  **30 MiB of PDF becomes 41,943,040 bytes = 41.9 MB decimal**, which is at or over Resend's
  40MB cap *before* the HTML body, text part, headers, JSON and MIME overhead are counted.
  🛑 **The constant shipped at 30 MiB and was therefore a guard that permitted exactly what it
  existed to refuse.** Corrected the same day. 25 MiB -> 35.0 MB decimal, ~5MB of headroom, and
  still ~2x the largest report ever produced (12.97MB). **Do the arithmetic before changing it.**
  It is a **deliverability** limit, independent of the memory fix; raising it without
  re-measuring heap is how this outage returns. ⚠ It is also not what a MUNICIPALITY accepts:
  plenty of mail servers reject at 10-25MB, so passing this guard is not proof of delivery.

**✅ VERIFY AGAINST THE DEPLOYED BODY, NOT THE GIT TREE — a commit is not a deploy.**
`scripts/probes/edge_deployed_body.js <slug> "<needle>" "!<absent-needle>"` reads what Supabase is
actually running (`GET /v1/projects/{ref}/functions/{slug}/body`) and reports its version.
⚠ **Always pass a control needle you know is present** (`api.resend.com/emails` works for both
mailers): a needle reported absent by a broken reader looks identical to one that is genuinely
absent. Measured 2026-08-25: `send-visit-photos-email` v17 and `send-derm-email`
v26 BOTH carry `encodeBase64Chunked` and neither carries the std import.

**Verified live:** 6188 (5.44MB) and 6568 (12.97MB) both went 546 -> 200 sent; the delivered 6568
attachment is byte-exact (13,598,685 in the API response and in the inbox), `%PDF-1.4`, ends
`%%EOF`, 6 pages, **41 embedded images**. Regression control: 6537 re-sent at **1,759,261 bytes,
identical to before the change**.

✅ **`send-derm-email` WAS PORTED THE SAME DAY (v26) AND IT WAS THE MORE URGENT HALF.** It is the
**regulator-facing city path and it is in real production use** (`derm_email_sends` carries
`is_test=false` sends to actual client addresses).
⚠ **AS OF 2026-08-28 THAT SENTENCE WAS TRUE OF THE PATH BUT NOT OF THAT DAY'S TRAFFIC:** both
`city_email_live_sends` and `client_email_live_sends` were `false` for testing, so every send was
routed to an internal address and logged `is_test=true`.
🛑 **BOTH GATES ARE OPEN: `city_email_live_sends` and `client_email_live_sends` read `true` in
`public.app_config`, so a send reaches the real city or the real customer.** Type a
`test_recipient` into the dialog, or you are mailing them. Re-read `app_config` before any test send. See the automatic-city-email section near the end of this file. Measured worst payload: **~5.36MB across 2
attachments = ~7.15M base64 chars = ~229MB** against a ceiling that killed a worker at 277.7MB,
i.e. **single-digit percent headroom**. One extra manifest page would have tipped it, and it
would have failed exactly as invisibly.

🛑 **THE ENCODER NOW EXISTS IN TWO FILES AND THEY MUST STAY BYTE-IDENTICAL.** The port was done
mechanically by `scripts/probes/port_b64_encoder.py` (extract, insert, then assert equal sha256),
never retyped, and `scripts/probes/b64_chunked_test.js` now reads BOTH files and **fails on
drift**. Two copies that diverge are worse than one, because the second is the one nobody re-tests.
⚠ Its length check returns `null`, which is **fail-closed by construction**: all three call sites
do `if (!att) { fetchFailed = true; break }` and then abandon the WHOLE manifest with reason
`pdf_fetch_failed`. Verified against the call sites before the change. The logged reason will
therefore read `pdf_fetch_failed` for a b64 mismatch, which is not what happened, so the
`console.error` line is the only thing that separates them in the edge log.
⚠ **Smoke-testing it needs care: it emails MUNICIPALITIES.** `test_recipient` is what makes a test
safe, and decisively so — `toList = testRecipient ? [testRecipient] : cityEmails` and the
`CITY_BCC` is dropped when it is set. Use `scripts/probes/derm_email_smoke.js`, which always
sends it. ⚠ It must run **server-side**: the function is origin-restricted to
`derm.unclogme.app`, so a browser call from anywhere else dies at the preflight with a bare
`TypeError: Failed to fetch`, which looks like a broken function and is not one.

### ✅ CHROMIUM DOES NOT PASS JPEGs THROUGH: IT SHIPS BITMAPS, AND THAT IS NOW FIXED (2026-08-25)

`page.pdf()` **decodes every source JPEG and re-embeds it as a near-lossless `/FlateDecode`
bitmap.** Measured by parsing the delivered attachment for visit 6568:

| | before | after |
|---|---|---|
| PDF size | **12.97 MB** | **1.81 MB** (7.2x) |
| `/DCTDecode` images | **0** | 40 |
| `/FlateDecode` | 351 | 184 |
| pages | 6 | 6 |
| largest image | 2048x682 | 2048x682 (**no downscaling**) |

The page those images came from transferred **1.39MB** of source JPEGs, so the PDF was an ~11x
inflation of its own inputs. One 400x711 photo occupied 421,959-729,927 bytes; raw RGB for it is
853,200, i.e. it was stored essentially uncompressed.

**Fixed in the pdf-service** (`pdf_service/pdf_shrink.py`, commit `b325b8b`), which re-encodes each
embedded image as JPEG q85 after `page.pdf()`.

🛑 **IT DELIBERATELY DOES NOT DOWNSCALE, AND THAT IS THE COMPLIANCE-SAFE CHOICE.** The two largest
images on a DERM-linked report are the redacted FOG eManifest and the WWTP receipt; resampling
those is the one change that could cost a reader a GDO number. Re-encoding alone is sufficient:
on the real redacted scan for manifest 1737 the decoded bitmap is 2,024,304 B and q85 is
**155,986 B, SMALLER than the 163,548 B source JPEG it came from**. Verified by eye at 2x against
the original: GDO-14760, GDO-16146, the facility names and the street address are indistinguishable
at q85 and still legible at q72. **Do not "optimise" this by adding a max-dimension cap.**

⚠ **Expect the image COUNT to drop by one and megapixels with it.** `compress_identical_objects()`
merges the logo, which Chromium embeds TWICE. 9.02 - 7.62 MP = 1.40 MP = exactly one 2048x682
logo. That is dedup, not loss.

🛑 **CORRECTION: THE REPORT DOES NOT CAP PHOTOS PER SECTION. It excludes INTERNAL ones.**
An earlier version of this note said the report "caps photos per section", inferred from visit
7824 rendering only 7 images while the visit held 25 photos. That inference was wrong. Proven
against the delivered PDF for visit 6568, which Fred downloaded: Admin Review reports
**19 before / 20 after / 5 internal / 0 extra = 44**, the PDF's own headers read
`BEFORE SERVICE (19)` and `AFTER SERVICE (20)`, and it contains **40 images = 39 photos + 1 logo**.
19 + 20 = 39 exactly, with the 5 internal photos absent. **Every customer-facing photo is
included and nothing is truncated**; 7824 simply had a different before/after split.
⇒ So report size scales with the BEFORE+AFTER count, which is the number to look at when
estimating a report's weight, not the visit's total photo count.

⚠ **The logo is still 2048x682 rendered into a 78x26 box** on every report. After JPEG it costs
little, so it is no longer worth chasing; the fix would be in the Field Portal Lovable bundle.

⚠ **`shrink_pdf_images()` is FAIL-SAFE: every failure path returns the ORIGINAL bytes**, including
Pillow being missing. So a regression here degrades **silently** into ~10x bigger reports with one
warning in the log, which is why `pillow` is now pinned explicitly in `requirements.txt` even
though reportlab already drags it in. **Depend on what you import.**
⚠ It also refuses its own output unless that output is smaller, starts with `%PDF`, re-parses and
keeps the page count. "It ran without raising" is not evidence it helped.

### 🛑 A PostgREST `.upsert()` WITH AN **ARRAY** PAYLOAD NULLS COLUMNS THAT ARE IN NO OBJECT'S KEYS (2026-09-22)

The rule everyone relies on is *"`.update(obj)` / `.upsert(obj)` SET only the object's keys, so a
column absent from the payload survives."* **That is true for a SINGLE OBJECT and false for an
ARRAY**, and the difference is one character at the call site.

`postgrest-js`'s `upsert()` has an `if (Array.isArray(values))` branch that reduces `Object.keys(x)`
over **every** element and puts the **UNION** into `?columns=`. PostgREST then places every column in
that union into the INSERT column list and therefore into `ON CONFLICT DO UPDATE SET`, and any
element that lacks the key is written as **NULL**.

Measured on Prod against a throwaway table with the real library (supabase-js 2.112.3, PostgREST
14.5), constraint shaped like `client_contacts_client_property_role_key`:

```
.upsert({k1:'A', name:'x'}, {onConflict:'k1,k2'})                     -> person_role 'owner' SURVIVES
.upsert({k1:'A', name:'x', person_role:null}, ...)                    -> cleared          (control)
.upsert([{k1:'A', name:'x'}, {k1:'C', name:'y', person_role:'z'}],...)
   wire: ?on_conflict=k1%2Ck2&columns="k1","k2","name","person_role"
                                                                      -> row A's person_role
                                                                         'owner' -> NULL,
                                                                         and 'person_role' is in
                                                                         ZERO keys of object A
```

🛑 **`defaultToNull:false` (`Prefer: missing=default`) does NOT save you** when the column's default
is NULL, which it is for every column added by a plain `ADD COLUMN`. Measured: same clear.

**What this means here, and why nothing is broken today:**

| call site | shape | why it is safe |
|---|---|---|
| `webhook-jobber/index.ts` handleClient -> `client_contacts` | **single object**, 6 keys | the union path never runs. **Wrapping it in `[ ]` to batch contacts would silently turn it on.** |
| `save-client-contact/index.ts` `action:'refresh'` -> `client_jobber_contacts` | **array**, 14 keys | already gets a `columns=` union. Safe ONLY because every field in that `.map()` uses `?? null`, so no key is ever `undefined` and every element has an identical key set. Change one to a bare `n.foo?.bar` and that column gets NULLed on the rows where it is undefined. |

⇒ **When you add a column to a table an edge function upserts into, the question is not "is the new
column in the payload" but "is the payload an ARRAY, and do all its elements have identical keys".**
A `?? null` in a `.map()` is load-bearing, not tidiness.

✅ **THE EMITTED SQL IS READABLE AND NOBODY WAS READING IT.** `pg_stat_statements` is installed on
Prod and holds the literal statement PostgREST sent, which settles this class of question directly
instead of by inference:

```sql
select left(query, 340), calls, rows from pg_stat_statements
 where query like '%<table>%' and (query like '%INSERT%' or query like '%UPDATE%')
 order by calls desc;
```

For `client_contacts` it returns a six-column INSERT with a six-column `DO UPDATE SET` over 1,200
calls. ⚠ It is a capped, evictable buffer (reset 2026-09-03), so **presence is strong evidence and
absence is weak** — a statement that ran rarely may simply have been evicted.

⚠ And `audit.logs` **cannot** settle it: `audit.log_change` returns early when the cleaned old and
new rows are identical, so an upsert that writes NULL over an already-NULL column leaves no audit row
at all. Test with a **non-null sentinel**, or the trail is silent for the exact case you are probing.

### ✅ THE CLIENT APP ACTIVITY READER: `client.get_client_activity` (2026-10-06)

Every change at one client, newest first, for the Client App's Activity dialog. Migrations `2026-10-06_1736` and
`_1748`; spec `Building Apps/Client App/docs/specs/2026-10-06-client-activity-history-design.md`; tests (20 smoke
cases + 12 mutation controls, all rolled back) in `scripts/client-app/tests/client_activity` (`README.md` there).
- 🛑 **`audit.entity_render_config` now has TWO readers.** `public.get_record_history` (the Visit Calendar) renders
  EVERY row of its table for `visits`, `clients`, `derm_manifests` and `calendar_tasks`; the activity reader uses the
  rows of the client tables plus the new `is_system` column. **Never add or change a `clients` row there** (it would
  change the Calendar's client history); the activity reader renders `primary_contact_ref` and the "Client code"
  label itself for that reason. Custom `render_type` values (`address`, `pin`, `zone`, `schedule`, ...) are formatted
  by `audit.fn_activity_value`; `render_value` would print them raw.
- **Its grouping, bookkeeping and actor rules live in the function and nowhere else** (the app adds no rule of its
  own; since 2026-10-07 its only filters are ones a person picks in the dialog: search, area, changed by, date,
  done in the browser over the returned rows, with "Showing X of N" on screen). If
  you change `function.sql`, run all 12 controls; each must break exactly its case.
- `audit.render_value` is no longer executable by PUBLIC (it is SECURITY DEFINER with dynamic SQL); its callers run
  as postgres. Do not grant it back.
- New audited tables that belong to a client are NOT picked up automatically: the source list is explicit on purpose
  (`webhook_tokens` also has a `client_id`).
- 2026-10-15: every client, property, job, contact, visit and invoice older than its own history gets an "on record"
  entry (`start:<table>:<id>`, at its created_at, the earliest state we hold, "Changes recorded from: <date>"; old visits
  and invoices are background; `_1535`, replacing the job-only "Starting frequency" of `_1257`/`_1343`), and **visits joined**
  (`_1409`, Fred: "each app has their own activity history, but add it"): area `visit`, the Calendar's own
  `entity_render_config` rows for visits (never edit them for this reader), found BY VISIT ID. 🛑 Do not filter visit
  rows by `client_id` in jsonb: `audit.logs` has no index for it and the full scan made the reader 2 to 3 times slower.
  `scripts/client-app/tests/client_activity/timing.js <client ids>` compares the build with the live function.

## Column-name gotchas

Full table in [`docs/operations.md`](docs/operations.md#column-name-gotchas). Most-repeated mistakes:

| Wrong | Right | Table |
|---|---|---|
| `c.active = true` | `c.status = 'ACTIVE'` or `'RECURRING'` | clients |
| `e.name` | `e.full_name` | employees |
| `v.status` | `v.visit_status` | visits |
| `v.is_complete` | `(v.visit_status = 'completed')` *(lowercase — canonical value, verified 2026-05-18)* | visits |
| any `SELECT … FROM visits` | add `WHERE deleted_at IS NULL` *(soft-delete column added 2026-05-29 — see "Soft-delete on visits" below)* | visits |
| any `service_configs` read | `public.v_client_agreement_services` (same column names) | service_configs (TABLE DROPPED 2026-10-05) |
| `m.manifest_number` | `m.white_manifest_number` | derm_manifests |
| `v.tank_capacity_gallons` | `v.fuel_tank_capacity_gallons` or `v.grease_tank_capacity_gallons` | vehicles |

### ⚠ `service_type` holds REAL SERVICE NAMES, and `service_kind` means two different things (2026-08-03)

**The `GT` / `CL` / `WD` / `LS` codes are RETIRED and are now REJECTED (`23514`).** `service_type` holds
`Pumping`, `Cleaning`, `Warranty of Drainage` and the rest of the catalogue taxonomy (11 values,
including **`Dump Offload`** — writing a CHECK from "the three recurring services" silently rejects 30
live visits). `visits` allows the full set **and NULL**
(206 rows; NULL means not derivable and is the honest answer, never "default to Pumping").

**🛑 THE TRAP: `service_kind` is TWO DIFFERENT CONCEPTS.**

| Object | Meaning | Status |
|---|---|---|
| `public.service_line_items.service_kind` | was the service taxonomy | **DROPPED 2026-08-03** — use `service_type` |
| `ops.v_calendar_visit.service_kind` | **`SA` / `SC`** (Service Agreement vs Service Call) | **ALIVE — the most-read column in `ops`** |
| `ops.v_calendar_visit_detail`, `derm.v_stamp_unlinked_visits`, `derm.v_stamp_row_candidate_visits` | same SA/SC classifier | alive |

16 app queries read the SA/SC one, up to 4,186 calls each, and the Visit Calendar **equality-filters**
on it. **A find-and-replace on `service_kind` destroys it in four views with no error.** A name sweep
reports 10 objects when only **7** ever read the catalogue column. Rewrite only `sli.`-qualified
references; inspect every unqualified one by hand. This is also why `visits.service_type` was NOT
renamed to `service_kind` — the name was already taken with a different vocabulary.

**Also: `ops.fn_service_group`'s THIRD ARGUMENT is `location_target`, not `service_type`** (the
parameter is still *named* `p_type`; `CREATE OR REPLACE` cannot rename one while callers depend on it).
After the rename `service_type` reads `Pumping` for both grease trap and lift station, so it can no
longer split `PUMPING_GT` from `PUMPING_OTHER`. Passing `service_type` again repaints ~1,006 Calendar
chips silently.

**Full spec — read it before touching either name:**
[docs/reference/service-type-vocabulary.md](docs/reference/service-type-vocabulary.md).

🛑 **A visit's label comes from the catalogue, in every writer (2026-11-06, Trello #177, Fred: "All lines now").**
`webhook-jobber` v152 reads `public.service_line_items` by the rule `ops.v_calendar_visit.service_label` uses (schedulable
first, the lowest code with a label; fees never decide) instead of its old list of 10 codes. Never add a hand-typed code
map back. A new line's label goes in the catalogue row. No backfill: an old Jobber-made visit changes only when Jobber
sends it again. Section 9 of that spec; check `scripts/checks/webhook_visit_label.mjs`.

### 🛑 A BY-HAND `visits.visit_status` WRITE PUSHES TO JOBBER — SUPPRESS IT (2026-09-17)

`public.visits` carries **`trg_push_visit_update` → `fn_push_visit_to_jobber`**, whose `WHEN` fires on any
`visit_status` change for `source IN ('visit-calendar','supabase_cron')`. A `cancelled -> completed` write
computes `op='upsert'` with `changed=['completion']` and `net.http_post`s to `jobber-push-visit`. **On a visit
Jobber no longer has (unlinked, job destroyed), an upsert tries to RECREATE it in Jobber.** Restoring a visit is
not an inert row edit; it is an outbound write unless you stop it.

```sql
begin;
set local app.suppress_jobber_push = 'on';   -- fn_push_visit_to_jobber returns immediately
update public.visits set visit_status = 'completed' where id = ...;
update public.visits set sync_state   = 'confirmed' where id = ... and sync_state = 'pending';
commit;
```

Two more things that bite on the same write:
- **`sync_state` needs a second statement.** The BEFORE trigger `fn_mark_visit_sync_pending` forces
  `NEW.sync_state := 'pending'` on any status change, so it overrides a `sync_state` you set in the same
  `UPDATE`. Put it back in a separate statement (a `sync_state`-only write does not re-fire the push trigger —
  `sync_state` is not in its `WHEN` list).
- **`trg_zz_freeze_line_items_on_complete`** fires on any transition *into* `completed`. It is guarded by
  `NOT EXISTS (line_items WHERE visit_id = NEW.id)`, so it is a no-op on a visit that was completed once
  before — but verify that per row rather than assuming it.

Precedent: audit decision 7 (2026-09-17) restored visits 8025/8107/8108 this way after the pre-v115
`softStatusFlip` rewrote them as cancelled; verified afterwards by `entity_source_links` staying at 0 created
system-wide. ⚠ Those three were then **soft-deleted the same night** (they are 112-YA test rows and Jobber no
longer has their job), so do not read them as live examples — the same suppression was needed for the
`deleted_at` write, because `deleted_at` is in the trigger's `WHEN` list too and computes `op='delete'`. Full record in `Building Apps/Client App/docs/2026-09-18_client-delete-audit.md` §8 decision 7.
⚠ That restore is also the standing example of **per-row evidence deciding**: visit 8020 on a REAL client was
deliberately left cancelled, because a standalone `VISIT_DESTROY` with no cascade and zero photos/manifest/invoice
means a person deleted a mis-completed duplicate. Do not restore a batch because they share a symptom.

### ✅ CALL BEFORE SCHEDULING: a DATELESS "call first" request + an 11 AM Slack post (2026-10-18, `2026-10-18_0245`)

Built from the approved 2026-08-17 design (`docs/superpowers/specs/2026-08-17-call-before-scheduling-clients-design.md`,
Fred 2026-10-18: "go ahead"), after 226-JER Jerusalem Pizza reached 61 days on a 60-day permit with nothing booked: its
Service Agreement, which Diego had made as a reminder, was archived on 2026-10-05 with nothing in its place.
- **`ops.client_call_policy`** (audited, kept BY HAND: spec question 2): client, Service Call `job_id`, services, `cadence_days`,
  `next_call_at`, `paused`, `notes`. One row today: 226-JER, 60 days, job 1623, service 09.
- **`ops.fn_file_due_call_requests()`** (service_role): moves `next_call_at` to the latest LIVE visit + cadence (however that visit
  was booked: the Schedule flow, a New Visit, Jobber), closes an open call request that a later booking answered
  ("Booked: visit N"), and files ONE request through `ops.create_visit_request` (its own checks) **3 days before** the due date,
  title "Call for approval", plain notes (due date, cadence, permit, last service), `call_required = true`.
  🛑 **A request is not a visit: nothing reaches Jobber, no truck, no lateness, no DERM expectation.** That is the whole fix (an SA
  was a commitment used as a reminder). The VERIFY counts `public.visits` and `entity_source_links` before and after.
- **`ops.snooze_call_request(request, date)`** (staff, the Calendar's "Not now"): the date the client gave; the request leaves the
  queue and comes back 3 days before it. Plain messages; dates after today and within a year.
- **`ops.v_client_call_policy`**: the permit ceiling (`permit_max_days`, `cadence_exceeds_permit`) is a WARNING only; it drives
  nothing, and `ops.v_service_due` stays retired (Fred 2026-07-30).
- **The post** (`call-first-reminder` edge fn, cron `call-first-reminder` 15,16 UTC gated to 11 AM ET by
  `public.fn_request_call_first_reminder`, header "📞 Calls before scheduling", as "Visit Calendar", tags Diego, never on a
  test): it calls `ops.fn_call_first_run`, which files what is due, lists the open call requests not announced yet (every open one
  on Mondays, as a digest) and marks them announced. **A pointer, never a task list**: the queue is the truth. A dry run and a
  test change nothing. One `sync_log` row per run (`call_first_reminder`). Check `scripts/checks/call_first_reminder.mjs`.
- To add a client: insert a policy row by hand (its active Service Call job, Service Call services, cadence, the next call date).
  Stop calling: `paused = true` (the row and its notes stay).

### ✅ "UNSCHEDULE" A CALENDAR VISIT = `ops.unschedule_calendar_visit(p_visit_id)`, a request plus a soft delete in one transaction (2026-09-21)

Fred (voice note): the visit drawer's Date & time section gets the same "Unschedule" button the task
drawer has, moving the visit to the To Be Scheduled list. A visit cannot be dateless (`visit_date`
NOT NULL by design, `2026-07-30_1156`), so the RPC (`2026-09-21_0925`) copies the visit into
`ops.visit_requests` (+ services, locations, team, truck, title, notes, and the new column
`unscheduled_from_visit_id`) and then calls `public.delete_calendar_visit`, whose `deleted_at`
transition is what removes the visit from Jobber through the existing push. `authenticated` only.
- **Services:** the visit's own `line_items` rows mapped back to the catalogue by title (that is how
  `create_calendar_visit` writes them); a generated agreement visit has none, so it takes the job's
  schedulable line items (the `client_service_options` code-prefix mapping), its own `service_type`
  first, code 08 left out. An unmappable line item is a refusal, never a silent drop.
- **The list now holds Service Agreement work too** (746 of 763 pending visits are agreement visits),
  so `ops.v_visit_requests` gained `job_kind` ('SA' | 'SC'), `unscheduled_from_visit_id` and
  `unscheduled_from_date` (appended), and `ops.update_visit_request` accepts Service Agreement
  services when the request's JOB is an agreement. `create_visit_request` is unchanged.
- 🛑 **It refuses the LAST future visit of an agreement** (`blocker=agreement_tail`):
  `fn_generate_sa_visits` anchors on max(future visit_date) + frequency, so removing the tail lets the
  nightly run put a visit back on that date while the request sits in the list. A mid-chain gap is
  real until the request is scheduled. Measured at ship: 158 tail visits, 0 inside 60 days.
- Every refusal is `22023`, MESSAGE = the plain sentence the app shows verbatim, DETAIL =
  `blocker=<code> in ops.unschedule_calendar_visit` (the 2026-09-14 operator-message rule). The
  twelve-case matrix (tail, mid-chain, re-run, an SC visit with prices/team/truck/locations, completed,
  cancelled, skipped, closed job, no service, unknown line item, the update_visit_request widening
  both ways, schedule back) ran in a rolled-back transaction before apply; the Jobber side was proven
  live on 112-YA through the app (`Building Apps/Visit Calendar/docs/08-changelog.md` 2026-09-21 (c)).

### 🛑 `service_configs` IS GONE: FREQUENCY, PRICE AND LAST VISIT COME FROM THE AGREEMENT (2026-10-05)

Fred, 2026-10-02: *"we actually are working with the agreement (job) these 'service configs' should be
removed then"*. The table had no writer since 2026-07-14 while the Client App edits `jobs.frequency_days`,
so every reader served a July snapshot (192-FRK's Field Portal permit card: "Every 30 days", agreement 60).
- `customer.permits` reads the job directly (`2026-10-02_1352`).
- The other 13 readers read **`public.v_client_agreement_services`** (`2026-10-02_1414`): one row per
  (client, service_type) from live `Service Agreement%` jobs (catalogue code of the job-scope line ->
  `service_line_items.service_type`, lowest code wins, so 01 grease trap beats 03 grey water),
  `price_per_visit` = that line's price (0 = unknown), `last_visit` = last COMPLETED visit,
  `equipment_size_gallons` = property trap size; `first_visit`, `stop_date`, `material_type` are NULL.
  Owner-rights, service_role only. Column names match the old table on purpose: the readers swapped
  only the relation name, so app column lists did not move.
- Dropped by `2026-10-05_*_drop_service_configs.sql` with `client.service_configs` and
  `ops.service_configs`. Backup: `backups/2026-10-05_service_configs_final_backup.json` (263 rows +
  structure; a DROP leaves no audit row). Six sizes held only there were copied to properties first.
- ⚠ `derm.v_lwt_monthly_rows.gallons_source` still emits `'service_config_size'` for the CLIENT-level
  fallback (now the agreement property / first sized property). Kept for the bot contract.
- ⚠ Dead code still names the table: `scripts/populate/populate.js`. Do not run it.
  (`scripts/sync/cron_generate_recurring_visits.js` was deleted 2026-10-07, timed-jobs move step 0;
  pg_cron `sa-visit-generation` runs `fn_generate_sa_visits`.)

### Soft-delete on visits (added 2026-05-29)

`public.visits.deleted_at TIMESTAMPTZ` is set by
`scripts/sync/cron_jobber_reconcile_anomalies.js` when Jobber returns
"Visit not found" for a stored GID (deleted upstream or converted to a Task).
**Every query against `visits` MUST filter `deleted_at IS NULL`**, otherwise
soft-deleted rows leak back into Calendar / Field Portal / DERM Tracker.

Already patched (2026-05-29): `ops.v_calendar_visit`, `customer.scheduled_visits`,
`public.manifest_pickable_visits`, `public.visits_with_status`.

**Canonical base view (2026-06-24): `public.v_visits_live` = `visits WHERE deleted_at IS NULL`.**
New ops/app views should read `v_visits_live`, NOT bare `public.visits`, so the soft-delete filter
can't be forgotten. FIXED 2026-06-24 (`2026-06-24_v_visits_live_softdelete.sql`): `ops.visits`,
`ops.v_route_today`, `ops.v_service_due`, `ops.v_truck_utilization`, `ops.v_driver_kpi`,
`ops.v_revenue_summary` re-pointed to it; `ops.v_derm_compliance` got the filter in the DERM migration.

Hard-delete is still forbidden in general (Rule 6) — `deleted_at` is the
canonical soft-delete pattern for visits. One-off hard-deletes for clearly
broken rows (e.g. completed-then-rescheduled visits ops cannot operate on)
require explicit Fred sign-off and run via a manual script (see
2026-05-29 visit 5146 009-CN repair for the audited pattern).

### Soft-delete on PROPERTIES (added 2026-08-21) + the two traps that come with it

`public.properties.deleted_at TIMESTAMPTZ` is set by `webhook-jobber`'s `handlePropertyDestroy` when
Jobber reports the property removed. `2026-08-21_0530` added the column, `2026-08-21_1200` taught the
readers about it.

**🛑 THE HARD DELETE IT REPLACED COULD NEVER HAVE SUCCEEDED, AND THAT WENT UNNOTICED FOR THE WHOLE
LIFETIME OF THE INTEGRATION.** Nine FKs point at `public.properties` and five are `NO ACTION`
(`jobs`, `visits`, `quotes`, `notes`, `ops.visit_requests`), so any property that had ever had a job
was unreachable. It was invisible because **real Jobber webhooks had never been accepted at all**:
the handler read a flat payload while Jobber sends `{data:{webHookEvent:{...}}}`, so every genuine
delivery was rejected with an unlogged 400 and the `*/5` poll masked the gap. Both fixed the same day
(`b5b23c0`, `a3dcea3`).

**🛑 TRAP 1: A BILLING PROPERTY'S `entity_source_links.source_id` IS A *CLIENT* GID WITH A
`_billing` SUFFIX. A naive "which of our properties still exist in Jobber" diff retires all 432.**
`public.properties` holds two kinds of row and they point at two different Jobber objects:

| kind | live | `source_id` looks like |
|---|---|---|
| service | 464 | `Z2lk...UHJvcGVydHkvMTIz` = `gid://Jobber/Property/123` |
| billing | 432 | `Z2lk...Q2xpZW50LzQ1Ng==_billing` = the CLIENT gid **plus `_billing`** |

Jobber models a billing address as part of the Client, not as a Property, so there is no Property gid
to store; the suffix keeps the row from colliding with the client's own link. `webhook-jobber` writes
it at `index.ts` (`source_id: ${gid}_billing`).
⚠ **AND THE OBVIOUS DIAGNOSTIC HIDES IT.** Base64-decoding the value prints
`gid://Jobber/Client/91592770` perfectly cleanly, because the decoder stops at the `==` padding and
silently discards the `_billing` bytes that are the entire point. Comparing the DECODED values makes
the two look identical while the stored strings differ. **Compare raw stored bytes; decode only to
read, never to compare.** Measured 2026-08-21: an audit that got this wrong reported
**432 of 432 billing rows as "client gone from Jobber"**. A 100% failure rate is the signature of a
broken comparison, not of broken data. After stripping the suffix: **2**.
✅ Safe by construction: `handlePropertyDestroy` resolves by `source_id`, and a `PROPERTY_DESTROY`
payload carries a Property gid, so it can never match a billing row. Asserted in
`scripts/probes/property_estate_audit.mjs`, which is the re-runnable version of all of this.

**🛑 TRAP 2: DO NOT ADD `deleted_at IS NULL` TO THE VIEWS THAT READ `properties`. Most of them would
DELETE A VISIT, not hide a property.** 30 views read `public.properties`; **7** filter it and **23**
deliberately do not. Two rules decide which:

1. **WORKLIST vs RECORD.** A worklist (things to act on) hides a retired property. A record (things
   that happened) never does. The tempting tier is "app-facing vs internal" and it is **wrong**:
   `customer.work_orders` is customer-facing AND it is the client's DERM compliance history, so
   filtering it would remove completed work orders from a regulator-facing surface because the site
   was later removed in Jobber.
2. **GRAIN.** Most of the 30 reach properties through a `LEFT JOIN` whose grain is a VISIT or a
   MANIFEST, with properties only supplying an address. A `WHERE p.deleted_at IS NULL` there deletes
   the visit. The filter is only safe where properties is the driving table, inside an aggregate or
   subquery that yields a single field, or in a `LEFT JOIN`'s **ON** clause (which nulls the columns
   and keeps the row, which is what `customer.clients` does).

Filtered: `client.properties`, `ops.properties`, `client.clients` (both LATERAL aggregates),
`customer.clients` (ON clause), `public.zones_with_usage` (the count), `derm.v_stamp_clients` (its
`ORDER BY p.id LIMIT 1` address), `client.global_search` (its properties branch).
Not filtered, on purpose: everything else, and `ops.v_depot` / `ops.v_dump_sites` additionally
because each pins ONE property by config or constant, where the right outcome is a loud
configuration error rather than a silently empty view.

⚠ **`authenticated` still holds SELECT on `public.properties` itself**, and `pg_stat_statements`
shows live PostgREST reads against the base table. The base table is deliberately unfiltered so
history and audit keep working, so **any app query written against `public.properties` rather than
`client.properties` still sees retired rows.** That is an app-side change and it is not done.

✅ **THE ESTATE WAS AUDITED BEFORE ANY RECONCILER WAS BUILT (2026-08-21, Fred's instruction).**
Measured against live Jobber: **0 orphans** among 465 live service properties, 1 unlinked legacy
property (304, an INACTIVE client with no Jobber link either), 18 Jobber properties we do not hold
(**all 18 on archived clients**), 2 billing rows whose client is gone, 0 duplicate or dangling links.
**There is no backlog, so a reconciler is not a backfill.** Nothing detects a `PROPERTY_DESTROY` that
is never delivered, so re-run `scripts/probes/property_estate_audit.mjs` rather than assuming.
⚠ Jobber's property delete **cascades to the jobs**, which arrives here as `job_status='archived'`.
That is what keeps a dead site out of the Visit Calendar's New Visit picker (which selects a JOB, not
a property). It is a two-instance observation, not a proven invariant: if a live job is ever found on
a retired property the picker WILL offer it.
🛑 **CORRECTED 2026-09-15: it arrives as `destroyed` FIRST, and eleven objects were treating that as LIVE.**
The cascade reaches us as one `JOB_DESTROY` webhook per job, which sets `job_status='destroyed'` on EVERY job
of the property, including jobs that were already `archived` (112-YA: 1285/1305/1306/1307 flipped archived ->
destroyed in the same second as the two open ones, 1846 and 1849). `archived` comes back only when
**`sync-jobber-job-drift`'s gone-arm** (every 30 minutes at :15/:45, the 14-day recent-terminal arm,
`gone_archived`) asks Jobber for the job by id and gets nothing. **Not the poll**: for JOBS the poll filters
by **`createdAt`**, not `updatedAt` (corrected 2026-09-25: Jobber's `JobFilterAttributes` has no `updatedAt`
at 2026-04-16 or 2026-09-09, so the poll can never see a status change on an existing job; it runs
`1-59/5`), and it never re-pulled the six (their `raw.jobber_pull_jobs` rows date from June and August), and
08-21's "20 minutes later" for job 1848 was simply the 01:45 drift run. So the window is up to 30 minutes,
longer when a drift run fails (10:45 on 2026-09-15 went `partial` on three HTTP 401s from Jobber), and
during it a deleted job read as live to everything that hid only `archived`.
⇒ **THE RULE, shipped 2026-09-15: `destroyed` is terminal wherever `archived` is.** A destroyed job is a
deleted job, strictly more final than an archived one, and nothing in this estate needs to tell them
apart. `2026-09-15_1045` fixed the surface Fred saw (`ops.client_service_options`, the Calendar's New Visit
picker: six cards for two live jobs, Fred: "Now what is this mess?"); `2026-09-15_1100` did the rest
(Fred: "we need to fix that for all the times we delete a property"): `client.fn_client_live_sa_jobs`,
`client.preview_job_action`, `client.recurring_eligibility`, `client.update_client_status(bigint,text,text)`,
`ops.create_visit_request`, `public.create_calendar_visit`, `public.fn_generate_sa_visits`,
`client.v_client_billing`, `customer.clients`, `ops.client_jobs`, `public.v_sa_schedule_gaps`: every
`<> 'archived'` became `NOT IN ('archived', 'destroyed')` with the left operand untouched (NULL semantics
per object exactly as before), bodies spliced from the live definitions with the md5 pinned. Verified on a
rolled-back fixture (112-YA's job 765 flipped to destroyed): no longer a live SA, gone from `ops.client_jobs`,
neither open nor reopenable in `recurring_eligibility`, `customer.clients.service_frequency_days` drops to
NULL, and both `create_calendar_visit` and `create_visit_request` refuse it with "is not an active job".
- **Deliberate exceptions.** `client.recurring_eligibility` keeps `is_closed = (job_status = 'archived')`,
  because its `closed_eligible` list exists to be REOPENED through save-client-job and a deleted job cannot
  be; it excludes destroyed jobs from its scope instead. `closed` was added NOWHERE: whether a closed Jobber
  job may take a visit is a product question, and 0 closed jobs existed. `client.global_search`'s
  `<> 'archived'` is about QUOTES and is untouched.
- **Already right before this:** `public.visits_with_review`, `sync-jobber-job-drift`, `archive-client`,
  `unarchive-client`, `sync-jobber-billing-observe` and `_shared/service-call-job.ts` list archived, closed
  and destroyed together. **One dormant spot left as is:** `jobber-push-visit`'s no-`job_id` fallback filters
  `!== "archived"` when picking a client's single active job; `create_calendar_visit` always sets `job_id`,
  so that arm does not run for Calendar visits.
- **Re-run the sweep before trusting a new consumer of `job_status`:** every view and function whose
  definition matches `['"]archived['"]` and `job` must also mention `destroyed`, or be about something
  other than jobs. Measured after `_1100`: 14 objects know `destroyed`, the only `archived`-only hit is
  `client.global_search` (quotes).
- The Client App still filters `client.jobs` on `job_status <> 'archived'` in at least one of its own
  queries (measured in `pg_stat_statements`), which is app code, not a view; the RPCs it decides with
  (`preview_job_action`, `recurring_eligibility`, `update_client_status`) are covered here.
The 2026-08-21 sentence above measured the END state of the cascade and called it the arrival; the
two-instance caveat stands.

### Jobber PROPERTY sync — enabled 2026-08-04, hourly, and it was dead before that

**Until 2026-08-04, a Jobber-side edit to a SERVICE property address never reached us.** Not slowly —
never. `PROPERTY_UPDATE` had produced **zero events in the lifetime of the system**, so
`public.properties` addresses were frozen at whatever the last manual full sync wrote (2026-05-27).
Found because the DUMP Pompano address was two months stale.

**Why it was invisible.** Two separate mechanisms each *looked* like they covered it:
- `sync-jobber-poll` (the LIVE poll, pg_cron `*/5`) simply had no `properties` entity, and its comment
  said properties "ride webhooks / a daily `--full`". **Both halves were false.** Jobber sends us **no
  webhooks at all** — this poll IS the webhook replacement (ADR 009) — and `--full` lives in
  `scripts/sync/cron_jobber.js`, whose schedule was **retired 2026-06-09**, with no workflow passing
  the flag. (The script is archived at `scripts/sync/_archive/` since 2026-10-07.)
- **BILLING addresses did flow**, because they ride `CLIENT_UPDATE` (`webhook-jobber` ~line 493). So a
  spot check of "do property addresses update?" could come back green off the billing duplicate while
  every service address was frozen. That is exactly how it hid.

**Now:** `properties` is in `sync-jobber-poll`'s `ENTITIES`, pulled as a **full 468-row sweep gated to
one run per hour** (`PROPERTY_SWEEP_MINUTE`), because properties have no `updatedAt` filter to page on.

**Three rules for anyone touching this:**
1. **Dry-run before widening it.** `scripts/sync/dryrun_property_poll.js` computes the exact row
   `handleProperty` would write for all 468 and diffs it against ours. It is what caught the
   name-blanking bug below, and it reported the real blast radius (23 changed, 79 would insert)
   before anything was scheduled.
2. **`?? null` does not catch an empty string.** Jobber returns `""`, not `null`, for an unlabelled
   property, so `name: p.name ?? null` would have overwritten a real name with blank — measured, one
   genuine loss (`"Burger Fi Doral"` → `""`). A blank from Jobber now never overwrites a name we hold.
3. **🛑 THE REPLAY IS CAPPED AT 10/CYCLE, AND RAISING IT FAILS SILENTLY.** Each replayed row is a
   sequential HTTP round-trip. At 40, pg_cron kept reporting `succeeded` and properties kept draining
   (each replay is its own request), but the **outer invocation was killed before writing its
   `sync_log` row** — 3 cycles did real work while logging nothing, so the next reader would see "last
   successful sync 20:05" and conclude the poll was dead. **If you raise the cap, verify a `sync_log`
   row still appears every cycle.** Work continuing while observability vanishes is worse than a
   clean failure.

### 🛑 JOBBER CUSTOM FIELDS HAVE NEVER SYNCED, AND A NAIVE COPY DESTROYS DATA (2026-08-17)

Yannick in Slack: the Grease Trap Size and Client Code custom fields are not reaching us, and the
15-minute crons should be doing it. **The crons are healthy and irrelevant.** Measured: of the six
entities `sync-jobber-poll` pulls, **zero request `customFields`**, and `handleProperty` issues its
own query that does not either. There is no path, so there is nothing to be slow or broken. A cron
audit answers "is the poll running", never "does the poll ask for this field".

**🛑 THE REASON THIS CANNOT BE FIXED BY JUST ADDING THE FIELD TO THE QUERY.** Jobber's numeric
custom field has `defaultValue: 0`, **no null state, and no `updatedAt`**. Every one of 474
properties returns a materialized `CustomFieldNumeric` row, 419 of them reading `0`. **A property
nobody has ever typed into is byte-identical to one a human deliberately set to zero.** So "copy
Jobber's value when it differs from ours" is not a sync, it is a wipe: measured, it would zero
**69 of our properties and destroy 47,732 recorded gallons**, plus overwrite 10 more (9 downward).
⚠ And `??` does not save you the way it does for the name-blanking bug above: Jobber sends a hard
`0`, and `0 ?? null` is `0`. Any guard keying on falsiness drops a legitimate zero too.

⇒ **Change detection requires a stored "last seen" shadow**, which is what
`sync.source_field_shadow` + `sync.fn_shadow_decision` are (`2026-08-17_1636`). Adopt only when
Jobber's current value differs from what we last saw there; unchanged means "not an edit" whatever
the value, so `0 -> 0` can never be copied while `0 -> 190` is. First run seeds silently and adopts
nothing. Both-sides-changed is recorded as CONFLICT and frozen: it is a human question.

**STATUS: LIVE INBOUND SINCE 2026-08-18. LIVE AUTOMATIC OUTBOUND SINCE 2026-09-02 - the sync is now
TWO-WAY (see the block below).** Fred: *"wire it to the
poll."* A Jobber-side edit to the Grease Trap size now reaches `public.properties` on its own,
proven unattended: Jobber was edited by hand, nothing was flagged, and the scheduled `*/5` cron
swept at 01:00 ET, restaged the property, replayed it and adopted 1800 -> 2500 with
`adopted_from`/`adopted_to` intact and its own audit label.

**⚠ UPDATED 2026-09-02 (later the same day) - OUTBOUND IS NOW AUTOMATIC. The sync IS two-way.**
Fred: *"we need a two way with jobber remember, so if jobber have a custom field which we also
manage, we need that to be two way."* An edit made in the Client App reaches Jobber on its own,
**proven unattended in 60 seconds**. Three pieces:
- `sync.outbound_queue` + `trg_properties_enqueue_outbound` (`2026-09-02_1400`) - a trigger records
  INTENT inside the staff member's own transaction.
- edge fn **`jobber-push-custom-field`** (`verify_jwt=true`, pinned in `config.toml`) drains it, via
  four `public.fn_outbound_*` wrappers (`2026-09-02_1500`).
- cron **`outbound-custom-field-push`**, `*/2` (`2026-09-02_1600`).
The manual `scripts/sync/push_custom_field_to_jobber.js` (`c3cf104`) still exists for backfills and
one-offs; it is no longer the only path.

🛑 **THE SUPPRESSION MARKER IS POSITIVE, AND IT IS THE CRUX. Do not "improve" it into a denylist.**
Without suppression the trigger pushes every just-ADOPTED Jobber value straight back, 477 rows wide,
every 5 minutes. The obvious guard - skip when `app_source` is the sync's label - is **incomplete by
construction**: `public.properties` is also written by `jobber-lock-box-import`, `sql` (2161 rows,
117 of which changed the capacity), `probe-smoke-test`, `admin-review`, `visit-calendar` and
`force-adopt-jobber`. A denylist of writers is a list somebody has to keep completing, and the day
it is incomplete a backfill sprays Jobber.
⇒ The condition is **`auth.uid() is not null`**: the write is inside a request carrying a real
person's JWT. Everything else in this estate writes as service_role/postgres with no JWT - the
inbound sync, every Management-API script, every cron - and is excluded **without being enumerated**.
A third app entry point added later is covered automatically instead of silently missed, and no
existing function had to change to make this work.

✅ **Proven in BOTH directions, which is the only reason either number means anything:** an
authenticated write enqueued **2** rows (one per changed field); a service_role write enqueued **0**
with the trigger provably attached and enabled. A negative assertion with no positive control beside
it would have passed just as well against a trigger that does nothing at all.

🛑 **THE ORDER IS THE WHOLE SAFETY ARGUMENT: PUSH -> READ BACK -> THEN RECORD THE SHADOW.**
- Push **without** re-baselining the shadow and the row **freezes on the very next poll**:
  `fn_shadow_decision` sees the source move (`0 -> 403`) and our side move in the same comparison,
  and both-moved is CONFLICT by definition. The push looks successful and silently arms a freeze.
- Record the shadow **first**, then fail the write, and it is **worse than a freeze**: the shadow
  claims Jobber holds 403 while Jobber still holds 0, so the next poll reads the true 0 as a fresh
  Jobber edit and **ADOPTS it over a real capacity.** Silent data loss.
- The mutation's own echo is **not** evidence; the read-back is a separate request, and on a mismatch
  the shadow is not touched.

✅ Verified by re-running the freeze audit rather than trusting the push output: `armed 8 -> 2`,
`IN_SYNC 28 -> 34`, `frozen 0 -> 0`. **The +6 and the -6 are the same six counted two ways.**

⚠ **`0` IS JOBBER'S EMPTY FOR A NUMERIC FIELD, so "Jobber has 0" and "nobody ever filled it in" are
the same state.** That is why `--all-jobber-zero` is narrower than "anything that differs":
overwriting a 0 destroys no information, overwriting Jobber's 2500 with our 1500 can destroy a number
somebody typed on purpose. Standing at 2026-09-02: **67 push-safe, 12 needing a human** (139 ours 294
vs 250, 217 ours 1500 vs 2500, +10), **11 billing rows refused** (they carry a Client gid, not a
Property gid).
⚠ **An "armed" row is not automatically a defect.** All 8 armed before this push carried real
`client-app` edits by real people; CONFLICT would have been the *correct* verdict. Re-baselining
`our_value` to make them look clean would let a Jobber edit silently overwrite a staff entry. Read the
audit history before calling an armed row a bug - the lock box's armed rows were a bad baseline my own
import wrote, these were the world genuinely diverging, and only the history separates them.

**TWO PLACES, AND MISSING EITHER MAKES IT SILENTLY INERT.** The poll does not hand its staged
payload to the handler; it POSTs an id and `handleProperty` re-queries Jobber itself.
- `sync-jobber-poll` selects `customFields` on `properties` **only for CHANGE DETECTION**. Without
  it a custom-field-only edit leaves the staged address bytes identical, the row is never restaged,
  and the handler is never replayed.
- `webhook-jobber`'s `handleProperty` selects them in its own query and passes the value on.

**🛑 THE DECISION AND THE WRITE LIVE IN ONE PLACE: `public.fn_sync_property_custom_field`**
(`2026-08-18_0210`, SECDEF, service_role only). Both the poll and
`scripts/sync/adopt_jobber_custom_fields.js` go through it. **Never write
`grease_trap_size_gallons` from a caller directly**, however small the change looks: a second
assembly of one rule is how every defect below was born. It carries all six guards, including
that a configuration missing from Jobber's payload is a FAILED READ and never an empty field.

**⚠ `p_allow_clear` is FALSE from the poll and must stay that way.** A clearing adopt is the most
destructive write this sync can make.

**⚠ A full-fleet replay is EXPECTED after any change to the poll's `fields` string.** Adding
`customFields` changed the payload bytes of all 476 staged rows at once, so every row flipped to
`needs_populate` and drained at 10 per 5-minute cycle, about 4 hours. That is the shape change, not
drift.

🛑 **AND THE SECOND CONSEQUENCE IS WORSE AND TOOK TWO DAYS TO NOTICE: WIDENING THE `fields`
STRING CHANGES THE QUERY'S JOBBER COST, AND A FULL PROPERTY SWEEP NO LONGER FITS IN THE BUDGET.**
Jobber bills GraphQL against a leaky bucket: **10,000 max, restoring 500/s**, reported live on every
response at `extensions.cost.throttleStatus`. Measured 2026-09-03:

| property page | cost |
|---|---|
| `first:100` WITHOUT `customFields` | **1,005** |
| `first:100` WITH `customFields` | **2,305** |
| `first:25` WITH `customFields` | **580** |

That is **~23 per node**, so page size does NOT change the total: a ~470-property sweep needs
**~10,800, which exceeds the entire bucket.** Smaller pages help only because they take longer in
wall-clock and therefore earn more refill.

**What it cost:** `ca16cf9` added `customFields` at 2026-09-02 09:55 ET and the sweep broke that
hour. Properties went from 23-24 successful hourly sweeps a day to 5-10, and **quotes broke with
it** because `quotes` runs immediately after `properties` out of the same bucket.

```
ET day    prop_ok  prop_ERR  quote_ERR
08-26..09-01  23-24     0        1-6
09-02          10      14         13     <- 10 sweeps before the deploy, 14 failures after
09-03           5      12         13
```

🛑 **AND IT WAS INVISIBLE, BY THE ESTATE'S MOST-REPEATED MECHANISM.** The pull loop read
`try { ... } catch { pulls[entity.name] = -1; continue }`. No message, no status change. **pg_cron
reported `succeeded` and `sync_log` reported `status='success'` throughout**, so Jobber-side service
address edits and BOTH synced custom fields stopped arriving reliably for two days with every
dashboard green. Compare the `pg_cron "succeeded" is structurally blind` rule: this is the same
shape one layer down, produced by the very change that was meant to close a sync gap.

✅ **Fixed 2026-09-03 (v26).** `gql()` now READS `extensions.cost.throttleStatus` from every
response and sleeps for the refill when the balance falls below `THROTTLE_FLOOR = 3500`, retries a
`THROTTLED` error up to 3 times, and properties carries `pageSize: 25`. The pull error is recorded in
`sync_log.details.pull_errors` and any failed pull now forces `status='partial'`.
**Proven against live Jobber before deploying: 494 properties in 20 pages, 10.4s, 4 pacing waits
totalling 3.8s, lowest balance 2,726 of 10,000, zero throttle errors.**

⚠ **So before adding ANY field to a poll entity, price the query.** Send it once and read
`extensions.cost` (`requestedQueryCost`, `actualQueryCost`, `throttleStatus`). `actualQueryCost`
exceeded `requestedQueryCost` by 53% here (1,505 requested vs 2,305 actual), so the estimate Jobber
gives you up front is NOT the number that gets billed.
⚠ **The same `gql()` gained the missing content-type guard** while it was open, so the HTML
"Waiting Room" at HTTP 200 now throws instead of being read as "this entity has no rows". That
removes `sync-jobber-poll` from the list of 10 functions documented above as lacking it.

🛑 **THE SMOKE TEST FOUND THAT THE ADOPT PATH HAD NEVER WORKED, AND AN ADVERSARIAL SWEEP OF THE
RESULT FOUND FIVE MORE. Every one was a COMPOSITION defect: the pieces were individually correct and
individually tested, and nothing had ever run the statement the script actually emits.** Worth
carrying because the checks that passed were not weak ones, they were pointed at the wrong level:
a 16-case truth table over `fn_shadow_decision` and a sentinel lifecycle over `fn_record_shadow`,
both with hand-built arguments, both green while the composed path could not complete.

| defect | why it was invisible |
|---|---|
| adopt passed our POST-adopt value, so `IN_SYNC` (which sits above `ADOPT`) won and the drift guard aborted every adoption | both functions were correct in isolation |
| the drift guard read our value from a minutes-old snapshot, so a concurrent staff edit was overwritten and a real CONFLICT executed as an ADOPT | the guard fired correctly on *shadow* drift, so it looked alive |
| an open `conflict_at` did not freeze the row: an ordinary IGNORE re-baselined it and re-armed a later silent overwrite | `already_in_conflict` was loaded and never read |
| the seed script's `matched` control was a work-queue size, so a fully-seeded fleet reported `BROKEN` and refused to run | it read correctly on run 1, when the queue was full |
| re-applying `2026-08-17_1636` would silently revert the freeze fix | prevented only by an unrelated assertion, i.e. by luck |
| a Jobber non-answer was adopted as "empty"; under `--allow-clear` that is an UPDATE to NULL | checked in aggregate (a 10% tolerance) instead of per row |
| the `--only` flag defaulted to `[0]`, so every run WITHOUT it aborted before deciding anything | `''.split(',')` is `['']` and `Number('')` is a finite `0`; only an absent-flag run could catch it |
| the RPC raised `23502` for every property whose capacity is NULL (353 of 458), so the shadow never recorded | `to_jsonb(NULL::integer)` is SQL NULL, not JSON null, and the caller swallows the error: replay 200, `sync_log` success, dashboards green |

⇒ **When you verify tooling like this, exercise the emitted statement, not the functions it calls.**
The technique that worked: render the real template out of the source file (never retype it), run it
against arranged state in a rolled-back transaction, and **keep the pre-fix version as a control that
must still fail**. Three passing cases proved nothing until the fourth one broke.
⇒ And `public.properties.grease_trap_size_gallons` is **live** (120 changes, 3 `app_source`s,
`client.update_property_capacity` EXECUTE-able by `authenticated`), so any batch write to it needs a
value predicate, not a plan captured minutes earlier.
⇒ **A green pipeline is not evidence the feature ran.** The NULL-capacity defect sailed past a 200
replay, a cleared `needs_populate` and a `success` `sync_log` row, because the caller deliberately
cannot fail the property sync. **Ask what the feature WROTE, not whether the run succeeded**: the
check that found it was "did the RPC record a shadow for all ten replayed properties, or only for
the one that adopted?"
⇒ **And test every BASELINE, not one cell per variable.** Both the `--only` and the NULL-capacity
defects were reachable only from the baseline nobody exercised (flag absent; capacity NULL). The
`2026-08-18_0210` VERIFY shipped ten assertions and every one used a sentinel created WITH a value.

**✅ A SECOND FIELD IS NOW WIRED: `Lock Box/Key` (2026-09-02).** ALL_PROPERTIES **text**, config
**3061112**, into `public.properties.lock_box_key`. Fred asked for it as an editable field in the
Client App property modal, chose mirror-Jobber-but-editable, and it carries the same accepted cost as
the capacity. ⚠ **UPDATED later the same day: that cost is GONE for both fields.** Automatic
outbound went live 2026-09-02 (`_1400`/`_1500`/`_1600` + the `jobber-push-custom-field` edge fn), and
an edit in the Client App now reaches Jobber within about two minutes. Verified end to end on the
lock box specifically: an app-style write of `CRON-OK` on property 10 was carried to Jobber **by the
cron alone**, and the shadow recorded it as a jsonb **string**.
⚠ The one asymmetry, deliberate: **a CLEAR is not pushed.** Emptying the field here saves fine on our
side but does not blank Jobber, because blanking a field from an unattended process is the most
destructive write the path can make and the inbound half refuses the mirror case. Such rows land as
`skipped` in `sync.outbound_queue` with the reason visible in `sync.v_outbound_queue_health`, never
silently dropped. The app's helper text says so.

🛑 **THE POLL WAS THE HALF THAT WOULD HAVE MADE IT SILENTLY INERT, and this is the concrete proof of
the "TWO PLACES" rule above.** The poll's property `fields` string selected **only**
`... on CustomFieldNumeric`, so a Text field serialised into the staged payload as a bare
`{"__typename":"CustomFieldText"}` with **no value and no configuration id**. Read off the live staged
row for property 32 before the fix, which held exactly that, twice. A Lock Box edit therefore left the
staged bytes IDENTICAL, the row was never restaged, and `handleProperty` was never replayed. Wiring
only the handler would have produced a field that looked connected and never moved.

- `handleProperty` now selects `... on CustomFieldText { valueText customFieldConfiguration { id } }`
  in its own query and iterates ONE `SYNCED_CUSTOM_FIELDS` list, so a third field cannot inherit a
  subtly different set of guards. Still bound by GID, never by label.
- `fn_sync_property_custom_field` gained a TEXT branch (`2026-09-02_1000`). It **refuses `N/A`**:
  18 of the 46 populated Jobber values were literally that, and it is the text sentinel for "no lock
  box" exactly as `0` is the numeric one.
- 🛑 **The 28 existing values could NOT arrive through this sync, and that is by design.** With no
  shadow row the first call SEEDs and writes nothing; the second sees an unchanged source and
  correctly calls it "not an edit". **No sequence of sync calls imports an existing value.** They were
  brought in by `scripts/sync/import_jobber_lock_box_key.js`, which is idempotent, pinned to
  `lock_box_key IS NULL` so it can never overwrite an app edit, and records a shadow row shaped like a
  real adoption so the next poll does not re-SEED.
- ⚠ **Adding a column for the Client App is TWO objects.** `2026-09-02_1000` added the column and the
  write path; the app reads the `client.properties` VIEW, which still lacked it, so the published
  modal rendered an empty box over a stored `<017-FIA lock box code>`. Fixed by `2026-09-02_1100`.

**Proven end to end without writing to Jobber** (2026-09-02): property 32 and its shadow were set to
a stale value, its staged row flagged `needs_populate`, and the poll invoked. It replayed the handler,
the sync returned ADOPT, and the column came back to Jobber's `<017-FIA lock box code>` with `adopted_from = STALE-1`,
`adopted_to = <017-FIA lock box code>`, and an `audit.logs` row attributed to `jobber-custom-field-sync`.

⚠ **Bind by configuration GID, never by label.** Four numeric grease-trap fields exist; two differ
only by a capital S and one of those is archived, and "GT size" appears twice.

### 🛑 WE DO NOT SYNC EMPLOYEES FROM JOBBER AT ALL, AND AN UNKNOWN CREW MEMBER IS DROPPED SILENTLY (2026-08-17)

Yannick in Slack: *"for some reason Michael Escobar does not show on calendar, he has been in jobber
for few weeks"*. **It was not a Calendar bug.** There is no employee sync, so a new Jobber team member
never arrives on his own. Employees are hand-created, and that manual step is not written down
anywhere a person would look.

Re-measured against the live code 2026-08-18, not taken from the original migration header:

| | |
|---|---|
| entities `sync-jobber-poll` pulls | `clients`, `invoices`, `jobs`, `properties`, `quotes`, `visits`. **No users.** |
| user handler in `webhook-jobber` | **zero** matches for `USER_UPDATE` / `USER_CREATE` / `handleUser` |

🛑 **AND THE FAILURE IS SILENT, NOT LOUD.** Visits DO pull `assignedUsers { nodes { id } }`, and
`syncVisitTeamFromJobber` does this:

```ts
for (const member of (nodes || [])) {
  const empId = await findEntityBySourceId('employee', 'jobber', member.id)
  if (empId) want.add(empId)              // <-- unknown user skipped, no error, no log
}
await supabase.from('visit_team').delete().eq('visit_id', visitId)   // crew wiped FIRST
if (ids.length) await supabase.from('visit_team').insert(...)
await supabase.from('visits').update({ assigned_driver_id: ids[0] ?? null })
```

With no bridge row the id resolves to null and is dropped. A visit assigned **only** to that person
therefore ends with an **empty `visit_team` and a null `assigned_driver_id`**, which is exactly the
"does not show on calendar" symptom, and it had been true for the weeks he was in Jobber.

**⇒ THE BRIDGE ROW IS THE LOAD-BEARING HALF.** An `employees` row alone puts someone in the Calendar
team picker but still drops every Jobber-side assignment. Both are required:

1. `public.employees` row, `status='ACTIVE'` (the picker lists ACTIVE only), and
2. `public.entity_source_links` (`entity_type='employee'`, `source_system='jobber'`) whose `source_id`
   is the **FULL base64 GID** `Z2lkOi8vSm9iYmVyL1VzZXIv...`, never the bare numeric id from the
   `manage_team` URL. All existing employee links store the full GID.

⚠ **Naming.** Most ACTIVE staff are stored first-name-only (Grecia, Fred, Aaron, Yannick, Diego,
Mark, Anthony); **Michael Escobar is stored under his full name** because Fred named that record
explicitly on 2026-08-18. There is no enforced convention, so match Jobber and do not "normalise" an
existing row on the strength of the majority shape.
⚠ **`employees.full_name` is UNIQUE.** Two people with the same name cannot both exist, and
retiring a duplicate requires freeing the string before the survivor can take it (a rename that
ignores this raises `23505`).

🛑 **DUPLICATE EMPLOYEES COME FROM SAMSARA, NOT FROM PEOPLE DOUBLE-ENTERING, AND IT WILL
RECUR (measured 2026-08-18).** We had two Michaels for a day. Not a fat-fingered picker entry: two
source systems each produced a row for the same human, 67 minutes apart.

| row | created | link | how |
|---|---|---|---|
| 40 `Michael` | 08-17 14:32 ET | `jobber` `gid://Jobber/User/4255910` | `2026-08-17_1210`, `match_method='manual'` |
| 41 `Michael Escobar` | 08-17 15:39 ET | `samsara 60524052` | **`match_method='webhook_new'`, auto-created by the Samsara driver feed** |

**The Samsara feed inserts an employee without reconciling against existing rows**, so anyone who is
both a Jobber user and a Samsara driver can land twice. The correct end state is what Grecia, Mark
and Anthony already look like: **ONE row carrying BOTH a `jobber` and a `samsara` link**, which is
exactly what `entity_source_links` is for. `Mark noltion` (36) and `Anthony Clark` (38) are the
residue of this happening before and being cleaned up the same way: INACTIVE, links moved off.

⇒ Resolved for Michael by `2026-08-18_1545`: samsara link moved 41 -> 40, 40 renamed, 41 retired.
⇒ **The generator is not fixed.** The next person who exists in both systems will duplicate again. ✅ **Superseded: fixed by `935000a` (2026-08-18), deployed.** `webhook-samsara` no longer inserts an employee: an unknown driver is skipped and logged, and a linked one only gets BLANK name/email/phone filled (re-read 2026-10-18).
When it happens, consolidate onto the row that holds the `visit_team` history rather than the newer
row, and move the link rather than re-creating it.

✅ **COVERAGE, measured 2026-08-18: 8 ACTIVE employees, 8 with a Jobber link, 0 without.** Fred's
standing rule: *"all the drivers and team members should have a link to their Jobber reference."*
The `active_without_jobber_link` check at the end of `2026-08-18_1545` is a re-runnable probe for it.

⚠ **This will recur on the next hire.** Nothing detects it: there is no "Jobber has a user we do not"
check anywhere. Until an employee sync exists, adding a driver is a manual two-step, and the symptom
if it is forgotten is not an error but a quietly empty crew.

Worked example, including the 443-visit Jobber sweep used to find every visit he was on:
`docs/migrations/2026-08-17_1210_add_michael_escobar_driver.sql` and `..._1230_backfill_michael_visit_team.sql`.

### 🛑 JOB BILLING COLUMNS: TWO JOBS ARE DELIBERATELY LEFT ALONE, AND THE APP DECIDES BY TITLE (2026-09-07)

`public.jobs.billing_type` / `invoice_frequency` / `invoice_rrule` are **"last confirmed by us", NOT
a live mirror**. The column comment says it: written ONLY by `fn_record_client_job` from a verified
Jobber read, nothing syncs them inbound, and a change made in Jobber's own UI does not flow back.

**2026-09-07: 7 of the 8 live NULL rows were filled** (`2026-09-07_0430`, ids 349/1074/1816/1836/
1838/1839/1840 -> `visit_based`/`per_visit`, a faithful read of Jobber). Two were deliberately NOT,
and **both are Fred's explicit decisions, not oversights**:

- 🛑 **Job 1720 (000-DH Homestead Dump, `99900969`) STAYS `fixed`/`once_closed`. Fred: "leave 1720
  alone."** It looks like a defect (a non-SA-titled job holding `fixed`, the only one of 26) and it
  is inert: **000-DH is OUR OWN DUMP SITE, not a customer**, with **0 invoices ever** against 30 live
  visits. Do not "tidy" it.
- 🛑 **Job 576 (110-CLA, "Quaterly Hydrojet cleaning") is being CLOSED IN JOBBER by Fred.** Do not
  fill its billing and **do not retitle it** (I proposed retitling; that was wrong and is withdrawn).
  It is a stale May job superseded by **1523 / `99900747` "Service Agreement - Auxiliary Line
  Cleaning"**, which is correctly configured (`frequency_days=90`, SA-titled, `visit_based`).
  ⚠ Closing it is not housekeeping: its Jobber `PERIODIC` every-90-days schedule had already issued
  **invoice 2990, $2,475, due 2026-09-13, awaiting_payment**, and would issue the next around
  2026-12-12, five days after the replacement job's own 2026-12-07 visit.
  ⇒ Once archived in Jobber the poll marks it archived and it leaves the live NULL population on its
  own. **No migration is needed to reach zero stranded jobs.**

🛑 **THE CLIENT APP DECIDES BILLING FROM THE JOB *TITLE*, AND OVERRIDES WHAT WE STORE.** Read off the
live bundle (`r_clients._id-C16KdM-s.js`):

```
E  = (title ?? "").trim().toLowerCase().startsWith("service agreement") ? "SA" : "SC"
ot = E === "SC" ? "visit_based" : S        <- the WIRE value, not the stored one
<Radio value:"fixed" disabled:E === "SC">  "Service Calls carry no job line items, so fixed price cannot apply."
```

Billing keys are emitted only when `ot !== stored.billingType || G !== stored.invoiceFrequency`. So
**filling a non-SA job with `fixed` ENABLES Save and makes the patch push `visit_based`: a
zero-click wrong write.** That is why 576 was refused, and why the 7 are safe (after filling,
`ot === stored`, so no billing key is ever emitted for them again).

🛑 **THE APP'S STATED RATIONALE IS CIRCULAR, AND THIS IS THE REUSABLE PART.** "Service Calls carry no
job line items" is FALSE for both problem jobs: Jobber holds a job line item on each (576
"Quarterly Hydrojet Cleaning" at `total` 2475; 1720 "28 - Service Call - Dump" at 0). **Our mirror
shows 0 only because our own reconciler applies `isSA ? nodes : []` and strips non-SA job lines.**
The rule deletes the evidence, then cites its absence as justification. A check run purely against
our own tables therefore CONFIRMS the rule no matter what Jobber holds.
⚠ Neither line is at risk from a save: the line-item delete predicate is scoped to catalogue codes
`01-08` (`/^\s*0[1-8]\s*-/`) and neither name matches.
⚠ **Open question for Fred, not settled:** should that rule key on the TITLE, or on whether the job
carries priced work? Titles are freeform and Jobber-mastered, so it fails silently on a mis-titled
job, which is exactly what 576 was.

🛑 **`public.fn_record_client_job` IS FAIL-OPEN ON IDENTITY. Prefer a direct UPDATE for a backfill.**
A gid resolving to no `entity_source_links` row does not raise: it takes the INSERT branch and
creates a job with `client_id`, `property_id`, `job_number`, `title` and `job_status` **all NULL**,
creates a link for the bogus gid, and returns `created:true`. Proven in a rolled-back probe (jobs
1841 -> 1842, phantom id 1875). **`scripts/backfill_job_billing.js` discards that return value**, so
a phantom job reports as a successful backfill. **Do not run that script**: it also clears
`invoice_rrule` unconditionally and interpolates SQL as strings.

⚠ **TWO GRAPHQL TRAPS when reading billing from Jobber.**
1. The rrule is at **`job.invoiceSchedule.recurrenceSchedule.calendarRule`**. `job.recurrenceSchedule`
   does NOT exist (`undefinedField`), and an errors-only reply has **no `data` key**, so a caller
   reading `res.data.job` sees `undefined` and reports "not in Jobber": a silent no-op that looks
   like a clean run. `scripts/backfill_job_billing.js`'s header claims Jobber "never" exposes the
   underlying RRULE, which is **false**, and that premise is why 576 sat unfilled for four months.
2. **`calendarRule` also exists on `visitSchedule`.** Taking that one writes a VISIT cadence into a
   BILLING column and pushes it to Jobber. For 576, `visitSchedule.recurrenceSchedule` is null and
   the value comes from the invoice side; `save-client-job` already reads the invoice path.

### 🛑 "NOT A REAL CUSTOMER" HAS ONE DEFINITION NOW: `public.non_customer_clients` (2026-09-07)

Fred asked for "a really good systematic way to set an exclude list ... for both 000 clients, which
are dumps", then chose the framing **"not a real customer"** over "dump site". That choice is the
design, because the two are different sets.

**What was there before: FIVE divergent predicates, none agreeing.**

| object | predicate |
|---|---|
| `fn_generate_sa_visits` | `client_code not in ('112-YA','777-YA','000-DH','000-HS')` |
| `v_sa_schedule_gaps` | `('112-YA','777-YA','000-DH')` |
| `dump_route_today` | `client_code NOT LIKE '000%'` |
| `derm.visits`, `manifest_pickable_visits` | `('000-DH','000-DP')` |
| `sync-jobber-billing-observe` | two hardcoded job ids (removed, `08b7ac4`) |

Plus 2 CHECK constraints pinning display strings and a `dump_key`. **13 DB objects touch this.**

**The population is 7 clients in 3 kinds**: `dump_site` 365/76, `test` 381/47/2, `fixture` 561/562.
⚠ The dumps have **0 invoices ever**; the TEST clients hold **20 between them**. So "is a dump" and
"exclude from revenue" point at DIFFERENT ROWS, which is why the table is kinded and not a boolean.

🛑 **THE `000-` PREFIX MODELS DUMPS WELL AND CANNOT MODEL THIS.** It is a genuine reserved namespace
(`clients_active_client_number_uniq` excludes it; `webhook-jobber` calls it "the 000 dump band
(which shares a number by design)"). But 112-YA and 777-YA are test accounts with ordinary codes,
and **"Doug Test" (id 2) has `client_code` NULL**, which no prefix rule can reach.

🛑 **`000-HS` IS NOT A PHANTOM. DO NOT "CLEAN IT UP".** It matches no client row and four of five
reviewers called it a stale ghost. It was staged deliberately: commit `bb3ce7d` (2026-08-03), Fred
verbatim, *"Also add 000-HS to that guard of exclusion list"*, so the guard predates the account.
⇒ That is why `non_customer_clients` accepts a **code without a client_id**, and why
`v_non_customer_clients` resolves membership by `client_id` **OR** `client_code`. A table keyed only
on `client_id` could not hold it, and repointing a consumer at such a table would have SILENTLY
DELETED a guard Fred asked for.

⚠ **`NULL NOT LIKE '000%'` IS NULL, WHICH DROPS THE ROW.** 175 of 475 clients carry a NULL
`client_code`, so every prefix-based predicate silently discards them. Measured: 4 live completed
visits on real ACTIVE clients vanish from `dump_route_today` and `derm.visits` today; **0 are
DERM-required**, which is why nobody has noticed. NOT fixed, recorded so it is not re-discovered.
⚠ Do NOT confuse that with `fn_generate_sa_visits`' own `and c.client_code is not null`, which is
DELIBERATE there and explained in its skip-reason CASE.

**Only ONE consumer was repointed** (`fn_generate_sa_visits`, `2026-09-07_1540`), because Fred named
it. It was a **provable no-op**: only 112-YA and 777-YA have a live SA-shaped job and both were
already excluded, so extending the guard to 000-DP changed no candidate. The VERIFY evaluates the
old and new predicates over the same population and requires equality rather than asserting it.
🛑 **The other four predicates and both CHECKs are deliberately UNTOUCHED.** Two of them SELECT
dumps rather than excluding them, so each is its own decision, and a partial migration means two
sources of truth. Repoint one at a time, with the same equality proof.

### 🛑 The line-item drift reconciler IGNORES ARCHIVED JOBS ON PURPOSE. Do not "fix" it (Fred, 2026-08-03)

**Fred, 2026-08-03: *"leave it, don't extend the reconciler to archived jobs."*** Settled, not deferred.

`sync-jobber-job-drift` builds its candidate set with
`.not("job_status", "in", "(archived,closed,destroyed)")` (in its `index.ts`), plus a 14-day
recent-terminal arm for jobs that went terminal in our DB but are still open in Jobber. Four archived
jobs (**10000171, 10000188, 2505, 10000196**) therefore hold stale line-item rows that will **never**
converge, and that is the correct outcome:

- Measured: those four appear **0 times** in `ops.client_service_options`, which filters
  `job_status NOT IN ('archived','destroyed')`. **No app surface reads them.**
- Widening the sweep adds a Jobber API call cost to **every 30-minute run, forever**, for records
  nothing queries. The reconciler is already the object of a measured throttling budget (see the
  BATCH / LINE_PAGE cost math in that file's header).
- **10000196 drifts in the OPPOSITE direction** (4 job-scope rows on our side, 5 in Jobber). It is
  pre-existing, it is not evidence the exclusion is wrong, and it is inert under the same decision.

⚠ A related trap in the same area: **never dedupe `public.line_items` DB-side.** The reconciler
multiset-diffs against Jobber and re-inserts within 30 minutes. And the duplicate groups still visible
on **live** jobs are faithful mirrors of Jobber's per-visit overrides, not orphans. Full workings:
[`docs/audits/2026-08-03_qty0_orphan_cleanup_and_source_fix.md`](docs/audits/2026-08-03_qty0_orphan_cleanup_and_source_fix.md).

### ⚠ ACCESS HOURS: the store is `properties.access_schedule` (jsonb), 24h `"HH:MM"`, and it is now CHECKed (2026-08-19)

Fred asked whether access hours should be stored 24h or 12h. **24h, and it is not really a choice:**
12h sorts wrong lexically (`"9:00 PM" < "9:00 AM"`), needs parsing on every read, is locale-dependent,
and breaks the `::time` casts queries use. **12h is a display concern only** — the Visit Calendar
converts at render (its CLAUDE.md rule 9).

**Where it lives, which is not where people look.** `public.properties.access_schedule` is **jsonb**,
per-day `{"mon":{"open":"21:00","close":"06:00"}, …}`. The flat `access_hours_start` / `access_hours_end`
you see on `client.properties`, `ops.properties`, `ops.v_calendar_visit`, `ops.v_route_today` and
`ops.v_service_due` are **DERIVED** (`public.fn_sched_open/_close/_days`) — the legacy trio was dropped
from the table on 2026-08-10. Read the derived pair; **write only `access_schedule`.**

⚠ **`text` vs `time` is MOOT here** — the values live *inside* jsonb, which has no `time` type. The only
reason to want one is to stop malformed values, and that is what the constraint now does.

**`properties_access_schedule_shape_chk`** (`2026-08-19_0130`) pins every day entry's `open`/`close` to
24h `"HH:MM"` via `jsonb_path_exists` + `like_regex`. Measured before applying: 901 properties, 199 with
a schedule, **0 would fail**, so it is **VALIDATED**, not NOT VALID. Mutation-tested with a 17-case
truth table, all correct.

- **Accepts:** NULL · `{}` · same-day · **overnight (`open > close`, 1,006 of 1,331 entries — 76%)** ·
  the `00:00`–`00:00` "All day" sentinel (32 properties / 222 calendar visits).
- **Rejects:** 12h `"9:00 AM"` · hour 25 · minute 75 · single-digit hour · truncated minutes · json
  null · missing key · number instead of string · `"HH:MM:SS"` · array · one bad day among good ones.

🛑 **THE REGEX IS DUPLICATED ON PURPOSE — CHANGE BOTH TOGETHER.** `client.update_property_operational`
is the **only** function that writes this column and it already validates the identical pattern (plus
the day keys, which a CHECK cannot do: set-returning functions like `jsonb_object_keys` are illegal in
a CHECK). **The constraint is not for that path — it is for the BYPASS path**, and that is not
hypothetical: `app_source='sql'` was the single largest writer in `audit.logs` over the preceding 12
hours at **314 rows**. A migration, script or console query reaches the column without the RPC.

⚠ `jsonb_path_exists(jsonb, jsonpath)` is IMMUTABLE and legal in a CHECK; its `_tz` sibling is STABLE
and must never be used there.

⚠ **Overnight is IMPLICIT and no column type would capture it.** `close <= open` means "into the next
morning" — correct for the commercial night routes, and 76% of the data. It is a semantic gap, not a
type gap, so every consumer computing "is arrival inside the window" must handle wraparound. Also
measured: **0 properties currently vary hours by day**, so the derived flat pair is lossless *today* —
but lossy by construction the moment one does.

### ⚠ CACHE INVALIDATION IS A DB TRIGGER SENDING A PRIVATE BROADCAST — AND IT FAILS SILENTLY

`public.tg_broadcast_inval`, attached as `zzz_broadcast_inval` on **`visits`, `clients`,
`derm_manifests`, `manifest_visits`, `address_row_map`**, calls
`realtime.send(payload, 'inval', 'inval:'||tg_table_name, true)`. The Visit Calendar subscribes to those
private `inval:*` channels and refetches on receipt. **No app subscribes to `postgres_changes`.**

🛑 **The trigger body is wrapped in `exception when others then null`.** A broken send logs **nothing**
— no error, no failed request, no audit row — and the apps simply stop refreshing. Verified working
2026-08-18; re-verify by calling `realtime.send(...)` directly as `postgres`, which is the real path and
**writes no row**.
⚠ `realtime.messages` has exactly one policy: `app_inval_read`, **read-only**, `using (topic ~~ 'inval:%')`.
Clients receive and cannot send, so a broadcast attempted with a user token returns **202 Accepted** and
is silently dropped. 202 means accepted for delivery, not delivered.

### Truck names are NOT people
**Moises, David, Goliath** — trucks. **Cloggy** — truck (only daytime-only one). Never respond to "David did the visit" as if David is a person without checking [docs/operations.md](docs/operations.md#truck-name--person-name).

### Overnight shifts → the operating-date rule (visit_date = ET CLOCK date; 06:00 cutoff REMOVED 2026-07-02)
Commercial overnight routes run ~8 PM into the next ~6 AM, but **`visit_date` is simply the ET CLOCK date of `start_at`**: `(start_at AT TIME ZONE 'America/New_York')::date`. The "operating night / which-shift" idea is **metadata for understanding only and does NOT move the date** (Fred 2026-07-02); this matches Jobber. ONE canonical derivation, shared by `webhook-jobber.operatingDateET`, `scripts/lib/operating_date_et.js`, and the live DB BEFORE trigger `fn_reconcile_visit_operating_date` (Branch 3 = `visit_date := (start_at AT TIME ZONE 'America/New_York')::date`).
- `start_at` NULL → all-day; `visit_date` stands (authoritative).
- otherwise → `visit_date` = the ET clock date of `start_at`. An early-AM (00:00 to 05:59 ET) visit KEEPS its own clock date (a 2 AM ET visit on Jun 30 is `visit_date` = Jun 30, NOT the prior night).

⚠ **The old 06:00-ET "operating night" cutoff (early-AM shifted to the PRIOR date) was REMOVED 2026-07-02.** Do NOT reintroduce it, and do NOT flag a correct early-AM `visit_date` (which equals its ET clock date) as a timezone bug. Two traps that caused the 2026-07-09 ±1-day oscillation: (1) a raw UTC slice `startAt.slice(0,10)` is +1 day for evening-ET visits (20:00 to 23:59 ET = 00:00 to 03:59 Z next day); (2) re-adding the 06:00 cutoff. Never write `visit_date` standalone: co-write it with a `start_at` change, or write `start_at` and let the trigger derive it. Full spec: [docs/reference/operating-date-rule.md](docs/reference/operating-date-rule.md).

**Consequence for the apps (Calendar):** the Calendar / `visit_date` = Jobber's clock date for BOTH evening and early-AM visits (they agree). There is no longer an intentional early-AM "prior night" gap.

**Safeguards (2026-07-01):** the BEFORE trigger `trg_aa_reconcile_operating_date` keeps the `visit_date`↔`start_at` pair consistent both ways (start_at write → derive date; pure date-drag → move start_at's day, keep the ET wall-clock). The old `handleVisit` +1 bug (took the UTC date-slice) is fixed; `ripple_reschedule_visit` now shifts days in ET (DST-safe). Always query with `visit_date` explicitly. Full spec: [docs/reference/operating-date-rule.md](docs/reference/operating-date-rule.md).

### `clients.status` values
`ACTIVE`, `RECURRING`, `PAUSED`, `INACTIVE`. AT's old `Recuring` (one r) was a typo — normalized 2026-05-13. populate.js + ops views all use `RECURRING`.

**🛑 `clients.status_source` ('jobber' | 'manual') GATES THE POLL'S REACTIVATION. Do not remove it or
"simplify" the branch (2026-08-13).** `webhook-jobber`'s `handleClient` reactivates any client it finds
INACTIVE-and-not-archived. That is correct for a Jobber unarchive and **wrong for a deliberate
deactivation**: setting a client INACTIVE in the Client App was silently undone by the next `*/5` poll,
landing as an ordinary `app_source='jobber'` audit row with **nothing to announce it**. Jobber has no
idea we changed anything, so there is no upstream signal to read — the intent has to be stored here.
`client.update_client_status` writes `'manual'`; the branch now skips those rows. This is the same pin
`client_class_source` already provides for `client_class`, honoured a few lines above in that same
function — **do not invent a second mechanism for the next column that needs it.**

⚠ **Only the reactivation branch is gated.** `c.isArchived` still forces INACTIVE, because there both
sides agree. ⚠ **And a status that arrived FROM Jobber stays `'jobber'`** — the pin protects human
answers, not every INACTIVE row.

**How it was proven, because the obvious test gives a false pass:** flag the client's own
`raw.jobber_pull_clients` row `needs_populate` and invoke `sync-jobber-poll`, so the poll signs and
POSTs the `CLIENT_UPDATE` itself. Then A/B the SAME row on `status_source` alone — unpinned reverted in
6s, pinned held. **Two controls are required**: the staged payload must carry `isArchived=false` (or the
archive branch is what held it), and `needs_populate` must go `TRUE → FALSE` (or the replay never ran and
"it stayed INACTIVE" proves nothing). Migration `2026-08-13_0130`, commit `b875064`.

**⚠ `status='RECURRING'` does NOT mean the client generates visits.** Visit-gen keys off the JOB, not the client flag: a client generates SA visits only if it has an active, `frequency_days>0`, non-`[OLD]` `Service Agreement%` job carrying a **physical-service** line item (any SA/SC code **except 08**). Code 08 is excluded in the `public.fn_generate_sa_visits` job predicate (it lived in `generate_service_agreement_visits.js` until the 2026-08-01 port), which keys on `service_line_items.reason IN ('Service Agreement','Service Call') AND code <> '08'` (Fred/Yan 2026-07-02; code 08 wrongly had `service_type='WD'` — the legacy code, today `'Warranty of Drainage'` — so the pumping default made phantom visits). So a Warranty-of-Drainage-only client (code 08 + fees 25/26) **correctly has zero SCHEDULED recurring visits even while `status='RECURRING'`** — don't flag it as a scheduling gap.

> 🛑 **CORRECTED 2026-07-31 (Fred) — "code 08 generates NO visits" was too strong and this file used to say it.** The accurate rule is **no RECURRING visits**. Read it the old way and a legitimate warranty visit looks like corruption to the next person auditing.
> **What Warranty of Drainage actually is:** a **subscription** — the client pays a recurring fee so that, *in addition to* their regular scheduled visits, we come out if they think their grease trap is clogged. **That call-out IS a real visit**, booked ad-hoc as a **Service Call, normally at $0** because the subscription already covers it. Live examples: `132-PUM` and `021-GRA` carry **$0** visit-scoped 08 lines; `191-TEN` bills its warranty visits at **$120** each (a sanctioned variant — Fred 2026-07-31).
> **THE PRECISE RULE — it differs by LEVEL, and conflating the two is the trap (measured 2026-07-31):**
> | level | rule | evidence |
> |---|---|---|
> | a **WD-only JOB** (line 08 + fees only — the TCE shape) | **has NO visits at all**, recurring or ad-hoc | **71 of 71 such jobs carry 0 alive visits** |
> | code 08 as a **LINE ITEM on a visit** | **legitimate** — this is the call-out | 14 rows; they sit on *pumping/cleaning* jobs ("Grease Trap Pumping & Warranty" etc.), never on a WD-only job |
> ⇒ So "a WD-only job should have no visits" is TRUE and safe to assert. "Code 08 never appears on a visit" is FALSE and would delete real call-outs.
> ⇒ **`service_line_items.code='08'` is correctly `schedulable = true`. Do NOT "fix" it to false.** Besides being semantically right, `save-client-job` refuses any line item with `schedulable=false`, so flipping it would stop Warranty of Drainage being addable to a job at all. The no-recurring rule lives in the generator predicate, which is the right place for it.
> **Why TCE has a WD-only SA job:** they are invoiced for the warranty on a fixed day on its own cadence, so it is its own job rather than a line on their visit-generating SA. Both shapes are legal: WD as its own job, or WD as a line item inside an SA job alongside 01/02/04 — in the latter case the prices split by code (01-04 Pumping, 05-07 Cleaning, 08 Warranty). See [[project_client_app_billing_model]]. To confirm whether a client should get recurring visits, check its actual non-08 SA/SC line item (+ Yannick's SA-build list, which is no longer in Airtable since the 2026-07-24 retirement: ask Fred or Yannick for the current copy), not the status flag.

**⚠ `clients.status` itself is NOT authoritative for "recurring."** It flip-flopped via competing sync writers: an Airtable-`Recurring` mirror versus an ACTIVE-reset (True Barista's status ping-ponged ACTIVE↔RECURRING ~7× in May 2026, landing RECURRING by chance). The Airtable writer is gone since the 2026-07-24 retirement, so the value no longer moves on its own, but the values it left behind are still untrustworthy. **Authoritative rule (Fred 2026-07-15): a client is recurring ONLY if it's on Yannick's SA-build list OR Fred set it explicitly.** `clients.status = 'RECURRING'` but absent from that list ⇒ a *discrepancy*, not a recurring client (e.g. True Barista 209/212/213-TRUE, no SA job, one-off visits only). Many of those RECURRING values were mirrored from Airtable before it was retired; do not go looking for Airtable to confirm one, it is gone.

**✅ BUT A CLIENT-APP JOB ACTION IS NOW AN AUTHORITATIVE, DURABLE DRIVER OF `clients.status` (2026-09-01).**
The Client App's confirmed job-action dialogs (create/reopen SA → RECURRING, close last SA → ACTIVE,
close SC → INACTIVE via `archive-client`, reactivate → ACTIVE via `unarchive-client`) all write through
`client.update_client_status`, which pins **`status_source='manual'`** — so the `*/5` poll does not
re-decide them. This does **not** contradict the 2026-07-15 rule: an explicit app SA action IS "Fred/staff
set it explicitly", and it is the sanctioned *new* way to make a client RECURRING (alongside Yannick's
SA-build list). The caveat above is about **legacy** values the retired Airtable sync left behind; a
NEW app-driven change is trustworthy and durable. The transition each action produces is computed once by
the read-only `client.preview_job_action(client_id, job_id, action)` RPC (`2026-09-01_1630`), so the app
dialog and the write cannot disagree. App-side contract: `Building Apps/Client App/CLAUDE.md` rule 2n +
`docs/08-changelog.md`. Spec/plan: `docs/superpowers/specs/2026-09-01-client-job-status-lifecycle-design.md`.
⚠ **`archive-client` can be refused by Jobber** — a client with open quotes / work requests / unpaid
invoices cannot be archived (not just open jobs). **Quotes cannot be cleared FROM THE CLIENT APP**
(Jobber has no quote archive/delete/convert mutation), so a client with an open quote needs a human in Jobber; invoices (not drafts) and
work requests can be cleared since `archive-client` v15 (draft invoices still have to be deleted in Jobber), see the CHANGED 2026-09-25 block below. (Quotes ARE resolvable *there*, by
archive/convert/delete; `countArchiveBlockers` treats `quote_status IN (archived,converted)` as
resolved. "Quotes have no archive path" was an earlier imprecision — the correct statement is "our app
can't clear them".) It returns a structured `archive_blocked_preconditions` error
`{code, blockers:[{category, source, count}], jobber_error, message}` — categories are `work_requests`
/ `quotes` / `invoices`, and a count is **omitted, never zeroed**, on a read error. See
[[reference_jobber_client_archive_needs_quotes_invoices_cleared]] in memory and the consolidated
as-built reference `docs/reference/client-job-status-lifecycle.md`.
✅ **CHANGED 2026-09-25 (`archive-client` v15, `8d3a8b3`): invoices and work requests CAN now be
cleared from the app, and the check happens BEFORE any write.** Fred: *"is there a way for it to show a
confirmation dialog saying ... 'Close invoice' or 'Archive Quote' and continue the process"*, then chose
to add Invoices R+W / Requests R+W / Quotes R to the Jobber WRITE app (`jobber_write`, 2600594d) and to
offer **Mark as bad debt** and **Void** (Void since v17, below). What shipped:
- On `action:'archive'` the function reads the client's quotes, requests and invoices from Jobber
  (`readLiveBlockers`) **before closing any job**, and refuses `archive_blocked_preconditions` with
  `live: true`, `open_jobs`, and per-item `gid` + `actions` unless every blocker is covered by the
  caller's `resolve: [{gid, action:'bad_debt'|'void'|'archive', void_reason?}]`. So the half-archive shape (every job closed,
  then Jobber refuses: 176-SOU 2026-09-22, 201-ALA 2026-09-25) cannot happen once the scopes are in.
- Each confirmed item is changed Jobber-first (`invoiceClose BAD_DEBT`, `requestArchive`) and the
  FRESH re-read decides (`unverified` when the re-read fails); the status reason gets "Cleared in Jobber
  first: ...", length-checked BEFORE the first write because `update_client_status` refuses over 500.
- 🛑 **Quotes still cannot be cleared from here**: Jobber has no quote archive/delete/convert mutation at
  any API version (introspected 2026-04-16 and 2026-09-09). Draft invoices must be deleted in Jobber.
  ⚠ Corrected 2026-11-13: `quoteArchive` IS in the live schema at both versions today. Tried on a DRAFT quote of
  112-YA it was refused ("This quote cannot be archived"); it was not tried on a quote that is not a draft. So a
  draft quote still needs a person in Jobber, and whether a sent or approved quote can be archived from here is
  open. There is still no quote delete, and no way to send, approve or convert one. The whole trial (41 billing
  mutations on 112-YA): `Building Apps/Ops Portal/docs/specs/2026-11-13-jobber-billing-what-we-can-do.md`.
- ✅ **Void IS offered since v17 (2026-09-25, `44323ed`)**, after the invoice sync learned to store
  `voided` (below). An unpaid invoice's `actions` are `["bad_debt","void"]`. `void_reason` is one of
  `DUPLICATE_INVOICE | CREATED_IN_ERROR | CLIENT_REQUEST | OTHER` (default OTHER, anything else refused);
  it becomes `invoiceVoid(id, input:{voidReasonCode, voidReasonDetails})`. 🛑 **The mutation AND its
  verify re-read both run at API 2026-09-09**: at 2026-04-16 the re-read says `awaiting_payment`, so the
  function would report a successful void as failed. The status reason reads
  "invoice #N voided ($x) (client request)".
  ✅ **PROVEN FROM THE LIVE DIALOG ON 112-YA, 2026-09-25 ~21:22 UTC (Fred-approved).** [TEST] invoice #3248
  voided through the header Archive dialog: one call with `resolve:[{gid, action:'void',
  void_reason:'CREATED_IN_ERROR'}]` + `close_jobs:true`, `status_after:'voided'`, 3 jobs closed, archived in
  5.2 s, ledger #102. Restored by `unarchive-client` + `jobReopen`; three read-only verifiers found every
  business field back to baseline. Record: `Building Apps/Client App/docs/08-changelog.md` 2026-09-25 (g).
  ✅ **A void made through the API DOES move the invoice's `updatedAt` and DOES fire a real `INVOICE_UPDATE`
  webhook** (#3248: 21:19:35 -> 21:22:08; real nested webhooks 410333/410334 13 s later wrote `voided` through
  handleInvoice). A plan reviewer had concluded the opposite from #3247 and predicted voids would wait up to 6 h
  for the drift run; the live run refuted it (#3247's 19:44:37 webhook was most likely its void). Not observed:
  a void made in Jobber's own screens.
  ✅ **Two pre-existing races seen in the same run are FIXED (webhook-jobber v121, 2026-09-25 ~23:57 ET):**
  the blind `JOB_CLOSED` flip, and the invoice/visit line-item delete-then-insert. See "JOB_CLOSED RE-READS
  JOBBER" and "LINE-ITEM REWRITES ARE ATOMIC" in the Jobber section below.
- **Without the new scopes nothing changes**: Jobber answers "An object of type Quote was hidden due to
  permissions" for a client that HAS quotes (measured on 201-ALA), `readLiveBlockers` reads that as
  `no_scope`, and the previous path runs. A client with none returns an empty list and no error.
- ✅ The Client App ships the per-item actions (Mark as bad debt, Void invoice with a reason, Archive
  work request) and sends ONE call with `resolve` + `close_jobs` (Client App CLAUDE.md rule 2n).
- ✅ **PROVEN END TO END ON 112-YA, 2026-09-25 ~15:47 ET (v16, Fred-approved).** With blockers present
  and `close_jobs:true` but no `resolve`, it refused and **Jobber still showed all 3 jobs open** (the
  201-ALA shape cannot recur). With `resolve` it archived a [TEST] request, marked [TEST] invoice #3246
  bad debt, closed the 3 jobs and archived the client in **4.0 s**, ledger row #100 carrying "Cleared in
  Jobber first: ...". This proved the one thing only a write could: bad debt + an archived request DO
  clear Jobber's archive block. Restored by `unarchive-client` + `jobReopen` on the other two jobs; the
  SA came back `active` this time, not `requires_invoicing`.
- 🛑 **AT API 2026-04-16 A VOIDED INVOICE READS `awaiting_payment` WITH A 0 BALANCE** (voided [TEST]
  invoice #3247 on 112-YA; at 2026-09-09 it reads `voided`). Two consequences: (1) v16 reads the
  live-blocker INVOICE list at 2026-09-09, or a hand-voided invoice would show as a blocker offering bad
  debt (v15 had that bug); (2) our invoice sync stored every voided invoice as `awaiting_payment`,
  `outstanding_amount = 0` (#3247 synced exactly so). ✅ **FIXED 2026-09-25 (`44323ed`)**: migration
  `2026-09-25_1650` adds `'voided'` to `invoices_invoice_status_chk` (and the rule-8 audit trigger
  `audit_invoices`, which the billing table never had); `webhook-jobber` handleInvoice (v120) and
  `sync-jobber-invoice-drift` (v4) now read at 2026-09-09. #3247 is stored `voided`; the drift sweep
  adopted 0. Census before the change: 2,674 Jobber invoices read at 2026-09-09, exactly ONE differed
  (the test invoice).
  🛑 **The two readers must stay on the SAME version.** Move one back and the other rewrites the old
  reading within 6 hours (drift runs `25 */6` UTC). Every other `gql()` call in `webhook-jobber` still
  reads at 2026-04-16 on purpose: only the invoice read moved.
  ⚠ **Open for Fred:** `client.v_client_billing` and `ops.v_revenue_summary` do not yet say how a
  `voided` (or `destroyed`) invoice counts. #3246 (bad debt) and #3247 (voided) remain on 112-YA in
  Jobber as test artefacts: Jobber has no invoice delete mutation.

🛑 **`jobs.job_status` IS A PURE MIRROR OF JOBBER — it does NOT self-correct via the `*/5` poll
(measured 2026-09-01).** The poll copies Jobber's `jobStatus`; it never derives one. Surfaced by the
112-YA archive→reactivate round-trip: a closed-then-reopened Service Agreement comes back
**`requires_invoicing`**, not its prior `active` — Jobber holds it there because the job carries
completed, unbilled work ($207.06 on that SA), and it clears to `active` only when that work is invoiced
in Jobber, **not on a timer** (confirmed over ~10 poll cycles / ~53 min: Jobber stayed put and the DB
row's `updated_at` never moved because the poll never had a changed value to sync). It is **functionally
inert**: `fn_generate_sa_visits` keys on `job_status NOT IN ('archived','destroyed')` (not `= 'active'`), and
`frequency_days` + `jobType=RECURRING` survive the round-trip, so the SA still generates visits. Do not
expect a poll to fix it, and do not invoice to tidy it (billing = Jobber-mastered). Full E2E + finding:
`docs/reference/client-job-status-lifecycle.md`.

### GDO permits — location-bound (added 2026-05-25, per Fred)

A GDO (Grease Disposal Operator permit) is issued by Miami-Dade DERM to a **physical
location**, not the business operating there. If a property changes hands (Yan's
Restaurant → Fred's Restaurant at the same address), the GDO stays — same number, same
max-frequency, same PDF. Beyond the permit number, a GDO carries the city-mandated
**max service frequency** (e.g. "GT must be pumped at least every 90 days") and the
**expiration date**.

**Schema**: a permit is a row in `public.gdos` (`gdo_number`, `permit_document_path`, `property_id`,
`client_location_id`, `max_frequency_days`, `permit_expiration`, `status`). Background:
[operations.md → GDO permits](docs/operations.md#gdo-permits--bound-to-location-not-client-per-fred-2026-05-25).

**🛑 A GDO NUMBER DOES NOT CHANGE ON RENEWAL. AN EXPIRED PERMIT KEEPS ITS ROW (Fred, 2026-08-24).**
Verbatim: *"even if a GDO expires their numbers doesn't changes on renewal, so even if it's expired
keep it until the next GDO updates it, but it's number will not change unless the physical address
of the place changes."*
⇒ `permit_expiration` in the past is **not** a reason to deactivate a permit, drop its printed row
from a DERM address sheet, or withhold it from a filing. `status` decides inclusion;
`permit_expiration` is a fact about the paper. Live example: 242-WYN's **GDO-14760** (Nino Gordo)
expired 2025-12-31 and correctly keeps row 2 of every sheet it appears on. A tidy-up that expires
stale permits would silently shorten printed sheets.

**🛑 IN A MULTI-TENANT BUILDING, ATTRIBUTE A PERMIT BY THE TENANT, NEVER BY THE ADDRESS.** 241-WYN
(Wynd 27) and 242-WYN (Wynd 28) are two units at the same street address, and **two of Wynd 28's
permits were attributed to Wynd 27 by two separate audits** that verified the permit PDF's Facility
Location against the client's address -- the one field that is identical for both. GDO-13814 was
demoted 2026-06-27; **GDO-16146 survived a "skeptic-verified" full audit on 2026-07-18 and was
demoted 2026-08-24** (`2026-08-24_1530`) on Fred's reading of the Client App. The discriminator is
`gdos.client_location_id` (the tenant), not the address.
⚠ **Three more ACTIVE permit numbers are still claimed by two clients each** and each needs the same
tenant-level adjudication: `GDO-07147` (212-TRUE + 213-TRUE), `GDO-08422` (209-TRUE + 214-MYK),
`GDO-08912` (139-LTG + 144-LTG).
⚠ A client with **zero** permits is a legal state, not a gap: 241-WYN now has none. The form is
built for it -- Section B reads "GDO #", "Facility Name **(if no GDO#)**", "Complete Facility
Address **(if no GDO#)**" -- and the generator renders `greatest(1, permit_count)` = one row.

**🛑 "WHICH GDOs DOES THIS CLIENT PRINT" HAS FIVE IMPLEMENTATIONS NOW, AND THEY MUST STAY IDENTICAL (2026-09-28, the fifth 2026-10-21).**
The fourth is `ops.v_calendar_visit.gdo_permits` (+ the five legacy `gdo_*` columns, now its first element),
`2026-09-28_1515`, whose VERIFY proves it equals `dump_visit_gdo_numbers` on every row.
The fifth is `derm.visits.gdo_number` (the DERM Tracker's Visits row and visit Details): every permit joined `", "`
since `2026-10-21_1715` (Trello YAAcQNtJ). Until then it took the first ACTIVE permit by id with no format check, so
Casa Neos read 1 of its 3 permits after the Oct 20 dump and 057-BAY showed its PSO sewer permit as a GDO (81 rows).
**Standing check: `scripts/checks/gdo_permit_sets_agree.sql`** (derm.visits and the Calendar against
`dump_visit_gdo_numbers` on every live visit, Casa Neos as the positive control; healthy = one row `ok`). Run it after
changing any of the five.
The Manifest Generator's renderer (`unclogme-pdf-service` `pdf_service/app.py` `_active_gdos`: the
client's permits, `status='ACTIVE'`, strict `^GDO-\d+$` after `strip()`, sorted by number as a STRING),
the row count it records (`derm.record_generated_sheet_preview` -> `address_sheet_clients.rows_printed`,
the same predicate in SQL, no trim), and `public.dump_visit_gdo_numbers(bigint[])`, which feeds the DUMP
app's client cards (Fred: *"put the GDO Numbers ... below the title of the client
... if it has no GDO then put No GDO"*, after a driver hand-filed ONE Casa Neos line for its three
permits). Change one, change the other in the same cycle; `2026-09-28_1435`'s VERIFY 4 compares it with
every generated sheet's `rows_printed`.
⚠ **`fn_resolve_gdo_id` / `fn_resolve_gdo_number` are a DIFFERENT question** ("which ONE permit is this
visit's trap") and ignore `status` on purpose. Measured 2026-09-28: for ~20 clients they return a permit
that was DEMOTED because its DERM PDF names another business (083-SHUL -> Pizza Fiore's GDO-12490,
241-WYN -> Wynd 28's GDO-13814). No app shows those any more: the DUMP app since `f5857ac`, the Visit
Calendar since `2026-09-28_1515` (Fred picked "All permits"). Its last caller is `fn_resolve_gdo_number` ->
`public.dump_outstanding_visits`, whose value the DUMP edge fn overwrites. Never feed that resolver to
anything a person reads or copies onto a DERM form.

✅ **THE NAME UNDER A PERMIT NUMBER (`gdos.location_label`) COMES FROM THE PERMIT PDF (2026-10-05).**
Fred: *"just put what the actual PDF shows"* and, for the future, read it from the PDF. The 2026-05-22 DERM
portal lookup had stored the county's facility name on record, sometimes a previous tenant (192-FRK showed
"Cool Wild Company LLC DBA That Cool Cafe"; its permit says "NB2J INVESTMENTS, LLC DBA FRESKO"). 13 labels
were corrected by hand on 2026-10-02 (backup `backups/2026-10-02_gdo_location_label_before.json`).
- Edge fn **`gdo-permit-label`** (verify_jwt pinned, service_role gate) reads "Permit Issued To" (or the
  company line under "PERMITTEE:" on old permits) with `claude-opus-5-5` and writes the label, audited as
  `app_source='gdo-permit-reader'`. **Fired by TRIGGERS** (`2026-10-05_0831`, Fred: "why not just a trigger
  of when uploading the PDF?"): `zz_gdo_permit_label_on_upload` on `storage.objects` (bucket `gdo-permits`,
  insert or overwrite) and `zz_gdo_permit_label_on_path` on `public.gdos` (permit pointed at a new file).
  Both call `public.fn_request_gdo_permit_label_sweep()` (no HTTP call when nothing waits; queued, sent
  after COMMIT) and swallow their own errors so a save or upload is never blocked. Cron
  **`gdo-permit-label-sweep`** is now a DAILY safety net (`11 9 * * *`, 05:11 ET) for failures only.
  ⚠ The storage service DOES fire triggers on `storage.objects` (measured: INSERT, eTag already set,
  `session_replication_role` origin). ⚠ The ledger keys on file CONTENT (eTag): re-uploading bytes a
  permit already read is correctly a no-op, which is how a first trigger test looked like a failure.
  Retry rule: waiting = no read of the current file, or the LATEST read is an error with fewer than 3
  errors in 24 hours (the first rule let an earlier `seeded` row hide a later error for ever).
- **One read per stored PDF**: `public.gdo_permit_label_reads` keys on (gdo, storage eTag); a replaced PDF has
  a new eTag and is read again, so a staff edit in the Client App stands until the PDF itself changes. Three
  errors per object, then it is left alone. Old TIFF scans are recorded `not_pdf` and never labelled.
- Installed with every current PDF recorded `seeded`, so no label moved at install. Then, on Fred's word ("yes
  fill the 113 from their PDFs"), every ACTIVE permit with a PDF was filled (91 + 9 retried after an Anthropic
  credit outage); 7 have no PDF file. Re-read on demand: POST `{gdo_ids:[...], dry_run:true}`. Which models we
  call, with which key, and how to change one safely: [docs/reference/anthropic-api-usage.md](docs/reference/anthropic-api-usage.md).
- Proven 2026-10-05: 22 of 22 PDFs read identically to their extracted text, 3 TIFFs refused, the write path
  on an INACTIVE `[TEST]` permit on 112-YA (gdo 258, left in place), anon refused 401.
- 🛑 Neither backfill script writes `location_label` any more (`backfill_gdos_from_derm_bot.py`,
  `backfill_gdos_from_viktor_lookup_2026_05_22.js`). Do not put a portal facility name back in it.

Nothing writes a GDO number automatically: `webhook-airtable` (which used to) is retired, and
`service_configs` was dropped on 2026-10-05. Permits are entered into `public.gdos`.

### DERM link guards (added 2026-07-07 — read before writing `manifest_visits` or `derm_manifests`)

`public.manifest_visits` is guarded by BEFORE triggers that apply to **every** writer (apps, RPCs, scripts, backfills):
- **`trg_aa_link_same_client`** — REJECTS a link whose visit belongs to a different client than the manifest (the root cause of the 25 cross-client mis-links remediated 07-06/07). The sanctioned co-loaded-ticket path is **`public.file_manifest_on_shared_ticket(white#, client_id, visit_id)`** (files the client's own sibling manifest inheriting the shared sheet docs + links, idempotent).
- **`trg_ab_link_one_white`** — one white manifest # per visit (same-white sibling/consolidated-dump re-links allowed).
- **`trg_ac_link_visit_not_after_dump`** — REJECTS a link whose `visit_date > dump_ticket_date + 1 day` (grease is pumped BEFORE the dump; +1-day grace for dump-ticket entry noise — **NOT for overnight shifts**, which move `visit_date` EARLIER and can never make a visit lag its dump). Blocks the fuzzy-linker "over-attach the client's NEXT visit" class. NULL dump passes.
  - 🛑 **IT GUARDS THE LINK, NOT THE INVARIANT. A LEGAL LINK BECOMES ILLEGAL WHEN EITHER
    SOURCE TABLE MOVES, AND NOTHING RE-CHECKS IT** (found 2026-08-24 validating the LWT endpoint).
    The trigger fires on `manifest_visits` but reads `visits.visit_date` AND
    `derm_manifests.dump_ticket_date`. Both can move afterwards.
  - ⚠ **THE OBVIOUS DIAGNOSIS IS WRONG, AND IT COST ME A MIGRATION DRAFT.** Comparing the link
    timestamp to the visit's CURRENT `completed_at` says "the link was made against a pending visit".
    It was not. `completed_at` had been rewritten twice; the value in the row today is the SECOND
    completion. Reconstructing `visit_status` from `audit.logs` **at the link instant** shows the
    visit WAS completed when linked. **A "state at time T" read from a mutable column is a
    measurement of NOW. Rebuild it from the audit trail or do not claim it.**
  - **What actually happened to visit 6756 / ticket 830673:** linked 2026-07-22 while dated 07-19 and
    marked completed, so every guard correctly passed. On **2026-07-29 13:46
    `jobber-daily-completion-reconcile` REVERSED the completion** (status → scheduled,
    `completed_at` → NULL) because the job had not been done — a Jobber note on 07-20 04:41 reads
    *"Couldn't compete the job because the PTO had broken"*. **That** is when the link became false,
    eight hours before the date moved at all.
  - 🛑 **SO THE VISITS SIDE IS DELIBERATELY NOT BLOCKED, AND DO NOT "FIX" THAT.** The writer is
    an automated reconciler recording the TRUTH that the service never happened; a RAISE there would
    force the DB to keep asserting a service that did not occur, and would stall a cron into
    `public.sync_log`, **which nothing reads**. Measured 2026-08-24: 3 health checks in
    `attention` right now; `rpa-derm-health` has been so for 10 consecutive days after 26
    consecutive clean ones. ✅ **FIXED the same day, see "The health watchdog" below.** ⚠ And `attention` is structurally unusable as a signal, not merely
    unread: it carries no severity and no dedup, so **89% of the last 7 days' attention rows are
    one source** (`jobber_visit_drift`, 161 of 180), which re-reported the SAME unresolvable visit
    every 30 minutes. Across its history 4,408 item-reports describe **105 distinct problems**.
    Health verdicts are **138 of 34,849 sync_log rows (0.40%)**, buried under 21,863 Jobber poll
    records - `sync_log` is a sync JOURNAL and verdicts were put in the wrong table. Also `public.ripple_reschedule_visit` takes
    3,826 of the 4,569 `visit_date` writes and moves a CHAIN (avg 5.67 rows, up to 29), so a
    table-level RAISE aborts the whole ripple.
  - ⚠ **DO NOT "JUST PUT THE CHECK IN `ripple_reschedule_visit`" — IT IS THE ONE PLACE THE CHECK
    CANNOT FIRE.** I wrote that recommendation and it is wrong; the adversarial pass caught it and
    the function body confirms it. Line 19 is
    `IF m.deleted_at IS NOT NULL OR m.visit_status IN ('completed','cancelled','skipped') THEN RAISE`,
    and line 35 filters those out of the chain. **All 690 manifest-linked visits are `completed`**, so
    ripple refuses every one of them. Measured: 579 ripple moves on 157 linked visits, **0 while
    completed.** It only reaches a linked visit AFTER something un-completes it — which is exactly the
    6756 sequence, cron at 13:46 then ripple at 21:34.
  - **THREE app paths actually reach a linked visit's date**, so an RPC-level check must cover all
    three or it is theatre: `/rpc/ripple_reschedule_visit` (579 moves / 157 visits),
    `/visits` — direct PostgREST table writes (136 / 74), and **`/rpc/edit_calendar_visit`** (8 / 7).
    That last one is the dangerous shape: SECURITY DEFINER, `EXECUTE` granted to `authenticated` on
    both the `public` and `ops` copies, writes `visit_date` from `p_patch`, and its ONLY status check
    in 143 lines is `IF v_visit.visit_status = 'skipped'`. It does not refuse completed. Proof it
    reaches completed visits: audit id **22987**, 2026-06-26 14:14 ET, `fred@ayache.com` moved visit
    5836 from 06-24 to 06-21 while it was completed with a tap. It has not yet done so on a *linked*
    visit (0 of 8), but nothing stops it. **The detector is path-independent and covers all three;
    that is why it, not an RPC check, is the thing that shipped.**
  - **Shipped 2026-08-24** (`2026-08-24_1510_manifest_link_completed_visit_guard.sql`):
    **`trg_ad_link_visit_completed`** (no linking a visit that has not happened — defence in depth,
    it would NOT have caught 6756, costs 0 of 690), **`trg_ae_dump_date_keeps_links_valid`** (the
    manifest side; also closes the NULL→value hole `trg_ac` allows), and
    **`derm.v_manifest_link_date_conflicts`** — the detector, and the only thing covering the
    un-completion path. `rpa-derm-monthly` now returns `data_quality.conflicts` + a per-row
    `anomaly`, so the report cannot be filed unknowingly. ⚠ Read `data_quality.checked`: `false`
    means the overlay query failed and an empty list proves nothing.
  - **4 conflicting rows exist** (visits 1265, 1496, 3942, 6756); only 6756 breaks the +1 grace.
    ⚠ **The other three are probably the SAME bug, not overnight shifts.** For each, the other
    DERM-required visits serviced that day went onto a LATER ticket and only the flagged one was
    pulled backwards. And the grace's stated justification does not hold: it cites a 06:00-ET
    operating-date cutoff, but `fn_reconcile_visit_operating_date` was rewritten 2026-07-02 (five days
    BEFORE the guard) to use the plain ET clock date, per Fred's decision that the operating night
    "must NOT move the date" — measured, 1149/1149 visits match the ET clock date and 0 of 320
    early-AM visits are pulled back. **Shrinking the grace to 0 is the open recommendation**; it would
    reclassify those three as violations, so it is Fred's call, not a silent change.
  - ⚠ **It surfaces on a REGULATOR-FACING document.** `derm.v_lwt_monthly_rows` serves these to the
    LWT monthly filing, where they read as waste offloaded before it was collected. NOT clamped or
    hidden: silently correcting a compliance date is worse than printing an odd one.
  - 🛑 **`photos.exif_taken_at` IS NULL ON EVERY JOBBER PHOTO — AND THE PHOTOS ARE STILL DATED.
    DO NOT CONCLUDE "no photographic evidence" FROM THE TABLE.** All 24 photo rows on visit 6756 have
    NULL `exif_taken_at`, `exif_latitude` and `exif_longitude`: the metadata is stripped in transit.
    But the crew's camera app **burns the timestamp and street address into the pixels**, so opening
    the image gives you both. That is how the 6756 question was settled — two photos stamped
    `Jul 19, 2026 at 10:09:03 PM` and `10:22:55 PM` at `701 Brickell Ave, Miami FL 33131`, the second
    showing the interceptor open with a solid grease cap still in it. **Look at the image before
    concluding it cannot be dated.** (Related: `reference_normalising_decode_hides_the_difference` —
    the normalised read hides what the raw one still carries.)
  - 🛑 **AND BEWARE CIRCULAR CORROBORATION IN `derm`.** Three things look like independent
    confirmation of a link and are generated BY it: `derm_manifests.client_id` (tautological —
    `trg_aa_link_same_client` enforces it), the Stamp Studio card (`fn_card_from_link` materialises
    `derm.address_row_map` on link INSERT, leaving `source='derm-link'`, `card_from_link:true` and
    NULL reads), and `derm.v_lwt_monthly_rows` (a view over the link). **Check
    `address_row_map.source`: only `claude-vision-v1` means the paper was actually READ.**
  - 🛑 **6756 IS STILL OPEN AND THE DATABASE WAS NOT CHANGED.** **The DATA question is settled** (photos, the PTO note, the
    reconciler reversal, and a unanimous peer pattern: every other 07-29 DERM visit went onto a load
    dumped 07-30 or 08-04). **What is NOT settled is REGULATORY**: the paper filed with Miami-Dade
    lists 175-PV as a generator, so unlinking makes our DB honest and leaves the county copy saying
    something else. That is Fred's call, plus whether the 2026-07 LWT report already went out. Full
    evidence and the one-statement fix: `docs/audits/2026-08-24_manifest_link_830673_visit_6756.md`.
- **`trg_zz_card_from_link`** (AFTER) — materializes the Stamp Studio card for the (ticket, client) on link.
- `public.derm_manifests` has **`CHECK service_date <= dump_ticket_date`** (grease dumps after service, never before).
- **`derm_manifests_dump_fields_present_chk` (NEW 2026-07-21): `dump_ticket_date` and `disposal_facility_id` may NOT be NULL.** Business rule (Fred): the DERM address manifest is only uploaded *after* it comes back from the city, by Diego, reading the finished paper sheet, so both values are printed on it at creation time. A manifest is born complete; linking visits is a separate later step. The three filing RPCs (`file_manifest`, `file_manifest_on_shared_ticket`, `derm.file_manifest_and_link`) now raise a readable **`22023`** first; a raw write gets **`23514`**. The constraint is deliberately **`NOT VALID`** (7 soft-deleted legacy rows carry a NULL facility) so `VALIDATE CONSTRAINT` fails **by design**, do not delete those rows to make it pass. ⚠ **Two traps when testing this:** (1) "0 NULLs today" proves nothing, that state was manufactured by a backfill of 387 rows on 2026-07-15 plus a *browser-side-only* form check; (2) `fn_derm_inherit_ticket_fields` silently heals a NULL from unanimous ticket siblings, so a random row always looks fine. **Test against a singleton ticket or a fresh number** (15 live rows are singletons) or you get a false pass. Migration: `docs/migrations/2026-07-21_derm_manifest_required_dump_fields.sql`.
- **Soft-deleting a `derm_manifests` row re-points its Stamp cards** (`trg_ad_card_reptr_on_delete` → live (ticket,client) sibling, else NULL) and re-filing re-resolves them (`trg_resolve_card_manifest`) — so a delete+re-file never leaves a Stamp card pointing at a dead manifest (which would make it invisible). Writes only `derm.address_row_map`.

⚠ **Restore/backfill gotcha:** replaying a backup that contains an OLD cross-client pair now RAISES (BEFORE triggers fire before `ON CONFLICT`) and aborts the transaction — filter those pairs out first. Only 1 sanctioned legacy cross-client row exists (815064, pending Diego). Also: `trg_ae_ticket_key_unambiguous` RAISES when a white# collides with an existing yellow-only ticket key (or vice versa) — same filter-first rule for restores.

### 🛑 A MESSAGE AN OPERATOR APP SURFACES IS PLAIN LANGUAGE, WITH NO TECHNICAL WORD (Fred, 2026-09-14)

Fred, on the Stamp Studio banner `cannot mark ticket-835076 complete: needs_snap_then_extent`:
*"they're not semantic, we need to save in the docs that any error message should be semantic with
no tech words."*

When a RAISE, a `hint` column, or a `message` field can reach a person through an app, the
**MESSAGE is a plain sentence saying what is wrong and what to do next, in the operator's words,
describing the interface as it exists today**. The code, the folder, the row id and any column or
function name go to **DETAIL** (`USING DETAIL = 'blocker=' || v_code || ...`), which the apps never
display but the logs keep. Shipped for the Stamp Studio's publish/complete path in
`2026-09-14_0100`: `derm.fn_publishable_hint` (the one place the seven blocker sentences live) and
`derm.set_sheet_completed`, whose refusal now carries the same page-aware sentence as the app's
banner so the two cannot disagree.
⚠ **A sentence is also stale the moment the control it names is removed.** The hints described
"drag every row edge" and "shift-click" for a day after the drag editor was deleted on 2026-09-13.
Removing or renaming a control means grepping every operator sentence that mentions it, in the
same change. The app-side half of the rule is in `Building Apps/DERM Stamp Studio/CLAUDE.md`.

### 🛑 STAMP STUDIO: DRAW THE BANDS IS REQUIRED BEFORE A MANUAL STAMP (2026-10-05)

Fred, voice note: *"before doing the stamp, we need to do the draw the bands ... it's gonna be
required. First ... the limit one ... for know where the blackout can happen, and then we need the
client bands"*, and *"either the AI is gonna do the job, or when the AI cannot do it, we need to do
the draw the bands requirement and put the stamp on it."* Same day: *"remove the Auto Place button
and Re-measure Printed Lines ... any kind of functionality they have"*.

**The order is now LINES, then STAMPS, then the Limit writes itself.** A band could never come
first literally: it is tied to a client only by that client's stamp, and `save_page_geometry`
refuses a page with no stamp (G1/G3). So the person draws the page's printed lines (two Limit bands,
the top and bottom of Section B, and a client band on every printed line between them), which become
the page's ROWS (`derm.page_slots`); each stamp is then dropped INTO a row; and the Limit (the
extent, `page_block_extents`) is written from the rows as soon as a stamp is in one.

| write | function (migration) | what it does |
|---|---|---|
| Save the bands | `derm.save_page_bands(folder, page, source_url, rules, meta)` (`2026-10-05_1310`; a `slot` band follows its row since `2026-11-15_1350`) | `record_page_rules` (human-v1-<ET date>, validator judges) + rebuilds `page_slots` + puts every stamp already on the page back in the row its point sits in (refuses a stamp outside every row, or two in one row) + Limit, ONE transaction |
| a stamp drop | `derm.place_stamp_in_row(row, page, x, y)` (`_1310`) | the row from the drop point; no rows / outside every row / a row another stamp holds are refused in plain words; the stamp stays where dropped; band = the row (`band_source 'slot'`); Limit |
| the Limit | `derm._write_page_extent_from_slots` (service_role only) | first/last row edge, replayed with every publishable card's stored band through `save_page_geometry`, so every G-guard runs. NOT an extent-only writer |

- **A refusal undoes everything.** A refused save also rolls back the FAILED scan row
  `record_page_rules` writes, so it can never become the newest scan and hide the page's last good
  lines in `v_page_printed_rules` (that view picks by rank then recency, with no grade filter).
- **`record_page_rules` accepts a page with a scan but no card yet** (it must be in the ticket's
  image list): an unplaced card carries `page = 1`, so page 2 has no card until its first stamp.
- **The three bugs fixed first** (`2026-10-05_1200`): `authenticated` can EXECUTE
  `derm._is_rule_source`, so `v_page_printed_rules` reads for staff (Draw the bands had opened empty
  on every page and the line overlay was blank, 42501); `clear_stamp_position` clears `slot_index`
  and a row is taken only by a STAMPED card; `set_stamp_position` clears the band and row when the
  point leaves its band or page, so the publish gate holds the sheet until it is in a row again.
- **Removed from the app:** Auto-place (`derm.auto_place_page`, revoked then dropped after the app
  shipped), Re-measure printed lines AND its silent run on every page open (it wrote runlen-v2 lines
  with no user action), and "Confirm lines manually". The in-app writers of printed lines are now
  Draw the bands (human-v1, through `save_page_bands`) and the generated-sheet finisher (template-v1);
  server side, the background measuring below writes runlen-v2.
  🛑 **Do NOT drop the `runlen-v2-%` arm of `_is_rule_source` / `_rule_source_rank`**: 175 pages are
  still served from runlen-v2 lines, and every band check reads them.
- `assign_card_to_slot` and `save_page_slots` still exist and are no longer called by the app.
- The AI path is unchanged: generated sheets are stamped at filing, measured by the finisher and
  completed without a person. Only a page a PERSON stamps needs its bands.
- Known, accepted: a page where two clients share one printed row (a hand-squeezed pad) or where
  the printed lines are not evenly spaced cannot be saved with these steps (the validator wants an
  evenly spaced chain of row edges). Fred, same day, on multi-row clients: a client with two GDO
  permits already gets one card per permit, each in its own row.
- 🛑 **Rules added by the same-day adversarial review (`2026-10-05_1545`), do not undo them:**
  - 🛑 **SUPERSEDED THE SAME NIGHT (`2026-10-05_2250`): the Limit is EXACTLY the two Limit bands the person
    drew** (first and last row edges). Fred: *"the idea of doing it manually is for it to have a correct
    blackout, so the idea is that the blackout only happens inside the limit bands excluding the client one is
    looking at"*. The "never narrows" rule (least/greatest with the stored Limit) kept ticket-830714's old
    14.8/65.1 Limit after his redraw at 27.9/60.5, so its documents blacked out all of Section A. Do not bring
    it back: a person who sees writing run past the last printed line draws the bottom Limit band below it.
    G8 still refuses a save whose Limit would cut a kept band. A Limit change re-opens the sheet. Pages nobody
    has drawn keep their older Limits (165 of 190 within 2 points of the measured lines; the rest need a person).
  - **A stamp that already has a band keeps it on a redraw** (a reviewed overflow band is never
    replaced); only stamps without a band take their row.
    ✅ **Since `2026-11-15_1350` (Fred: "Follow the row (Recommended)") a band TAKEN FROM A ROW (`band_source = 'slot'`,
    written by a stamp drop and by this save) counts as no band:** on every line save it takes the row its stamp sits in
    (bounds and `slot_index`), so it follows a moved line and the client's copy is remade at the next completion. A band
    drawn by hand for one client (`manual`, and every older one-time value) stays exactly as drawn. 🛑 A `slot` card also
    counts as unbanded in both refusals: a stamp outside every new row is refused (0 of 63 `slot` cards would be on a
    re-save, and the old body refused that save at G8 anyway), and two stamps in one new row are refused whatever the other
    card's band; a moved row that would overlap another card's band is refused by G7. A `slot` band already on its row is
    not written again (a band write fires `derm.fn_dirty_on_card_change` and would reopen a completed sheet for nothing).
    No backfill: the rule acts at a page's next band save. Check `scripts/checks/stamp_slot_band_follows_row.mjs`
    (`CONTROL=1` puts the old body back and fails S1). Found by Fred's drag test on #111111 (his line moved, the band stayed
    and lost its row number). "A second look" (pick J) is not a band source: it is a lines save at 40 percent.
  - **Independent check:** when the page's scan has a machine measurement (runlen-v2 / template-v1,
    graded **OK** since `2026-10-05_1600`, same image), a drawn row may not cross a measured line
    between two clients (tolerance 0.5pp, the machine's first and last line exempt). It refuses a
    half-row shift and a line 1pp off; all 22 hand-drawn pages re-save. A new page gets its machine
    measurement from the background measuring below; until it lands (or if it cannot be measured)
    the person's lines are the only truth.
  - **Background measuring (`2026-10-05_1600`, Fred: "yes measure in the background"):** every page
    of a sheet NOT completed whose current scan has no runlen-v2 / template-v1 scan
    (`derm.v_page_reference_backlog`) is measured by edge fn `measure-page-reference` (the app's own
    two steps server side: `_shared/printed_rule_detector.mjs` + `_shared/printed_rule_classifier.mjs`,
    the page's Limit as the window) and recorded by `derm.fn_page_reference_measured` through
    `record_page_rules` as `runlen-v2-<ET date>`, detail `background measurement: ...`. It ranks
    BELOW human-v1 and template-v1, so a person's lines are never replaced; on an undrawn page it is
    what Draw the bands opens with. Cron `page-reference-measure` ('8-58/10', 2 pages a run, no HTTP
    when nothing waits) via `public.fn_request_page_reference_measure()`; ledger
    `derm.page_reference_attempts` (3 attempts per image, a replaced scan gets a fresh budget, the
    attempt is recorded BEFORE asking). A page the validator refuses is written FAILED (or not at
    all over an existing OK scan): no reference, the person's lines stand. JPEG only (199 of 203
    scans). 🛑 The edge runtime allows 2 s of CPU: a 7-megapixel scan died at 2,025 ms until the
    detector was made 3.7x faster with identical output (64 runs over 32 scans + the frozen control
    `scripts/probes/generated_finisher/detect_core_test.mjs`); it now takes 1.2 s. Any change to the
    shared detector must keep both its output and that margin. Checks:
    `node scripts/checks/page_reference_classifier.mjs` (pipeline = the app on 8 real scans; it
    excludes background scans as controls, since those were made by the pipeline itself).
    The 10 pages the OK-only rule left without a reference (all completed, measured SPARSE/IRREGULAR on
    2026-08-21) got a REVIEWED measurement in `2026-10-05_1505` (Fred: "measure the 10 pages that lost
    their check"): detector positions only, labels read from the paper and each set refuted by two
    independent reviewers; 6 are boundaries-only because a printed divider was not detected. Since then
    0 pages lack an OK reference.
    ⚠ Two April scans (window7-sheet3 p1, window9-sheet1 p1) carry EXIF orientation 3; the whole
    pipeline (stamps, bands, redactor, detector) works on the stored pixels and their served
    documents are correct, so the flag is ignored everywhere, deliberately.
  - `place_stamp_in_row` refuses rows drawn on a replaced scan (etag), counts a row as taken by any
    stamp inside it, and keeps the band of a stamp nudged inside it.
  - `record_page_rules`, `save_page_slots`, `assign_card_to_slot`, `set_row_band` and
    `save_page_geometry` are **revoked from authenticated**; only SECURITY DEFINER code calls them.
- **Daily Slack reminder (`2026-10-05_1500`):** cron `stamp-sheets-reminder` ('0 15,16 * * *', only
  the run that is 11 AM in New York goes through; 10 AM until 2026-10-07, when Fred moved every reminder to 11 and
  the Admin Review reminder `admin-review-reminder` joined it, see the Slack guide's catalogue) -> `public.fn_request_stamp_sheets_reminder()` ->
  edge fn `stamp-sheets-reminder` -> #apps-notifications (C0BJYHQKZM1) via the shared bot, listing
  `derm.fn_stamp_open_sheets()` (the Studio list, not completed). Posts NOTHING when every sheet is
  completed (Fred). `{dry_run:true}` returns the text. Check: `node scripts/checks/stamp_sheets_reminder.mjs`.
  **Since 2026-10-17 (`2026-10-17_1330`, v12) each line ends with what the sheet waits for** (Fred: "the system
  should say when it gives up"): `derm.fn_stamp_sheet_wait_reason` = the finisher's last refusal per page, else the
  blocker's `fn_publishable_hint`, first sentence only, read from the Studio's own answers (never re-derived);
  "ready: press Mark completed" when nothing blocks; nothing when only stamps are missing. A new refusal reason
  or hint needs no change here: it shows up in the post by itself.
  The bot (v5): the ONE shared notification bot, `SLACK_BOT_TOKEN`, the Slack app "UnclogMe Apps" (renamed from
  "Dump Notification" on 2026-10-05; Fred: one bot for every app, each post labelled with its app). It holds
  `chat:write.customize` since 2026-10-05, so its posts show as "Stamp Studio" and start with the header
  "📝 Stamp Studio sheets". `{check_bot:true}` reports the scopes and `posts_as_app` (true) without posting.
  🛑 **Every Slack notification follows `docs/reference/slack-notifications.md`** (Fred, 2026-10-05, Option A: a
  header on every message; the shape, the writing rules, threads, test marking, the limits, how to build one, the
  catalogue). Helpers: `supabase/functions/_shared/slack-notify.ts`. Bot setup: `docs/reference/slack-unclogme-apps-bot.md`.
App-side contract: `Building Apps/DERM Stamp Studio/CLAUDE.md` and its `docs/08-changelog.md`.

### ✅ STAGE D (the portal's new stamping screen): what changed server side on 2026-11-14

Plan: `Building Apps/Ops Portal/docs/specs/2026-11-14-stamping-screen-build-plan.md`, section 1.
- **Completion travels live (S5, `2026-11-14_1235`):** `derm.stamp_sheet_status` carries `zzz_broadcast_inval`, so every
  write there sends a private broadcast on topic `inval:stamp_sheet_status` (payload table, op, at). Seven tables now send
  `inval:<table>`; the policy `app_inval_read` admits every `inval:%` topic. The old Stamp host does not listen to it.
- **Pick J, a second look (S1, `2026-11-14_1240`, Fred: "J: yes"):** `derm.fn_validate_page_rules(p_rules, p_max_pitch_dev
  DEFAULT 0.20)` (the one-argument function is gone). `record_page_rules` asks 0.20 first; only when that refuses, the
  source is `human-v1-%` and `p_meta->>'second_look' = 'true'`, it asks 0.40, and on a yes it saves with
  `page_rule_scans.detail` = `saved after a second look by <person>: <the 20 percent refusal>`. **20 percent stays the rule
  for everything else:** the old Stamp host (it sends `p_meta = {detail}` only), the machine paths (runlen-v2,
  template-v1), any save without the flag. Only the V4b spacing check can move; the row-crossing refusal against the
  machine's lines is unchanged. 🛑 Never send `second_look` without the person's click in the screen's "Save these bands
  anyway?" box. Check: `scripts/checks/stamp_bands_second_look.mjs` (rolled back; `CONTROL=1` puts the old bodies back
  and fails).
- **Pick F, partial copies (S2, `2026-11-14_1300`, applied 12:51 ET; Fred: "go ahead with all the recommendations", pick
  F "the stamped clients get their copies, the others wait").** The whole-folder closed-world gate in
  `derm.fn_blackout_targets` and arm 2 of `derm.v_blackout_blocked_sheets` (stated twice there: arm 2 and its negation in
  arm 3) now freeze a folder with an unstamped card ONLY while it also holds an unsafe stamped card: (a) its band is not
  exactly one saved row (`band_source <> 'slot'` or no band), or (b) its client's shown span on a page holds a saved row
  (`derm.page_slots`) that is not one of that client's own rows. 🛑 **(b) is the privacy rule, do not drop it:** the copy
  shows `[min y0, max y1]` per manifest and page and the redactor (`redact-manifest-sheet`) blacks only outside that
  span, so a client stamped in rows 1 and 3 would be shown row 2, where the unstamped client can be printed. The plan had
  (a) only; a rolled-back fixture on #111111 proved the leak and the main session approved (b). `frozen_closed_world` and
  its sentence are unchanged. Reach on the day: 0 (20 folders hold an unstamped card, none a stamped one); with every copy
  due, 857 targets over 165 tickets and the view identical old against new. Old Stamp host too, by Fred's decision: its
  "Complete anyway" now gives the safe stamped clients their copies. Check: `scripts/checks/stamp_partial_copies.mjs`
  (F1 released with the geometry proof, F1b and F2 frozen; `CONTROL=1` puts the old bodies back and fails F1).
- 🛑 **A client's span over ANOTHER client's row is caught only by the FOREIGN-BAND exclusion in `fn_blackout_targets`**
  (target dropped, fail-closed; the health email names the sheet): since `2026-11-14_1308` it counts every card with a stamp point, withheld ones too (F3 in the check).
- **Add a page (S3, `2026-11-14_1315`, applied 12:55 ET; pick D):** `derm.add_sheet_page(folder, url)`, Stamp Studio Edit
  then the stamp key. The URL must be a stored `manifests` bucket JPG or PNG that the ticket does not already have; it goes
  on every live manifest of the ticket (the address photo when empty, else one more extra), the function PROVES it is the
  last page of `ticket_page_images` with every earlier page unchanged (else nothing is written), and a completed sheet
  reopens. Check: `scripts/checks/stamp_add_page.mjs` (storage rows made inside the rolled-back transaction, no upload;
  `CONTROL=1` cuts the order proof out and fails). The screen uploads to `manifests/derm/ticket-<n>/page-<n>-<epoch ms>.<ext>`
  first; a refused call leaves that file unused.
- **Sheet facts (S4, `2026-11-14_1305`, applied 13:00 ET):** `derm.stamp_sheet_facts(folder)`, Stamp Studio View plus the
  staff check of `manifest_row_states()`: completed / reopened who and when, and `copies` = the Manifests row's own fact
  from `fn_manifest_row_states_core()` (JSON null when no copy is missing). Never re-derive copies in an app.

### ✅ A STAMP SHEET WITH NO SCAN IS SKIPPED, NEVER COMPLETED (2026-10-27, `2026-10-27_1640`, Trello EizZ2IuY)

Fred: *"it's for marking them as complete or skipping them, for the AI to check what i mean and think what is the best
practice"* (ticket-487956: 041-MB, filed with no photo, the only open sheet of 163, in the 11 AM post every day).
- `derm.stamp_sheet_status` + `skipped_at`, `skipped_by` (the signed-in email from `auth.users` by `auth.uid()`),
  `skip_reason` (CHECK `record_only | no_sheet | sheet_lost | handled_elsewhere | other`), `skip_note` (required for
  `other`). Written ONLY by **`derm.set_sheet_skipped(folder, skipped, reason, note)`** (Edit access check, then the stamp
  key; authenticated + service_role). It refuses a sheet with a page or a completed one, in words (DETAIL `blocker=`).
- 🛑 **A skip never sets `completed`.** Completed means a stamped copy will be blacked out (2026-09-03), so a skip leaves
  the publish, blackout, Field Portal and city email paths untouched. The completion triggers act only on
  `completed = true`, so a skip row is inert to them. Never add a complete-without-stamps path.
- `derm.v_stamp_sheets` gained 6 appended columns: `skipped` (DERIVED: a stored skip counts only while the sheet has no
  page and is not completed, so a scan uploaded later re-queues it with no trigger), `skipped_at/by`, `skip_reason/note`
  (shown only while it counts), `missing_scan` (`derm.fn_sheet_missing_scan`: no address photo / manifest photo only /
  photo recorded but file missing; NULL when the sheet has a page).
- `derm.fn_stamp_open_sheets` (the 11 AM post) leaves a skipped sheet out; a page-less sheet's reason is the
  missing-scan sentence. The edge fn's dry-run reply still says "every sheet is completed" when the list is empty.
- "No scan" is a TICKET state: 65 live manifests lack their own address photo but share a ticket with one that has it.
- The migration holds the lock for the DDL only: snapshots before, VERIFY after the commit (inside, it measured 16 s,
  past the 8 s an app read waits). Standing check `scripts/checks/stamp_skip_sheet.mjs` (rolled back; `CONTROL=1` fails).

### ✅ GENERATED SHEETS FINISH THEMSELVES: measured from the scan, guided by the layout we printed (2026-09-14)

Fred, 2026-09-14, on 835076: *"if it's a generated manifest ... it should be auto-stamped and auto
marked as complete unless it can be certain of the stamps."* Two of his rules could not both hold,
"generated sheets are automatic" and "complete means it will be blacked out" (2026-09-03), because
nothing MEASURED a generated sheet automatically. Now something does, and only for sheets we printed.

**The finisher** (`generated-sheet-finisher`, `6-59/10`, `public.fn_request_generated_measure()`):
1. completes every open generated folder that passes every gate (no HTTP; a hand-measured
   generated sheet completes here too), through `derm.fn_complete_generated_sheet`, the resolver's
   own write plus one gate the human path lacks: **one card per printed row, per client**;
2. hands at most two stamped, unmeasured pages to the edge function `measure-generated-page`,
   which runs the run-length detector (ONE shared module, `supabase/functions/_shared/printed_rule_detector.mjs`,
   the same code the Node probe runs) and posts the raw lines to `derm.fn_generated_page_measured`.
3. That RPC matches the lines to the printed layout (`derm.fn_match_generated_page`, pure: the
   layout is a PRIOR, the scan is the MEASUREMENT; a half-width boundary is still the boundary)
   and writes ONLY through `derm.record_page_rules` (source `template-v1-<date>`) and
   `derm.save_page_geometry`, both in one subtransaction: both or neither, every guard G1..G14
   runs, and no template value is ever written (every band edge and both extents are detected
   lines on THIS scan).

**Precedence of rule sources is now `human-v1 > template-v1 > runlen-v2`** (`derm._rule_source_rank`,
read by BOTH `v_page_printed_rules` and `v_band_edge_check`). A person's lines always win; a page
with a human-marked scan is not in the backlog at all.

**What it refuses, in words, for a person** (the Studio banner reads "Page N could not be measured
automatically: <reason>. Page N: ..." through `fn_sheet_publishable_detail`): a handwritten sheet
(no generated-sheet link, e.g. the pads linked to 833049 and 834986), a client printed on several
rows (833395's 242-WYN), a card not on the printed list, a card printed on another page, a stamp on
a line, a missing or wrongly spaced printed line, a scan that is not a JPEG. Three attempts per
image (`derm.generated_measure_attempts`, re-armed by a replaced scan or a card edit), then it is
left alone.

**Watch:** `derm.v_generated_measure_backlog` (pages waiting; `attempts_on_this_image` 3 means a
person is needed) and `derm.v_generated_complete_backlog` (open generated folders; `blocker` says
why one is not completing). **Off switch:** `public.app_config` `generated_sheet_auto_complete`
= `false` stops completion only; measuring continues so the geometry is banked and Mark completed
still works. Missing key = on.

**Calibration:** the prior and the tolerances (`derm.fn_generated_page_prior`,
`derm.fn_generated_match_tolerances`) were measured over the 33-page accepted corpus, not chosen:
`scripts/probes/generated_finisher/phase0_report.md`. Re-run `phase0_corpus.mjs` before touching
either; a tolerance is calibrated on pages that are RIGHT, never widened to admit a page that is
wrong.

🛑 **"service_role is a machine" is now encoded in two helpers**: `derm._actor` returns
`stamp-studio-ai` for a service_role caller with no email (Fred: one label for everything
machine-made), and `derm._require_stamp_key` lets service_role through (it is a check, not a gate: see the `x-stamp-key` note in the Stamp auth paragraph above). Do not add a second
machine label.

✅ **Step A shipped the same day (`2026-09-14_0810`, Fred: "go ahead with all of them"): cards a
late sheet-number read left unplaced are placed by the cron's step 0**,
`derm.fn_place_cards_awaiting_page_map`, which re-runs the insert trigger's chain for
`derm.v_cards_awaiting_page_map` with three gates the trigger lacks: the row OCR must have read
THIS client's code on THIS printed row (`fn_row_read_confirms(...) IS TRUE`, not merely no
opinion), the client must hold exactly one card on the folder (a multi-permit client's cards would
all stack on its first row), and the sheet must not be reopened. Refusals stay in the view with the
reason in the function's return value. Off switch `app_config` `generated_sheet_auto_place`
(missing = on). This is the one path that reverses the 2026-09-03 "no unattended re-placement"
decision, and it is safe where that decision was right: the page map is a suffixed high-confidence
read and the row OCR has to name the client, where the earlier mis-placements had no read at all.

🛑 **ITS VERIFY FOUND A GAP IN THE PUBLISH GATE, NOW CLOSED IN THE SAME MIGRATION.**
`derm.fn_sheet_publishable` flagged a derived (stamp-midpoint) band only on a page WITHOUT an
extent, because that is what `v_blackout_blocked_sheets` reports. A stamp cleared and placed again
on an already-measured page arrives with no band while the page keeps its extent, so the sheet read
as publishable and the blackout would have published the heuristic band: the 2026-08-19 shape,
reachable by hand in the Studio (clear, place, Mark completed) and automatically by Step A. The gate
now has a fourth arm: any stamped card without a saved band is `needs_snap_then_extent`, whatever
the extent says, and the finisher measures that page before it can complete. Measured at install:
**3 pages estate-wide** (`ticket-831102` p1+p2, `ticket-831325` p1, the dark scans of 2026-08-20),
all completed and serving; they stay completed (the gate binds the false-to-true transition only)
and would be refused if re-completed unmeasured, which is the rule.

### 🛑 A DERM SHEET IS A REGULATOR-FACING COMPLIANCE FORM: FILL IT, NEVER MARK IT (Fred, 2026-08-04)

**Fred, verbatim:** *"The sheets cannot have a QR Code, so don't do it, the sheets should only be
filled with data, any modifications to it we already did them for the Manifest Generator, adding a QR
code is not valid."*

This binds **every generator and every pixel-writer in this repo**, above all `redact-manifest-sheet`
(which composites black boxes onto the sheet image) and the whole `derm.*` stamp-geometry / row-band
pipeline. **No QR, no barcode, no watermark, no tracking mark, no "tiny corner glyph"** on a DERM
address sheet or manifest, however small and however useful it would be to us. The only sanctioned
modification to the form is the data the form asks for, in the fields the form provides. The pdf-service
carries the same rule (`Building Apps/unclogme-pdf-service/CLAUDE.md`).

**⚠ THIS WILL BE RE-PROPOSED, AND IT SOUNDS LIKE THE OBVIOUS ANSWER.** "Print a QR of the `sheet_no` so
we can tell which sheet the driver actually used" is the natural fix for the 2026-08-04 mis-stamp (a
generated 1-client sheet was resolved onto a ticket where the driver had filled a different 3-facility
pad sheet). It was raised in that brainstorm and **rejected**. Do not re-derive it from the mechanism
and ship it.

**✅ What IS allowed: READING what DERM already prints.** The sheet number in the top right and the
facility names on each Section B row are already on the paper, and OCR **observes** the document rather
than altering it. That is why sheet identity is verified by
`derm.address_sheet_scan_reads` / `derm.address_sheet_row_reads` and the `ocr-address-sheet-*` edge
functions, and it is the ONLY sanctioned route to sheet-identity verification.

### 🛑 A GENERATED SHEET PRINTS ONE ROW PER **PERMIT**, NOT PER CLIENT (2026-08-24)

Fred: generated manifests (top-right sheet number 1000+) must be AI-stamped, and 833395 was not.
The cause was a grain mismatch, and it is the thing to know before touching any slot arithmetic.

`pdf_service/app.py` expands a client to **one row per ACTIVE, strictly well-formed `GDO-<digits>`
permit**, sorted by number, rendering a single row for a client with 0 or 1 permit. That is Fred's
rule for a multi-tenant building: one shared trap, one GDO per tenant, every permitted facility on
its own line. Confirmed on the paper for ticket-833395 / sheet 1093:

| printed row | permit | facility |
|---|---|---|
| 1 | GDO-13814 | 242-WYN Wynd 28 - Pasta |
| 2 | GDO-14760 | 242-WYN Wynd 28 - Nino Gordo |
| 3 | GDO-16146 | 242-WYN Wynd 28 - Pari Pari |
| 4 | GDO-11529 | 069-TCE |
| 5 | GDO-11532 | 032-LG |

⚠ **It is the PERMIT count, never the property count.** 242-WYN has **7 properties** and **3 permits**,
and takes **3** rows. Reaching for `public.properties` here gives the wrong answer on the one client
that makes the difference.

**The defect:** `derm.fn_generated_sheet_slot` expanded correctly, so stamps landed right, but
`derm.fn_sheet_rows_all_confirmed` read `address_sheet_clients.slot` (the CLIENT ordinal) straight
into the printed-row arithmetic `((slot-1)/5)+1` / `((slot-1)%5)+1`. On any sheet carrying a
multi-permit client every slot beneath it compared against the wrong printed row, so the gate could
never pass and the sheet could never auto-resolve. Fixed by `2026-08-24_0450`.

**⇒ `derm.v_sheet_printed_rows` is now the canonical facility-grain slot map** (one row per PRINTED
row, with `first_row` / `printed_page` / `row_on_page` / `is_first_row`). Read it. Do not re-derive
row arithmetic from `slot`, in any new object.

🛑 **`address_sheet_clients.rows_printed` IS FROZEN AT GENERATION TIME AND MUST STAY THAT WAY.**
The old code counted `public.gdos` live on every call. A printed sheet is a historical artefact and
that table is mutable, so adding or deactivating one permit for 242-WYN silently re-indexed the
**five** already-printed sheets carrying it, moving stamps onto other clients' printed rows. Through
the FP blackout that is one client shown another's line on a regulator-facing document, and nothing
would have raised. Same class as the Jobber custom-field shadow: the stored "what we saw then" is
the control, not today's value.

🛑 **THE ROW READS ARE NOT SHEET IDENTITY, AND THE SCAN-READ REQUIREMENT IS NOT REDUNDANT.**
Sheets 1091 / 1092 / 1093 are **progressive regenerations**: 1091's printed order is a strict prefix
of 1092's, which is a strict prefix of 1093's. A ticket's clients occupy the SAME printed rows on all
of them, so `fn_sheet_rows_all_confirmed` confirms **four sheets at once** and cannot tell them
apart. Only the sheet-number scan read separates them. My first draft of `2026-08-24_0450` asserted
that sheet 1091 would be refused, and the migration's own VERIFY rejected it, correctly. **Never
weaken the scan-read match on the grounds that the row reads already confirm the sheet.**

⚠ `fn_generated_sheet_slot` now returns **NULL** when the printed order was never recorded, which is
what its own comment always claimed. The old body returned **1**, i.e. a stamp on row 1 of a sheet
whose layout is unknown. 0 of the 68 bound manifests were in that state, so no live value moved.

**✅ Fleet state, measured 2026-08-24: 17 folders carry a generated sheet, 16 fully stamped.**
The one exception is **ticket-312024 and it is a PAPER problem, not code.** Its second image is
**handwritten pad sheet 421**, not page 2 of generated sheet 1099, so `fn_sheet_image_position
('ticket-312024', 2)` is NULL and the closed-world rule refuses. Image 1 matches sheet 1099 slots 1-5
exactly. Either page 2 of 1099 needs scanning, or those four clients were served on pad 421 and the
ticket is a two-sheet job. **This is the 2026-08-04 mis-stamp shape and the refusal is the system
working**, so do not force it.
⚠ Three high-confidence row reads on that folder's image 2 (`026-HAZ`, `177-STK`, `226-JEK`) are
near-miss OCR of `026-HAP` / `199-STK` / `226-JER`. They describe pad 421, not sheet 1099, and are
inert today because image position 2 is unreachable. They would become misleading if image 2 were
ever replaced with the real page 2.

✅ **THE ROW OCR IS NOW SCHEDULED** (`sheet-row-ocr-sweep`, `5-55/10`, via
`public.fn_request_sheet_row_ocr()`, added `2026-08-24_1520`). It had never been called by anything:
deployed and working for weeks, with `derm.address_sheet_row_reads` filling only when somebody
invoked it by hand. That is what left 833395 unresolved, because a ticket whose clients are a
SUBSET of its sheet can only resolve through the superset arm, which reads row reads; exact
client-set equality needs none, which is why every other sheet resolved.

🛑 **ITS TARGET PREDICATE IS AN ATTEMPT LEDGER, NOT READ-PRESENCE, AND THAT IS NOT A STYLE CHOICE.**
Copying `fn_sheet_number_ocr_targets`' "exclude pages that already have a read" would burn a vision
call on an unparseable page **every ten minutes for ever**, silently, with the cron reporting
`succeeded` throughout. The two handlers differ: `ocr-address-sheet-number` writes a row even at low
confidence, `ocr-address-sheet-rows` has `if (payload.length)` at `index.ts:205` and writes **nothing**
for a page that parses to zero rows. So `derm.row_ocr_attempts` records that we ASKED; three
attempts and the ticket is left alone.
⚠ The budget is keyed on a fingerprint of the ticket's image list, so replacing a bad scan re-arms
it. Without that a page that failed on a poor photo could never be read again.
⚠ **One TICKET per cycle, not one image.** The handler takes `{ticket}` and does every page of it,
so a 3-page ticket is 3 vision calls in one request. The number sweep's `{limit: 2}` counts images.

**✅ THE COMPLETION FLAG IS PINNED** (`2026-08-24_1545`). `derm.stamp_sheet_status` gained
`reopened_at` / `reopened_by`, maintained by `trg_aa_reopen_pin`, and
`fn_resolve_generated_sheet_for_ticket`'s auto-complete leg now has two extra predicates:
- it requires every placed stamp to be **renderable** (`stamp_page` inside the ticket's image list).
  Its only condition used to be "no card is unplaced", which never asked whether a stamp could be
  DRAWN, and is exactly why the Studio reported **3/3 over a blank sheet**;
- it **will not touch a row with `reopened_at` set**. Measured: a human set `completed=false` at
  10:56:39 ET and this leg restored `true` at 11:25:41.

🛑 **The human case is NOT the important one.** `derm.trg_zx_generated_sheet_return_review` writes the
same `completed=false` as the MACHINE's request for a visual check when a returned sheet photo
arrives, and it has fired 4 times. Row triggers fire alphabetically and `zx` sorts before `zy`, so
the request and its erasure could land microseconds apart in one transaction. **`completed=false`
means "a human must look at this" throughout this estate; the resolver was the outlier.**
⚠ A row that has NEVER been completed has `reopened_at` NULL, so first-time auto-completion is
unchanged. Distinguishing "not yet completed" from "deliberately re-opened" is the entire point.

🛑 **THAT OPEN QUESTION IS ANSWERED AND THIS PARAGRAPH USED TO SAY THE OPPOSITE (corrected
2026-08-28).** It read: *a multi-permit client gets one stamp, on the first of its printed rows
(`is_first_row`), because `address_row_map` holds one card per client per ticket; if the intent is
that every permitted facility on a shared trap is marked, the data model CANNOT EXPRESS IT TODAY.*
**It can.** `derm.address_row_map.gdo_id` binds a card to a specific permit, so a client can hold
one card per printed row. Measured 2026-08-31: **452 of 711 cards carry a `gdo_id`**, and 5
(folder, client) pairs hold more than one card:

| folder | client | cards | permits, in printed order |
|---|---|---|---|
| `ticket-312433` | 009-CN Casa Neos | 3 | GDO-10877 Kitchen, GDO-15062 Bar, GDO-16389 Lounge |
| `ticket-820714` | 009-CN Casa Neos | 3 | the same three. **This folder is a TYPO** (see the G14 note below) |
| `ticket-830714` | 009-CN Casa Neos | 3 | the same three, added `2026-08-31_1130`. The correctly-named folder for that paper |
| `ticket-832194` | 043-MIL | 2 | GDO-14117 Bar & Lounge, GDO-11024 Restaurant |
| `window4-sheet3` | 022-GRO | 2 | none, and correctly so: a handwritten pad, one client written on both pages, not a permit case |

⚠ **These counts are a dated observation and they move whenever a sheet is carded. Re-measure
rather than quoting them.**

**It is FORWARD-ONLY and deliberately not backfilled** (Fred, 2026-08-27: *"from now on, let us work
like that, and it is because former manifests did not show the multiple GDO per client, but from now
on they do"*, paraphrased only to drop an apostrophe). Older sheets printed one row for a
multi-permit client, so a second card there would have no printed row to sit on. Design:
`docs/superpowers/specs/2026-08-27-multi-gdo-permit-cards-design.md`.

✅ **BUILT 2026-10-17 (`2026-10-17_0050`): THE EXTRA CARDS ARE NOW MADE AUTOMATICALLY.** The 2026-08-27
design's `fn_ensure_permit_cards` had never been written, so every multi-permit sheet since was a hand
migration, and ticket-838681 (242-WYN, 3 permits, 1 card) sat unmeasured with stamps over the wrong rows
until Fred asked (*"if it has multiple GDO why are you not applying the measurement of putting multiple
stamps with the respective nickname?"*). Now:
- `derm.fn_ensure_permit_cards(folder | NULL)` runs as step 0b of `public.fn_request_generated_measure`
  (the `generated-sheet-finisher` cron), before anything is measured. For an OPEN generated folder it
  binds the machine's stamp on the client's first printed row to the first permit (`gdo_number` order)
  and inserts one card per other permit ALREADY STAMPED on its row, copying page, image and manifest from
  the client's card (the three traps below, honoured in code). It writes nothing and returns the reason
  when: today's permit count is not the frozen `rows_printed`; the client has cards for two manifests, a
  foreign permit or two unbound cards; any image lacks a `high` sheet-number read of THIS sheet on THAT
  image (`address_sheet_scan_reads.image_url` = the current image); a person moved the stamp; a row has no
  scan; the row OCR names another client there. Completed, reopened and handwritten folders are never read.
- `derm.fn_card_printed_row(row id)` is the card-grain row (= `fn_generated_sheet_slot` for a one-row
  client, the bound permit's row otherwise, NULL when unknowable), and `fn_generated_page_cards` reads it,
  so a permit-carded page is measured like any other. Its VERIFY proved every one-row page returns the same
  refusal and cards as before, and the pages whose answer changed are exactly 838681 p1 plus three pages
  of COMPLETED sheets that used to be refused although their permit cards were right (312433 p1, 832194 p1
  and p2: 043-MIL's second permit is page 2 row 1). Rehearsed gates: no reads, moved stamp, permit count,
  reopened, completed (838130), row OCR, handwritten; rollback rehearsed.
- ⚠ Still per MANIFEST, and so still wrong for a permit card: `trg_autoplace_generated`, the resolver's
  placement leg and `v_stamp_rows.guess_y_pct` all use `fn_generated_sheet_slot` (the client's first row).
  They only touch an UNPLACED card, so they matter only if a person clears a permit card's stamp; the
  finisher then refuses the page (the stamp is outside its row) rather than publishing it. Re-drop by hand.
- Not touched on purpose: ticket-838130 (completed by a person 2026-10-08 with one card each for 043-MIL,
  2 rows, and 009-CN, 3 rows, so their other permit rows are blacked out of their own documents) and the
  documented exception ticket-833395. Adding a card to a completed sheet reopens it: Fred's call.

🛑 **THE THREE TRAPS, all of which bit while the cards were being added by hand.** Read these
before creating a card:
- **`page` STAYS THE SAME ON EVERY CARD IN A FOLDER. ONLY `stamp_page` VARIES.**
  `derm.ticket_page_images` builds its array from `page`, so a card claiming page 2 APPENDS a
  duplicate entry and re-points every later ordinal at a different scan: the `ticket-833049` defect.
  Assert `ticket_page_images` is byte-identical before and after the insert.
- **INSERT THE CARD ALREADY STAMPED.** `trg_ab_autoplace_generated` fires only when
  `stamp_placed_at IS NULL` and its slot resolves the client's FIRST printed row, so letting it run
  stacks the second and third permits on top of the first one's row.
- **An unstamped card FREEZES THE WHOLE FOLDER** through the closed-world gate in
  `fn_blackout_targets`, so a half-added card stops every client on that sheet being served.

⚠ **A client under-carded on a generated sheet is a LEAK SHAPE, not a cosmetic gap.** Casa Neos held
one card against three printed rows on sheet 1102, so rows 8 and 9 were printed-but-unrowed: exactly
what turned `ticket-310590` p2 into a real exposure on 2026-08-19.

### 🛑 NO STAMP ON A PAGE THAT HAS NO SCAN (2026-10-18, `2026-10-18_0230`, Fred: "go ahead")

`derm.fn_sheet_image_position`'s identity fallback now returns NULL when the image position it would answer is past
the end of `derm.ticket_page_images()`. ticket-836361 is why: one scan of a two-page generated sheet, 288-PER
(printed row 6) auto-placed at `stamp_page` 2 on 2026-09-22 with no witness, the publish gate skips stamps on a
missing page, a person completed the sheet on 10-01 and 288-PER's copy was never made. Every caller already refuses
on NULL, so such a card now stays unplaced until the page is uploaded. ⚠ The bound is on the IMAGE answered, not the
printed page: ticket-831220's only scan reads "1063-2", so printed page 2 is image 1 and still answers. The ticket
comes from the folder's cards or the folder name (the BEFORE INSERT placement trigger asks before its row exists).
`log_blackout_health` also turns each `derm.v_blackout_completed_unpublished` folder into a named health item
(blocker `completed_not_published`, the clients, and "page N was never uploaded" when that is the cause): before,
836361 was only a number inside `customer_impact`. 836361 itself waits for page 2 of the paper (the office uploads it).

### 🛑 THE STAMPING ROBOT LEAVES A SHEET A PERSON CHANGED ALONE UNTIL 3 AM (2026-12-10, `2026-12-10_0219`, `_0237`, Trello #280)

Fred: *"Ok so can we fix it and test it?"* On 2026-12-09 Diego removed the stamps of ticket-847757 to place them himself and the
finisher cron put them back, then completed the sheet under him. `derm.fn_person_working_on_sheet(folder)` is TRUE once a
signed-in person changed the sheet since the last 3 AM Eastern in Stamp Studio (`audit.logs`, `app_source = 'derm-stamp-studio'`,
both hosts). The four steps of the finisher ask it: `fn_place_cards_awaiting_page_map`, `fn_ensure_permit_cards`,
`fn_generated_measure_targets`, `fn_generated_completion_blocker`. 🛑 **A new automatic writer on a stamp sheet asks it too.**
A DERM Tracker filing carries another label and never counts. The helper is SECURITY DEFINER, owner only (it reads
`audit.logs`). It needs the audit triggers on `address_row_map`, `page_slots`, `page_block_extents` and
`stamp_sheet_status`: removing a stamp leaves no trace on the card. Chosen from six rules on the pauses of 61 real sheets
(interruptions: none 31, 30 minutes 13, 2 hours 8, 4 hours 3, until 3 AM 0). Check
`scripts/checks/stamp_robot_waits_for_a_person.mjs`.

### 🛑 THE ORDER OF SEVERAL SCANS IS READ, NEVER GUESSED (2026-12-10, `2026-12-10_0153`, Trello #277)

With no page number read, `derm.fn_sheet_image_position` answers only for a ticket with ONE scan (printed page 1 = that
scan). With several scans it returns NULL and every caller refuses. Since `2026-12-10_0237` the trigger
`zz_place_when_page_read` on `derm.address_sheet_scan_reads` then stamps the waiting cards the moment a page number is read
(it calls the resolver; on any failure, or a card locked for 2 s, the reading is kept), and
`derm.fn_place_cards_awaiting_page_map` (finisher cron, every 10 minutes) is the net. Why: the filing places stamps while
`ocr-address-sheet-number` is still reading. On ticket-847757 five stamps were written 96 ms before scan 1 was read as
"1169-2", on the wrong scan, and nothing looks again at a placed stamp: the sheet stayed stuck for 2 days. Measured: the
stamp came first on 6 of 13 two-page sheets since Sep 14, 8 of 25 sheets with a known order were scanned back to front, 4
had wrong first stamps. `2026-08-28_0510` made the numbers be read but left the guess, which is why it came back.
Chosen from four options on 24 real sheets: guess 64 stamps on the wrong page; guess then repair the same until the job;
wait for the job 0 wrong but 2 to 12 minutes; on read 0 wrong and 1 to 20 seconds. Single-scan sheets are stamped at filing. Check `scripts/checks/stamp_page_order_never_guessed.sql` (one row `ok`; run it after any
change to this function or to the automatic stamping).

### 🛑 `stamp_page` IS AN ORDINAL INTO A LIST THAT MOVES. THE WITNESS IS WHAT MAKES IT SAFE (2026-08-24)

Fred deleted one address image of ticket-833395 in the DERM Tracker. The Stamp Studio then showed
**"3/3 stamped" over a blank sheet**: the counter reads `stamp_placed_at`, the renderer reads
`stamp_page`, and only the second one had broken.

**The mechanism.** `derm.address_row_map.stamp_page`, `derm.address_sheet_scan_reads.page` and
`derm.address_sheet_row_reads.page` are all **ordinals into `derm.ticket_page_images(white#)`**, a
list recomputed from the ticket's LIVE manifest images on every call. Remove an image and every
later ordinal slides down. `ticket_page_images`' own comment says OCR pages are appended
*"UNCONDITIONALLY in page order (existing stamp_page indexes must never move)"* and then discloses
the staleness gate two sentences later; the two halves of that comment contradict each other, and
the gate wins.

🛑 **THE BLANK PAGE IS THE MILD CASE.** Deleting the LAST image leaves an ordinal past the end and
the document goes blank, which is loud. Deleting a **MIDDLE** image leaves every ordinal IN RANGE
pointing at the WRONG page, and every bound check reads clean. `stamp_page` is `effective_page` in
`derm.v_stamp_row_bands` and therefore the page selector in `derm.fn_blackout_targets`, so that
produces a **customer-facing redaction built from the wrong page** rather than a blank card.

✅ **THE FIX: `derm.address_row_map.stamp_image_url`**, the image the stamp was placed on, captured
at placement time by `trg_ac_stamp_witness`, with `derm.fn_reconcile_stamp_pages(white#)` putting
the ordinal back from it. A trigger on `public.derm_manifests` fires it on the exact edit the DERM
Tracker makes. Deleting a page now re-points the surviving stamps automatically.
- The witness is captured by **one BEFORE trigger on the table, not by editing the five writers**
  (`set_stamp_position`, `auto_place_page`, `trg_autoplace_generated`, the resolver, and the next
  one). Every writer is covered and no body was retyped -- see the `CREATE OR REPLACE` rule above.
- 🛑 **It writes ONLY on a fresh placement** (INSERT, or `stamp_placed_at` changes). If it re-derived
  on any `stamp_page` change, the reconcile would confirm its own answer and the witness would be
  worthless. Renaming the trigger is also breaking: it must sort AFTER `trg_ab_autoplace_generated`.
- 🛑 **The reconcile is ALL-OR-NOTHING per ticket.** If any placed stamp's witnessed image is gone,
  it changes nothing and `derm.v_stamp_placement_health` reports the folder. A half-moved folder
  reads as healthy to a per-row check.
- 🛑 **It moves `stamp_page` ONLY.** It deliberately does NOT move `page_block_extents`,
  `page_row_rules` or `redacted_manifest_docs`. If the geometry no longer matches, the blackout lane
  re-blocks and the card goes BLANK until a person re-measures. Auto-moving an extent onto a page
  nobody measured is the act that leaked client data on 2026-08-19. A blank card is a complaint; a
  wrongly-redacted one is a regulator-facing document showing another client's line.

🛑 **WHY IT IS A WITNESS AND NOT A RE-KEY, which is the tempting "proper" fix.** `stamp_page` is the
PK of `page_block_extents` and `page_row_rules` across 626 published documents and 620 served rows
with manual band overrides. The deciding fact: **`derm.band_review` has no page column** -- it is
keyed on the band VALUES -- so a re-key leaves every human acceptance still matching while the band
describes a different physical page, converting this estate's human backstop into a false all-clear.

✅ **`derm.v_stamp_placement_health` is the watch list. Severity 1 must be EMPTY.**
Severity 2 is a stale page map (inert until the image set moves); severity 3 is a placed stamp with
no witness. ⚠ **The witness was backfilled from each stamp's own ordinal**, so `STAMP_IMAGE_MOVED`
detects divergence FROM 2026-08-24 ON and validates nothing historically. It found one thing on its
first run: `ticket-310607`'s scan read names `address_1.webp` while the live image is
`address_1.jpg`.

⚠ **`derm.sheet_page_images` disagrees with `ticket_page_images` on 17 of 131 folders and has no
reader.** Do not call it by hand to "check" a folder; it will give you the opposite of the truth.

### FP Blackout — customer-safe redacted DERM sheets (added 2026-07-10, Fred-approved)

The Field Portal's "DERM FOG eManifest" card serves a **server-side redacted copy** of the shared
multi-client address sheet: only the viewing client's Stamp-Studio band + the form header/footer are
visible; the whole measured roster region is blacked. Pipeline: Studio stamps → vision measurement pass
(`derm.page_block_extents` = full-roster extent per page, ALL slots incl. empty) → line-snapped bands
(`derm.v_stamp_row_bands`, manual > derived) → `derm.fn_blackout_targets` (gates: fully-banded sheet,
measured extent REQUIRED, order-consistency, page-identity, staleness fingerprint) → edge fn
`redact-manifest-sheet` (service_role-only; EXIF-safe; deletes superseded files) → `manifests/redacted/*`
→ `customer.work_orders.derm_manifest_url` (client-checked join). pg_cron `redact-manifest-sweep` (*/5,
limit 1 — edge CPU cap). The WWTP receipt card serves the raw disposal receipt ONLY when its image URL
is vision-classified safe in `derm.receipt_doc_class` (97/97 verified receipts; new uploads hidden until
classified). ⚠ RULES: NEW stamped pages generate NOTHING until a measurement pass adds their extent
(measure the page in the Stamp Studio, which writes through `derm.record_page_rules`; see below); NEVER widen the visible region
from banded-card math alone (that was the v2 leak, caught by Fred 2026-07-10 — see
`docs/audits/2026-07-10_ocr_band_refinement.md` + migrations `2026-07-10_fp_blackout_*.sql`).

✅ **Since 2026-11-12 all the copies of a sheet follow each other in seconds (`redact-manifest-sheet` v47).** Fred: *"if it can be done instantly then go ahead"*. A run still makes ONE copy, because one request has about 2 seconds of CPU. But a run that MADE a copy starts the next run itself (`chain` in the body, kept alive with `EdgeRuntime.waitUntil`, bounded by `MAX_CHAIN` = 60), until a run makes nothing. A run whose copy FAILED starts nothing: that copy waits for its retry and the 5-minute sweep carries on. The request at completion already existed (`derm.fn_publish_on_complete`, trigger `trg_zz_publish_on_complete` on `derm.stamp_sheet_status`), which is why the first copy was always ready in seconds; no migration was needed. Measured before: 73 copies in 30 days, 42 of them five minutes after the one before, and a sheet of 7 clients took 27 minutes. Live test on the test client 112-YA (tickets 111111 and 111112, 2026-11-12 5:21 PM ET): ONE sweep request made the two copies 2 seconds apart, then a run with nothing to do ended it; both files answer 200 and no error was recorded.
- 🛑 **Do not raise the cron's `limit` above 1 to go faster.** The chain is what gives each copy its own request and its own CPU allowance.
- 🛑 **The first retry of a failed copy is 5 minutes, then 30, then hours** (doubling, capped at 48). It was 2 hours first: on 2026-11-04 two uploads to storage answered 504 and two clients of #840647 waited 2 hours for their copy.
- A sweep that starts while a chain is running can make the same copy twice. It is harmless (the same file name, the same ledger row) and it was accepted.
- To undo: deploy the file as it was before commit of 2026-11-12 (`git log -- supabase/functions/redact-manifest-sheet/index.ts`).

**Update 2026-08-19: IT RECURRED, and there is now a DETECTOR. Read this before the 08-03 note.**

Fred, on client 306-16: *"i can't see the blackedout manifest even though is stamped by AI and then
manually by us"*. The stamp was real; the MEASUREMENT was missing, so `fn_blackout_targets` returned
nothing and the card was a permanent placeholder. **34 clients were in that state**, not one.

🛑 **THE FAILURE IS INVISIBLE BY CONSTRUCTION.** `redact-manifest-sweep` reports `succeeded` every
five minutes throughout, because **an empty work queue is a successful run**. Nothing else looks at
it. That is why it took a client noticing a blank card.

✅ **`derm.v_blackout_blocked_sheets` now names the state directly** (`2026-08-19_2320`). Empty is
healthy. Non-empty means those clients are seeing nothing. **Watch it after any stamping session.**

> ✅ **2026-09-02: unblocked the three SQL/vision-fixable folders (6 clients).** Fred reported 834287's
> FOG eManifest missing. Fixed `ticket-834287` (214-MYK, snap+extent, migration `2026-09-02_1240`),
> `ticket-830714` (009-CN×3/034-LG/187-HAI, extent only, `_1245`) and `ticket-312500` (023-GRO/051-PV,
> fresh detector run + snap+extent, `_1300`). Each pre-validated with `derm.check_page_geometry` (0
> violations) and **every served redacted doc opened by eye** = one client per document, all neighbours
> blacked; all 6 grade `ON_RULE`+`ONE_CLIENT`, `v_band_edges_off_rule` unaffected. **Blocked list is now
> 3 and all need a PERSON, not a migration:** `ticket-833049` (frozen by a CHECK constraint, by design),
> `window4-sheet1` (`cards_withheld`) and `window5-sheet3` (`no_stamp_timestamp`) — the last two need a
> stamp re-placed in the Stamp Studio (Yannick), not a measurement.
> ⚠ **The systemic gap that produced this backlog:** a `derm`-link sheet that arrives stamped never
> enters the automatic measure path — `derm.fn_sheet_row_ocr_targets` only offers sheets with an
> UN-placed card (`stamp_placed_at IS NULL`) — so its geometry is only ever set by hand or in the
> Studio. Until that path covers pre-placed sheets, expect this backlog to recur; watch
> `v_blackout_blocked_sheets`. **Closed for GENERATED sheets on 2026-09-14 by the finisher (see "GENERATED
> SHEETS FINISH THEMSELVES" below); a handwritten sheet still needs Draw the bands.**

> ✅ **2026-09-03: "COMPLETE" NOW MEANS THE SHEET WILL BE BLACKED OUT. That recurrence is closed at
> the source.** Fred: *"if it's marked as complete then after 5 min it needs a blackout. period, if
> not then it can't be marked as complete."* Steps 2+3 of
> `Building Apps/DERM Stamp Studio/docs/11-completion-gated-publish-spec.md`, shipped in
> `2026-09-03_1230` / `_1300` / `_1320`:
> - **`derm.fn_sheet_publishable(dump_folder)`** is now the ONE answer to "can this be blacked out?"
>   (NULL = yes). It wraps `v_blackout_blocked_sheets` + a per-stamped-page extent check. `authenticated`
>   holds EXECUTE so the Studio can show the reason.
> - Completion is gated on it: **the human path RAISES** (`set_sheet_completed`), **the automatic path
>   is a NO-OP** (`trg_a0_completion_requires_geometry`). 🛑 The automatic path must never RAISE - the
>   resolver and `trg_zy_generated_sheet_complete` do other work in the same transaction.
> - **Dirty tracking** (`trg_zz_dirty_on_card_change` on `address_row_map`) clears `completed` on any
>   card/stamp/band change; the existing reopen pin does the rest. It sorts AFTER `trg_zy_` deliberately.
> - 🛑 **`trg_generated_sheet_complete` had NO `reopened_at` check** and would have silently
>   re-completed a reopened sheet, erasing dirty state. Fixed in `_1230` PART 4.
> - **`fn_blackout_targets` now requires `completed`** (`_1300`). Measured no-op at install (all folders
>   complete, 0 targets), so **its exclusion arm is UNEXERCISED on real data** - do not read the clean
>   install as proof it behaves.
> - **`derm.v_blackout_completed_unpublished`** is the watchdog for the rule stated literally. EMPTY IS
>   HEALTHY. ⚠ It is NOT redundant with `v_blackout_blocked_sheets`: it caught two folders that pass
>   the cheap predicate yet are still refused by `fn_blackout_targets`' deeper fail-closed gates
>   (`derm/1194`, `window12-sheet11`, one client each). **The completion gate is therefore not
>   airtight, and the watchdog is why that is acceptable.** Do not widen the gate to call
>   `fn_blackout_targets` - its own comment forbids that in an interactive path.
> ⚠ **The blackout escalation email WAS working all along** (`health_alert_state` shows `blackout-health`
> alerted on 830714 / 312500 / 833049 and auto-resolved the first two once fixed). The gap was never the
> watchdog; it was that "complete" asserted nothing about the geometry.
> ✅ **A card on a page with NO IMAGE does not block completion (2026-10-01, `2026-10-01_1048`).** Fred, on
> 836361 (sheet 1124 printed on 2 pages, only page 1 scanned): *"only the stamped clients should get the
> blackout and if there's an image missing or a client missing for the stamp, then they don't get the blackout
> and that's it."* `derm.fn_card_page_missing(ticket, page)` is TRUE only when the ticket has images and the
> page is past the end of the list; such cards are skipped by `fn_sheet_publishable`, its `_detail` and
> `v_blackout_blocked_sheets`. `fn_blackout_targets` was already per page and is unchanged, so the card still
> gets no document. Imaged pages keep every guard; unknown (no ticket, no images) keeps the old behaviour.
> ⚠ So a completed sheet can now be MISSING a client's document silently: 288-PER on 836361 has none until its
> page 2 is uploaded and the sheet is re-completed.

🛑 **KEY ON (dump_folder, effective_page), NEVER ON THE FOLDER.** My own first sweep asked whether a
FOLDER had any extent and found 4 blocked folders. The gate is per PAGE, and the detector found
**5 folders / 8 pages** — `window5-sheet3` has an extent for page 2 and none for page 1, which a
folder-level check cannot see. The migration's VERIFY caught my wrong expectation and rolled the
whole thing back.
⚠ And `effective_page` is `COALESCE(stamp_page, page)`, i.e. the STAMP page. These genuinely differ:
ticket-311780's 306-16 row is `page=1, stamp_page=2`. Keying an extent on `page` writes rows that
satisfy nothing while the migration looks applied.

🛑 **THE DOCUMENTED RERUN PATH DOES NOT EXIST.** The 07-10 note above said to rerun
`ocr-band-measure` + `apply_bands.js`. **Neither is real**; grep finds them only in prose. Every
`page_block_extents` write in this repo's history has been a hand-authored migration. So a
measurement pass is a manual task, and nothing prevents the backlog rebuilding. It has now rebuilt
twice.

🛑 **SUPERSEDED 2026-10-05: the in-app re-measure (button AND its silent run on page open) is
REMOVED; a person now draws the lines in Draw the bands, which is required before a manual stamp.**
See "STAMP STUDIO: DRAW THE BANDS IS REQUIRED" above. The paragraph below is the record of what it
was; the runlen-v2 lines it wrote are still served and must stay.
✅ **THAT IS NO LONGER TRUE: THE STAMP STUDIO MEASURES ITS OWN PAGES (2026-08-28).** An operator
opens a page, presses re-measure, and the detector runs **in the browser** against the same scan the
Studio is already displaying; `derm.record_page_rules` (`2026-08-28_1520`) writes the result.
`derm.fn_validate_page_rules` refuses a bad set before it lands, checking shape, range, ascent,
`MIN_SEP 0.70`, alternation and a run-length phase split, and a supersession guard stops a FAILED
scan replacing an OK one. Rules are written on any grade **except** FAILED, deliberately: every
currently-blocked page grades SPARSE, so writing only on OK would have made the feature useless.
Spec: `docs/superpowers/specs/2026-08-28-in-app-printed-rule-detection-design.md`; the canonical
reference copy of the detector lives at
`Building Apps/DERM Stamp Studio/docs/printed-rule-detector.reference.js`.

🛑 **IT DOES NOT REPLACE JUDGEMENT, AND ONE KNOWN LIMITATION SURVIVES: THE END-BAR TRIM STRIPS ONLY
LONG BARS.** `classify.js` drops the form's header and footer bars from the alternating chain by
shape, dropping a LONG rule at each end that sits closer than 0.6 of a slot to its long neighbour.
On a page whose outermost rule at EACH end is SHORT the trim never fires, the real footer bar stays
in the chain, and every label below it inverts. `ticket-312024` p1 is that page: detection was
perfect (16 rules, boundaries 0.996 to 0.998, dividers 0.407 to 0.409) and the CLASSIFIER was wrong,
so `fn_validate_page_rules` correctly refused and wrote nothing. It was recorded by hand in
`2026-08-28_2010` with **only three `kind` labels changed**; every position, run and ink value is
the detector's own output.
⚠ **The limitation now costs twice.** Once that folder was serving, a scan that lost the roster's
FIRST and LAST boundary put two of its bands on `v_band_edges_off_rule` as false positives, one at
each end. Symmetry is the tell. Changing the trim means re-validating all 168 already-measured
pages, so it is its own piece of work and is NOT done.

✅ **GENERATED sheets (#1000+) can be templated at `25.8 / 64.4`**, the value measured for
ticket-310429, 831325 and 831938 and unchanged since. Their geometry comes from our own pdf-service,
so it is deterministic. **SCANNED sheets cannot** — measured fleet range is 23.6-29.4 top,
58.8-66.4 bottom, and templating one would be a guess about a customer-facing redaction. Two scanned
sheets (`ticket-832996`, `window5-sheet3`) are deliberately still blocked for that reason and need a
real vision pass.

**Update 2026-08-03: the GENERATED sheets have now been measured, and there is a SECOND way to snap
a page.** Two things above were true when written and are incomplete now.

1. **The 9 generated-sheet manifests were the live proof of the "no extent, no doc" rule, and they are
   fixed.** Generated sheets (#1000+) had never been through a vision pass, so `fn_blackout_targets`
   hard-gating on a `derm.page_block_extents` row returned **0 rows, nothing even queued**, and the FP
   FOG card was a permanent placeholder on all 9. Fred found it through his own invariant ("specially
   if they have a GDO Online Report, they must have a FoG eManifest", 041-MB / sheet 1072).
   `2026-08-03_0046` added the extents; `2026-08-03_0309` tightened them after Fred rejected the first
   pass on sight (*"you're removing too much, these top and bottom parts are not needed to be blacked
   out"*). Final values are the **measured span between the first and last printed form rule**, not a
   guess: `ticket-310429` p1 **25.8 / 64.4**, p2 **25.8 / 63.7**, `ticket-831325` p1 **25.8 / 64.4**
   (that scan is too light for the ink-density threshold, so it inherits p1's geometry).
   - 🛑 **NARROWING is the leak direction, widening is not.** The two boxes are opaque overwrites, so
     widening can only add black; a roster row above `blocks_top` or below `blocks_bottom` is served to
     the customer as-is.
   - 🛑 **NEVER re-derive an extent from `derm.v_stamp_row_bands`.** It is built
     `WHERE stamp_y_pct IS NOT NULL` and is therefore blind to a printed-but-UNSTAMPED slot. Sheet 1072
     page 2 has five printed slots and two stamped: a band-derived extent stops at 41.85% and serves
     everything below it. The extent must cover every printed slot, empty ones included.
   - The same release fixed an off-by-one in `redact-manifest-sheet` itself: ImageScript's `drawBox`
     takes a **1-based** y and fills `[y, y+h-1]`, so both boxes stopped one row short and a sliver of
     the previous client's address line survived. Pre-existing and fleet-wide; all 553 redacted docs
     were regenerated in place (same filenames, same URLs). Customer-side write-up:
     `Building Apps/Field Portal/docs/08-changelog.md`.
2. **`ocr-band-measure` + `apply_bands.js` is no longer the only route.** `2026-08-03_0340` added
   machine **band line-snapping** behind a confidence gate, backed by the new table
   `derm.page_row_rules` (PK `dump_folder, effective_page, rule_pct`: detected printed form-rule
   geometry as a % of page height). It writes through the EXISTING manual-override channel
   (`address_row_map.band_y0_pct` / `band_y1_pct`), so no view changed.
   🛑 **The gate is ALL-OR-NOTHING PER PAGE and must stay that way** (G1: every boundary finds a rule
   within 1.5% of page height; G2: bands stay monotonic and non-overlapping after snapping).
   Half-snapped bands stop tiling the roster, and a gap between two bands is a strip belonging to
   nobody, which is exactly how a neighbour's row becomes visible.
   ⚠ `band_source` is NOT written on that path, so a row showing `band_is_manual = true` may have been
   snapped by machine and not touched by a human. Full detail:
   `Building Apps/DERM Stamp Studio/docs/08-changelog.md`.

**🛑 UPDATE 2026-08-19, AND IT IS THE MOST IMPORTANT RULE IN THIS SECTION: AN EXTENT DOES NOT
REDACT ANYTHING. IT OPENS THE GATE ONTO WHATEVER BANDS ALREADY EXIST. NEVER ADD ONE TO A SHEET
WHOSE BANDS ARE STILL DERIVED.** Adding a `page_block_extents` row is the *unsafe* act, not the safe
one, because `fn_blackout_targets` then starts publishing that page using bands that were never on
the paper. A DERIVED band is a stamp-midpoint heuristic (`v_stamp_row_bands`), and the stamp template
is a FIXED set of y values reused across sheets, so it does not match any particular scan.

Measured the hard way. Six extents were inserted at 21:06:58Z with the blanket values `25.8 / 64.4`
copied from `2026-08-03_0309` (which measured a *different* sheet), and the `*/5` sweep published
**30 redacted documents in 90 seconds**. Three separate exposures, all confirmed by opening the
served files, not by reasoning:
  - **ticket-833049** served its five `effective_page` 1 clients a page they do not appear on. Tell:
    the object name carries the fingerprint, and all five page-1/page-2 pairs were byte-identical
    (`m1713-a6eaf476ac.jpg` == `m1716-a6eaf476ac.jpg`, 144,028 bytes).
  - **ticket-311780 / ticket-832487** left the top of the first client's slot unblacked for every
    page-mate, plus interior slivers to 1.665pp (~10px, a full text line).
  - **ticket-310590 p2**, live since 2026-08-10 and unrelated: **165-LPB is PRINTED on the sheet but
    owns no `address_row_map` row**, so the derived bands stretched across its slot from both sides.
    004-BAO's document showed 165-LPB's GDO number and name; 186-PV's showed its street address.
Repaired in `2026-08-19_2355`: 28 bands snapped to detected rules, 6 extents corrected, all 38
mis-redacted documents withdrawn, 28 regenerated and verified 129/129 regions per-pixel.

Rules that fall out of it, and the reasoning is what matters, not the numbers:
- **An unowned printed slot is the dangerous shape**, and there are two kinds: an *empty* slot (fine,
  nothing to leak) and a slot printed for a client we hold **no row for** (leaks). Derived bands do
  not know a slot exists, so they stretch across it. Snapped bands leave it to nobody and both black
  boxes cover it. **Check for a printed-but-unrowed facility before trusting any page.**
- **`band_y0`/`band_y1` must each BE a detected `page_row_rules.rule_pct`.** That is the only check
  that fails on derived bands, on a uniformly shifted tiling, and on a partly-stamped roster.
  "Bands tile contiguously" and "each stamp sits inside its own band" both PASS on the bands that
  leaked, so neither is evidence of anything.
- **The extent is bound to the printed roster, never to the band envelope.** Assert
  `top_pct <= min(band_y0)` and `bottom_pct >= max(band_y1)`, never equality: `ticket-310590` p1's
  fifth slot is empty, so its extent is deliberately WIDER than its bands. Equality would shrink the
  extent off the empty slot, which is the `2026-08-03_0046` leak.
- **G1 in `2026-08-03_0340` is NOT a gate to override.** If it fails, you are almost certainly
  evaluating it against DERIVED bands, which is the wrong operand. Against snapped bands it passes at
  distance 0.000 by construction. A first draft of `2026-08-19_2355` framed this as an override and
  was wrong; the same page's residual (1.665) appeared in that draft as both "the worst leak we
  prevent" and "not a G1 failure".
- **`fn_blackout_targets`' page-identity check is scoped to `source='claude-vision-v1'` and is
  therefore INERT for every `derm-link` sheet**, which is all of these. Until that changes, a person
  reading the client names off each scan is the only page-identity check that exists. Do it.
- **Reverse image order is NOT itself a defect.** `ticket-310590`'s `address_1` is the sheet printed
  "Page 2 of 2" and it is correct, because all that matters is that `imgs[effective_page]` holds the
  clients assigned to that `effective_page`. `ticket-833049` fails that real test; 310590 does not.
- 🛑 **Deleting an extent does NOT withdraw a published document.** `customer.work_orders` reads
  `derm.redacted_manifest_docs.url` directly and nothing garbage-collects it, so closing the gate
  leaves every bad document served *forever* and unregenerable. Withdrawing means deleting the
  `redacted_manifest_docs` row. And roll back in the order extents -> bands -> docs: NULLing bands
  first re-stales the fingerprint and the sweep republishes from the derived bands.

✅ **`ticket-833049` WAS UNFROZEN ON 2026-09-07** (`2026-09-07_1730_unfreeze_ticket_833049`, Fred: "yes
remove the freeze"): the CHECK `page_block_extents_no_ticket_833049` is dropped, the general defect is
guarded by `trg_zz_page_image_injective`, and the folder serves its 10 documents. The record of why it
was frozen follows. It was held by that constraint from `2026-08-19_2355` until then.
`ticket_page_images` groups on `address_row_map.page`, and nine of its ten rows say page=1 while one
says page=2, so it emits `[address_1, address_1, address_2]` and `effective_page` 1 resolves to the
physical page 2 image. ⚠ **The obvious one-line fix (normalise the page=2 row) DOUBLES the exposure
from 5 clients to 10 and erases the only machine-visible tell** - and that row is in fact the only
one that agrees with the paper. It is also a handwritten **6-slot** form carrying 5-slot template
bands. Read PART 5 of `docs/migrations/2026-08-19_2355` before dropping that constraint.

🛑 **CORRECTED 2026-09-03 BY READING THE PAPER. "That row is in fact the only one that agrees with
the paper" IS TRUE OF THAT ONE CARD AND FALSE AS A DESCRIPTION OF THE FOLDER, AND THE DIFFERENCE
DECIDES THE REPAIR.** I fetched both scans from the bucket and read the Section B rosters:

| image | printed sheet no. | printed roster, in printed order | currently at |
|---|---|---|---|
| `derm/1710/address_1.jpg` | **338** | 179-CIG Espanola Cigars · 83-SHUL The Shul · The Carrot Express Coral Gables (092-TCE) · 029-JOS Josh's Deli · 082 The Fresh Carrot of Surfside | **effective_page 2** |
| `derm/1710/address_2.jpg` | **387** | Ceviche Inka (114-CI) · AVA (168-AVA) · Yaya (221-YAS) · La Spaziotto (222-SPE) · MYK Brickell (214-MYK) | **effective_page 1** |

Each group's stamps run 29.800 -> 60.040 in exact printed order. **So it is a straight two-page
TRANSPOSITION: 0 of 10 correct today, 10 of 10 after a swap** - the same signature that settled
`ticket-833813` and `ticket-312433`. The WHOLE effective_page-2 group is right and the WHOLE
effective_page-1 group is wrong; card 972 is simply one member of the correct group, not a lone
witness. Reading it as the tell led to the conclusion that the folder could not be adjudicated.
🛑 **The "doubles the exposure" warning STANDS, and for a better reason than the one recorded:**
normalising `page` WITHOUT also swapping `stamp_page` would move the correct group onto the wrong
scan as well. The two must ship together, and the CHECK stays on until the swap is verified.
🛑 Also read off the paper: **both are SEPARATE handwritten pads (338 and 387), not two pages of one
sheet**, both 6-slot with the 6th slot empty, and neither number carries a `-N` suffix - so
`fn_sheet_image_position` fell through to identity for this folder (since `2026-12-10_0153` it answers NULL: two scans, no
page number).
🛑 **10 clients have had no document since 2026-08-17.** The ordered repair is section 6 of
[`docs/superpowers/specs/2026-09-03-derm-page-integrity-plan.md`](docs/superpowers/specs/2026-09-03-derm-page-integrity-plan.md);
serving them is Fred's call, not a repair to be done unattended.

**⚠ STILL OPEN, needs Fred: 31 already-serving pages carrying 109 documents are still on DERIVED
bands.** Tonight's sheets were simply the ones that got extents. Every one of those pages has the
same class of misalignment and wants the same snap.

> **MOSTLY CLOSED 2026-08-20 by `2026-08-20_1538_snap_remaining_derived_bands.sql`.** Re-measured
> against the real test (does the row carry a `band_y0_pct`/`band_y1_pct` override) rather than the
> counts above: **71 served documents on derived bands, not 109**. 63 rows across 17 pages were
> snapped onto detected printed rules and are regenerating. `2026-08-20_1610` then fitted 4 more.
> **13 documents across 7 pages remain and need a person**, split three ways, because the three groups need different answers:
>
> | group | pages | what is true |
> |---|---|---|
> | measured neighbour exposure | `ticket-311045` p1 (1.60pp), `ticket-310607` p1 (1.57pp), `ticket-832194` p2 (1.40pp), `ticket-831047` p1 (1.01pp) | real, same order as the 1.665pp leak confirmed on 2026-08-19 |
> | detection failed, exposure UNKNOWN | `ticket-831102` p1+p2, `ticket-831325` p1 | dark scans (roster median 210-216 vs 244-255 everywhere that worked) |
> | no exposure, left alone deliberately | `ticket-831710` p1 | fails G1 at 1.512 but every error is INWARD, so it crops its own row and reveals nobody |
>
> 🛑 **Do NOT quote the raw numbers for the middle group (23.3pp, 17.4pp, 11.4pp).** Only 3 rules
> were detected where 4 edges were needed, so every edge snapped to the same rule and the arithmetic
> is an artifact of a failed instrument. The honest word is "unknown".
>
> **🛑 THE FORM PRINTS MID-SLOT DIVIDERS AS WELL AS SLOT BOUNDARIES, SO "SNAP TO THE NEAREST
> RULE" IS AMBIGUOUS. This is the most reusable thing learned here.** Detected rules sit ~3.5pp
> apart while a client's printed slot is ~7.8pp, so a nearest-rule snap can land on a divider. On
> `ticket-310607` one edge had candidates 1.82 and 2.34 away: a coin flip, not a measurement. **That
> ambiguity, not the size of the derived error, is what makes a page unsafe to snap.**
>
> ⇒ Fit a **contiguous tiling** across the whole roster instead, and believe it only when three
> independent checks agree: (T1) every client's `stamp_y_pct` falls strictly inside its assigned
> slot, which is strong because a human placed that stamp on that client's own row; (T2) the tiling
> is contiguous, monotonic and no two clients share a slot; (T3) the chain's first and last boundary
> match the independently measured extent. `2026-08-20_1610` did this for `ticket-310607` (4 rows,
> each old band reaching 1.16-1.57pp past a printed rule into the row below).
> ⚠ Independent corroboration worth knowing: the true boundaries ink **darker** than the dividers
> between them (0.82 vs 0.75 mean). Do not use ink to choose the tiling, but do check it agrees.
> ⚠ **A tiling that "passes" can still be wrong.** Two pages passed T1-T3 and were rejected by eye:
> their slots were unevenly spaced (11.7 / 14.4 / 11.9) and on one the stamp sat 0.08pp off a
> boundary, so T1 passed on a technicality. Require roughly uniform spacing and real clearance.
>
> **✅ A PROVABLY LEAK-FREE FALLBACK EXISTS, and it needs a product decision rather than more
> analysis.** Setting a band to the two detected rules that BRACKET its stamp cannot leak: every
> slot boundary is itself a detected rule, so a bracketing interval can never cross one. The cost is
> that where a divider falls between them the client sees about half of their own row. That is a
> customer-visible degradation, so it is Fred's call, not a cleanup. Withdrawing the document is the
> other option and produces the blank FOG card he objected to on 2026-08-19.
>
> ⚠ **`fn_blackout_targets(p_limit integer DEFAULT 3)`.** Calling it with no argument returns 3 rows
> and looks like an empty backlog. I read that as "only 3 of 63 will regenerate" and nearly reported
> the migration as inert. Pass a real limit.
>
> ⚠ **4 rows on `ticket-828604` were snapped but could not regenerate**: `fn_blackout_targets`
> gates on `stamp_placed_at IS NOT NULL` and those rows had none, so their documents were frozen
> snapshots carrying bands whose source no longer existed. Improving the data did not republish them.
> **✅ RESOLVED 2026-08-27**: Fred re-placed all four stamps in the Studio at 11:06 ET, and
> `2026-08-27_1337` then measured the page; all four documents regenerated. The RULE stands and is
> the reusable part: a card with a band but no `stamp_placed_at` is unpublishable, and no amount of
> better geometry changes that. Only a stamp does.

### ✅ A MANIFEST CAN NOW SERVE ONE REDACTED DOCUMENT PER PAGE (2026-08-27)

`derm.redacted_manifest_docs` is keyed **(manifest_id, effective_page)**, not manifest_id alone.
`derm.fn_blackout_targets` elects ONE **folder** per manifest and keeps **every page** of it.
`customer.get_work_order` returns **`work_order.fog_documents`**, one `{effective_page, url}` per page.

**Why:** a client whose printed rows span two pages of one sheet could only be served one of them.
Two were: **043-MIL** (permits on rows 5|6 of sheet 1082, different images) and **022-GRO** (one
client written on both pages of a handwritten pad, not a permit case at all). Both now serve both
pages, verified by opening the files.

🛑 **THE FOLDER ELECTION IS STILL LOAD-BEARING. Do NOT key on (manifest_id, effective_page) alone** —
5 manifests carry placed cards in two folders and **4 of them collide on that pair** (1246/1247/1248/
1249 are the same paper carded in both `derm/1246` and `ticket-828604`, at the SAME page 1). Without
an election each folder emits a target that upserts the same row and fights every sweep.

🛑 **`address_row_map.page` IS THE OCR PAGE AND IS NOT THE PAGE THE STAMP IS ON. Setting it to 2
CORRUPTS THE IMAGE LIST.** `derm.ticket_page_images` builds its array from `page`, so a row claiming
page 2 while carrying `address_1.JPG` APPENDS a duplicate entry and every later ordinal re-points at
a different scan. Measured on ticket-832194: `[address_1, address_2]` became
`[address_1, address_1, address_2]`, which would have made two neighbours redact the WRONG PAGE —
the `ticket-833049` defect. **Every card on a folder shares one `page`; only `stamp_page` varies.**
Assert `ticket_page_images` is byte-identical before and after any card insert.

🛑 **THAT SENTENCE IS A GOOD HABIT AND A FALSE CONSTRAINT, AND THE DIFFERENCE MATTERS BECAUSE THERE
IS NOW A GUARD (2026-09-03).** Measured: **19 of 138 folders carry more than one `page`** (98 of 726
rows) and **17 of them are LEGITIMATE** multi-page OCR sheets. A trigger enforcing "every card on a
folder shares one `page`" literally would refuse 96 good rows. What separates the 17 good folders
from the 2 bad ones is a BIJECTION — `n_pages == n_distinct_images` — so the shippable invariant is
its injective half, scoped to `white_manifest_number` because that, not `dump_folder`, is what
`ticket_page_images` GROUPs on:

> within one `white_manifest_number`, no two distinct `page` values may carry the same
> non-`'pending'` `image_url`

That is **`trg_zz_page_image_injective`** (`2026-09-03_1510`), a DEFERRABLE constraint trigger, and
it refuses the shape at COMMIT with `23514` and an operator hint. Measured before installing: 18 rows
across exactly 2 manifests (833049, 834742), **zero legitimate rows**; replayed over the whole
`audit.logs` history it fires on 5 folder/image pairs ever, 4 real defects and 1 deleted smoke-test
fixture.
⚠ **The tempting STRONGER check is blind to this defect**: "`ticket_page_images[page]` must equal
the row's own `image_url`" passes on `ticket-833049`, because both its pages hold `address_1` and the
array holds `address_1` twice, so both rows match. Injectivity is the predicate that separates them.
⚠ **The guard is NO-WORSE, not absolute** (same decision as `derm.save_page_geometry`): it skips an
UPDATE that moves none of `(white_manifest_number, page, image_url)`, so `ticket-833049` — the one
remaining violator, frozen by design — stays editable for band edits, stamp clears and its eventual
repair, while a write that MOVES a card into the violating shape is still refused. Both halves are
proven by controls in the migration and by two post-commit probes on live Prod.

🛑 **AND THE GENERATOR WAS A TRIGGER, NOT A PERSON. THREE ROUTES WERE CLOSED IN THE SAME MIGRATION;
A GUARD ALONE WOULD HAVE BEEN A REGRESSION.**
1. **`derm.trg_autoplace_generated` ran `NEW.page := v_img`** — the image position — **without ever
   setting a matching `image_url`.** A catalogue sweep shows it is the ONLY object in the database
   that assigns `NEW.page`. It has produced a `page > 1` row exactly **twice** in production history
   and corrupted it **both times**: `ticket-833049` card 972 (2026-08-17) and `ticket-834742` card
   1106 (2026-09-03). **0 of 2 correct.** The assignment is removed; `NEW.stamp_page := v_img` was
   always the right half and stays.
2. **`derm.add_sheet_client`** fell back to the folder-wide `min(image_url)` — page 1's image —
   when the caller named a page with no card yet, and inserted it at the caller's page. It is
   EXECUTE-granted to `authenticated` and is the operator's "Add client" path, so this was reachable
   by clicking page 2 of a folder whose cards are all on page 1.
3. **`derm.add_extra_client_card`** wrote the client's existing card's `image_url` at
   `coalesce(p_page,1)` — the same shape whenever those two differ.

Both `add_*` now resolve through **`derm.fn_page_image_url(dump_folder, page)`** (arm 1: a card
already on that page; arm 2: `ticket_page_images[page]`, valid because all 138 folders have
contiguous pages 1..N) and **RAISE rather than borrow** when it returns NULL.
⇒ Without those three fixes the guard would have turned a silent corruption into a hard failure of a
legitimate filing: route 1 fires on any generated sheet whose client sits on printed page 2.

⚠ **`ticket-834742` was repaired by `2026-09-03_1500`** (card 1106 `page` 2 -> 1, then
`fn_reconcile_stamp_pages` moved 5 ordinals FROM THE WITNESS, then the 14 `page_row_rules` + 1
`page_rule_scans` rows followed 3 -> 2, and the one `address_sheet_scan_reads` row taken THROUGH the
duplicate was deleted). It serves 0 documents, so nothing had to be withdrawn.
🛑 **It still needs a person before it can publish**: `address_2.jpg` has never had its sheet number
read, so `fn_sheet_image_position('ticket-834742', 2)` correctly returns NULL, and the five page-2
cards are still on DERIVED bands with no extent. Snap-then-extent is a separate reviewed migration
and must come AFTER somebody opens `address_2.jpg` and confirms the five clients printed on it.

🛑 **CORRECTIONS TO THE BLOCK ABOVE, FROM A 163-AGENT ADVERSARIAL AUDIT OF IT (2026-09-03).**
52 findings raised, 48 refuted, 4 survived. Verdict: safe, do not revert. Two of the four were mine:

1. **`19 of 138 folders / 98 of 726 rows` IS A PRE-REPAIR OBSERVATION, NOT THE CURRENT STATE.**
   Measured after `2026-09-03_1500` the live numbers are **18 folders and 97 rows** - `ticket-834742`
   left the multi-page population when it was repaired. The 19/98 figures are the ones the guard was
   *designed against* and are kept for that reason; do not quote them as today's census. And the
   parenthetical reads as "98 rows live in those folders", which it is not: it is the count of rows
   whose `page` is above 1.
2. 🛑 **THE FIRST GUARD WAS NOT NO-WORSE, DESPITE THIS FILE SAYING IT WAS. FIXED BY
   `2026-09-03_1600`.** The skip was gated on `IF TG_OP = 'UPDATE'`, so it never applied to an
   INSERT, and the predicate asked *"is this white manifest violating?"* rather than *"did this row
   put its page into that image's page-set?"*. So **any** insert into an already-violating folder was
   refused, including a correct one - and since the trigger is DEFERRED, the `23514` lands at COMMIT,
   **outside `derm._materialize_card`'s `EXCEPTION WHEN unique_violation` handler**, aborting the
   whole filing. Re-linking a card on `ticket-833049` - the estate's own documented recovery action -
   was broken by a guard whose stated purpose was to leave that folder workable.
   The predicate is now scoped to `NEW.image_url` and refuses only when no OLDER row (`id <`) already
   carries that image on that page. `id <` rather than `id <>` is load-bearing: with `<>`, two
   siblings inserted in one statement would each see the other and both pass.
   ⚠ **Why the original VERIFY missed it: all four of its live controls tested a clean INSERT on a
   CLEAN folder, a duplicate INSERT on a CLEAN folder, a no-op UPDATE on the violator and a page-move
   UPDATE on the violator. None tested a LEGITIMATE INSERT INTO THE VIOLATING FOLDER**, which is the
   one cell where both defects live. Enumerate the COMBINATIONS (operation x folder-state x
   row-legitimacy), not one cell per variable - the same lesson `fn_lock_manual_derm_required`
   already taught this estate on 2026-08-05, re-learned.
   ⚠ **And `SET CONSTRAINTS ALL IMMEDIATE` is mandatory when probing a DEFERRED constraint trigger
   inside a rolled-back transaction.** Without it the check never runs and the probe returns a
   confident ACCEPTED. My first reproduction attempt did exactly that and briefly "refuted" a real
   finding.

🛑 **THE GUARD DEFENDS `page`. THE COLUMN THAT DECIDES WHICH SCAN A CLIENT'S DOCUMENT IS CUT FROM IS
`stamp_page`, AND IT IS STILL UNGUARDED. THIS IS THE LIVE FOOT-GUN (pre-existing, NOT introduced by
the 2026-09-03 work).** `effective_page = COALESCE(stamp_page, page)` is what `fn_blackout_targets`
indexes `imgs[effective_page]` with, and **`derm.auto_place_page(folder, page)` filters its roster on
`g.page`, not on `COALESCE(g.stamp_page, g.page)`** (read off the live body). After the repair all ten
`ticket-834742` cards carry `page = 1` while five carry `stamp_page = 2`, so those five appear only in
the **page-1** roster. The audit demonstrated the consequence end to end in a rolled-back probe
through the real RPCs:

```
clear_stamp_position(1105); auto_place_page('ticket-834742', 1)   -> placed 1
   card 1105: stamp_page 2 -> 1, witness address_2 -> address_1, effective_page 2 -> 1
   trg_zz_page_image_injective: SILENT (page and image_url unchanged)
auto_place_page('ticket-834742', 2)                                -> placed 0  (roster keys on page)
then add the page-2 extent + complete:  fn_blackout_targets 10 -> 8
   client 279 and client 500: NO DOCUMENT AT ALL
   client 341: revealed window widened 2.8pp;  client 375: widened at both ends
```

⇒ **The estate's own instruction "re-place that stamp in the Studio" silently mis-files a page-2
client.** 106 cards across 24 folders already have `page <> stamp_page`, so this is estate-wide, not a
834742 quirk. The first proposed fix was to key `auto_place_page`'s roster on
`COALESCE(stamp_page, page)` and extend the guard to refuse a `stamp_page` move that lands on an image
differing from the row's own `stamp_image_url` witness; that is not what shipped (next paragraph).

🛑 **SHIPPED 2026-09-03 (`2026-09-03_2100`), AND THE FIX ABOVE IS NOT THE ONE THAT WORKS. Do not
re-derive it.** Changing only the roster to `COALESCE(stamp_page, page)` is a **no-op**: measured, 0
of 23 unplaced cards differ under the two predicates (control: 23 unplaced cards exist). It also
would not have prevented the harm, because **`derm.clear_stamp_position` sets `stamp_page = NULL`
first**, so after a clear the COALESCE collapses back to `page` - the field carrying no information.
**The locator is destroyed by the CLEAR, not lost by the predicate.** What shipped is BOTH halves in
one migration: `clear_stamp_position` keeps `stamp_page` (it still clears the point, the placement,
the witness and the bands), and `auto_place_page` rosters on `COALESCE(g.stamp_page, g.page)` in both
its skipped-count SELECT and its UPDATE.
🛑 **The risk this note used to imply - "a card with a `stamp_page` and no `stamp_placed_at` freezes
a folder" - was measured and is FALSE.** Every arm of `derm.v_blackout_blocked_sheets`
(`no_stamp_timestamp`, `cards_withheld`, `frozen_closed_world`, `needs_snap_then_extent`) keys on
**`stamp_y_pct IS NOT NULL`**, never on `stamp_page`; so does `derm.v_stamp_row_bands` and therefore
the closed-world gate in `fn_blackout_targets`. `stamp_y_pct` is still nulled by the clear. The
migration's VERIFY asserts the blocked worklist is byte-identical across the change.

✅ **RESOLVED THE SAME EVENING: the app half shipped at 21:15 ET, so the Studio and the server now pick a card's page the same way.**
The Studio's per-page card list now reads `(e.stamp_page ?? e.page) === <tab>`. Verified in the LIVE
published bundle rather than from the chat: walked to closure, 24 chunks / 939,075 bytes, with
`fn_sheet_publishable` and `auto_place_page` as positive controls; the new predicate appears **2**
times (eager + lazy route chunk) and the old raw-`page` filter **0**. Client and server now agree.
⚠ Nothing looks different on a fully-placed folder - the fix only bites after a stamp is CLEARED.
✅ Reassurance the audit did produce, and nothing else had: left alone, the pipeline is CORRECT. With
the page-2 extent added, `fn_blackout_targets` emits **10 targets correctly split** - clients
371/374/491/500/558 on `address_1.jpg` at effective_page 1, clients 57/279/341/375/477 on
`address_2.jpg` at effective_page 2, each with its own band. The row-level `image_url = address_1` on
all ten cards is harmless because the redactor indexes `imgs[effective_page]`, never the row's URL.

🛑 **UNTIL `2026-09-03_2210`, `derm.fn_sheet_number_ocr_targets()` RETURNED 0 ROWS ESTATE-WIDE, SO CRON 24
`sheet-number-ocr-sweep` (jobid 24, `2-59/10`, ACTIVE) WAS A STRUCTURAL NO-OP.** Measured with a
positive control - `fn_sheet_number_ocr_targets_for(ARRAY['834742'])` returns 1 row, so the machinery
works and the zero is not a broken instrument. Both arms were drained:
- **Arm A** needs a card with `stamp_placed_at IS NULL`. Population across every `ticket-%` folder:
  **0 cards, 0 folders.**
- **Arm B** is documented SELF-DRAINING - it stops offering a folder once any scan read exists.
  Population: **20 multi-image `ticket-%` folders, all 20 already have one.**
⇒ **The sweep whose whole job is catching a reversed scan pair could never fire again**, and a reversed
pair is precisely what put every stamp on the wrong scan on `ticket-833813` and `ticket-312433`. The
fix (shipped below) was to make Arm B drain per PAGE rather than per FOLDER.

✅ **FIXED 2026-09-03 (`2026-09-03_2210`), AND FRED RESHAPED IT FROM A SCHEDULE INTO AN EVENT.**
His rule: *"it should only be done once per manifest (in all it's pages), unless there is an update
of the manifest (like adding, deleting pages, etc)... so instead of a cron, maybe a trigger."*

🛑 **THE ROOT CAUSE WAS THE PREDICATE, NOT THE SCHEDULE.** Both arms asked "has this page EVER been
read?" with **`image_url` never compared**, so a page was never re-offered even when the image at
that position CHANGED. Delete a page and every later position holds a different scan while the stale
reads keep asserting the old mapping. The predicate is now derived and needs no state:

> an image position needs reading IFF no scan read names the image that is at that position NOW

which is Fred's rule exactly: read once per page; re-read only on an added, deleted or replaced page;
otherwise never again. It is also SELF-HEALING, where a trigger-fed queue would miss the SQL
backfills this estate does constantly.

- `derm.v_sheet_number_ocr_backlog` is the derived predicate, **scope-free on purpose** so the gap
  below stays countable. `derm.fn_sheet_number_ocr_targets` reads it and is now VOLATILE.
- **Trigger `zzz_request_sheet_number_ocr`** on `public.derm_manifests` (per STATEMENT, only when
  backlog exists) supplies immediacy; the cron stays as the safety net and now makes **no HTTP call
  when there is nothing to do**, the same shape as `city-email-sweep`.
- `derm.sheet_number_ocr_attempts` bounds ONLY the handler's EXCEPTION path. Measured from the
  source: `ocr-address-sheet-number` upserts on `(dump_folder, page)` **including `image_url`** and
  writes even when the number is unreadable, so the backlog self-drains after any attempt it
  actually reaches; but a failed image fetch or vision error does `continue` WITHOUT writing, and
  that alone would retry for ever. `image_url` is IN the ledger key, so replacing a scan re-arms it
  with no expiry logic. The attempt is recorded when the target is HANDED OUT, so a worker that dies
  mid-call still consumes its budget, which is the fail-safe direction.
  ✅ Since 2026-10-05 a vision reply that did not stop with `end_turn` (cut off at `max_tokens`, or a
  `refusal`) also takes that no-write path, and `max_tokens` is 2048, not 32: an empty cut-off reply
  used to classify as `unreadable` and drain the page for good. Test:
  `node scripts/checks/ocr_sheet_number_guard.mjs` (runs the real `index.ts` against stubs). A vm stub test of a
  function that imports a `_shared` helper loads it through `scripts/checks/edge_vm_source.mjs` (2026-10-28).

🛑 **SCOPE IS UNCHANGED AND THE GAP IS REPORTED, NOT CLOSED.** The `ticket-%` filter is justified on
"a read can never be used" for `window*` folders, which is **the same premise Arm B exists to
refute** - true for auto-placement, false for page identity. Measured:

| folder shape | multi-image positions | unread | folders |
|---|---|---|---|
| `ticket-%` | 42 | **0** | 20 |
| `derm/*` | 11 | **0** | 4 |
| `window*` | 35 | **35** | 17 |

**Those 17 `window*` folders serve 157 client documents**, and `window*` accounts for **371 of the
677** served overall; their page mapping has never been machine-checked. Reading them costs 35 vision
calls on handwritten pads whose reads may be garbage (one run read `window12-sheet9` as `224`), so it
is a client-facing decision for Fred, not a repair. Widening the filter is one line.
⚠ Mitigating, so the risk is not overstated: `fn_sheet_image_position` only honours a
high-confidence read carrying a `-N` SUFFIX, so unsuffixed noise like `224` is inert.

🛑 **UNATTENDED RE-PLACEMENT IS DELIBERATELY NOT SHIPPED.** ✅ **Superseded 2026-09-14: shipped as
Step A of the generated-sheet finisher, with the row-read requirement that makes it safe (see
"GENERATED SHEETS FINISH THEMSELVES" below). The paragraph is kept as the record of why it waited.**
The timing half stands: `ticket-834742`
was filed at 12:20:39 and its OCR ran **9m24s later**, and even a trigger cannot guarantee the read
beats the filing. Since `2026-09-03_1510` a missing map no longer corrupts anything, so the failure
mode is a silently UNPLACED card rather than a wrongly-placed one. Auto-placement is what put every
stamp on the wrong scan on three folders; a second unattended placement path firing on freshly-changed
page maps is how that class returns. What ships is the detector **`derm.v_cards_awaiting_page_map`**.
EMPTY IS HEALTHY, and it is empty.

⚠ **The in-scope backlog is 0 today, so the install proves nothing on live data.** The migration
therefore drives the whole state machine on a synthetic two-page folder inside a rolled-back
savepoint (read once -> a wrong-image read does NOT drain it -> the correct read drains it -> a
replaced image re-arms it -> 3 attempts stop it being offered while it stays VISIBLE in the backlog
-> replacing the image re-arms the budget), with **two MUTATION CONTROLS proving the OLD
read-presence predicate is blind to both cases that matter**.
⚠ This is also why `ticket-834742`'s open question cannot resolve itself: `address_2.jpg` has never
had its sheet number read, `fn_sheet_image_position('ticket-834742', 2)` is NULL, and no automatic
path will ever ask again.

⚠ **"ticket-834742 served 0 documents, so no client saw anything" is TRUE but was true by ORDERING
LUCK, not by design, and the margin was ~9 minutes.** `audit.logs` on `derm.stamp_sheet_status`: the
sheet auto-completed at **12:20:39 ET in the very transaction that inserted the corrupt card**, and
was reopened at **12:31:22** - **10m42s completed AND corrupt**, spanning two runs of the 5-minute
redaction sweep. Nothing published for one reason: `fn_blackout_targets`' `geo` CTE hard-JOINs
`derm.page_block_extents`, and this folder's only extent row was written at 13:06:35, 35 minutes
later. **"0 rows in `redacted_manifest_docs`" is the outcome, not the mechanism** - do not cite it as
evidence a corrupt sheet is safe.

⚠ **`ticket-833049` was a CUSTOMER BACKLOG, not a footnote:** 10 client documents undelivered from
2026-08-17 until the 2026-09-07 unfreeze. Four audit lenses had read its "0 redacted documents" as
reassurance. A completed sheet that publishes nothing is a backlog; watch `v_blackout_completed_unpublished`.

⚠ **A new card must be inserted ALREADY STAMPED.** An unstamped card freezes the whole folder
(closed-world gate), and `trg_ab_autoplace_generated` only fires when `stamp_placed_at IS NULL` — its
slot resolves the client's FIRST printed row, so letting it run puts the second permit's card on the
first permit's row.

⚠ **`customer.work_orders` joins the ledger through a LATERAL pinning the first page.** A plain join
fans the view to one row per page, silently, for every consumer. `derm_manifest_url` is now page 1 of
N and is kept only for compatibility; read `fog_documents`.

⚠ **`v_blackout_blocked_sheets` needed NO change and this was checked**: both its ledger joins are
inside `EXISTS` (semi-joins) and every aggregate is over `address_row_map`, so extra rows cannot
inflate its counts.

### 🛑 A BLACKOUT FOLDER CAN BE FROZEN AND SERVING, AND UNTIL 2026-08-27 NOTHING COULD SEE IT

`derm.fn_blackout_targets` carries a **whole-folder closed-world gate**:

```sql
AND NOT EXISTS (SELECT 1 FROM derm.address_row_map r2
                LEFT JOIN derm.v_stamp_row_bands b2 ON b2.id = r2.id
                WHERE r2.dump_folder = r.dump_folder AND b2.id IS NULL)
```

and `derm.v_stamp_row_bands` is `... WHERE stamp_y_pct IS NOT NULL`. **So ONE card anywhere in a
folder with no stamp POINT excludes EVERY card in that folder from regenerating, permanently.**

🛑 **And `derm.v_blackout_blocked_sheets` -- the view this file tells you to watch -- could not
report it.** Its own `WHERE` is `stamp_y_pct IS NOT NULL`, so a folder whose cards are ALL
unstamped produces no GROUP and vanishes. That is not a bug in the view (it was built to answer
"which stamped folders still need an extent"), but it means **"the worklist is empty" has never
been the all-clear it reads as.** Measured 2026-08-26: 6 folders failed the gate, all 6 invisible.

✅ **Fixed by `2026-08-27_0356`**, which adds a second arm reporting `blocker =
'frozen_closed_world'`, so `blackout-health` and the daily escalation mail pick it up with no new
wiring. Arm A was spliced in verbatim from `pg_get_viewdef` and VERIFY 1 is the control for it.

⚠ **A folder can be frozen AND SERVING** (`ticket-830714`, 3 clients, was until its 2026-09-02 repair,
`2026-09-02_1245`): improving its bands, its extent or the redactor changes nothing about what those clients see.
🛑 **`ticket-828604` WAS the second one and is now CLEAR (2026-08-27)** -- Fred re-stamped it and
`2026-08-27_1337` measured it, so its 4 documents regenerated. Do not carry the old pairing forward. **Unfreezing needs a person to place
the missing stamps in the Studio. Clearing the bands does NOT do it -- the gate is on the stamp
POINT.** ⚠ Four further folders (`ticket-312024`, `window10-sheet6`, `window12-sheet1`,
`window13-sheet8`) also fail the gate but publish nothing, so they are deliberately NOT reported:
they are un-worked, and four permanent rows would bury the real two on a worklist whose whole value
is that empty means healthy.

### 🛑 A FULLY-STAMPED SHEET IS WHERE A PAGE TRANSPOSITION HIDES: THE OCR SWEEP SKIPS IT BY DESIGN

Fred, 2026-08-27, looking at `ticket-833813` in the Studio: *"i see it all wrong."* He was right.
All ten stamps were on the wrong scan. The two images are stored in REVERSE order
(`address_1.jpg` = sheet **1100-2**, `address_2.jpg` = sheet **1100-1**) while the cards assigned
`effective_page` 1 to the printed-page-1 clients.

**The cross-check that settles this class of question**, joining each card to what the row OCR says
its image actually prints, by row order: **0 of 10 matched before, 10 of 10 after the swap.** Zero
and ten, not eight or nine, is the signature of a whole-page transposition rather than a placement
error, and it is why the fix is a swap (`stamp_page = 3 - stamp_page`, `2026-08-27_1035`) and never
a re-stamp.

🛑 **WHY IT HAD NEVER BEEN READ, AND THIS IS THE REUSABLE LESSON.**
`derm.fn_sheet_number_ocr_targets` offers only folders with an **unplaced** card
(`... and r.stamp_placed_at is null`), reasoning that "a fully-placed sheet can never be
auto-placed again: reading it changes no decision." **That premise is true for AUTO-PLACEMENT and
false for everything else** — the sheet number is also the ONLY thing establishing which physical
page each scan is, and that governs the blackout. So a fully-stamped sheet is exactly where a
transposition survives, because nothing is left to trip over it.
⇒ Use the handler's **EXPLICIT mode**, which exists for this and bypasses the placement filter:
`{"tickets":["833813"]}` to `ocr-address-sheet-number`, and `{"ticket":"833813"}` to
`ocr-address-sheet-rows`.

⚠ **RUNNING THE OCR FIXES ONE CONSUMER OUT OF THREE. Do not stop there.**
`derm.fn_sheet_image_position` reads `address_sheet_scan_reads`, so it self-corrects the moment the
reads land. **`derm.ticket_page_images` does NOT read them**, and both `derm.v_stamp_sheets` (what
the Studio renders) and `derm.fn_blackout_targets` (`imgs[effective_page]`, what redacts) go
through *that*. So after the OCR the mapping function was right while the app and the redactor were
still wrong.

⚠ **NEITHER EXISTING DETECTOR SEES THIS.** `derm.v_stamp_placement_health` was EMPTY for the folder
throughout: it detects an image list that MOVES, not one that was wrong from the start. And all ten
`stamp_image_url` witnesses AGREED with the wrong answer, because the witness was backfilled from
each stamp's own ordinal on 2026-08-24 — the circularity that section already warns
"validates nothing historically". **A witness that agrees is not evidence when it was derived from
the thing it is checking.**

✅ Safe to correct because the folder publishes nothing: 0 extents, 0 documents, 0 manual bands.
🛑 **Which is also why 833813 must not be measured before a transposition check.** An extent added
while the pages were swapped would build every client's redaction from the wrong page — the
`ticket-833049` shape that is frozen by a CHECK constraint for exactly this reason.

🛑 **THE HEADING BELOW USED TO READ "833813 WAS THE ONLY TRANSPOSITION". IT WAS TRUE WHEN THE
SWEEP RAN AND WRONG WITHIN A DAY (corrected 2026-08-28).** `ticket-312433` was a second one, found
by Fred the next morning: *"was showing as completed by AI but ALL the stamps were incorrect."* Its
two scans are stored in reverse (image1 = sheet "1102-2", image2 = "1102-1"), the sheet number had
never been read, `derm.fn_sheet_image_position` fell back to the identity mapping, and **all 8
stamps landed on the opposite scan while the folder reported itself auto-completed.** Corrected by
`2026-08-27_2300` after Fred cleared the bad stamps by hand.

🛑 **AND THE SWEEP COULD NOT HAVE FOUND IT, WHICH IS THE PART THAT MATTERS.** The sweep enumerated
folders that were *fully placed and never scanned* at that instant. On a generated sheet
`trg_ab_autoplace_generated` places every card at INSERT, so such a folder is born fully placed and
never scanned, and a new one can appear at any time. **Fixing the instance twice without fixing the
predicate is why it recurred.** `derm.fn_sheet_number_ocr_targets` now has a second arm
(`2026-08-28_0510`): any MULTI-IMAGE `ticket-*` folder that has NEVER been scanned, whatever its
placement state. Single-image folders are excluded because there is no ordering to get wrong.
⚠ **Arm B is SELF-DRAINING and therefore does NOT cover a folder that was scanned once and read
wrong.** It stops offering a folder the moment any scan read exists. For that case the handler's
EXPLICIT mode is still the only route.
✅ Measured 2026-08-29: **19 multi-page `ticket-*` folders, all 19 fully read** (every page has a
scan read), 0 partly read, 0 unread, and the number-OCR queue is empty. The identity-mapping
fallback is no longer reachable on any of them.
⚠ That says the page mapping is now *established* everywhere. It does not re-assert that every
card sits on the right image: the card-versus-row-OCR cross-check below was last run fleet-wide on
2026-08-27, before 312433 was corrected.

**✅ THE REST OF THE FLEET WAS SWEPT ON 2026-08-27, AND FOUND NO OTHER TRANSPOSITION THAT DAY.**
16 multi-page `ticket-*` folders exist; **5 had never been scanned, all 5 because they were fully
placed**, and 4 of those were already serving 35 documents. All five were read explicitly:

| folder | sheet numbers read | verdict |
|---|---|---|
| `ticket-311780` | 1090-1, 1090-2 | 10 of 10 cards on the right image |
| `ticket-832487` | 1085-1, 1085-2 | 10 of 10 |
| `ticket-832194` | 1082-1, 1082-2 | correct — see the slot trap below |
| `ticket-826114` | 354, 355 | unverifiable by code, see below |
| `ticket-833049` | **338, 338, 387** | independently confirms the duplicate-image defect; stays frozen |

⚠ **THE CROSS-CHECK HAS A SLOT TRAP, AND `ticket-832194` TRIPS IT.** Numbering cards by
`stamp_y_pct` within a page and comparing to the row OCR's `row_index` assumes one printed row per
card. **A multi-permit client breaks that**: on sheet 1082, `043-MIL` has `rows_printed = 2` at
printed rows 5 and 6, and row 6 is **page 2's first printed row** while its single card sits on
page 1 (`is_first_row`). So page 2's cards appear shifted by one and the check reports 5 of 7. It
is not a defect. **Read `derm.v_sheet_printed_rows` before believing a partial mismatch** — a real
transposition scores ZERO and matches everything when swapped, which is the shape to look for.

⚠ **`ticket-826114` cannot be checked this way at all**: sheets 354/355 are handwritten pads whose
rows carry no client code, so `client_code_read` is NULL on all 12 reads and code-matching has
nothing to compare. Its sheet numbers are sequential and sane, and these are two SEPARATE pad
sheets rather than two pages of one, so page order is not a concept for it. Verifying it would
need facility-NAME matching.

### ✅ `ticket-833813` IS MEASURED AND SERVING (2026-08-27) — AND THE VERIFY THAT PASSED WAS VACUOUS

Ten clients unblocked, bands snapped to detected printed rules then the extent added **in one
migration** (`2026-08-27_1050`), and all ten served documents opened and confirmed to show exactly
one facility each. `derm.v_band_edge_check` grades all ten `ON_RULE` / `ONE_CLIENT`.

🛑 **THREE THINGS WENT WRONG IN VERIFICATION, NOT IN THE GEOMETRY. All three are reusable.**

**1. A CHECK KEYED ON THE PUBLISHED DOCUMENT CANNOT VALIDATE A BAND BEFORE IT IS SERVED.**
`2026-08-27_1050` asserted `derm.v_band_edges_off_rule = 0` and **passed vacuously**: that view
INNER JOINs `derm.redacted_manifest_docs`, and at COMMIT the folder had published nothing, so its
ten bands were not in the check's universe. Minutes later the sweep published them and the same
check read 10. **Asserting that view inside the migration that creates the bands asserts nothing.**
Re-run it AFTER the sweep drains. (The 2026-08-26 adversarial review predicted this exactly.)

**2. `derm.v_band_edge_check` PINNED ONE DATED DETECTOR RUN, IN FIVE PLACES**
(`source = 'runlen-v2-2026-08-21'`). Every later run was invisible to it and graded `UNSCANNED`,
which is indistinguishable from a page nobody ever looked at. Fixed in `2026-08-27_1057`: the
`scan` CTE now takes `DISTINCT ON (dump_folder, effective_page) ... WHERE source LIKE 'runlen-v2-%'
ORDER BY ..., scanned_at DESC`, and the four rule LATERALs read `pr.source = sc.source` so rules
and grade can never come from different runs.
⚠ The prefix is deliberately `runlen-v2-`, not a wildcard: `page_row_rules` also holds five
HAND-RECORDED `claude-*` repair sources, and letting a band snap to one of those would mean grading
against a position no detector ever found. ⚠ It also pins the ALGORITHM — a future `runlen-v3` is
deliberately NOT picked up.

**3. AN OMITTED `source_etag` MAKES EVERY BAND READ `STALE`.** `edge_verdict` tests
`source_etag IS DISTINCT FROM derm._img_etag(doc_source_url)` **before** it looks at any edge gap,
and NULL is DISTINCT FROM everything. A `page_rule_scans` row written without an etag therefore
reports "the image changed under this scan" when nothing changed. Always populate it.

✅ **`derm.record_page_rules` NOW COMPUTES IT ITSELF** when the caller omits it
(`coalesce(p_meta->>'source_etag', derm._img_etag(p_source_url))`, `2026-08-28_2110`), and the
existing NULLs were backfilled. That defect was mine and it shipped the same afternoon as the RPC:
every page measured through the app graded `STALE` and **the worklist went 2 to 15**, thirteen of
which were not geometry at all. ⚠ **A new writer that records its own provenance must record ALL of
it.** The etag is not metadata about the scan, it is an operand in the grade.

⚠ **`slot_verdict = 'ONE_CLIENT'` NEEDS A MID-SLOT DIVIDER INSIDE EVERY BAND**
(`inner_dividers = expected_slots`), not just correct boundaries. On 833813 p2 three dividers
scored 0.293-0.326 against `MIN_RUN = 0.33` and were missed, so three correct bands graded
`ODD_SLOT`. **The safe way to recover them is to PREDICT the positions from a sibling page's slot
proportions and then measure**, never to lower the threshold until something appears: all five
landed within 0.55pp of prediction in one continuous run band. A divider can only ever change a
`slot_verdict`; band edges snap to `boundary`, so being wrong there cannot reach a document.

⚠ **DO NOT TEMPLATE A GENERATED SHEET'S GEOMETRY.** Its two pages are separate PHOTOGRAPHS: page 1
measured 25.880-63.996 and page 2 23.848-62.855, ~2pp apart on the same printed form. What IS
stable is the *proportions* — normalised slot heights agreed to within 0.7% across the two photos,
which is strong corroboration and also shows the slots are genuinely UNEVEN (the template's first
row is taller). A uniformity test would have wrongly rejected this page.

### 🛑 THE BAND WRITE PATH WAS UNGUARDED UNTIL 2026-08-27, AND `band_set_by` NEVER HELD A HUMAN

Hardened by `2026-08-27_0347` ahead of the Stamp Studio's chip becoming a **rectangle** (Fred,
2026-08-26), which makes `derm.set_row_band` a human-facing write path for the first time.
Measured: the Studio had **never** called it -- all 1,183 historical band writes carry
`app_source='sql'` and **no row carries `band_source='manual'`**, the only value that RPC writes.
Every defect below was therefore latent, and the UI change is what makes it reachable.

- **It accepted NULLs.** The guard was `IF p_y0 < 0 OR p_y1 > 100 OR p_y0 >= p_y1`, which is NULL
  on NULL input, so `IF` never fired and the call silently reverted the band to the derived
  heuristic **while stamping `band_source='manual'`**. Its sibling `set_stamp_position` had always
  rejected NULLs; this one never did.
- **It accepted a band on a row with no stamp point**, which is exactly how a folder enters the
  frozen state above. `derm.clear_stamp_position` is what created it: it nulled the five `stamp_*`
  columns and deliberately left the band behind. Both now refuse / clear together.
- 🛑 **`band_set_by` and `stamp_placed_by` read `request.jwt.claim.email` -- SINGULAR `claim`.**
  PostgREST sets `request.jwt.claims` (PLURAL). **This is the identical defect this file already
  documents for `audit.logs.changed_by`.** Of 641 banded rows, `band_set_by` holds 111 NULLs and 9
  machine labels and **not one email**. Fixed once in **`derm._actor(text)`**, not copied into
  three functions; it is fail-safe by construction (a parse problem returns the default rather
  than raising, because the callers are save paths).
  ⚠ **Three writers were missed and kept the singular claim until 2026-10-27**: `set_sheet_completed`
  (`completed_by`: 143 completions labelled `stamp-studio`, never a person), `fn_stamp_sheet_reopen_pin`
  (`reopened_by`, which fell back to `postgres`) and `set_row_reviewed` (`reviewed_by`). All three call
  `derm._actor` since `2026-10-27_1703` (its VERIFY runs as a real sign-in, a machine and plain SQL,
  with the old bodies as the control). No `derm` function reads the singular claim now. Backfilled
  by `2026-10-27_1707` (Fred: "yes backfill the 43"): the 43 whose current completion's audit row
  carries `jwt_claims->>'email'` (matched on folder and the exact `completed_at`) now name the person
  (Fred 30, Yannick 9, contact@ 4; audit `app_source = 'stamp-completed-by-backfill'`). The other 100
  have no email anywhere (the anon era and direct SQL) and keep `stamp-studio`. A new writer of a
  "who" column calls `derm._actor`.

**The invariants are now on the TABLES, because the RPC is not the only way in** -- all 1,183
historical writes came through bulk migrations:

| constraint | state | why |
|---|---|---|
| `address_row_map_band_range_chk` | VALIDATED | 0 of 641 violated it |
| `address_row_map_band_needs_stamp_chk` | **NOT VALID** | 7 legacy rows already violate it |
| `page_block_extents_range_chk` | VALIDATED | 0 of 162 violated it |

🛑 **`address_row_map_band_needs_stamp_chk` must STAY `NOT VALID`.** It held 7 violators across
`ticket-828604` and `ticket-830714` when it shipped; **measured 2026-08-27 it is down to ONE row, on
`ticket-830714`**, because 828604 was re-stamped and because `clear_stamp_position` now clears the
band alongside the stamp (so Fred clearing two cards that afternoon retired two violators rather than
creating them). That row holds a published document, so `VALIDATE CONSTRAINT` still fails **by
design** -- same pattern as `derm_manifests_dump_fields_present_chk`. Do not blank or delete it to
make it pass, and do not re-derive the violator count from this paragraph: query it. `NOT VALID` still binds every INSERT and UPDATE, which is the
point: no NEW instance.

✅ **`derm.page_block_extents` is now audited** (rule 8 opt-in, `audit_page_block_extents`). It had
**zero** triggers, no range check, and `redact-manifest-sheet` silently CLAMPS out-of-range values,
so a bad value blacked the page with no error and no restore path. ⚠ **Testing that trigger needs a
REAL change:** `audit.log_change` opens with `IF TG_OP='UPDATE' AND v_old_clean IS NOT DISTINCT
FROM v_new_clean THEN RETURN NEW`, so `SET x = x` correctly writes nothing. An earlier draft of
that migration was rejected by its own VERIFY for exactly this.

⚠ **`derm.v_stamp_row_bands` COALESCEs PER EDGE** (`band_y0 = COALESCE(manual, derived)`, likewise
`band_y1`) and `band_is_manual` is an **OR**, not an AND. So writing one edge leaves a half-manual,
half-heuristic band that reports as manual. `set_row_band` writes both together, which is the only
reason this is safe today.

### 🛑 BAND + EXTENT WRITES NOW GO THROUGH ONE ATOMIC PAGE RPC: `derm.save_page_geometry` (2026-08-27)

Shipped with the Stamp Studio's editable rectangle (`2026-08-27_1430`). **Do not write
`address_row_map.band_*` or `page_block_extents` from a new caller.** Both the app and any future
tooling go through this, and its guards live once in `derm._page_geometry_violations`
(`derm.check_page_geometry` is the dry run the UI calls while dragging).

**THE UNIT OF SAVE IS THE PAGE, NOT THE ROW**, because the republish fan-out is page-scoped:
`fn_blackout_targets` builds its fingerprint from `btop`/`bbot`, which are `LEAST/GREATEST` over the
PAGE. Moving one client's topmost band republishes every page-mate's regulator-facing document, so a
per-row RPC cannot even name the blast radius. `derm.set_row_band` still exists but is single-row,
non-atomic and has **no overlap guard**; the live bundle calls it **0** times and it should stay that way.

🛑 **EVERY GEOMETRY GUARD IS NO-WORSE, NOT ABSOLUTE, AND THAT IS THE LOAD-BEARING DESIGN DECISION.**
A submitted value passes if it satisfies the guard **OR is byte-identical to the stored MANUAL value**.
Absolute guards were written first and measured against live Prod they refuse **126 of 171 pages at
their CURRENT, CURRENTLY-SERVING geometry**: 55 pages whose extent does not contain its own bands, 3
bands not containing their own stamp, and 80 off-rule bands on 29 pages carrying 103 published
documents. **All 80 are already ACCEPTED in `derm.band_review`**, several because the client's own
handwriting overflows the printed slot. Since the save is page-atomic, an absolute guard would force
an operator fixing ONE client to snap those too, **cropping a client's own row out of their own
compliance document**. A guard that forces a wrong-on-the-paper write is not a safety guard.
⇒ Same shape as a `NOT VALID` constraint: binds every new write, does not re-litigate the past.

⚠ **"Unchanged" deliberately excludes DERIVED bands.** Replaying a stamp-midpoint heuristic verbatim
is a NEW assertion that it is correct, and publishing one as measured is the 2026-08-19 leak. So the
8 fully-derived pages are REFUSED on verbatim replay, by design, and VERIFY 6b asserts it.

🛑 **THE EXTENT IS OPTIONAL (`p_top_pct`/`p_bottom_pct` DEFAULT NULL) AND THAT IS A SAFETY FEATURE.**
The extent is what OPENS the publish gate, so bands can be snapped first while the page publishes
nothing, and the boundary added as a separate deliberate act. It also lets geometry be banked on a
FROZEN folder, which is inert by construction; forbidding that would force an operator to unfreeze
first and let derived bands publish.

🛑 **G14 CANNOT EXPRESS A MULTI-ROW CLIENT ON A HANDWRITTEN PAD, SO IT REFUSES THE CORRECT
GEOMETRY THERE (2026-08-31).** `G14_SPANS_EXTRA_SLOTS` counts the client's printed rows through
`derm.v_sheet_printed_rows`, which resolves **only for a GENERATED sheet**. On a
`window<N>-sheet<M>` or an un-linked `ticket-*` pad it finds nothing and falls back to **1**, so a
client that genuinely occupies several printed rows cannot be given the band it is entitled to.
**Same root cause as the `expected_slots` defect fixed by `2026-08-28_2150`, in a second consumer.**

Worked example, `ticket-830714` p1 (pad sheet 416, six slots). 009-CN owns slots 1-3
(Kitchens / Bari / Lounge) and holds ONE card. All three routes are refused:

| attempt | refusal |
|---|---|
| submit only the rows that need fixing | `G6_MISSING_ROW` (the save is page-atomic) |
| shrink 009-CN to one slot | `G13_STAMP_OUTSIDE_BAND` (its stamp is at 36.244, in the Bari slot) |
| give 009-CN its real three slots | `G14_SPANS_EXTRA_SLOTS`, "the client owns 1 printed row(s)" |

⚠ **Do NOT relax G14 casually.** `derm.address_sheet_row_reads` is the obvious fallback and reads
the three Casa Neos rows correctly here, but G14 guards the **leak direction**: a bad OCR read would
then authorise a too-wide band on a regulator-facing document. It needs its own migration with the
fleet re-validated, not a patch.

✅ **BOTH HALVES OF THAT EXAMPLE ARE NOW RESOLVED, AND THE RESOLUTION NARROWS THE GAP (2026-08-31,
same day, hours later).** `2026-08-31_1130` gave Casa Neos its three permit cards on that folder.
With one card per printed row every band spans exactly one slot, so **G14 no longer objects and
`derm.check_page_geometry` returns clean** on the page that refused every earlier attempt.

🛑 **So G14 only bites a client that is UNDER-CARDED. Card the client properly and the guard is
satisfied.** Relaxing it would have been the wrong fix, and the refusal was pointing at the real
defect rather than at itself. Keep the paragraphs above as the record of what the guard does and
why, but do not go looking for a G14 workaround: the answer is a card per permit.

⚠ The latent leak in that folder is gone with it. The 034-LG band was 41.762 and is now 44.133,
the canonical printed boundary, so it no longer reaches into Casa Neos Lounge's address line. The
folder's blocker moved from `needs_snap_then_extent` to `needs_extent`. Full review, with the served
documents opened and the strip cropped: `docs/migrations/2026-08-31_1045`; the repair is
`2026-08-31_1130`.

🛑 **THE BLOCKER BEHIND IT IS THE REUSABLE PART: `derm.add_extra_client_card` REFUSES WHILE THE
CLIENT'S EXISTING CARD HAS A NULL `gdo_id`**, because it cannot then tell which permit is taken and
its "next unclaimed permit" would hand out the first one twice. Fail-closed and correct. The
2026-08-27 backfill bound only *unambiguous* cards (clients with exactly ONE active permit), so
every genuinely multi-permit client was left unbound and therefore un-splittable. **Bind first, then
add** and the binding is a question for a person, because the answer is on the paper.
⚠ Measured 2026-08-31, exactly one folder is still in that state: **`ticket-833395`, 242-WYN, 3
active permits, 1 unbound card.** It holds an extent and serves 3 documents, so splitting it changes
what a client is shown; 830714 was safe to work only because it published nothing.

🛑 **AND THE SAME PAPER IS CARDED TWICE. `ticket-820714` IS A TYPO FOLDER.** No row in
`derm_manifests` carries white_manifest_number `820714`; all three manifests on that paper (1622,
1623, 1624) are white `830714`. It is a transposed digit from the 2026-07-28/30 session, and it held
the finished layout that `2026-08-31_1130` ported across. It is inert (830714 wins the folder
election on `stamp_placed_at`, and neither can publish without an extent) but it has NOT been
retired, pending Fred. Copy first, verify, then retire: doing both at once destroys the reference in
the same breath as the copy.

**Scan selection is now defined ONCE, in `derm.v_page_printed_rules`** (newest scan per page, rules
joined on that scan's own source). ⚠ **Since `2026-09-02_0330` the source predicate is
`source ~~ 'runlen-v2-%' OR source ~~ 'human-v1-%'`** (verified live) — an operator-marked `human-v1-`
scan is admitted alongside the detector's `runlen-v2-` output, so a faint scan the detector cannot
grade can be measured by hand and still drive the guards. The guards read this view and the app snaps
to it, so the UI and the server cannot grade against different geometry. It previously existed as five
hardcoded literals inside `v_band_edge_check` and was wrong for six days. **Do not re-implement the
DISTINCT ON.**

⚠ `authenticated` holds **no** grant on `derm.page_block_extents`; the app reads the current boundary
through `v_stamp_rows.page_top_pct` / `page_bottom_pct` (`2026-08-27_1505`). NULL means the page has
no boundary yet, which is exactly the state that keeps it unpublished.

⚠ **Two VERIFY blocks failed honestly while building this, and both times the TEST was wrong, not the
guard.** The fleet replay refused 8 pages (they were the 8 fully-derived ones, correctly refused), and
the off-rule control shifted an edge by 0.17pp, which is INSIDE the 0.35pp tolerance. It now computes
a provably off-rule value and asserts it is off-rule before using it. **A control that fails is not
automatically evidence the code is broken.**

### ✅ BAND GEOMETRY CAN NOW BE CHECKED MECHANICALLY: `derm.v_band_edges_off_rule` (2026-08-21)

Fred: *"prioritise building the fleet-wide printed-rule detection pass."* Done, `2026-08-21_0736`
`_0741` `_0811` `_0819`. **Check `derm.v_band_edges_off_rule` after any stamping session and after
any band edit. Empty is healthy.** It is the band-geometry sibling of
`derm.v_blackout_blocked_sheets`.

🛑 **THE WORKLIST IS EMPTY AS OF 2026-08-24, AND ALL FOUR TIERS HAVE NOW BEEN REVIEWED: 80 flagged
bands, ZERO real leaks** (`2026-08-23_2333`, `2026-08-24_0012`, `2026-08-24_1700`). Every one is
recorded in `derm.band_review` with its evidence. **Empty is healthy: anything appearing there is
new.**

🛑 **THE SINGLE MOST USEFUL MEASUREMENT, AND THE CHECK DOES NOT EXPOSE IT: SIGN THE EDGE ERROR.**
Severity 4 is "the right two boundaries, but the edges are not precisely on them". The SIZE of that
gap says nothing about safety; the DIRECTION decides it, and it is one subtraction:

| edge | below its boundary | above its boundary |
|---|---|---|
| top | inward, crops the client's OWN row | **OUTWARD, into the slot above** |
| bottom | inward | **OUTWARD, into the slot below** |

**22 of the 26 severity-4 bands were inward on BOTH edges** and cannot expose a neighbour at any
magnitude: the worst number on the whole worklist (`window4-sheet5` p2 / 136-BB, 2.618pp and
1.849pp) is inward and completely harmless. That reduced a 26-band review to 4 that needed looking
at, whose worst outward error was **0.334pp**, about two pixels, against 1.665pp for the confirmed
226-JER leak.
⇒ `derm.v_band_edge_check` exposes `top_gap_pct` / `bottom_gap_pct` as ABSOLUTE distances, which
throws away the half of the information that decides whether a finding matters. **Adding the signed
value is the cheapest improvement available to this check.** Not done yet.

⚠ **`scripts/probes/derm_band_review/sliver-ink.js` measures a sliver on the ORIGINAL scan**, per
scanline, reporting the longest dark RUN as well as the ink fraction: ink alone cannot separate a
printed rule from a dense line of text. **It was not sufficient on its own** -- on a two-pixel
top-side sliver it returned ink 0.46-0.65, which is the printed rule's own ink dominating the
fraction, and reads alarming. The served document at 16x
(`scripts/probes/derm_band_review/edge-zoom.js`) is what settled those. Use both.

⚠ **`page_grade = 'FAILED'` makes `slot_verdict` UNKNOWN, which is an evidence gap and not a finding
about the band.** Both such pages turned out to be handwritten **SIX-slot** forms, and the
alternation model assumes five, which is one reason a page grades FAILED.

⚠ **A THIRD PRINTED-BUT-UNROWED FACILITY, still with no detector:** `window4-sheet1` p2
(ticket 824713) carries a handwritten **"Pari Pari", 127 NW 27th St suite 105** that we hold no card
for. Blacked for both clients today because the bands are snapped and stop short of it, so inert --
but this is exactly what turned `ticket-310590` p2 into a real leak. With `window10-sheet4` p2 and
`window3-sheet5` p2 that is three, and all three suggest a missing manifest link. Open for Fred.

✅ **SEVERITY 1 AND 2 ARE BOTH CLEARED: 47 bands reviewed, ZERO leaks** (`2026-08-23_2333`,
`2026-08-24_0012`). Severity 2 is "the band starts or ends INSIDE a slot", which is the 226-JER
shape that actually leaked, so it carried the strongest prior of the four tiers and still produced
nothing. Causes, all verified against the paper:
1. **the form's header bar reads as a slot boundary** — full-width and indistinguishable from a real
   boundary by any local measurement;
2. **a missed mid-slot divider flips the phase** — on a dark or handwritten scan every
   boundary/divider label below the miss inverts, so a band that is exactly one printed slot reads
   as boundary-to-divider;
3. **the extra slot is empty**;
4. **the client's own handwriting overflows the printed slot**, so spanning it is correct;
5. 🛑 **THE WRITER SOMETIMES FITS MORE CLIENTS ON THE FORM THAN IT HAS SLOTS, BY HALVING THE ROWS.**
   `window7-sheet6` p1 carries EIGHT clients on a six-slot form: four normal 5.5pp slots, then four
   squeezed one per printed ROW at 2.7pp with name and address on a single line. `window10-sheet3`
   p1 does the same with seven. Their 2.7pp bands are CORRECT. **A band that tight cannot be judged
   from a whole-page render — check it against the served document**, which is how those four were
   cleared.

⚠ **Nothing in the database would have caught the four real leaks either.** They were bands holding
another facility's PRINTED text, and on ticket-831047 that neighbour has no row on the sheet at all,
so there was nothing to collide with. **The tiers are a screen, not a verdict: they turned 635
documents into 47 that a couple of hours cleared. Keep them, and expect them to be mostly false.**

✅ **THE PASSED POPULATION HAS BEEN SAMPLED TOO, WHICH IS THE CHECK NOBODY REMEMBERS TO RUN.**
Reviewing only the bands a check FLAGS cannot tell you whether it passes something it should not.
53 SERVED DOCUMENTS were opened on 2026-08-24: 37 spread evenly through the 555 passed bands, **all
11 passed bands that sit on a page the detector did not grade OK** (the least trustworthy geometry
in the passed set), and the 5 repaired leaks as controls. **Every one shows exactly one facility.**
The five repaired documents confirm the fixes are live: 226-JER's file no longer carries Wynd 28's
address, and 032-LG's no longer carries Marie Blachere.
⚠ **State the limit honestly: 48 of 555 is 8.7%.** That rules out a high leak rate in the passed
population, not a low one. What it is combined with is stronger: all 47 flagged bands were also
inspected, and all four known leaks sat in the flagged population while broken, so the check
demonstrably catches this defect class.

🛑 **TWO PRINTED-BUT-UNROWED FACILITIES FOUND BY EYE, AND THERE IS STILL NO DETECTOR FOR THIS:**
`window10-sheet4` p2 carries **Chima Steakhouse, 2400 East Las Olas Blvd** and `window3-sheet5` p2
carries a **Carrot Express**, both printed on the sheet with no `address_row_map` row. Both sit in a
GAP between bands today, so both are blacked for every client and neither leaks. But this is exactly
what turned `ticket-310590` p2 into a leak on 2026-08-19, and it suggests those two tickets are
missing a manifest link. Open for Fred.

✅ **`derm.band_review` is the ledger.** A band a person has looked at and accepted drops off the
worklist, so "empty is healthy" stays true. 🛑 **It is keyed on the BAND VALUES, not just the row: edit
the band and the review stops matching and the row returns to the worklist.** An acceptance is a
statement about one geometry, never a standing exemption, and both migrations prove it by moving a
reviewed band mid-transaction and asserting it comes back. Use
`scripts/probes/derm_band_review/annotate.js` to render a page with its detected rules drawn over the
scan, and `served.js` when the bands are too tight to judge that way.

🛑 **TWO VERDICTS, AND SAFE IS THE CONJUNCTION. Reading either one alone is the mistake that
shipped at 07:36 and was fixed at 08:11.**

| | question | values |
|---|---|---|
| `edge_verdict` | is a line of TEXT bisected? | `ON_RULE` / `OFF_RULE` / `UNSCANNED` / `STALE` |
| `slot_verdict` | does the band cover exactly the printed rows THIS CLIENT owns? | `ONE_CLIENT` / `PART_SLOT` / `SPANS_MULTIPLE` / `ODD_SLOT` / `UNKNOWN` |

The pass shipped with `edge_verdict` alone and its own comment saying "ON_RULE is necessary, not
sufficient". **A caveat in a comment is not a control: 39 structurally wrong bands were passing it**,
29 with an edge on a mid-slot divider or header bar and 10 containing a whole slot boundary. An edge
on ANY printed rule is safe from bisecting text, and says nothing about which slot the band covers.

🛑 **`ONE_CLIENT`, NOT `ONE_SLOT` (renamed 2026-08-24). A CLIENT CAN LEGITIMATELY OWN SEVERAL
PRINTED SLOTS.** A generated sheet prints one row per ACTIVE GDO permit, so 242-WYN with three
permits owns three consecutive slots and its band must cover all three: they are its own facilities,
and blacking two would hide the client's own compliance record from itself. The old rule
(`inner_boundaries = 0 AND inner_dividers = 1`) is just the N=1 case of the real one
(`= N-1` and `= N`), which is why 637 of 638 bands did not move when this shipped.
`expected_slots` is a visible column, so a flagged row shows what the check expected.

🛑 **N IS NOW PER CARD, NOT PER CLIENT (`2026-08-28_2150`), AND THE 242-WYN EXAMPLE ABOVE IS THE
REASON IT IS A DIVISION AND NOT A CARVE-OUT.** Once a client can hold one card per permit (see the
multi-GDO note above), the client's printed-row total applied to each of its cards is wrong: Casa
Neos on `ticket-312433` had all three of its CORRECT bands graded `ODD_SLOT`, every one `ON_RULE`
with edge gaps of 0.102 to 0.228pp against a 0.35pp tolerance. `expected_slots` now divides the
client's printed rows on that page by the number of cards the client holds on that page:

| | printed rows | cards | expected |
|---|---|---|---|
| `ticket-312433` Casa Neos, split per permit | 3 | 3 | **1** |
| `ticket-833395` 242-WYN, still un-split | 3 | 1 | **3** |
| every single-permit client | 1 | 1 | **1** |

⚠ **The 242-WYN row is the assertion that matters, not the Casa Neos one.** A divisor that flattened
a genuinely multi-row band to 1 would satisfy the Casa Neos check just as well and be wrong, so the
migration's VERIFY 2 pins 242-WYN at 3. Integer division truncates, which is the lenient direction
and still FLAGS rather than hides: a band covering more slots than expected reports
`SPANS_MULTIPLE`.

🛑 **N IS PER PAGE, NOT PER CLIENT, and the obvious implementation is wrong.** Reading
`address_sheet_clients.rows_printed` (the permit count) breaks a correct band: on sheet 1082,
043-MIL's two permits are printed rows 5 and 6, which STRADDLE a page boundary, so on either page it
owns exactly one slot. N counts `derm.v_sheet_printed_rows` entries whose `printed_page` maps
**through `derm.fn_sheet_image_position`** to the band's `effective_page` -- `effective_page` is an
IMAGE POSITION and `printed_page` is the LOGICAL page, and those genuinely differ.
⚠ 577 of 638 bands resolve no generated sheet (the handwritten `window<N>-sheet<M>` set) and fall
back to N=1. The permit rule is a fact about OUR generator, not about a sheet filled in by hand.

⚠ `slot_verdict` uses the kind of the NEAREST rule whatever the distance, so a band can be
`ONE_CLIENT` + `OFF_RULE`: the right two boundaries, edges a few tenths off them. That combination is
the lowest-risk group on the worklist.

🛑 **`UNSCANNED` IS A DISTINCT STATE FROM CLEAN**, and `derm.page_rule_scans` is what makes them
distinguishable: one row per page the detector RAN on, whatever the outcome. Before this pass, rules
existed for 30 of 160 pages, so **515 of 626 served bands sat on pages with zero detected rules** and
the check's silence meant "unread". A page graded `FAILED` there is known-undetectable; a page absent
from it has never been looked at.

**How detection works, in one line:** score each scanline by the LONGEST CONTIGUOUS HORIZONTAL RUN of
dark pixels across the full form width. A printed rule is one unbroken run; a line of text inks as
much but in many short pieces. Ink fraction, which the 2026-08-03 detector used, cannot separate
them, which is why it failed on a light scan. Run ~1.00 = a slot boundary spanning the whole form;
run ~0.41 = a mid-slot divider stopping at the first vertical column line. `page_row_rules.kind`
records which, from the strict ALTERNATION of the two down the roster rather than from a threshold.

⚠ **`SPANS_MULTIPLE` HAS ONE KNOWN FALSE POSITIVE, 4 of the current 14.** The bottom edge of the
form's "B: Origination of Waste" header bar is a full-width printed line and is **indistinguishable
from a slot boundary by any local measurement** — checked on `ticket-831047` p1 against the paper:
run 0.990 and 2px thick, versus 0.991 and 3px for the real boundary below it. Its tell is positional:
the interior boundary is both the first on the page and above the band's own stamp.

**⚠ THE TOOLING IS `scripts/probes/derm_band_review/`, AND ITS README LISTS THE SCORERS THAT WERE
MEASURED AGAINST KNOWN TRUTH AND REJECTED. Read it before building another one.** Four were rejected
before the run-length one worked; a fifth (the stamp test, below) was built, measured and thrown away.

🛑 **THE STAMP TEST DOES NOT DISCRIMINATE PHASE. DO NOT RE-ADD IT.** It looks like the obvious
independent control: a person placed each stamp on that client's own row, so the correct boundary set
holds exactly one stamp per slot (T1 from `2026-08-20_1610`). It agreed with the run-length phase on
128 of 133 pages, which reads as corroboration. **It cannot work**: the interval between two
consecutive mid-slot DIVIDERS also contains exactly one stamp, offset by half a pitch, so both phases
score identically by construction and the differences were end-of-list artifacts. Adopting it flipped
`ticket-832194` p1 from five clean bands to four `SPANS_MULTIPLE`. T1 discriminates only when each
stamp is tested against ITS OWN assigned slot, and that assignment is what the classification is
trying to establish.

⚠ **`page_row_rules`' primary key includes `source` since `2026-08-21_0811`, and that is load-bearing.**
Without it an upsert from a new generation overwrites the provenance of any hand-recorded rule at the
same position, and a later `DELETE ... WHERE source = ...` removes it outright from a table with no
audit trigger. That happened to 61 of the 198 hand-recorded rules on 2026-08-21. Nothing was lost
only because the detector had re-found every position, which is why they collided in the first place.
**The regression corpus would have quietly become the detector's own output, and recall would have
kept improving for the wrong reason.**

⚠ **A confirmed practical limit: my own eyes were 0.66pp out.** `2026-08-21_0651` set a repaired edge
to 33.500 from a ruler render, describing the printed rule as being at 33.30. The detector puts it at
34.156. The repair was safe (whitespace, nothing bisected) but off the rule by more than half a text
line. **Use the detector for the value; use eyes to decide which edges are wrong.**

⚠ **Two traps in the pipeline itself, both of which manufactured findings.** (1) The roster trim
margin was 1.0pp and on `window3-sheet5` p2 the first real boundary sits 1.08pp above the measured
extent top, so the trim cut it and that band led the worklist with a 5.5pp gap that was pure artifact.
The fix was TWO LISTS: the edge check uses every rule found, because a header bar is a real printed
rule; the classification uses the roster's alternating chain with the bars removed, because they
break the alternation. (2) Peak refinement can move a detection by half the suppression distance, so
one printed line was detected twice 0.32pp apart on 9 pages, and **in an alternating sequence a single
duplicate flips every label below it** — two pages verified clean by eye were reporting bands that
span multiple slots.

### 🛑 REASON PHOTOS: ONE WRITER, A PATH-GATED BUCKET, AND REMOVE THAT REMOVES (2026-09-16)

Fred (voice note): a "Reason for this change" in the Client App must also take **up to five images,
images only**, previewable / replaceable / removable. Design record:
`docs/superpowers/specs/2026-09-16-client-reason-photos-design.md`; migration
`2026-09-16_2030_client_reason_photos`. The app-side rules live in
`Building Apps/Client App/CLAUDE.md` 2q.

**No new table.** ADR 009 forbids per-entity photo tables and the 2026-08-19 approval-proof audit
re-affirmed it, so a reason image is a `photos` row + a `photo_links` row
(`entity_type='client_status_change'`, `role='reason_photo'`, target `public.client_status_changes`),
and the new architecture is the layer around them:

| object | what it is |
|---|---|
| bucket **`reason-photos`** (private, 5 MB, jpeg/png/webp) | policies `reason_photos_staff_read` (SELECT), `_insert` (INSERT iff `client.fn_reason_photo_path_ok(name)`), `_delete` (DELETE iff `client.fn_reason_photo_object_removable(name)`). **No UPDATE**: an object is immutable, replace = remove + upload + attach |
| `client.fn_reason_photo_target_exists(kind, id)` | **the whitelist**, postgres-only. Adding a reason site = one WHEN arm here + the `photo_links_entity_type_chk` value |
| `client.attach_reason_photo(...)` | **the ONLY writer** of a reason link: staff gate → target exists → the path names THIS record → advisory lock per record → idempotent on the same path → cap (`client.reason_photo_max()` = 5) → the object exists in the bucket, `owner_id` = the caller, `metadata->>'mimetype'` is `image/*` (size and mime read from the object, never from the caller) → `photos` + `photo_links`. MESSAGE is a sentence for the operator, DETAIL carries `blocker=<code>` |
| `client.remove_reason_photo(link_id)` | soft-deletes the link (audited with `old_row`) and returns `{bucket, storage_path}` so the app then deletes the object through the Storage API |
| `client.reason_photos` | one row per live image, **`bucket` is a column** (photos.storage_path does not carry it; the wrong-bucket signing trap) |
| `client.update_client_status(bigint,text,text)` | now returns **`status_change_id`** (spliced, two lines; `archive-client` passes it through as `status_write.result`) |

🛑 **THE BROWSER NEVER WRITES `photos` / `photo_links` FOR A REASON IMAGE.** The 2026-08-19 audit's
core defect was a proof link forgeable from a browser. The authenticated INSERT policy on `photo_links`
now refuses `client_status_change` and `reason_photo` exactly as it refuses `approval_proof`;
`fn_photo_link_target_exists` validates the new kind (the dangling-link class). Both spliced from the
live bodies, md5-pinned.

🛑 **THE BUCKET IS BROWSER-UPLOADABLE AND STILL CANNOT HOLD AN OBJECT FOR A CHANGE THAT DID NOT
HAPPEN.** `approval-proof` gets that invariant by being service_role-only (the edge fn uploads after
Jobber confirms). A status change is DB-only, so the INSERT policy enforces it instead: the path must
be `client-app/<kind>/<id>/<uuid>.<ext>` for an **existing** whitelisted record, from a staff JWT.
Do not "simplify" the policy to `bucket_id = ...`; the path function IS the invariant.

🛑 **REMOVE REMOVES, AND IT TAKES TWO STEPS BY NECESSITY.** Supabase's `protect_objects_delete`
trigger refuses `DELETE FROM storage.objects` ("Use the Storage API instead"), so the RPC cannot
delete the file itself. The DELETE policy allows the API call only once no live reason link points at
the path: an attached image cannot be pulled from under its record; a removed or orphan object can be
cleaned up. Measured live 2026-09-16 on 112-YA: after Replace, the old object was gone from the
bucket and only the new one remained; after Remove, the bucket was empty for that change.

⚠ **The frequency-change proofs are NOT on this path** (13 objects in `approval-proof`, written by
`save-client-job` after Jobber confirms; only `PROOF_MAX` moved 3 → 5, v39). Two bucket postures for
two kinds of write; the read tiles pick the bucket by entity kind. Unifying them is a migration of
objects, deliberately not done here.
⚠ `public.photos` is still not audited and still has no soft-delete; recorded in the migration
header, unchanged.

### 🛑 JOBBER NOTES ARE SCOPED TO THE **JOB**, NOT THE VISIT (Fred, 2026-08-18)

`Visit.notes` reads like a per-visit field and is not one. **JobNote is JOB-scoped** (every visit
of the job returns the whole job's note history), **ClientNote is CLIENT-scoped** (repeats on every
visit of that client, for ever). Proven on Jobber with a control, on a client with two completed
visits on the SAME DAY on different jobs: **0 JobNotes shared**, and the one note they do share is
the ClientNote.

⇒ A driver's photo can only belong to a visit **of that note's job**, which is why two visits close
in time usually disambiguate themselves: they are normally different jobs (measured: **70 of 140**
same-client pairs inside the 2-day window, exactly half). The residual 70 are same-job, 11 of them
same-date, where the crew is identical in 11 of 11 and only `completed_at` separates them.

**Before touching photo attribution, read
[docs/reference/jobber-note-photo-attribution.md](docs/reference/jobber-note-photo-attribution.md)**
- the two-anchor rule (distance on `completed_at`, eligibility on `noon(visit_date)`, so a photo
can never be handed to a sibling that later refuses it), the 24h trust cutoff on `completed_at`
(109 of 1,072 completed visits sit further from their own visit_date, worst case 34 days), and the
repair that ran on 2026-08-18: **99 cross-job links soft-deleted** after Jobber was asked which job
owns each attachment (102 disputed, 3 fail-closed skips, 0 photos orphaned, 0 cross-client, all of
them May `jobber_migration`). ⚠ **34 same-job duals and 80 same-job "farther visit" links were
deliberately LEFT ALONE**: inside one job Jobber does not link notes to visits at all, so only a
heuristic could decide them.

⚠ **The sync is ADD-ONLY**: it can put a photo on the right visit but never takes it off the wrong
one, so shipping a better rule does not heal history.

### DERM 2-week rule (added 2026-05-22, per Fred)
**Any completed visit older than 2 weeks that needs DERM (i.e. `derm_required IS NOT false`) SHOULD have a `manifest_visits` row linking it to a `derm_manifests` record with both `derm_manifest_url` and `derm_address_url`.** If it doesn't, treat it as a data gap and investigate.

> **`derm_required` is line-item-derived (2026-06-24, ADR 018), NOT `service_type`.** A visit needs DERM iff it has a *pumping* line item (codes 01, 02, 09; grey water 03 and 10 stopped requiring DERM on 2026-09-24 and lift station 04 and 11 on 2026-10-12, see below); `service_type` is unreliable as a proxy: `handleVisit` falls back to a default when the line-item derive is non-concrete, and grey-water pumping was coded as cleaning. *(That default was `GT` and grey water was `CL` until the 2026-08-03 rename; today they read `Pumping` and `Cleaning`. The unreliability is unchanged; this is why the derive keys off line items, not off this column.)* Populated by `fn_visit_requires_derm` via the Calendar RPC, `handleVisit`, and nightly pg_cron `derm-required-rederive` (all monotonic: never demote a known TRUE; NULL = unknown = surfaced). Spec: [docs/reference/derm_required_by_line_item.md](docs/reference/derm_required_by_line_item.md).

> ✅ **A FILED MANIFEST MAKES THE VISIT DERM REQUIRED (2026-10-06, `2026-10-06_1240`).** Fred: *"if we file a
> Manifest to a visit that is DERM Not required, turn it to DERM required."* Trigger `trg_zy_link_marks_derm_required`
> (AFTER INSERT/UPDATE on `public.manifest_visits`) calls `set_visit_derm_required_manual(visit, true)` when the
> live visit is `derm_required IS FALSE` and the manifest is not soft-deleted: TRUE and LOCKED, from every writer.
> NULL and TRUE are left alone. It goes through the manual RPC because the lock trigger reverts a locked value
> from any non-DERM origin. Not backfilled: 21 Jan-Jun visits still pair a link with FALSE (Fred's call), and
> restoring a soft-deleted manifest does not re-fire it.

> 🛑 **GREY WATER PUMPING (03, 10) IS NOT DERM REQUIRED SINCE 2026-09-24** (Diego and Fred; migration
> `2026-09-24_1220_grey_water_not_derm_required.sql`). Coded fee lines (25/26/27) no longer block the fold
> in `fn_visit_requires_derm`, as in the Calendar and SA writers. The 32 pending grey water visits were set
> FALSE; the 23 COMPLETED ones that already had a manifest keep TRUE on purpose (Fred: "leave the filed
> ones alone"), so a manifest on a grey water visit is history, not a missing obligation. Grey water
> pickups are no longer offered for manifest linking, so they stop reaching the Miami-Dade LWT monthly
> filing (✅ **since `2026-10-12_2105` the picker offers them again as an OPTIONAL manifest**, Fred: "yes",
> like lift station: filing one turns the visit DERM required and locked, it then reaches the LWT filing, and it
> still never goes to the city because `v_visit_not_for_city` reads line items; `authenticated` reads
> `v_visit_grey_water_pumping` for that security_invoker picker): `derm.v_lwt_pickups_without_manifest` (service_role; it replaced `derm.v_lwt_grey_water_unlinked` on
> 2026-10-12) lists them for Jonathan, `pickup_type = 'grey water'`. The Field Portal keeps
> showing grey water visits (Fred, same day): `customer.work_orders` admits grey water pumping and
> carries `derm_required` (migration `2026-09-24_1353_grey_water_stays_in_field_portal.sql`).
> 🛑 **"Is this visit grey water pumping" is ONE view since `2026-09-24_1920`: `public.v_visit_grey_water_pumping`
> (visit_id, and since `2026-09-24_2110` the deciding `tier`: 1 own lines, 2 job, 3 invoice; live visits, no
> status filter, service_role SELECT only).** Its readers are owner-rights
> views that no longer carry a copy: `customer.work_orders` (the Field Portal arm), `derm.visits.grey_water_pumping`
> (the DERM Tracker bulk "Mark DERM Not Required" dialog; a rebuild of `derm.visits` must keep that LAST column)
> and `derm.v_lwt_pickups_without_manifest` (its grey water rows; it replaced `derm.v_lwt_grey_water_unlinked` on
> 2026-10-12). Change the rule there and only there; `'Grey Water'` appears in none of
> the three readers (V5 of `_1920`). A free-text line whose WHOLE text is grey water pumping ("Grey Water
> Pumping", exact-phrase list in `public.fn_line_item_is_free_text_grey_water`) counts as grey water and, in
> `fn_line_item_requires_derm` (arm b0), answers the catalogue's grey water flag; a MIXED line ("GT & grey water
> pumping") is deliberately not matched and stays TRUE. `edit_calendar_visit` only ever PROMOTES `derm_required`
> on a completed or filed visit (`2026-09-24_1910`), like every other automatic writer. Details and the one
> remaining open item (typed fee lines, item 11, skipped by Fred): the reference doc, section "2026-09-24".
> 🛑 **Grey water reports never go to the city** (Fred, same evening): `public.v_visit_not_for_city`
> (`2026-09-24_2110`) and the three city readers of it; see the automatic city email section, status `grey_water`.

> 🛑 **LIFT STATION PUMPING (04, 11) IS NOT DERM REQUIRED SINCE 2026-10-12** (Fred: *"LS do not need DERM, it's
> optional."*, *"LS keep them visible"*; migration `2026-10-12_1600_lift_station_not_derm_required.sql`, applied
> 2026-10-12 about 17:52 ET; every post-apply check matched).
> - The DERM-required set is {01, 02, 09}. The 21 pending lift-station-only visits were set FALSE. Completed ones
>   were left alone: 18 filed visits stay TRUE, and 6576 stays TRUE and in Missing Docs.
> - "Is this visit lift station pumping" is ONE view, `public.v_visit_lift_station_pumping` (visit_id, tier). Its
>   readers: `customer.work_orders` (the Field Portal keeps showing them, `derm_required = false`),
>   `public.manifest_pickable_visits` (the manifest is OPTIONAL: the DERM Tracker still offers the visit, and
>   filing one makes it TRUE and locked) and `derm.v_lwt_pickups_without_manifest` (its lift station rows). Change
>   the rule there only.
> - 🛑 The rule is TIGHTER than the grey water one. Every line the classifier answers counts, coded or not, and the
>   deciding tier must hold nothing else that needs DERM. So a visit whose own lines also pump a grease trap, or
>   whose own line is an uncoded hydrojet, is NOT in it (5844, 7087, 3890, 3919 stay hidden).
> - 🛑 `public.dump_outstanding_visits` filters `derm_required IS NOT FALSE` since this change. So the DUMP crib
>   sheet, VIEW ADDRESSES and the link / mark / handout gates never show an optional visit as owing a manifest. A
>   driver cannot file an optional one in DUMP: it is office only. Never narrow the filter to `IS TRUE`: NULL still
>   owes a manifest.
> - 🛑 The picker is `security_invoker`. Any CREATE OR REPLACE of it must restate `WITH (security_invoker = true)`,
>   and the rule view must stay readable by `authenticated`. When replacing these views, take the locks in the order
>   DUMP, picker, `customer.work_orders` last.
> - A free-text line that is only lift station pumping (`public.fn_line_item_is_free_text_lift_station`) answers the
>   catalogue's lift station flag in `fn_line_item_requires_derm` (arm b1). A MIXED line stays TRUE.
> - Lift station pickups with no manifest stop reaching the LWT monthly filing (`derm.v_lwt_monthly_rows` is built
>   from manifest links). **`derm.v_lwt_pickups_without_manifest`** (service_role only, migration
>   `2026-10-12_1610_lwt_pickups_without_manifest.sql`, applied about 17:55 ET) is the ONE list of pickups missing
>   from that filing: `pickup_type` 'grey water' (completed since 2026-09-24) or 'lift station' (completed since
>   2026-10-12), no manifest link. It replaced and dropped `derm.v_lwt_grey_water_unlinked` (Fred: *"yes put the LS
>   in that list, but then we'd need to change that list to be more semantic, have better naming"*, then *"go ahead
>   with that name"*). On 2026-10-12: 7 grey water rows, 0 lift station.
> - Rollback: `docs/migrations/2026-10-12_rollback_lift_station_not_derm_required.sql`, and roll `2026-10-12_1610`
>   back FIRST (its view reads `public.v_visit_lift_station_pumping`).
> - Details: the reference doc, section "2026-10-12".

To find a missing DERM link, work in the Supabase DB. **Airtable is fully retired (2026-07-24) and must not be read** — there is no AT DERM table to cross-reference any more:
1. **`derm_manifests`** — match on `white_manifest_number` + `client_id`, then compare `service_date` to the candidate visit's `visit_date`. Never match on `dump_ticket_date` alone: dump dates lag service dates by weeks.
2. **`clients.client_code`** — confirm the client matches (e.g. `010-CS`).
3. **`clients.name`** — confirm the name matches (e.g. `Chima Steakhouse`).

When all 3 align with a DB visit, link it through `public.file_manifest_on_shared_ticket(white#, client_id, visit_id)`, the sanctioned path (idempotent, and it satisfies the `manifest_visits` BEFORE-trigger guards documented above). A raw INSERT into `public.manifest_visits` (PK `(visit_id, manifest_id)`, audit trigger fires) is only for the client's own existing row.

Historical note: a one-off backfill, `scripts/sync/_archive/backfill_manifest_visits_via_at_visits_field.js`, walked every Airtable DERM record's `Visits` field, resolved the Airtable visit GID's date and matched the DB visit by client + date (±1 day). It caught 11 missed links on its first run (2026-05-22). **It is dead code: Airtable was retired 2026-07-24, so do not run it.**

Historical note on why those links were missed: `webhook-airtable`'s link logic keyed on `GT Last Visit` ±2 days, and that field drifted by weeks on jobs invoiced after the fact (Chima 010-CS visit 1511 on 3/18 had a DERM dumped 4/24, Airtable's `GT Last Visit` showed 4/20, 33 days off). That feed is gone: the handler was severed 2026-07-21 and Airtable was fully retired 2026-07-24. Manifests are filed in the DERM Tracker app and linked explicitly, so there is no weekly backfill to run and no webhook left to patch.

### 🛑 THE LWT MONTHLY ENDPOINT SCOPES PER **ACTIVITY**, NOT PER TICKET (2026-08-24)

`GET /functions/v1/rpa-derm-monthly?month=YYYY-MM` (read-only, `x-rpa-key`, ETag) feeds Jonathan's
Miami-Dade **Liquid Waste Transporter** monthly filing from `derm.v_lwt_monthly_rows`.

The form covers *"all transportation activities where liquid waste was picked up **OR** offloaded in
Miami-Dade County"*, and an ACTIVITY is a pickup. **Both obvious builds are wrong, in opposite
directions**, and both were measured over 2026 before anything was written:

| build | effect |
|---|---|
| filter on "offloaded in Dade" alone | **DROPS 11 tickets / 53 activities** (Broward offloads carrying Dade pickups)
  ⚠ Re-measured 2026-08-25: **20 Broward-offload tickets exist, but only 11 carry a Dade pickup**,
  and those 11 hold the 53. An earlier edit wrote "20 such tickets", which silently changed the
  noun — `such` is *Broward-offload carrying Dade pickups*, not *Broward-offload*. The other three
  docs say 11, so that edit made this file the odd one out, and it is the file read first. |
| apply the OR at TICKET grain | **OVER-reports**, because **20 tickets mix counties** |

Measured on August: ticket `311045` has **0 in-scope rows of 2**, `312024` **3 of 9**, `310590`
**6 of 8**. So the predicate is `pickup county = 'Dade' OR the ticket offloaded in Miami-Dade`,
evaluated per row. The asymmetry that makes it cheap: if the ticket offloaded in Dade then every
pickup on it qualifies, so only Broward-offload tickets get trimmed.

**The predicate lives in the VIEW (`in_scope`), never in the edge function.** That keeps it testable
without HTTP and stops a second, divergent copy appearing the next time something needs it.

🛑 **`pickup_date` IS `visits.visit_date`. NEVER `derm_manifests.service_date`**, which is a misnomer
holding the DUMP date (632 of 669 LIVE manifests identical, 37 differ — **measured 2026-08-25;
these grow, re-measure rather than quoting**). Serving it would make every
pickup equal its own offload. **If you ever see that, service_date has crept back in** - the
migration's VERIFY asserts against exactly this.

🛑 **`gallons` IS NO LONGER ALWAYS NULL (2026-09-18). It is a per-client grease trap CAPACITY on
every row of a ticket offloaded OUTSIDE Miami-Dade, and stays NULL on every row of a Miami-Dade-offload
ticket.** Yan, Slack 2026-09-18, on Jonathan adding Broward disposals to the report: *"yes for the
miami dade pick up and Broward dump we need the gallons per client to add then to the report"*, and
those gallons pay the Dade fee. Fred: *"we can use the Grease Trap Size from our DB to fill it"*, then
*"Go with option A"* (per-row values, the consumer sums). Shipped as `2026-09-18_1455_lwt_broward_gallons`
+ `rpa-derm-monthly` v17; design and the 13-agent verification behind it in
`docs/superpowers/specs/2026-09-18-lwt-broward-gallons-design.md`. The rule, in the VIEW:
`CASE WHEN white_manifest_number IS NULL THEN COALESCE(NULLIF(visit property grease_trap_size_gallons, 0),
client Pumping service_configs.equipment_size_gallons::integer) END`, with `gallons_source`
(`grease_trap_size` | `service_config_size` | null) appended as column 22, and on the ticket head
`dade_pickup_gallons {total, rows, rows_missing, complete}` (sum over the Dade-pickup rows; `complete`
false means do not file the ticket yet). Four traps, all measured: the `::integer` cast is mandatory
(an uncast COALESCE is numeric and `CREATE OR REPLACE` refuses it, 42P16); the fallback must be a scalar
LATERAL pinned to `service_type = 'Pumping'` (a plain join fans the view 784 -> 1,119 rows); 0 reads as
empty (the CHECK admits 0 and the Client App RPC accepts it); and **never fill white rows**, because the
consumer takes any non-null row value over the county invoice (444 white rows sit on sized properties,
so the gate is load-bearing). **Still true:** we store no measured volume per load (the number is a
capacity, and the Dade quantities are decal constants, see below), and the fee arithmetic
(`total gal x $0.00419`, **truncated** to cents, never rounded) lives only in John's generator, which
is validated against filed county pages. Do not add a second implementation here.
⚠ **The consumer's generator needed changes of its own** (read from `webunclogmecom/unclogme-gdo-report-bot`):
it dropped `offload_in_dade: false` tickets whole, used a row gallons value only when a ticket carried
exactly ONE distinct value (nulls ignored), and fell back to the Miami-Dade decal constant when it had
none, so per-client values sent as-is would have conflicted on 10 of 12 Broward tickets and filed
3,800 or 2,000 gal on a Broward load. That is why the ticket-head block exists.
⚠ **Rows with no size anywhere print null until a person types the Grease Trap Size into the Client
App property** (the view reads the column live; no redeploy). 2026-09-18: August's Broward tickets
stood at 24 of 31 Dade-pickup rows with a value and only 310607 complete; 186-PV, 306-16, 293-ALC,
249-LOU, 014-JOY, 226-JER, 309-KEB had no size. Dated observation.

🛑 **THE FILED QUANTITY IS *NOT* THE TRUCK CAPACITY, AND IT IS NOT RESOLVED FROM THE DECAL ON OUR
SIDE. THIS PARAGRAPH SAID OTHERWISE UNTIL 2026-08-26 AND IT WAS WRONG.** That was my inference, never
a fact from the county, and Jonathan's invoice disproves it: ticket **828837** is Moises, decal
**C1184**, capacity **9,000** on our side (3,840 since the LM11 measurement), and Miami-Dade billed
**3,800**. `truck_capacity_gallons` is an internal fleet fact, served only for sanity-checking a load,
and `truck_decal` is a permit number identifying which vehicle carried the manifest. Nothing on the
form is computed from either.
🛑 **CORRECTED AGAIN 2026-09-18, IN THE OTHER DIRECTION: "the county bills MEASURED gallons per
manifest" was itself a mischaracterisation.** The WWTP receipt is hand-written *"approximately 3800
gallons"* on every Moises load and *"approximately 2000"* on every David load, Jonathan's own generator
holds `DECAL_GALLONS = {C1184: 3800, C0976: 2000}`, and July 2026 filed as exactly 7 x 3,800 + 8 x 2,000
= 42,600 gal / $178.49. So the Dade quantities are **per-decal constants**, not plant measurements, and a
trap-capacity sum on a Broward ticket (August: 1,675 / 2,355 / 3,540 / 1,150 / 3,840) files at or below
what the same manifest would carry under the Dade convention. Do not contrast "capacity" with
"measured": neither number is measured.
⚠ **Worth knowing HOW this survived:** the retraction was applied the same morning to the Postman
README, two comment blocks in `rpa-derm-monthly` and the assertion messages, and still missed FIVE
places, including this file, `docs/schema.md`, the view's own `COMMENT`, and a test written HOURS
AFTER the correction. A retraction updates the artefacts you enumerate, not the belief you are
writing from. **Grep the claim as a phrase across the whole repo, and grep it again after writing
anything new on the subject.**

⚠ **`truck_decals` (the per-ticket array on the served payload) is MANIFEST-grained while `rows` is
FILING-grained.** `rows` is filtered to in-scope rows unless `include=all`, but `trucks` and
`truck_decals` are built from every row on the manifest, so the array can name a decal appearing on
**no row the caller was served** (live: ticket 312024, 1 of 118). File from the row's own
`truck_decal`.

⚠ **Ticket number is `coalesce(white_manifest_number, yellow_ticket_number)`** and that is total:
**measured 2026-08-25 at MANIFEST grain: white 512 / yellow 157 / neither 0 / colliding 0 of 669
live manifests**, and the white-yellow split matches the disposal-facility split EXACTLY, which is
what makes `white => Miami-Dade offload` a fact rather than a convention.
`wwtp_ticket_number` and `wwtp_receipt_number` are populated **0** times: never read them.

⚠ **GRAIN MATTERS ON THOSE NUMBERS AND I GOT IT WRONG ONCE.** An earlier stamp read `546 / 154`,
which is the VIEW's `ticket_kind` row census (546 + 154 = 700 = the view's row count). At that grain
`neither` is impossible — `ticket_kind` is a two-arm CASE — and `colliding` is undefined, so the two
qualifiers that make the sentence mean anything only exist at manifest grain. **A number refreshed
at the wrong grain is worse than a stale one: it reads as current.**
🛑 **And the edit that fixed it broke the sentence it was fixing.** This paragraph was first inserted
BETWEEN the subject above and its predicate, leaving the ticket paragraph on a dangling comma and
welding `which is what makes white => Miami-Dade offload a fact` onto the end of a sentence about
grain-staleness — so the file briefly asserted that stale grain is what makes the endpoint's
load-bearing scope rule true. **When you insert a warning next to a claim, re-read the claim
afterwards, not just the warning.**

⚠ **County vocabulary differs by table.** `public.properties.county` stores `'Dade'`;
`public.disposal_facilities.county` stores `'Miami-Dade'`. Comparing them naively matches nothing.

⚠ **`state` IS AN EXPLICIT MAPPING, NOT `'FL'`. `client_name` IS PUNCTUATION-FOLDED, AND ACCENTS
ARE DELIBERATELY KEPT**. **FOUR migrations**, and the earliest alone no longer describes the
live object — read all four:
- **`2026-08-25_0400`** — the original mapping, after Fred's "yes normalise both".
- **`2026-08-25_1200`** — made the Québec arm collation-proof and handled FIVE invisible
  whitespace characters INLINE in the CASE.
- **`2026-08-25_1400`** — moved that handling into **`derm.fn_normalize_state_input()`** and
  widened it from 5 characters to 29, in two classes (space-like → space, zero-width →
  DELETED). The live view calls that function seven times and contains no `btrim` at all.
  🛑 **THIS ONE CAUSED A PRIVILEGE REGRESSION, and it is the fourth occurrence of the
  view/function asymmetry documented above.** A SECURITY INVOKER function adds an invoker-side
  EXECUTE check **to the view's read path**, so `pg_read_all_data` (and `supabase_read_only_user`
  / `supabase_etl_admin`, which inherit it) got `42501` on the **`state` column** while every
  other column still read fine. Read-only dashboards and ETL; Prod was unaffected because the
  edge function holds the service-role key.
  **Purity is not the relevant axis.** This migration's header argued the function was safe
  inside an owner-rights view because it is IMMUTABLE and touches no table. That disposes of data
  LEAKAGE and is irrelevant to the EXECUTE check.
  🛑 **And its own VERIFY could not have caught it**: the block runs as `postgres`, which holds
  EXECUTE. **A privilege assertion run as a role that already holds the privilege asserts
  nothing** — `SET ROLE` to the affected role, and isolate the COLUMN (`select *` fails for both
  roles and names nothing).
- **`2026-08-25_1500`** — **the migration that defines the DEPLOYED body**, and the FIX for the
  above: it grants EXECUTE to `pg_read_all_data`. Also widened 29 → **43** characters chosen by
  Unicode CATEGORY (all Zs, Zl, Zp, whitespace Cc, plus plausible Cf including the bidi
  controls), and added the real translate() length assertion.
  **24 space-like → space, 19 zero-width → DELETED.**
  ⚠ `U+2800` and `U+FFA0` are deliberately OUT — they render blank but are not whitespace — and
  the VERIFY asserts they still pass through, so widening past that boundary fails loudly.
  🛑 **The set went 5 → 29 → 43 in one day, each list hand-picked and each stale within hours.
  A hand-picked list is not a class. Enumerate the CATEGORY.**

The view used to
serve `state` as whatever `public.properties.state` held, which was **`Florida` 663 rows and `FL` 13
on the same form**.

🛑 **THE ONE-LINE FIX WOULD FALSIFY A COMPLIANCE FORM.** `properties.state` holds SIX values:
`Florida` 868 · `FL` 41 · **`California` 5 · `Québec` 2 · `New York` 1** · `fl` 1 (live rows;
the raw table reads Florida 869 / FL 43). Only Florida/FL/null
reach this view *today*, so a constant `'FL'` would look perfectly correct and would relabel a Quebec
or California property the first time one took a Miami-Dade pickup. The CASE maps known states
explicitly and **passes anything unrecognised through VERBATIM**, so a surprise is visible instead of
quietly wrong. Proven by outcome, not by reading the SQL: a rolled-back probe drove 14 values through
the live view and `Ontario`/`Puerto Rico`/`XYZZY` each came back unchanged, which a constant cannot do.

🛑 **THE PUNCTUATION HALF IS NARROWER THAN IT SOUNDS, AND THE OBVIOUS `unaccent()` WOULD MISSPELL A
COUNTY FORM.** The non-ASCII in this data splits two ways and only one half is an artifact:

**Measured over the WHOLE of `public.clients.name` (456 rows) and `public.properties.address`
(921 rows), not just the rows currently in the view** — any client can enter this view later, so a
census scoped to today's rows is the wrong instrument:

| codepoint | where | in the view | verdict |
|---|---|---|---|
| **U+2019** curly apostrophe | 5 client rows — Fialkoff's ×2, NOEL'S, +2 with no `client_code` | 9 rows / 3 names | **ARTIFACT, folded to `'`** |
| **U+00A0** non-breaking space | 1 client row — `280-AN` "Aryeh Nackache" | 0 rows | **ARTIFACT, folded to a space** (it IS in the replace chain) |
| **U+00E2** "Fendi Château Residences" | 1 client row, `167-FEN` | 2 rows | **CORRECT SPELLING, kept** |
| **U+00ED** "Aníbal Tineo" | 1 client row (no `client_code`) | 0 rows | **CORRECT SPELLING, kept** |
| **U+00F1** "224/409/448 Española Way" | 6 address rows (ids 96, 111, 233, 577, 718, 862) | 10 rows | **CORRECT SPELLING, kept** |
| **U+00E8** the two Québec addresses | 2 address rows (ids 234, 882) | 0 rows | **CORRECT SPELLING, kept** |

⚠ That is **8 property rows carrying non-ASCII in `address`**, across THREE street numbers, not
two. An earlier version of this table named only 409 and 448; **224 Española Way** is the third.
The in-view count of 10 is a different grain (rows in the view, not properties) and is correct.

⚠ `address` is not folded at all, and both of its codepoints are letters, so that decision is safe —
but it is safe *because both are letters*, not because address is clean. If typographic punctuation
ever lands in an address it will print on the county form exactly as `Fialkoff's` did.
⚠ **The fold is FIELD-scoped, not FORM-scoped.** Only `client_name` folds. The other **ten**
served string columns (`address`, `city`, `county`, `zip`, `state`, `disposal_facility`, `truck`,
`ticket_number`, `client_code`, `ticket_kind`) are unfolded — all measured at 0 typographic
codepoints today, against a control of 6 on raw `clients.name`.
⚠ They are no longer *unwatched*: the Postman suite now asserts presence and shape on
`client_name`, `address`, `city`, `county`, `zip`, `state`, `ticket_number` and
`truck_capacity_gallons`, and cross-checks county against state.

Española Way is a real Miami Beach street and Fendi Château is the registered business name.
**Stripping them misspells a regulator-facing document, which is worse than the inconsistency being
fixed.** So the fold is a fixed list of seven typographic characters (both quote pairs, both dashes,
NBSP), never a character-class strip. ⇒ **A verification that asserts "0 non-ASCII" is asserting the
regression.** The migration's VERIFY therefore requires the accents to SURVIVE — `name_nonascii >= 1` and
`addr_nonascii >= 1`, **plus a by-name check on the carriers**: `167-FEN` must still hold its
a-circumflex, `014-JOY` and `179-CIG` their n-tilde.
⚠ It used to pin `= 2` and `= 10`. **Pinning the counts was itself a defect** — they grow with
the business, and the pinned version went red the next morning when ten legitimate rows
arrived. Assert the CARRIER, not the count.

⚠ **PRESENTATION ONLY.** `public.properties.state` and `public.clients.name` are untouched, so every
other app still renders exactly what it always did. Fixing it at source would touch the Field Portal,
the Client App and every work order, and is a separate decision nobody has taken.

⚠ Re-validated after the change: all **8 months of 2026** still agree with an independent SQL
recomputation on tickets, rows and excluded counts, and the served payload was inspected directly —
0 curly apostrophes reach the bot, both accented strings survive.
🛑 **DO NOT PIN THE ROW COUNTS HERE.** An earlier version of this line said "690/589 unchanged, 126
tickets" and was false within hours — Diego files manifests daily. The VERIFY in
`2026-08-25_1500` compares the view against an INDEPENDENT BASE-TABLE RECOMPUTATION at the same
instant precisely so it cannot go stale. **Any count written in prose in this file is a dated
observation, not an invariant.**

⚠ **Month selects on the OFFLOAD date**, so a ticket is never split across two reports and a pickup
can legitimately fall in the previous month (ticket 831710 offloaded 2026-08-02 carries a 2026-07-30
pickup).

**Validated 2026-08-24:** the endpoint's grouping was cross-checked against an independent SQL
recomputation for **all 8 months of 2026** and agreed on tickets, rows and excluded counts every time.
Full design, the six open questions for John, and the read-vs-write reasoning:
[docs/specs/2026-08-24-lwt-monthly-endpoint-design.md](docs/specs/2026-08-24-lwt-monthly-endpoint-design.md).

### 🛑 THE DERM PORTAL QUEUE HAS FOUR GATES, AND ONE OF THEM CANNOT SEE THE OUTSIDE WORLD

`public.v_derm_portal_queue` excludes a (manifest, permit) when **any** of these holds. Know which
one you are fighting before you touch anything:

| gate | excludes when | why |
|---|---|---|
| 1 | a non-dry-run `SUCCESS` or a `portal_confirmation` exists | never re-file a filed report |
| 2 | any non-dry-run attempt in the last **20h** | never hammer the county portal |
| 3 | a **non-retryable** non-SUCCESS attempt **for that same permit** (exact pair since `2026-10-20_1345`) **newer than `f.updated_at`** | a data error holds until the row is next WRITTEN |
| 4 | a dispense lease on that **(visit, permit)** in the last **20h** | never double-serve a permit |

🛑 **AND A ROW WITH NO PERMIT IS NEVER SERVED (`2026-10-20_1345`).** A GDO-reporting visit whose client has no
ACTIVE `GDO-<digits>` permit has `gdo_id IS NULL` in `v_derm_portal_fields`; the queue skips it and
`v_derm_portal_queue_held` names it **`no_permit`**, and `log_rpa_derm_health` raises one `gdo_no_permit` item per visit
(plus one item per client whose open job bills line 27 with no permit) into the health email. Until then the bot
refused such a visit every time something wrote to it: 7849 (315-CAP) 5 times, 7859 (249-LOU) 4, 7860 once, each a
digest "needs review" line (and, since the bot's 2026-09-07 alert, a Slack alert the first time each bot process saw
it). **Gate 3 is exact-pair since the same migration**: a failure holds only
its own permit's row, and a NULL-permit failure holds only a NULL-permit row, so entering (or reactivating) the
missing permit releases the visit on the first pass after any 20h cooldown or lease, with no requeue, even if its DERM
deadline has passed. ⚠ It releases EVERY visit after the launch cutoff not yet filed for that permit (gate 1 is per
permit since 2026-08-31), including visits filed under the client's other permit. Gates 1, 2 and 4 still match NULL
(a NULL SUCCESS retires every permit). `2026-10-20_1405`: a NULL-permit failure on a visit that HAS a permit counts in
the retry loop again, and `gdo_filed_permit_changed` names a visit filed under a permit that has since left the
client's ACTIVE permits while it has another (the queue files that one too; a person decides). ⚠ **"Until the row is WRITTEN", not "changes"**:
`set_updated_at` stamps `updated_at` on every UPDATE, even one that changes nothing, and `audit.log_change` drops
such UPDATEs, so a held visit can be re-served with no audited cause (7849 on 09-03 and 10-06). Separate decision, not
changed. `rpa-derm-queue` refuses an unknown `mode` with 400 since v33 (it read it as live, the one mode that
leases); `?mode=peek` (v32) reads the live queue without a lease. The bot itself: `docs/reference/gdo-report-bot.md`.

🛑 **CHANGED 2026-08-31: IT IS NOW `DISTINCT ON (manifest_id, gdo_id)`, SO EVERY PERMIT ON A
TICKET IS SERVED IN ONE PASS.** This paragraph used to read *"only ONE permit per manifest is served
per pass ... a (visit, permit) can be legitimately absent because a SIBLING row won the DISTINCT ON"*.
**That is no longer a reason for an absence**, and looking for one will send you hunting a gate that
is not there.

The one-at-a-time design was deliberate (`2026-08-11_1240`): it made the ticket-wide lease a free
"only one in flight" guarantee, and the DERM deadline is the 15th of the following month, so a
three-permit client filing over two days cost nothing. It stopped being acceptable when Casa Neos
took three days over three permits and read as a MISSED filing rather than a slow one.

🛑 **THE ORDER OF THE THREE CHANGES WAS A SAFETY PROPERTY.** `derm_portal_submissions` was
`UNIQUE (visit_id, run_id)`, so serving three permits before widening that index would have REJECTED
the 2nd and 3rd results of a run, and a rejected result is a county filing we have no record of which
then gets re-served and filed AGAIN. The index widened first, in its own statement, before the queue.
⚠ `2026-08-11_1240` called re-keying the lease "the single most dangerous item in the original plan",
because `rpa-derm-queue` said `onConflict:'visit_id'` and a mismatch there raises `42P10`, **which
that function logs and SWALLOWS, then serves every batch unleased**. The `onConflict` was changed in
the same commit and the real PostgREST upsert was exercised (201 insert, 200 merge) rather than
reasoned about. **If you ever touch that key again, exercise it: a dry-run queue fetch does NOT
lease, so the obvious smoke test cannot see this.**

Full record: [docs/reference/gdo-multi-permit-filing.md](docs/reference/gdo-multi-permit-filing.md).

🛑 **GATE 3'S FRESHNESS ANCHOR IS A *DATABASE* TIMESTAMP, SO A FIX MADE OUTSIDE THE DATABASE IS
STRUCTURALLY INVISIBLE TO IT.** Cost three days on 2026-08-24: Jonathan fixed GDO-11024's portal
credential **at the county**. Nothing in our data changed, so the gate stayed shut, his digests read
"queue empty" on the 21st/22nd/23rd, and **no amount of hourly polling could ever have re-opened it**.
`f.updated_at` is `GREATEST(visits.updated_at, manifest updated_at/created_at)`.

✅ **The sanctioned answer is now `public.fn_requeue_derm_portal(visit_id, gdo_id, reason, by)`**
(`2026-08-24_1900`), which records an explicit operator decision that gate 3 honours.
**Do NOT go back to `update derm_manifests set updated_at = now()`** — it works, but it is a side
effect standing in for an intention: no reason, no name, no trail.
- **It relaxes gate 3 and ONLY gate 3.** Gates 1, 2 and 4 still apply, and the return value NAMES
  whichever one is still holding the row.
- **It returns the post-condition, not "ok".** A requeue that inserts a row and changes nothing is
  the worst outcome, because the operator believes they acted. Read `queued_now` and
  `still_blocked_by`.
- **Self-limiting, which is why there is deliberately NO expiry:** a fresh attempt writes a
  submission newer than the marker and the gate closes again by itself. A requeue buys exactly one
  more pass. **Do not "improve" it into a flag that stays on.**
- A reason is required, and the whitespace class is stripped: `btrim()` alone strips ASCII SPACE
  only, so a TAB / NEWLINE / NBSP reason used to defeat the guard entirely.
- 🛑 **IT REFUSES A NULL `p_gdo_id`, AND THAT REFUSAL IS LOAD-BEARING.** The view's anchor matches
  `rq.gdo_id IS NULL OR ...`, so a NULL requeue row re-opens gate 3 for **EVERY permit on the
  manifest** — 14 manifests carry 2+ permits. The TABLE still supports NULL for a deliberate
  manifest-wide re-open; it just must never be reachable by omitting an argument.
- `requested_by` prefers the **JWT** over the caller-supplied `p_by`. It used to be the other way
  round, which let any caller write somebody else's email onto the only attribution this table has.
- ⚠ **`still_blocked_by` must stay at least as specific as the fallback it shadows.** A branch added
  in front of a correct ELSE swallowed the honest answer once already: the "a sibling won the
  DISTINCT ON" branch checked only the MANIFEST, so a nonsense or wrong-client `gdo_id` was told its
  row would "come up on a later pass" when it never would. There is now a `pair_exists` check first.
- `derm_portal_requeue` IS the audit trail (who, when, why) and is therefore deliberately not audited.

✅ **`v_rpa_derm_health.queue_depth` NOW COUNTS FILINGS, because the view it reads is keyed on
the pair.** It used to be `DISTINCT ON (manifest_id)` and therefore answered *"how many manifests can
the bot pick up this pass"* rather than *"how many DERM filings are outstanding"*: measured
2026-08-24, **59 candidate pairs across 37 manifests** with **13 manifests carrying 2+ unfiled
permits**, so a backlog read off it was understated by up to 37%. That understatement is gone as of
`2026-08-31_0914`. ⚠ The metric's MEANING changed without its name changing, so any threshold or
dashboard calibrated against the old numbers now reads high for a good reason.

🛑 **A GDO ONLINE REPORT TAKES NO DOCUMENT, SO NOTHING IS EVER HELD FOR A SHEET (2026-10-18, `2026-10-18_2100`,
Fred: "go ahead").** The county form is permit, hauler, date pumped and a certification checkbox, with no attachment;
the bot (`webunclogmecom/unclogme-gdo-report-bot`) never downloads `documents.*` (its code and its docs, read
2026-10-18). `2026-10-18_0220` had held a report until a sheet was on file, on the strength of our own contract note
"county submission needs the real document", which was marked pending and never confirmed: it could only delay a
filing. `_2100` puts the queue, held view, health view and logger back to their pre-10-18 bodies (`v_derm_portal_fields`
keeps the unused `visit_sheet_urls` / `has_sheet` columns) and `rpa-derm-queue` v31 sends `documents` as empty lists,
so no signed URL of a multi-client sheet leaves the database. The 3 Broward-dump filings that note called incomplete
(visits 6218, 8089, 6721) were accepted by DERM and need nothing. 🛑 Before building on what a bot or portal "needs",
read the bot's own docs and code, not our side's description of it.

✅ **A PICKUP IN MIAMI-DADE OWES ITS DERM GDO REPORT WHEREVER IT WAS DUMPED (Fred, 2026-10-18: "Yes they still owe
the DERM GDO report").** The queue has never filtered on the dump county, so this needed no change: swept 2026-10-18,
every GDO-reporting visit picked up in Dade and dumped in Broward since the 2026-07-21 launch was served (8 of 9
filed; 8095 / 246-LOUI waits on the permit's county login, a `data_error`, not the dump). The one before launch is
6616 / 043-MIL (2026-07-08, 2 permits), like all 51 pre-launch GDO visits with no filing in our records. The four Dade
pickups on Broward manifest 306859 that the bot's `OPEN_QUESTIONS.md` #4 asked about (226-JER, 034-LG, 056-STM,
182-PAL) are not GDO-reporting clients (no Line Item 27), so no online report is filed for them wherever they dump.
Full record (the sweep table, the 8095 login failure, proof): `docs/audits/2026-10-18_gdo_sheet_hold_reversal_and_mixed_route_sweep.md`.

✅ **THE OTHER HALF OF "EMPTY OR STUCK": `public.v_rpa_derm_stale_leases` (2026-09-01).**
Gate 4 hides a dispensed (visit, permit) for 20 hours, so a bot that TAKES the work and never posts
a result makes the queue read SMALLER, which is exactly what a healthy drain looks like. The
detector is the leases with no live submission after 3 hours. It is folded into
`v_rpa_derm_health.stale_leases` and raises the reason kind **`rpa_lease_no_result`**, so the
existing escalation chain mails it: `ops.v_health_items` and `ops.v_health_status` needed NO change
because both already read this check's `reasons` array and key each item on `kind`. **Empty is
healthy.** Migration `2026-09-01_1400`.

🛑 **THE JOIN THAT LOOKS RIGHT AND IS NOT, and it would have alerted on every filing we have.**
Matching a lease to its result on `(visit_id, gdo_id)` with `IS NOT DISTINCT FROM` reports **11 of
11 leases unresolved**. Every lease row predates the 2026-08-31 multi-permit change and carries
`gdo_id IS NULL`, while its submission carries the permit id `rpa-derm-result` resolved, and NULL
never matches 60. **A 100% failure rate is the signature of a broken comparison, not of broken
data.** A NULL lease is a WHOLE-TICKET lease, which is how gate 4 already reads it, so any live
submission for that visit clears it; a permit-scoped lease needs its own.
⚠ **Match on `created_at`, never `attempted_at`** - the latter is the BOT's clock and diverges from
ours by up to 123 seconds on real rows.
⚠ **The 3-hour threshold is measured, not chosen:** lease-to-result latency is **14s to 48s** across
all 11 leases, against a 60-minute poll interval, so a flagged row has missed at least two chances
to report.
⚠ **Corrected 2026-10-20 (read in the bot's code):** `SHADOW_MODE=true` does NOT lease the production queue: the
bot then fetches `?mode=dryrun` (`api_client.fetch_queue`), which never leases. What did lease from inside the bot was
its 08:00 digest's live fetch, fixed in bot `7681388` (`?mode=peek`). Never seen to orphan a lease (0 in the estate's
history; whether the digest's fetch ever delayed a filing is not known). If one appears, do not "fix" the detector.
⚠ **The first apply was REFUSED by its own grant assertion**: `authenticated` held `arwdDxtm` on a
view seconds old, because Supabase's default privileges grant BY NAME and `REVOKE ... FROM public`
cannot remove that. The fourth occurrence of the trap this file already documents.

⚠ **`public.v_rpa_derm_health` DEPENDS on this view** (it is `queue_depth`), as do
`fn_record_manual_gdo_report` and `fn_resolve_rpa_permit`. Keep the COLUMN LIST identical and
`CREATE OR REPLACE` works; change the columns and it becomes drop-and-recreate, which
[discards grants](docs/migrations/). **After any edit, assert the queue did not WIDEN** — extra rows
mean the bot files reports that should not go out.

✅ **A DERM TRACKER "FILE IT WITH THE BOT" PRESS IS LOGGED, AND ITS RESULT IS REAL ON ANY VISIT DATE (2026-10-29,
`2026-10-29_1245`, Trello xBCSvP6f).** Fred: *"Yes, only for button presses"*. `gdo-bot-file-visit` writes one row in
`public.gdo_bot_file_requests` per run the bot started (its 202 `run_id`, who pressed, real or dry); `rpa-derm-result`
records that run's result as LIVE even before `rpa_launch_cutoff()`, filed by the BOT (`filed_by_email` null; who pressed is `gdo_bot_file_requests.requested_by`; corrected 2026-10-30, `rpa-derm-result` v47), and never records
a dry press. `trg_rpa_submission_dry_run_guard` admits exactly that (a live row on an older visit needs a logged live
press), so the bot alone can never make an older visit live, and the hourly queue keeps the cutoff. The bot item shape
is ONE file, `_shared/rpa-queue-item.ts` (the queue and the button). `rpa-derm-result` also names the permit from
`gdo_number` when `gdo_id` is missing. Reference: `docs/reference/gdo-report-bot.md` section 11a.

### 🛑 `customer.permits.our_frequency_days` IS A DISPLAY VALUE AND IS NOT ALWAYS OURS (2026-09-01)

Fred, on 117-BH's Field Portal Service Report: the `GDO Permits & Frequency` card read
**"Every 0 days"**, and for a client with no cadence of ours it should show the GDO permit's printed
interval. Fixed in `2026-09-01_1600`, view only, **no app change** (the grid already renders
`our_frequency_days`; a NULL is handled and a ZERO is not, which is why the 0 printed).

**Three defects, and the middle one reached a customer as a compliance claim:**
1. `sc` filtered `frequency_days IS NOT NULL` while `jf` filtered `> 0`, so a stored **0** beat a
   real job frequency.
2. `compliant` was `0 <= max` = **TRUE**, so 3 clients were told they met the county's maximum
   interval on a number meaning "we do not know".
3. `jf` accepted ANY job with `frequency_days > 0`. **Exposed only by fixing #1**: 117-BH then
   resolved to 30 from a **Main Line Cleaning** job. 15 permits were job-sourced and **5 of those
   jobs do no pumping** - four are **Warranty of Drainage**, whose `frequency_days` is a BILLING
   cadence on a job that by the rule above carries no visits at all, and two of those were showing an
   amber NON-compliance warning derived from it.

**Now:** `sc` requires `> 0`; `jf` requires the job to carry a pumping line item via
**`public.fn_line_item_requires_derm(li.name)`** (the same helper `fn_visit_requires_derm` uses - do
NOT inline a title regex, `line_items` has no FK to the catalogue and matches by NAME); and
`g.max_frequency_days` is the last-resort DISPLAY fallback.

🛑 **THE FALLBACK MUST NEVER FEED `compliant`.** Adding it to the COALESCE naively recreates
defect 2: every fallback row computes `max <= max` = TRUE and claims compliance from the county's own
limit. `compliant` is therefore computed ONLY from `COALESCE(sc, jf)` and is NULL when we hold none.
Live census: `service_config` 95, `job` 10, `gdo_permit` 26, **0 of the 26 carrying a verdict**, and
**0 of 131 permits** now display 0 or NULL.

🛑 **`frequency_days = 0` IS A SENTINEL MEANING "NOT RECURRING", NOT A QUANTITY, AND FRED
CONFIRMED IT IS TREATED LIKE NULL HERE (2026-09-01).** He raised the opposite reading - *"the values
can only be null or a numeric value (0 is ok), that means that if we have 0 show 0"* - and it was put
to him against the measurement, which is decisive:

| | `0` | `null` | positive |
|---|---|---|---|
| `jobs.frequency_days` | **522** | 1,114 | 196 |
| `service_configs.frequency_days` | **4** | 81 | 179 |
| `gdos.max_frequency_days` | **0** | 5 | 130 |

A zero is how a non-recurring job is stored, 522 times over. All four `service_configs` zeros are
`Pumping` rows on ACTIVE/PAUSED clients with 0-3 completed visits a year, i.e. on-demand work. **And
no GDO permit is ever 0**, so "0 is ok" cannot be about the permit value either. Rendering it as a
quantity prints a sentinel as a number: "Every 0 days".
⇒ **Fred's decision: 0 falls back to the permit exactly as NULL does** (117-BH shows 90). Do not
"restore" a literal zero to that column, and do not add a third display state for it.

⚠ **The displayed number means two different things**, which is Fred's explicit call over a
qualifier: ours is a SCHEDULE, the permit's is a county-mandated MAXIMUM INTERVAL
(`reference_gdo_frequency_vs_job_frequency`). **`frequency_source` is the only way to tell them
apart - do not drop it to tidy the view.**

⚠ The view now calls a SECURITY INVOKER function, adding an invoker-side EXECUTE check to the FP's
read path. `authenticated` was verified to hold EXECUTE on it plus SELECT on `service_line_items`,
`line_items` and `jobs`, and the VERIFY reads the view `SET LOCAL ROLE authenticated` rather than
trusting that reasoning. **Fifth occurrence of the asymmetry this file documents.**

⚠ **Two of my drafts were rejected by that migration's own VERIFY, and both were TEST errors.**
First the expectation that 117-BH would land on 90 (it landed on 30, which is how defect 3 was
found). Then a regression check asserting no permit with a non-zero value may change - it forbade the
Warranty of Drainage rows from moving when moving them was the point. **A regression check that
forbids the intended change is a broken instrument**, so it now asserts the real invariant: a row may
only move by falling back to the permit.

### 🛑 THE HEALTH WATCHDOG: EMAIL ON STALENESS, AND SILENCE MEANS HEALTHY (2026-08-24)

Four `log_*_health()` crons write a verdict into `public.sync_log`. **Nothing reads `sync_log`** and
nothing ever will: health verdicts are **138 of 34,849 rows (0.40%)** there, under 21,863 Jobber poll
records. It is a sync JOURNAL. Three checks sat in `attention` for days with nobody told, one of them
a Miami-Dade DERM report that never filed.

**The chain now:** `log_*_health()` -> `sync_log` -> `ops.v_health_items` -> `fn_health_alert_scan()`
-> `public.health_alert_state` -> edge fn `health-escalate` -> **Resend -> fred@ayache.com**.
Driven by cron `health-escalation` (`30 13 * * *`, jobid 30) via `fn_request_health_escalation()`.

**It emails only when an item is NEW, or has been open >= 3 DAYS unacknowledged** (then weekly, not
daily). Resolutions ride along in a mail already going out and never trigger one.
⚠ **"Weekly" was really every 8 days until `2026-09-24_2350`**: `fn_health_alert_mark_sent` stamps
`last_alerted_at` a fraction of a second AFTER the scan's `now()`, so an exact `>= 7 days` fell short on
the 7th run (measured: re-sends exactly 8.000 days apart). The scan's two day comparisons now allow one
hour. **Any new "every N days" rule between two stamps taken at slightly different moments needs the
same tolerance**, well under the one-day gap between runs.
**SILENCE IS THE NORMAL, HEALTHY OUTCOME. Do not "fix" it into a daily summary** - that is precisely
what made `sync_log` unreadable, and Fred chose this threshold deliberately after seeing the numbers
(only 7 attention streaks of 3+ days in two months, about one email per eight days).

⚠ **The Slack digest that shipped earlier the same day is RETIRED** (workflow + script deleted).
It posted on *change*, which leaves the opposite hole: a problem that appears once and then sits
produces exactly ONE message and then silence for ever. Restoring it is a `git revert`, not a rewrite.

🛑 **ACKNOWLEDGEMENT IS ALWAYS TIME-BOXED. There is deliberately NO permanent mute.**
`fn_health_ack(check, item, days, reason)` rejects `days<1`, `days>365`, and an empty reason.
A deliberately frozen item (`ticket-833049` was one, 2026-08-19 to 2026-09-07) never resolves by
itself; without an expiry it would mail for ever and become the new wallpaper. A permanently
silenced problem is an unknown problem.

🛑 **THE MARK HAPPENS ONLY AFTER RESEND ACCEPTS, AND THAT ASYMMETRY IS THE POINT.**
`fn_health_alert_scan()` records what it SAW but not that it alerted; the edge function calls
`fn_health_alert_mark_sent()` only on a 2xx. **A failed send REPEATS tomorrow instead of vanishing.**
For a watchdog a duplicate is cheap and a miss is the whole failure mode. Do not merge the two calls.

⚠ **`RESEND_API_KEY` is an EDGE secret and is NOT in vault**, so Postgres cannot email directly.
That is why this is cron -> `net.http_post` -> edge fn, using `edge_invoke_service_key` like the four
`fn_request_*` helpers. `unclogme.com` is Verified in Resend.

⚠ **A new health check MUST be registered in BOTH `ops.v_health_items` and `ops.v_health_status`,
in the source list AND the CASE.** The two failures are different, so know which one you have:
missing from `v_health_items`, or listed there with no CASE arm (it falls to `ELSE '[]'`), and it
contributes zero items and **can never escalate**; missing only from `v_health_status`, and it still
escalates (`fn_health_alert_scan` reads `v_health_items` only) but the *"Full state"* view the email
points to does not show it. The second one was real: `note-photo-sync-health` was in
`v_health_items` only from 2026-09-08 until `2026-09-24_1045`, although its migration header claimed
both. Two places by accident of history; if you touch one, check the other, and compare the two
source lists afterwards (V4 of `2026-09-24_1045` does it, with a fixture item, because a check that
has 0 items reads 0 in both views whether or not its CASE arm exists).

🛑 **THE CHAIN IS CALLABLE ONLY BY WHAT RUNS IT: pg_cron as `postgres`, `health-escalate` as
`service_role` (`2026-09-24_1045_health_chain_grants`).** Until then `authenticated` held EXECUTE on
`fn_health_ack`, `fn_health_alert_mark_sent`, `fn_health_alert_scan` and
`fn_request_health_escalation`, all SECURITY DEFINER and all at `/rest/v1/rpc/...` because PostgREST
exposes `public`. Any signed-in staff user could therefore mute an alert for up to 365 days, mark
alerts as sent so they are never emailed, or trigger the email on demand. **Measured, not inferred:**
as `authenticated`, the body of `fn_health_ack` ran (it raised its own `22023` on `p_days = 0`).
Nobody granted it: Supabase's default privileges grant EXECUTE BY NAME on every new `public`
function, and `2026-08-24_1820`'s service_role-only GRANT could not remove what it did not create.
The same migration closed `fn_request_auth_recovery_watch` (it posted to an edge fn with the vault key;
its cron was gone and `public.auth_recovery_state` stuck at `down` since 2026-09-01; the whole watcher, function,
table and edge fn `auth-recovery-watch`, was RETIRED by `2026-09-25_0005`, Fred: "retire the auth recovery watcher"), the
INVOKER loggers `log_rpa_derm_health`, `log_jobber_note_photo_health`, `log_calendar_push_health` and
`log_sa_schedule_gaps` (not reachable, they fail on `sync_log` or their view, but that was an accident
of another grant), and `public.v_jobber_note_photo_health` (was `authenticated=arwdDxtm`; now the
same ACL as its sibling `v_rpa_derm_health`). **No `fn_request_*` poster is open to `anon` or
`authenticated` any more (16 of 16).**
⇒ **Every new function in the chain (a `log_*_health`, a scan helper, a `fn_request_*`) is revoked BY
NAME from `public, anon, authenticated` in its own migration, and the migration asserts it with
`has_function_privilege`** (see this file's default-privileges rule above). Find the chain by what a
function DOES, not by its name: `log_sa_schedule_gaps` writes a watched source and does not match
`log_*_health`, and the first sweep for this fix missed it for exactly that reason.
⚠ `ops.v_health_items` and `ops.v_health_status` stay READABLE by `authenticated`. Reading the state
was not the finding; changing it was.

✅ **A VISIT ON THE WRONG TRUCK NOW REACHES A PERSON: `truck-gps-health` (`2026-10-28_1010`).** The nightly
`fn_infer_visit_vehicle` corrects a visit's truck only when it is not filed on a DERM manifest and is from its last
10 days; its refusals were a number nobody read (visit 8893 sat on Cloggy while David's GPS stop held the
completion, found by opening a Samsara link). `public.log_truck_gps_health()` (cron 13:17 UTC) dry-runs that rule
and reads its own evidence table (`pg_temp._veh_evidence`, the ONE truck whose stay within 250 m holds the
completion), so the rule is not copied; it lists what the nightly leaves, minus trucks the 2026-10-18 duration fix
decided (an applied ledger row whose `new_vehicle_id` is the stored truck). A full run takes ~14 s. 🛑 If
`fn_infer_visit_vehicle` stops building `_veh_evidence` or renames its columns, this logger raises: the cron run
fails in `cron.job_run_details` and NO new `sync_log` row is written, so the health views keep showing the last good
run. Keep the two in step, and re-run it by hand after changing either.

✅ **THE JOBBER SYNC SURFACES ARE NOW WATCHED (`2026-09-07_0330`), AND THEY WERE NOT BEFORE.**
The chain covered five sources and **no Jobber sync surface was one of them**, so
`sync-jobber-job-drift` dying on **30 of its last 671 runs over 14 days** could never have emailed
anyone; it was found by hand three weeks late. `log_jobber_sync_health()` now also reports four
sync-surface kinds over seven watched sources: `sync_failed`, `sync_stalled`, `sync_stuck` and
`sync_crash_regression` (a targeted regression detector for the 2026-09-06 undefined-dereference
defect). **Neither shared view was touched** - `jobber-sync-health` was already registered in both,
and both explode `details->'items'` keyed on `kind`, so the new checks ride the existing wiring.
That is the safest way to obey the rule above: do not need it.

🛑 **`attention` IS NOT A FAILURE, AND CONFLATING IT WITH ONE INVERTS THE PICTURE.** It means the
check ran and FOUND something. `jobber_visit_drift` reads `attention` on **70%** of its runs because
it is finding drift, which is it working. Only **`partial` and `error`** are failures. Testing
`status <> 'success'` reports the healthiest reconciler in the estate as the sickest, and an earlier
draft of this work did exactly that.

⚠ **Thresholds are measured, not chosen** (14 days to 2026-09-06, worst single day of partial/error):
job_drift 8 of 48 (17%), upcoming_visits 13 of 96 (13.5%), poll 2 of 288 (0.7%), note_photo 1. A bare
`fails >= 2` fires on the poll's 0.7%, which is noise, so the rate arm (`>= 2%`) is what excludes it
while still catching job_drift. `jobber_note_photo_sync` carries a **NULL** staleness window on
purpose: its max observed gap is 731 minutes, so any window would be a guess. It is watched for
failures, never for lateness. (`jobber_token_keepalive` was the second such source until 2026-10-07,
when the GitHub keepalive was retired and the 5-minute poll became the only keeper of the read token,
refreshing 10 minutes before expiry: `2026-10-07_1130_retire_jobber_token_keepalive_watch.sql`.)

⚠ **It fired on install, which is correct rather than a regression**: `calendar-task-poll` has been
continuously `attention` for **3,008 runs across 251 hours**, all reporting the SAME missing Jobber
task (`calendar_task` 214, `gid://Jobber/Task/2304786340`). That is a real unresolved item that was
invisible for eleven days because `sync_log` has no dedup. **Resolving the item is a separate,
pending decision for Fred** - the detector only makes it visible.
✅ **Resolved 2026-09-16 23:36 ET**: poll-calendar-tasks v12 mirrors Jobber-side deletions, so task 214
and four newer ghosts left the table and the poll's streak turned `ok`.
🛑 **AND THAT EXPOSED THE STUCK ARM'S OWN DEFECT, fixed by `2026-09-16_2350`.** The arm tested
`status <> 'success'`, but calendar-task-poll writes `ok` / `attention` and never `success`, so the
first three clean days would have reported the healthiest state the poll has as "stuck". It now tests
`status not in ('success', 'ok')`, and the failed arm counts a run carrying `error_details` (the
poll's real failures are `attention` rows with error_details, 5 in 30 days, invisible before) as well
as `partial` / `error`. **A new sync surface must say which word is its clean word before it is
watched**: the two vocabularies in this table are `success` / `partial` / `error` (the Node syncs)
and `ok` / `attention` (the two edge polls). Measured at apply: the other seven sources' fail counts
unchanged, the poll's current `ok` streak no longer flagged, jobber_visit_drift's `attention` streak
still flagged (that arm is its purpose).

⚠ **Timing:** the escalation runs 13:30 UTC because `blackout-health` writes at 08:00 ET and
`ops.v_health_items` reads only the LATEST run of each check. In WINTER that gap narrows to 30
minutes. **If `blackout-health` moves, move `health-escalation` too**, or it reports a day-stale
blackout verdict and says nothing changed.

✅ **THE DATABASE ITSELF IS WATCHED FROM OUTSIDE IT (Trello #265, live 2026-12-08).** On Dec 2 the database ran out of
memory and went down with nobody told (Fred's pick G1). Railway service `db-watchdog` (`scripts/watchdog/db_watchdog.js`,
every 5 minutes) reads Supabase's health page and the metrics page and posts in #apps-notifications, as "Database
Watchdog", only when free memory is under 15%, swap is over 50 MB, connections pass 100, a service is unhealthy or the
metrics page does not answer: once at the start (pings Fred), every 30 minutes while it lasts, once when it is over, and
once when the server restarted between two checks. Since 2026-12-09 a problem is read again 65 s later before it is posted,
🛑 Supabase's health page alone not answering is never an alert (management API, three false alarms on Dec 9), and there
are no yellow posts (Fred: "No yellow posts at all"); both figures are in the digest (`2026-12-09_1715`).
🛑 **Supabase's servers run with `vm.panic_on_oom=1`: out of memory reboots the whole machine** (Dec 8, 1:02 PM). Sources and
the server-size advice: `docs/audits/2026-12-09_database_server_audit.md`. It writes a `sync_log` row (source `db-watchdog`) each run when the database answers.
**The morning digest** (Fred's D1: every morning, even when all is zero) is one health-email item a day,
`db-digest:<yesterday>`, from `public.log_db_digest_health()` (cron `db-digest-health`, 13:28 UTC): the logs part
(8-second stops by object, server errors by app, slowest reads) that the watchdog reads once a day after 6 AM ET into
`sync_log` source `db-digest`; the 3 heaviest queries from `ops.db_query_snapshots` (the top 50 of `pg_stat_statements`,
cron `db-query-snapshot` 04:50 UTC, kept 90 days, RLS on, no grant, not audited); and the watchdog's own day. The
same logger raises `db-watchdog:stopped` when the watchdog has not written for 30 minutes. Migration
`2026-12-08_2200_db_digest_health` (rollback beside it). `health-escalate` v35 shows an item that carries `lines` as a
block, never as an issue. 🛑 The statement label rule lives TWICE, `public.fn_db_query_label` and the watchdog's
`queryLabel`, with the same fixtures in the migration's VERIFY and the script's `--selftest`: change them together.
Railway trap and test mode: `services/timed-jobs/README.md`. Spec: `docs/specs/2026-12-08-db-watchdog-265.md`.


### ✅ CALENDAR "HOURS WORKED" = `ops.calendar_hours_estimates`, ONE ROW PER VISIT, READ LIVE (2026-10-16)

Fred's picks 1A 2A 3A 4A on the mockup (Visit Calendar rule 17; migration `2026-10-16_1125`). One row per live, not
cancelled, not skipped visit in range: `measured` = a completed visit's `visits.duration_minutes` (1 to 719);
`average` = the rounded mean of the last 6 measured visits at the same property (the client's primary one when the
visit has none) and the same `service_type`, dated strictly before it by `visit_date` (not `completed_at`);
`one_hour` = 60 when there are none or the visit has no service type. A completed `reviewed_blank` drive-by has no
row at all (Fred: "if they didn't perform a service then they shouldn't count"; `2026-10-16_1447`). A visit dated
before today with no measured time counts 60, basis `one_hour` (Fred: "count 1 hour then for them"; `2026-10-16_1506`):
the average is for today and later only. Past days stay live (Fred, 2026-10-16: "keep that"). SECURITY INVOKER (it reads only what staff can
already read), EXECUTE authenticated + service_role, `p_to - p_from` at most 45. No table, no freeze, no cron.
- 🛑 **A change to `visits.duration_minutes`, `service_type`, `property_id` or `visit_status` moves the Calendar's
  hours for every later visit at that place, past days included** (pick 3A). A re-run of the time-on-site rules is
  therefore a Calendar-visible change: on 2026-10-15 one moved 170 past days.
- 🛑 The VERIFY's independent implementation is swept over every 46-day slice from 2026-01-01: the cases that tell
  `<` from `<=` (two dumps at one site on one day) are 3 rows in the whole year. Keep the sweep wide if you change it.

### ✅ CALENDAR "HOURS DRIVEN" IS A GOOGLE-TIMED ROUTE PER TRUCK PER DAY, BUILT LIVE IN SQL (2026-09-17)

Fred: *"the logic for it, is to use the Google API to have a time it takes coming out of the YARD, up to
the 1st visit, from the 1st visit to the 2nd visit, and so on and so forth, up to the last visit then
to YARD back again, all on the same day at the calendar."* The old number was the browser summing gaps
between completed visits' timestamps, capped at 2 hours, every truck mixed together (2026-09-16 read
2.0 h; the route is 6.8 h). Full reference, read it before touching any of these objects:
[docs/reference/calendar-drive-hours.md](docs/reference/calendar-drive-hours.md).

- **The chain is computed LIVE on every read** (`ops.fn_drive_chain` from `ops.v_calendar_visit` and
  `ops.v_depot`); only the LEGS are cached (`ops.route_leg_cache`, `traffic_aware = false`, 30 days,
  the new `duration_seconds` column). A dragged, reassigned or completed visit is never served under
  old numbers. Missing legs are bought by edge fn `plan-drive-fill` (service_role only): cron
  `plan-drive-warm` at 09:15 UTC (today -7 .. +21) and the Calendar's throttled kick
  `ops.request_drive_fill`. The app reads `ops.calendar_drive_days` and nothing else.
- **A day shows a number only when every leg of every chain is known** (`bool_and` guard;
  `drive_seconds` NULL otherwise, the app renders a dash and a sentence). `pending` is the only
  condition the app polls or kicks on and it is never NULL (`2026-09-17_1850`).
- **Budget: a THIRD fail-closed bucket** (`ops.plan_routing_usage`, cap `ops.plan_routing_cap()` = 300
  attempts per ET day), never shared with the day markers' `ops.dispatch_routing_usage` (300) or the
  DUMP app's `public.dump_eta_usage` (500). First run measured 146 legs in 10.6 s, 0 failures.
- 🛑 **Cells are computed in SQL only.** The edge function upserts the four cells exactly as
  `fn_drive_missing_pairs` returned them; JS `toFixed(2)` and Postgres `round(numeric, 2)` disagree
  at `.xx5`, and a pair under a key the reader never joins on is bought on every run for ever.
- 🛑 **A yard return adds ONE leg**, not two: the trip back; the trip out replaces the direct leg.
  `legs = stops + 1 + yard_returns` is asserted by `_1835`'s VERIFY (its first draft assumed two and
  failed against real data, which is the check working).
- `calculate-driving-time` (DUMP ETA, day markers) shares the cache table but is NOT ported onto
  `_shared/google-routes.ts` and was not redeployed; that port is its own change.

### 🛑 CONTACT COMMUNICATION PREFS: THE INVOICE TICK IS A RECORD, AND THE STAR MOVES A COMPLIANCE EMAIL (2026-09-23)

The Client App's **Contacts** section (Role + Communication) shipped 2026-09-22/23. It is an app
feature, but three quarters of it is DB, and **none of it was described in this file until now** —
which is exactly the §5.5 trap: a session auditing the DERM email path would find an `authenticated`
EXECUTE grant on two functions and no explanation of who uses them.

**The storage.** `public.client_communication_prefs`, a junction table, one row per
(client, comm_type, target):

| | |
|---|---|
| `comm_type` | CHECKed to `invoice`, `quote_approval`, `service_report`, `city_report` |
| target | exactly ONE of `contact_id` / `jobber_contact_id` — `client_comm_one_target_chk` is `num_nonnulls(...) = 1` |
| `property_id` | NOT NULL **iff** `comm_type='city_report'` — `client_comm_scope_chk` makes that an identity, both directions |

⚠ **The cardinality rules are PARTIAL UNIQUE INDEXES, not triggers, and that is deliberate.**
`client_comm_one_invoice_per_client` (one invoice holder per client) and
`client_comm_one_city_report_per_property` (one city-report holder per property). A `BEFORE` trigger
doing `count(*) > 0` lets two concurrent transactions each see zero and both commit; the index
cannot. Do not "simplify" either into a trigger. The two `client_comm_no_dup_*` indexes use
**`NULLS NOT DISTINCT`**, without which a null `property_id` would let the same contact be added to
the same comm_type repeatedly.

**The write path is one RPC:** `client.save_contact_settings(p_source text, p_contact_id bigint,
p_patch jsonb)`, SECURITY DEFINER, EXECUTE to `authenticated` + `service_role` (**not `anon`**).
`p_source` picks the target column (`'ours'` → `contact_id`, `'jobber'` → `jobber_contact_id`; corrected
2026-09-24, this said `'contact'`, which the RPC refuses).
Its 13 operator-reachable refusals carry a `blocker=<code>` in DETAIL while the MESSAGE stays plain
language, per the 2026-09-14 rule below. The caller-shape refusals (`p_source`, `p_patch`,
`unsupported field(s)`, `communication must be a list`, `property_id must be a positive integer`)
are deliberately left technical — an operator cannot reach them.

**The read path:** `client.fn_derm_recipients(p_client_id, p_override_primary_email)`, SECURITY
DEFINER, **returns a `jsonb` ARRAY**. Called by `send-derm-email` and `save-client-contact`.
🛑 **Row count is NOT recipient count** — it returns one value holding N recipients, so a check that
counts rows to count recipients reads 1 no matter how many there are.

🛑 **`client.fn_derm_recipient` (SINGULAR) still exists, is granted to `authenticated`, and silently
truncates.** Its whole body is `select client.fn_derm_recipients(...) -> 0` — a back-compat shim that
returns only the FIRST recipient and drops the rest with no error. It has no live caller (both edge
functions use the plural; the two greppable mentions of the singular are comments). If you are
grepping for the recipient function, the singular is the one that will quietly give you a wrong
answer.

#### 🛑 The star is load-bearing for DERM, not for invoices — and editing an email already moves it

The tempting conclusion is backwards, so it is worth stating as a rule. **The starred (primary)
email on a Jobber client does NOT route invoices or quotes.** `Client.defaultEmails(emailType:)` is
what Jobber prefills, it is Jobber's MEMORY of the last send, and **no API mutation at any version
sets it**. Measured 2026-09-22 across all 461 non-archived Jobber clients, read-only: 386 have an
email, **all 386** already have a remembered invoice address, **0** have an email but no send memory,
and on **19** the star is a different person from where invoices actually go — the memory wins on all
19.

**What the star DOES drive:** `webhook-jobber/index.ts:282` derives our mirror contact's email from
`emails.find(e => e.primary)` and writes it to `client_contacts.email`, which is the column
`client.fn_derm_recipients` reads to choose the DERM **service report** recipient. So a star write
moves a regulator-facing compliance email.

🛑 **CORRECTION, 2026-09-23 (an earlier version of this section, commit `2793af7`, had the mechanism
wrong — if you read it before this line existed, re-read it).** That version said
`fn_derm_recipients` "reads that row", implying the star is the link. **It is not. The function never
touches the star at all.** Read the body (`pg_get_functiondef`) rather than trusting either version:

```
from public.client_communication_prefs p          -- comm_type = 'service_report'
join public.client_contacts cc on cc.id = p.contact_id      -> takes cc.email
union all ... join client_jobber_contacts jc on jc.id = p.jobber_contact_id  -> jc.email
```

It picks the ROW from the prefs table and takes the email off that row, live. Consequences that the
old wording hid:

- **An in-app email edit does not go via Jobber at all.** `save-client-contact` writes
  `client_contacts.email` directly (`index.ts:749`) once Jobber verifies, so the recipient changes
  on that write. The star → poll → mirror-row path is a **second, slower writer of the same column**,
  not the link. "Change the star to change the recipient" is the wrong mental model in both
  directions.
- **Removing a `service_report` pref row removes a recipient**, whatever the star says. The star is
  irrelevant to who is on the list; only the prefs table decides that.
- `jc.deleted_at is null` is in the Jobber-contact arm: removed in Jobber = not a recipient.
- The function drops blanks and any address containing a comma, and de-dupes on
  `lower(btrim(email))` — so two prefs rows pointing at the same address yield ONE recipient.

⚠ **Editing the email of ANY contact that holds the Service report changes the DERM service-report
recipient on save.** The Client App's Edit contact and Jobber contact dialogs say so (*"The service
report goes to this address. Save and the next one goes to the new address."*), only when the client is
DERM-active (`derm_active` from `client.fn_client_has_derm_activity`) AND that contact holds the
Service report. From 2026-09-23 it was gated on "is the client-record contact" instead, which was FALSE
on 8 DERM-active clients whose client record holds no Service report and missing on the accounting
holders; fixed 2026-09-24 (`Building Apps/Client App/docs/08-changelog.md`).
(`save-client-contact/index.ts:657` also sets `primary: true`, so the star moves too — but that is a
consequence, not the cause.) `create-client/index.ts:661` stars the address at birth, which is why
the "new client with no send memory" case does not exist.

🛑 **And do not read the pref counts as configuration.** Measured 2026-09-23: **394 of 397** clients
hold `service_report` on the client-record row itself (3 on another of our contacts, **0** on a
Jobber contact). Every client has **exactly three** pref rows — invoice, quote_approval,
service_report — 1,191 over 397 clients, **no client differs**. That uniformity is
`trg_seed_client_communication` (enabled on `public.client_contacts`) seeding all three at contact
birth. **Nobody chose it.** An earlier version of this section reported "397 of 397 hold Invoice and
Service report on the same contact" as if it were a meaningful fact about how the office works; it
is a trigger default. Do not build a rule, a warning or a gate on that tick believing it carries
intent — it carries none.


⇒ **Never ship "write the star so invoices go to the right person".** It does not work, and it fails
in the dangerous direction: silently redirecting a compliance PDF from a checkbox labelled Invoice.
The only honest fix for a wrong prefill is a human typing the right address over it once in Jobber,
which is what the Client App's drift banner now instructs. Full decision record, including the 19
clients and the preconditions if it is ever revisited:
`Building Apps/Client App/docs/2026-09-22_jobber-star-decision.md`.
⚠ Jobber's help-search **AI answer** claims the star routes sends. It is not documentation, it
contradicts the measurement, and it is probably where the belief comes from.
✅ **Settled, not provisional** (Fred, 2026-09-23: *"no we don't use batch deliver"*) — Batch Deliver
was the one path where the star would have been authoritative. Re-open ONLY if the office starts
batch-delivering, which nothing in our data would detect; it has to come from a person.

**The contract check** that guards the shipped copy is
`scripts/checks/client-app-contacts-contract.mjs` (34 strings that must be PRESENT, 16 that must be
ABSENT because they would be FALSE, plus counts). Run it after any Client App publish that touches Contacts.

**`save-client-contact` `action:'refresh'` also returns `jobber_emails`** (v23, 2026-09-24):
`{ client, star, contacts: {<ContactModel gid>: [...]}, invoice, quote }`, 🛑 **exact spellings, never
lowercased** (unlike `jobber_defaults`). The Client App's Edit dialogs predict from it where Jobber will
prefill the next invoice and quote. The model it encodes, measured live on 112-YA on 2026-09-24, every read settled by two identical reads 45 s apart, every
step restored afterwards:

| step | what we did | Jobber prefilled after |
|---|---|---|
| rewrite a remembered, non-starred address | `fred@` -> `fred+memtest@` | the STAR (`yannick@`) |
| move the star while nothing remembered survives | star -> `serena@` | `serena@`: the fallback follows the live star |
| rewrite the STAR's address (the client-record edit) | `serena@` -> `serena+memtest@` | the new address |
| add a new starred address, then delete it | | the new star, then the email Jobber starred next |
| copy the remembered address onto a Jobber contact, hide the client's copy | | still `fred@`: a contact's copy keeps it |
| rewrite that contact's copy (the Jobber-contact edit) | | the STAR |
| add a second copy of an address, or a capitals-only copy | | refused: "is already taken" |
| change only the capitals of the remembered address | | stored lowercase, prefill unchanged |

So Jobber keeps a remembered address only while the client OR one of its Jobber contacts still holds
it, and when none survives it prefills the client's starred email, whatever that is at the time.
Fleet read (463 clients, read-only): invoice and quote memory are identical on all 463; 14 clients
remember an address that exists only on a Jobber contact; all 426 remembered addresses match a held
address byte for byte; 64 clients hold their star twice (71 of 74 duplicate pairs differ only in
capital letters).
Full record: `Building Apps/Client App/docs/08-changelog.md` 2026-09-24.

### 🛑 THE AUTOMATIC CITY EMAIL: AN HOURLY CRON, IN PRODUCTION SINCE 2026-09-15 (built 2026-08-28)

**`city-email-sweep` (`7 * * * *`, active) runs every hour and sends only what is due**, so most runs
send nothing; do not read empty runs as a failure. It was scheduled weeks before go-live on purpose:
a cron that has run harmlessly for days is safer to switch on than one whose first execution is a
real send. The production switch and its state are under "PRODUCTION SINCE 2026-09-15" below.

**What it is for (rule REVERSED 2026-09-11, read this version):** the municipality gets the
blacked-out DERM manifest automatically, but ONLY after a human has sent the Job Completion Report
from Admin Review (`send-visit-photos-email`) WITHOUT the manifest on it, and the automatic email
then copies that send's with/without-photos choice. Fred, 2026-09-11: *"the automatic email
shouldn't be send without first a manual sent ... if it has the DERM Manifest when we manually send
it, then skip the automatic email to the city for that visit ... the automatic email should follow
the same selection."* Until 2026-09-11 the rule was the opposite ("it always fires, a missing
manual email never blocks it"); anything still saying that is stale.

Concretely, per (manifest, client) in `derm.v_city_email_candidates`
(`2026-09-11_2230_city_email_manual_send_gate.sql`):

| status | meaning |
|---|---|
| `suppressed_manual` | a `status=sent` `visit_photo_email_sends` row with `include_manifest = true` on a live visit of that client on that manifest: the manual report already carried the manifest, the city needs nothing more |
| `awaiting_manual_send` | no `status=sent` row without the manifest yet (`include_manifest = false`, or NULL sent before `blacked_at`, see the reconstruction note below). The blackout may be done; nothing moves until Admin Review sends |
| `waiting` / `before_go_live` / `ready` | unlocked by such a row; `manual_include_photos`, `manual_sent_at`, `manual_visit_id`, `manual_inferred` (appended columns) say which one. `due_at = greatest(blacked_at, manual_sent_at) + city_email_delay` since `2026-09-11_2310` |
| `already_sent` | a city row in `derm_email_sends`: a previous sweep, OR a person pressing **Send to city** in the DERM Tracker. Fred, 2026-09-11: *"the derm app already will send the derm manifest yes or yes so having an automatic email that will send it makes no senses."* |
| `grey_water` | every live visit of that client on that manifest is on `public.v_visit_not_for_city` (`2026-09-24_2110`). Never sent, by rule. Sits after `already_sent` / `suppressed_manual` and BEFORE `no_property` / `no_city_email` on purpose, so nobody is told a grey water pair "has no city email" and adds one. 27 pairs at apply |

🛑 **GREY WATER REPORTS NEVER GO TO THE CITY (Fred, 2026-09-24: *"No, grey water reports don't go to the
city."*).** Until `2026-09-24_2110` nothing enforced it: no city mailer tested grey water, the 30 filed grey
water visits kept stored `derm_required = TRUE` passed Admin Review's GATE 1, and it held only because no
grey water client has a city inbox. Test visit 8108 proved both city paths deliver a grey water report
(2026-09-15, rows 179 and 175). Now ONE list, **`public.v_visit_not_for_city`** (service_role only): grey
water pumping (`public.v_visit_grey_water_pumping`) with no line, on its deciding `tier` or nearer, that
requires DERM or might (`fn_line_item_requires_derm IS NOT FALSE`; fee/admin codes abstain). So a visit whose
OWN lines are grey water and grease trap still reports, an unknown line keeps it reporting (fail-safe), and
a grease trap line belonging to a sibling visit on a shared invoice does not count (7085). 65 visits at apply.
Three readers, same order: **`send-visit-photos-email`** (v37: 409 `grey_water` before GATE 0, 503
`grey_water_check_failed` if the lookup fails), **`send-derm-email`'s city arm** (v60: skipped `grey_water`
before the property checks; a listed visit sharing a pair with a reporting one is dropped from inbox, date,
FOG document and report picks), and the `grey_water` status above. Proven live: manifest 1840 / 214-MYK
returned `skipped: grey_water`, 0 sent (row 183).
⚠ **Deploy order: migration first, functions second.** Both functions refuse every city send if the view is
missing, and three logged errors park a pair at `too_many_errors` for good; a rollback redeploys the old
functions BEFORE running the baseline.
✅ **Admin Review knows it too since 2026-09-25** (`2026-09-25_0045`): `public.v_visit_city_email.not_for_city`
(last column, never NULL) and the "Send email to City" button checks it FIRST, showing the grey water sentence
without opening the dialog (live chunk `App-CDAKbMfY.js`). Before that it told the operator "no City email on
file ... Add the email on the property first", the one action that points the wrong way.
✅ **The DERM Tracker knows it too since 2026-09-25** (`2026-09-25_0100`, `c776b14`): `derm.manifest_recipients`,
`derm.manifests.city_total_count`, `derm.visits` and `derm.v_manifest_recipient_city_emails` skip listed visits,
and `derm.manifest_recipients.not_for_city` / `derm.visits.not_for_city` (appended, never NULL) drive the grey
water label in the Send to city dialog and on the visit page. A mixed pair keeps its city route and its To line
through the grease trap visit only. The server refusal stays the real guard. ⚠ When timing a view, build every
row (`sum(length(to_jsonb(x)::text))`): a bare `count(*)` over `to_jsonb` lets the planner drop the select list,
so the expressions you changed never run (the first draft of this migration reported 369 ms for a 2.1 s read).

⚠ Rows from before `include_manifest` existed (NULL) are reconstructed from timing
(`2026-09-11_2310`): `customer.work_orders.derm_manifest_url` is written only by the blackout
pipeline, so a send BEFORE `blacked_at` cannot have carried the manifest (unlocks, `manual_inferred`
= true) and one AT OR AFTER it did (suppresses).

🛑 **A Broward per-visit FDEP sheet IS the document, no blackout (`2026-09-13_0100`, Fred: "the
Broward doesn't needs blackout so they can be send anyways").** `derm.fn_fog_documents()` returns the
redacted pages of the shared Miami-Dade sheet or, when there are none, the FDEP 62-705.300(3)
per-visit sheet (one originator per page, nothing to redact). Proven before the guards were touched:
the Service Report for visit 5973 / manifest 1911 renders that sheet as "A - FOG eManifest" beside
the receipt (fp.unclogme.app/028-hum/visit/qEe9jhkgIj/report, 772x1024, loaded), and the pdf-service
prints that page. So: `derm.v_city_email_candidates` `docs` = redacted pages per (manifest, client)
OR, when the pair has none, its per-visit sheets with `blacked_at = uploaded_at` (12 pairs entered the
view: 4 `awaiting_manual_send`, 8 `no_city_email`; column name kept, read it as "the FOG document was
ready at"); `public.v_derm_manifest_email_readiness.send_blocker` is `no_fog_document` (was
`not_blacked_out`; `has_fog_document` appended, `is_blacked_out` unchanged); `send-derm-email` calls
`fn_fog_documents` per visit of the client in BOTH loops (reasons `no_fog_document` /
`fog_lookup_failed`, formerly `no_redacted_sheet` / `redaction_lookup_failed`) and the city loop no
longer demands `derm_address_url` (`missing_attachments` is gone: the city gets the report, and an
FDEP-only manifest has no shared address sheet by construction). Verified live: FDEP pair 1909/301
sends on both paths, 1938/340 (no document) is refused `no_fog_document`, redacted 1683/34 still
sends. A regeneration of a per-visit sheet is an UPDATE of `uploaded_at` too, so the regeneration
caveat below applies to it as well. The Admin Review path needed nothing: `report_has_manifest`
already read the same function.

**All three gates (already_sent, suppressed_manual, the manual unlock) count TEST rows while
`city_email_live_sends <> 'true'`** and only real rows once it is live; that is what makes the whole
thing rehearsable, and it is also why 40 August test pairs read `already_sent` today and will not
at go-live.

`derm.v_city_email_queue` carries `manual_include_photos` and `fn_request_city_email_sweep` passes it
as `include_photos` per recipient; `send-derm-email` reads it per recipient (`Rec.include_photos`,
falling back to the body-level flag) and logs it on the row. **Test rows count for both gates while
`city_email_live_sends <> 'true'`**, so the pipeline is testable end to end; once live, only
`is_test = false` manual sends count. Measured at apply of `_2230`: 118 of the 121 backlog pairs read
`awaiting_manual_send`, 3 `suppressed_manual`, 1 unlocked (manifest 1764 / client 34, V-6236). After
`_2310` the TEST-MODE reading is 81 awaiting / 58 already_sent / 6 suppressed, because August test
sends now count; the LIVE reading (only real rows) is still the 118.
Smoke-tested the same night: the sweep sent 1764 WITH photos (row 136, `include_photos=true`) and a
direct call with `include_photos:false` sent it WITHOUT (row 137), both to fred@ayache.com; the
two PDFs were 1.3 MB and 1009 KB.

⚠ Fred's timing rule, verbatim: *"have the automatic email to be send 15 min after the admin review
app email button"*. That is why `due_at` counts from the manual send when the blackout is older
(`_2310`); the 24 hours is the production value of `city_email_delay`, the 15 minutes was the test.
⚠ The sweep runs at :07, so "N after the send" is really "the first :07 after N after the send".

**Rehearsed end to end 2026-09-11 23:00 ET** (cron at `* * * * *`, `city_email_delay` first 4d04h so
one pair was due in 15 minutes, then `3 minutes`; `city_email_start_from` 2026-08-01; everything
restored after, see below): the sweep sent 1683/34 automatically WITH photos one minute after the
queue opened (row 138); a **Send to city** from the DERM Tracker on 1715/366 (row 139, actor Fred)
flipped that pair to `already_sent` 13 minutes before its due time and the sweep never sent it,
across 17 one-minute runs (22:57 to 23:13); an Admin Review send on V-6736 whose report carried the manifest (row 103)
made 1365/336 `suppressed_manual` and it never fired either. The WITHOUT-photos copy was proven on
row 137 (same code path, `include_photos:false` per recipient). ⚠ A fresh "send now, automatic in
3 minutes" could not be produced on live data: every blacked-out visit that Admin Review will send
already carries the manifest (it is published at blackout), so a fresh send suppresses rather than
unlocks; the only unlock-after-blackout cases are the three visits with no work order, which the
app refuses as not DERM-required. The `greatest()` timer branch is covered by a rolled-back probe
in the migration instead.

🛑 **COUPLING AT ANY FLIP OF THE GATE:** while `city_email_live_sends` is `true`, only `is_test = false`
Admin Review sends unlock a pair. `send-visit-photos-email` hardcoded `IS_TEST = true` until v35
(2026-09-15); if a test flag is ever reintroduced there, it must flip in the same change as the gate,
or no automatic email fires. Step 2b below.

**Reviewed 2026-09-12 00:45 to 01:30 ET** (100-agent adversarial pass: 6 readers, 3 refuters per
finding, two independent 18-case rolled-back smoke suites, both green, config and cron intact).
Fixed the same night (`2026-09-12_0040_city_email_live_switch_case_and_go_live_cutoff.sql`,
`481c64e`):
- the view read `city_email_live_sends` case-sensitively while the mailer lower-cases it; now
  `lower(btrim(value)) = 'true'` in both (a hand-typed `True` would have made the mailer live while
  the view still counted test rows).
- `before_go_live` tested `blacked_at <= start_from` while `due_at` counts from
  `greatest(blacked_at, manual_sent_at)`; a pre-go-live blackout unlocked by a post-go-live send went
  waiting for 24h and then before_go_live forever. Now both use the same `greatest()`: the backlog
  is admitted only by a deliberate manual send after go-live plus the delay, never by the flip alone.
- `send-derm-email` logs `derm_email_sends.include_photos` NULL on skipped, error and
  `attachment:manifest_images` rows (nothing with photos was delivered), true/false only on a
  delivered report; and its `body` type now declares `include_photos` and `preview`.
- `send-visit-photos-email` logs `include_manifest` NULL (not false) when the `customer.work_orders`
  lookup errors, because since 2026-09-11 a logged FALSE is the value that UNLOCKS the automatic email.

Known and left as is (all low, all recorded in `Building Apps/Admin Review/docs/11-city-email.md`):
a recipient listed twice with different `include_photos` keeps the first (the sweep never does this);
a pair skipped for a deterministic reason (`no_fog_document`, formerly `missing_attachments` / `no_redacted_sheet`) is retried once
per `city_email_retry_after` without bound, because only `status=error` rows count toward
`too_many_errors`; `blacked_at` is the LATEST regeneration of the redacted doc, so a regeneration
restarts the clock (already_sent still blocks a second send); the client loop of `send-derm-email`
has not executed since `a3ea6a1` (its only change is a no-op for existing callers).

Two more from the 2026-09-12 06:45 refutation pass on the 5-minute test mode (3 agents, 2 claims
refuted), both real, neither fixed yet:
- 🛑 **Never schedule the sweep more often than every 3 minutes.** `fn_request_city_email_sweep`
  writes no lease before `net.http_post`, and `send-derm-email` inserts the `derm_email_sends` row
  only AFTER Resend accepts (`index.ts:1050`), after a render that may take 65 s
  (`PDF_TIMEOUT_MS`) inside a 120 s `RENDER_DEADLINE_MS`. A pair whose row is not committed by the
  next tick reads `ready` again and is posted, rendered and sent a second time. Measured fast path
  5.5 to 8.8 s per single-recipient batch (rows 138, 139, 165, 166), so a per-minute cron worked
  by luck; a batch of 2+ with one slow render, or one 504 render (rows 125 to 128 on 2026-09-02
  had exactly that shape), duplicates the whole batch. The hourly production cadence cannot hit
  it. Same defect, other face: a worker kill after Resend accepts but before the insert leaves the
  pair `ready`, so it is re-sent once per tick until an invocation completes. Cheap closure, not
  built: insert a `requested` row inside the sweep before the POST so `recently_attempted` fires.
- ⚠ **A regeneration re-admits old pairs, and can flip a `suppressed_manual` pair to `ready`.**
  `redact-manifest-sheet` upserts on `(manifest_id, effective_page)` and UPDATES `generated_at`
  on the existing row, so `blacked_at` (the MAX) moves forward on any band edit, re-stamp or
  image replacement. Two consequences, both shown with rolled-back probes: (a) a pair whose
  unlocking send is BEFORE `start_from` becomes ready 5 minutes after a regeneration AFTER it,
  because the cutoff tests `greatest(blacked_at, manual_sent_at)`; (b) the NULL
  `include_manifest` reconstruction compares `sent_at` with the CURRENT `blacked_at`, so a
  regeneration re-classifies an August NULL row from "carried the manifest" to "did not", and the
  pair unlocks with that row's photo choice. Today: `fn_blackout_targets` returns 0 rows, and the
  two pairs that would fire on a regeneration of their folders are 1726/143 and 1728/525. Neither
  `derm.redacted_manifest_docs` nor the regeneration is audited, so the only trace would be the
  send row. Fix direction when it is taken up: pin the reconstruction and the cutoff to the FIRST
  blackout, which needs a timestamp the ledger does not keep today.

🛑 **Nothing rejects an internal or test address in `properties.city_emails`**, so the live sweep
mails it as if it were a municipality. Three properties held one (42, 973, 363) and were cleared at
go-live; run cutover step 0 before any future flip of the gate.

⚠ What the pre-go-live rehearsal could NOT prove (the critic's list, kept honest): the live branch of the gates
had only run against rolled-back synthetic rows, because `IS_TEST` was still hardcoded and there were
0 real Admin Review rows; the sweep had never delivered to a resolved `properties.city_emails`
address; and the queue has never forwarded `manual_include_photos = false` (row 137 was a direct
call). The first natural case after go-live (a report sent before its blackout, then the blackout)
is the first real proof, and the view makes it visible: watch that pair go waiting -> ready ->
already_sent on the :07 sweep.

⚠ `include_manifest` (and `public.v_visit_report_manifest.report_has_manifest`) means the DERM
manifest ONLY since 2026-09-11: `customer.work_orders.derm_manifest_url`, never `wwtp_receipt_url`.
A receipt-only report (12 live visits) shows the "will be sent separately" note and does not
suppress; it does unlock.

🟢 **PRODUCTION SINCE 2026-09-15 09:07:34 ET** (Fred: *"i think is ready ... So make it on production
now"*). Migration `2026-09-15_0907_city_email_go_live.sql` (one transaction, VERIFY inside it): delay
back to 24 hours, gate open, test recipient cleared, sweep hourly at :07, `city_email_start_from` =
`2026-09-15 13:07:34.336825+00`, and five properties that held an internal or test-client city email
cleared (42, 973, 363, 162, 1057; backup in `backups/`). At commit: queue 0, ready 0, waiting 0,
awaiting_manual_send 118, already_sent 16. The 2026-09-12 test mode (5 minutes, `*/3`) is history.
🛑 **`t7_restore.sql` from the 2026-09-12 session must never be run now**: it sets `start_from` to
`infinity`, which is the OFF switch. Same hour: `send-visit-photos-email` v35 (IS_TEST retired, To
resolved server-side from the visit's property, compliance BCC), `2026-09-15_0925_city_email_to_lines`
(the dialogs' To lines), and both Lovable dialogs republished without their test-mode boxes.
**Everything is `public.app_config`, which is audited.** Values read 2026-09-15 09:07 ET (production):

| key | value | what it does |
|---|---|---|
| `city_email_start_from` | **`2026-09-15 13:07:34.336825+00`** (was `infinity` = OFF until go-live) | **the on/off switch AND the backlog cutoff in one value**, so they cannot disagree. It gates `GREATEST(blacked_at, manual_sent_at)`, so nothing before the go-live instant is ever swept unless a REAL manual send after it unlocks the pair. A missing key reads as `infinity`, so deleting the row fails closed; setting it back to `infinity` switches production OFF. |
| `city_email_delay` | `24 hours` | data, not a literal, so a test can shorten it. Falls back to 24h when the key is missing or empty, **never to zero**. ⚠ An **unparseable** value does NOT fall back, it RAISES (see below) |
| `city_email_retry_after` | `20 hours` | stops a re-send loop. Falls back to 20h when missing or empty, never to zero. Same raise-on-unparseable behaviour |
| `city_email_batch_limit` | `5` | cap per run; the sender renders a PDF per manifest |
| `city_email_live_sends` | **`true`** (since 2026-09-15) | `false` forces every city send to the test recipient, `is_test=true`; `true` resolves the property inboxes, BCCs the compliance archive, and makes only `is_test=false` rows count as the unlocking manual send |
| `client_email_live_sends` | **`true`** (measured 2026-09-03) | the same gate on the CLIENT-facing send. 🛑 **OPEN**, so a client send reaches the real customer unless a `test_recipient` is supplied |
| `city_email_test_recipient` | **a staff address** (since 2026-09-22 10:36 ET) | read by `send-derm-email` ONLY while a live flag is not `true`: it is where a gated send is forced, and the mailer refuses (503 `city_gate_misconfigured`) when it is unusable, so a staff address here arms that fail-closed path. 🛑 **Until `2026-09-24_2110` the sweep copied this key into EVERY request whatever the gate said**, and the mailer honours a `test_recipient` in the body, so from 2026-09-22 10:36 to 2026-09-24 ~21:40 ET the next automatic city email would have gone here as a test, never counted as sent, and been retried every 20 hours (nothing was due in that window: 0 ready, 0 waiting). The sweep no longer forwards it at all. Do not re-add a forward: SQL `btrim` and JS `trim` disagree on a tab or newline, so gating it on the live flag in SQL brings the redirect back. |

🛑 **AN UNPARSEABLE INTERVAL RAISES, IT DOES NOT FALL BACK.** The `::interval` cast sits
INSIDE the `coalesce` argument in both `fn_city_email_delay()` and `fn_city_email_retry_after()`,
so `coalesce((select 'banana'::interval), interval '24 hours')` raises `22007` rather than
returning 24 hours. Probed with a positive control (`'3 minutes'` returns `00:03:00`). The blast
radius is the whole sweep: `derm.v_city_email_candidates` reads both functions, so a typo in
either key takes the view and every consumer down. Still fail-closed (nothing sends), but it
fails LOUDLY, and "falls back" would tell a reader a typo is harmless.

✅ **GO-LIVE SHIPPED 2026-09-15 as `2026-09-15_0907_city_email_go_live.sql`, in exactly this order and in one transaction.** The reasoning stays as the standing rule for any future flip (a rehearsal that switches it off and on again must follow the same order). 🛑 **GO-LIVE IS FOUR STEPS IN THIS ORDER, NOT ONE STATEMENT.** The old single-statement version
(set `city_email_start_from` alone) predated both the send gate (`425f32a`) and
`city_email_test_recipient` being populated, and running it alone produces a silent failure that
looks like success.

**Why the single statement is not enough** (⚠ historical since `2026-09-24_2110`: the sweep no longer copies
the key, so a staff address left in it no longer redirects anything while live; the table row above has the
current behaviour). `fn_request_city_email_sweep` copied
`city_email_test_recipient` into the request body **unconditionally**, and `send-derm-email` only
FORCES that value when the gate is off - it never CLEARS it when the gate is on. So with the
recipient still set to `fred@ayache.com`:

| | what happens |
|---|---|
| `toList` | `[fred@ayache.com]`, **not the municipality** |
| `isTest` | `true` (`isTest = !!testRecipient`) |
| `CITY_BCC` | dropped, because the compliance archive copy is `...(!testRecipient ? [CITY_BCC] : [])` |
| `already_sent` | never satisfied - it filters `is_test = false` |

⇒ Every automatic email goes to Fred, is logged as a test, the city receives nothing, and the
manifests sit in `recently_attempted` for 20h and are retried. **A daily loop that never drains and
never files.**

```sql
-- 0. FIRST, data: no test address may be sitting in properties.city_emails, or the sweep
--    mails it as a real municipality. (Property 42, 009-CN, held fred@ayache.com until 2026-09-15.)
select c.client_code, p.id, p.city_emails
  from public.properties p join public.clients c on c.id = p.client_id
 where p.deleted_at is null and p.city_emails && array['fred@ayache.com','test@example.com'];

-- 1. open the gate BEFORE clearing the recipient
update public.app_config set value = 'true' where key = 'city_email_live_sends';

-- 2. now clear it. Doing this FIRST returns 503 city_gate_misconfigured on every DERM email,
--    city and client, because TEST_RECIPIENT_RE.test('') is false while the gate is closed.
update public.app_config set value = ''     where key = 'city_email_test_recipient';

-- 2b. (2026-09-11) flip IS_TEST in send-visit-photos-email and deploy it, or no manual send will
--     ever count as the unlocking send once the gate is live (test rows stop counting). Same
--     change, same hour. Its own cutover checklist is in Admin Review docs/11-city-email.md.

-- 3. LAST. This is the switch that actually admits manifests, so nothing moves until it lands.
update public.app_config set value = now()::text where key = 'city_email_start_from';
```

**Restore checklist after ANY rehearsal** (each of these was changed on 2026-09-11 and put back). ⚠ Since 2026-09-15 the first line below (`infinity`) is the PRODUCTION OFF SWITCH, not a restore: after a rehearsal in production, put `start_from` back to the go-live instant (or a later one), never to `infinity`, unless you mean to stop the feature:

```sql
update public.app_config set value = 'infinity' where key = 'city_email_start_from';
update public.app_config set value = '24 hours' where key = 'city_email_delay';
select cron.alter_job((select jobid from cron.job where jobname = 'city-email-sweep'), schedule := '7 * * * *');
select key, value from public.app_config where key like 'city_email%';   -- read it back (updated_at is NOT bumped by these updates, do not use it as proof)
select schedule from cron.job where jobname = 'city-email-sweep';         -- must be 7 * * * *
```

**Verify on the first sweep** (it runs at :07): a real send writes `is_test = false` with a
municipal address. If the new rows say `is_test = true`, step 2 did not take.

```sql
select recipient_type, is_test, recipient_email, sent_at at time zone 'America/New_York'
  from public.derm_email_sends where sent_at > now() - interval '2 hours' order by id desc;
```

⚠ `client_email_live_sends` is a SEPARATE switch on the manual "Send DERM to clients" button and
has nothing to do with this go-live. It was restored to `true` at some point before 2026-09-03, so
it needs no action at a city-gate flip.

🟢 **BOTH GATES ARE OPEN SINCE 2026-09-15** (client since before 2026-09-03). The paragraph below describes the SHUT states and is kept because either gate can be shut again. Historical heading: 🛑 **THE CITY GATE IS OFF FOR TESTING AND MUST BE RESTORED. THE CLIENT GATE IS ALREADY OPEN.**
Nothing expires either and nothing alerts on them, which is why this paragraph went stale: it said
BOTH were off until 2026-09-03, when `client_email_live_sends` was measured at `true`.
⚠ The description that follows is what a SHUT client gate does, and it is kept because the gate can
be shut again: while `client_email_live_sends` is `false` the DERM Tracker's client send reports
success, writes a `derm_email_sends` row, and **no customer receives anything**. Measured
2026-08-29: that path has 37 real sends to 23 distinct customer addresses historically (23 stored
strings, 22 actual mailboxes: one differs only in casing), so it is a live mailing path. ⚠ Since the
DERM Tracker demo-mode change (`7c859bb`, 2026-09-01) the city dialog no longer shows a "temporarily
disabled" banner — its buttons are ENABLED and it showed a **"Test mode. This goes only to the address
below, never to the city."** banner until 2026-09-15, when the banner was removed and the dialog
opens in real mode with a read-only To line (`derm.v_manifest_recipient_city_emails`). **Neither dialog
shows the gate state**, so `app_config` remains the only way to know it.

🛑 **READ `derm.v_city_email_candidates.status`, NOT THE QUEUE.** `derm.v_city_email_queue` only ever
shows `ready`; the candidates view names why every other row is not, and **never filters a row away**.
Dated census 2026-08-29 (an observation, not an invariant): `no_city_email` 513, `before_go_live` 108,
`already_sent` 16, `no_property` 12, `recently_attempted` 5, `waiting` 3. Re-measured 2026-09-11 after the manual-send gate: `no_city_email` 560,
`awaiting_manual_send` 118, `already_sent` 16, `no_property` 12, `suppressed_manual` 3, `before_go_live` 1. **`no_city_email` dominating
is the normal shape of this system**, not a gap to go fix.

🛑 **`recently_attempted` EXISTS BECAUSE "already sent" IS BLIND DURING TESTING, AND THE DEFECT WAS
FOUND BY RUNNING THE THING, NOT BY READING IT.** The `sent` CTE filters `coalesce(is_test,false) =
false`, and the gate forces every gated send to `is_test=true`, so a gated send never satisfies the
only guard that would have stopped it. With the delay shortened for a test, one sweep sent 4 and the
queue still read `ready: 4`; it would have re-sent them every minute. The `is_test` filter is CORRECT
and stays (a test send must never suppress a real regulator submission), so the guard is a separate
question: `recently_attempted` asks *"did we just try?"*, not *"has the city got it?"*, and is
therefore deliberately unfiltered on status and `is_test`. In production the same guard closes the
window where two sweeps overlap, and the cost of losing that race is a duplicate filing to a
regulator.

⚠ **The sweep makes no HTTP call when nothing is due.** That early return is what makes hourly cheap
(measured **1.5 seconds** of DB time per day over 29 runs: avg 63 ms, 0 failures) and is why it reads the queue itself rather than letting the
edge function do it.

⚠ **It does not dequeue.** `derm_email_sends` is the record, and the `already_sent` gate excludes a
row on the next pass, so a crash mid-batch loses nothing.

**Objects, all shipped 2026-08-28:** `derm.v_city_email_candidates`, `derm.v_city_email_queue`,
`public.v_visit_city_email_status`, `public.v_visit_report_manifest`, `public.fn_city_email_delay()`,
`public.fn_city_email_retry_after()`, `public.fn_request_city_email_sweep()`, and the columns
`visit_photo_email_sends.include_manifest` plus `cc_emails` / `bcc_emails` on **both** send-log
tables. Migrations AND edge-function commits (⚠ four of these ship no SQL at all - `aef1995`, `8d6112a`,
`79f24c7`, `425f32a` are function changes, so do not go looking for a `docs/migrations/*` file for
them): `c725010` `aef1995` `8d6112a` `281125e` `79f24c7` `8536984` `b04a55d` `61ed947` `214da62`
`425f32a`.

🛑 **`send-derm-email` HAD NO AUTH GATE AT ALL UNTIL `79f24c7`.** Three individually unremarkable
conditions: the anon key is public by design and got past the door, nothing then asked who was
calling, and `test_recipient` accepted any string containing `@` **and replaces the real city
recipients**. One request could have had any manifest's compliance documents mailed anywhere. It now
accepts exactly `service_role` and a real signed-in user, and `test_recipient` is pinned to the staff
domains with a module-load self-test. **An unrecognised `test_recipient` is REFUSED (400), never
ignored** - ignoring it falls through to the real municipal recipients.
⚠ **The gate sits AFTER the OPTIONS reply.** A browser preflight carries no Authorization header, so
gating before it breaks every in-app call with an opaque CORS failure.

🛑 **The city inbox is the one on THE PROPERTY THE VISIT WAS SET AT** (Fred, 2026-09-12: *"checked
which property the visit was set so it selects the correct email"*). Every path now resolves
client -> the manifest's visit(s) for that client -> `visits.property_id` -> `properties.city_emails`:
the automatic sweep (`derm.v_city_email_candidates`, which passes `recipients[].property_id`), Admin
Review (`public.v_visit_city_email`), and since `2026-09-12_2015` the DERM app too. Before that
date `send-derm-email` WITHOUT a `property_id` unioned `city_emails` across every property of the
client, and `derm.manifests.city_total_count`, `derm.manifest_recipients.has_city_email` and
`derm.visits.has_city_email` tested ANY property of the client, so the DERM app's manual button
could mail one location's manifest to two FOG programs while the sweep mailed the right one. Measured
before the fix: 0 clients hold two different inboxes yet, 2 of 733 pairs differed (1650/499, 1633/499:
a visit on the billing duplicate, a visit with no property), and 52 visits read `has_city_email =
false` only because no manifest was linked (visit 6563, 001-VIN, was the report). Now: a caller may
still pass `property_id` (the sweep does); without it the function resolves the visits' properties
and skips `no_property` when none of this client's visits on the manifest names one, the same word
the sweep view uses. The narrowing is an **intersection, never a redirect**: `client_id` stays on the
query, so a property belonging to another client matches zero rows and the send is skipped rather
than mailing a stranger's inbox. ⚠ Still client-wide and display-only: `derm.visits.address` is the
client's PRIMARY property, not the visit's (left as is, noted in DERM Tracker docs/06). ⚠ In test mode
(`city_email_live_sends = false`) the function mails the test recipient even when the resolved
property carries no inbox (`toList = testRecipient ? [testRecipient] : cityEmails`), so a test send
cannot prove `no_city_email`; the DERM app never offers the button in that case and the sweep never
queues it. The comment in `index.ts` that says "G10 below requires the resolved visit's property"
describes a guard that no longer exists in the code (measured 2026-09-12: `inboxPropIds` is built and
never read).

App-facing rules, the test recipe and the go-live checklist live in
[`Building Apps/Admin Review/docs/11-city-email.md`](../Building%20Apps/Admin%20Review/docs/11-city-email.md);
a step-by-step demo script is in `16-city-email-video-guide.md` beside it.

---

### 🛑 CLIENT INTAKE SYSTEM: THE PHOTO KIND IS `property_intake`, NEVER `property` (2026-09-22)

**The whole flow, end to end (apps, endpoint, DB, tests, open decisions): `Building Apps/docs/client-intake-flow.md`.**
Read it before changing any part of the flow; the DB rules below and in the reference doc stay the detail.

The site-visit intake shipped its back half on 2026-09-22/23: `public.property_intakes` (immutable raw
submission, per PROPERTY), `property_intake_accepts` (who accepted what, old and new),
`client.v_property_intake` (Nothing / Incomplete / Complete), `client.schedule_property_intake` /
`get_intake_compare` / `accept_intake_answers` (three arguments and page approvers only since 2026-09-28), `public.fn_intake_form_current()` (the question tree),
`properties.site_map` (GT pin, truck pin, arrows), and the anonymous edge fn `intake-submit`.

**Full reference, read it before touching any of them:**
[`docs/reference/client-intake-system.md`](docs/reference/client-intake-system.md).

Nine things that will bite someone who does not know them:

1. **The photo kind is `property_intake` and must never be `property`.**
   `customer.client_access_photos` selects `photo_links` where `entity_type IN ('client','property')`
   and returns `caption` verbatim, through `customer.get_client_portal`, which `anon` can EXECUTE on a
   guessable client code. Widening that CHECK to `property` publishes intake photos and raw collector
   captions to a public feed. See also
   [`reference_widening_a_check_can_switch_on_a_dormant_exposed_view`] in memory.
2. **`accept_intake_answers` CALLS `client.update_property_operational` and
   `update_property_capacity`.** Change either signature or allowlist and the intake breaks. Since 2026-09-28 (`2026-09-28_1015_intake_accept_from_planner`) its only caller is the Picture Planner's Property record tab; it takes `p_expected` (refuses a stale screen) and refuses a login that is not a page approver.
3. **Intake question keys are append-only.** They are shared by the form snapshot, the requested set,
   the answers, the photo `role` and the accept map. A changed meaning gets a new key.
4. **The intake token must never be copied into a path, a caption or any column staff can read.** It is
   the collector's capability, and a stolen one can block the real collector permanently because the
   raw submission is immutable. `public.photos.storage_path` is readable by every staff session (three
   authenticated SELECT policies with `qual true`, plus the unfiltered `client.photos` view), which is
   why `intake-submit` v7 names the photo folder by INTAKE ID. The first draft of the forms-viewer
   migration assumed staff could not read tokens because they hold no grant on `property_intakes`; an
   adversarial review found the copy in `storage_path` before it shipped (2026-09-23). A second round
   then found it in **`audit.logs`**, which copies whole rows and which `authenticated` can SELECT, so
   `property_intakes.token` is now in `audit.redacted_columns`. A secret is as exposed as the
   least-protected column that copies it: ask where it gets copied, not who can read its table.
5. **Completeness is ONE rule: `public.fn_intake_missing`. Call it, never re-implement it.** A requested
   question counts only if the collector was shown it (`public.fn_intake_applicable`: every `show_if`
   in its chain matched). Until 2026-09-23 a follow-up hidden by its parent's answer counted as
   missing, so a correctly completed form read Incomplete forever. The three intake views/functions
   and `intake-submit` all call it; the edge function used to carry its own copy. Since 2026-09-24 it
   counts only REQUIRED questions (`public.fn_intake_required` = shown AND not `"optional": true`), so
   an optional question never blocks Complete.
6. **The `show_if` grammar lives in THREE places: `public.fn_intake_applicable`, `visible()` in
   `intake-submit/form-page.ts`, and the Client App's Schedule dialog.** `key=value`, `key=` (parent
   left blank), `key>N` (parent is a number above N); the operator is the first `=` or `>`, both sides
   trimmed. Change the reader first, then the writer, and run
   `node scripts/checks/intake-showif-mirror.mjs`, which compares all three against the live tree and
   the LIVE Client App bundle. Uploads are bounded by a ledger (`public.property_intake_uploads`, 60
   slots per intake, ever), and `yannick_readonly` reads `property_intakes` by a column grant that
   leaves out `token`: never grant it table-level SELECT again. (Since 2026-10-05 that login is
   NOLOGIN, NOBYPASSRLS, password removed, because its password was published in this repo:
   `docs/migrations/2026-10-05_1425_yannick_readonly_login_off.sql`. Its grants are kept, inert.) Since the fourth review (0311): every
   trim is `public.fn_intake_trim` (the JS `trim()` set) and the rule can no longer raise;
   `schedule_property_intake` refuses a follow-up whose parent was not requested (22023, DETAIL
   `blocker=followups_only` naming the keys, since 0715; before that it was pruned and reported in `dropped`,
   which is now always []); the
   gallons are optional (measurements are the alternative) and grease-trap photos / gallons / capacity
   photos need `systems_count > 0`; one live `photo_links` row per intake photo; and intake-submit v10
   takes a photos answer from what is actually attached, never from the client.
7. **Driver pages (2026-09-25, `2026-09-25_1330_property_pages.sql`, edge fn `driver-page`): read rule 18 of the
   reference before touching them.** Append-only versions, a second person approves (Fred alone may approve his own: `app_config.page_self_approvers`, 2026-09-27), a 22-character driver link
   (redacted from `audit.logs`). 🛑 A page photo is served only from the bucket its LINK KIND names and only if the
   object exists there: `photos.storage_path` is staff-writable and a `../` path otherwise reached another bucket
   (an unredacted DERM sheet, found before apply). 🛑 `public.fn_page_blocker` is the ONE answer to "will this link
   open"; every surface calls it. 🛑 The three tables are revoked by name from `yannick_readonly` as well.
   🛑 **Since 2026-09-27 the site map is part of the page DRAFT** (Fred: "Make it draft-only"): submit freezes the
   draft's `content.site_map` (an object without `rev`), approve copies it to `properties.site_map` (rev + 1, never
   NULL), and `client.update_property_site_map` is revoked from staff. Staff screens name people through
   `public.fn_page_staff_name` (name, else login email); `client.get_property_activity` is the intake-to-page history (and, since 2026-09-28, of every accept into the property record).
   Since 2026-09-28 `client.get_page_versions` (`2026-09-28_1122_page_versions_read`, read only, staff JWT) lists every version of a page,
   newest first, for the builder's Activity modal; Live is the highest approved version, and a version has no link to
   the forms it came from. Migrations `2026-09-27_0652`, `_0733` and `2026-09-28_1122_page_versions_read`; REF rule 18.
   Since `2026-09-28_1816_site_file_wording` (2026-09-28) the activity sentences, Get a new link's refusal and `fn_page_blocker`'s
   INACTIVE sentence say "site file", and since 2026-09-28 every screen calls the page the Site file (Picture Planner
   rule 21). The internal names (`/driver`, `driver-page`, `fn_driver_page`, `rotate_driver_link`, the `driver_link_*` kinds) keep "driver".
   Since `2026-09-29_1411_page_restore` (2026-09-29) a Replaced version can be restored as a NEW version: `property_pages.restored_from_version`
   (CHECK, FK), `submit_property_page(..., p_restored_from_version)` refuses anything but a Replaced version
   (`blocker=not_restorable`), `get_page_versions` returns it and `source`, `get_page_builder.referenced` lists every
   version's photos; REF rule 18, Picture Planner rule 22.
   Since `2026-10-21_2030_planner_reject_version` a waiting version can be REJECTED with a reason (`client.reject_property_page`,
   the same people as approve, own version allowed; four reject columns, the trigger allows that one more UPDATE, a rejected
   version is never approved), and since `2026-10-22_0005_planner_pending_after_live` every version above the live one waits
   and can be approved or rejected, not only the newest (Fred, Trello 1Mej1zDX); REF rule 18.
   Since `2026-09-29_2126_page_photo_collector_comment` `public.fn_page_photo_ids` passes the collector's photo comment
   (builder only, never the Site file), since `2026-09-29_2133_page_pin_far_warning` `submit_property_page` no longer
   refuses a far pin (the builder warns), and since `2026-09-30_2027_page_sections_lift_station_water_tank` a page photo
   may sit in `lift_station` or `water_tank` (PP rules 13, 17, 25).
8. **Share form (2026-09-25, `2026-09-25_1600_intake_link_share.sql`): `client.get_intake_link` is the ONE sanctioned
   re-display of a collector link** (rule 19 of the reference). Awaiting intakes only, staff JWT only, every reveal logged in
   `public.property_intake_link_reveals` (no token, no URL, no app role reads it). The link is
   `https://planner.unclogme.app/intake#code=<token>`: `/intake` is a Picture Planner route that 308s to `/intake.html`;
   🛑 it must never serve the form itself (Lovable injects its tracker into worker-served HTML). A mis-shared link has a
   Cancel from the Planner's `/forms` card: `client.cancel_intake` (staff JWT only, awaiting forms only; a submit landing
   after a cancel is refused by trigger `property_intakes_no_submit_after_cancel`; reference rule 20, `2026-09-25_1705`).
   `public.fn_intake_link_url` is the one SQL builder of the collector link; `schedule_property_intake` returns it as `url`.
   Since `2026-09-30_0951_intake_link_on_form_page` (2026-09-30) `client.get_intake_link` is also called ONCE per view of a WAITING form on the
   Planner's `/forms/$id` (the Collector link, PP rule 23), so a reveal row means "this login was shown this link", from Share form or that
   page, and no longer counts Share clicks; only the two comments changed (body, RLS and grants asserted unchanged).
9. **Schedule with an assignee (2026-09-29, rule 22 of the reference).** The Client App's Schedule intake makes a Jobber
   and Calendar task through `save-calendar-task` (new keys `app` and `intake_id`; the preflight echoes the requested
   headers; an unclear Jobber reply to a create is `jobber_unknown`, maybe created) and links it in
   `property_intakes.calendar_task_id`; `intake-submit` returns `assignee_name` (one assignee only) and enforces
   `max_photos`. 🛑 The question list is version 3 since 22:34 ET 2026-09-30 (`2026-09-30_2234_intake_form_v3`: `photo_note_required`, the section `lift_station_photos`, the water tank capacity photos; `intake-submit` v22 refuses an unexplained photo on such a form and has the `remove` op; reference rules 16, 17, 22), and since version 2 **Gallons is TEXT under the same key**:
   `public.fn_intake_whole_gallons` is the one reading and `get_intake_compare` answers `not_savable` for prose. Never
   move that key.
   ✅ **Since 2026-10-13 the task closes itself** (`2026-10-13_1235_intake_task_close`, edge fn `intake-task-sync`, cron
   `intake-task-sync` every 5 minutes; Fred: cancel = "Delete", any submit = tick it done). `public.v_intake_task_actions`
   is the ONE list (submitted -> complete, cancelled -> delete; OPEN tasks only); the sweeper writes Jobber first, reads it
   back, then records through `ops.fn_record_calendar_task` (`completed_source = 'intake'`, new CHECK value) or
   `ops.fn_delete_calendar_task`, audit label `intake-task-sync`. 🛑 `public.intake_task_closures.done_at` makes it act
   ONCE per form: a task a person reopens stays reopened; do not drop that check. A cancelled form whose task was already
   ticked is left alone. Since `2026-10-13_1250` a never-submitted form whose link EXPIRED is deleted like a cancel, and
   links last **30 days** (`expires_at` default; was 60; Fred: "make it 30 days instead of 60"). Watched by
   `log_jobber_sync_health` (source `intake_task_sync`, 25 minutes). It reuses the verified Jobber helpers re-exported
   from `_shared/day-marker-task.ts`.
10. **The grease trap's model or measurements, and the AI lookup of its gallons (2026-10-22, rule 23 of the reference,
   Trello 6t3RDVkE).** Question list **version 5** since 13:06 ET (`2026-10-22_1306_intake_form_v5`): "How can you give us
   its size?" (Model on the plate / Measurements) shows the NEW `grease_trap.model` box or the measurements box. Edge fn
   `intake-size-lookup` (claude-opus-5-5 with web search; for measurements it reads the numbers and works out L x W x D /
   231 itself) writes `public.grease_trap_size_lookups`, one row per text, on submit (trigger) and hourly (cron).
   🛑 `public.fn_intake_gallons_offer` is the ONE rule: the collector's own whole Gallons wins; otherwise the found lookup is
   OFFERED on the Planner's Property record tab and saved only by a person's Save (`accept_intake_answers`, recorded in
   `property_intake_accepts.size_lookup_id`). A model's number is kept only with a source page the search really returned.
11. **Several grease traps, and up to 9 GT / 3 truck pins (2026-10-23, rule 24 of the reference,
   `2026-10-23_0130_several_grease_traps`).** Question list **version 6**: traps 2 to 9 get their own
   `grease_trap.t<N>.location / .size_from / .model / .capacity_measure / .capacity_gallons` (shown when
   `systems_count > N-1`, max 9). 🛑 With several traps `fn_intake_gallons_offer` offers the TOTAL (`kind: 'traps'`, per-trap
   list) and NULL when any trap has no number; `accept_intake_answers` saves only that total (`blocker=traps_incomplete`),
   never trap 1's answer. 🛑 `fn_site_map_problem` accepts pin keys `gt`..`gt9` and `truck`..`truck3` only. Since
   `2026-10-23_1130_sample_ports_order` (Fred) "How many sample ports?" comes right after "How many manholes?" (order only,
   still version 6). Version 7 (`2026-11-05_0915_intake_hints_ask_the_manager`): an (i) on the gate code and on the hours saying who
   to ask, nothing else moved.

### 🛑 "HAS THIS VISIT'S CITY EMAIL GONE?" HAS ONE ANSWER: `public.v_visit_city_email_state` (2026-10-12)

Diego, replying to the 11 AM Admin Review post that listed 5 visits as "city email not sent": *"plug in is a unclog ...
kc is waiting manifest so off course I can not sent it ... a la carte, I already sent it o october 9"*. All 5 were
false: two unclog jobs, three sent from the DERM Tracker. The audit that followed found SEVEN places answering the
question, each reading a different send log: the post (Admin Review sends only), the Admin Review card, button and
server gate (`visit_photo_email_sends` only), the Admin Review dialog and the DERM Tracker views (`derm_email_sends`
only), `send-derm-email` (no check at all), and the sweep (`derm.v_city_email_candidates`, both, per pair). It had
already cost duplicates: the Oct 8 post listed visits sent on Sep 25, and Hallandale Beach got 6247 three times and
6138 twice.
- **`public.v_visit_city_email_state`** (`2026-10-12_1305`, authenticated + service_role SELECT): one row per live
  visit, `state` in precedence order `not_completed`, `sent` (the city has the manifest: a real Admin Review send that
  carried it, a real DERM Tracker or sweep city row; `sent_via`, `city_email_sent_at` = the FIRST),
  `report_sent_manifest_follows` (Admin Review sent the report without the manifest; the sweep sends it),
  `not_derm`, `not_for_city` (grey water), `no_city_email`, `before_go_live` (dated before 2026-09-15; Fred: *"we
  don't care about the old for this"*), `waiting_manifest`, `needs_city_email`. **New readers read this; never
  rebuild the rule.** `fn_admin_review_pending` reads it. ⚠ `derm_email_sends` has no `visit_id`, so a DERM Tracker
  send is credited to every visit of that client on that manifest (0 cases today; adding the column is cycle 2).
- **The send history: `public.v_visit_city_email_sends`** (`2026-10-12_1945`, authenticated + service_role SELECT):
  one row per real city send per live visit, from BOTH logs, built on the state view's own attribution so the two
  cannot disagree (asserted: the state view's `city_email_sent_at` = the earliest `with_manifest` row). Columns
  `visit_id, sent_at, via ('admin_review' | 'derm_tracker' | 'automatic'), sent_by_email, sent_by_name, app_label,
  recipients (the To line only), with_manifest, with_photos, send_id, source_table`. Test sends are not listed (they
  never reached a city). A DERM Tracker send from before 2026-09-15 with no sender reads `derm_tracker` with
  `sent_by_name` NULL ("sender not recorded"); only a no-sender send after go-live is `automatic`. ⚠ `send_id` repeats
  across the two logs: key a list on `source_table` + `send_id`. 39 rows on 32 visits at apply. It supersedes
  `public.v_visit_city_email_status` for display (Admin Review's dialog reads that one today).
- **Cycle 2 (display only, Fred 2026-10-12):** *"we can send multiple emails that doesn't matter, but it's good to
  know who has sent an email even if it's from across other apps, also show if the email was sent by the system
  because of the automatic email sending"*. So there is NO send-time guard and no refusal: the Admin Review card and
  dialog and the DERM Tracker visit and Manifests pages read the history view, LIVE since 2026-10-12 ~20:40 ET (Admin Review
  `App-CohkTac1.js`, DERM Tracker `visits._visitId-B_T-h1Fj.js` + `manifests-323nnBYq.js`; each app's 08-changelog
  2026-10-12). Each shows the newest send as one line plus "Show all N city emails". The view names the shared login
  contact@unclogme.com "Diego"; a change of who uses that login is fixed in the view, not in the apps.
- **Intake Slack posts (`2026-11-05_0600`, edge fn `intake-slack-post`, verify_jwt pinned; Fred picked Option B, the short post):** triggers `zz_slack_form_back` (`public.property_intakes`, submitted_at NULL to set) and `zz_slack_version_waiting` (`public.property_pages`, INSERT) queue one pg_net call through `public.trg_slack_event_request`, inside the writer's transaction, errors swallowed, so Slack can never fail a submit and `intake-submit` holds no token. `public.fn_slack_event_claim` returns named facts only (never answers, content or a code) and inserts into `public.slack_event_posts` first, so a post goes out once; a Slack failure is written on the row and never retried. `public.fn_notification_health_items` lists any event with no `posted_at` from 15 minutes on, for 7 days, as `intake_post_missing` (real clients only, a version already decided left out, from `app_config.intake_slack_posts_since`). No backfill. Check `scripts/checks/intake_slack_post.mjs`. Fastest stop: `ALTER TABLE ... DISABLE TRIGGER`; rollback beside the migration.
- **The daily check:** `public.log_notification_health()` (cron `notification-health`, 13:15 UTC, `2026-10-12_1400`,
  registered in `ops.v_health_items` and `ops.v_health_status`) recomputes the list from the RAW send logs and reports
  `city_list_false_positive`, `city_list_missed`, `manifest_follow_stalled`, `city_inbox_missing`, `reminder_not_run`
  and `no_manifest_after_14_days` into Fred's health email. `city_email_duplicate` was REMOVED by `2026-10-12_1950`
  (Fred: multiple emails do not matter); do not add it back. The first run had flagged 6138, 6247 and property 1113
  (324-BIB, Surfside, no inbox: fixed by `2026-10-12_1530`); the run kept by 1950 reads ok with 0 items.
- **Did the city get it? Resend open tracking ON since 2026-10-14** (Fred, after Diego reported Hallandale Beach
  "never received" A La Carte's Oct 9 send): tracking subdomain `links.unclogme.com` (CNAME in GoDaddy, verified),
  open tracking on, click tracking left OFF on purpose (it reroutes every report/photo link through Resend, which city
  mail filters distrust). Emails sent before that day have NO open record; "delivered"/"bounced" exists for every send.
  Since `2026-10-14_1505` we store what Resend reports (next bullet). Government mail systems block or pre-fetch
  images, so "opened" is a hint, never proof. ⚠ The "overdue" email the client got was an automatic **FOG BMP**
  (`mg.fogbmp.com`) reminder, the city's tracking portal: our email to the inspectors does not enter the cleaning
  there, so those reminders can fire even when our send was delivered. Who enters it (hauler login or the city) is
  open with Hallandale Beach. Proven 2026-10-14: the A La Carte send (`derm_email_sends` 190, Resend
  `01a12144-...`) reads **Delivered** for jbrown@, jtuszynski@ and the derm@ayache.com BCC; smoke test
  (`scripts/probes/derm_email_smoke.js 2017 381 city nophotos`, 112-YA, test_recipient only) carried the
  `links.unclogme.com` pixel, links not rewritten, and read Sent, Delivered, then **Opened** 2 minutes after Gmail
  displayed it. The Resend dashboard shows times in the browser's zone (CEST here), not ET.
- 🛑 **"WAS IT DELIVERED / OPENED?" HAS ONE ANSWER: `public.v_email_delivery` (`2026-10-14_1505`).** Plan + audit (read
  it before changing anything here): `docs/superpowers/specs/2026-10-14-email-delivery-status-audit.md`.
  - **Store:** `public.email_events`, one row per Resend event per recipient, written by edge fn **`webhook-resend`**
    (Svix-signed webhook, secret `RESEND_WEBHOOK_SECRET`; `verify_jwt = false`, the signature is the gate, checked by
    `svix.ts` + `scripts/checks/svix_verify_check.mjs` against Svix's published vector) and by its **backfill**
    (`{"backfill": true}` with the service key; one `backfill_summary` row per email, recipient `''`). Key
    `(svix_id, recipient)`. **Append only** (trigger refuses UPDATE/DELETE), never purged: Resend keeps emails 30 days,
    this is the long-term record. Rule 8 opt-out (sync-only append table). service_role only.
  - **Status, per `resend_email_id`, To line only:** `not_delivered`, `partly_bounced`, `spam`, `opened`, `delivered`,
    `delivered_open_unknown`, `partly_delivered`, `delayed`, `sending`, `no_status`, `no_record`. 🛑 **A city email sent
    BEFORE D5 is never `opened`:** the archive Bcc `derm@ayache.com` rode on every one and Resend credits one open to
    every recipient (step 0, measured). ✅ **D5 SHIPPED 2026-10-20 ~19:03 ET** (Fred picked "Build D5 first" for Yan's
    unopened-email alert, ahead of the 11-18 gate; he accepted that a Microsoft 365 scanner can open an email by itself):
    `2026-10-20_1900` + `send-derm-email` v66 / `send-visit-photos-email` v45 + `_shared/archive-copy.ts`. A city email
    now carries ONLY its To and Cc; the archive and any Bcc / test_cc go as a SEPARATE email right after it (same subject,
    html, text, attachments; a first line "Archive copy of the email sent to the city (...) on <ET>"; Idempotency-Key
    `archive:<city id>`; one retry; it never throws), recorded on the SAME row: `hidden_copies_separate` (TRUE),
    `archive_resend_email_id`, `archive_error`. `bcc_emails` still lists who got a hidden copy. `v_email_delivery` gives
    `archive_copy` only to a city send whose hidden copies were NOT separate, so a D5 city email follows the client
    rules (opened / delivered; a Cc still makes it `other_recipients`), and the apps' chips show Opened on it with no
    app change. Health item `city_email_archive_missing` (a real D5 send with no archive id, 15 min to 7 days). Proven
    live on 112-YA (derm_email_sends 436): opening the archive copy left the city email `delivered`; opening the city
    email made it `opened` (creditable, 137 s). 🛑 **Nothing after the city send may throw** in either sender (the
    outer catch would log a delivered city email as an error). Check `scripts/checks/archive_copy.mjs`.
    `delivery_detail`, which the apps read, carries `opened_at` only when the open is creditable.
    Also never creditable: before `app_config.email_open_tracking_since` (2026-10-14 17:54 UTC), after
    `email_open_tracking_until` (set it in the same minute tracking is ever switched off), summary-only rows, or a
    client email with a logged Cc/Bcc.
  - **Backfill done 2026-10-14 (Fred: "Mark them all as Delivered"):** all 77 real sends read `delivered_open_unknown`:
    22 confirmed by Resend's `last_event` (Sep 22 to Oct 9), 55 `summary_basis = 'assumed_before_reports'` (Resend
    answered 404, older than its 30 days). Test sends are not backfilled.
  - **Apps:** `v_visit_city_email_sends` gained `delivery_status`, `delivery_at`, `delivery_detail` (appended; old
    columns asserted unchanged); new `public.v_client_email_sends` (authenticated, no addresses) for DERM Tracker
    client sends. The chips are LIVE in Admin Review and the DERM Tracker since 2026-10-14 (spec: `Building Apps/CLAUDE.md`
    rule 1e). When `delivery_detail.summary_only` is true, show no "N of M" count: a summary is one value per email.
  - **The unopened email alert (Yan, Trello xMtqH9Xw, LIVE 2026-10-20):** edge fn `unopened-email-reminder`, cron
    `unopened-email-reminder` (11 AM ET via `fn_request_unopened_email_reminder`), posts Mon / Wed / Fri to
    #apps-notifications as "DERM Tracker", tags Diego, Layout 1 by city. The ONE list is
    `public.fn_unopened_emails(p_as_of)` (`2026-10-20_1930`): real emails sent after open tracking began, 1 to 7 days
    old, not delivered, or not opened (an open under 60 s counts as not opened). Catalogue row and every rule:
    `docs/reference/slack-notifications.md`.
  - **Health (Fred's daily email):** `email_not_delivered`, `email_status_missing` (a send after
    `app_config.email_events_live_since` = 2026-10-14 19:31:54 UTC, `2026-10-14_1531`, with no Resend event after 2
    hours), `email_delivery_incomplete`.
  - **Live since 2026-10-14 15:31 ET.** Resend's webhook ALSO sends `email.sent` and `email.clicked` (Fred ticked them):
    the function answers them 200 "ignored" and stores nothing. Events arrive about 1.5 s after Resend's own time, one
    svix message per address (so the Bcc archive gets its own rows). Diagnose a bad secret with
    `{"secret_shape": true}` + the service key (shape only, never the value).
  - 🛑 **AN "OPENED" CAN BE A MACHINE, MEASURED:** the 112-YA client test (`01a13be4-a8dc-...`) read `opened` 8 seconds
    after delivery while the email was still UNREAD in Gmail and nobody had opened it (a mail app or Google fetched
    the pixel). So a client "Opened" is a hint, and a very fast open is probably automatic: the chip wording for it
    is decided at the mockup step. `open_gap_seconds` is in the view for exactly this.
  - **Fixtures:** `scripts/probes/email_delivery_fixtures.sql` (21 fixture emails since D5, every state, rolls back).
- **Run records:** both 11 AM reminders write one `sync_log` row per run (`admin_review_reminder`,
  `stamp_sheets_reminder`, `<source>_test`), and their wrappers call the edge function every day (`2026-10-12_1310`).
- **Photos:** `v_visit_photo_counts` counts only `before`/`after`/`internal`/`extra` as sorted since `2026-10-12_1335`
  (a photo saved as `unknown` shows untagged on the review page and is now unsorted everywhere, the send gate included).
- Rules for any notification: `docs/reference/slack-notifications.md` section 6, step 3b.

### ✅ TANK SENSORS, STOPS AND VISIT VOLUMES (Samsara LM11 on Moises, live 2026-10-12)

Fred (voice note, 2026-10-12): what the two new sensors on Moises tell us, "time on site per client, water used and
recovered, sludge pumped", built "compliant with our architecture, 3NF, everything linked, no orphans", and "before
showing it on an app, let's work on it to be correct everything in the DB, and to have a collector". Plan (read it
before changing anything): `docs/superpowers/specs/2026-10-12-samsara-tank-sensors-db-plan.md`; discovery:
`docs/reference/samsara-tank-sensors-2026-10-12.md`.

| layer | objects | written by |
|---|---|---|
| configuration (audited, migrations only) | `vehicle_tanks`, `vehicle_tank_configurations` (sludge 3,840 gal; water 1,200 gal, offset 0.3048 m), `tank_sensors`, `tank_sensor_installations`; ESL `tank_sensor` | migrations `2026-10-12_1501` / `_1502` |
| raw, append-only | `tank_sensor_distance_readings`, `tank_sensor_fill_percent_readings`, `vehicle_engine_rpm_readings`, `vehicle_pto_readings`, `vehicle_site_events` | collector `scripts/sync/cron_samsara_tank_readings.js`, Railway service `samsara-readings` (every 5 min, source `railway_samsara_readings`) |
| derived | `vehicle_stops`, `vehicle_stop_tank_levels`, `visit_vehicle_stops` (retired links are soft-deleted, `deleted_at`) | `public.fn_refresh_stop_facts()` (pg_cron `vehicle-stop-facts`, :35 hourly) |
| read | `v_tank_levels`, `v_vehicle_stop_facts`, `v_vehicle_stop_tank_changes`, `v_visit_tank_service`, `v_vehicle_dumps`, `v_tank_data_quality_issues`, `v_vehicle_site_addresses`, `v_visit_water_balance`, `v_vehicle_water_ledger` | views (`2026-10-12_2300`, the water two `2026-10-15_1950`), service_role only |

- 🛑 **Everything is service_role only. No app reads these objects** (Fred: DB first); two app-facing reads derive from
  them, each through its own SECDEF RPC: the Calendar's Grease pumped tile (see the bullet after Health) and, since
  2026-10-21, the water per Moises visit (`public.get_water_visits(p_from, p_to, p_visit_id)`, `2026-10-21_2045`,
  `_2100`, `_2120`, `_2130`, `_2310`, `2026-10-22_1352`; Trello dGJ5aFrh). Since `_1352` it also returns a Moises visit
  that is NOT a pumping when it moved water (6623, 047-PAM Cleaning: 314 in, 506 back; grease kept empty), with a new
  last column `service_type`, and `no_water_separated` on a shared stop tests the stop's grease, not the visit's share.
  A figure appears 3 to 4 h after the truck leaves (a stop is measured 3 h after departure, on the next :35 run) and
  can still be corrected for 35 days when a late Samsara reading arrives (the hourly measuring re-decides every stop
  of the last 35 days; usually the 17:30 ET deep pass). One visit needs View in the Calendar or Admin Review; a period (at most 93 days)
  View in Admin Review. It returns whole gallons from `v_visit_water_balance` (pumped = every rise, returned = every
  fall), `several_fills` (the level went up and down more than once), `levels_span_other_stop` (`_2310`: the truck
  parked somewhere else between the visit's own stops AND the levels do not add up, so arrived / left include water
  that moved there), `no_water_separated` (refilled under 25 gal AND, since `_2310`, highest minus arrived under 25),
  `water_tank_capacity_gallons` and `counts_in_totals` (true on every row since `2026-10-21_2130`:
  on a shared truck stop pumped and returned are already each visit's equal share and grease kept its trap-size share,
  while arrived / highest / left are the whole stop's levels; `2120` had kept one half and undercounted the driver totals); grease kept only for
  high / medium confidence. Checked against the raw readings for Yan: https://claude.ai/artifact/7QCYyFSqQrzg9mECKoRv2w. Full logic audit (what
  holds, the open defects, the decisions): `Building Apps/Visit Calendar/docs/specs/2026-10-21-water-logic-audit.md`. The apps never compute a water figure. Exposing them is plan step M9, after
  mockups of the real page. Nothing in `derm`, `customer` or `client` may read these (check Z8, hourly), with one
  exception since `2026-11-05_1120` (Fred: "Allow this one function"): `derm.lwt_board` may read `public.v_vehicle_dumps`
  for one on-screen hint on the Monthly Report page, and nothing it reads there reaches a filing; measured
  gallons are NOT for LWT or DERM filings (owner decision D8 default) without the month-close snapshot of plan M12.
  **A third app-facing read since `2026-11-14_0140`: `public.get_pumping_figures(p_client_id, p_visit_ids)`** (the portal's
  Clients pages and the manifest dialog, B1 of the Client App move): a visit's gallons from `v_visit_tank_service`, trusted as
  `ops.fn_client_sludge_averages` trusts a reading, else the GREASE TRAP's size on a grease trap pumping only (labelled
  `trap_size`), else none, and each site's figures straight from `ops.fn_client_sludge_averages`; never
  `ops.visit_grease_frozen`. Since `2026-11-14_0350` a pumping and its kind come from the line items through
  `ops.fn_visit_pump_kinds`, the function the Calendar's estimate calls, never from `visits.service_type`. It lives in `public` because of Z8.
  🛑 **Since `2026-11-15_0330` (Fred's pick KK: "show the size on file, labelled 'size on file', as the Calendar does") a lift
  station or grey water pumping with no trusted reading, at a place with NO grease trap service, gets the size on file
  (`properties.grease_trap_size_gallons`) under its own source `size_on_file`; at a place WITH one it stays `none`.** "A grease
  trap service" is the Calendar's step 7 rule (an open job at the place whose own lines pump a grease trap), COPIED into B1:
  the VERIFY and the standing check hold the copy to the Calendar's live estimate both ways, so change the two together.
  The trust rule now has three copies (the averages' pool, `ops.calendar_grease_estimates`, this read); its VERIFY and
  `scripts/checks/client_page_reads.sql` compare it with the averages both ways, and its pumpings with the Calendar's
  estimate on every completed 2026 visit. Contract: [docs/reference/client-page-reads.md](docs/reference/client-page-reads.md).
- 🛑 **A new level value arrives only about every 10 minutes**; rows every ~30 s repeat it. **Ingress/egress are hourly
  net changes, never gallons pumped.** We store distance and percent, never Samsara litres: gallons come from OUR
  configuration in force at the reading (`fn_tank_fill_fraction`). A changed configuration is an audited supersede plus
  insert, never an UPDATE (the append-only guard refuses it); Z3 lists the level rows to re-measure.
- **Sites:** dump 000-DH (property 98, Samsara 322485232), dump 000-DP (property 155, Samsara 4000003697171, a 200 m
  circle created by API 2026-10-12, events only from that day), yard 000-YD (property 1194, Samsara 4000000737885, also
  `ops.v_depot`). The collector stores address events ONLY for those (via `v_vehicle_site_addresses`); client
  geofence events are counted, not stored. Past Broward dumps are found from GPS coordinates.
- **Dump rating:** an offload under 10% of capacity, or leaving 90% full or more, is `low`; arriving 97% full or more
  is `medium` (the true offload may be higher).
- **Since `2026-10-15_1300` (measurement algorithm v2; audit of 2026-10-15, Fred: "Go ahead"), four rules. Do not loosen
  them without a new A/B:** (1) an edge of a client stop is a reading taken with the truck STATIONARY: every GPS fix
  from the last one 10 s or more before the reading to the first one at or after it within 15 m (the GPS writer stores
  no speed); v1 took edges at up to 48 mph, and 7019 read net 0 from a 10.6 mph departure. (2) That fix is within
  100 m of the stop's centre, and no edge comes after the next stop's arrival: a reading taken at the NEXT client had
  moved 112 gal from 7873 to 6261. A value held a full period (11 min) inside the stop also counts (the sensor
  re-measured it there), so a flat level keeps its first-seen time even if that was on the road. Dump and yard stops keep
  the v1 edges (a 1.4 km geofence; the level before tipping is only seen on the way in). (3) `v_visit_tank_service`
  leaves a linked stop under 10 min out of the sludge and water when the visit has a linked stop of 10 min or more
  (`short_stops_left_out` counts them): a 4-minute chain stop no longer makes the visit `too_short` or blanks its water.
  (4) `exceeds_trap_size` is checked right after `edge_missing`, so no later reason hides an impossible gain (6252:
  2,819.5 gal on a 30 gal trap had read `below_resolution`). Thresholds are constants in the function body (the
  signature is unchanged); a change to them bumps `c_version`, which re-measures every row (Z3). Known limit: a sensor
  excursion inside a stop can still be an edge (6008); closed for sludge by v5 below.
- 🛑 **Since `2026-10-15_1950` (algorithm v3, Fred: "go ahead with the sensor fix and water balance"), rule (1) has two
  deliberate exceptions. Do not "restore" v2 because a v3 edge was read moving.** (a) A client stop of 10 min or more
  with no parked edge (its parked candidate was a ghost, or a reading taken before another client's stop: 082-TFC took
  182-PAL's water) takes the level the sensor reported at arrival, else the first inside the stop; its departure is the
  last accepted level in the stop, never before the arrival edge. (b) `departure_basis = 'after_leaving'`: the first
  accepted reading after leaving becomes the departure level when the readings that follow confirm it (the end of the
  pumping shows only after the truck left: 7029 read 0 for about 207 gal); otherwise the change is kept as a flag
  (`late_change_*`, in the visit view as `*_change_after_leaving_gallons`).
  **Ghost readings** (rejection code 3): `public.fn_tank_ghost_distance_listed` lists the sensors' false distances
  (water 1.13-1.15 m and 2.40 m or more; sludge 1.35-1.37 m since v5 and 1.71-1.73 m; the sludge false FULL is deliberately not listed,
  a full truck reads the same), and `public.fn_tank_reading_ghosts` flags a listed distance more than 15 cm outside its
  real neighbours. 🛑 **A change to either function must bump `c_version`** (use 5 or more after the v3 rollback),
  or rows older than the 35-day horizon keep the old decisions. A new distance that repeats shows as F9 in
  `v_tank_data_quality_issues` (a remount or a new sensor needs a new list). Known limit: the near-empty echo right
  after an offload is not caught when no empty follows it (dump 1091 reads about 540 gal low).
  **The water balance** (Fred's model: start + separated = peak, peak - put back = end) is
  `public.v_visit_water_balance` (per visit, `water_balance_closes`; a visit split or sharing its stop does not close)
  and `public.v_vehicle_water_ledger` (per stop: separated / put back at a client, refilled at the yard, and at a
  dump or the yard `moved_to_sludge_tank_gallons`: Fred 2026-10-16, "At the dump we can transfer the water to the
  sludge compartment. We can use the water to clean the filter and it ultimately goes to the sludge"; the yard part is
  inferred from 2 stops; renamed from `pumped_out_gallons` by `2026-10-16_1126`), both service_role only. A big
  sludge change at the yard is normally a transfer with David (Fred, same day; David's pump on at 5 of them since
  10-02), not a dump and not a fault, but it is not a rule: 7 such changes before 10-02 had no David pump reading.
  Design: `docs/superpowers/specs/2026-10-15-moises-water-balance-design.md`.
  Rollback: `docs/migrations/2026-10-15_rollback_tank_pipeline_v3.sql` (v2 as version 4, rehearsed). 🛑 Run
  `2026-10-16_rollback_water_views_moved_to_sludge_labels.sql` FIRST (the v3 rollback's md5 guard refuses while the
  renamed columns are live), and the CREATE text of the two water views in `2026-10-15_1950` no longer replays: take
  `pg_get_viewdef` as the source.
- 🛑 **Since `2026-10-22_1432` (algorithm v7, `c_version` 7; 6 is the v5 rollback's, 8 the v7 rollback's, so the next
  change uses 9+), FALSE-FULL SLUDGE READINGS ARE JUDGED OVER THE WHOLE STREAM, AND THE CARRIED-IN LEVEL MUST BE READ
  STANDING STILL** (water audit 2, Fred: "Grease readings at the edges"). Step 3b+: a run of 0.11 m or less is false
  when the level "rose" to it with no client or yard stop in between, or "fell" from it with no dump or yard stop in
  between; it joins the ghost intervals (code 3); an empty neighbour gives no verdict. Step 5c takes the carried-in
  level only from a reading that passes 5b's GPS stillness test. Step 7c: a dump or yard stop whose departure fell back
  to a false full takes the first accepted reading before the next stop. 15 sludge rows changed, exactly the set a full
  replay of v5 (632/632 rows reproduced) predicted; no water row moved. 6139 grease -3,561 (hidden) -> 214, 6564 68 ->
  182 for the stop (175 its share), 6347 (148-MOR) low -> 3,765 (two trips; the Calendar estimate for 6348 on Oct 29 is
  no longer unknown), dump 1841 offload -380 -> 3,394. Known limits are listed in the 3b+ comment (Oct 1 false fulls
  at 0.16 / 0.19 m, the Aug 25 setup-day readings, a false low at the end of a client stop). Rollback:
  `2026-10-22_rollback_tank_levels_v7.sql` (v5 as version 8, rehearsed).
- 🛑 **Since `2026-10-16_1510` (algorithm v5, `c_version` 5; 4 is the v3 rollback's), SLUDGE CANNOT DROP BEFORE A
  CLIENT'S PUMPING.** Sludge only leaves Moises at a dump or the yard (Fred / Yan 2026-10-16). Step 5c: on a client stop,
  the level carried in is the last accepted sludge measurement before arrival (within 3 h, after the last dump or yard
  stop, never a false-full 0.11 m or less); the accepted measurements from there up to the first one back within 100 gal
  of it are rejected (code 4), and when any was, the arrival edge IS the carried-in measurement (6c), even though it was
  read moving. The sludge ghost list is now 1.35 to 1.37 m. Visit 6008 (034-LG) 1,861 -> 352 gal, 6174 and 6544 from
  negative to 0, dump 1147 ratio 0.669 -> 0.991; nothing else moved. 🛑 **Do not drop the 0.11 m guard:** without it a
  false 98.3% became the carried-in level and wiped real visits (168-AVA 8041 40 -> 0, 148-MOR 6347 564 -> 2,540 in the
  rehearsal). Water is deliberately not covered (water is pushed back at a client). Known limit: a false HIGH arrival
  (a ghost above the real level) is not caught and under-reads the visit. Rollback:
  `2026-10-16_rollback_tank_levels_v5.sql` (v3 as version 6, rehearsed: 6008 back to 1,861.3); run it BEFORE the v3
  rollback, whose md5 guard pins the v3 body. The Calendar's Grease pumped reads only high/medium visits between 40 and
  3,840 gal, so low-confidence nonsense (negatives, `exceeds_trap_size`) never reaches it; 6008 was `ok`/high.
- **Moises's PTO is dead:** RPM of 900 or more is the pump stand-in. David's PTO works. Cloggy and David have no
  level sensor, so their stops carry no tank rows.
- **Time on site** comes first from the truck stop that holds the completion (`fn_fill_time_on_site_from_stops`, rule
  in `public.v_visit_stop_reference`, since `2026-10-13_2210`); `fn_compute_time_on_site` (the longest 150 m stay, window
  to 10:00 ET next morning) is the fallback for what the stops do not give. `fn_fill_blank_time_on_site` (any truck's
  GPS) has had NO caller since `2026-11-11_2350` (RC6, Trello vpF5PLQj): since the 02:50 nightly (rules 2) a blank
  visit where another truck was there is held and asked in the 11 AM post's "Which truck went?" block, never guessed.
  The function itself goes at S10. `webhook-samsara` never writes visit times.
  🛑 **Since `2026-11-02_1430` (duration re-check S1, Trello vpF5PLQj) the view keeps a completion stop only when it
  ARRIVES inside the visit window**: 4 h before the visit date (00:00 ET) to 10:00 ET the next day, the same test as
  `fn_time_on_site_samsara_candidates`. Before it, 8854 (dated 10-16, completed in the office on 10-19) took a 59-min
  stop of 10-19 as its completion stop. Alarm **T1** (`fn_time_on_site_checks`) now has no upper age (it stopped
  looking after 10 days, so a visit the nightly never fixed dropped out of it) and skips a visit with a current
  `applied` or `proposed` row in `public.visit_time_on_site_corrections` (settled; "locked" = `review` OR such a row,
  Fred's Q-E, 2026-11-02). T1 can never fire on a test client (it skips `fn_is_non_customer`), so a T1 fixture uses a
  real visit inside a rolled-back transaction. Rollback `2026-11-02_rollback_time_on_site_s1_completion_window_and_t1.sql`.
  **Since `2026-11-03_1300` (re-check S2) band B (visits dated 10-08 to 10-17, plus 8854) is closed in the ledger by run
  `tos-recheck-2026-r2`** (stage `catch_up`): 45 `applied` rows (T7 / T8 watch them) and 17 `proposed` rows held for a
  person (UNSETTLED, two unanswered cards, and 8752, a blank with a stop of ours 471 m away, so not a decided blank). The
  61 10-18 catch_up rows are superseded, never edited. A `proposed` row with action `keep_verified` means "proposal: keep",
  not verified. Rollback `2026-11-03_rollback_time_on_site_s2_band_b.sql` (it refuses unless S2 is applied).
  🛑 **Since 2026-11-05 11:20 ET (`2026-11-05_1125`, f891f36b, S3b part 2) `time-on-site-samsara-recheck` is v15, SWITCHED OFF.**
  The request body picks the rule: `{}` or `{"rules":1}` is v14 (parity: same 65 candidates, 0 changes), `{"rules":2}` is the
  new one. Cron 151 (`fn_request_time_on_site_samsara_recheck`) sends that body: that one line is the switch and its
  rollback. 🛑 **SWITCHED ON since 2026-11-09 12:00:51 ET (`2026-11-09_1200`, S5, Fred: "switch it on"): the body is
  `'{"rules":2}'`, first real night 02:50 ET 11-10.** Kill switch: `2026-11-09_rollback_time_on_site_s5_switch_on.sql` (body
  back to `'{}'`, md5-guarded, takes effect at the next 02:50). `include_ledger` (lifts the ledger lock, never a label lock) and `place_shapes` work on
  a dry run only. A dry run writes and logs nothing; never make a real call by hand. Four new functions, service_role only:
  `fn_time_on_site_recheck_visits(date,date)`, `fn_time_on_site_recheck_fixes(jsonb)`, `fn_save_time_on_site_stay(...)` (our GPS
  at both ends must be inside the site) and `fn_close_time_on_site(jsonb,date)` (closes a visit into the ledger at day 10 as
  stage `nightly`; a second close returns `already_closed`). None runs under rules 1, so `stage = 'nightly'` stays 0 until S5.
  Rollback: redeploy the function file from `e0b9b7ff` (never `aab4ac0`), then
  `2026-11-05_rollback_time_on_site_s3b_v15_functions.sql`. Runbook and the day's numbers:
  `docs/specs/2026-11-02-time-on-site-nightly-rule.md` section 10.
  🛑 **Every time-on-site writer measures 150 m from OUR map point, and that misses trucks that park further away**
  (Fred, 2026-10-13, visit 6509: David parked 164 m from 214-MYK's point for 34 min, inside its Samsara Place, and the
  report said "only drove past"). The fix plan (outside the repos, it names clients):
  `samsara-checks/time_on_site_fix_plan_2026-10-13.md`, defaults approved by Fred. **Step 1 shipped
  (`2026-10-13_1935`)**: `public.fn_gps_stays` (the stop builder's walk, read-only, any date) and
  `fn_time_on_site_gaps.stop_at_completion` (the stop holding the completion, within 250 m), read by the 11 AM alert
  (`time-on-site-reminder` v7) and by `scripts/checks/time_on_site_report.mjs`. Describing only.
  🛑 **The times they SHOW are Samsara's own stay since v8 (2026-10-14)**, the gap between two Samsara trips that
  overlaps our stop the most (`gaps[].samsara_stay`), falling back to our GPS stop (the report says "our GPS"). Fred,
  on visit 6498: Samsara showed 34 min 12 s, the report said 28. Our 100 m walk and a 250 m chain cannot reproduce
  Samsara (it counts some parked minutes as trip time), so do not try to rebuild it in SQL; the saved
  `duration_minutes` is unchanged. Proven: 12 of 12 report lines equal Samsara's trip gap to the second.
  🛑 **SINCE 2026-10-14 (Fred: "yes do both, use Samsara's time for the old ones") Samsara's stay IS saved, source
  `samsara_stay`** (label time-on-site-samsara; no other writer overwrites it). `2026-10-14_1600`: 9 old blanks
  (6498 = 34 min). `_1610`: `fn_infer_visit_vehicle` replaces the truck when exactly ONE truck's stay within 250 m
  holds the completion (no 150 m longest-stay test; never on a DERM-filed visit; one-time run fixed 10 trucks).
  `_1620`: the linker's late tap (step 3c): no stop holds the tap, so the truck's last stop within 250 m in the visit
  window anchors it (fills blanks only). `_1630`/`_1640` + edge fn `time-on-site-samsara-recheck` (cron 03:50 ET,
  last 10 days): saves Samsara's stay when blank or 2+ min off, skipping a job where Samsara shows the truck MOVING
  (two stays over the job window: 27 visits, Fred to decide whether they count in full), shared stays and late taps.
  One-time run over Aug 19+: 176 saved, then 0 left. Test: `node scripts/checks/time_on_site_samsara_recheck.mjs`.
  `_1800` (Fred: "add the went-once rule to the nightly recheck"): a SECOND pass, `fn_time_on_site_went_once` +
  `fn_save_samsara_stay_went_once` (re-checks the rule server-side): the truck was not parked there at the tap, but
  went to the address ONCE in the visit window (stays under 15 min apart joined, so a re-park is one visit); two visits
  of one client may share that stay (8013/8017, 3942/5078). Same Samsara reading, same 2-min / moved-during-job rules.
  🛑 **2026-10-15, the Samsara audit of 1,374 visits (Fred's decisions; `scripts/checks/samsara_visit_audit.mjs`, output
  outside the repos in `samsara-checks/audit_2026-10-15/`)**: (a) `_0045` put the Samsara truck on 34 visits; 22 had been
  overwritten by the OLD longest-stay truck automation (Aug 19 run + nightly before `_1610`). Fix the truck BEFORE the
  time: every time writer trusts the truck on the visit. (b) `_0140`: a stop several visits share gives each the WHOLE
  stop ("that should be get the whole stop"); `v_visit_stop_reference` no longer splits (split_ok is always true, kept
  for its readers) and the recheck no longer skips shared stays. When Samsara shows the truck MOVING during the job (two
  or more stays over the job window) the recheck saves the LONGEST stay ("the stay that most likely is the service").
  A Samsara stay counts as part of the job only if half of it lies inside the job (edge fn v6), else a park ending a
  minute into our stop counts (6087). (c) `_0210`: a completion stop arriving outside the visit's window (date -4 h to
  10 AM next day ET) is not a recheck candidate; a late batch tap days later otherwise replaces the real stay (8017).
  (d) `_0230`: 625 visits before Aug 20 got Samsara's stay where the truck went to the address once; the 101 where it
  went several separate times keep their values (review list in the audit folder). (e) `_0110`:
  **`public.visit_audit_flags`** (one open row per visit, audited, service_role only) holds questions the data cannot
  settle; the report lists them. (f) `_0300`: 6592's date put back (automated writes had moved a completed visit;
  Jobber pushed to Jun 30 the same day, schedule only, read back). The audit script reads Samsara with no re-park join, GPS idling only at 3 mph or less, and
  a trip within 150 m of a client place centre counts.
  **Step 2 shipped (`2026-10-13_2020` + `_2025`)**: `visits.time_on_site_source` records which rule wrote the time
  (NULL = before 2026-10-13); the three writers label their writes (`time-on-site-measure` / `-any-truck` /
  `-from-stops`, with a reason) and `fn_compute_time_on_site` only replaces NULL-source or its own values; a reopened
  visit loses its automatic time (`trg_zz_clear_time_on_site_on_reopen`; review values kept); the 11 AM run measures up
  to yesterday only. 🛑 `fn_infer_visit_vehicle` (cron 27) still fills an EMPTY truck from the longest stay but
  REPLACES a truck only when the GPS truck has a stop (within 250 m) holding the completion time and the one on the
  visit has none, never on a visit filed on a DERM manifest; writes labelled `truck-from-gps`. Do not loosen it: the
  old rule was wrong on 12 of 26 replacements.
  **Step 3 shipped (`2026-10-13_2210`)**: `fn_link_visit_vehicle_stops` algorithm 2 matches the truck's stop holding
  the completion time up to **250 m** (a stop within 150 m still wins; window and same_site_earlier stay at 150 m for
  the tank volumes), joins the truck's earlier adjacent stops (gap 15 min or less) as **`completion_chain`** links
  (walking back only, never past another visit's completion stop), refuses a tap more than 2 min after the truck left on
  a stop holding another visit's completion, and excludes test clients. `fn_fill_time_on_site_from_stops` v2 times a
  visit from its completion stop plus chain, splits a shared stop at the completion times only when every piece is
  10 min or more, fills blanks and replaces only LABELLED `gps_150m_cluster` values inside the 10-day window (source
  NULL values wait for step 5). `fn_compute_time_on_site` drops a stay starting more than 15 min after the completion.
  Order everywhere (cron 26, the 11 AM reminder, Viktor): stops first, then the 150 m measurement (the any-truck
  fill that came third is out since RC6, `2026-11-11_2350`); Viktor relinks under the hourly refresh's lock. Z4 allows 250 m for completion links. 6509 reads 34 min.
  🛑 The linker reconciles the WHOLE era every hour, so any change to its rule rewrites old links (and tank volumes):
  dry-run it first (`fn_link_visit_vehicle_stops(false)->'changes'` lists every add and retire).
  **Algorithm 4 (`2026-10-21_2300`, water audit A1)**: the chain walk-back (step ch) never takes a stop that sits
  within `p_radius_m` of another completed volume visit with no completion anchor of its own, whose property is nearer
  than the chain's and whose window holds the stop; that visit takes it in step w (window). The one case since Oct 2:
  6243 (089-COW, tapped after the truck left) gets stop 1826 (13 m away) back from 7860 (249-LOU, 134 m away); time on
  site for 7860 no longer includes 1826. Dry run before applying: exactly one retire and one add.
  **Algorithm 5 (`2026-10-22_1345`, water audit 2 W1/W2)**: (1) an EARLY tap (the job marked done up to 30 min before
  the truck reached the client, from the previous stop) takes, in step w, the first stop the truck reached after the
  tap within 150 m of the property, even when it is another visit's completion anchor (never another visit's chain
  stop); the stop is then shared (6096 061-TCE on 001-VIN's stop 1858). (2) A visit tapped after its truck's last
  BUILT stop, with no built stop holding the tap, WAITS up to 3 h (no late-tap, no window link): the hourly build
  stops 30 min before the run and never emits a stay in progress, so it used to borrow an older stop at the same
  place for an hour (8860 carried the previous night's 089-COW water on Oct 20). Dump visits keep their rules. Time on
  site reads completion links only (`v_visit_stop_reference`), so neither change moves a time.
  **Step 4 shipped (`2026-10-13_2320`)**: 12 blanks from before the stop table filled from `fn_gps_stays` at the
  completion, each confirmed by Samsara's trip gap (`/v1/fleet/trips`) within 5 min at both ends, labelled
  `time-on-site-backfill`; 6 drive-bys marked `reviewed_blank`, which `fn_time_on_site_gaps` (the 11 AM alert, the
  report) now leaves out. The other 70 blanks are on a review list outside the repos.
  **Step 5 shipped (`2026-10-13_2350` + `2026-10-14_0955`)**: `public.v_visit_stop_reference` is the ONE stop rule
  (the fill reads it, `split_ok` rows only); `public.fn_time_on_site_audit(p_from)` is the read-only verdict list, and
  `scripts/checks/time_on_site_audit.mjs <html> <json>` adds Samsara's trip gap, picks what is safe to correct (strict
  gate: unshared reference, no other completion inside, no truck question, not stale, Samsara within 5 min at both
  ends, flagged; neighbours all or none) and writes the review list (outside the repos, it names clients). 18 values
  corrected (labelled `time-on-site-audit`, snapshot-guarded, backup in `backups/`); 207 of 313 now agree, 106 on the
  review list.
  **Step 6 shipped (`2026-10-14_1020` + `2026-10-14_1021`)**: `public.fn_time_on_site_verdicts` holds the verdict rules once;
  `public.fn_time_on_site_audit_gps(p_date)` is the same audit with the reference rebuilt from the raw GPS
  (`fn_gps_stays`, algorithm 2 matching), validated against the stop table on Aug 20 to Oct 13 (every unshared visit
  within 5 min). The script reads it per date before Aug 20 (`... 2026-01-01 2026-08-19`) and adds one gate: a wrong
  stay is never corrected onto a stop under 15 min. 970 saved values: 106 corrected (snapshot-guarded, backup in
  `backups/`), 550 agree, 314 on the review list.
  **Step 7 shipped (`2026-10-14_1100`, webhook-samsara v42)**: 🛑 **a Samsara Place edit no longer writes
  `properties` or links.** `handleAddress` calls `public.fn_record_samsara_place`, which resolves the Place (its
  property link, its client link, or a client-code name prefix, proposed only) and writes one
  `public.samsara_place_observations` row (verdict same / moved / unlinked / deleted); `public.v_samsara_place_review`
  is the latest per Place; `public.fn_link_samsara_place(place_id, property_id)` is the explicit linking step. Our
  address and map point are Jobber's. It had overwritten property 210 (13.4 km) and 91, 102, put back to Jobber's.
  33 Samsara links on deleted rows repointed, 31 duplicates removed (backup in `backups/`). Baseline of 256 Places:
  239 same, 6 moved, 11 unlinked; Yannick's worklist is outside the repos.
  **Step 8 shipped (`2026-10-14_1110`)**: `public.fn_time_on_site_checks()` T1..T6 (a recent visit whose stop holds the
  completion has no or a far-too-short time; the 6509 positive control; a time written without source or reason; a
  stop-based or reviewed time overwritten by a fallback; the 11 AM alert's instrument missing a stop; a non-completed
  visit with a time), each must be 0, merged into `fn_stop_facts_checks`' integrity set, so the hourly refresh writes
  `stop_facts_integrity` as error and the health email picks it up. Monthly: run `scripts/checks/time_on_site_audit.mjs`
  over the previous month (not scheduled: GitHub timed jobs are unreliable). The whole plan (steps 1 to 8) is shipped;
  what is left is people work: the review lists and Yannick's Place worklist in `samsara-checks/`.
- 🛑 **ONE-TIME 2026 DURATION FIX APPLIED 2026-10-18 (`2026-10-18_0217` Stage 0, `_1300` trucks, `_1301` times high,
  `_1302` times medium, `_1340` split touch; each with a rollback; Fred: "run all these"). Read before touching any
  2026 time or a time-on-site writer.**
  - 🛑 **LOCKED = a `review`, `reviewed_blank` or `dump_site_dwell` label, OR a current `applied` or `proposed` row in
    the ledger below.** Since `2026-11-03_1330` (re-check S3a, Fred's Q-E) ONE predicate,
    `public.fn_time_on_site_is_locked(visit)` (definer, service_role only), is tested by all five writers (the three
    fillers where they pick their rows and in their UPDATE, both Samsara saves in their UPDATE, which then return
    false = "refused") and by the reopen trigger (a reopened locked visit KEEPS its value; T6 / T8 are red until it is
    completed again). ⚠ **The label alone is not the lock:** the 10-18 fix's ~820 verified keeps kept their
    `samsara_stay` / `stop_at_completion` label. An earlier version of this line said every visit dated to 10-07
    carries `review`; that was short by 813. `reviewed_blank` = proven no service. Spec and rehearsals:
    `docs/specs/2026-11-02-time-on-site-nightly-rule.md`; rollback `2026-11-03_rollback_time_on_site_s3a_lock_in_writers.sql`.
  - **The record:** `public.visit_time_on_site_corrections` (service_role only, audited): one row per visit with old
    and new times, truck, method, confidence, stage and status, superseded (never edited) when a later run decides
    again. Current rows on 2026-11-03:
    - run `tos-fix-2026-r1`: 1,332 applied, plus 1 open card (6270, `proposed`);
    - run `tos-recheck-2026-r2` (band B, visits dated 10-08 to 10-17): 45 applied and 17 proposed for a person.

    The 10-18 "103 cards not written" and the "61 catch-up rows" were closed by `2026-10-18_2023` and
    `2026-11-03_1300`. Per-visit evidence is local: `samsara-checks/duration_fix_run_2026-10-18/` and
    `samsara-checks/duration_recheck_run_2026-10-28/`.
  - **Drift alarms:** `fn_time_on_site_checks` gained T7 (an applied row whose visit no longer holds the ledger's
    times) and T8 (truck, date or completion moved under an applied row, or the visit deleted); both are in
    `fn_refresh_stop_facts`' key list, so they reach the health email. To change a corrected visit on purpose, update
    its ledger row in the same transaction, or T7 fires.
  - **Rules the fix applied (Fred 2026-10-18):** a re-park on site counts the whole visit (decision 7 "longest single
    stay" reversed for 2026 history); loads in one shift are summed, with the main load's times kept as arrival and
    departure (so `duration_minutes` can exceed departure minus arrival on those rows, on purpose); a Samsara stay
    holding two parkings is split at the physical move; a shared stop is split only at an independent boundary
    (timer, pump quiet gap with a tap, a move), else whole to each; a visit takes a stay only on its own evidence;
    a parked GPS stop of 3 min or more inside a Samsara trip counts; pumping goes to the truck whose pump ran.
    Q3 (errands) was not chosen. The NIGHTLY writers still use the old rules for visits from 10-08 on: that is the
    capture plan (`docs/decisions-to-build.md`, visit duration).
- **Health:** `log_jobber_sync_health` watches `railway_samsara_readings` (30 min) and the four stop-facts sources
  (2 h); `fn_stop_facts_checks()` returns integrity Z1 to Z9 (must be 0) and flag counts. Since `2026-10-22_1349`
  `stop_facts_integrity` and `tank_feed_freshness` raise one health item PER CHECK CODE from their newest run
  (`check_failed:<source>:<code>`, the code's meaning in words, the visits from T_detail), not one per source: one
  long-open check (T1 on 8854, the feed=true request T5) muted every new one. `sync_stalled` stays per source.
  (The live function body names the migration `2026-10-22_1415`; the file was renamed to the ET time it ran.)
- 🛑 **BOTH SAMSARA FEEDS (GPS + readings) HAVE A WATCHDOG, FALLBACK RUNNERS AND GUARDS (`2026-10-15_2230`; Fred: "a
  fallback or restart system for this cases, because we also use this data").** Read
  [docs/reference/samsara-feeds-resilience.md](docs/reference/samsara-feeds-resilience.md) before touching either
  collector or a job that reads their data. In short: both call Samsara through `scripts/lib/samsara_client.js` (retry
  429/5xx/network, 60 s timeout); every 5-minute run resumes from the last good one (GPS: newest point minus 30 min,
  48 h deep pass daily, 7 days back, stops at the first failed batch; readings: last resume point minus 30 min);
  `log_samsara_feed_health()` every 10 min emails at once when a feed stops (`feed_stale:*`), a GPS span was never
  fetched (`gps_dropped_span:*`, open until a manual run covers it) or a running truck has no GPS (`gps_silent:*`);
  GitHub "Samsara GPS (fallback)" / "Samsara tank readings (fallback)" are manual runners under their own sync_log
  sources (`github_samsara_*`). Since `2026-10-16_0945` the watchdog also presses Railway "Run now" by itself for a
  service that has not run for 15 min (`fn_request_samsara_job_run`, max every 30 min and 6 a day, project token in
  vault `railway_timed_jobs_token`, checked daily by `fn_check_railway_token`). 🛑 **"Is this feed stored up to T" has ONE answer:
  `public.fn_samsara_data_complete_through('gps'|'readings')`** ('infinity' while live; GPS capped at an open hole).
  The stop builder, the grease freeze (a day only after a nightly truck run on a later day saw live GPS), the 11 AM time on
  site reminder (`fn_time_on_site_reminder_hold`, 11 AM to 2 PM ET, one `time_on_site_reminder_request` marker a
  day), `fn_fill_blank_time_on_site`, `fn_infer_visit_vehicle` and `derive_visit_vehicle_id.js` call it, and act only
  while a feed is stale or a hole is open; a new job that writes once from Samsara data must call it too. A collector change redeploys BOTH Railway services (shared watch paths): run
  `scripts/lib/samsara_client.test.js` and both collectors' tests first.
- 🛑 **ONE APP NOW SHOWS A NUMBER DERIVED FROM THESE: the Visit Calendar's "Grease pumped" tile (2026-10-15,
  `2026-10-15_1150_calendar_grease_estimates`; Fred said yes to D6 for the Calendar only).** It reads only the SECDEF
  RPC `ops.calendar_grease_estimates(p_from, p_to)` (authenticated, max 45 days), never the tank views. Live days come
  from `ops.fn_grease_estimates_live`, which reads `public.v_visit_tank_service` (`visit_kind = 'volume'`, confidence
  high/medium, `sludge_collected_gallons` 40 to 3,840, `visit_date`) and `ops.v_calendar_visit` (effective `vehicle_id`, trap size). ⇒ **A change
  to those columns or to the measurement rules changes the Calendar's numbers for today and later**; past days are
  frozen in `ops.visit_grease_frozen` (append-only, guard trigger, unique per (visit, date) while not superseded) by
  `ops.fn_freeze_grease_estimates()` (cron `calendar-grease-freeze`, `5 * * * *`, sync_log source
  `calendar_grease_freeze`, watched 3 h by `log_jobber_sync_health`). Since `2026-10-21_1625` (step 8) each run first
  supersedes a stored row whose truck and the visit's effective truck today sit on different sides of the separating
  line (Moises vs David / Cloggy) and stores it again in the same run (`details.truck_corrected`); a same-side change
  keeps the row on purpose (a re-store could pick up a later trap size edit). **Rule since v2 (`2026-10-15_1540`, Fred's voice
  note + picks):** every pumping visit counts (grease trap, grey water, lift station; SA and SC). On a truck listed in
  `app_config.grease_separating_vehicle_ids` (`1` = Moises) with at least one earlier reading at the property: the
  client's average, i.e. the rounded mean of the LAST 6 trusted readings (40 to 3,840 gal) of its pumping visits dated
  before that day (`ops.fn_client_sludge_averages`, the one definition; `ops.v_client_sludge_average` shows each
  client place's current average). Otherwise the trap size on file (the grease trap size, also for grey water and lift
  stations: accepted); no size = `unknown`. 🛑 **Since `2026-10-21_1500` (step 7, Fred: "go ahead with step 7") the
  average is per place AND pump kind** (the visit's first kind; a lift station reading never feeds a grease trap
  average), and a lift station or grey water visit at a place with an open grease trap job does NOT borrow the trap
  size: it is `unknown` until Moises has a reading of its own kind; the Calendar RPC's `unknown_reason` says
  `no_reading_for_kind` (vs `no_size`). 🛑 **Since `2026-12-09_1915` (Trello #264) it does half the work or less, same
  numbers:** stored past visits are read from the table and only the rest are worked out, and `v_visit_tank_service`
  reads its visits once, so a date filter reaches them. `ops.fn_visit_pump_kind` has NO `SET search_path` on purpose: a
  SQL function with a SET clause is never inlined, and one called per row that calls another SQL function plans it
  again on every call (361 ms against 39 ms for 459 visits). A thin SQL wrapper called per row: schema-qualified body, no
  SET clause. Check `scripts/checks/grease_estimates_light.sql`. Pump kinds (`ops.fn_visit_pump_kinds`, `ops.fn_visit_pump_kind` = its
  first): catalogue codes 01/02/09 grease trap, 03/10 grey water, 04/11 lift station, from the visit's own lines, else
  the job's open lines, else old uncoded text. 🛑 **Since `2026-11-15_0400` (Fred's pick LL) a visit marked Pumping whose
  old uncoded lines are ONLY the plain "Service Agreement" is a grease trap pumping** (36 completed visits, January to June
  2026; a call for a job alone never takes that arm). Measured before and after: B1 and the live estimate moved for those
  36 only; the averages and Admin Review's Grease page did not move. Their stored Calendar days were then stored again ONCE
  with the new rule (`2026-11-15_0530`, Fred: "Recalculate once"; 36 rows superseded and re-stored by the job, 25,475 gal on 34 days, nothing else); after that the frozen rule holds as before. 🛑 **A past day stays the same** (Fred: *"unless like a visit is moved
  from that date or into that date ... recalculate with that same average"*): `ops.fn_grease_estimates_resolved` returns
  the stored row of a past day, else, for a visit now on Moises, the stored MEASURED average it had on another date
  (`carried`), else live; the freezer stores pump kinds too, and the guard keeps them immutable. A correction of the
  sensor math moves only today's and later numbers. Still NOT for LWT or DERM filings, and no other app reads it.
  Four facts a reader of the numbers needs (step 9, 2026-10-21): (1) the truck is the EFFECTIVE truck, so a visit with
  no truck assigned takes its service's default (Moises for most): 80 of the next 30 days' 123 pumping stops on
  2026-10-21, shown dashed in the Calendar hover (`vehicle_source`); (2) the RPC's `frozen` is `source <> 'live'`, so
  it is TRUE on a `carried` row that is not stored for that date; (3) the RPC starts with
  `hr.fn_require_app('visit_calendar','view')`: once the Calendar's access is on, a person without View gets a refusal
  and the tile shows a dash; (4) most averages are thin: 79 of 112 place averages rest on 1 reading and 30 on 2
  (2026-10-21), so one odd reading moves a place's number a lot.
- 🛑 **A trap size of 0 means NO SIZE ON FILE, everywhere a number is derived from it (`2026-10-15_1648`).** 0 is
  Jobber's empty. `v_visit_tank_service` reads `NULLIF(trap, 0)` (else every reading on a 0 trap is
  `exceeds_trap_size` and leaves the trusted set, which zeroed 057-BAY's average), `fn_grease_estimates_live` reads
  `NULLIF(cap, 0)`, and `customer.clients.trap_capacity` never shows a customer "0 gal" (each source guarded, a sibling
  only when > 0). Staff views still print 0. Ten properties hold 0 as a placeholder until the team measures them.
- A sensor on another truck is DATA, not schema: one tank, one configuration, one sensor, one installation, two ESL
  rows, then `fn_refresh_stop_facts(vehicle_id, install_date)`.

### 🛑 VIKTOR'S ONE WRITE: THE TRUCK ON A COMPLETED VISIT (2026-10-13)

Fred, 2026-10-12: Diego says "@Viktor add Moises to the visit" and Viktor does it; *"if the visit isn't complete then
don't ... let him make changes to the visits, and only visits ... a way to know why he did it, like who was it who
ordered him to do it ... saved in the Activity History of that visit."*
- **The only path:** edge fn `viktor-visit-update` (verify_jwt false, header `x-viktor-key` = secret `VIKTOR_API_KEY`,
  also in `Supabase/.env`) -> `public.viktor_set_visit_truck(visit, truck, requested_by, reason, dry_run)`. Every rule
  is in the function: live COMPLETED visit only, ACTIVE truck by name, requester and reason required, `vehicle_id`
  and nothing else (not in the Jobber push list), then time on site measured. Refusals are plain sentences (ok=false).
  🛑 **Since `2026-11-03_1500` (re-check S3b, RC6 / RC8):**
  - The door measures the NAMED truck only (the stop fill and the 150 m measure). It no longer runs the any-truck fill:
    right after a person names the truck, another truck's time is the wrong answer by definition.
  - A locked time (`fn_time_on_site_is_locked`, since S3a) is never re-measured by the door. The reply now says so:
    "Time on site stays N min: it is a settled value, so a truck change does not re-measure it." Before, the kept
    value read as a fresh measure.
  - A visit of the last 10 days adds "The nightly Samsara check can still correct it."
  - A truck change on a visit with an `applied` ledger row fires T8, by design.
- **Attribution is set INSIDE the function** (`request.headers` for the write: `x-app-source: viktor`,
  `x-actor-name`, `x-change-reason`), so a caller cannot leave it out. `audit.log_change` stores the reason as
  `request_context.change_reason`; `get_record_history` shows `Viktor, asked by <name>: "<reason>"`.
- 🛑 **Widening Viktor's reach (another field, another table, a visit that is not completed) is Fred's decision.**
  Do not add a second Viktor write path; extend this function and its VERIFY.
- Migration `docs/migrations/2026-10-13_0300_viktor_visit_truck.sql`. Full reference, Viktor's instructions (posted in
  `#viktor-training`, saved by him as skill `visit_truck_update`) and the open items: `docs/reference/viktor-visit-truck.md`.

## Documentation map

| Doc | When to read |
|---|---|
| **CLAUDE.md** (this file) | Every session start |
| [README.md](README.md) | First-time orientation |
| [docs/schema.md](docs/schema.md) | Looking up a column / constraint / view |
| [docs/architecture.md](docs/architecture.md) | Data flow / source systems |
| [docs/operations.md](docs/operations.md) | Writing a query / report (gotchas, patterns) |
| [docs/runbook.md](docs/runbook.md) | Incidents, deploys, migrations |
| [docs/integration.md](docs/integration.md) | Edge Functions / webhooks / rate limits |
| [docs/security.md](docs/security.md) | Secrets / tokens / RLS / rotation |
| [docs/_archive/migration-plan.md](docs/_archive/migration-plan.md) | Jobber sunset + cutover (⚠ two stale threads in that doc: Airtable's sunset is DONE, it was fully retired 2026-07-24, and Odoo was dropped 2026-07-08; successor = in-house Client App) |
| [docs/jobber-calendar-job-migration/jobs-visits-calendar-workflow.md](docs/jobber-calendar-job-migration/jobs-visits-calendar-workflow.md) | Jobs↔visits↔calendar workflow + 2026-06-23 restructure + the Calendar Create Visit DB layer |
| [docs/reference/service-type-vocabulary.md](docs/reference/service-type-vocabulary.md) | **Before touching `service_type` or `service_kind`** — the vocabulary, the two-meanings collision, and how to tell whether an app really reads a column |
| [docs/reference/anthropic-api-usage.md](docs/reference/anthropic-api-usage.md) | **Before changing a Claude model or adding an Anthropic caller**: the 4 callers, keys, credit, model-specific request settings, and why each reader is on the model it is |
| [docs/reference/line-item-lifecycle-and-jobber-edit-ripple.md](docs/reference/line-item-lifecycle-and-jobber-edit-ripple.md) | Line-item scopes; how scheduled vs completed visits reflect services; Jobber job-edit ripple + propagation |
| [docs/reference/client-job-status-lifecycle.md](docs/reference/client-job-status-lifecycle.md) | Client-App job actions drive `clients.status`: `preview_job_action`, `archive-client`/`unarchive-client`, `rewrite_job_line_items`, the four transitions, the archive precondition, the `status_source` pin, and the SA `requires_invoicing` restore finding (2026-09-01) |
| [docs/reference/admin-review-scope-inclusions.md](docs/reference/admin-review-scope-inclusions.md) | Admin Review queue scope (`job_is_sa_sc` fact vs `in_review_scope` policy) + the `review_scope_inclusions` manual escape hatch (include/remove RPCs, soft-removal, refusals) (2026-09-01) |
| [docs/reports/sa-status-report.md](docs/reports/sa-status-report.md) | Regenerating the SA status report (coverage gaps + old open jobs PDF) |
| [docs/company.md](docs/company.md) | Business context: fleet, clients, compliance |
| [docs/onboarding.md](docs/onboarding.md) | New to project |
| [docs/decisions/](docs/decisions/) | ADRs — *why* something is the way it is |
| [docs/research/](docs/research/) | External-source synthesis (Claude Code best practices, etc.) |
| [docs/audits/](docs/audits/) | Historical state snapshots |
| [apps/internal-portal/](apps/internal-portal/) | Specs for Yannick's internal-tool prototype (Dashboard, Sales, Scheduling, Visits, Ops). The prototype itself (`prototype.html`, 50 real client records) left this public repo on 2026-10-05: a copy lives in the private Building Apps repo (`ops-portal/prototype.html`) and on this machine. |

---

## Commit & PR conventions

- **Subject ≤ 70 chars.** Imperative ("Add X", "Fix Y"). Not "Added", not "Fixing".
- **Body explains *why*, not *what*.** Diff shows what.
- **Co-author line** required on Claude commits:
  `Co-Authored-By: Claude <model name the session runs on> <noreply@anthropic.com>`
  (e.g. `Claude Opus 5.5`). The root `CLAUDE.md` commit section is the same rule.
- **Push every commit to origin** (updated 2026-05-27, per Fred). Fred pre-approves
  pushes to non-protected branches — no need to ask. Same trust model as the
  "no approval needed for routine actions" rule. Plain fast-forward `git push`
  only; force-push to `main` still requires explicit ask.
- **Never** skip hooks (`--no-verify`) or bypass signing without explicit ask.
- **Destructive ops** only with explicit Fred approval.

---

## When you're not sure

1. **Re-read this file** — 80% of mistakes are forgetting a rule above.
2. **Grep the codebase** before asking.
3. **Check `docs/`** — answer is usually there.
4. **Check `webhook_events_log`** for data-path questions.
5. **Ask Fred** for architecture + source-data questions. He is the final word (he loops in Viktor only if he chooses to).

---

*Every structural change to schema, architecture, or sync must update this file and/or relevant `docs/`. No drift between code and docs.*

- 🛑 **THE DOCS AND THE MEMORY NOTES LIVE IN THE VAULT `C:\Users\FRED\Desktop\Virtrify\Yannick\UnclogMe` SINCE 2026-12-02 (Trello #262).** It mirrors the workspace: a path under `Supabase/docs/`, `Building Apps/<App>/docs/`, `Building Apps/docs/`, `docs/`, `handoffs/*.md` or `system-audit-2026-10-05/`, and `docs/...` in this repo is that same path under the vault. A new migration goes in `<vault>/Supabase/docs/migrations/`. The vault is its own PRIVATE git repo `unclogme/unclogme-docs` (commit docs there, with a path list as everywhere; the memory notes stay out of it and keep their own local history in `<vault>/memory/`). Code repos no longer hold docs; their history up to the move is the tag `pre-vault-2026-12`. Scripts find the docs through `Supabase/scripts/lib/docs-root.js` (env `UNCLOGME_VAULT` overrides).
