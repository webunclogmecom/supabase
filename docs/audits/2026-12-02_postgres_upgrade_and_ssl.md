# Prod Postgres upgrade 17.6 to 17.12 and SSL enforcement (2026-12-02)

Pick E1 of the Supabase check (`decisions-to-build.md`, "Supabase setup after the 2026-12-02 crash"). Fred: "you can do
it now", then "all the sessions are idle, so go ahead and start". Done through the Management API by the session named
Supabase; WORKING-NOW claim `e50b0fa`.

## What happened (ET)

| time | step |
|---|---|
| 4:15 PM | snapshot of settings, grants and counts (below); last own backup 3:17 PM ET, success |
| 4:17 PM | `POST /v1/projects/{ref}/upgrade` `{"target_version":"17","release_channel":"ga"}` (tracking `bb111678`) |
| 4:20 PM | data upgrade started |
| 4:23 PM | data upgrade done |
| 4:25 PM | `ACTIVE_HEALTHY` on `17.12.0.002`: **8 minutes offline in all** (the API had estimated "1 hour", its smallest unit) |
| 4:29 PM | `PUT /v1/projects/{ref}/ssl-enforcement` `{"requestedConfig":{"database":true}}`, applied |

- 🛑 **The upgrade API takes the Postgres MAJOR (`"17"`), not the image name.** `supabase-postgres-17.12.0.002` answered
  400 "Invalid database engine selected" (nothing started). Read `GET /upgrade/eligibility` first: it lists the target,
  objects that would be dropped, unsupported extensions and warnings (all empty here).
- The upgrade's own statements reach the Postgres logs: at 4:22:41 PM it re-ran the role memberships (`GRANT anon TO
  authenticator ...`, 22 lines, the standard set). No table or function GRANT was logged.

## Checked after, against the snapshot

Same before and after: every role setting (the access gate `pgrst.db_pre_request` on `authenticator`, pgaudit, the
statement timeouts), the database settings (`idle_in_transaction_session_timeout` 5 min, max_connections 120,
shared_buffers), all 63 cron jobs (names, schedules, active), the event triggers (`rls_auto_enable` on), the Realtime
publication, object counts per schema (tables, views, functions, triggers, policies), row counts, vault secrets. Auth
720 / 168 h, `ci_medium`. Changed as expected: `pg_net` 0.20.0 to 0.20.4, `supabase_vault` 0.3.1 to 0.3.2.

⚠ **The fingerprints of the table and function grants changed**, and only the fingerprint was kept (an md5 over
`relacl::text`), so the change cannot be named from the live database. What was checked instead, all as expected:
`anon` and `PUBLIC` hold nothing on any table or view in the app schemas; no API role reads `audit.logs` or the `audit`
schema; none reads `leads`; no `hr` table is granted to an API role except `hr.access_refusals` SELECT to service_role;
RLS on for every app table; the functions `anon` can run are the Field Portal's `customer.*` readers, trigger functions
and pure helpers. The likely cause is representation (order of the entries, or an empty ACL written out explicitly),
not a different privilege. The byte-level answer is in the 3:17 PM ET backup on the Railway volume (`railway ssh`
needs an SSH key on the Railway account). ⇒ **Next time, keep the full list, not a hash**: the sorted
`aclexplode` rows (`grantee:privilege` per object) as a file, so a before/after diff names the object.

After: REST 200 with `x-access-gate: pass`; anon refused (42501); Auth and Storage 200; 16 cron runs, all succeeded;
pg_net 200s; Jobber poll, payments, Samsara GPS and tank feeds all success; the live Ops Portal Calendar loaded (147
visits, 19 database requests, all 200).

## SSL enforcement

Connection logging is off, so the logs cannot list who connects. From the code, two outside clients open Postgres
connections; everything else uses the HTTP APIs, which are always TLS:
- **db-backup** (Railway): `PGSSLMODE` defaults to `require` in `services/db-backup/backup.sh`. Its 5:17 PM ET run, the first after enforcement, succeeded in 7 s (`sync_log` `db_backup`).
- **`sync-jobber-poll`** (edge function, Deno postgres `Client(SUPABASE_DB_URL)`): TLS first by default. Its run at
  4:31 PM ET, after enforcement, succeeded; it writes that row only after its own connection opened.

Live connections at 4:28 PM: all TLS 1.3 except Supabase's own `postgres_exporter` from `::1` (inside the server; not
covered by enforcement).

⚠ Right after enforcement Realtime's health read `db_connected: false` for over 2 minutes. That is lazy, not broken:
Realtime opens its database connection when someone subscribes (`connected_cluster: 0`). A test client subscribed to a
private channel and received a message sent from the database with `realtime.send` in 0.7 s (the path the portal's live
refresh uses). Do not undo SSL on that health field alone.

🛑 **From now on a new direct Postgres client must use SSL** (`sslmode=require` or stricter), or it is refused.
Undo: the same `PUT` with `"database": false`.
