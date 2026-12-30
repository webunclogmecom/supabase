# Timed jobs on Railway (project "UnclogMe Timed Jobs")

The scheduled jobs that GitHub ran unreliably (every 4 to 8 hours, whatever the cron said) move here, one
Railway **cron service per schedule**. Decision log: `docs/audits/2026-10-07_timed_jobs_move.md`.

- **Project:** UnclogMe Timed Jobs, workspace Unclogme (id `0488911d-3f3d-414b-8783-89234f808513`). Kept
  apart from `UnclogMe Backups` on purpose: these jobs hold the service-role key, the backups hold every copy
  of the data, and nobody should get both from one project. Who administers it is recorded in the team's
  private access register, not in this public repo.
- **Every service** deploys from `webunclogmecom/supabase`, branch `main`, repo root. Its settings (start
  command, cron in UTC, watch paths, restart policy NEVER, builder) live in **`services.json`** here and are
  pushed with **`node services/timed-jobs/apply.js`** (shows drift, exit 1) / **`--apply`** (writes it).
  Since 2026-12-20 the file holds one block per Railway project (`projects` > name > `id` + `services`), so a
  job can live in another project (the Railway restructure: the watchdog moves to its own project).
  Change the file, then apply; never edit those settings in the dashboard, or the next apply reverts them.
  ⚠ Not `railway.json`: Railway deprecated it (refused for new services, unread after 2026-12-01), and its
  replacement `.railway/railway.ts` cannot express cron, watch paths or restart policy yet (2026-10-07).
- **Every command runs through `scripts/sync/run_logged.js <source>`**, which writes one `public.sync_log` row
  per run (success or error, exit code, duration, stderr tail) and kills a run that passes `RUN_TIMEOUT_MIN`
  (Railway has no timeout, and a run that never exits blocks every later run of its service). Test:
  `node scripts/sync/run_logged.test.js`.
