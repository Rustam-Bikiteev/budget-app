BEGIN;
SET LOCAL lock_timeout='4s';

-- One MVCC snapshot for the calendar, current sprint and its linked balances.
CREATE FUNCTION public.budget_member_snapshot(p_house uuid,p_year integer,p_month integer,p_half integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  current_month public.months%ROWTYPE;
BEGIN
  IF p_house IS NULL OR NOT public.budget_is_member(p_house) THEN
    RAISE EXCEPTION 'not_member' USING ERRCODE='42501';
  END IF;
  IF p_half IS NULL OR p_half NOT IN (1,2) THEN
    RAISE EXCEPTION 'invalid_payload' USING ERRCODE='22023';
  END IF;
  SELECT * INTO current_month FROM public.months
    WHERE household_id=p_house AND year=p_year AND month=p_month AND half=p_half;
  RETURN jsonb_build_object(
    'months', COALESCE((SELECT jsonb_agg(m ORDER BY year DESC,month DESC,half DESC)
      FROM public.months m WHERE household_id=p_house),'[]'),
    'backlog', COALESCE((SELECT jsonb_agg(b ORDER BY category,planned DESC)
      FROM public.backlog b WHERE household_id=p_house),'[]'),
    'entries', COALESCE((SELECT jsonb_agg(e ORDER BY type,category,planned DESC)
      FROM public.entries e WHERE household_id=p_house AND month_id=current_month.id),'[]'),
    'links', public.budget_member_sprint_links(p_house,
      make_date(p_year,p_month,CASE p_half WHEN 1 THEN 10 ELSE 25 END),current_month.id)
  );
END $$;
REVOKE ALL ON FUNCTION public.budget_member_snapshot(uuid,integer,integer,integer)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.budget_member_snapshot(uuid,integer,integer,integer) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
