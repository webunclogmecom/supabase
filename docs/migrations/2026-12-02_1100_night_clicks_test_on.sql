-- 2026-12-02_1100_night_clicks_test_on.sql
-- Trello #255, Fred's clicks after step 6 (Fred: "ready for the clicks"). Both night switches to 'test':
--   night_chain_mode 'test': a night is sent to Jobber as a route ONLY when every visit of that truck-night is a 112-YA visit;
--   night_start_mode 'test': a Start placed by truck becomes a NIGHT Start only when its first visit is a test client's.
-- So no real night or Start changes. The test uses 112-YA visits on Sat 2026-12-19 night on David (truck 3, no work that day
-- or night). night_guard_from / night_guard_slack stay off. Switched back off by 2026-12-02_1101_night_clicks_test_off.sql.
BEGIN;
UPDATE public.app_config SET value = 'test' WHERE key IN ('night_chain_mode', 'night_start_mode') AND value = 'off';
DO $v$ BEGIN
  IF (SELECT count(*) FROM public.app_config WHERE key IN ('night_chain_mode', 'night_start_mode') AND value = 'test') <> 2
    THEN RAISE EXCEPTION 'both night switches must read test'; END IF;
  IF EXISTS (SELECT 1 FROM public.app_config WHERE key IN ('night_guard_from', 'night_guard_slack', 'night_chain_from')
             AND value NOT IN ('', 'off')) THEN RAISE EXCEPTION 'a guard or go-live switch is on'; END IF;
END $v$;
COMMIT;