- **Health:** each service's source is added to the watched list in `log_jobber_sync_health` at its own
  cut-over, not before (an empty source would read stale on day one). The two Samsara services also have their own
  watchdog every 10 minutes (`public.log_samsara_feed_health`, `2026-10-15_2230`) that emails Fred at once when one
  stops storing data, and since `2026-10-16_0945` presses Railway "Run now" by itself when one has not run for 15
  minutes (a Railway PROJECT token for this project's production environment, in the Supabase vault secret
  `railway_timed_jobs_token`; a person creates it, the session's Railway login may not). Retry, catch-up, fallback and the guards on the jobs that use the data:
  `docs/reference/samsara-feeds-resilience.md`.
- **"Deploy Crashed" email from Railway** = one cron RUN exited non-zero (the deployment itself stays COMPLETED; the
  run is red in Cron Runs, times in CEST). Read that run's `sync_log` row before touching the deploy. A Samsara
  run that failed after about 195 s with "gave no answer" is three timeouts in a row; the next good run refills the
  gap by itself (2026-11-02, `docs/reference/samsara-feeds-resilience.md`, "When the alert comes" step 2).
  🛑 **Since 2026-11-02 a Samsara outage sends NO such email** (Fred: "stop the Railway emails for Samsara outages"):
  the run exits 75, `run_logged.js` logs it as an `error` row and exits 0 on Railway, so Cron Runs show it green and
  the Samsara watchdog emails instead once a feed is 20 minutes stale. Exit 75 means that for any job run through
  `run_logged.js`, so use it only for "the source did not answer". Details: the same doc, layer 1.

## Services

| service | config | cron (UTC) | source | variables | status |
|---|---|---|---|---|---|
| samsara-gps | `services.json` | `*/5 * * * *` | `railway_samsara_gps` | SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SAMSARA_API_TOKEN, AUTO_LOOKBACK_H=168 (since 2026-10-16; a week takes ~16 s), RUN_TIMEOUT_MIN=30 | live since 2026-10-07 12:15 ET; sole runner since 2026-10-08 10:48 ET (GitHub schedule removed); health-watched at 30 min; watchdog every 10 min + manual fallback workflow "Samsara GPS (fallback)" (2026-10-16) |
| samsara-readings | `services.json` | `*/5 * * * *` | `railway_samsara_readings` | SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SAMSARA_API_TOKEN, RUN_TIMEOUT_MIN=10 | created 2026-10-12 (tank sensors on Moises + truck RPM/PTO/geofence events, plan `docs/superpowers/specs/2026-10-12-samsara-tank-sensors-db-plan.md`); history from 2026-08-20 backfilled locally the same day (sync_log 77921 = the resume point); live on Railway since 2026-10-12 ~17:10 ET (secrets set by Fred); health-watched at 30 min (`2026-10-12_2120`); watchdog every 10 min + manual fallback workflow "Samsara tank readings (fallback)" (2026-10-16) |
| note-photo | `services.json` | `5 * * * *` | `railway_note_photo` (and the script's own `jobber_note_photo_sync`) | SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (the timed_jobs secret key, set by Fred 2026-11-24), RUN_TIMEOUT_MIN=45 | live since 2026-11-24 ~12:08 ET (Trello #247); sole runner (GitHub schedule removed, its workflow kept as a manual button); 14 days at 05 UTC, else 3; "no run" after 2 h reaches Fred at once (`log_jobber_note_photo_health` hourly, fast lane) and the daily health email (`log_jobber_sync_health`) |

| db-watchdog | `services.json` | `*/5 * * * *` | `db-watchdog` (its own row, NOT through `run_logged.js`: that wrapper writes to the database, the thing it watches) and once a day `db-digest` | SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (references to samsara-gps), SUPABASE_PAT and SLACK_BOT_TOKEN (pasted by Fred, 2026-12-08); a volume at `/data` holds its state file | live since 2026-12-08 7:46 PM ET (Trello #265): posts in #apps-notifications only when the database is in trouble (spec `docs/specs/2026-12-08-db-watchdog-265.md`); since 2026-12-08 ~10 PM ET it also reads yesterday's logs once a day after 6 AM ET for the morning health email (Fred chose this over a GitHub job, whose daily runs start 8 to 14 hours late). If it stops, the health email says so (`db-watchdog:stopped`, 30 minutes without a row) |

Planned next (plan section 3.3): notes-import (temporary), jobber-visit-nightly.

🛑 **To stop a timed job for good: take its schedule off first** (`serviceInstanceUpdate` with `cronSchedule: null`), then unlink
the repo (`serviceDisconnect`) and remove the deployment. With the schedule on, Railway redeploys it by itself at the next mark
(measured 2026-12-30 on the old `db-watchdog` of UnclogMe · Data Sync: twice; since then only the one in UnclogMe · Monitoring runs).

🛑 **db-watchdog: check the deployment after EVERY change (measured 2026-12-08/09).** A variable change through the API
or the dashboard started NO deployment (the dashboard stages it until "Deploy" is pressed), and the first push to
`scripts/watchdog/**` (c8bea9c0, Dec 9 00:11 UTC) did not deploy either, while a later push (e3ba93ec, 03:06 UTC) did.
So after a change, read the newest deployment and its commit; if it is not yours, redeploy with the GraphQL mutation
`serviceInstanceDeployV2(serviceId, environmentId)` (the session's Railway CLI login may; refresh it with
`railway whoami` if it answers "Not Authorized"). The CLI login may NOT create a service: Fred created db-watchdog
in the dashboard (Railway's GitHub authorization opens a popup the built-in browser blocks).
⚠ A run before its tokens existed marked an alert as sent with nothing posted (fixed in c8bea9c0: no Slack token
never counts as sent). Test mode: `WATCHDOG_TEST=1` marks posts [TEST] and never pings; any limit is an env value
(`WATCHDOG_MEM_MIN_PCT=95` forces a memory alert). Remove both, and deploy, when done.
2026-12-09: posts as "Database Watchdog" (icon `_brand/favicons/database-watchdog`), reads a problem twice 65 s apart
(`WATCHDOG_CONFIRM_SEC`), never alerts on Supabase's health page alone, posts once per server restart, no yellow posts
(`97f010ee`, `f456b9c6`). Both pushes deployed by themselves.

## Secrets

Values are never in this repo. They are copied from `Supabase/.env` into the service's Railway variables by
a person (the Claude sessions do not type secrets), with `node services/timed-jobs/set-secrets.js <service> KEY ...`
run from the `Supabase` folder (works in PowerShell; values go to the Railway CLI on stdin and are never printed).
Give each service only the variables in its row.

🛑 **Since 2026-10-22 (Railway breach rotation) Railway's `SUPABASE_SERVICE_ROLE_KEY` is NOT the legacy service-role
JWT.** It is a Supabase secret key (`sb_secret_`) of its own: "railway" from 2026-10-22, and since 2026-11-01 (the
offboarding rotation) "timed_jobs", used by these two services only ("railway" was split into timed_jobs,
gdo_slack_bot and pdf_service, then deleted). `Supabase/.env` keeps the timed_jobs value under the old name
`SUPABASE_RAILWAY_SECRET_KEY`, so the command is unchanged:
`node services/timed-jobs/set-secrets.js <service> SUPABASE_SERVICE_ROLE_KEY=SUPABASE_RAILWAY_SECRET_KEY`.
A plain `SUPABASE_SERVICE_ROLE_KEY` would copy the legacy key back. `SAMSARA_API_TOKEN` was replaced on 2026-10-22
and again on 2026-11-02. Record: `docs/audits/2026-10-22_railway_breach_rotation.md` (section 10 for November).

## Rollback and fallback

For 2 weeks after a cut-over the old GitHub workflow keeps its manual button (`workflow_dispatch`) with the
schedule removed. To roll back: put the `schedule:` back in that file and pause the Railway service.
The two Samsara services keep a GitHub workflow for good, as the FALLBACK RUNNER (manual, run through
`run_logged.js` under `github_samsara_gps` / `github_samsara_readings`): `samsara-locations-history.yml` ("Samsara GPS
(fallback)", not deleted on 2026-10-22 as first planned) and `samsara-readings-fallback.yml`.
