-- Trello #255 (Htly7kE8): the ONE [TEST] Slack post Fred approved on 2026-12-01 ("yes, test post"). TEMPORARY: switched
-- back off by 2026-12-01_1910_night_guard_test_post_off.sql within the same half hour.
-- night_guard_from = Fri 2027-01-29: the guard covers only nights from that date, and no real night visit exists from it
-- (checked just before: 0), so the only guarded visit is the 112-YA test visit made for this test.
-- night_guard_slack = 'test': the drift run posts only events whose every visit is a test client (112-YA), marked [TEST],
-- tagging nobody. The route stays off (night_chain_mode 'off').
BEGIN;
DO $pre$
BEGIN
  IF EXISTS (SELECT 1 FROM public.visits v, LATERAL public.fn_visit_shift(v.visit_date, v.start_at, v.end_at) s
             WHERE v.deleted_at IS NULL AND s.is_night AND s.shift_date >= '2027-01-29' AND v.client_id <> 381) THEN
    RAISE EXCEPTION 'a real night visit exists from 2027-01-29: pick another test night';
  END IF;
  IF (SELECT value FROM public.app_config WHERE key = 'night_guard_from') <> '' THEN RAISE EXCEPTION 'the guard date is already set'; END IF;
END
$pre$;
UPDATE public.app_config SET value = '2027-01-29', updated_at = now() WHERE key = 'night_guard_from';
UPDATE public.app_config SET value = 'test', updated_at = now() WHERE key = 'night_guard_slack';
COMMIT;
