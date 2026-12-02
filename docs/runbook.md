# Runbook

Operational procedures for the Unclogme Supabase database. "It's broken, what do I do?" lives here.

> **Sources today (corrected 2026-12-02):** Jobber arrives through real webhooks (`webhook-jobber`) AND a 5-minute poll (pg_cron `jobber-poll-sync` calling `sync-jobber-poll`), plus drift-reconcile jobs; Samsara through `webhook-samsara` and polling; the drivers' shift inspections through the Fillout (Zite) forms into `fillout-inspection`. **Airtable is fully retired since 2026-07-24**: any Airtable step below is history, never something to check or fix. `service_configs` was dropped on 2026-10-05. What runs on which schedule: [reference/scheduled-jobs.md](reference/scheduled-jobs.md).

---

## Table of contents

1. [Webhook is failing](#1-webhook-is-failing)
2. [Data inconsistency detected](#2-data-inconsistency-detected)
3. [Schema migration procedure](#3-schema-migration-procedure)
4. [Edge Function deployment & rollback](#4-edge-function-deployment--rollback)
5. [Samsara webhook registration](#5-samsara-webhook-registration)
6. [Outstanding population gaps](#6-outstanding-population-gaps)
7. [Daily / weekly ops checks](#7-daily--weekly-ops-checks)
8. [Recurring visit generation (Supabase-native)](#8-recurring-visit-generation-supabase-native)
9. [Incident log](#9-incident-log)

---

## 1. Webhook is failing

**Symptom:** Clients/visits/invoices stopped updating. Dashboards show stale data. Office team reports "I updated X in Jobber but it's not in Supabase."

**Diagnose:**

```sql
-- Which source is failing, and how recently?
SELECT source_system, status, COUNT(*), MAX(created_at) AS last_seen
FROM webhook_events_log
WHERE created_at > NOW() - INTERVAL '24 hours'
GROUP BY source_system, status
ORDER BY source_system, status;
```

Expected: `status='processed'` majority, `status='failed'` near zero.

**If `status='failed'` is spiking:**

```sql
-- What's the error?
SELECT source_system, event_type, error_message, COUNT(*)
FROM webhook_events_log
WHERE status = 'failed'
  AND created_at > NOW() - INTERVAL '24 hours'
GROUP BY source_system, event_type, error_message
ORDER BY COUNT(*) DESC
LIMIT 20;
```

Common `error_message` values and their fixes:

| Error | Cause | Fix |
|---|---|---|
| `signature_invalid` | Webhook secret mismatch between source and Edge Function | Re-set the secret: `supabase secrets set JOBBER_WEBHOOK_SECRET=<value>` |
| `token_expired` | OAuth access token expired, refresh failed | Run `node scripts/jobber_auth.js`, update `webhook_tokens` |
| `entity_not_found` | `entity_source_links` lookup returned nothing — new entity not yet synced | Acceptable during bulk backfills; if persistent, check source's webhook delivery |
| `duplicate key` | `ON CONFLICT` clause misconfigured | Fix the upsert statement in the Edge Function, redeploy |
| `FK violation` | Parent entity hasn't been ingested yet (race) | Retry delivery via source's dashboard; if persistent, fix ordering |

**If no recent webhook events at all** (count = 0):
1. Source system may have disabled our webhook. Check the source's webhook dashboard (Jobber Developer Center, Samsara; for inspections, the Fillout form's REST integration). Jobber data keeps arriving through the 5-minute poll even when its webhooks are silent, so check `sync-jobber-poll` too.
2. Edge Function may be down. Check Supabase Dashboard → Edge Functions → `webhook-<source>` → Logs.
3. Check `webhook_tokens` for expired credentials (see [security.md](security.md#jobber-token-refresh-automatic-but-double-check)).

---

## 2. Data inconsistency detected

**Symptom:** A report shows numbers that don't add up. Manifest count vs. visit count mismatch. Client shows paid but invoice shows outstanding.

**Diagnose:**

```sql
-- Example: visits that reference a manifest that doesn't exist
SELECT mv.visit_id, mv.manifest_id
FROM manifest_visits mv
LEFT JOIN derm_manifests m ON m.id = mv.manifest_id
WHERE m.id IS NULL;
```

**Common inconsistency patterns:**

| Symptom | Likely cause | Fix |
|---|---|---|
| A client's `visits` count doesn't match Jobber | Missed webhook during an outage | Trigger manual resync: edit the client in Jobber (any touch) → webhook fires |
| Manifest count > visit count for a client | Multi-stop manifest (one manifest, many visits) | Not a bug — `manifest_visits` is M:N |
| `invoices.outstanding_amount` doesn't match `SUM(line_items.total_price)` | Manual adjustment in Jobber | Jobber is source of truth; `outstanding_amount` wins |
| `service_configs.next_visit` is in the past but `status='On Time'` | Trigger didn't fire on last visit completion | Manually recompute with a refresh query (see below) |

⚠ **History, do not run:** `service_configs.next_visit` and `status` were dropped on 2026-04-20 (computed in views since, [ADR 010](decisions/010-drop-stored-derived-columns.md)), and the whole `service_configs` table was dropped on 2026-10-05. The agreed services now come from the agreement job (`public.v_client_agreement_services`). The row above and the query below are kept as the record.

**Recompute `service_configs.next_visit` for a client (history, the table no longer exists):**

```sql
UPDATE service_configs sc
SET next_visit = last_visit + frequency_days,
    status = CASE
      WHEN (last_visit + frequency_days) < CURRENT_DATE - INTERVAL '14 days' THEN 'Critical'
      WHEN (last_visit + frequency_days) < CURRENT_DATE THEN 'Late'
      ELSE 'On Time'
    END,
    updated_at = NOW()
WHERE sc.client_id = <id>;
```

**If inconsistency is systemic** (not one client but many): stop. Don't mass-update. Investigate root cause first:
1. Identify affected rows (write a detection query).
2. Determine the mechanism (bad upsert? race condition? migration bug?).
3. Fix the mechanism (Edge Function change + redeploy).
4. Backfill the affected rows with a one-shot migration.

Never bulk-update without a detection query you can re-run to verify zero affected rows after the fix.

---

## 3. Schema migration procedure

**Every migration is a file in `docs/migrations/` with a 3NF-audit header** (since 2026-05-14; the older ones sit in `scripts/migrations/`, frozen). Name it by [docs/migrations/NAMING.md](migrations/NAMING.md); the rules in the repo `CLAUDE.md` (audit opt-in, copy the whole body, VERIFY inside) outrank the steps below. Step 5's Viktor sign-off was retired on 2026-06-09: contact Viktor only when Fred asks.

### Standard flow

1. **Write the migration file.** Filename: `YYYYMMDD_brief_description.sql` (ordering by date), or `NN_description.sql` (ordered by number) — pick one convention and stay consistent. Current repo uses descriptive names.
2. **3NF audit header.** Every column added must have a stated 3NF justification. See `scripts/migrations/3nf_telemetry_readings.sql` for the template.
3. **BEGIN / COMMIT block.** All migrations are transactional. If a step fails, nothing applies.
4. **Idempotency.** Use `IF NOT EXISTS`, `IF EXISTS`, `CREATE OR REPLACE` — the script must be re-runnable without error.
5. **Viktor review for structural changes.** Per the collaboration protocol, structural changes (new tables, new FKs, column renames) get Viktor's sign-off before apply. Tests/probes don't need consent.
6. **Apply via Supabase SQL editor** (Dashboard → SQL Editor → paste → Run). Or via `psql` with the service-role connection string.
7. **Verify.** Run the detection query from the header comment (if any) — should return expected row count.
8. **Commit the file** to the repo. Never apply a migration that doesn't exist in git.

### Example header template

```sql
-- ============================================================================
-- Migration: <short name>
-- ============================================================================
-- Purpose:
--   <one-line what + why>
--
-- Changes:
--   1. <change> — 3NF check: <justification>
--   2. <change> — 3NF check: <justification>
--
-- Safety:
--   <row counts affected, whether any destructive ops, rollback plan>
-- ============================================================================

BEGIN;
-- ... statements ...
COMMIT;
```

### Rollback

There is no automatic rollback after `COMMIT`. Options:

- **Backups and restore (corrected 2026-10-05).** PITR is **OFF** on Prod (measured: `pitr_enabled=false`). What exists is one daily backup (about 01:25 ET), about a week kept (8 listed on 2026-10-05), so up to about 24 hours can be lost. A restore replaces the WHOLE project (in place, with downtime) or goes to a new project; prefer the new project and copy rows back, because an in-place restore wipes every session's work since the backup. Fred chose (2026-10-05) not to buy PITR (about $100 a month) but to keep **our own copy every 2 hours plus a full daily copy on Railway**: `services/db-backup/README.md` (what is copied, monitoring through `db-backup-health`, and how to restore into a new project). Live since 2026-10-06 17:12 ET; the first restore drill passed the same day (README, "Testing done"). Role and health check: `docs/migrations/2026-10-05_1820_db_backup_reader_and_health.sql` and `2026-10-05_1852_db_backup_review_fixes.sql`.
- **Inverse migration.** Write a new migration that reverses the change. `DROP COLUMN`, `DROP TABLE`, etc. Commit separately.
- **Pre-check queries.** Before applying, always run `SELECT COUNT(*) FROM <affected_table>` and save the number so you can verify after.

Never use `ALTER TABLE ... DROP COLUMN` on a column with data without a documented plan. Always `DROP COLUMN IF EXISTS` with a backup of the data captured first.

---

## 4. Edge Function deployment & rollback

### Deploy

```bash
# From project root
supabase functions deploy webhook-jobber --project-ref wbasvhvvismukaqdnouk
supabase functions deploy webhook-samsara --project-ref wbasvhvvismukaqdnouk
# webhook-airtable is retired (Airtable retired 2026-07-24): do not deploy it.
```

Respect each function's `verify_jwt` in `supabase/config.toml`; never add `--no-verify-jwt` unless it is already set there.

Deploy is atomic — either the new version goes live or the old stays. No partial state.

### Secrets

Edge Function environment variables are **not** read from `.env` at deploy time. They come from the Supabase secrets store:

```bash
supabase secrets list --project-ref wbasvhvvismukaqdnouk
supabase secrets set JOBBER_WEBHOOK_SECRET=<value> --project-ref wbasvhvvismukaqdnouk
```

Secrets update live — no redeploy needed.

### Rollback

If a deploy breaks something:

1. **Immediate mitigation:** disable the function. Dashboard → Edge Functions → select function → Disable. The source system will queue webhooks (up to their retry window) and redeliver when re-enabled.
2. **Revert the code** in git: `git revert <bad-commit>`.
3. **Redeploy:** `supabase functions deploy <name>`.
4. **Re-enable** in the dashboard.
5. **Backfill missed events:** in most cases not needed, Jobber and Samsara retry failed deliveries for 24 h, and the 5-minute Jobber poll plus the drift-reconcile jobs pick up Jobber changes on their own. If longer gap, trigger manual resync by editing the entity in the source.

### Logs

```bash
supabase functions logs webhook-jobber --project-ref wbasvhvvismukaqdnouk --tail
```

Or: Dashboard → Edge Functions → select function → Logs tab.

---

## 5. Samsara webhook registration

> ⚠ **This section is the 2026-04-20 state, kept as history (noted 2026-12-02).** Since then telemetry has come from polling (section 6: 439,844 rows by 2026-05-04), and [architecture.md](architecture.md) records `webhook-samsara` receiving events. Re-check the live registrations before following the fix below.

**Status on 2026-04-20: BLOCKED.** Samsara webhook registration returns an auth error because the `SAMSARA_API_TOKEN` lacks the "Webhooks write" scope.

**Consequence (then):** `vehicle_telemetry_readings` is at 0 rows. `v_vehicle_telemetry_latest` returns empty. GPS enrichment on visits stops working for new visits.

### Fix

1. Log into Samsara dashboard: https://cloud.samsara.com/ → Admin Settings → API Tokens.
2. Locate the token currently in `SAMSARA_API_TOKEN` (or create a new one).
3. Edit permissions → enable **"Webhooks write"** scope.
4. If the token value changed, update:
   - `.env` (local)
   - `supabase secrets set SAMSARA_API_TOKEN=<new-value> --project-ref wbasvhvvismukaqdnouk`
5. Run `node scripts/webhooks/register-samsara.js` — should return 201 with the registered webhook ID.
6. Verify: trigger a vehicle event (e.g. drive Moises briefly) and check:

```sql
SELECT COUNT(*) FROM webhook_events_log
WHERE source_system = 'samsara' AND created_at > NOW() - INTERVAL '1 hour';
```

---

## 6. Outstanding population gaps

Tables with 0 rows that should eventually have data. Tracked here because each has a specific blocker.

| Table | Rows | Blocker | Path to fix |
|---|---|---|---|
| `vehicle_telemetry_readings` | **439,844** ✅ | Polling cron live every 10min + 4-month historical backfill complete 2026-05-04 (Jan 1 → May 3). ⚠ The cron is GitHub `samsara-poll.yml`, and GitHub timed jobs have run only every 4 to 8 hours since 2026-08-27. | none |
| `visit_assignments` | 1,677 | ✅ Populated via populate.js fixup pass (1,398 visits × 14 employees) | — (no action needed; doc drift fixed 2026-04-21) |
| `notes` / `photos` / `photo_links` | 1,853 / 7,137 / **9,433** | Jobber migration complete 2026-04-21 + late-photo recovery 2026-05-01 (76 → 19 photo-less visits, +378 photos, +1,290 photo_links). | — |
| `jobber_oversized_attachments` | 35 | Files > 50 MB skipped by the migration (Supabase Pro bucket cap). Tracked for recovery pass. | Plan upgrade or external storage |
| `visits.vehicle_id` | **326 / 422 (77%)** of completed 2026 visits | Hourly cron derives via Samsara GPS cross-reference. Remaining 23% are cancellations/off-site/GPS gaps. | See ADR 012 |
| `properties.latitude/longitude` | **437 / 438 (99.8%)** | Tiered geocoding done 2026-05-04. Remaining 1 has no street address (orphan). | See ADR 013 |

### `visit_assignments` re-pull plan

1. Write a new endpoint in `webhook-jobber` that accepts `{action: 'backfill', visitIds: [...]}`.
2. For each visit ID, query Jobber GraphQL with the `assignedUsers` subfield.
3. Upsert to `visit_assignments`.
4. Rate-limit: batch of 50 visits per call, 2-second delay, max 1,500 req per 5-min window (stays well under Jobber's 2,500 / 5-min).
5. Trigger via `curl` or a one-shot script; run overnight.

---

## 7. Daily / weekly ops checks

### Daily (automatable, 5 min)

```sql
-- 1. Webhook pulse — all three sources should be live
SELECT source_system, COUNT(*) FILTER (WHERE status='processed') AS ok,
       COUNT(*) FILTER (WHERE status='failed') AS failed,
       MAX(created_at) AS last_seen
FROM webhook_events_log
WHERE created_at > NOW() - INTERVAL '24 hours'
GROUP BY source_system;

-- 2. Token health
SELECT source_system, expires_at, now() > expires_at AS expired
FROM webhook_tokens;

-- 3. Late clients (operationally critical)
SELECT COUNT(*) FROM clients_due_service WHERE status IN ('Late','Critical');
```

### Weekly (5 min)

```sql
-- 1. FK integrity sweep — should all return 0
SELECT 'orphan visits' AS check, COUNT(*)
FROM visits v LEFT JOIN clients c ON c.id = v.client_id
WHERE c.id IS NULL
UNION ALL
SELECT 'orphan visit_assignments', COUNT(*)
FROM visit_assignments va LEFT JOIN visits v ON v.id = va.visit_id
WHERE v.id IS NULL
UNION ALL
SELECT 'orphan manifest_visits', COUNT(*)
FROM manifest_visits mv LEFT JOIN derm_manifests m ON m.id = mv.manifest_id
WHERE m.id IS NULL;

-- 2. entity_source_links coverage (entities missing their source ID)
SELECT 'clients without jobber link' AS check, COUNT(*)
FROM clients c
WHERE NOT EXISTS (
  SELECT 1 FROM entity_source_links esl
  WHERE esl.entity_type = 'client' AND esl.entity_id = c.id AND esl.source_system = 'jobber'
);
```

### Monthly (~15 min)

- Rotate any quarterly-due secrets (see [security.md](security.md#routine-quarterly)).
- `webhook_events_log` retention is automatic: pg_cron `daily-cleanup` (03:00 UTC) runs `public.fn_daily_cleanup()`, which deletes rows older than 30 days and clears stuck `needs_populate` flags. To run it by hand: `select public.fn_daily_cleanup();` (returns the counts).
- Review row counts vs. source systems (spot-check 10 clients, 10 visits, 10 invoices).
- Review open items in this runbook — anything still blocked after 30 days gets escalated to Fred + Viktor.

---

## 8. Recurring visit generation (Supabase-native)

**Update 2026-10-07:** `cron_generate_recurring_visits.js` and `generate-recurring-visits.yml` are retired 2026-10-07 (timed-jobs move step 0). Visits are generated in Postgres by pg_cron `sa-visit-generation` (`public.fn_generate_sa_visits`); see `docs/jobber-calendar-job-migration/service-agreement-visit-generation.md`. The rest of this section describes the retired `service_configs` generator and is kept as a record.

The recurring visit schedule for `ACTIVE` / `Recuring` clients was generated by a Supabase-native daily cron. This replaces the legacy Airtable button-triggered automation as part of the May–June 2026 sunset (see [ADR 015](decisions/015-supabase-native-recurring-visits.md)).

### How to fire manually

```bash
# The GitHub workflow is deleted. Run the Postgres generator instead (SQL, Management API):
# dry run (no writes):
select public.fn_generate_sa_visits(p_dry_run => true);
# one client:
select public.fn_generate_sa_visits(p_client_id => <client id>);
```

### What it does, in plain language

For every `ACTIVE` or `Recuring` client × every `service_configs` row with `frequency_days > 0`:

1. Compute the chain anchor (precedence): `MAX(scheduled.visit_date) + freq` → `MAX(completed.visit_date) + freq` → `service_configs.first_visit` → `today + freq`.
2. Generate candidate dates forward until **both** are satisfied: (a) end of next calendar month reached, (b) at least 1 future visit exists for that client+service.
3. For each candidate, check `visits` for any row at `(client_id, service_type, visit_date ±7 days, visit_status IN scheduled/late/today/completed)` — if found, skip. Idempotent: never duplicates.
4. INSERT new rows with `source='supabase_cron'`, `visit_status='scheduled'`, `title='<client_code> - Scheduled <service_type>'`.
5. Write one `sync_log` row per run with totals (job_name `generate_recurring_visits`).

### How to enable the daily schedule

Nothing to enable: pg_cron `sa-visit-generation` runs daily. The GitHub workflow this step edited was retired 2026-10-07 (timed-jobs move step 0).

### Interaction with Jobber + the merge logic

The cron writes rows with `source='supabase_cron'`. When a Jobber visit later arrives via `webhook-jobber.handleVisit` matching one of those rows by `(client_id, service_type, visit_date ±7 days)`, the existing row is **PROMOTED** (UPDATEd in place; `source` becomes `'jobber'`; Jobber `entity_source_link` attached). Single row per logical visit; no duplicates.

(History: this paragraph expected a Jobber sunset in June 2026. It did not happen; Jobber is still live, so the promotion path still matters for any `supabase_cron` row that remains.)

### INACTIVE / PAUSED clients

A Postgres trigger (`trg_clients_wipe_upcoming_on_inactive`) auto-deletes a client's scheduled future visits on `status` transition into `INACTIVE` or `PAUSED`. The cron filters them out at SELECT time too (belt + suspenders).

### If something looks wrong

```sql
-- 1. Last cron run + outcome:
SELECT * FROM sync_log WHERE job_name='generate_recurring_visits' ORDER BY started_at DESC LIMIT 5;

-- 2. Coverage check — how many active recurring clients have a scheduled future visit?
SELECT sc.service_type, COUNT(DISTINCT c.id) AS clients, COUNT(DISTINCT v.id) AS scheduled_future
FROM clients c
JOIN service_configs sc ON sc.client_id = c.id
LEFT JOIN visits v ON v.client_id = c.id AND v.service_type = sc.service_type
                    AND v.visit_status = 'scheduled' AND v.visit_date >= CURRENT_DATE
WHERE c.status IN ('ACTIVE','Recuring') AND sc.frequency_days > 0
GROUP BY sc.service_type ORDER BY sc.service_type;

-- 3. Source breakdown of scheduled visits:
SELECT source, COUNT(*) FROM visits
WHERE visit_status='scheduled' AND visit_date >= CURRENT_DATE
GROUP BY source ORDER BY COUNT(*) DESC;

-- 4. Orphan supabase_cron placeholders past their date (cron didn't get promoted by Jobber):
SELECT * FROM visits
WHERE source='supabase_cron' AND visit_status='scheduled' AND visit_date < CURRENT_DATE - INTERVAL '14 days';
-- Safe to delete:
-- DELETE FROM visits WHERE source='supabase_cron' AND visit_status='scheduled' AND visit_date < CURRENT_DATE - INTERVAL '14 days';
```

---

## 9. Incident log

Documented incidents for future learning. Add a row when something breaks and gets fixed.

| Date | Incident | Root cause | Fix | Prevention |
|---|---|---|---|---|
| 2026-04-14 | `vehicle_fuel_readings.fuel_gallons` was a stored 3NF violation | Pre-standing-check design | Dropped column, renamed table to `vehicle_telemetry_readings`, added view | [ADR 005](decisions/005-3nf-standing-check.md) |
| 2026-04-15..19 | Daily-sync GitHub workflow red for 5 consecutive days | `JOBBER_ACCESS_TOKEN` GH Secret drift — workflow refreshes token in-memory but can't self-update secrets | Deleted workflow (`5253c2b`); webhooks cover the real-time path | [ADR 001](decisions/001-webhooks-over-cron.md) |
| 2026-04-20 | GitHub PAT `ghp_cPxzQL...` embedded in `.git/config`, exposed via `git remote -v` | Initial `git init` used token-in-URL auth | Stripped PAT from remote URL; moved to `gh auth login` keyring | [security.md](security.md#rules-non-negotiable) rule 2 |
| 2026-04-20 | `visits.is_complete`, `service_configs.{next_visit, status}` were stored derived columns | Pre-standing-check design; columns created before 3NF enforcement was explicit | Dropped columns, rebuilt 5 dependent views with inline derivations | [ADR 010](decisions/010-drop-stored-derived-columns.md) |
| 2026-04-20 | 132 clients had `status = 'Recuring'` (typo, missing 'r') | Airtable-sourced typo, propagated via populate.js | Normalized to `RECURRING`; views updated to canonical spelling | Add a CHECK constraint or status enum in future |
| 2026-04-20 | Photo architecture fragmented across `visit_photos`, `inspection_photos`, and inline `properties.location_photo_url` | Before/after treated as intrinsic to the photo (it isn't — it's a link attribute) | Unified to `photos` + `photo_links` polymorphic pair, superseding [ADR 008](decisions/008-photos-normalized-out.md) | [ADR 009](decisions/009-unified-photos-architecture.md) |
| 2026-04-20 | Jobber notes GraphQL query with `first: 50` + `fileAttachments { url }` rejected by Jobber with THROTTLED (requested cost ~25k > 10k budget ceiling) — never executed | Jobber's cost calculator multiplies page_size × nested-field-count and rejects queries with requested_cost > max_budget | Lowered `NOTES_PAGE_SIZE` to 10 (requested ~5k, actual ~50). Documented in extractor header comment. | Any future deep query: estimate requested cost before production use (fetch small page first, check `extensions.cost.requestedQueryCost`) |
| 2026-04-20 | Jobber `JobNoteUnion.nodes` returned the same ClientNote surfaced via both `client.notes` and `job.notes` connections | Jobber's JobNoteUnion `possibleTypes` includes ClientNote — inherited client notes show up on each job | Dedup by `note.id` in `fetchJobberClientNotes` using a Set | Always dedupe when a GraphQL Union type could surface the same node via multiple paths |
| 2026-04-20 | Supabase Storage bucket rejected >50 MB videos with HTTP 413 (bucket set at 500 MB but Pro plan caps it at 50 MB) | Supabase Pro hard-caps bucket `file_size_limit` at 50 MB — the PUT on /storage/v1/bucket/{name} silently rejects larger values without updating | Track oversized files in `jobber_oversized_attachments` with signed Jobber URL + metadata. Deferred recovery. | Before assuming a config limit is honored, verify via GET after PUT |
| 2026-04-20/21 | Jobber migration script crashed twice on `getaddrinfo ENOTFOUND api.supabase.com` | Transient DNS resolution spikes on Cloudflare-served Supabase Management API hostname | Idempotency via `entity_source_links` made both crashes zero-data-loss; resumed from `sync_cursors` checkpoint each time | Long-running scripts that write frequently need DNS-retry logic or a resumable cursor (this one had the cursor, so recovery was ~1 line of code: reset + `--resume`) |
| 2026-04-21 | Jobber migration hung silently for 3+ hours mid-client after ECONNRESET errors | The `https.request` calls had no `setTimeout` — a half-closed TCP connection kept the promise pending forever | Added 120 s timeout to `httpRequest` helper via `req.setTimeout(ms, () => req.destroy(...))`. Caught by per-note try/catch. | Any production script making outbound HTTPS must set an explicit socket timeout. Node's default is infinite. |
| 2026-04-21 | Jobber notes+photos migration complete | — | 1,853 notes + 8,019 files (9.3 GB) migrated from 221/373 Jobber clients. 35 oversized (>50 MB) logged for recovery. Zero integrity failures. | See [`docs/_archive/jobber-migration-techlead-summary.md`](_archive/jobber-migration-techlead-summary.md) |
| 2026-04-21 | Samsara webhook audit — 12 webhooks registered, 6 pairs of duplicates; all signature-verification failed | Re-running `scripts/webhooks/register-samsara.js` created duplicate registrations (one per event type) without detecting the existing ones. Each Samsara webhook has its own signing secret → we only have 1 in `SAMSARA_WEBHOOK_SECRETS`, so only events signed with that specific secret verify | Fred to deduplicate via Samsara dashboard (keep 1 per event type), capture each kept webhook's secret, set `SAMSARA_WEBHOOK_SECRETS=secret1,secret2,…` (comma-separated list already supported by the Edge Function) | Webhook registration scripts must check existing registrations and be truly idempotent — not fire-and-forget |
| 2026-04-21 | Audit found 13 orphan Storage objects (files in bucket without a `photos` row) | Jobber migration uploaded attachments before DB-inserting the `photos` row. On per-note transaction failure (DNS crash, 503), the file stayed but the DB row didn't. | Deleted via a one-shot diff script (storage.objects LEFT JOIN photos WHERE photos.storage_path IS NULL) | Future migrations: upload-then-insert remains the right order (upload failures are cheap; DB failures without upload would leave the note pointing at nothing). Accept orphans as a known outcome + cleanup script |
| 2026-04-21 | Documentation drift audit: `visit_assignments` reported as 0 rows across multiple docs; reality was 1,677 rows from populate.js fixup pass | Mid-build documentation never updated when populate.js fixup pass 5 (text-match `visits.completed_by` → `employees.full_name`) populated the table. The "blocked on Jobber API rate limits" label was from a pre-populate state. | Updated [schema.md](schema.md), [CLAUDE.md](https://github.com/webunclogmecom/supabase/blob/main/CLAUDE.md), this doc, [migration-plan.md](_archive/migration-plan.md) | After any fixup pass in populate.js runs, mark the relevant docs as covered in the same commit |

*Add new rows in chronological order. Keep the "Prevention" column actionable — what procedural change prevents a repeat?*

## Webhook silence diagnosis (added 2026-05-16)

(Airtable lines in this section are history: Airtable was fully retired on 2026-07-24, so silence from it is expected and is not an incident.)

### Symptom
`webhook_events_log` shows no recent entries for `source_system='jobber'` or `source_system='airtable'`. Last events:
- Jobber: 2026-05-11 23:36 UTC
- Airtable: 2026-05-13 17:17 UTC

### Quick check
```sql
SELECT source_system, MAX(created_at) AS last_event
FROM webhook_events_log
GROUP BY source_system;
```

If the latest timestamp is more than a few hours old, webhooks are silently dead.

### Diagnosis path
1. Open Supabase Dashboard → Edge Functions → webhook-{source} → Logs.
2. Filter to last 7 days.
3. Cases:
   - **0 invocations** → source-side issue (subscription deleted/disabled).
   - **invocations returning 401/403** → signature/secret mismatch; rotate webhook secret.
   - **invocations returning 500** → handler bug; check error_message in webhook_events_log.

### Fixing source side
- **Jobber**: Developer Center → app → Webhooks. Verify subscription URLs.
- **Airtable**: retired 2026-07-24; nothing to fix.
