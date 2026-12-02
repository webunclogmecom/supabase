# Integration Contracts

Per-source integration details: webhook endpoints, signatures, payloads, registration, and rate limits. Pair this with [architecture.md](architecture.md) for the system-level view.

> **Corrected 2026-12-02.** Live inbound feeds: Jobber (webhooks AND a 5-minute poll), Samsara, and the Fillout (Zite) shift inspection forms (`fillout-inspection`). **Airtable is fully retired since 2026-07-24**; its sections below are kept as history. Odoo.sh was dropped on 2026-07-08 and will not be integrated. The full list of 60 edge functions is in `supabase/functions/`; this table lists the inbound and bot-facing ones.

---

## Edge Function inventory

| Function | Endpoint (public) | Source | Target tables | Status |
|---|---|---|---|---|
| `webhook-jobber` | `https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/webhook-jobber` | Jobber | clients, client_contacts, jobs, visits, visit_assignments, invoices, quotes, properties, photo_links, payments, payouts | Live. Real webhooks arrive (at least once, in groups, in either order; 1,806 deliveries in the 7 days measured 2026-11-04) |
| `sync-jobber-poll` | (pg_cron `jobber-poll-sync`, every 5 min; not called from outside) | Jobber GraphQL | clients, invoices, jobs, properties, quotes, visits | Live (the GitHub `cron_jobber.js` path was retired 2026-10-07); the backstop for missed or never-sent webhooks, and the only path for what Jobber never webhooks |
| `fillout-inspection` | `https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/fillout-inspection` | Fillout (Zite) Pre / Post Shift Inspection forms (POST; header `x-fillout-key`, fail-closed; `verify_jwt = false`) | inspections, entity_source_links; photos go through the inbound file queue (`fn_enqueue_inbound_file`, drained by `inbound-file-drain`) | Live on both real forms since 2026-09-23; `public.inspections` is the system of record since 2026-10-05. [reference/fillout-inspection-intake.md](reference/fillout-inspection-intake.md) |
| `webhook-airtable` | `https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/webhook-airtable` | Airtable | (was: service_configs, derm_manifests, routes, receivables, inspections) | **RETIRED**: Airtable fully retired 2026-07-24; stray events land in `webhook_events_log` as `skipped`. Code kept in the tree |
| `webhook-samsara` | `https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/webhook-samsara` | Samsara | properties (geofence on clients), employees (drivers), vehicle_telemetry_readings | Deployed; HMAC failing on real events (see runbook §5) |
| `rpa-derm-queue` | `https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/rpa-derm-queue` | GDO Online Reporting bot (GET; `x-rpa-key`) | reads `v_derm_portal_queue` / `v_derm_portal_dryrun` (code-27 VISITS to report) | Live 2026-07-21; contract in `docs/handoffs/2026-07-21_rpa_bot_reply_to_john.md` |
| `rpa-derm-result` | `https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/rpa-derm-result` | GDO Online Reporting bot (POST; `x-rpa-key`) | derm_portal_submissions (visit-keyed) + `rpa-evidence` bucket (private) | Live 2026-07-21; idempotent on (visit_id, gdo_id, run_id) since 2026-08-31 |
| `rpa-derm-evidence` | `https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/rpa-derm-evidence` | GDO Online Reporting bot (POST; `x-rpa-key`) | fills `derm_portal_submissions.screenshot_path` + `rpa-evidence` bucket | Live 2026-08-24; **fill-once** (`.is(screenshot_path, null)`), never replaces evidence |
| `rpa-derm-monthly` | `https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/rpa-derm-monthly` | LWT monthly report (GET; `x-rpa-key`) | reads `derm.v_lwt_monthly_rows` | Live 2026-08-24; **read-only**, no lease, ETag; scope evaluated per ACTIVITY; returns `data_quality.conflicts` from `derm.v_manifest_link_date_conflicts` (check `checked` before trusting an empty list) |
| `health-escalate` | `https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/health-escalate` | pg_cron `health-escalation` 13:30 UTC (POST; service_role JWT) | reads `ops.v_health_items`, writes `public.health_alert_state`, sends via Resend | Live 2026-08-24; emails fred@ayache.com ONLY when an item is new or open 3+ days unacknowledged. **Silence is the healthy outcome.** Marks as sent only after Resend accepts, so a failed send repeats |
| `archive-client` | `https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/archive-client` | Client App (POST; staff JWT, `verify_jwt=false` + in-fn `@ayache.com`/`@unclogme.com` gate) | Jobber-first: closes every open job `jobClose(DESTROY_ALL)` (gated on `close_jobs:true`) + `clientArchive`, verifies `isArchived`, then `clients.status=INACTIVE` via `client.update_client_status` (manual pin) | Live 2026-08-21; structured `archive_blocked_preconditions` error since 2026-09-01. Reply is always HTTP 200 — read `body.ok`, not the status. See `docs/reference/client-job-status-lifecycle.md` §4 |
| `unarchive-client` | `https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/unarchive-client` | Client App (POST; staff JWT, `verify_jwt=false` + in-fn gate) | Jobber-first: `clientUnarchive` + `jobReopen` the **SC only** (refuses SA/legacy), verifies `isArchived=false`, then `clients.status=ACTIVE` (manual pin) | Live 2026-09-01; the reactivation mirror of archive-client. Reply always HTTP 200 — read `body.ok`. See `docs/reference/client-job-status-lifecycle.md` §5 |

