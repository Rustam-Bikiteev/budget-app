-- Only aggregate linked, non-reversed actual expenses belonging to this family.
-- No data rewrite, new table privileges, or change to the forecast baseline.
BEGIN;
SET LOCAL lock_timeout='4s';
GRANT CREATE ON SCHEMA budget_pots_private TO budget_pots_worker;
CREATE FUNCTION budget_pots_private.payment_actuals(p_house uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.pot_id,'amount',p.amount) ORDER BY p.pot_id),'[]'::jsonb)
  FROM (SELECT f.pot_id,sum(f.amount) amount FROM budget_pots_private.fundings f
    WHERE f.household_id=p_house GROUP BY f.pot_id) p
$$;
ALTER FUNCTION budget_pots_private.payment_actuals(uuid) OWNER TO budget_pots_worker;
REVOKE ALL ON FUNCTION budget_pots_private.payment_actuals(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION budget_pots_private.payment_actuals(uuid) TO budget_forecast_worker;
REVOKE CREATE ON SCHEMA budget_pots_private FROM budget_pots_worker;
DO $patch$
DECLARE
  definition text:=pg_get_functiondef('budget_forecast_private.inputs(uuid)'::regprocedure);
  before_text text:='''goals'',pots,''legacyPlans'',carried';
BEGIN
  IF (length(definition)-length(replace(definition,before_text,'')))<>length(before_text)
    THEN RAISE EXCEPTION 'Unexpected forecast inputs'; END IF;
  EXECUTE replace(definition,before_text,
    '''goals'',pots,''paymentActuals'',budget_pots_private.payment_actuals(p_house),''legacyPlans'',carried');
END $patch$;
COMMIT;
