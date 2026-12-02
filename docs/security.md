# Security

Secrets handling, token lifecycle, access control, and incident response for the Unclogme Supabase database.

> **Corrected 2026-12-02:** Airtable was fully retired on 2026-07-24 and Odoo.sh was dropped on 2026-07-08, so every Airtable or Odoo line below is history. The staff apps live in the Ops Portal (`ops.unclogme.app`) and sign in through Supabase Auth; who may use what is set per app in the HR App (`hr.access_*`, see "Access control (people)").

---

## Threat model (what we're protecting against)

| Asset | Threat | Mitigation |
|---|---|---|
| Client PII (name, address, phone, email) | Unauthorized read → privacy breach, DERM audit exposure | Service-role key never in frontend; RLS policies; office/field role split |
| Invoice / A/R data | Unauthorized read or manipulation → financial fraud | Only `dev` group has direct write; payments flow via Jobber, audited |
| DERM manifest numbers | Forgery or destruction → compliance violation, $500–$3,000 fines × N | Append-only write path; `webhook_events_log` for audit |
| API tokens (Jobber, Samsara, the Fillout inbound key; Airtable until its retirement on 2026-07-24) | Token exfil → source-system access | `webhook_tokens` table, service-role-only; never in frontend code |
| GitHub PATs | Accidental commit → repo push access | gh keyring auth (not embedded in `.git/config`); PAT scope review |
| Supabase service-role JWT | Leak → full DB admin | Never in browser; Edge Function secrets only; rotate on any suspicion |

---

## Secrets inventory

Every secret the project uses, where it lives, and how to rotate.

| Secret | Purpose | Stored in | Rotation |
|---|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | Full DB access for scripts + Edge Functions | `.env` (local). ⚠ In the Edge Functions the injected variable of this name holds the project's DEFAULT SECRET KEY (`sb_secret_`), not the legacy JWT (measured 2026-10-22 in the API logs) | 🛑 **Cannot be rotated** since the project moved to JWT signing keys: the legacy anon and service_role keys can only be DISABLED, both together (Settings, API Keys), after every consumer has moved to the publishable / secret keys (SECURITY-16). New consumers get their own secret key (`sb_secret_`, revocable alone): Railway's is "railway" since 2026-10-22 (`docs/audits/2026-10-22_railway_breach_rotation.md`) |
| `SUPABASE_PAT` | Management plane (CLI, Edge Function deploy) | `.env` (local only) | https://supabase.com/dashboard/account/tokens — regenerate |
| `JOBBER_CLIENT_ID` + `JOBBER_CLIENT_SECRET` | OAuth app identity | `.env` | Jobber Developer Center — regenerate OAuth app |
| `JOBBER_ACCESS_TOKEN` + `JOBBER_REFRESH_TOKEN` | Jobber API auth (refreshed ~every 60 min) | `webhook_tokens` row `source_system='jobber'` | Run `node scripts/jobber_auth.js` → paste new tokens → UPDATE `webhook_tokens` |
| `SAMSARA_API_TOKEN` | Samsara REST + webhook registration | `.env` + Edge Function secrets | Samsara dashboard → API tokens → Regenerate |
| ~~`AIRTABLE_PAT`~~ | ~~Airtable Personal Access Token~~ | **Not used since Airtable was fully retired on 2026-07-24.** Do not rotate it; revoke it at https://airtable.com/create/tokens if it still exists, and remove it from `.env` and the Edge Function secrets. |
| ~~`FILLOUT_API_KEY`~~ | ~~Fillout REST~~ | **Decommissioned 2026-04-29** — remove from `.env` if still present. |
| `FILLOUT_WEBHOOK_KEY` | Inbound key the Fillout (Zite) shift inspection forms send as `x-fillout-key` to `fillout-inspection` (fail-closed: missing secret = every request refused) | Edge Function secrets + `Supabase/.env.fillout` (gitignored) | Generate a new value, `supabase secrets set FILLOUT_WEBHOOK_KEY=...`, then update the header in BOTH forms' REST integration and republish them. See [reference/fillout-inspection-intake.md](reference/fillout-inspection-intake.md) |
| `SLACK_WEBHOOK_URL` | Slack incident alerts | `.env` + Edge Function secrets | Slack admin → Incoming Webhooks |
| GitHub PAT (user-level) | `gh` CLI + git push | Windows Credential Manager / macOS Keychain (via `gh auth login`) | https://github.com/settings/tokens |
| `edge_invoke_service_key` / `jobber_push_service_key` | service_role bearer used by pg_cron/trigger functions to invoke Edge Functions | **Supabase Vault** (`vault.decrypted_secrets`), read inside SECDEF fns | Rotates with the service_role key; update the Vault rows, not any cron command. Currently the SAME value under two names. |
| ~~`SYNC_TRIGGER_KEY`~~ / ~~`x-sync-key`~~ | ~~Bespoke shared secret gating the 3 jobber sync Edge Functions~~ | **RETIRED 2026-07-29** (`2026-07-29e/f/g`, commit `44fb5d4`). Was a plaintext literal in `cron.job.command`. No deployed code reads it. The Functions secret may still be set; it is inert. | Do not reissue. Those functions now use the service_role bearer above. |

