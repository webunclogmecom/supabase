-- Apply this additive migration before enabling the new Jobber visit create path.
-- A claim is intentionally kept after an uncertain create result or link error.
-- jobber_gid, when present, records the external visit for reconciliation.
BEGIN;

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
-- Rollback: revert the handler first and retain unresolved claims for
-- reconciliation before dropping public.jobber_visit_create_claims.
