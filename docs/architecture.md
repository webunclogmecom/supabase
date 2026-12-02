# Architecture

**Version:** v2. **Last full review (historical):** 2026-04-29 (post-repop / source-of-truth canonicalization). This document combines current code notes with historical design records. See the [README](../README.md) for current integration status.

---

## One-paragraph summary

Jobber webhooks, five-minute polling, and reconciliation jobs feed the Supabase warehouse. Samsara sends webhook events, and the repository includes telemetry polling code. Fillout provides shift inspections. The [README](../README.md) documents scheduled work in pg_cron and Railway, the retirement of Airtable, and the decision to drop Odoo.sh. Cross-system identifiers are stored in `entity_source_links`.

---

## Historical webhook data flow

```
┌──────────┐     event      ┌────────────────────┐   validate    ┌──────────────┐
│  Jobber  │ ─────────────▶ │  webhook-jobber    │ ───────────▶  │              │
└──────────┘                │  Edge Function     │               │              │
                            └────────────────────┘               │              │
┌──────────┐     event      ┌────────────────────┐   upsert      │              │
│ Airtable │ ─────────────▶ │  webhook-airtable  │ ───────────▶  │   Postgres   │
└──────────┘                │  Edge Function     │               │ (Supabase)   │
                            └────────────────────┘               │              │
┌──────────┐     event      ┌────────────────────┐   resolve     │              │
│ Samsara  │ ─────────────▶ │  webhook-samsara   │ ───────────▶  │              │
└──────────┘                │  Edge Function     │               │              │
                            └────────────────────┘               └──────┬───────┘
                                     │                                   │
                                     │ webhook log                       │
                                     ▼                                   │
                            ┌────────────────────┐                       │
                            │ webhook_events_log │ ◀─── observability ───┘
                            └────────────────────┘
```

The original design described this five-step pattern. Handler behavior varies by source:

1. **Validate webhook signature** (source-specific HMAC / bearer / query secret)
2. **Record webhook outcomes** in `webhook_events_log` where the handler uses the logging helper
3. **Resolve entity** via `entity_source_links` (find our local `entity_id` from `source_id`)
4. **Upsert to the normalized table** (idempotent, `ON CONFLICT` on natural keys)
5. **Upsert an entity link** where needed. The shared helper defaults `match_method` to `webhook`.

The [shared webhook logger](../supabase/functions/_shared/responses.ts) attempts to insert a row with the status supplied by the caller, defaulting to `received`. The Jobber handler supplies `processed` or `failed` for processing outcomes. For serialized JSON above 65,536 UTF-8 bytes, the helper replaces the payload with a marker containing `original_bytes`. Logging is best-effort.

---

## Historical source-system notes

This section records earlier integration decisions and point-in-time details. See the [README](../README.md) for current source ownership and scheduling.

> **Trust hierarchy** (revised 2026-04-29 — see [ADR 011](decisions/011-source-of-truth-canonicalization-2026-04-29.md)):
> - **Jobber + Samsara = 100% canonical.** Every overlapping field, Jobber/Samsara wins.
> - **Airtable = 100% trusted ONLY for `derm_manifests` + `inspections` (PRE-POST table).**
> - **Airtable = best-effort enrichment** (because no alternative source exists) for: `service_configs` (frequencies, prices, GDO permits), client contacts, property zone/access fields.
> - **Dropped sources (2026-04-29)**: Airtable `Drivers & Team`, `Past due`, `Route Creation`, `Leads`. Fillout entirely (inspections moved to Airtable PRE-POST; expenses live in Ramp).

### Jobber — 100% canonical (identity + billing + visits)

