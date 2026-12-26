BEGIN;
SET LOCAL lock_timeout='4s';

-- Only opt-in browser reads are windowed. Missing header keeps the old
-- contract for Edge, SQL clients and cached builds. Never widen visibility.
DO $migration$
DECLARE
  definition text;
  window_expr text := $window$
    CASE nullif(current_setting('request.headers',true),'')::jsonb->>'x-budget-year'
      WHEN 'current' THEN greatest(2027,extract(year FROM p_today-9)::integer)
      ELSE CASE WHEN nullif(current_setting('request.headers',true),'')::jsonb->>'x-budget-year' ~ '^[2-9][0-9]{3}$'
        THEN (nullif(current_setting('request.headers',true),'')::jsonb->>'x-budget-year')::integer END
    END
  $window$;
BEGIN
  definition:=pg_get_functiondef('budget_pots_private.history_facts(uuid,date)'::regprocedure);
  IF strpos(definition,'AND year>=2027')=0 THEN RAISE EXCEPTION 'Unexpected history facts'; END IF;
  EXECUTE replace(definition,'AND year>=2027','AND year>=2027 AND year=coalesce(('||window_expr||'),year)');

  definition:=pg_get_functiondef('budget_forecast_private.annual_history(uuid,date)'::regprocedure);
  IF strpos(definition,'AND period_start<=p_today')=0 THEN RAISE EXCEPTION 'Unexpected published history'; END IF;
  EXECUTE replace(definition,'AND period_start<=p_today',
    'AND period_start<=p_today AND extract(year FROM period_start)=coalesce(('||window_expr||'),extract(year FROM period_start))');

  definition:=pg_get_functiondef('budget_forecast_private.inputs(uuid)'::regprocedure);
  IF strpos(definition,'RETURN jsonb_build_object(''after'',')=0 OR
     strpos(definition,'''history'',budget_forecast_private.annual_history(p_house,today)')=0 THEN
    RAISE EXCEPTION 'Unexpected forecast inputs';
  END IF;
  definition:=replace(definition,'DECLARE','DECLARE history_year integer;');
  EXECUTE replace(definition,'RETURN jsonb_build_object(''after'',',
    'history_year:='||replace(window_expr,'p_today','today')||$years$;
    RETURN CASE WHEN history_year IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
      'historyYear',history_year,'historyYears',(SELECT coalesce(jsonb_agg(yr ORDER BY yr),'[]'::jsonb) FROM (
        SELECT year yr FROM public.months WHERE household_id=p_house AND year>=2027
          AND make_date(year,month,CASE half WHEN 1 THEN 10 ELSE 25 END)<=today
        UNION
        SELECT extract(year FROM period_start)::integer FROM budget_forecast_private.sprints
          WHERE household_id=p_house AND period_start BETWEEN date '2027-01-01' AND today
      ) years)) END || jsonb_build_object('after',$years$);
END $migration$;

-- Keep exact request equality. Reference its plan only if the stored draft
-- is identical. Both receipt lookups must return the original result.
DO $migration$
DECLARE
  definition text:=pg_get_functiondef('budget_forecast_private.budget_forecast_store(uuid,text,uuid,jsonb,bigint,jsonb,date,text)'::regprocedure);
BEGIN
  IF strpos(definition,'VALUES(p_house,p_key,p_request,output)')=0 OR
     strpos(definition,'''record'',r.result')=0 OR strpos(definition,'''replay'',r.result')=0 THEN
    RAISE EXCEPTION 'Unexpected forecast receipt format';
  END IF;
  definition:=replace(definition,'r.result',$read$
    CASE WHEN r.result->>'draftRef'='request-v1'
      THEN (r.result-'draftRef')||jsonb_build_object('draft',r.request#>'{body,plan}')
      ELSE r.result END$read$);
  EXECUTE replace(definition,'VALUES(p_house,p_key,p_request,output)',$write$
    VALUES(p_house,p_key,p_request,
      CASE WHEN p_action='draft' AND jsonb_typeof(p_plan)='array' AND p_request#>'{body,plan}'=output->'draft'
        THEN (output-'draft')||jsonb_build_object('draftRef','request-v1')
        ELSE output END)$write$);
END $migration$;
COMMIT;
