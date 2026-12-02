-- 2026-12-02_1101_night_clicks_test_off.sql
-- Trello #255: ends Fred's click test (2026-12-02_1100_night_clicks_test_on). Run after every [TEST] visit and marker of
-- 2026-12-19 night on David is removed and checked gone in Jobber. Both night switches back to 'off'.
BEGIN;
UPDATE public.app_config SET value = 'off' WHERE key IN ('night_chain_mode', 'night_start_mode');
DO $v$ BEGIN
  IF EXISTS (SELECT 1 FROM public.app_config WHERE key IN ('night_chain_mode', 'night_start_mode') AND value <> 'off')
    THEN RAISE EXCEPTION 'a night switch is not off'; END IF;
END $v$;
COMMIT;
