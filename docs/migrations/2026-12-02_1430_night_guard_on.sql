-- 2026-12-02_1430_night_guard_on.sql
-- Trello #255 step 7, go-live part 1 (Fred, 2026-12-02 about 1:45 PM ET: "go ahead with step 7", start "Tonight, Dec 2",
-- Jobber client notifications "I checked: reminders are off", the message to Diego, Serena and Viktor drafted in
-- #new-app-issues for him to send). The guard before the route (plan section 11): from tonight's shift date, Rule A protects
-- every Calendar-owned night visit (a time changed in Jobber is put back), and the put-back post goes to #apps-notifications
-- (night_guard_slack 'on', D3: at once, nobody tagged 10 PM to 7 AM). scripts/checks/night_guard_ready.mjs 2026-12-02 passed
-- before this (0 of 28 night visits differ between Jobber and the Calendar). The guard date never moves back.
-- Part 2 is 2026-12-02_1431_night_route_on.sql. Undo: the guard stays (plan, kill switch); to stop the posts only, set
-- night_guard_slack 'off'.
BEGIN;
UPDATE public.app_config SET value = '2026-12-02' WHERE key = 'night_guard_from' AND value = '';
UPDATE public.app_config SET value = 'on' WHERE key = 'night_guard_slack';
DO $v$ BEGIN
  IF (SELECT value FROM public.app_config WHERE key = 'night_guard_from') <> '2026-12-02' THEN RAISE EXCEPTION 'guard date not set'; END IF;
  IF (SELECT value FROM public.app_config WHERE key = 'night_guard_slack') <> 'on' THEN RAISE EXCEPTION 'post switch not on'; END IF;
END $v$;
COMMIT;
