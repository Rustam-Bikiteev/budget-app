-- Browser-only fast read. No new table grants, no new RLS policies and no
-- write path. Supabase validates the browser JWT; membership is checked
-- within the same SQL statement that reads the forecast.
BEGIN;
SET LOCAL lock_timeout='4s';
GRANT CREATE ON SCHEMA public TO budget_forecast_worker;
CREATE FUNCTION public.budget_member_forecast_read(p_house uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE inputs jsonb; record_data jsonb;
BEGIN
  IF p_house IS NULL OR NOT public.budget_is_member(p_house) THEN
    RAISE EXCEPTION 'not_member' USING ERRCODE='42501';
  END IF;
  inputs:=budget_forecast_private.inputs(p_house);
  IF inputs?'error' THEN RETURN inputs; END IF;
  SELECT jsonb_build_object('revision',p.revision,'active',p.active,'draft',p.draft,
    'rolling',jsonb_build_object('revision',p.template_revision,'halves',p.templates))
  INTO record_data FROM budget_forecast_private.plans p WHERE p.household_id=p_house;
  RETURN jsonb_build_object('inputs',inputs-'baseline',
    'record',coalesce(record_data,jsonb_build_object('revision',0,'active',NULL,'draft',NULL,
      'rolling',jsonb_build_object('revision',0,'halves','{}'::jsonb))));
END $$;
ALTER FUNCTION public.budget_member_forecast_read(uuid) OWNER TO budget_forecast_worker;
REVOKE CREATE ON SCHEMA public FROM budget_forecast_worker;
REVOKE ALL ON FUNCTION public.budget_member_forecast_read(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.budget_member_forecast_read(uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
