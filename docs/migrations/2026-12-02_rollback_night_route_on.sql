-- 2026-12-02_rollback_night_route_on.sql
-- THE KILL SWITCH for the Jobber night route (Trello #255, plan section 11). Undoes 2026-12-02_1431_night_route_on.sql:
-- 1. night_chain_mode 'off' (no visit gets a route place) and night_start_mode 'off' (a new Start is a day Start again);
-- 2. the same sweep, with the mode off: every linked, scheduled night visit from tonight on whose sent place differs from its
--    real time is pushed back to its real date and time, and every night Start's task to its real minute;
-- 3. then read Jobber back: scripts/checks/night_route_jobber_readback.mjs must show 0 differences.
-- The guard date does NOT move (nothing can adopt a route place while this runs; completed visits keep their place in Jobber
-- for good and stay protected). Existing night Starts stay night Starts (their task at their real minute).
BEGIN;
UPDATE public.app_config SET value = 'off' WHERE key IN ('night_chain_mode', 'night_start_mode');
DO $v$
DECLARE j jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM public.app_config WHERE key IN ('night_chain_mode', 'night_start_mode') AND value <> 'off') THEN
    RAISE EXCEPTION 'a night switch is not off';
  END IF;
  j := ops.night_chain_sweep(false);
  RAISE NOTICE 'kill switch sweep: % pushes asked from %', j ->> 'total', j ->> 'from';
END $v$;
COMMIT;
