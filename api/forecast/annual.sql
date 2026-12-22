-- Annual planning is additive: never rewrite existing facts, receipts or past plans.
BEGIN;
SET LOCAL lock_timeout='4s';
ALTER TABLE budget_forecast_private.plans
  DROP CONSTRAINT plans_draft_check, DROP CONSTRAINT plans_active_check,
  ADD CONSTRAINT plans_draft_check CHECK (draft IS NULL OR (jsonb_typeof(draft)='array' AND jsonb_array_length(draft) BETWEEN 1 AND 25)),
  ADD CONSTRAINT plans_active_check CHECK (active IS NULL OR (jsonb_typeof(active)='array' AND jsonb_array_length(active) BETWEEN 1 AND 25));

-- Reuse the existing bound snapshot role, with its restrictive family RLS.
-- Do not grant the forecast worker any new table or column SELECT rights.
GRANT CREATE ON SCHEMA budget_forecast_private TO budget_forecast_worker,budget_dot_snapshot_role;

CREATE FUNCTION budget_forecast_private.annual_count(p_month integer,p_half integer) RETURNS integer
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
  SELECT 24-(p_month-1)*2-p_half+CASE WHEN p_month=12 THEN 24 ELSE 0 END
$$;
ALTER FUNCTION budget_forecast_private.annual_count(integer,integer) OWNER TO budget_forecast_worker;
REVOKE ALL ON FUNCTION budget_forecast_private.annual_count(integer,integer) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION budget_forecast_private.annual_from_start(p_start date) RETURNS integer
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
 SELECT 24-(extract(month FROM p_start)::integer-1)*2
   -CASE WHEN extract(day FROM p_start)=10 THEN 0 ELSE 1 END
   +CASE WHEN extract(month FROM p_start)=12 AND extract(day FROM p_start)=25 THEN 24 ELSE 0 END
$$;
ALTER FUNCTION budget_forecast_private.annual_from_start(date) OWNER TO budget_forecast_worker;
REVOKE ALL ON FUNCTION budget_forecast_private.annual_from_start(date) FROM PUBLIC,anon,authenticated,service_role;

-- The existing read role already sees exactly the explicitly bound household.
-- No new SELECT policies: the helper returns only monetary summaries for that
-- family, and refuses every other household even when called by a worker.
CREATE FUNCTION budget_forecast_private.bound_history_facts(p_house uuid,p_today date) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH periods AS (
   SELECT id,make_date(year,month,CASE half WHEN 1 THEN 10 ELSE 25 END) start,income,saved
   FROM public.months WHERE household_id=p_house AND year>=2027
     AND p_house=(SELECT household_id FROM budget_dot_read.binding)
     AND make_date(year,month,CASE half WHEN 1 THEN 10 ELSE 25 END)<=p_today
 ), entries AS (
   SELECT e.month_id,
     coalesce(sum(e.planned) FILTER(WHERE e.type='mandatory'),0) mandatory_plan,
     coalesce(sum(e.actual) FILTER(WHERE e.type='mandatory'),0) mandatory_actual,
     coalesce(sum(e.planned) FILTER(WHERE e.type<>'mandatory'),0) living_plan,
     coalesce(sum(e.actual) FILTER(WHERE e.type<>'mandatory'),0) living_actual
   FROM public.entries e JOIN periods p ON e.month_id=p.id
   WHERE e.household_id=p_house GROUP BY e.month_id
 ), movement AS (
   SELECT p.*,budget_pots_private.funding_summary(p_house,p.id) funding,
     budget_pots_private.contribution_summary(p_house,p.id) contributions
   FROM periods p
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object(
   'start',to_char(p.start,'YYYY-MM-DD'),'incomeActual',p.income,
   'mandatoryPlan',coalesce(e.mandatory_plan,0),'mandatoryActual',coalesce(e.mandatory_actual,0),
   'livingPlan',coalesce(e.living_plan,0),'livingActual',coalesce(e.living_actual,0),
   'contributionActual',p.saved,'contributions',coalesce(p.contributions->'contributions','[]'::jsonb),
   'paymentActual',coalesce((p.funding->>'funding')::numeric,0),'payments',coalesce(p.funding->'fundings','[]'::jsonb)
 ) ORDER BY p.start),'[]'::jsonb)
 FROM movement p LEFT JOIN entries e ON e.month_id=p.id
