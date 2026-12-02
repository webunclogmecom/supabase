-- 2026-12-02_1330_night_clicks_round2_test_on.sql
-- Trello #255, Fred's second round of clicks, after 2026-12-02_1300_night_start_follows_route_own_time (stops at their own time,
-- the night Start follows its first visit, no stray task card). Same switches and same test night as
-- 2026-12-02_1100_night_clicks_test_on: night_chain_mode and night_start_mode 'test' (112-YA-only nights), Sat 2026-12-19 on
-- David (truck 3). Switched back off by 2026-12-02_1331_night_clicks_round2_test_off.sql.
BEGIN;
UPDATE public.app_config SET value = 'test' WHERE key IN ('night_chain_mode', 'night_start_mode') AND value = 'off';
DO $v$ BEGIN
  IF (SELECT count(*) FROM public.app_config WHERE key IN ('night_chain_mode', 'night_start_mode') AND value = 'test') <> 2
    THEN RAISE EXCEPTION 'both night switches must read test'; END IF;
  IF EXISTS (SELECT 1 FROM public.app_config WHERE key IN ('night_guard_from', 'night_guard_slack', 'night_chain_from')
             AND value NOT IN ('', 'off')) THEN RAISE EXCEPTION 'a guard or go-live switch is on'; END IF;
END $v$;
COMMIT;
