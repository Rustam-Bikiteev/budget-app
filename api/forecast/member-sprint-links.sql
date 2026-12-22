-- Consolidate four member reads without adding privileges to their underlying tables.
BEGIN;
SET LOCAL lock_timeout='4s';
CREATE FUNCTION public.budget_member_sprint_links(p_house uuid,p_start date,p_month bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF p_house IS NULL OR NOT public.budget_is_member(p_house) THEN
    RAISE EXCEPTION 'not_member' USING ERRCODE='42501';
  END IF;
  RETURN jsonb_build_object(
    'projection',public.budget_forecast_sprint(p_house,p_start),
    'funding',CASE WHEN p_month IS NOT NULL THEN public.budget_pots_funding_summary(p_house,p_month) END,
    'contributions',CASE WHEN p_month IS NOT NULL THEN public.budget_pots_contribution_summary(p_house,p_month) END,
    'reserve',CASE WHEN p_month IS NOT NULL THEN public.budget_pots_legacy_reserve(p_house,p_month) END
  );
END $$;
REVOKE ALL ON FUNCTION public.budget_member_sprint_links(uuid,date,bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.budget_member_sprint_links(uuid,date,bigint) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