- **API:** GraphQL, OAuth 2.0
- **Endpoint:** `https://api.getjobber.com/api/graphql`
- **Receiver:** `supabase/functions/webhook-jobber/index.ts`
- **Sunset:** May 2026 — replaced by Odoo.sh CRM
- **Owns:** clients (identity, name, address, contacts), properties, jobs, visits, invoices, line_items, quotes, notes/photos, employees (office/admin via Jobber users), payment status
- **Webhook events consumed:** `CLIENT_CREATE/UPDATE/DESTROY`, `JOB_*`, `VISIT_*`, `INVOICE_*`, `QUOTE_*`, `PROPERTY_*`
- **Rate limits:** 2,500 req / 5 min (DDoS), plus a 10,000-point GraphQL query-cost budget restored at 500/sec. [Details ›](integration.md#jobber-rate-limits)

### Samsara — 100% canonical (fleet, drivers, GPS)

- **API:** REST
- **Endpoint:** `https://api.samsara.com`
- **Receivers:**
  - Webhook (`supabase/functions/webhook-samsara/index.ts`) — receives address/driver/alert events. 6 webhook subscriptions registered, 296+ events processed.
  - Polling cron (`scripts/sync/cron_samsara_telemetry.js`, `.github/workflows/samsara-poll.yml`) — pulls `/fleet/vehicles/stats?types=engineStates,fuelPercents,obdOdometerMeters,gps` every 10 minutes. Vehicle stats are NOT available via webhook on Samsara's side (polling is the only mechanism).
- **Sunset:** Never — Samsara is permanent ([ADR 007](decisions/007-samsara-permanent.md))
- **Owns:** vehicles, drivers (field staff), GPS/telemetry (`vehicle_telemetry_readings`), geofences, harsh events, DVIR submissions
- **Telemetry table** (`vehicle_telemetry_readings`): one row per vehicle per cron fire. Columns include `fuel_percent`, `engine_state`, `odometer_meters`, `engine_hours_seconds`, `latitude`, `longitude`, `speed_meters_per_sec`, `heading_degrees`, `recorded_at`. Idempotent on `(vehicle_id, recorded_at)`. ~30MB/year at 10-min cadence × 3 vehicles. Started collecting 2026-04-30 to accumulate history before fuel/water-burn modeling begins.
- **Rate limits:** 150 req/sec per token, 200 req/sec per org, plus per-endpoint caps (e.g. `/fleet/hos/logs` = 30/sec)

### Airtable — DERM + PRE-POST inspections (100% trusted), service configs (best-effort)

- **API:** REST
- **Endpoint:** `https://api.airtable.com/v0/`
- **Receiver:** `supabase/functions/webhook-airtable/index.ts`
- **Sunset:** May 2026 — replaced by Odoo.sh
- **Owns (100% trusted)**: `derm_manifests` (white/yellow manifest numbers, dump dates), `inspections` (PRE-POST insptection table — driver, truck, sludge/water levels, gas, valve, issues)
- **Best-effort enrichment** (used because no alternative source): `service_configs` (Pumping/Cleaning/Warranty-of-Drainage frequencies, prices, GDO permit numbers + expirations, equipment size), `client_contacts` (Operation/Accounting/City contact roles), `properties` (zone, access hours/days, county)
- **Never trusted over Jobber/Samsara**: identity fields, addresses, money, employees, route assignments, payment status
- **Rate limits:** 5 req/sec per base (hard cap, all tiers), 50 req/sec per token across all bases

**Frequency-unit normalization at sync time** (corrected 2026-04-30 — Airtable stores DAYS for all three; the previous "GT/CL in months" claim was wrong, produced 30× inflated values for 98% of clients):
- GT frequency: DAYS → `service_configs.frequency_days` (pass-through)
- CL frequency: DAYS → `service_configs.frequency_days` (pass-through)
- WD frequency: DAYS → `service_configs.frequency_days` (pass-through)

Yannick's normal entry range: 10–180 days. Anything > 180d is an Airtable data error that should be flagged for review (not patched in DB — fix in the source).

### Fillout — DROPPED 2026-04-29

Inspection ingestion migrated to Airtable's PRE-POST table; expense ingestion dropped (Ramp owns expenses). All `pullFillout`, `cache.fillout`, `_fillout_name`, `employeeByFilloutName` references removed from `populate.js`. The Edge Function for Fillout (if any was wired) is no longer referenced.

### Service type vocabulary (rewritten 2026-08-03)

`service_type` holds the **real service names**. The `GT` / `CL` / `WD` / `LS` codes are retired and
are now **rejected** by both CHECK constraints (`23514`).

| Value | Meaning | Where it appears |
|---|---|---|
| `Pumping` | Grease trap / grey water / lift-station pumping (grease trap and lift station are DERM-regulated; grey water is not since 2026-09-24) | `service_configs`, `visits`, `service_line_items` |
| `Cleaning` | Line / tank cleaning | same |
| `Warranty of Drainage` | The warranty subscription | same |
| `Unclogging`, `Camera Inspection`, `Dye Test`, `Assessment`, `Labor`, `Parts`, `Labor BUS`, `Dump Offload` | The rest of the catalogue taxonomy | `visits`, `service_line_items` — **NOT** `service_configs` |
| `NULL` | Not derivable — the honest value, never "default to Pumping" | `visits` only (206 rows) |

⚠ **The old version of this table was wrong even before the rename.** It listed `AUX`, `SUMP`,
`GREY_WATER`, `WARRANTY`, `HYDROJET`, `CAMERA` and `EMERGENCY` — **none of which ever had a single
row** — and omitted `LS`, the one value that actually mattered because it collided on
`UNIQUE (client_id, service_type)`.

⚠ **`Dump Offload` (code 28) is live on 30 visits.** A CHECK written from "the three recurring
services" silently rejects it.

⚠ **`service_kind` is a DIFFERENT concept in the `ops`/`derm` views** — it means `SA`/`SC` there and is
heavily used. See [reference/service-type-vocabulary.md](reference/service-type-vocabulary.md).

---

## The `entity_source_links` pattern

**The single most important architectural decision in this database.** See [ADR 002](decisions/002-entity-source-links.md) for the full rationale.

### Problem it replaces

Without it, every business table grows source-prefixed columns as integrations accrue:

```
clients
  id                  (our PK)
  jobber_id           ← if we pull from Jobber
  airtable_record_id  ← if we pull from Airtable
  fillout_customer_id ← if we pull from Fillout
  ...
```

This bloats tables, leaks integration history into business schemas, and breaks every time a new source is added (or removed — like the Jobber sunset).

### What we do instead

```
clients
  id, client_code, name, status, balance, notes, created_at, updated_at
  -- zero source-prefixed fields

entity_source_links
  (entity_type='client', entity_id=42, source_system='jobber',   source_id='JOB_123')
  (entity_type='client', entity_id=42, source_system='airtable', source_id='recABC')
  (entity_type='client', entity_id=42, source_system='fillout',  source_id='fill_999')
```

- Business tables stay source-agnostic.
- Adding a new source = inserting rows, not altering tables.
- Link rows preserve external identifiers independently of the business tables. The proposed Jobber cutover belongs to the historical migration plan.
- Polymorphic: one table covers clients, properties, jobs, visits, employees, vehicles, invoices, quotes, manifests.

### Usage

Common lookup and write patterns include:
1. **Inbound resolve:** `source_id` → `entity_id`
2. **Outbound resolve:** `entity_id` → `source_id` (for replying / enrichment)
3. **Link upsert:** the [shared helpers](../supabase/functions/_shared/entity-links.ts) default `match_method` to `webhook`. Callers can override the default. The Samsara handler uses `webhook_new` or `webhook_update`.

See examples in [docs/schema.md#entity_source_links](schema.md#entity_source_links--10117-rows).

---

## Historical integration timeline

This records the proposed May 2026 migration. See the [README](../README.md) for the current source list.

```
                     ┌─────── webhooks active ───────┐
                     │                               │
                     │   Jobber, Airtable, Samsara   │
  v2 schema ────────┼─── webhook-* Edge Fns ────────┼──── Odoo.sh CRM reads Supabase
  2026-04           │                               │    (replaces Jobber + Airtable)
                     │   populate scripts (one-shot)│
                     │                               │
                     └────────── 2026-05 ────────────┘
                                                    ▲
                                              cutover window

                                             ┌──────────────────────────
                                             │  Samsara stays (permanent)
                                             ▼
```

| Source | Status | Target |
|---|---|---|
| Jobber | Active via webhook + polling | Sunset May 2026 |
| Airtable | Active via webhook (10 automations) | Sunset May 2026 — except PRE-POST inspections (keeps running) |
| Samsara | Active via webhook + 10-min polling | Permanent |
| ~~Fillout~~ | **Dropped 2026-04-29** | Inspections moved to Airtable PRE-POST |
| Odoo.sh | Reads from this DB | Live May 2026 |

Full cutover plan: [docs/_archive/migration-plan.md](_archive/migration-plan.md).

---

## Historical decision to replace the nightly pipeline

The first architecture was a 5-script nightly cron pipeline running in GitHub Actions. It was replaced by webhooks at commit `1cf3715`. See [ADR 001](decisions/001-webhooks-over-cron.md) for the decision memo. Short version:

| Dimension | Cron nightly | Webhooks |
|---|---|---|
| Latency | 24 h | ~seconds |
| Token refresh | Must self-update GH Secrets (impossible) | Stored in `webhook_tokens`, refreshed naturally |
| Moving parts | 5 scripts + 1 workflow + 1 populate orchestrator | 3 Edge Functions, one per source |
| Failure surface | Red CI email, nobody acts | `webhook_events_log` row with `status='failed'` |
| Cost | 60 min of runner time × 365 | ~1M Edge Function invocations/mo, well inside free tier |

The comparison above reflects the original decision. The later Jobber poll and reconciliation jobs are documented in the [README](../README.md).

---

## Edge Function deployment model

Selected Deno-based receivers and shared modules are shown below. The Airtable receiver remains in the source tree as retired code.

```
supabase/functions/
  webhook-jobber/
    index.ts
  webhook-samsara/
    index.ts
  webhook-airtable/
    index.ts
  _shared/
    supabase-client.ts    - shared service-role client
    entity-links.ts       ← inbound/outbound lookup + upsert helpers
    responses.ts          ← standardized HTTP responses
```

- The [shared Supabase client](../supabase/functions/_shared/supabase-client.ts) bypasses row-level security and disables session persistence and automatic token refresh.
- Deployed with `supabase functions deploy <name>` (see [docs/integration.md](integration.md#deploying-an-edge-function))
- Environment variables injected from the project's Edge Function secrets — not from `.env`
- Signature validation uses source-specific secrets also stored as Edge Function secrets

---

## What this architecture is *not*

- **Not an event sourcing store.** We don't replay `webhook_events_log` to rebuild state. It's an audit log.
- **Not multi-region.** Single Supabase region (East US via `wbasvhvvismukaqdnouk`).
- **Not a read-replica pattern.** All reads and writes hit the same DB. Pro plan supports read replicas if we need them later.
- **Not a CQRS boundary.** Business tables are read and written by the same functions.

---

## Historical integration blockers (2026-04-20)

This list describes the state on that date.

| Blocker | Impact | Fix path |
|---|---|---|
| Samsara Edge Function code vs schema | Webhooks registered but deployed function still writes to pre-rename table; needs deploy of updated code | `supabase functions deploy webhook-samsara` once ready |
| Jobber visits re-pull for `assignedUsers` | `visit_assignments` stays at 0 rows | Rate-limited; needs paced re-pull or a `webhook-jobber` backfill endpoint |
| Photo migration from Jobber notes | Photo URLs expire at May 2026 sunset | Schema ready (`photos`, `photo_links`); extractor not written. [Migration plan](_archive/migration-plan.md#jobber-notes--photos-migration) |

Full list in [docs/runbook.md](runbook.md#outstanding-population-gaps).
