# Database Schema Reference

**Supabase project:** `wbasvhvvismukaqdnouk` · **Version:** v2 · **Last full review:** 2026-04-30 (post-repop + post-cleanup). **Source facts corrected 2026-12-02** (Airtable retired, Fillout live, `service_configs` dropped, anon reads nothing); the table count and the row counts were NOT re-measured, so read the catalogue for those. Sections added after April (employees, hr, permits, leads, RLS) carry their own dates.

Full DDL lives in [`../schema/v2_schema.sql`](https://github.com/webunclogmecom/supabase/blob/main/schema/v2_schema.sql). The early migrations after the baseline live in [`../scripts/migrations/`](https://github.com/webunclogmecom/supabase/tree/main/scripts/migrations); every migration since 2026-05-14 lives in [`migrations/`](migrations/) (naming: [migrations/NAMING.md](migrations/NAMING.md)). This doc is the human-readable column reference, authoritative for column names, types, and intent.

- **25 tables at the 2026-04-30 review**, 20 business + 5 system/ops (5 dormant tables DROPPED on 2026-04-30, see "Dropped tables" section). Many tables and schemas were added since (`derm`, `ops`, `client`, `customer`, `hr`, `leads`): enumerate them from `pg_class`, not from this line.
- **7 public views at that review** (see "Views" below for the other schemas)
- **Normalization:** 2NF baseline, 3NF enforced (see [ADR 005](decisions/005-3nf-standing-check.md) + [ADR 010](decisions/010-drop-stored-derived-columns.md))
- **Cross-system ID tracking:** `entity_source_links` only. No source-prefixed columns anywhere.
- **Photos:** unified `photos` + polymorphic `photo_links` (see [ADR 009](decisions/009-unified-photos-architecture.md))
- **Source-of-truth trust hierarchy:** Jobber + Samsara = 100% canonical. **Airtable is FULLY RETIRED since 2026-07-24** (no feed, never a source): `derm_manifests` are written by the DERM Tracker, and `inspections` come from the drivers' Fillout (Zite) forms through the `fillout-inspection` edge function (the DB is the system of record since 2026-10-05). [ADR 011](decisions/011-source-of-truth-canonicalization-2026-04-29.md) is the April decision.
- **Row-level security (2026-10-28):** every table in `public`, `derm`, `ops`, `client`, `customer`, `hr` has RLS on, and
  the event trigger `rls_auto_enable` turns it on for every table created there (`2026-10-28_1804`, Trello FFSF71BI). A
  signed-in browser reading a table DIRECTLY gets 0 rows until a policy exists; views and SECURITY DEFINER functions owned
  by `postgres` are unaffected. See [security.md](security.md#row-level-security-rls).
- **Telemetry:** `vehicle_telemetry_readings` extended 2026-04-30 with `latitude`, `longitude`, `speed_meters_per_sec`, `heading_degrees` columns + UNIQUE constraint on `(vehicle_id, recorded_at)`. Polling cron (`samsara-poll.yml`, GitHub, `*/10`) writes one row per vehicle per run; ⚠ GitHub timed jobs have run only every 4 to 8 hours since 2026-08-27, so expect gaps of hours ([reference/scheduled-jobs.md](reference/scheduled-jobs.md)).

> **Row counts in this doc may be stale.** Full wipe + repop ran 2026-04-29. Counts right after it (not today's): clients=441, properties=451, jobs=518, invoices=1665, line_items=565, quotes=166, visits=3888 (1807 Jobber-canonical, 377 AT-merged, 2081 AT-only historical), visit_assignments=1830, inspections=242, derm_manifests=958, manifest_visits=819, employees=32, vehicles=4, service_configs=204, vehicle_telemetry_readings growing via 10-min cron. Notes/photos re-migrating in background.

---

## Dropped tables (removed from schema 2026-04-30)

These tables are no longer in the database. See [ADR 011](decisions/011-source-of-truth-canonicalization-2026-04-29.md) and migration `drop_dormant_tables_2026_04_30.sql`.

| Removed table | Why dropped | Replacement |
|---|---|---|
| `routes`, `route_stops` | Airtable Route Creation source abandoned | Viktor's routing skill (Slack) |
| `receivables` | Airtable Past Due was redundant with Jobber `invoices` | `SELECT * FROM invoices WHERE invoice_status IN ('PAST_DUE', 'OVERDUE') OR (due_date < now() AND amount_paid < total_amount)` |
| `leads` | Airtable Leads pre-CRM tracking | None in Prod (the sales pipeline lives in the Sales App DB). The private schema `leads` (2026-11-03, ADR 020) is a different thing: frozen leads from outside lists |
| `expenses` | Fillout-derived stubs added no value over Ramp | Ramp (corporate card system) |

---

## Relationship map

The drawing is the 2026-04-30 core. Since then `service_configs` was dropped (2026-10-05) and `routes`, `route_stops`, `receivables`, `leads`, `expenses` were dropped (2026-04-30, the section above), so their lines are history.

```
clients (PK)
  ├─ client_contacts          (client_id FK)
  ├─ properties               (client_id FK)
  ├─ service_configs          (client_id FK)         [3NF: one row per service type]
  ├─ jobs                     (client_id FK)
  │   ├─ visits               (job_id FK)
  │   │   ├─ visit_assignments (visit_id FK) → employees
  │   │   └─ manifest_visits   (visit_id FK) → derm_manifests
  │   ├─ invoices             (job_id FK)
  │   └─ line_items           (job_id FK)
  ├─ visits                   (client_id FK)          [also links to jobs, vehicles, invoices]
  ├─ quotes                   (client_id FK, property_id FK)
  │   └─ line_items           (quote_id FK)
  ├─ invoices                 (client_id FK)
  ├─ derm_manifests           (client_id FK)
  ├─ routes                   (client_id FK, vehicle_id FK, employee_id FK)
  │   └─ route_stops          (route_id FK, client_id FK, property_id FK)
  ├─ receivables              (client_id FK)
  └─ leads                    (converted_client_id FK)

vehicles (PK)
  ├─ visits                   (vehicle_id FK)
  ├─ inspections              (vehicle_id FK)
  ├─ expenses                 (vehicle_id FK)
  ├─ routes                   (vehicle_id FK)
  └─ vehicle_telemetry_readings (vehicle_id FK)

employees (PK)
  ├─ visit_assignments        (employee_id FK)
  ├─ inspections              (employee_id FK)
  ├─ expenses                 (employee_id FK)
  └─ routes                   (employee_id FK)

entity_source_links           — polymorphic bridge (any entity ↔ any source system)
photos ← photo_links          — polymorphic bridge (any entity ↔ any photo)
sync_log, sync_cursors,
webhook_events_log,
webhook_tokens                — system/ops tables
```

---

## Business tables

### `clients` — 390 rows

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| client_code | TEXT | Full client code `NNN-SUFFIX`, e.g. `"009-CN"`, `"010-CS"`; unique among non-INACTIVE clients (`clients_active_client_code_uniq`). See `docs/reference/client_code_scheme.md` |
| name | TEXT | Clean display name |
| status | TEXT | `ACTIVE`, `RECURRING`, `PAUSED`, `INACTIVE` |
| client_class | TEXT | `commercial` or `residential`. Default source: Jobber `Client.isCompany`. Added 2026-05-29. ~323 commercial / 86 residential. **Jobber `isCompany` is unreliable for Airtable-coded clients (all `true`)** — verify residential by Google Places address lookup, then pin via `client_class_source='manual'`. See `project_residential_clients.md` — STORE != ACT-on. |
| client_class_source | TEXT | Provenance of `client_class`: `jobber` (auto-derived from `isCompany` by webhook-jobber + backfill_clients_class.js) or `manual` (hand-set override the poll must NOT clobber). Added 2026-06-24 (`2026-06-24_clients_class_source.sql`). Guarded by `trg_clients_protect_manual_class` (BEFORE UPDATE silently preserves a `manual` value). 3 residentials pinned (119-ME/121-FRO/126-YM). |
| balance | NUMERIC(12,2) | Outstanding balance |
| notes | TEXT | |
| group_id | BIGINT FK | Optional client grouping |
| created_at | TIMESTAMPTZ | |
| updated_at | TIMESTAMPTZ | Trigger-managed |

### `client_contacts` — 519 rows

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| client_id | BIGINT FK → clients | |
| contact_role | TEXT | `billing`, `operations`, `city`, `primary` |
| name / email / phone | TEXT | |
| created_at, updated_at | TIMESTAMPTZ | |

**Unique:** `(client_id, contact_role)`

### `properties` — 421 rows

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| client_id | BIGINT FK → clients | |
| name | TEXT | |
| address / city / state / zip / country | TEXT | |
| is_billing / is_primary | BOOLEAN | |
| zone | TEXT | Service zone |
| county | TEXT | `Dade` / `Broward` / `Palm Beach` (never `Miami-Dade`: that is `disposal_facilities.county`); NULL = not set. Writers: `webhook-jobber` `inferCountyFromCity` on INSERT only (a city list; NULL outside it); `create-client` (v54, 2026-11-02) the New Client form's County pick, after the import, on the new client's rows only, never for "Not set"; `client.update_property_operational` (Edit property) |
| latitude / longitude | NUMERIC | |
| geofence_radius_meters | NUMERIC | |
| geofence_type | TEXT | `circle`, `polygon` |
| access_hours_start / access_hours_end | TEXT | |
| access_days | TEXT[] | |
| location_photo_url | TEXT | |
| notes | TEXT | |
| grease_trap_location | TEXT | `Inside` / `Outside` / `Inside and Outside` (since `2026-10-16_1745`), NULL = not known (CHECK). The survey asks about "the equipment" (most often the grease trap, also a pump or grey water tank). DB-only, Jobber has no such field. Written by `client.update_property_operational` (Client App Edit property); backfilled from the site survey question `access_entry.equipment_where`. Not the photo role of the same name. `2026-10-16_1530` |
| created_at, updated_at | TIMESTAMPTZ | |

### `client_locations` — 404 rows · the service unit (universalized 2026-06-08)

One client → N **locations** — the service unit that owns the **manhole/GDO** and (via `visit_locations`) its **visits**. Per Fred 2026-06-08, **every client has ≥1 location**: single-site clients carry a default `'Main'`; multi-area clients (Casa Neos = Kitchens/Bars/Lounge) carry one per manhole. A visit attaches to location(s) through `visit_locations` (M:N) — reach the client *through* the location, not directly. **Identity only** — frequency / price / billing stay on their own tables, referenced never copied. Brand grouping = `client_groups` (chains: TCE, Pura Vida…). Spec + audit: `docs/superpowers/specs/2026-05-31-client-locations-multitenant-design.md`, `docs/_archive/audits/2026-06-08_client_location_gdo_audit.md`.

| Column | Type | Notes |
|---|---|---|
| id | BIGINT IDENTITY PK | |
| client_id | BIGINT FK → clients (CASCADE) | |
| name | TEXT NOT NULL | Location name; **UNIQUE (client_id, name)** |
| property_id | BIGINT FK → properties (SET NULL) | Shared building (reference, not a copy) |
| status | TEXT | `active` / `closed` |
| contact_name / contact_phone / contact_email | TEXT | Optional, per-location |
| notes | TEXT | |
| created_at, updated_at | TIMESTAMPTZ | |

**RLS:** anon SELECT; authenticated/service_role ALL. **Audit:** opt-in (`audit_client_locations`).

### `visit_locations` — M:N visit ↔ location · NEW 2026-06-08

Which **manhole(s)** a visit serviced. A visit can cover several manholes (one pump visit) and a location has many visits → join table. Each manhole still produces its own DERM manifest via `manifest_visits`. Populated by `webhook-jobber` `handleVisit` (single-location client → its one location; multi-location → its GDO-confirmed manholes) **and** by FP/ops tagging — the sync seeds defaults ONLY when a visit has none, so manual tags survive replays.

| Column | Type | Notes |
|---|---|---|
| visit_id | BIGINT FK → visits (CASCADE) | **PK (visit_id, client_location_id)** |
| client_location_id | BIGINT FK → client_locations (CASCADE) | |
| created_at | TIMESTAMPTZ | |

**RLS:** anon SELECT; authenticated/service_role ALL. **Audit:** opt-in (`audit_visit_locations`). **Backfill 2026-06-08:** 664 historical + all upcoming visits → GDO-confirmed manhole(s); 5 pending (Wynd D-track, 045-NU GDO-link gap). Migration: `docs/migrations/2026-06-08b_location_service_grain.sql`.

> **Every client auto-gets a location** — trigger `trg_client_default_location` (AFTER INSERT on `clients`, SECURITY DEFINER) creates a `'Main'` location for each new client, so the "every client ≥1 location" invariant self-maintains. Migration `2026-06-08d`.
>
> **Billing per location** — `ops.invoice_locations` (each invoice → its location(s) with apportioned `amount_share` / `outstanding_share`) + `ops.v_billing_by_location` (per-location rollup). Invoices are *managed* per location but *sent* to the client; location is **DERIVED** (single-site → its location; multi-site → the billed visits' locations), never stored — Rule 2. 1999/2000 invoices mapped. Migration `2026-06-08c`.
>
> **Seeded on every insert** — `trg_visit_default_locations` (AFTER INSERT on `visits`, SECURITY DEFINER) seeds a visit's manhole(s) on *all* paths (webhook, Calendar app, crons), only when it has none. Migration `2026-06-08e`.
>
> **Edited in Admin Review** — `public.visit_manhole_options` (per visit: the client's manholes + `is_assigned`) + `public.set_visit_manholes(p_visit_id, p_location_ids[])` (validated replace-set; SECURITY DEFINER → anon needs only EXECUTE; rejects manholes not belonging to the visit's client; audit captures it). The human-tag that resolves multi-manhole attribution + feeds per-manhole DERM. Migration `2026-06-08f`.

### `gdos` — 192 rows · EVERY permit a property holds, by type (GDO, CCN, PSO), since 2026-11-02

🛑 **The table name stayed `gdos` and it now holds every permit type** (Fred, 2026-11-02: "one table for every permit";
plan `docs/specs/2026-11-02-permits-one-table-plan.md`, migrations `2026-11-02_1800` / `_1810` / `_1820`). A DERM reader
(filing bot, Stamp Studio, DERM sheets, DUMP, the Calendar's GDO line, the portal's GDO link) must stay GDO-only: either
`permit_type = 'GDO'` or `gdo_number ~ '^GDO-[0-9]+$'`, which `trg_aa_permit_number_matches_type` keeps equivalent for
every row that is not INACTIVE. Standing check `scripts/checks/permits_gdo_only.sql`. The name was kept because
`client.get_client_activity` keys permit history on `table_name = 'gdos'` and the name is literal in the Client App,
the Slack GDO bot, the pdf-service and the bot contract.

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| client_id | BIGINT FK → clients (RESTRICT) | |
| client_location_id | BIGINT FK → client_locations (SET NULL) | the location this GDO permits — **UNIQUE: 1 GDO per location** (2026-06-08); 108 linked, NULL until ingested |
| gdo_number | TEXT | the permit number, whatever the type (`client.gdos` also exposes it as `permit_number`). UNIQUE per client |
| permit_type | TEXT NOT NULL DEFAULT 'GDO' FK → permit_types(code) | 2026-11-02. 191 GDO, 1 CCN (test, 112-YA), 1 PSO (row 141, 057-BAY, INACTIVE since `2026-11-02_2030`: PSO retired) |
| permit_effective | DATE | 2026-11-02, the date printed on the permit |
| location_label | TEXT | the name on the permit ("issued to") |
| property_id | BIGINT FK → properties (SET NULL) | |
| permit_expiration | DATE | |
| permit_document_path | TEXT | bucket `gdo-permits`; OPTIONAL for every type since 2026-11-02 (the 2026-09-22 CHECK was dropped). GDO at `gdo/<number>.pdf`, other types at `<type>/<date>-<random>.pdf`, stored unread by `parse-gdo-permit` |
| max_frequency_days | INTEGER | the permit's maximum service interval |
| status | TEXT | ACTIVE / EXPIRED / INACTIVE |
| notes | TEXT | |
| created_at, updated_at | TIMESTAMPTZ | |

### `permit_types` — 3 rows · kinds of permit (2026-11-02)

`code` TEXT PK (`GDO`, `CCN`, `PSO`; PSO is INACTIVE since `2026-11-02_2030`, Fred: "we don't have a PSO miami remove
it". A retired type is kept so history keeps its FK; the app's list `client.permit_types` shows ACTIVE only, the save RPC
refuses a non-ACTIVE type, and the trigger refuses a live permit on one), `name`, `issuing_authority` (Miami-Dade DERM, City of Boca Raton), `number_pattern`
(GDO `^GDO-[0-9]+$`, others NULL: a CCN is "just a number"), `reads_pdf` (true only for GDO: `parse-gdo-permit` and the
`gdo-permit-label` reader read only those PDFs), `status` ACTIVE / INACTIVE, timestamps. Audited; RLS on; no grant to anon or
authenticated (the Client App reads `client.permit_types`). A new program (Fort Lauderdale, Hollywood, Broward County) is
one row.

### `service_configs` — 202 rows · 3NF

> 🛑 **DROPPED 2026-10-05.** Readers moved to `public.v_client_agreement_services` (same column names, from the agreement jobs). See Supabase CLAUDE.md. The section below is history.

One row per `(client_id, service_type)`. Replaces the flat `gt_*` / `cl_*` / `wd_*` column groups.

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| client_id | BIGINT FK → clients | |
| service_type | TEXT NOT NULL | **`Pumping`, `Cleaning`, `Warranty of Drainage`** — enforced by `service_configs_service_type_chk`. ⚠ See the note below. |
| frequency_days | INTEGER | Always stored in DAYS (see note below) |
| first_visit / last_visit / stop_date | DATE | |
| price_per_visit | NUMERIC(12,2) | |
| schedule_notes | TEXT | |
| equipment_size_gallons | NUMERIC | GT capacity |
| permit_number | TEXT | GDO permit number |
| permit_expiration | DATE | |
| created_at, updated_at | TIMESTAMPTZ | |

**Unique:** `(client_id, service_type)`

> ⚠ **`service_type` VOCABULARY CHANGED 2026-08-03 — and this table was wrong before that too.**
> It used to be documented here as `GT, CL, WD, AUX, SUMP, GREY_WATER, WARRANTY`. **Four of those
> (`AUX`, `SUMP`, `GREY_WATER`, `WARRANTY`) never had a single row**, and `LS` — the only value that
> actually mattered, because it collided on the unique key — was missing from the list entirely.
> Anyone scoping work from this table planned for four values that did not exist and missed the one
> that did.
>
> The legacy `GT`/`CL`/`WD`/`LS` codes are now **retired and rejected** (`23514`). `service_configs`
> holds only the three recurring service names; `public.visits` and `public.service_line_items` hold
> the wider catalogue taxonomy (11 values, including **`Dump Offload`**).
>
> **Do not hand-maintain a value list here.** Generate it:
> ```sql
> select pg_get_constraintdef(oid) from pg_constraint
>  where conname in ('service_configs_service_type_chk','visits_service_type_chk');
> ```
> Full spec, including the `service_kind` name collision: [reference/service-type-vocabulary.md](reference/service-type-vocabulary.md)

**Frequency normalization at sync time (history):**
- Airtable stored DAYS for GT, CL and WD alike, passed through. (An older version of this note said GT / CL were MONTHS x 30; that was wrong and was corrected 2026-04-30, see [architecture.md](architecture.md).)

**Derived fields (computed in views, not stored — [ADR 010](decisions/010-drop-stored-derived-columns.md)):**
- `next_visit` = `last_visit + (frequency_days days)` — in `clients_due_service`, `client_services_flat`, `ops.v_service_due`
- `status` / `due_status` = `CASE` based on computed `next_visit` vs `CURRENT_DATE` — same views

### `employees` (21 rows, 9 ACTIVE on 2026-10-18)

| Column | Type | Notes |
|---|---|---|
| id | BIGINT identity PK | |
| full_name | TEXT NOT NULL UNIQUE | also unique ignoring case and spaces (`employees_full_name_ci_uniq`, 2026-10-18_0320). A display name: first names for most staff, on purpose. Unique for everyone, active or not (Fred, 2026-11-11): an inactive person's name still shows on their old visits. A merged duplicate gives up the name: `<name> (samsara duplicate, merged <date>)` (36, 38 since `2026-11-11_1600`; 41 since 2026-08-18). `hr.update_employee` / `hr.create_employee` say when the holder is Inactive |
| role | TEXT | `Owner`, `Admin`, `Office`, `Technician`; no CHECK; the HR App does not read or edit it |
| status | TEXT | `ACTIVE` or `INACTIVE` (`employees_status_chk`). Inactive is the only "delete": visit_team, visit_assignments and shift_reviews cascade on a hard delete |
| shift | TEXT | `day`, `night` or NULL (the HR App writes lower case; empty on every row today). The HR App stops showing it once Payroll week replaces it (Fred, 2026-10-19); `ops.v_calendar_driver` and `ops.v_driver_kpi` still read it |
| payroll_week_start_day | SMALLINT NOT NULL DEFAULT 5 | The day this person's 7-day payroll week starts (0 Sunday .. 6 Saturday; CHECK `employees_payroll_week_start_day_chk`). `2026-10-19_2130`, Fred: "A for all". Grecia 0 (Sunday), Michael Escobar 4 (Thursday), everyone else 5 (Friday). Set by admins through `hr.set_payroll_week`; it decides how the HR history groups and totals weeks, never an amount |
| photo_path | TEXT NULL | The person's photo: a path in the PRIVATE storage bucket `employee-photos` (`<id>/<file>`, CHECK `employees_photo_path_chk`). `2026-10-20_0100`. Written only by `hr.set_employee_photo` (Edit in the HR App, or the person themselves). NULL = initial on `color_hex`. Shown through a signed URL |
| email | TEXT | lower case when written by the HR App; unique ignoring case and spaces (`employees_email_lower_uniq`). It is the SIGN-IN email: the HR gate and every "who did it" name label match on it |
| phone | TEXT | |
| hire_date | DATE | |
| access_level | TEXT | `admin`, `office`, `field`, or NULL (CHECK `employees_access_level_chk`; `dev` RETIRED 2026-08-31_1330). Gates the HR App's functions since 2026-10-18 (`hr.fn_require_level`): admin and office edit records and see bonuses, admin only sees and sets pay rates. No other app reads it. |
| color_hex | TEXT | the person's colour in every app (Building Apps rule 4b); not editable in the HR App |
| notes | TEXT | readable by every staff account through `client.employees`: not for HR notes |
| created_at, updated_at | TIMESTAMPTZ | |

**Writes:** the only app write path is `hr.update_employee(p_id, p_patch)` (HR App, 2026-10-18): full_name, status, shift,
email, phone, hire_date. Nobody changes their own email or status; office cannot change the email or status of an office or
admin person; one active admin must remain; Active needs a Jobber link. `webhook-samsara` only fills a BLANK name, email or
phone on a linked driver. Never written to Jobber.

### `hr` schema: pay rates and the bonus history (2026-10-18_0400)

Exposed to PostgREST, but no table or view is granted to anon, authenticated or service_role, and no `hr` table has a
policy. RLS: forced on `hr.pay_rates` and `hr.bonus_events` since 2026-10-18; on (not forced) for every other `hr` table
since `2026-10-28_1804` (nine of them had RLS off until then, closed only by the missing grants). The
app reaches it only through four SECURITY DEFINER functions: `hr.update_employee`, `hr.get_employee_record`,
`hr.get_pay_summary`, `hr.set_pay_rates`. Spec: `docs/_archive/superpowers/specs/2026-10-18-hr-app-record-pay-bonus-history-design.md`.

| object | what it is |
|---|---|
| `hr.pay_rates` | insert only (its own history): employee_id (NULL = company amount, bonus kinds only), kind (`hourly`, `salary_weekly`, `salary_yearly`, `per_visit_bonus`, `per_shift_bonus`), amount numeric(12,2) (NULL = not paid this way from that date), effective_from, reason, created_by_email. Rate on a day = `hr.fn_rate_on` (newest row with effective_from <= day). Seeded: $10 per approved visit, $25 per approved shift. Company amounts are read by Admin Review through `hr.get_bonus_amounts()` and written by admins through `hr.set_company_bonus` (start date today or later, reason required, same amount = no-op) since `2026-10-18_1410`. **Since `2026-10-19_1200` bonus amounts are per person** (Fred's decision, superseding the refusal): one row per ACTIVE person and bonus kind was seeded from the company amount on 2026-01-01; `fn_rate_on` reads only the person's own rows for a person (no amount = $0, listed by the health check as `hr_bonus:no_amount`), and the company row only when `employee_id` is NULL. Writes: `hr.set_person_bonus(employee_id, kind, amount, effective_from, reason)` (admin, today or later, $0 to $1,000). Reads: `hr.get_employee_record` -> `bonus_amounts`, `hr.get_pay_summary` rows -> `per_visit_bonus` / `per_shift_bonus` (office too), `hr.get_person_bonus_amounts(ids)` for Admin Review (any staff sign-in, at most 200 ids, every dated row). `hr.get_bonus_amounts` and `hr.set_company_bonus` were dropped by `2026-10-19_1240` (no caller left). Former INACTIVE crew have no amount and earn $0 (Fred, 2026-10-19). `replaces_later` (since `2026-10-21_0511`, true on rows from `hr.set_person_bonus`): the row replaces every OLDER row of the same person and kind starting on or after its date; read through `hr.fn_rate_superseded`, which every reader of dated amounts applies. The NULL-employee company rows stay as history. Since `2026-10-19_1815`: `set_person_bonus` accepts any date from 2020 (only pending bonuses move; recorded grants never change); rate changes are `activity` entries (`operation` 'RATE', negative id) instead of `history` rows; `hr.fn_pending_bonus(employee, today)` (not granted to apps) feeds `get_pay_summary.pending_bonus`; `hr.get_review_bonuses(visit_ids, shifts)` (any staff sign-in) returns the Calendar crew and recorded amounts. |
| `hr.access_apps` | `2026-10-19_2145`: the apps and Yes/No switches access is set for (app PK, name, sort, parent + needs for a switch, mode off / watch / on, on_since). Changed only by migration. Audited |
| `hr.access_group_defaults` | (grp office / field, app) -> level none / view / edit (apps) or no / yes (switches). Admin is fixed at everything and not stored. Written only by `hr.set_group_access`. Audited |
| `hr.access_overrides` | (employee_id, app) -> a person's own level, set_by_email, set_at. Kept until Reset deletes it. Written only by `hr.set_access`. Audited. Effective level: `hr.fn_effective_access(employee)` (inactive = nothing, admin = everything, own setting else group default, a switch counts only when its app is at `needs`, Pay rates Yes turns on See bonus amounts) |
| `hr.bonus_events` | insert only: one row per person per Admin Review decision. Grant >= 0; a reversal (negative, `reverses_id` UNIQUE) when the decision no longer stands. Source = visit_id, or (employee_id, work_date) for a shift. Filled by triggers `zz_hr_bonus_sync` on `public.visit_reviews` and `public.shift_reviews` and by the hourly sweep `hr.fn_sync_all_bonuses` (pg_cron `hr-bonus-sweep`, :41). `filled_by` = trigger / sweep / backfill. `override_id` (since `2026-10-20_1935`): the `hr.visit_bonus_overrides` row in force when a visit bonus was recorded (NULL on every row before that day); `hr.fn_sync_visit_bonus` re-prices a recorded visit bonus (reversal + new grant) only when it differs from the newest row for that visit and person. `reprice_rate_id` (since `2026-10-21_0359`): the `hr.pay_rates` row whose change was applied to approved bonuses (`set_person_bonus(..., p_update_approved => true)`), on both the reversal and the new grant; `filled_by` then `rate_change` |
| `public.v_inspection_shifts` | view, security_invoker, SELECT to authenticated + service_role (since `2026-10-21_1553`, Trello ZEYkT63t): one row per person per shift: employee_id, shift_date (the PRE's ET date; a POST with no PRE filed before noon ET goes to the night before), pre/post_inspection_id, pre/post_submitted_at, pre/post_vehicle_id, has_issue, kind pair / pre_only / post_only. A POST closes the latest PRE of the same person within 24 hours with no other POST in between. The ONE pairing rule; (employee_id, shift_date) unique from 2026-09-01. |
| `hr.shift_bonus_overrides` | insert only (since `2026-10-21_1250`): a custom shift bonus for ONE person on ONE shift, set in Admin Review. employee_id, shift_date (the shift of `public.v_inspection_shifts`, as `shift_reviews` keys it), amount (0 to 1000, cents; NULL = back to the normal amount), reason (optional, 500), created_by_email, created_at. Newest row per (employee_id, shift_date) wins. Written only by `hr.set_shift_bonus` (authenticated EXECUTE; admins or office with `hr_pay`, plus Edit in Admin Review; the shift must have a form), read through `hr.fn_shift_rate_on` (owner only). `hr.bonus_events.shift_override_id` points at the row in force when a shift bonus was recorded; a forms-issue shift stays $0. No app role reads the table. |
| `hr.time_entries` | sync copy of Jobber's time sheet (since `2026-10-22_1940`, Trello KqGyoiKQ): employee_id, started_at, ended_at (NULL = still clocked in; the duration is ended_at - started_at, equal to Jobber's finalDuration), is_approved, approved_by_employee_id, category (Jobber timeSheetCategory), timer_target (visit / job / assessment, NULL = a clock-in), note, visit_id, job_id, source_updated_at, removed_at (Jobber no longer returns it), created_at, updated_at. Jobber id in `entity_source_links` (entity_type `time_entry`). Written only by `hr.sync_time_entries` (service_role, edge fn `sync-jobber-timesheets`); hours per day through `hr.fn_hours_worked`. Not audited (sync-only). No app role reads it. |
| `hr.visit_bonus_overrides` | insert only (since `2026-10-20_1935`, Trello bZvoo91Z): a custom visit bonus for ONE person on ONE visit, set in Admin Review. visit_id, employee_id, amount (0 to 1000, cents; NULL = back to the person's normal amount), reason (optional, 500 max), created_by_email, created_at. The newest row per (visit_id, employee_id) is in force. Written only by `hr.set_visit_bonus` (admins, or office with Pay rates and bonus settings; Edit in Admin Review; the person on the visit's Calendar crew; same amount = no-op). Read through `hr.fn_visit_rate_on(employee, visit, day)` (custom amount, else `fn_rate_on`; owner only) by the sync, `fn_pending_bonus` and `get_employee_record` (pending rows + `activity` RATE entries with app Admin Review), and by `hr.get_review_bonuses` (`custom` per visit, `can_set_amounts`). Not granted to anon / authenticated / service_role |
| `hr.v_bonus_drift` | what needs a person, no amounts: missing_grant, grant_not_expected (both empty after the sweep), approved_no_crew, shift_forms_issue, decider_unknown, decider_is_earner, shift_pairing_collision (two shifts for one person on one date since 2026-09-01, added `2026-10-21_1553`). Watched daily by `public.log_hr_bonus_health()` (cron `hr-bonus-health` 13:27 UTC, `2026-10-18_1626`), which puts every row except `shift_forms_issue` (the $0 forms-issue rule, by design) into the health email, plus bonus rows the hourly sweep had to add (the triggers are failing) and a sweep that has not succeeded in 3 hours. Since `2026-10-19_0215` also: a person past 800 history entries (`history_large`, the trigger to build server paging) and a bonus taken back after its payroll week ended (`late_take_back`, from the last 26 hours) |
| `hr.get_employee_record` history fields (`2026-10-19_0215`) | each `history` item keeps its old keys (`link` relative, `detail` joined, both unchanged until the redesigned table ships) and adds: bonus rows `bonus_kind`, `rule`, `visit_id`, `client_code`, `client_name`, `crew_size`, `shared_with` (others paid for the same visit), `note`, `decided_on` / `decided_time` / `recorded_on` (ET), `week_start` / `week_end`, `reverses_id`, `reversed_on`, `after_week_ended`, `counts_in_total` true, `admin_review_url`; rate rows (admins only) `rate_kind`, `previous_amount`, `first_rate`, `rate_stopped`, `note`, the ET dates, `counts_in_total` false, `admin_review_url` null. The change log names its source in plain words (`Changed outside the apps`, the app's name, `Another app`, `Not recorded`). Probe: `scripts/checks/hr_app/probe_history_fields.sql` |
| `hr.fn_admin_review_url(kind, visit_id, employee_id, date)` | the one place the Admin Review address lives for the HR App: `/review/<visit>` (NULL for a deleted visit), `/review-shift/shift-<emp>-<date>` (NULL with no shift review). Owner only, revoked from every role |

Both tables opt OUT of audit.logs on purpose (append-only, own who/when/why; audit.logs is readable by every signed-in
database role).

### `vehicles` — 4 rows

Grease tank and fuel tank are independent physical tanks on vacuum trucks. Grease capacity drives route/dump scheduling; fuel capacity is used (via `v_vehicle_telemetry_latest`) to compute diesel gallons from Samsara's `fuelPercent`.

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| name | TEXT NOT NULL UNIQUE | `Moises`, `Cloggy`, `David`, `Goliath` |
| make / model | TEXT | |
| year | INTEGER | |
| vin | TEXT UNIQUE | |
| license_plate | TEXT | |
| grease_tank_capacity_gallons | NUMERIC | Waste/vacuum tank (126–9000) |
| fuel_tank_capacity_gallons | NUMERIC | Diesel/gas tank (26–90). NULL for inactive vehicles. |
| status | TEXT | `ACTIVE`, `INACTIVE`, `OUT_OF_SERVICE`, `RETIRED` |
| notes | TEXT | |
| created_at, updated_at | TIMESTAMPTZ | |

### `jobs` — 493 rows

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| client_id | BIGINT FK → clients | |
| property_id | BIGINT FK → properties | |
| job_number | TEXT | |
| title | TEXT | |
| job_status | TEXT | `active`, `upcoming`, `completed`, `archived` |
| start_at / end_at | TIMESTAMPTZ | |
| total | NUMERIC(12,2) | |
| quote_id | BIGINT FK → quotes | |
| notes | TEXT | |
| created_at, updated_at | TIMESTAMPTZ | |

### `visits` — 4705 rows · central operations table

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| client_id | BIGINT FK → clients | |
| property_id | BIGINT FK → properties | |
| job_id | BIGINT FK → jobs | Nullable |
| vehicle_id | BIGINT FK → vehicles | Nullable; 1505 of 2208 visits resolved |
| visit_date | DATE | |
| start_at / end_at / completed_at | TIMESTAMPTZ | |
| duration_minutes | INTEGER | MEASURED time on site (GPS), not the scheduled length. Written by the time on site functions; see time_on_site_source |
| time_on_site_source | TEXT | Which rule wrote the time: `gps_150m_cluster`, `gps_150m_any_truck`, `stop_at_completion`, `dump_site_dwell`, `review`, `reviewed_blank` (CHECK `visits_time_on_site_source_chk`); NULL = written before 2026-10-13_2020. Cleared with the time when a visit is reopened (trigger `trg_zz_clear_time_on_site_on_reopen`), except review / reviewed_blank |
| title | TEXT | |
| service_type | TEXT | Nullable. The catalogue taxonomy: `Pumping`, `Cleaning`, `Warranty of Drainage`, `Unclogging`, `Camera Inspection`, `Dye Test`, `Assessment`, `Labor`, `Parts`, `Labor BUS`, `Dump Offload`. Enforced by `visits_service_type_chk`. **NULL is legal and honest** (206 rows) — it means not derivable, never "default to Pumping". ⚠ Was `GT`/`CL`/`WD`/`LS` until 2026-08-03; `AUX`/`HYDROJET`/`CAMERA`/`EMERGENCY` were documented here but never existed in the data. See [reference/service-type-vocabulary.md](reference/service-type-vocabulary.md). |
| visit_status | TEXT | CHECK domain = `scheduled`, `completed`, `cancelled`, `skipped` (2026-07-03). `skipped` = deliberately not serviced this cycle (e.g. client temporarily closed) but kept for the record + removed from Jobber — set via `skip_visit()`/`unskip_visit()`; see migration `2026-07-03c_skip_visit_status.sql`. |
| skip_reason | TEXT | Why a visit was skipped (only when `visit_status='skipped'`). Set by `skip_visit()`, cleared by `unskip_visit()`. NOT pushed to Jobber. |
| actual_arrival_at / actual_departure_at | TIMESTAMPTZ | GPS enrichment from Samsara |
| is_gps_confirmed | BOOLEAN | DEAD: no writer, false on every row (2026-10-13). Exposed in 5 views; reuse or drop is open |
| invoice_id | BIGINT FK → invoices | |
| truck | TEXT | **Intentional denorm** — historical truck name (see ADR 004) |
| completed_by | TEXT | **Intentional denorm** — historical attribution |
| created_at, updated_at | TIMESTAMPTZ | |

**Derived field:** `is_complete` = `(visit_status = 'COMPLETED')` — computed in `visits_with_status` and `ops.v_route_today`, not stored ([ADR 010](decisions/010-drop-stored-derived-columns.md)).

### `visit_assignments` — 1,677 rows

**PK:** `(visit_id, employee_id)` composite — true M:N.

| Column | Type | Notes |
|---|---|---|
| visit_id | BIGINT FK → visits | |
| employee_id | BIGINT FK → employees | |

Covers 1,398 unique visits and 14 unique employees. Populated by `scripts/populate/populate.js` during the initial v2 load (fixup pass 5 that resolved `visits.completed_by` text against `employees.full_name`). An earlier version of this doc claimed 0 rows with a rate-limit blocker — that was stale from mid-build.

### `invoices` — 1557 rows

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| client_id | BIGINT FK → clients | |
| job_id | BIGINT FK → jobs | |
| invoice_number | TEXT | |
| subject | TEXT | |
| subtotal / tax_amount / total | NUMERIC(12,2) | |
| outstanding_amount / deposit_amount | NUMERIC(12,2) | |
| invoice_status | TEXT | CHECK `invoices_invoice_status_chk`: `draft`, `awaiting_payment`, `paid`, `past_due`, `bad_debt`, `sent_not_due`, `destroyed`, `voided` (added 2026-09-25; the old `sent` / `void` / `overdue` list here was never the stored vocabulary). Read from Jobber at API 2026-09-09 by `webhook-jobber` and `sync-jobber-invoice-drift`; at 2026-04-16 a voided invoice reads `awaiting_payment`. Table audited (`audit_invoices`) since 2026-09-25 |
| due_date | DATE | |
| sent_at / paid_at | TIMESTAMPTZ | `paid_at` = Jobber's `receivedDate` (filled since 2026-11-14 by `sync_jobber_invoice_extras`; empty before) |
| discount_amount | NUMERIC(12,2) | 2026-11-14 |
| tax_label | TEXT | 2026-11-14: the tax rate's name; "CC Fees ..." is the card fee, not a sales tax |
| viewed_at | TIMESTAMPTZ | 2026-11-14: viewed in the client hub |
| voided_at / void_reason | TIMESTAMPTZ / TEXT | 2026-11-14: the void date and code, lowercased |
| created_at, updated_at | TIMESTAMPTZ | |

### `payments`, `payment_allocations`, `payouts`, `payout_lines` (2026-11-14, the payments copy)

Every Jobber money event and bank payout, kept current by `webhook-jobber` and `sync-jobber-payments`. RLS on, no
policy, no grant to anon / authenticated / service_role: read only through `client.list_payments`,
`client.payment_months`, `client.get_payment`, `client.get_invoice_payments` (Client App at View). Audited. Columns,
vocabularies and rules: [reference/payments-copy.md](reference/payments-copy.md).

### `quotes` — 151 rows

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| client_id | BIGINT FK → clients | |
| property_id | BIGINT FK → properties | |
| quote_number | TEXT | |
| title | TEXT | |
| subtotal / tax_amount / total / deposit_amount | NUMERIC(12,2) | |
| quote_status | TEXT | `draft`, `awaiting_response`, `approved`, `rejected`, `converted` |
| sent_at / approved_at / converted_to_job_at | TIMESTAMPTZ | since 2026-11-14 from Jobber `sentAt` and `lastTransitioned` (`sent_at` held the CREATION time before) |
| viewed_at | TIMESTAMPTZ | 2026-11-14: viewed in the client hub |
| created_at, updated_at | TIMESTAMPTZ | Audited (`audit_quotes`) since 2026-11-14 |

### `line_items` — 565 rows

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| job_id | BIGINT FK → jobs | Mutually exclusive with quote_id |
| quote_id | BIGINT FK → quotes | |
| name / description | TEXT | |
| quantity | NUMERIC | |
| unit_price / total_price | NUMERIC(12,2) | |
| taxable | BOOLEAN | |
| created_at, updated_at | TIMESTAMPTZ | |

### `inspections` — 247 rows

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| vehicle_id | BIGINT FK → vehicles | |
| employee_id | BIGINT FK → employees | |
| shift_date | DATE | The ET date the FORM was filed. 🛑 A night shift's POST carries the NEXT day, so this is not the shift's date: which PRE and POST make one shift, and its date, is `public.v_inspection_shifts` (2026-10-21_1553). |
| inspection_type | TEXT | `PRE`, `POST` |
| submitted_at | TIMESTAMPTZ | |
| sludge_gallons | INTEGER | |
| water_gallons | INTEGER | POST only |
| gas_level | TEXT | |
| is_valve_closed | BOOLEAN | |
| has_issue | BOOLEAN | |
| issue_note | TEXT | |
| created_at, updated_at | TIMESTAMPTZ | |

### `notes` — 0 rows

Free-form text notes, scoped to a client and optionally to a visit / property / job. `body` is the note text; the photos that came with a Jobber-migrated note live in `photo_links` (routed to the classified parent entity, not the note, per [ADR 009](decisions/009-unified-photos-architecture.md)).

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| client_id | BIGINT FK → clients | Always set |
| visit_id | BIGINT FK → visits | Set when note triangulates to a visit |
| property_id | BIGINT FK → properties | Set when note scoped to a specific location |
| job_id | BIGINT FK → jobs | Set when attached to a Job (not Visit) |
| body | TEXT NOT NULL | |
| author_employee_id | BIGINT FK → employees | |
| author_name | TEXT | Intentional denorm fallback for unresolvable historical users |
| note_date | TIMESTAMPTZ NOT NULL | Original note timestamp — load-bearing for visit triangulation |
| source | TEXT NOT NULL | `user` / `jobber_migration` / `fillout_migration` / `ai` / `system` |
| tags | TEXT[] | Optional — `warning`, `payment`, `derm`, `access`, etc. |
| created_at, updated_at | TIMESTAMPTZ | `updated_at` trigger-managed |

### `photos` — 0 rows · intrinsic photo metadata

Unified photo storage record. One row per actual file in Supabase Storage. See [ADR 009](decisions/009-unified-photos-architecture.md).

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| storage_path | TEXT UNIQUE NOT NULL | Path inside Supabase Storage bucket |
| thumbnail_path | TEXT | Auto-generated thumbnail (if exists) |
| file_name | TEXT | Original filename on upload |
| content_type | TEXT | `image/jpeg`, `image/png`, etc. |
| size_bytes | BIGINT | |
| width_px / height_px | INTEGER | |
| exif_taken_at | TIMESTAMPTZ | From EXIF if available (may differ from `uploaded_at`) |
| exif_latitude / exif_longitude | NUMERIC | |
| exif_device | TEXT | `"iPhone 14 Pro"` etc. |
| uploaded_by_employee_id | BIGINT FK → employees | |
| uploaded_at | TIMESTAMPTZ | |
| source | TEXT | `app` / `jobber_migration` / `fillout_migration` / `admin` |
| created_at | TIMESTAMPTZ | |

### `photo_links` — 0 rows · polymorphic bridge

One photo can attach to many entities with different roles.

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| photo_id | BIGINT FK → photos (ON DELETE CASCADE) | |
| entity_type | TEXT | `visit` \| `property` \| `inspection` \| `note` \| `vehicle` |
| entity_id | BIGINT | Polymorphic — points at the table named by `entity_type` |
| role | TEXT | Semantics depend on `entity_type` (see below) |
| caption | TEXT | Per-link caption. ⚠ **OVERLOADED for `entity_type='job_frequency_change'`: it holds the GoTrue-verified UPLOADER EMAIL, not a caption** (2026-08-17). Do not render it as prose for that kind, and do not assume it is free text when writing a generic photo UI. Why it is not on `photos`: `uploaded_by_employee_id` is NULL for 3 of the 6 accounts that pass the staff gate (no `employees` row), and `audit.logs` carries an email on only 13 of 4,138 `photo_links` rows because these are service-key writes with no PostgREST claims — so both obvious attribution sources fail. `photo_links` is audited; `photos` is not. See `Building Apps/Client App/CLAUDE.md` item 2k. |
| created_at | TIMESTAMPTZ | |

**Unique:** `(photo_id, entity_type, entity_id, role)`

**Role vocabulary by entity type:**

| entity_type | Valid roles |
|---|---|
| `visit` | `before`, `after`, `grease_pit`, `damage`, `derm_manifest`, `address`, `remote`, `other` |
| `property` | `overview`, `access`, `grease_trap_location`, `manhole`, `other` |
| `inspection` | `dashboard`, `cabin`, `cabin_left`, `cabin_right`, `front`, `back`, `left_side`, `right_side`, `sludge_level`, `water_level`, `derm_manifest`, `derm_address`, `closed_valve`, `remote`, `boots`, `hose_extensions`, `truck_off_switch`, `expense_receipt`, `issue`, `tires`, `other` |
| `note` | `attachment` |
| `vehicle` | `general` |

> ⚠ **The `inspection` row was WIDENED 2026-09-23 and the original list was wrong in both
> directions.** It omitted seven roles that live data had been using for months (`left_side`,
> `right_side`, `cabin_left`, `cabin_right`, `closed_valve`, `remote`, `expense_receipt`) and listed
> `boots` as if unused when the Pre Shift Inspection form asks for it on every shift. Two values are
> genuinely new, added when that form was wired to `fillout-inspection`: `hose_extensions` and
> `truck_off_switch`, which were previously collapsed into `other` and are two different checks.
> `tires` is the only entry here no form asks for. **The list is maintained against measured
> `photo_links` data plus the live form fields, so a new role goes in here in the same change that
> starts writing it.** Workings:
> [docs/reference/fillout-inspection-intake.md](reference/fillout-inspection-intake.md) section 6.

Enforced in app layer; not a DB CHECK constraint (vocabulary may evolve).

### `expenses`: DROPPED 2026-04-30 (history; see "Dropped tables")

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| expense_date | DATE | |
| amount | NUMERIC(12,2) | |
| description | TEXT | |
| category | TEXT | `Fuel`, `Maintenance`, `Dump Fee`, `Supplies`, `Tools`, `Other` |
| vendor_name | TEXT | |
| vehicle_id | BIGINT FK → vehicles | |
| employee_id | BIGINT FK → employees | |
| receipt_url | TEXT | |
| created_at, updated_at | TIMESTAMPTZ | |

### `derm_manifests` — 379 rows · 2026-only

> Pre-2026 manifests (598 rows, 2025 service dates from the 2026-04-29 Airtable backfill) were backed up + hard-deleted 2026-06-01 (`docs/backups/derm_manifests_2025_backup_2026-06-01.json`, local only since 2026-10-05: not in the repo, verified copy in the workspace-level `backups/2026-10-05_supabase_public_cleanup/`) per Fred — the DB now holds only 2026-forward DERM data.

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| client_id | BIGINT FK → clients | |
| gdo_id | BIGINT FK → gdos (ON DELETE SET NULL) | 🛑 **FROZEN since 2026-11-14, do not read or write.** Two one-time fills only (2026-05-19/20, 2026-08-24); a manifest's permits are its client's ACTIVE GDO permits, worked out on read (`2026-11-14_0100_derm_manifest_permit_on_read.sql`). |
| service_date | DATE | |
| dump_ticket_date | DATE | |
| white_manifest_number | TEXT | Miami-Dade only (e.g. `481xxx`, `824xxx`). NULL for Broward + Palm Beach manifests. |
| yellow_ticket_number | TEXT | Broward + Palm Beach (e.g. `294xxx`, `305xxx`). Septage Receiving receipt — those jurisdictions don't issue a white manifest. |
| manifest_images | JSONB | |
| address_images | JSONB | |
| sent_to_client | BOOLEAN | |
| sent_to_city | BOOLEAN | |
| notes | TEXT | **NEW 2026-06-01** — ops annotation (damaged/lost paper manifest, known accepted doc gaps). Not synced from Airtable; exposed via `derm.manifests` + `derm.manifest_health`. |
| derm_address_no | BIGINT | **NEW 2026-06-01** — sequential DERM Address sheet number (`next_derm_address_id()`, starts 1000) printed on the generated PDF. Per dump-ticket sheet → written to all sibling rows on final generation. Indexed; exposed via `derm.manifests`/`derm.manifest_health` for search. |
| created_at, updated_at | TIMESTAMPTZ | |

> `public.disposal_facilities` gained a **`county`** column 2026-06-01 (`Miami-Dade`/`Broward`, NULL for non-DERM-WWTP) for the DERM Tracker facility dropdown; the Broward WWTP `Water and Wastewater Services` was added. New seq `public.derm_address_seq` (start 1000) + RPC `public.next_derm_address_id()` (service_role/authenticated execute).

### `manifest_visits` — 1079 rows

**PK:** `(manifest_id, visit_id)` composite — true M:N. One manifest can cover multiple stops on the same dump trip.

### `routes`: DROPPED 2026-04-30 (history; see "Dropped tables")

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| client_id | BIGINT FK → clients | |
| status | TEXT | `Todo`, `In Progress`, `Done`, `Cancelled` |
| assignee | TEXT | Legacy — use `employee_id` for new reads |
| zone | TEXT | |
| route_date | DATE | |
| vehicle_id | BIGINT FK → vehicles | |
| employee_id | BIGINT FK → employees | |
| notes | TEXT | |
| created_at, updated_at | TIMESTAMPTZ | |

### `route_stops`: DROPPED 2026-04-30 (history; see "Dropped tables")

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| route_id | BIGINT FK → routes | |
| client_id | BIGINT FK → clients | |
| property_id | BIGINT FK → properties | |
| service_type | TEXT | |
| stop_order | INTEGER | |
| wanted_date | DATE | |
| status | TEXT | |
| created_at | TIMESTAMPTZ | |

### `receivables`: DROPPED 2026-04-30 (history; see "Dropped tables")

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| client_id | BIGINT FK → clients | |
| amount_due | NUMERIC(12,2) | |
| status | TEXT | `Open`, `Contacted`, `Payment Plan`, `Resolved` |
| assignee | TEXT | |
| notes | TEXT | |
| created_at, updated_at | TIMESTAMPTZ | |

### `leads` — DROPPED 2026-04-30 (history only; the frozen-leads schema `leads` is a different thing, see below)

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| converted_client_id | BIGINT FK → clients | NULL until converted |
| contact_name / company_name | TEXT | |
| phone / email | TEXT | |
| address / city / state / zip | TEXT | |
| lead_source | TEXT | `website`, `referral`, `jobber`, `cold_call`, `other` |
| lead_status | TEXT | `new`, `contacted`, `qualified`, `quoted`, `converted`, `lost` |
| notes | TEXT | |
| first_contact_at / converted_at | TIMESTAMPTZ | |
| created_at, updated_at | TIMESTAMPTZ | |

### `vehicle_telemetry_readings` — 0 rows · 3NF append-only

Every column is a direct observation of `(vehicle_id, recorded_at)`. No derived columns — `fuel_gallons` is computed on read in `v_vehicle_telemetry_latest` via JOIN to `vehicles.fuel_tank_capacity_gallons`, not stored.

Renamed from `vehicle_fuel_readings` on 2026-04-14 (table already stored odometer + engine state; name was lying). Dropped stored `fuel_gallons` at same time (was a 3NF violation: transitive dep via `fuel_tank_capacity_gallons`).

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| vehicle_id | BIGINT FK → vehicles | |
| fuel_percent | NUMERIC | Direct observation |
| odometer_meters | BIGINT | Direct observation |
| engine_state | TEXT | `On`, `Off`, `Idle` |
| engine_hours_seconds | BIGINT | Lifetime engine seconds; ÷ 3600 for hours |
| recorded_at | TIMESTAMPTZ | Samsara observation timestamp |
| created_at | TIMESTAMPTZ | |

### `entity_source_links` — 10,117 rows

THE cross-system ID tracking table. Replaces ALL source-prefixed columns. See [ADR 002](decisions/002-entity-source-links.md).

| Column | Type | Notes |
|---|---|---|
| id | BIGSERIAL PK | |
| entity_type | TEXT | `client`, `property`, `job`, `visit`, `invoice`, `quote`, `employee`, `vehicle`, … |
| entity_id | BIGINT | FK to the entity's id (not enforced — polymorphic) |
| source_system | TEXT | `jobber`, `airtable`, `samsara`, `fillout` (and `bsi` for `source_record` rows, below). `airtable` rows are frozen history (Airtable retired 2026-07-24); read the CHECK for the current list |
| source_id | TEXT | The ID in the source system |
| source_name | TEXT | Human-readable name from source (debugging) |
| match_method | TEXT | `code_exact`, `name_fuzzy`, `manual`, `api_webhook` |
| match_confidence | NUMERIC(3,2) | 0.00 – 1.00 |
| synced_at | TIMESTAMPTZ | |
| created_at | TIMESTAMPTZ | |

**Unique:** `(entity_type, entity_id, source_system)` and `(entity_type, source_system, source_id)`

**Lookup patterns:**

```sql
-- Find Jobber ID for a client
SELECT source_id FROM entity_source_links
WHERE entity_type = 'client' AND entity_id = 42 AND source_system = 'jobber';

-- Resolve our client from a Jobber webhook
SELECT entity_id FROM entity_source_links
WHERE entity_type = 'client' AND source_system = 'jobber' AND source_id = 'JOB_123';
```

Since `2026-11-03_1700` the entity_type CHECK also allows `source_record` (a `leads.source_records` row; source_system =
the feed, e.g. `bsi`; source_id = its id there, e.g. a BSI Online property id). Signed-in staff never see these rows:
the Client App's pass-through `client.entity_source_links` leaves them out since `2026-11-03_1848`. `service_role`
still reads them in this table, so since `2026-11-03_2039` they carry no label (`source_name` is NULL; the label stays in
the private payload). Any new generic reader of this table must filter `entity_type`.

---

## Schema `leads`: frozen leads (2026-11-03, ADR 020, Trello #165 / #166)

Private: not exposed to the API; no API role (anon, authenticated, service_role) reads its tables or views or runs its
functions (service_role: the three pure helpers). postgres, `db_backup_reader` (the backup; its default privileges in
`leads` cover views too) and Supabase's platform roles read everything, as everywhere. Migrations `2026-11-03_1700`
(tables), `_1730` (functions, views), `_1800` (view speed), `_1848_leads_privacy_fixes`,
`_2039_leads_label_mask_and_quiet_load`. Loaded 2026-11-03: 431 BSI Online properties of the City of Boca Raton FOG
program.

| Table | Grain | Key columns | Audit |
|---|---|---|---|
| `leads.establishments` | one restaurant | `property_id` (FK properties; set = it IS that property of ours; one ACTIVE per property), `status` ACTIVE / INACTIVE | yes |
| `leads.source_records` | one outside record | `establishment_id`; its id in the source lives in `entity_source_links` (`source_record`) | yes |
| `leads.source_versions` | what the source said, append-only | PK (`source_record_id`, `fetched_at`), `last_seen_at`, `payload` jsonb (private: CCN and contacts) | no (machine landing) |
| `leads.match_decisions` | one decision, insert-only | `property_id`, `source_record_id` or `absent_from`, `verdict` same / different / absent, `seen_version_at`, `reason`, `decided_by` | no (who / why are columns) |

Functions (postgres-only): `leads.ingest(source, run_started_at, records, file)` (the only creator of records,
versions and their source links; no label copy in the link since `_2039`), `leads.ingest_quiet(source text,
run_started_at text, records text, file text, dry_run boolean default true)` (the loader's only entry,
`scripts/leads/load_bsi.mjs`; text arguments since `_2039`, cast inside its handler; `lock_timeout` 500 ms; calls
`ingest` and returns every error, a cancel included, as data, so the statement carrying the payload does not fail and is
not logged, except by `auto_explain` when it runs 10 s or more; a dry run undoes itself inside the database),
`leads.decide_client(property, verdict, reason, by, record, absent_from)` (the only writer of decisions and of
`establishments.property_id`; it also moves records between restaurants). Helpers `fn_street_key`, `fn_name_key`,
`fn_bsi_date` (service_role EXECUTE, used by the views).

Views: private `leads.v_src_bsi` (newest BSI version, typed, CCN and contact included), `leads.v_client_candidates`
(same city AND (same street key OR a name score of at least 0.8)), `leads.v_establishment_state` (`lead_state`: frozen /
needs_review / client / warm / former_client), `leads.v_bsi_contact_names` (every BSI contact name as
`leads.fn_name_key`, for the mask below). For Viktor, SELECT for service_role (and `db_backup_reader`), never anon or
authenticated, no CCN, contact email or phone, and a BSI value blank when it is a contact's name: `owner_company`
(`_1848`) and the BSI label, `name` / `source_name` (`_2039`); his first read is not tested yet:
`public.v_frozen_leads` (one row per frozen restaurant: interceptors, external interceptors, overdue, next pump due,
days overdue, last pumped), `public.v_lead_interceptors` (one row per BSI interceptor, every state; BSI property and
interceptor ids for the filing bot), `public.v_lead_review` (client_candidate / client_without_source_record /
client_record_changed). Integrity check: `scripts/checks/leads_integrity.sql`.

---

## System / ops tables

### `sync_log`
Execution history for batch operations. One row per sync run. `sync_source`, `started_at`, `finished_at`, `rows_inserted/updated/errored`, `duration_seconds`, `status`, `error_details` (JSONB).

### `sync_cursors`
Per-entity incremental cursors (e.g. `"visits"` → `last_synced_at`). PK is the entity name.

### `webhook_events_log`
Every webhook payload we receive, pass/fail/error. `source_system`, `event_type`, `event_id`, `payload` (JSONB), `entity_type`, `entity_id`, `status` (`received`/`processed`/`failed`), `error_message`, `processing_ms`, `processed_at`. Primary observability surface for webhook drift.

### `health_alert_state`
Watchdog bookkeeping for the health escalation email, one row per (check, item): `first_seen_at`,
`last_seen_at`, `last_alerted_at`, `alert_count`, `resolved_at`, and a time-boxed
`acknowledged_until` + `ack_reason` + `ack_by`. ⚠ `acknowledged_until` is deliberately a TIMESTAMP
and never a boolean: there is no permanent mute, because a permanently silenced problem is an
unknown problem. Deliberately NOT audited (an audit row per open item per day would bury
`audit.logs`). Added `2026-08-24_1820`.

### `derm_portal_requeue`
Append-only record of an operator deciding to retry a DERM portal filing that gate 3 of
`v_derm_portal_queue` is holding: `manifest_id`, `gdo_id` (NULL = every permit on the manifest),
`requeued_at`, `reason` (required), `requested_by`. Exists because that gate re-opens only when a
DATABASE timestamp moves, so a fix made at the county is structurally invisible to it. Written via
`fn_requeue_derm_portal()`, never by hand. Self-limiting: a fresh failure lands newer than the marker
and the gate closes again. The table IS the audit trail, so it is deliberately not audited.
Added `2026-08-24_1900`.

### `webhook_tokens`
OAuth credentials for each source system. PK is `source_system`. `access_token`, `refresh_token`, `client_id`, `client_secret`, `expires_at`. Refreshed automatically by the Edge Functions.

---

## Views

### public schema views

Since `2026-10-02_1414_retire_service_configs_readers.sql`, `client_services_flat`, `clients_due_service`, `visits_with_status` and the `ops` / `customer` / `client` / `derm` views that read `service_configs` read `public.v_client_agreement_services` (the agreement jobs) instead; `service_configs` itself was dropped on 2026-10-05. The purposes below still hold; read "`service_configs`" in them as that view.

| View | Purpose |
|---|---|
| `client_services_flat` | Pivoted GT/CL/WD columns from 3NF `service_configs` back to flat layout for Diego/Aaron daily lookup. |
| `clients_due_service` | Overdue and due-soon clients for scheduling. **Most operationally critical view.** |
| `driver_inspection_status` | Daily PRE/POST compliance check. Handles overnight shifts (10pm–3am). |
| `manifest_detail` | DERM manifests with client info and linked visit count. |
| `v_vehicle_telemetry_latest` | Latest telemetry snapshot per vehicle. Computes `fuel_gallons_computed` on read from `vehicles.fuel_tank_capacity_gallons`; derives `odometer_miles`, `engine_hours`, `minutes_ago`. |
| `visits_recent` | Last 30 days of visits with client context. |
| `visits_with_status` | Visits enriched with derived status fields. |

### customer schema views (Field Portal, customer-facing)

Defined in `docs/migrations/2026-05-14c_customer_schema.sql` and incrementally
re-shaped by later `2026-05-*_customer_*` migrations. Read by the Field Portal
Lovable app (`fp.unclogme.app`) via PostgREST. ⚠ It was the anon role until summer 2026; measured
2026-08-10, every `customer.*` view grants SELECT to `authenticated` and `service_role` only, and
since `2026-10-21_1624` anon holds nothing on any table or view in the app schemas (Supabase
`CLAUDE.md`, "`anon` READS NOTHING TODAY").

| View | Purpose |
|---|---|
| `customer.work_orders` | Per-visit work-order shape — driver, truck, manholes, DERM manifest #, jurisdiction, `wwtp_receipt_url` (white manifest form). `derm_manifest_url` is **always NULL** as of 2026-05-27 (Path C v2 — dump-run address sheet is multi-client by design; see ADR 017). `id` is `visits.public_id` (random base62, IDOR-safe). |
| `customer.wo_photos` | Before/after/extra photos per work order. |
| `customer.inspection_items` | POST-inspection items (valve closed, issues) surfaced per visit. |
| `customer.recommendations` | Visit-level recommendations (per `visit_recommendations`). |
| `customer.scheduled_visits` | Upcoming scheduled visits per client. |

### derm schema views

⚠ **NOT AN EXHAUSTIVE LIST.** The `derm` schema holds **31** views as of 2026-08-24 (stamp-studio,
manifest-health, GDO-report and compatibility views). Only the ones with a rule worth stating are
documented here; enumerate the rest from `pg_class` rather than trusting this table to be complete.

| View | Purpose |
|---|---|
| `derm.v_lwt_monthly_rows` | **One row per PICKUP ACTIVITY**, for Jonathan's Miami-Dade Liquid Waste Transporter monthly filing, served by `rpa-derm-monthly`. Added `2026-08-24_1730`. |
| `derm.visits` | The DERM Tracker's visit list and visit page. 🛑 `gdo_number` is EVERY ACTIVE `GDO-<number>` permit of the client, sorted, joined ", " (NULL when none), the same rule as `public.dump_visit_gdo_numbers` and `ops.v_calendar_visit.gdo_permits`; it was the first permit by id until `2026-10-21_1715` (Trello YAAcQNtJ). Check: `scripts/checks/gdo_permit_sets_agree.sql`. |
| `derm.v_manifest_link_date_conflicts` | Manifest links that assert something physically impossible: the pickup is dated after its own offload, or the visit backing it is not marked completed. `conflict_kind` distinguishes them. Added `2026-08-24_1510`. |

**`v_lwt_monthly_rows`, the three things that will bite you:**

1. **Its grain is the ACTIVITY, not the ticket.** `in_scope` = *this pickup was in Dade OR this
   ticket offloaded in Dade*, and mixed-county tickets are real: 20 of them in 2026. Aggregating to
   the ticket before filtering over-reports; filtering on the offload county alone under-reports by
   11 tickets / 53 activities.
2. **`pickup_date` is `visits.visit_date`.** `derm_manifests.service_date` is a misnomer holding the
   DUMP date (632 of 669 live manifests identical, measured 2026-08-25 -- this grows), so reading it would make every pickup
   equal its own offload. The migration's VERIFY asserts against exactly that.
3. **`gallons` (changed 2026-09-18, `2026-09-18_1455`)**: NULL on every row of a Miami-Dade-offload
   (white) ticket; on a ticket offloaded outside Miami-Dade (yellow) the grease trap CAPACITY of the
   visit's property (`properties.grease_trap_size_gallons`, 0 read as empty), else the client's
   Pumping `service_configs.equipment_size_gallons::integer`, else NULL. `gallons_source` (column 22,
   text) names the arm: `grease_trap_size` / `service_config_size` / NULL, null exactly when gallons
   is. We still store no measured volume per load. Decided by Yan (gallons per client on Dade pickups
   dumped in Broward, paying the Dade fee). Never fill white rows: the consumer takes any non-null
   row value over the county invoice.
   🛑 **The filed quantity is NOT the truck capacity and is NOT resolved from the decal on our
   side.** That claim was an inference, it was in this file, the API reference, two code comments
   and the view's own comment, and it was retracted on 2026-08-26 against Jonathan's invoice:
   ticket 828837 is Moises, decal C1184, capacity 9,000 on our side (3,840 since the LM11
   measurement), and the county billed **3,800**. ⚠ Corrected again 2026-09-18: that 3,800 is a
   per-decal constant hand-written as "approximately" on the WWTP receipt (July filed as exactly
   7 x 3,800 + 8 x 2,000), not a plant measurement. `truck_capacity_gallons` is an internal fleet
   fact served for sanity-checking a load, and nothing on the form is computed from it or from
   `truck_decal`, which is a permit number.

Not granted to `anon` or `authenticated`: `service_role` only, because it is read through an edge
function that authenticates with `x-rpa-key`.

**`v_manifest_link_date_conflicts`** is the detector for the class of bug where a link is legal when
written and becomes impossible later. `trg_ac_link_visit_not_after_dump` fires only on writes to
`manifest_visits` but reads `visits.visit_date` and `derm_manifests.dump_ticket_date`, so either
source moving afterwards breaks the invariant silently. Its `visit_not_completed` kind is the only
thing that catches an automated reconciler reversing a completion on a linked visit, which is how
ticket 830673 / visit 6756 broke on 2026-07-29. `rpa-derm-monthly` surfaces it as
`data_quality.conflicts`; the rows are never filtered out of the report. Same grant: `service_role` only.

### ops schema views (8 operational reporting views)

Defined in [`../scripts/ops_views/`](https://github.com/webunclogmecom/supabase/tree/main/scripts/ops_views). Read by the operations team for daily reporting.

| View | Rows | Purpose |
|---|---|---|
| `ops.v_ar_aging` | 92 | A/R aging buckets by client — which outstanding invoices are 30/60/90+ days late |
| `ops.v_derm_compliance` | 6 | DERM compliance status — tracks clients overdue on GDO-mandated 90-day service intervals |
| `ops.v_driver_kpi` | 25 | Per-driver KPIs — visits completed, manifest accuracy, safety score (when Samsara telemetry populates) |
| `ops.v_gdo_expiry` | 6 | GDO permit expiration tracking — permits expiring within the near future |
| `ops.v_revenue_summary` | 13 | Revenue roll-up by month / service type |
| `ops.v_route_today` | — | Today's route with full visit + client + contact + crew context (joined across 8 tables) |
| `ops.v_service_due` | — | Overdue and due-soon clients (like `clients_due_service` but with `actual_last_visit` fallback from the visits table when `service_configs.last_visit` is stale) |
| `ops.v_truck_utilization` | 4 | Per-vehicle utilization over the last 30 days — visits, unique clients, hours onsite, attributed revenue |

---

## Client-App job-status lifecycle RPCs (2026-09-01)

This reference is table/view-focused; RPCs are documented in their migration headers. These are indexed
here so a schema grep finds them. Full as-built contract: [`reference/client-job-status-lifecycle.md`](reference/client-job-status-lifecycle.md).

| Object | Signature | What |
|---|---|---|
| `client.preview_job_action` | `(p_client_id bigint, p_job_id bigint, p_action text) → jsonb` | READ-ONLY describer that builds each Client-App job-action confirmation dialog (the job, the status transition, jobs-to-close, upcoming visits, archive/unarchive flags). Migration `2026-09-01_1630`. SECDEF; EXECUTE to authenticated + service_role. |
| `public.rewrite_job_line_items` | `(p_job_id bigint, p_lines jsonb) → void` | Atomic, advisory-locked per-job rewrite of a job's job-scope line items (kills the concurrent delete-then-insert duplication race). All three inbound writers route through it. Migration `2026-09-01_1620`. Empty array clears. service_role only since `2026-09-26_0018` (authenticated held EXECUTE until then). |
| `public.fn_jobber_resolve_job` | `(p_gid text, p_job_number text DEFAULT NULL, p_job_status text DEFAULT NULL) → TABLE(entity_id bigint, was_created boolean)` | Atomic find-or-create of a job by Jobber GID (per-GID advisory lock, re-read after the lock; the key is shared with `fn_record_client_job`). The shell row carries job_number AND job_status, so `jobs_active_job_number_uniq` refuses a live recycled number inside the function (shell + link roll back together); an archived import still succeeds; NULL status = the pre-2026-09-26 behaviour. The index is `WHERE job_number IS NOT NULL AND job_status NOT IN ('archived','destroyed')` since `2026-09-26_0358` (a job Jobber deleted frees its number; `closed` is still covered). SECDEF, `search_path=''`, service_role only. Migrations `2026-09-09_1230`, `2026-09-26_0313`, `2026-09-26_0358`. |
| `public.rewrite_invoice_line_items` / `public.rewrite_visit_line_items` | `(p_invoice_id \| p_visit_id bigint, p_lines jsonb) → void` | The same for invoice- and visit-scoped lines, used by webhook-jobber's handleInvoice / handleVisit (Jobber delivers webhooks in pairs; the old two-request delete-then-insert duplicated lines). Delete predicate `invoice_id = X` / `visit_id = X`, rows in array order, values as given. p_lines must be a JSON array (empty clears); anything else raises 22023. SECDEF, service_role only. Migration `2026-09-25_2350`. |
| `client.update_client_status` | `(p_client_id bigint, p_status text, p_reason text)` (3-arg) | Pre-existing. The 3-arg overload writes `clients.status` + pins `status_source='manual'` (the pin the `*/5` poll honours). The 2-arg overload only raises "a reason is now required". Called by `archive-client` / `unarchive-client` via the caller's JWT. |

---

## Unique & primary key constraints

| Table | Constraint | Type |
|---|---|---|
| `entity_source_links` | `(entity_type, entity_id, source_system)` | UNIQUE |
| `entity_source_links` | `(entity_type, source_system, source_id)` | UNIQUE |
| `photos` | `storage_path` | UNIQUE |
| `photo_links` | `(photo_id, entity_type, entity_id, role)` | UNIQUE |
| `client_contacts` | `(client_id, contact_role)` | UNIQUE |
| `service_configs` | `(client_id, service_type)` | UNIQUE |
| `vehicles` | `name` | UNIQUE |
| `vehicles` | `vin` | UNIQUE |
| `employees` | `full_name` | UNIQUE |
| `visit_assignments` | `(visit_id, employee_id)` | PK |
| `manifest_visits` | `(manifest_id, visit_id)` | PK |
| `sync_cursors` | `entity` | PK |
| `webhook_tokens` | `source_system` | PK |

---

## Row counts as of 2026-04-20

History, kept as the April baseline. The "Source of truth" column is that day's: Airtable was fully retired on 2026-07-24, `inspections` come from the Fillout forms through `fillout-inspection`, `derm_manifests` from the DERM Tracker, and `service_configs`, `expenses`, `routes`, `receivables` and `leads` no longer exist.

| Table | Rows | Source of truth |
|---|---|---|
| clients | 409 | Jobber (373) + Airtable-only (~36). Status normalized 2026-04-20 ('Recuring' → 'RECURRING'). |
| client_contacts | 519 | Normalized from clients |
| properties | 421 | Includes billing addresses |
| service_configs | 202 | Airtable (unpivoted). Dropped `next_visit` and `status` cols on 2026-04-20 — now view-computed. |
| employees | 34 | Merged across all sources |
| vehicles | 4 | Moises, Cloggy, David, Goliath |
| jobs | 493 | Jobber |
| quotes | 151 | Jobber |
| invoices | 1,557 | Jobber |
| line_items | 565 | Jobber |
| visits | 4,705 | 1,685 Jobber + 3,020 Airtable historical. Dropped `is_complete` col on 2026-04-20 — now view-computed. |
| visit_assignments | 1,677 | Populated via populate.js fixup pass (text-match on visits.completed_by → employees.full_name). 1,398 unique visits × 14 unique employees. |
| inspections | 247 | Fillout |
| expenses | 111 | Fillout |
| derm_manifests | 898 | Airtable |
| manifest_visits | 1,079 | Linked from 743/882 manifests |
| routes | 135 | Airtable |
| receivables | 45 | Airtable (past-due) |
| leads | 5 | Airtable |
| vehicle_telemetry_readings | 0 | Samsara webhook registration unblocked 2026-04-20; awaiting deploy of updated Edge Function |
| notes | 1,853 | Jobber migration complete 2026-04-21. 81% visit-scoped, 19% client-scoped. |
| photos | 8,019 | Jobber migration complete. 7,819 images + 176 videos + 24 PDFs = 9.3 GB in bucket `GT - Visits Images`. |
| photo_links | 8,019 | Polymorphic bridge. 7,066 to visit, 953 to note. |
| entity_source_links | 19,989+ | Cross-system. Grew ~10k from the Jobber migration (notes + photos). |
| jobber_oversized_attachments | 35 | Files > 50 MB that couldn't fit Supabase Pro bucket cap. Tracked for later recovery. |

See [docs/runbook.md](runbook.md#outstanding-population-gaps) for what each `0`-row gap is blocked on.
