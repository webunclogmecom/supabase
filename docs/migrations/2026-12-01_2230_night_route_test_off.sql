-- 2026-12-01_2230_night_route_test_off.sql
-- Trello #255 step 6: the smoke test is over and its 112-YA visits are removed; the route is switched off again.
BEGIN;
UPDATE public.app_config SET value = 'off' WHERE key = 'night_chain_mode';
DO $v$ BEGIN
  IF (SELECT value FROM public.app_config WHERE key = 'night_chain_mode') <> 'off' THEN RAISE EXCEPTION 'night_chain_mode is not off'; END IF;
END $v$;
COMMIT;
