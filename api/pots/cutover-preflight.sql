-- Read-only preflight for one explicitly selected household; no cutover or DML.
-- psql -X -v ON_ERROR_STOP=1 -v household_uuid=... -v cutoff=YYYY-MM-DD \
--   -f api/pots/cutover-preflight.sql
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '5s';

WITH params AS (
  SELECT :'household_uuid'::uuid house, :'cutoff'::date cutoff
), valid AS (
  SELECT p.house, p.cutoff,
    extract(year FROM p.cutoff)::integer AS cutoff_year,
    extract(month FROM p.cutoff)::integer AS cutoff_month,
    CASE WHEN extract(day FROM p.cutoff)=10 THEN 1 ELSE 2 END AS cutoff_half
  FROM params p JOIN public.households h ON h.id=p.house
  WHERE isfinite(p.cutoff) AND extract(year FROM p.cutoff) BETWEEN 1900 AND 9999
    AND extract(day FROM p.cutoff) IN (10,25)
    AND p.cutoff<=(statement_timestamp() AT TIME ZONE 'Europe/Kaliningrad')::date
), last_correction AS (
  SELECT m.year,m.month,m.half,m.savings_opening_balance
  FROM public.months m JOIN valid v ON m.household_id=v.house
  WHERE (m.year,m.month,m.half)<=(v.cutoff_year,v.cutoff_month,v.cutoff_half)
    AND m.savings_opening_balance IS NOT NULL
  ORDER BY m.year DESC,m.month DESC,m.half DESC LIMIT 1
), opening AS (
  SELECT coalesce(c.savings_opening_balance,0)+coalesce(sum(m.saved),0) AS legacy_opening
  FROM valid v LEFT JOIN last_correction c ON true
  LEFT JOIN public.months m ON m.household_id=v.house
    AND (m.year,m.month,m.half)<=(v.cutoff_year,v.cutoff_month,v.cutoff_half)
    AND (c.year IS NULL OR (m.year,m.month,m.half)>=(c.year,c.month,c.half))
  GROUP BY c.savings_opening_balance
), flagged_future AS (
  SELECT make_date(m.year,m.month,CASE WHEN m.half=1 THEN 10 ELSE 25 END) AS starts,
    m.saved,(m.savings_opening_balance IS NOT NULL) AS has_correction,m.revision
  FROM public.months m JOIN valid v ON m.household_id=v.house
  WHERE (m.year,m.month,m.half)>(v.cutoff_year,v.cutoff_month,v.cutoff_half)
    AND (m.saved<>0 OR m.savings_opening_balance IS NOT NULL)
)
SELECT p.cutoff,
  CASE WHEN NOT EXISTS (SELECT FROM valid) THEN 'invalid_household_or_cutoff'
       WHEN o.legacy_opening<0 THEN 'negative_legacy_balance'
       WHEN EXISTS(SELECT FROM flagged_future) THEN 'classify_future_savings_before_cutover'
       ELSE 'ready_for_manual_reconciliation' END AS preflight_status,
  o.legacy_opening,
  (SELECT count(*) FROM flagged_future) AS flagged_future_count,
  (SELECT coalesce(sum(f.saved),0) FROM flagged_future f) AS flagged_future_saved,
  (SELECT coalesce(jsonb_agg(jsonb_build_object('starts',f.starts,'saved',f.saved,
      'has_correction',f.has_correction,'revision',f.revision) ORDER BY f.starts),'[]'::jsonb)
    FROM flagged_future f) AS flagged_future_periods
FROM params p LEFT JOIN opening o ON true;

ROLLBACK;
