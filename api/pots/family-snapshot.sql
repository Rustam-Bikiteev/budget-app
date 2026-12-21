-- Optional upgrade of the scoped read API. Install after family-read/install,
-- pots/funding, pots/contributions and forecast/sprints. No historical DML.
BEGIN;
SET LOCAL lock_timeout='4s';
GRANT USAGE ON SCHEMA budget_pots_private,budget_forecast_private TO budget_dot_snapshot_role;
GRANT EXECUTE ON FUNCTION budget_pots_private.funding_summary(uuid,bigint),
  budget_pots_private.contribution_summary(uuid,bigint) TO budget_dot_snapshot_role;
GRANT SELECT(household_id,period_start,pot_targets) ON budget_forecast_private.sprints TO budget_dot_snapshot_role;
CREATE POLICY forecast_bound_reader ON budget_forecast_private.sprints FOR SELECT TO budget_dot_snapshot_role
  USING (household_id=(SELECT household_id FROM budget_dot_read.binding));
GRANT CREATE ON SCHEMA budget_dot_read TO budget_dot_snapshot_role;
CREATE FUNCTION budget_dot_read.linked_snapshot(p_digest text,p_year integer,p_month integer,p_half integer)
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
  SELECT coalesce(sum(greatest(0,(t->>'amount')::numeric-coalesce(paid.amount,0))),0) INTO due
    FROM jsonb_array_elements(coalesce(targets,'[]'::jsonb)) t
    LEFT JOIN LATERAL (
      SELECT sum((c->>'amount')::numeric) amount FROM jsonb_array_elements(contributions->'contributions') c
      WHERE c->>'pot_id'=t->>'id'
    ) paid ON true;
  RETURN base || jsonb_build_object('savingsDetail',jsonb_build_object('funding',info->'funding','toSetAside',due));
END $$;
ALTER FUNCTION budget_dot_read.linked_snapshot(text,integer,integer,integer) OWNER TO budget_dot_snapshot_role;
REVOKE CREATE ON SCHEMA budget_dot_read FROM budget_dot_snapshot_role;
REVOKE ALL ON FUNCTION budget_dot_read.linked_snapshot(text,integer,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION budget_dot_read.linked_snapshot(text,integer,integer,integer) TO service_role;
CREATE OR REPLACE FUNCTION public.budget_dot_snapshot(p_digest text,p_year integer,p_month integer,p_half integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT budget_dot_read.linked_snapshot(p_digest,p_year,p_month,p_half);
$$;
NOTIFY pgrst,'reload schema';
COMMIT;