### Rules, non-negotiable

1. **Never commit `.env`.** `.env` is in `.gitignore`. Use `.env.example` as the template.
2. **Never embed a token in a git remote URL.** `git remote -v` should never show a token. Use `gh auth login` (keyring) instead.
3. **Never paste secrets into Slack, email, or docs.** If a secret is exposed in any logged channel, treat as compromised.
4. **Never reuse a dev/local token in production Edge Functions.** Function secrets are set via `supabase secrets set`, not via repo file.
5. **The `anon` key is public by design** and can be shipped in frontend code — its safety depends on RLS, not on secrecy. The `service_role` key is never public.
6. **Never put a secret in `cron.job.command`.** It is stored and returned as plaintext, so it leaks into every query result, log, screenshot and transcript that touches `cron.job`, and this repo is public (Building Apps, `webunclogmecom/ops-portal`, is private; measured 2026-10-05). Put it in **Vault** and have the cron call a `SECURITY DEFINER` function that reads it (`fn_request_jobber_push`, `fn_request_blackout_sweep`, `fn_request_jobber_sync` are the three working examples). Audit with `SELECT jobname FROM cron.job WHERE command ~* '<header-or-key-name>'`.
7. **Never write a fail-open auth gate, and `verify_jwt=true` is only half of one.** `if (KEY && header !== KEY)` grants everyone access the moment `KEY` is unset, which is the opposite of what an outage should do: prefer `if (!KEY) return 500`. And because the **`anon` key is a public, valid JWT**, the gateway's signature check alone lets anyone in. A function reachable only by machines must ALSO assert `role === 'service_role'` on the decoded token. Both halves, always.
8. **To verify a pg_net cron, read `net._http_response`, never `cron.job_run_details`.** pg_net is fire-and-forget: the transaction commits before the far end replies, so `status='succeeded'` means only that the queue insert worked. A 401/403/500 records as `succeeded`. The URL is **not** stored on the response row, so correlate by the id returned from `net.http_post` or by an id watermark. Retention is roughly 6 hours. ⚠ And an **empty** result set is inconclusive, not a pass: if the job demonstrably ran and there is no response row, that is a finding.
9. **🛑 NEVER grant a column `UPDATE` to `authenticated` on a table whose UPDATE policy is `USING(true)`. Use a SECDEF RPC instead.** RLS is **row**-level: a policy cannot scope *which columns* a grant covers. So on such a table the **column grant is the only limit**, and the day someone adds one more column grant, that column becomes writable **on every row** with no policy change and no review. This is a latent trap, not a live exposure, which is exactly why it survives audits: nothing looks wrong until the grant lands.
   Two live instances, both measured 2026-07-30:
   - `public.properties` — `properties_anon_update_manhole_authn` is `UPDATE TO authenticated USING(true) WITH CHECK(true)`; table-level UPDATE for `authenticated` is **none**; the only column grants are `grease_trap_manhole_count` + `sample_port_count`, which is **exactly** what the apps have ever written (15 writes / 10 properties and 3 / 3, across 11 distinct properties of 817).
   - `public.visits` — `visits_app_update_authn` is `USING (deleted_at IS NULL)`, i.e. every live row. What actually keeps `authenticated` out of `visit_status`/`completed_at` is the **column grant**, not the policy, so the Phase-3 RPC-only lock rests on the grant alone.
   ⚠ **Do not "fix" these by narrowing the policy** — there is no row predicate that scopes a column, and `USING(true)` is arguably *correct* on `properties` because there is no tenancy among staff (any staff user editing any client's property is intended). The clean end state is to move the writes to a SECDEF RPC, drop the column grants, then drop the policy, so there is nothing left for a future grant to ride on. That changes the consuming app, so it is a scoped task with app impact, never folded into unrelated work.
   ⚠ And see `STAGED_2026-06-15c_..._DO-NOT-APPLY-YET.sql` (in `docs/_archive/migrations/` since 2026-12-02): it would `CREATE POLICY ... ON public.visits FOR UPDATE TO authenticated USING (true)`, adding a third instance. It must stay unapplied.
   This is the concrete form of `CLAUDE.md`'s "a grant and a policy can disagree, never let the grant be the only thing holding the line."
10. **This repo is public: no password, token, real lock box / gate / access code, or client-data file goes in it (2026-10-05).** Use a placeholder that does not name the client (`REDACTED-A`, `REDACTED-B`, or `<a client's lock box code>`; naming the client next to a removed value labels the public history, as `d11a7cd` did) or invented 112-YA values; client data and PDFs are git-ignored and their copies live in the workspace-level `backups/`. A removed value stays in git history, so a published password is fixed only by switching the login off or rotating it. Record: `docs/audits/2026-10-05_public_repo_security_cleanup.md`.

---

## Token rotation runbook

### Rotation history

| Date | Token | Reason |
|---|---|---|
| 2026-04-28 | `AIRTABLE_WEBHOOK_TOKEN` | Repo moving to public; previous value was hardcoded in `docs/airtable-automation-setup.md` and (briefly) in `scripts/sync/airtable_replay.js`. Old value is no longer accepted by `webhook-airtable`. |
| 2026-07-29 | `SYNC_TRIGGER_KEY` / `x-sync-key` | **Retired, not reissued.** The value sat as a plaintext literal in `cron.job.command` for jobs 4/5/8, so it was unmasked in every query result, log line and session transcript touching the table, with both repos public. It reached a transcript, which is how it surfaced. Retiring beat rotating because the gate was also **fail-open**: `if (TRIGGER_KEY && header !== TRIGGER_KEY)` skipped auth entirely when the env var was empty, on three `verify_jwt=false` functions. Now: pg_cron calls `public.fn_request_jobber_sync(target)`, which reads a service_role key from Vault and sends it as a bearer; `verify_jwt=true` so the gateway verifies the signature; and each handler additionally requires `role=service_role` (the anon key is a public, valid JWT, so the gateway alone is not enough). Verified via `net._http_response`, never `cron.job_run_details`. Unauthenticated calls to all three now return 401. |
| 2026-10-22 | Every Railway secret | Railway disclosed that customer environment variables were read and some decrypted (2026-10-21). Rotated: RPA_BOT_KEY, RUN_KEY, RUN_KEYS, PDF_SERVICE_API_KEY, the db_backup_reader password, SAMSARA_API_TOKEN, the GDO Slack bot's Anthropic key and both Slack tokens, the report bot's Slack webhook, the vault Railway project token; Railway moved off the legacy service-role JWT to its own secret key "railway" (except the PDF service). Not yet: the legacy keys themselves, GDO_PASSWORD, FOG_IMAP_APP_PASSWORD, GOOGLE_PLACES_API_KEY. Record: `docs/audits/2026-10-22_railway_breach_rotation.md`. |

### Routine (quarterly)

Every 90 days, rotate:
- The Supabase secret keys (`sb_secret_`, Settings, API Keys: create a new one, switch its consumers, delete the
  old). The legacy `SUPABASE_SERVICE_ROLE_KEY` cannot be rotated, only disabled (see the inventory row above)
- `SUPABASE_PAT` (https://supabase.com/dashboard/account/tokens)
- `SAMSARA_API_TOKEN` (Samsara dashboard → API tokens)
- `FILLOUT_WEBHOOK_KEY` (see the inventory row)
- (`AIRTABLE_PAT` was on this list until Airtable was retired on 2026-07-24; it is no longer used)
- GitHub PATs used by humans (review scopes — `repo`, `workflow`, `read:org` is the default minimal set)

After rotating a secret used by an Edge Function:
```bash
supabase secrets set SUPABASE_SERVICE_ROLE_KEY=<new-value> --project-ref wbasvhvvismukaqdnouk
supabase secrets set SAMSARA_API_TOKEN=<new-value> --project-ref wbasvhvvismukaqdnouk
# Redeploy is NOT required — secrets update live.
```

### Jobber token refresh (automatic, but double-check)

The `webhook-jobber` Edge Function calls Jobber's OAuth refresh endpoint when the access token has <10 min of life. It writes the new access + refresh token to `webhook_tokens`. Verify health:

```sql
SELECT source_system, expires_at, updated_at
FROM webhook_tokens
WHERE source_system = 'jobber';
-- expires_at should always be within the next ~60 min
-- updated_at should be within the last ~60 min during business hours
```

If `expires_at` is in the past and hasn't moved in >2 hours, run `node scripts/jobber_auth.js` locally to mint a fresh pair and overwrite the row.

### Emergency rotation (compromise suspected)

If any secret appears in a commit, Slack message, log file, or screenshot:
1. **Revoke immediately** at the source (GitHub / Jobber / Supabase dashboard). Don't wait for rotation to complete.
2. **Rotate** — generate a new value.
3. **Update `.env` + Edge Function secrets + `webhook_tokens`** depending on what the secret was used for.
4. **Audit access** — check `webhook_events_log` for any anomalous activity with the compromised credential.
5. **Document** in `docs/runbook.md#incident-log`.

---

## Row-level security (RLS)

**Current posture (since 2026-10-28, `2026-10-28_1804_rls_on_every_app_table`, Trello FFSF71BI):** RLS is ON for
**every** table in the schemas PostgREST exposes that we own (`public`, `derm`, `ops`, `client`, `customer`, `hr`;
152 tables), and the event trigger **`rls_auto_enable`** turns it on for every table created there later (Fred:
"Turn it on automatically"). A table an app reads DIRECTLY therefore needs a policy written in the same migration;
reads through owner-rights views and SECURITY DEFINER functions are unaffected (their owner `postgres` has
BYPASSRLS), as are `service_role`, `db_backup_reader`, `supabase_read_only_user` and `supabase_etl_admin`.
The one direct app read among the tables it switched on is DERM Stamp Studio's `derm.page_slots`
(`page_slots_staff_read`: SELECT to authenticated USING (true)). Triggered by Supabase's weekly advisor email
(`rls_disabled_in_public`, 17 tables, 2026-10-20 and 10-27). Check: `scripts/checks/rls_on_app_tables.sql`
(one row `ok`). Schema list in TWO places (the trigger function and the check): change both if PostgREST ever
exposes another schema. Not changed by it: TRUNCATE held by `authenticated` on 18 app tables (PostgREST cannot
issue TRUNCATE), and the advisor's `security_definer_view` ERRORs (the owner-rights views ARE the schema-per-app
pattern).

**Earlier posture (2026-04-25, commit `7cc73bb`):** RLS is **enabled on all 30 public tables**. The pattern in use is "RLS on with no policies" — service-role bypasses RLS by design, so Edge Functions and our Node scripts continue to work unchanged. anon and authenticated roles are denied because no policies grant them anything. This is the safe default for an operational warehouse with no end-user clients yet.

Triggered by a Supabase security alert (`rls_disabled_in_public` + `sensitive_columns_exposed` on `webhook_tokens`) — the alert is now resolved.

Verification: `SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relrowsecurity=false;` returns 0.

Related: all 7 `public.*` views and all 8 `ops.*` views have `security_invoker = true` (commits `9388819` and the audit-fix migration). They run as the querying role, so RLS on underlying tables is honored. No `SECURITY DEFINER` views exist anywhere in either schema.

### The change log `audit.logs`: no browser role reads it directly (2026-11-23, `2026-11-23_1950`)

It keeps whole old/new rows, codes included. authenticated / anon / PUBLIC hold nothing on `audit.logs` or schema
`audit`; RLS is on with no policy. Apps read history only through postgres-owned owner-rights views and SECURITY
DEFINER functions (list in the migration header). Check: `scripts/checks/audit_logs_not_signed_in_readable.sql`.

### `public.visits` — anon/authenticated write model (2026-07-09, `159e1c6`)

The Lovable apps write `visits` under the **public anon key** (shipped in every bundle), so their write surface must be minimized — a push-safety audit found the old `visits_anon_update_manhole`/`_authn` policies were `USING(true)/CHECK(true)` with table-wide UPDATE, letting any anon-key holder PATCH `deleted_at`/`visit_status='cancelled'` on any visit → `trg_push_visit_update` → a **real Jobber `visitDelete`** (proven live). Locked down (`2026-07-09_visits_rls_lockdown.sql`):

- **Column-level `GRANT UPDATE`** to **authenticated** on `manhole_count, derm_required` (Admin Review manhole, DERM Tracker toggle). `REVOKE UPDATE/INSERT` otherwise. **⚠ Evolution:** Phase 3 (2026-07-11) REVOKEd `visit_status` + `completed_at` from anon+authenticated (lifecycle → RPC-only via `set_visit_status`); the **2026-07-11 anon-column harden** then REVOKEd `manhole_count` + `derm_required` from **anon** (apps run `authenticated` now) — so **anon is WRITE-NONE on `visits`**, authenticated keeps `manhole_count` + `derm_required`. PostgREST → **SQLSTATE 42501 / HTTP 403, atomic** on any non-granted column (deleted_at, visit_date, start/end_at, source, sync_state, job_id, client_id, title, …). RLS can't compare OLD/NEW, so column privileges — not a `WITH CHECK` — do the column scoping.
- Row policies `visits_app_update_{anon,authn}` add `USING/WITH CHECK (deleted_at IS NULL)` (act on live rows only).
- SECDEF RPCs (`create/edit/delete_calendar_visit`, `ripple_reschedule_visit`, `skip/unskip_visit`, …) run as owner `postgres` (BYPASSRLS) → the sanctioned path for schedule/lifecycle; unaffected.

**⚠ FUTURE-COLUMN RULE:** any NEW column an app writes directly to `visits` via anon/authenticated MUST be added to that `GRANT UPDATE (...)` list, or the app 403s. Trigger-set columns (e.g. `derm_required_locked` via `trg_derm_required_lock`, `sync_state`, `updated_at`) need NO grant — trigger assignments bypass column privileges.

**✅ RESIDUAL CLOSED — the anon→Jobber-delete vector is shut (3-phase close complete, `docs/_archive/handoffs/2026-07-09_visit_lifecycle_rpc_and_auth_PLAN.md`):**
- **Phase 1 DONE** (`2026-07-09_set_visit_status_rpc.sql`): guarded `public.set_visit_status(visit_id, status, reason)` — SECDEF, **GRANT EXECUTE `authenticated` only** + in-body domain guard (`@ayache.com`/`@unclogme.com`) — owns complete/uncomplete/skip/cancel (cancel==skip in Jobber: both delete one occurrence + promote the next SA occurrence via the shared `fn_promote_next_sa_occurrence`). Also REVOKEd the review-found `fn_request_jobber_push` PUBLIC grant. 16/16 smoke.
- **Phase 2 DONE** (Building Apps): the 4 staff apps (Calendar `6533c3ee` · Admin Review `8eec2ff9` · DERM `bd120ad4` · Stamp `6e8ed79d`) are behind Supabase Auth (Google + email/pw, `@ayache.com`/`@unclogme.com`-restricted, email-confirm enforced → the domain guard is not signup-bypassable); the Calendar's lifecycle writes go through `set_visit_status` via the `ops.set_visit_status` SECDEF wrapper (the Calendar PostgREST client defaults to schema `ops`). Field Portal stays anon (read-only). Fred live-verified login + every write on all 4 (2026-07-11).
- **Phase 3 DONE** (`2026-07-11_phase3_visit_lifecycle_lock.sql`): `REVOKE UPDATE (visit_status, completed_at) ON public.visits FROM anon, authenticated` (service_role keeps table-level write for crons/edge) + REVOKEd PUBLIC+anon EXECUTE on the 6 lifecycle RPCs in **BOTH** `public.*` **and** `ops.*` (12 functions total — the Calendar's real call path is `ops.*`), keeping `authenticated`+`service_role`. ⚠ Two nuances beyond the plan text, both caught by pre-flight grant audit + handled: (1) the `ops.*` schema duplicates would otherwise stay anon-open; (2) several RPCs had a PUBLIC (`=X`) default-privilege grant, so `REVOKE FROM anon` alone was insufficient. Re-ran `scripts/probes/rls_verify_visits.js` with the raw anon key → every anon lifecycle write (direct columns + all 12 RPCs, both schemas) → `42501`. Before-state backup `backups/2026-07-11_phase3_grants_before.json`; rollback = re-`GRANT`.
- **Phase-3 follow-up DONE — anon-column harden** (`2026-07-11_anon_column_harden.sql`, Fred-routed via Building Apps): with all 4 staff apps now `authenticated` + Field Portal read-only, no legit anon writer remained for the 4 data-integrity columns Phase 3 left open → `REVOKE UPDATE (derm_required, manhole_count) ON public.visits` + `REVOKE UPDATE (grease_trap_manhole_count, sample_port_count) ON public.properties` FROM anon (authenticated + service_role kept; verified no PUBLIC in the columns' `attacl`). Negative matrix extended → **29/29** (all 4 columns anon `42501`; authenticated=true retained). Backup `backups/2026-07-11_anon_column_harden_before.json`; rollback = re-`GRANT`.

**anon is now WRITE-NONE on `visits` + `properties`** — fully read-only on business data. `authenticated` retains direct write on `visits.{manhole_count,derm_required}` + `properties.{grease_trap_manhole_count,sample_port_count}` (Admin Review / DERM app writes, post-login); all other visit mutation is RPC-only (`set_visit_status` + the 6 lifecycle RPCs, authenticated).

### Full anon-surface harden (2026-07-12, `2026-07-12_anon_surface_harden.sql`)

Extends the close to the ENTIRE legacy anon direct-DB write/exec surface (left from when the apps ran as anon). All 4 staff apps now run `authenticated`; FP is anon + read-only via `customer.*`; edge fns use `SERVICE_KEY`; crons run as service_role → no legitimate anon writer/executor remained. Preceded by a 3-lens adversarial audit (`wf_d58a1a4b-c03`) + full catalog verification.

**Revoked (anon → authenticated + service_role; functions revoked FROM PUBLIC, anon to beat the default-priv trap):**
- **29 RPCs**: the DERM/Stamp SECDEF-volatile write RPCs (`derm.set_stamp_position`/`file_manifest_and_link`/`add_sheet_client`/… + `public.file_manifest`/`edit_manifest`/`file_manifest_on_shared_ticket`/`set_visit_manholes`/**`zones_hard_delete`**/`gen_short_id`); read-only exposure RPCs (`audit_pack`(_client), `lookup_client_alias`, `sheet_page_images`/`ticket_page_images`, `get_record_history` [public+ops], `calendar_visit_drift_candidates`, `visit_last_schedule_edit`); + 3 volatile mutators the ledger missed (`log_calendar_push_health`, `rederive_visits_derm_required`, `set_visit_derm_required`). **(2026-09-24: `log_calendar_push_health` and the rest of the health-alert chain are now `postgres` + `service_role` only, `authenticated` revoked too: `2026-09-24_1045_health_chain_grants`.)**
- **anon INSERT/UPDATE/DELETE on every anon-writable table/view** (anon SELECT kept): live-write tables (`derm_manifests`, `manifest_visits`, `shift_reviews`, `visit_reviews`, `photo_classifications`, `zones`, `derm_manifest_number_proposals`), the RLS-off `derm_required_backfill_snapshot_2026_06_24`, `gdos` 4 label columns, 5 RLS-blocked tables, 13 views. **⚠ Closed a REAL residual Phase-3 bypass:** `public.v_visits_live` is an OWNER-RIGHTS auto-updatable view over the Phase-3-locked `visits` — an anon write through it executed as the view owner (postgres), bypassing the column lock; now revoked (verified anon→42501). (`visits_with_status` is a multi-table view = not updatable = never exploitable, revoked anyway.)
- **Dropped 12 now-inert anon-only write RLS policies** (defense-in-depth: a future stray `GRANT TO anon` can't silently re-open writes); parallel `*_authn` policies keep the apps working; shared `authenticated,anon` policies (zones/gdos) left intact.

**KEPT anon** (verified safe): FP core `customer.get_visit_by_slug_and_token` + `customer` immutable url/id helpers; pure no-write helpers `derm.normalize_facility`, `public.fn_line_item_requires_derm`/`fn_visit_requires_derm`/`fn_visit_in_jobber_scope`; Supabase-internal `pgaudit_*` + all 29 trigger functions (not PostgREST-callable — run as table owner). anon SELECT on tables/views unchanged (read surface, separate concern). NB view semantics: a function embedded in an OWNER-RIGHTS view runs as the view owner, so revoking anon EXECUTE does not break anon SELECT of such a view (empirically confirmed for `derm.v_stamp_sheets`←`ticket_page_images`).

**Verified:** `authenticated` has EXECUTE + write policy/grant on every target (real-JWT positive check: `get_record_history`/`audit_pack` execute for authenticated); `scripts/probes/rls_verify_anon_surface.js` with the raw anon key → **44/44** (every revoked RPC + table write + the `v_visits_live` bypass blocked; FP read intact). After-state: anon-writable relations **27→0**; anon-executable non-trigger RPCs down to the 11-item keep set. Backup `backups/2026-07-12_anon_surface_audit_before.json`; rollback = re-`GRANT` + re-`CREATE POLICY`.

> **History (2026-04 plan, noted 2026-12-02):** the rest of this subsection was written for Odoo.sh landing in May 2026. Odoo.sh was dropped on 2026-07-08 and never connected; the `odoo_readonly` role below was a plan, not something that exists. The Lovable staff apps did land, as `authenticated` behind Supabase Auth, the per-app access rules and the request gate `public.fn_request_gate` (Supabase `CLAUDE.md`), with RLS on every app table since 2026-10-28 (above). An outside reader today gets its own `sb_secret_` key or a view granted to `service_role` (Viktor's `public.v_frozen_leads` is the pattern), never a new database login.

**When end-user clients land** (Odoo.sh, Lovable-style apps), add explicit `CREATE POLICY` clauses on the tables they need to read. The pattern:

```sql
ALTER TABLE clients ENABLE ROW LEVEL SECURITY;

-- Read-only role (e.g. Odoo, Lovable)
CREATE POLICY "read_all" ON clients FOR SELECT TO authenticated USING (true);

-- No INSERT/UPDATE/DELETE policies → operations fail by default
```

Separate Postgres roles per integration:

```sql
CREATE ROLE odoo_readonly NOLOGIN;
GRANT USAGE ON SCHEMA public TO odoo_readonly;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO odoo_readonly;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON TABLES TO odoo_readonly;
```

Mint a JWT signed with the project's JWT secret (Dashboard → Settings → API → JWT Secret) with `role: "odoo_readonly"` in the claims. Hand that JWT to the integration.

**Never** give an external system the `service_role` key.

---

## Webhook signature validation

Each Edge Function validates the incoming request's authenticity before touching the DB. Without this, anyone who knows the public Edge Function URL could forge events.

| Source | Validation method | Secret source |
|---|---|---|
| Jobber | HMAC-SHA256 of request body with shared secret, compared to `X-Jobber-Hmac-Sha256` header | Jobber app settings + Edge Function secret |
| Airtable (retired 2026-07-24, history) | Static bearer token in request header, compared to expected value | Airtable automation + Edge Function secret |
| Fillout (Zite) forms | Static key in the `x-fillout-key` header, compared to `FILLOUT_WEBHOOK_KEY`; fail-closed | Each form's REST integration + Edge Function secret |
| Samsara | HMAC-SHA256 of request body with shared secret, compared to `X-Samsara-Signature` header | Samsara webhook config + Edge Function secret |

Details in [docs/integration.md](integration.md#webhook-signature-validation).

**Failure mode:** any request that fails signature validation is rejected with HTTP 401 and logged to `webhook_events_log` with `status='failed'` and `error_message='signature_invalid'`. Never process an unverified payload.

---

## Access control (people)

Defined in `docs/company.md` — repeated here with enforcement details.

**Today (corrected 2026-12-02):** the staff apps (in the Ops Portal, `ops.unclogme.app`) sign in through Supabase Auth, and staff = a company address or the email of exactly one Active employee (`public.fn_is_staff_email`). What each person may do is stored per app (`hr.access_apps`, `hr.access_group_defaults`, `hr.access_overrides`; groups Admin, Office, Field) and set by admins in the HR App. The database enforces it: write functions call `hr.fn_check_app` / `hr.fn_require_app`, every PostgREST request passes `public.fn_request_gate` (a signed-in person with View in no app is refused), and Storage passes `storage_access_gate`. The `access_level` value `dev` was retired on 2026-08-31 (now `admin`). Full rules: the Supabase `CLAUDE.md` (Prod and HR schema notes) and `docs/runbooks/access-undo.md`.

The table below is the April 2026 policy, kept as history:

| Group | Members | Can do | Cannot do |
|---|---|---|---|
| **dev** | Fred, Yan | Everything | — |
| **office** | Aaron, Diego | Read all; create clients, visits, invoices; edit scheduling | Delete core data; rotate secrets; deploy Edge Functions |
| **field** | Technicians | Submit visit updates, incident reports, photos via apps | Read financial, payment, or client account data |

Enforcement in April 2026: access was managed at the *tool* level (Airtable permissions, Jobber roles, Fillout form scopes), with Odoo.sh planned to take over. Airtable is retired (2026-07-24) and Odoo.sh was dropped (2026-07-08); access is now enforced in this database as described above.

**Database logins for people:** none. `yannick_readonly` was switched off on 2026-10-05 (NOLOGIN, NOBYPASSRLS, no password; `docs/migrations/2026-10-05_1425_yannick_readonly_login_off.sql`) after its password was found in this public repo. If Yannick needs to read data again, Fred chose a staff app login, not a database password.

Any request to "give a tech access to the client list" is a security event. Log in `#viktor-security-setup` and confirm with Fred or Yan directly.

### Edge functions: the access check and the server key (2026-11-17)

25 edge functions ask the database whether the caller may do an action through ONE helper,
`supabase/functions/_shared/access-check.ts` (`checkAppAction`, which calls `hr.check_app_action` through PostgREST,
as the caller). The database rule: no request claims and `service_role` get Edit in every app (`hr.fn_app_level`), so
the server key always passes; a person passes on their own level in the HR App.

**What was broken (found testing Trello #198):** a call with the server key (`sb_secret_...`, the key in
`Supabase/.env` and in every function's `SUPABASE_SERVICE_ROLE_KEY` since the legacy keys went off on 2026-10-27) got
"Access could not be checked. Try again." The helper sent the anon apikey with `Bearer sb_secret_...`. A secret key is
not a JWT, so PostgREST answered `401 PGRST301 "Expected 3 parts in JWT; got 1"` and the helper turned that into 503
(`save-calendar-visit` wraps it as HTTP 200 `{"ok":false,"code":"no_access"}`). A staff session was never affected.

**The fix (one line in the helper):** a token that starts with `sb_secret_` is sent as the apikey too. Measured on
`/rest/v1/rpc/check_app_action`:

| apikey | bearer | answer |
|---|---|---|
| publishable | secret key (the old helper) | 401 PGRST301 |
| secret key | the same secret key | 200 `{"ok": true}` |
| made-up `sb_secret_...` | the same | 401 "Invalid API key" (the helper reports 503, never allows) |

🛑 **Rules that must not be regressed:**
- The helper never decides "this is our server" by itself: not from the prefix, not from a decoded claim. The gateway
  checks the key against the project's keys and the database decides. Every project secret key works (default,
  `railway`, `github_actions`, `field_portal`), not only the one a function holds.
- With a secret key, apikey and bearer must be the SAME key (a mismatch answers 401 "Conflicting API keys").
- Any answer other than 2xx or 42501 stays a 503. A check that cannot run never allows.

**Where a server key reaches the check:** only `save-calendar-visit`, `calculate-driving-time` and `parse-gdo-permit`
(their gate admits a secret key through `isSecretKeyCaller` or the gateway alone). The other 22 turn a secret key away
at their own sign-in gate (`auth.getUser`, a person-only action) before the check, or skip the check for the server
key (`get-derm-doc`, `send-derm-email`'s machine caller).

**The same day, the three DERM generators (Fred: "Yes, fix them here").** `generate-derm-address-preview`,
`generate-derm-address-pdf` and `generate-fog-manifest` decided "our server" by decoding a JWT role claim
(`role === 'service_role'`). The server key is not a JWT, so all three answered it 401 at their own gate, and
`generate-fog-manifest`, which takes ONLY the server, refused every caller it was meant for. Measured first: these were
the only three functions with a `service_role` role test and no secret-key path. Each gate now starts with
`isSecretKeyCaller(req)` (`_shared/service-caller.ts`), which is safe only behind `verify_jwt = true` (all three are
pinned; `scripts/checks/service_caller_gateway.mjs` fails if an importer is not). Deployed 2026-11-17 ~07:29 ET
(preview v54, pdf v57, fog v45), bodies read back. People are unchanged: a staff session still passes the preview,
`generate-fog-manifest` still refuses a person (401), a sign-in with no DERM Tracker access is still refused.

**Proof and standing check:** `node scripts/checks/edge_access_check_server_key.mjs` (writes nothing; empty patch on a
112-YA visit, no legs, no PDF; mints a staff session for fred@ayache.com and a no-access one for Fred's field test
sign-in by magic link, no email sent, and signs both out). Before each deploy it failed exactly its new server-key
lines (3 for the helper, then 3 for the generators); after them, ALL PASS (the server key passes in all six, the admin
session passes, the no-access sign-in is refused, a made-up key gets 401). The generators' calls stop at their body
check (no visit or manifest id), so no DERM sheet number is taken and no PDF is made. All 25 functions were redeployed from `main` plus the fix on 2026-11-17
(~07:05 ET); each deployed body was read back and matches the repo (they all matched `main` before, line endings aside).

---

## Incident response checklist

**Suspected credential leak:**
1. Revoke at source (don't wait).
2. Check `webhook_events_log` for anomalous requests in the last 24 h.
3. Rotate the secret.
4. Document in `docs/runbook.md`.

**Unauthorized data change suspected:**
1. Pull recent changes from `updated_at` descending on the affected table.
2. Cross-reference with `webhook_events_log` by `entity_type` + `entity_id`.
3. If `webhook_events_log` does not show the change, a direct DB actor made it — review `audit_log` in the Supabase dashboard (Settings → Audit Logs).
4. Determine scope (which rows, which fields, when).
5. Restore from the latest daily backup if needed (PITR is OFF as of 2026-10-05; see `runbook.md`, backups and restore).

**Webhook flood (possible DDoS or source-system misconfiguration):**
1. Check `webhook_events_log` count per minute.
2. If spike is from one `source_system`, contact the source's support (Jobber / Samsara / Fillout).
3. Temporarily disable the Edge Function via the dashboard if needed — source systems will buffer webhooks and retry.

---

## What's missing (roadmap for "big tech company" posture)

- [x] RLS enabled on every public table (2026-04-25 / commit `7cc73bb`).
- [x] Explicit RLS policies on tables that end-user clients read. The Lovable apps landed (Odoo.sh was dropped 2026-07-08): RLS is on for every app table since 2026-10-28, a direct app read gets its policy in the same migration, and most reads go through owner-rights views and SECURITY DEFINER functions behind the access rules.
- [ ] Automated secret rotation (currently manual, quarterly).
- [ ] SOC 2 audit posture (not needed at current scale, re-evaluate at $2M revenue).
- [ ] Per-Edge-Function service accounts (currently all share `service_role`).
- [ ] PII redaction in logs (`webhook_events_log.payload` contains full client data — acceptable at dev team of 2, revisit when office/field groups get query access).

See `docs/runbook.md` for operational procedures, `docs/decisions/` for architectural decisions.