⚠ **The Client-App write-saga edge fns are not webhooks.** `archive-client`, `unarchive-client`,
`save-client-job`, `save-client-fields`, `save-client-contact`, `save-client-property` and
`create-client` are staff-JWT-gated (`verify_jwt=false` at the gateway + an in-function
`auth.getUser` + `@ayache.com`/`@unclogme.com` check), do a **verified Jobber saga** (push → re-read
→ verify → write our DB), and **always reply HTTP 200 with `{ok}`** — so the "validates signature /
401 on failure" note below does NOT apply to them; branch on `body.ok`, never the status code.

Every function:
- Accepts `POST` with JSON body
- Validates signature (see per-source below)
- Logs to `webhook_events_log` before any business logic
- Returns `200 OK` on success, `401` on signature failure, `500` on internal error
- Source retries on non-2xx for the source's retry window

---

## Webhook signature validation

Shared principle: **never trust a webhook payload without verifying the signature.** The public endpoint is discoverable; anyone could POST to it.

### Jobber — HMAC-SHA256

1. Source sends `X-Jobber-Hmac-Sha256: <base64(hmac_sha256(body, SHARED_SECRET))>`
2. Edge Function reads `JOBBER_WEBHOOK_SECRET` from secrets.
3. Compute HMAC of raw request body with that secret.
4. Constant-time compare to the header value.
5. Mismatch → 401 + `webhook_events_log.error_message = 'signature_invalid'`.

### Airtable: static bearer (history: retired 2026-07-24)

1. Source sends `Authorization: Bearer <AIRTABLE_WEBHOOK_TOKEN>` (static shared token).
2. Edge Function reads `AIRTABLE_WEBHOOK_TOKEN` from secrets.
3. Exact-match compare.
4. Mismatch → 401.

Airtable also signs webhooks with HMAC in newer API versions, this project used the static-bearer pattern because it was simpler and sufficient at the risk level of the time.

### Fillout (Zite): static key header

1. Each form's REST integration sends `x-fillout-key: <FILLOUT_WEBHOOK_KEY>`.
2. `fillout-inspection` compares it with the `FILLOUT_WEBHOOK_KEY` secret; a missing secret refuses every request (fail-closed).
3. `verify_jwt = false` is pinned in `config.toml` (Fillout cannot send a Supabase JWT). Details: [reference/fillout-inspection-intake.md](reference/fillout-inspection-intake.md).

### Samsara — HMAC-SHA256

1. Source sends `X-Samsara-Signature: <hex(hmac_sha256(timestamp + '.' + body, SHARED_SECRET))>`
2. Source also sends `X-Samsara-Timestamp: <unix-ts>`.
3. Edge Function verifies `abs(now - timestamp) < 5 minutes` (replay protection).
4. Computes HMAC of `timestamp + '.' + body` with `SAMSARA_WEBHOOK_SECRET`.
5. Constant-time compare.

---

## Payload shapes

Minimal shapes — source systems send more fields, but these are what we consume. Full schemas in the source's API docs.

