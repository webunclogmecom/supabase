# Prod database crash, and the Supabase setup check that followed (2026-12-02)

Written by the session named Supabase. The upgrade and SSL part has its own record:
[2026-12-02_postgres_upgrade_and_ssl.md](2026-12-02_postgres_upgrade_and_ssl.md). Decisions and what is built:
`docs/decisions-to-build.md`, section 2, "Supabase setup after the 2026-12-02 crash". The pages Fred picked from are
local (`mockups/2026-12-02-supabase-check.html`, versions 1 to 4, and the two review reports
`mockups/2026-12-02-supabase-skills-fit.md`, `mockups/2026-12-02-ops-portal-audit.md`).

## 1. The crash

- **1:19 to 1:46 PM ET** a 13-agent audit workflow ran rolled-back rehearsals on Prod in parallel. The Medium server
  (`ci_medium`, 2 shared CPUs, 4 GB) ran out of memory; Postgres restarted several times, then was down until
  **2:05 PM ET**. Every app was down. Each new connection reserves on paper about `shared_buffers` (1 GB), so a burst of
  heavy sessions exhausts memory long before CPU.
- **2:13:55 PM ET** a second restart: Fred saving the Realtime pool settings (database 5, Postgres Changes 4). Fred
  confirmed the time ("yeah around that time"). Not a second crash. Saving Realtime settings restarts and disconnects
  every client, so it is done out of hours (a default Fred picked).
- **Rule** (root `CLAUDE.md` section 3, the same day): at most 3 agents query Prod at once; a heavy rehearsal runs alone;
  read `/v1/projects/{ref}/health` between waves. Fan out the reading of code, never the queries.

## 2. What the logs said about normal load (Nov 26 to Dec 2)

Read through the logs API (`/analytics/endpoints/logs`, ClickHouse SQL, `from logs where source = 'edge_logs'`,
fields in `log_attributes['...']`, 24 hours per query).
- **Normal hours are light.** Dec 1: 101,714 API reads, 9,971 s of database time; every hour p95 under 0.34 s and 0
  errors, except 10 to 11 AM ET (165 5xx, all of the day's).
- **The storm.** At 10:45 AM one agreement move in the old Visit Calendar saved 33 visits in 2 transactions, then 33
  single `sync_state` saves. Each save fires the statement-level `zzz_broadcast_inval`, and every open Calendar reloaded
  ALL its reads with only a 400 ms window: 1,723 old-Calendar requests in 5 minutes against about 120.
- **`ops.calendar_grease_estimates`:** p50 966 ms, p95 3.7 s, 618 calls a day in the old Calendar, most of the 8-second
  timeouts (Dec 1: 91 of 129). It calls `ops.fn_visit_pump_kinds` 157,000 times a day.
- **pgaudit:** the `function` class wrote 1.1 million lines (566 MB) a day, 96% of the Postgres log.
- Usage over 30 days: image transformations 1,140 of 100 included; log ingestion 28.95 of 20 GB; everything else well
  inside the plan. Platform logs are kept 7 days and are not on our disk.

## 3. Fred's picks ("A1 B1 C1 D1 E1 F1 G1 H1, all defaults") and where each stands

| pick | what | state |
|---|---|---|
| A1 | reload limit: first change at once, then at most every 5 s plus a trailing reload; reuse a read in flight; hidden tabs reload when shown; no retry on 57014; grease and hours estimates not reloaded on focus | portal LIVE (`41d9b4c`, about 4:06 PM ET); old Visit Calendar: Supabase 2 after #255; old DERM Tracker: the session named Supabase |
| B1 | make the grease estimates fast | Trello #264 (Approved) |
| C1 | pgaudit `function` off on the app roles, `log_statement_once` on | LIVE, migration `2026-12-02_2000` (`2e07b863`), ADR 010 corrected |
| D1 | spend cap off | done by Fred on the billing page |
| E1 | Postgres 17.12 + SSL enforcement | LIVE 4:17 to 4:29 PM ET, its own record |
| F1 | `cron.job_run_details` 14 days (failures 90) | LIVE, job `cron-history-trim` (id 195, `47 * * * *`); the audit log archive: section 5 |
| G1 | a watchdog (Railway check every 5 min to #apps-notifications, daily digest) | Trello #265 (Approved) |
| H1 | `ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC` | NOT applied; Supabase 2 cleared it (its go-live creates no function) |

Defaults also done: leaked password protection on (`reference/auth-settings-changes.md`);
`idle_in_transaction_session_timeout` 5 min on the database (in `_2000`). Open defaults: spread the 8 jobs that start
on the hour; index review about 2026-12-30 (the crash reset the usage counts). Also fixed in the same portal publish,
from the Ops Portal review: an endless lookup for a deleted first visit, a Dump drag that could delete the dump, a stale
Admin Review draft that could re-approve a denied bonus, a monthly report edit lost on a fast leave, a digits-only GDO
search lost on reload (Building Apps `Ops Portal/docs/08-changelog.md`, 2026-12-02).

## 4. Server size: estimated from the logs, not re-measured in a week

Fred, 2026-12-02: *"this can be estimated to previous data referencing them with the logs"*. The replay, over the worst
25 minutes of Dec 1 (10:40 to 11:05 AM ET, old Visit Calendar, API reads):
- 2,768 requests, 4,160 s of database time; 41% of it (1,688 s, 185 calls) was `calendar_grease_estimates`.
- A browser's traffic fell in 262 distinct seconds but only 104 distinct 5-second windows. With the limit a browser
  reloads at most once per 5 s, so its other reads scale by 104 / 262 = 0.40. Browsers are counted by IP and user
  agent, so two tabs on one computer count as one: the real cut is a little smaller than this.
- Grease estimates are no longer reloaded on each change or on focus (5 minutes fresh), so the 185 calls fall to a few.
- **Estimate: about 4,160 s down to about 1,100 s for the same storm (roughly 70% less)**, with the old Calendar's
  half of A1 in place. B1 (#264) would take most of what is left.
- Outside storms the day is light (above). **Decision: stay on Medium.** Move to Large (about $50 a month more) when the
  watchdog (#265) shows memory commitment over 80% on a normal day, or the database falls over with no burst of our own.

## 5. The audit log archive

`audit.logs` is partitioned by month (pg_partman). The first row is 2026-05-17. Sizes: May 20 MB, Jun 18, Jul 42, Aug 55,
Sep 56, Oct 75, Nov 83 MB; about 360 MB in all, growing about 1 GB a year. The disk is 8 GB with 2.1 GB used. With
"keep 12 months" the first month to leave the database is May 2026, in May 2027: that is the only reason the plan said
May 2027. Fred, 2026-12-02: *"why so late? if it's a good practice we can start now"*. Open for his answer (the copy
job can be built now; how many months stay in the database is his call).
