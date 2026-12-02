-- 2026-12-01_2220_night_route_test_on.sql
-- Trello #255 step 6 smoke test (Fred: "go ahead with the fix and step 6"). night_chain_mode 'test': a night is sent to Jobber
-- as a route ONLY when every visit of that truck-night is a 112-YA visit (ops.fn_night_chain refuses a route with any other
-- client), so no real night moves. The smoke test uses 112-YA visits on Sat 2026-12-19 night on David (truck 3, no work that
-- night). Switched back off by 2026-12-01_2230_night_route_test_off.sql when the test is removed.
BEGIN;
UPDATE public.app_config SET value = 'test' WHERE key = 'night_chain_mode' AND value = 'off';
DO $v$ BEGIN
  IF (SELECT value FROM public.app_config WHERE key = 'night_chain_mode') <> 'test' THEN RAISE EXCEPTION 'night_chain_mode is not test'; END IF;
END $v$;
COMMIT;
