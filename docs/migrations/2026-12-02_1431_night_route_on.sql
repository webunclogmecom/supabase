-- 2026-12-02_1431_night_route_on.sql
-- Trello #255 step 7, go-live part 2 (after 2026-12-02_1430_night_guard_on and night_guard_ready.mjs passing with the guard
-- date set). From tonight's shift date (2026-12-02) every night goes to Jobber as one route on the shift date (the first stop at
-- its real time, the rest every 15 minutes, a night Start at its own time: Fred's picks of 2026-12-01 and 2026-12-02), and a
-- Start placed by truck on a night becomes a night Start (no 30-minute block). Then the sweep sends every night from tonight on
-- (28 visits on 6 nights at the rolled-back preview of 1:35 PM ET). Jobber's times were backed up first
-- (backups/2026-12-02_night_route_golive_jobber_before.json, workspace folder), and are read back after with
-- scripts/checks/night_route_jobber_readback.mjs.
-- Kill switch: 2026-12-02_rollback_night_route_on.sql (mode off, real times sent back by the same sweep; the guard stays).
BEGIN;
DO $g$ BEGIN
  IF (SELECT value FROM public.app_config WHERE key = 'night_guard_from') <> '2026-12-02' THEN
    RAISE EXCEPTION 'the guard must be set first (2026-12-02_1430_night_guard_on)';
  END IF;
END $g$;
UPDATE public.app_config SET value = '2026-12-02' WHERE key = 'night_chain_from';
UPDATE public.app_config SET value = 'on' WHERE key IN ('night_chain_mode', 'night_start_mode');
DO $v$
DECLARE j jsonb;
BEGIN
  IF (SELECT count(*) FROM public.app_config WHERE key IN ('night_chain_mode', 'night_start_mode') AND value = 'on') <> 2 THEN
    RAISE EXCEPTION 'switches not on';
  END IF;
  j := ops.night_chain_sweep(false);
  RAISE NOTICE 'night_chain_sweep: % pushes asked from %', j ->> 'total', j ->> 'from';
END $v$;
COMMIT;
