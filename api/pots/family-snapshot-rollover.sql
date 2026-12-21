-- Install after family-snapshot.sql and plan-rollover.sql.
BEGIN;
SET LOCAL lock_timeout='4s';
GRANT EXECUTE ON FUNCTION budget_pots_private.legacy_reserve(uuid,bigint) TO budget_dot_snapshot_role;
CREATE OR REPLACE FUNCTION budget_dot_read.linked_snapshot(p_digest text,p_year integer,p_month integer,p_half integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  base jsonb; info jsonb; contributions jsonb; targets jsonb; due numeric; period_id bigint; house uuid;
BEGIN
  base:=budget_dot_read.snapshot(p_digest,p_year,p_month,p_half);
  IF base IS NULL OR base->'period'='null'::jsonb THEN RETURN base; END IF;
  SELECT b.household_id,m.id INTO house,period_id
    FROM budget_dot_read.binding b JOIN public.months m ON m.household_id=b.household_id
    AND (m.year,m.month,m.half)=(p_year,p_month,p_half);
  IF NOT FOUND THEN RETURN base; END IF;
  info:=budget_pots_private.funding_summary(house,period_id);
  IF coalesce(jsonb_array_length(info->'pots'),0)=0 THEN RETURN base; END IF;
  contributions:=budget_pots_private.contribution_summary(house,period_id);
  SELECT s.pot_targets INTO targets FROM budget_forecast_private.sprints s
    WHERE s.household_id=house AND s.period_start=make_date(p_year,p_month,CASE WHEN p_half=1 THEN 10 ELSE 25 END);
  targets:=coalesce(nullif(contributions->'plan','null'::jsonb),targets);
  SELECT coalesce(sum(greatest(0,(t->>'amount')::numeric-coalesce(paid.amount,0))),0) INTO due
    FROM jsonb_array_elements(coalesce(targets,'[]'::jsonb)) t
    LEFT JOIN LATERAL (
      SELECT sum((c->>'amount')::numeric) amount FROM jsonb_array_elements(contributions->'contributions') c
      WHERE c->>'pot_id'=t->>'id'
    ) paid ON true;
  IF targets IS NULL THEN
    due:=greatest(0,coalesce((budget_pots_private.legacy_reserve(house,period_id)->>'amount')::numeric,0)
      -coalesce((contributions->>'actual')::numeric,0));
  END IF;
  RETURN base || jsonb_build_object('savingsDetail',jsonb_build_object('funding',info->'funding','toSetAside',due));
END $$;
COMMIT;
