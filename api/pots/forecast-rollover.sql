-- Install after forecast/access.sql and plan-rollover.sql.
BEGIN;
SET LOCAL lock_timeout='4s';
GRANT SELECT(id) ON public.months TO budget_forecast_worker;
GRANT EXECUTE ON FUNCTION budget_pots_private.legacy_reserve(uuid,bigint) TO budget_forecast_worker;
CREATE OR REPLACE FUNCTION budget_forecast_private.inputs(p_house uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  today date := (statement_timestamp() AT TIME ZONE 'Europe/Kaliningrad')::date;
  month_anchor date := CASE WHEN extract(day FROM today)<10 THEN (today-interval '1 month')::date ELSE today END;
  y integer := extract(year FROM month_anchor);
  m integer := extract(month FROM month_anchor);
  h integer := CASE WHEN extract(day FROM today) BETWEEN 10 AND 24 THEN 1 ELSE 2 END;
  pots jsonb;
  revisions jsonb; carried jsonb;
BEGIN
  pots := budget_pots_private.goals_for(p_house);
  IF jsonb_typeof(pots) IS DISTINCT FROM 'array' OR jsonb_array_length(pots)=0 THEN
    RETURN jsonb_build_object('error','pots_not_initialized');
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_array(p.year,p.month,p.half,p.revision)
    ORDER BY p.year,p.month,p.half),'[]'::jsonb) INTO revisions
  FROM public.months p
  WHERE p.household_id=p_house AND ((p.year-y)*24+(p.month-m)*2+(p.half - h)) BETWEEN 0 AND 6;
  SELECT coalesce(jsonb_agg(jsonb_build_object('start',to_char(x.start,'YYYY-MM-DD'),'amount',x.planned)
    ORDER BY x.start),'[]'::jsonb) INTO carried FROM (
      SELECT make_date(p.year,p.month,CASE p.half WHEN 1 THEN 10 ELSE 25 END) start,
        (budget_pots_private.legacy_reserve(p_house,p.id)->>'amount')::numeric planned
      FROM public.months p WHERE p.household_id=p_house AND ((p.year-y)*24+(p.month-m)*2+(p.half-h)) BETWEEN 1 AND 6
    ) x WHERE x.planned>0;
  RETURN jsonb_build_object('after',jsonb_build_object('year',y,'month',m,'half',h),
    'goals',pots,'legacyPlans',carried,'baseline',encode(sha256(convert_to(jsonb_build_array(y,m,h,pots,revisions,carried)::text,'UTF8')),'hex'));
END $$;
COMMIT;
