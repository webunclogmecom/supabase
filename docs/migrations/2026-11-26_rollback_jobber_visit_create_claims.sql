-- Undo of 2026-11-26_1700_jobber_visit_create_claims.sql (applied 2026-12-01, Trello #255 build step 2).
-- ORDER MATTERS:
-- 1. Redeploy the handler of 2026-10-23 FIRST (it does not read the table):
--      git show aab4ac09:supabase/functions/jobber-push-visit/index.ts > supabase/functions/jobber-push-visit/index.ts
--      supabase functions deploy jobber-push-visit --project-ref wbasvhvvismukaqdnouk   (verify_jwt as in config.toml)
--    then read the deployed body back (scripts/probes/edge_deployed_body.js jobber-push-visit '!jobber_visit_create_claims').
-- 2. Look at the worklist in the migration's footer: every remaining claim is a visit whose create in Jobber is
--    uncertain. Settle each one (does the Jobber visit exist? link it or not) BEFORE dropping, or the record is lost.
-- 3. Only then run this file. It refuses while a claim remains.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.jobber_visit_create_claims) THEN
    RAISE EXCEPTION 'rollback refused: % unresolved claim(s) remain; settle them first (step 2 above)',
      (SELECT count(*) FROM public.jobber_visit_create_claims);
  END IF;
END
$guard$;
DROP TABLE public.jobber_visit_create_claims;
COMMIT;