### Jobber — `CLIENT_UPDATE` example

```json
{
  "data": {
    "webHookEvent": {
      "itemId": "gid://Jobber/Client/12345",
      "appId": "uuid",
      "accountId": "uuid",
      "occuredAt": "2026-04-20T12:00:00Z",
      "topic": "CLIENT_UPDATE"
    }
  }
}
```

Handler then calls Jobber GraphQL with the `itemId` to fetch the full client record. Topic-specific handling:

| Topic | Handler action |
|---|---|
| `CLIENT_CREATE` / `CLIENT_UPDATE` | Fetch full client; upsert `clients`, `client_contacts`, `properties`; upsert `entity_source_links` |
| `CLIENT_DESTROY` | Set `clients.status = 'INACTIVE'` (never hard-delete — rule #6) |
| `JOB_CREATE` / `JOB_UPDATE` | Fetch job; upsert `jobs`; link via `entity_source_links`; sync **job-scoped `line_items`** (SA jobs — wipe+replace; SC jobs carry none) + the **Frequency** custom field. ⚠ The `*/5` jobs poll uses a `createdAt` cursor so it can't re-fetch an *edited* job — pg_cron `jobber-job-drift-reconcile` (edge fn `sync-jobber-job-drift`, every 30 min, by GID) is the catch-up; `reconcile-jobs.yml` was retired 2026-10-07 (timed-jobs move step 0) and `reconcile_jobs.js` is archived. See [line-item-lifecycle-and-jobber-edit-ripple.md](reference/line-item-lifecycle-and-jobber-edit-ripple.md). |
| `JOB_CLOSED` / `JOB_DESTROY` | Flip `jobs.job_status` to `closed` / `destroyed` — no hard-delete |
| `VISIT_CREATE` / `VISIT_UPDATE` / `VISIT_COMPLETE` | Fetch visit with `assignedUsers`; upsert `visits` + `visit_assignments` |
| `VISIT_DESTROY` | Flip `visits.visit_status = 'destroyed'` |
| `INVOICE_CREATE` / `INVOICE_UPDATE` | Upsert `invoices` from Jobber amounts; since v153 (2026-11-14) also the paid date, subtotal, tax, discount, tax rate name, viewed and void details through `sync_jobber_invoice_extras` |
| `PAYMENT_CREATE` / `PAYMENT_UPDATE` / `PAYMENT_DESTROY` | (v153, 2026-11-14; live once Fred adds the topics) Re-read `paymentRecord(id)` by number whatever the topic; write `payments` + `payment_allocations` through `sync_jobber_payments`; a null re-read marks `deleted_at`. [reference/payments-copy.md](reference/payments-copy.md) |
| `PAYOUT_CREATE` / `PAYOUT_UPDATE` / `PAYOUT_DESTROY` | (v153) Re-read `payoutRecord(id)`; write `payouts` + `payout_lines` through `sync_jobber_payouts`; a null re-read marks `deleted_at` |
| `INVOICE_DESTROY` | Flip `invoices.invoice_status = 'destroyed'` |
| `QUOTE_CREATE` / `QUOTE_UPDATE` / `QUOTE_SENT` / `QUOTE_APPROVED` | Upsert `quotes` (status reflects Jobber `quoteStatus`); since v153 the real sent date (not the creation time), approved and converted dates, amounts, viewed and the quote's lines through `sync_jobber_quote_extras` |
| `QUOTE_DESTROY` | Flip `quotes.quote_status = 'destroyed'` |
| `PROPERTY_CREATE` / `PROPERTY_UPDATE` | Upsert `properties` (client_id, address, city, state, zip) |
| `PROPERTY_DESTROY` | Hard delete (properties are leaf nodes; FK children handled via ON DELETE) |

GraphQL contract notes (critical — all bugs discovered via replay 2026-04-22):
- IDs are the canonical `gid://Jobber/<Type>/<numericId>` form, base64-encoded; `decodeGid` must match that exact shape.
- `X-JOBBER-GRAPHQL-VERSION: 2026-04-16` is required on every GraphQL request.
- Status fields are **typed**: `Job.jobStatus`, `Visit.visitStatus`, `Invoice.invoiceStatus`, `Quote.quoteStatus`. There is no generic `status` field on any of them.
- `Client.isActive` does not exist — use `isArchived` only.
- `Visit.assignedTo` → `assignedUsers`. `Invoice.job` → `jobs.nodes[0]`. `InvoiceAmounts.outstanding` → `invoiceBalance`.

### Airtable: record change (history: retired 2026-07-24)

```json
{
  "base": {"id": "appXXXX"},
  "webhook": {"id": "achXXXX"},
  "timestamp": "2026-04-20T12:00:00Z",
  "changedTablesById": {
    "tblABC": {
      "changedRecordsById": {
        "recDEF": {
          "current": {"fields": {"Name": "Casa Neos", "GT_Frequency": 1, ...}}
        }
      }
    }
  }
}
```

Handler maps `tblABC` to a target table (configured constant) and upserts.

### Samsara — vehicle stats snapshot

```json
{
  "eventId": "evt_...",
  "eventType": "VehicleStatsSnapshot",
  "data": {
    "id": "2811...",
    "name": "Moises",
    "fuelPercent": {"time": "2026-04-20T12:00:00Z", "value": 78.5},
    "obdOdometerMeters": {"time": "...", "value": 412340123},
    "engineStates": [{"time": "...", "value": "On"}],
    "obdEngineSeconds": {"time": "...", "value": 4382100}
  }
}
```

Handler appends one row to `vehicle_telemetry_readings`.

---

## Deploying an Edge Function

Prerequisites:
- Supabase CLI installed (`npm install -g supabase` or Homebrew)
- `supabase login` done once (uses `SUPABASE_PAT`)

```bash
# From project root
cd C:/Users/FRED/Desktop/Virtrify/Yannick/Claude/Supabase

# Deploy a single function
supabase functions deploy webhook-jobber --project-ref wbasvhvvismukaqdnouk

# Deploy the live inbound receivers (webhook-airtable is retired: do not deploy it)
for f in webhook-jobber webhook-samsara fillout-inspection; do
  supabase functions deploy $f --project-ref wbasvhvvismukaqdnouk
done
```

Respect each function's `verify_jwt` in `supabase/config.toml`; never add `--no-verify-jwt` unless it is already set there.

Each deploy:
- Bundles TypeScript with Deno
- Uploads to Supabase Edge runtime
- Atomically swaps the new version in
- Zero downtime

Logs stream with `supabase functions logs webhook-jobber --project-ref wbasvhvvismukaqdnouk --tail`.

---

## Registering webhooks

Registration is what tells the source system "deliver events to this URL". It's a one-time setup per source (plus re-registration after URL/secret changes).

### Jobber

Webhooks are managed in the Jobber Developer Center → your app → Webhooks. Register:

- **Webhook URL:** `https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/webhook-jobber`
- **Secret:** the OAuth app's `client_secret` (Jobber signs every webhook with HMAC-SHA256 using the client_secret as the key — there is **no** separate "webhook signing secret"). Set as `JOBBER_WEBHOOK_SECRET` in the Edge Function secrets.
- **22 topics subscribed** (configured in Jobber Developer Center, not via script):
  - CLIENT_CREATE, CLIENT_UPDATE, CLIENT_DESTROY
  - JOB_CREATE, JOB_UPDATE, JOB_CLOSED, JOB_DESTROY
  - VISIT_CREATE, VISIT_UPDATE, VISIT_COMPLETE, VISIT_DESTROY
  - INVOICE_CREATE, INVOICE_UPDATE, INVOICE_DESTROY
  - QUOTE_CREATE, QUOTE_UPDATE, QUOTE_SENT, QUOTE_APPROVED, QUOTE_DESTROY
  - PROPERTY_CREATE, PROPERTY_UPDATE, PROPERTY_DESTROY
  - **To add (Fred, his Developer Center login): PAYMENT_CREATE, PAYMENT_UPDATE, PAYMENT_DESTROY, PAYOUT_CREATE,
    PAYOUT_UPDATE, PAYOUT_DESTROY.** `webhook-jobber` handles them since v153 (2026-11-14, the payments copy); until
    they are added, `sync-jobber-payments` keeps the copy current (every 15 min, nightly window). Steps and staleness:
    [reference/payments-copy.md](reference/payments-copy.md).
- **GraphQL contract notes** (all bugs found via 2026-04-22 replay):
  - IDs are canonical `gid://Jobber/<Type>/<numericId>` form, base64-encoded
  - `X-JOBBER-GRAPHQL-VERSION` header required (currently `2026-04-16`)
  - Status fields are typed: `Job.jobStatus`, `Visit.visitStatus`, `Invoice.invoiceStatus`, `Quote.quoteStatus` — no generic `status`
  - `Client.isActive` does not exist; use `isArchived` only
  - `Visit.assignedTo` → `assignedUsers`; `Invoice.job` → `jobs.nodes[0]`; `InvoiceAmounts.outstanding` → `invoiceBalance`

### Airtable (history: retired 2026-07-24, do not register anything)

Airtable webhooks were per-automation. In Airtable → Automations → create trigger "When record matches conditions" → action "Send webhook":

- **URL:** `https://wbasvhvvismukaqdnouk.supabase.co/functions/v1/webhook-airtable`
- **Headers:** `Authorization: Bearer <AIRTABLE_WEBHOOK_TOKEN>`
- **Body:** include the changed record(s) and the table ID

One automation per table (clients, service_configs, derm_manifests, routes, receivables, leads).

### Samsara

**Currently blocked** — token needs "Webhooks write" scope. See [runbook.md §5](runbook.md#5-samsara-webhook-registration).

Once unblocked, run `scripts/webhooks/register-samsara.js`. Register for these event types:
- `VehicleStatsSnapshot` (fuel, odometer, engine state)
- `GeofenceEntry` / `GeofenceExit` (for visit GPS enrichment)
- `HarshEvent` (future: driver safety scoring)
- `DvirSubmission` (future: inspection sync)

---

## Rate limits — full reference

Values as of 2026-04-20. [Source docs linked.](#)

### Jobber

| Limit | Value |
|---|---|
| DDoS bucket | 2,500 req / 5 min per (app × account) |
| GraphQL query cost | 10,000 points bucket, 500 pts/sec restore |
| Webhook retry | 24 hours with exponential backoff |

Cost introspection: every Jobber response has `extensions.cost.throttleStatus.{currentlyAvailable, maximumAvailable, restoreRate}`. Monitor with `scripts/sync/lib/jobber.js` logging (see `[budget]` log lines).

### Airtable (history: retired 2026-07-24)

| Limit | Value |
|---|---|
| Per base | 5 req/sec (hard cap, all tiers) |
| Per token | 50 req/sec across all bases |
| Batch write | 10 records/request → effective 50 records/sec |

### Samsara

| Limit | Value |
|---|---|
| Per token | 150 req/sec |
| Per org | 200 req/sec |
| Per endpoint | Varies (e.g. `/fleet/hos/logs` 30/sec, some endpoints 5/sec) |
| Webhook retry | 24 hours |

### Fillout

| Limit | Value |
|---|---|
| Per account | 5 req/sec (~300 req/min) |

### Supabase (our destination)

| Limit | Value |
|---|---|
| Edge Function CPU | 2 sec / request |
| Edge Function idle | 150 sec |
| Function-to-function (nested) | 5,000 req/min per request chain |
| REST / PostgREST | No global req/sec cap |
| Storage | 100 GB on Pro before overage |

---

## Testing webhooks locally

```bash
# 1. Run the function locally
supabase functions serve webhook-jobber --env-file .env

# 2. Send a test payload
curl -X POST http://localhost:54321/functions/v1/webhook-jobber \
  -H "Content-Type: application/json" \
  -H "X-Jobber-Hmac-Sha256: <computed-signature>" \
  -d @test-fixtures/jobber-client-update.json
```

Fixtures (JSON files with real-shape payloads) should live in `supabase/functions/<name>/__tests__/fixtures/`. Currently sparse — build out as we add handler logic.

---

## Downstream consumers (read-only, non-app)

Besides the Lovable apps (each on its own schema — see the Building Apps manual), these
services read Prod directly. **Changing the shape of the tables they read breaks them silently
— check this list before altering those tables.**

### GDO Slack bot (`webunclogmecom/unclogme-gdo-bot`, Railway) — since 2026-07-21

- **Reads only, never writes.** PostgREST with the **service_role key** (data-plane only, not a
  Management API PAT); sends `X-App-Source: gdo-bot`. On Railway the key is a cross-service
  reference to unclogme-pdf-service's variable, so rotation is one edit.
- **Tables:** `gdos` joined to `clients`, `client_locations`, `properties`. Query shape:
  `gdos?select=gdo_number,permit_expiration,max_frequency_days,status,permit_document_path,notes,clients!inner(client_code,name,status),client_locations(name,properties(address,city,zip,county))`
  plus portfolio sweeps (expiring / expired / missing-GDO / recently-renewed).
- **Semantics it depends on:** `gdos.status='ACTIVE'` is its correctness gate (INACTIVE encodes a
  human adjudication that the permit belongs elsewhere — e.g. 114-CI's demoted GDO-11886; if
  INACTIVE ever changes meaning, the bot resurrects fixed bugs). One-GDO-per-location grain
  (multi-location clients render one permit per location). It format-filters `gdo_number` with
  `^GDO-?\d{3,6}$`, so placeholder strings read as "no permit on file". The `notes` column carries
  prior adjudications the bot surfaces.
- Migrated off Airtable 2026-07-21 (was the last Airtable reader outside PRE-POST inspections; inspections left Airtable too, for the Fillout forms, and Airtable was fully retired on 2026-07-24).
  Bot-side history: `Slack/GDO Bot/CHANGELOG.md`.

### GDO Online Reporting bot (Jonathan's RPA, `rpa-derm-queue`/`rpa-derm-result`) — since 2026-07-21

- Scope = **Line Item 27 "GDO Online Reporting"** (3 clients: 041-MB, 082-TFC, 111-YC). Work unit
  = a code-27 VISIT linked to a manifest, not yet reported (eligibility from `fn_visit_is_gdo_reporting`).
- 🛑 **WE DO NOT PUSH TO THE BOT. IT POLLS.** This line used to describe an event trigger
  `trg_zz_gdo_reporting_notify` on `manifest_visits` pinging the bot's `/run`. **That trigger does not
  exist**: `2026-07-21g` created it dormant and `2026-07-21l_drop_gdo_push_trigger.sql` dropped it the
  same day, never activated. Verified 2026-08-24 against the live catalogue: no trigger on
  `manifest_visits` matching gdo/rpa, and **zero** functions referencing railway / the bot / `/run`
  (control: 8 functions do use `net.http_post`, so the sweep was live). `postman/README.md` §5 is the
  accurate description and the one the integrator reads.
- **Evidence can arrive after the result (2026-08-24).** The bot posts the county confirmation EMAIL,
  rendered as an image, as its evidence; that email is usually instant but not always. So it may post
  the result with a `screenshot_missing_reason` and then `POST /rpa-derm-evidence` with the same
  `run_id` once the image exists. The fill is guarded `.is(screenshot_path, null)`, so it is monotonic
  and a retry can never overwrite evidence. ⚠ Staff REPLACE evidence in the DERM Tracker
  (`fn_set_gdo_evidence_ext`) and that is a separate, deliberate path. Do not unify them.
- Status surfaces: `derm.visit_gdo_report` (DERM Tracker: one row per real filing attempt, `derm_portal_submissions` with `dry_run` false, with that visit's permit fields) + `customer.gdo_reports`
  (Field Portal). `derm.gdo_report_status` exists too, but no app reads it (checked 2026-11-03: no bundle names it).
  Full design: migration `2026-07-21g` + the handoff doc.

---

## Future: adding a new source

This section was written for Odoo.sh, which was dropped on 2026-07-08 and will not be integrated. The steps hold for any new source (`<source>` below):

1. Add `source_system = '<source>'` to the `entity_source_links` domain.
2. Create `supabase/functions/webhook-<source>/` (copy `webhook-jobber` as template).
3. Define the signature validation scheme with the source.
4. Register the webhook on the source's side.
5. Add one ADR documenting any schema-level change (if any; hopefully none thanks to [ADR 002](decisions/002-entity-source-links.md)).

Pattern to preserve: business tables never get a `<source>_*` column. The source's IDs go to `entity_source_links`, same as every other source.
