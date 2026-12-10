-- Standing check for the Calendar's grease estimates after 2026-12-09_1915_grease_estimates_light (Trello #264).
-- Run as postgres (Management API), reads only. Healthy = ONE row: problem = 'ok'. Any other row names what broke.
WITH t AS (SELECT (now() AT TIME ZONE 'America/New_York')::date AS d),
r AS MATERIALIZED (SELECT x.* FROM t, LATERAL ops.fn_grease_estimates_resolved(t.d - 22, t.d + 22) x),
fails AS (
  -- with a SET clause (or SECURITY DEFINER) it is planned again on every call: 361 ms instead of 39 ms for 459 visits
  SELECT 'ops.fn_visit_pump_kind can no longer be inlined' AS problem, p.proconfig::text AS detail FROM pg_proc p
   WHERE p.oid = 'ops.fn_visit_pump_kind(bigint,bigint)'::regprocedure AND (p.proconfig IS NOT NULL OR p.prosecdef OR p.provolatile <> 's')
  UNION ALL
  -- a stored past day is shown as it was stored
  SELECT 'a stored past visit shows another number', r.visit_id::text FROM r
    JOIN ops.visit_grease_frozen f ON f.visit_id = r.visit_id AND f.visit_date = r.visit_date AND f.superseded_at IS NULL
    CROSS JOIN t
   WHERE r.visit_date < t.d AND (r.source <> 'frozen' OR r.gallons IS DISTINCT FROM f.gallons OR r.basis IS DISTINCT FROM f.basis)
  UNION ALL
  -- a future day's average, asked once for all of them, is the average of its own date
  SELECT 'a later visit''s average is not its own date''s', r.visit_id::text FROM r
    JOIN public.visits v ON v.id = r.visit_id
    LEFT JOIN ops.fn_client_sludge_averages(ARRAY(SELECT DISTINCT r2.visit_date FROM r r2 WHERE r2.source = 'live' AND r2.basis = 'measured')) a
      ON a.as_of = r.visit_date AND a.property_id = v.property_id AND a.pump_kind = r.pump_kind
   WHERE r.source = 'live' AND r.basis = 'measured' AND v.property_id IS NOT NULL
     AND (r.gallons IS DISTINCT FROM a.avg_gallons OR r.readings IS DISTINCT FROM a.readings_n)
  UNION ALL
  -- positive control: both sides hold real visits
  SELECT 'control: too few stored or measured visits to prove anything', NULL
   WHERE (SELECT count(*) FROM r WHERE source = 'frozen') < 20 OR (SELECT count(*) FROM r WHERE source = 'live' AND basis = 'measured') < 5
)
SELECT problem, detail FROM fails
UNION ALL
SELECT 'ok', (SELECT count(*) FILTER (WHERE source = 'frozen') || ' stored, ' || count(*) FILTER (WHERE source = 'live' AND basis = 'measured') || ' measured averages' FROM r)
 WHERE NOT EXISTS (SELECT 1 FROM fails);
