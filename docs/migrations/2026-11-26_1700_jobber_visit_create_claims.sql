-- Apply this additive migration before enabling the new Jobber visit create path.
-- A claim is intentionally kept after an uncertain create result or link error.
-- jobber_gid, when present, records the external visit for reconciliation.
--
-- Written 2026-11-26 by three automated "Supabase task" runs (commits 6bf245f3, 20a75021, aed5c398) and NOT applied
-- then. Reviewed and applied 2026-12-01 by the session Supabase 2 as build step 2 of Trello #255 (Fred: "remove and go"):
-- the night route re-sends several visits at once, and this claim is what stops a retried create from making a second
-- Jobber visit. Review record: the handler diff since the running version 84 (2026-10-23) is exactly these three
-- commits (the deployed body matched aab4ac09 line for line, formatting aside); their 18 tests pass, and the same tests
-- run against the Oct 23 handler fail 9 of 12 (the control).
--
-- House rules:
-- - Rule 8, audit: OPT-OUT. Machine bookkeeping written only by the jobber-push-visit edge function (service_role);
--   a row lives from the claim to the confirmed link (seconds) and is deleted then; no person edits it. The decisions
--   it guards are audited where they land (entity_source_links writes are logged by the function's flags).
-- - Rule 1, source-agnostic schema: this is not a business table; jobber_gid is the external id of an attempt, the same
--   kind of column as sync.jobber_visit_schedule_observed.jobber_gid. It lives in public only because the edge function
--   reads it through PostgREST, which does not expose the sync schema.
-- - RLS on, no policy for browser roles; REVOKE ALL (never a privilege list: Postgres 17 MAINTAIN).
-- Undo: 2026-11-26_rollback_jobber_visit_create_claims.sql (handler first, then the table).
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE public.jobber_visit_create_claims (
  visit_id bigint PRIMARY KEY,
  attempt_id uuid NOT NULL,
  jobber_gid text,
  claimed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.jobber_visit_create_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.jobber_visit_create_claims FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.jobber_visit_create_claims TO service_role;
CREATE POLICY service_role_jobber_visit_create_claims
  ON public.jobber_visit_create_claims TO service_role USING (true) WITH CHECK (true);

-- VERIFY (added 2026-12-01): browsers cannot reach it, the server key can, RLS is on, no audit trigger by design.
DO $verify$
BEGIN
  IF has_table_privilege('anon', 'public.jobber_visit_create_claims', 'SELECT')
     OR has_table_privilege('authenticated', 'public.jobber_visit_create_claims', 'SELECT')
     OR has_table_privilege('authenticated', 'public.jobber_visit_create_claims', 'INSERT')
     OR has_table_privilege('authenticated', 'public.jobber_visit_create_claims', 'MAINTAIN') THEN
    RAISE EXCEPTION 'VERIFY: a browser role holds a privilege on jobber_visit_create_claims';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.jobber_visit_create_claims', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.jobber_visit_create_claims', 'DELETE') THEN
    RAISE EXCEPTION 'VERIFY: service_role cannot write jobber_visit_create_claims';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.jobber_visit_create_claims'::regclass) THEN
    RAISE EXCEPTION 'VERIFY: RLS is off on jobber_visit_create_claims';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.jobber_visit_create_claims'::regclass AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'VERIFY: unexpected trigger on jobber_visit_create_claims';
  END IF;
END
$verify$;

COMMIT;

-- Reconciliation worklist (read only):
-- SELECT c.visit_id, c.attempt_id, c.jobber_gid, now() - c.claimed_at AS age,
--        l.source_id AS linked_gid
-- FROM public.jobber_visit_create_claims AS c
-- LEFT JOIN public.entity_source_links AS l
--   ON l.entity_type = 'visit' AND l.source_system = 'jobber' AND l.entity_id = c.visit_id
-- ORDER BY c.claimed_at;
--
-- Do not expire claims automatically. To resolve a retained claim, first verify
-- the attempt is no longer running. Reconcile its Jobber visit against the local
-- link. A NULL GID can mean the create response was lost; verify whether a visit
-- exists in Jobber before permitting another create. Once the outcome is settled,
-- clear only that visit_id and attempt_id. Investigate ambiguous outcomes before
-- clearing the claim.
--
-- A retained claim shows up on its own: its visit has no Jobber link, so after 15 minutes it is listed by
-- ops.v_calendar_push_health as 'not_in_jobber' (the Calendar's push-health card and the health email). That card does
-- not yet say a claim is holding it (follow-up noted on Trello #255).
--
-- Rollback: revert the handler first and retain unresolved claims for
-- reconciliation before dropping public.jobber_visit_create_claims.
