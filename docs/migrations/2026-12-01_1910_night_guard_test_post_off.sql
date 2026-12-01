-- Trello #255: switches the [TEST] post window of 2026-12-01_1900 back OFF. The guard date is cleared on purpose: it was
-- a test value for one test night, and the real guard date is Fred's call at step 7 (from then on it never moves back).
BEGIN;
UPDATE public.app_config SET value = '', updated_at = now() WHERE key = 'night_guard_from';
UPDATE public.app_config SET value = 'off', updated_at = now() WHERE key = 'night_guard_slack';
DO $verify$
BEGIN
  IF (SELECT value FROM public.app_config WHERE key = 'night_guard_from') <> ''
     OR (SELECT value FROM public.app_config WHERE key = 'night_guard_slack') <> 'off'
     OR (SELECT value FROM public.app_config WHERE key = 'night_chain_mode') <> 'off' THEN RAISE EXCEPTION 'VERIFY failed'; END IF;
END
$verify$;
COMMIT;