$$;
ALTER FUNCTION budget_forecast_private.bound_history_facts(uuid,date) OWNER TO budget_dot_snapshot_role;
REVOKE ALL ON FUNCTION budget_forecast_private.bound_history_facts(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION budget_forecast_private.bound_history_facts(uuid,date) TO budget_forecast_worker;

-- Historical rows report recorded amounts only; reconstructing a balance from
-- old corrections or unallocated legacy savings would invent history.
CREATE FUNCTION budget_forecast_private.annual_history(p_house uuid,p_today date) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH facts AS (
   SELECT (f->>'start')::date start,f FROM jsonb_array_elements(budget_forecast_private.bound_history_facts(p_house,p_today)) f
 ), published AS (
   SELECT * FROM budget_forecast_private.sprints WHERE household_id=p_house AND period_start>=date '2027-01-01' AND period_start<=p_today
 ), dates AS (
   SELECT start FROM facts UNION SELECT period_start FROM published
 )
 SELECT coalesce(jsonb_agg(coalesce(f.f,'{}'::jsonb)||jsonb_build_object(
   'start',to_char(d.start,'YYYY-MM-DD'),
   'end',to_char(CASE WHEN extract(day FROM d.start)=10 THEN d.start+14 ELSE (date_trunc('month',d.start)+interval '1 month')::date+8 END,'YYYY-MM-DD'),
   'incomePlan',s.planned_income,
   'mandatoryPlan',coalesce(s.mandatory_plan,(f.f->>'mandatoryPlan')::numeric),
   'livingPlan',coalesce(s.living_plan,(f.f->>'livingPlan')::numeric),
   'contributionPlan',(SELECT sum((c->>'amount')::numeric) FROM jsonb_array_elements(s.pot_targets) c),
   'paymentPlan',CASE WHEN s.payment_forecast IS NULL THEN NULL WHEN jsonb_typeof(s.payment_forecast)='array' THEN
     (SELECT sum((x->>'amount')::numeric) FROM jsonb_array_elements(s.payment_forecast) x)
     ELSE (s.payment_forecast->>'amount')::numeric END
 ) ORDER BY d.start),'[]'::jsonb)
 FROM dates d LEFT JOIN facts f ON f.start=d.start LEFT JOIN published s ON s.period_start=d.start
$$;
ALTER FUNCTION budget_forecast_private.annual_history(uuid,date) OWNER TO budget_forecast_worker;
REVOKE ALL ON FUNCTION budget_forecast_private.annual_history(uuid,date) FROM PUBLIC,anon,authenticated,service_role;

-- Reuse the production input and publication routines including all existing
-- payment-array safeguards. Match exact predecessor fragments and fail closed.
DO $patch$
DECLARE
  definition text;
  original text;
BEGIN
  definition:=pg_get_functiondef('budget_forecast_private.inputs(uuid)'::regprocedure);
  original:=definition;
  definition:=replace(definition,'BETWEEN 0 AND 6','BETWEEN 0 AND budget_forecast_private.annual_count(m,h)');
  definition:=replace(definition,'BETWEEN 1 AND 6','BETWEEN 1 AND budget_forecast_private.annual_count(m,h)');
  definition:=replace(definition,'''goals'',pots,''legacyPlans'',carried,''baseline'',','''goals'',pots,''legacyPlans'',carried,''horizonCount'',budget_forecast_private.annual_count(m,h),''history'',budget_forecast_private.annual_history(p_house,today),''baseline'',');
  IF definition=original OR strpos(definition,'''horizonCount''')=0 OR definition LIKE '%BETWEEN 0 AND 6%' OR definition LIKE '%BETWEEN 1 AND 6%' THEN RAISE EXCEPTION 'Unexpected forecast inputs predecessor'; END IF;
  EXECUTE definition;

  definition:=pg_get_functiondef('budget_forecast_private.budget_forecast_store(uuid,text,uuid,jsonb,bigint,jsonb,date,text)'::regprocedure);
  IF strpos(definition,'jsonb_array_length(p_plan)<>6')=0 THEN RAISE EXCEPTION 'Unexpected forecast store predecessor'; END IF;
  -- The guarded call recomputes inputs before writing; bypassing the HTTP
  -- normalizer still cannot save a truncated annual plan.
  definition:=replace(definition,'jsonb_array_length(p_plan)<>6',
    'jsonb_array_length(p_plan)<>budget_forecast_private.annual_from_start(p_horizon)');
  definition:=replace(definition,'pg_column_size(p_request)>65536','pg_column_size(p_request)>262144');
  IF strpos(definition,'IF v.horizon IS DISTINCT FROM p_horizon')=0 THEN RAISE EXCEPTION 'Unexpected forecast apply predecessor'; END IF;
  definition:=replace(definition,'IF v.horizon IS DISTINCT FROM p_horizon','IF jsonb_array_length(v.draft)<>budget_forecast_private.annual_from_start(p_horizon) OR v.horizon IS DISTINCT FROM p_horizon');
  EXECUTE definition;

  definition:=pg_get_functiondef('budget_forecast_private.publish_sprints()'::regprocedure);
  IF strpos(definition,'jsonb_array_length(NEW.active)<>6')=0 THEN RAISE EXCEPTION 'Unexpected forecast publication predecessor'; END IF;
  definition:=replace(definition,'jsonb_array_length(NEW.active)<>6',
    'jsonb_array_length(NEW.active)<>budget_forecast_private.annual_from_start(next_start)');
  -- Never drop any existing publication just because the selected year changes.
  definition:=replace(definition,$delete$
  DELETE FROM budget_forecast_private.sprints
    WHERE household_id=NEW.household_id AND period_start>today AND
      (period_start<next_start OR period_start>=range_start);$delete$,'');
  IF strpos(definition,'DELETE FROM budget_forecast_private.sprints')>0 THEN RAISE EXCEPTION 'Unexpected forecast delete predecessor'; END IF;
  EXECUTE definition;
END
$patch$;
REVOKE CREATE ON SCHEMA budget_forecast_private FROM budget_forecast_worker,budget_dot_snapshot_role;
COMMIT;
