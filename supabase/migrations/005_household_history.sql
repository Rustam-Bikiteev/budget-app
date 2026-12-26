-- The member RPC checks membership before inputs(); server inputs are service-only.
-- Reuse the non-login pots worker and its existing RLS policies for aggregate reads.
BEGIN;
SET LOCAL lock_timeout='4s';
GRANT SELECT (income) ON public.months TO budget_pots_worker;
GRANT SELECT (planned) ON public.entries TO budget_pots_worker;
GRANT CREATE ON SCHEMA budget_pots_private TO budget_pots_worker;

CREATE FUNCTION budget_pots_private.history_facts(p_house uuid,p_today date) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH periods AS (
   SELECT id,make_date(year,month,CASE half WHEN 1 THEN 10 ELSE 25 END) start,income,saved
   FROM public.months WHERE household_id=p_house AND year>=2027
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
ALTER FUNCTION budget_pots_private.history_facts(uuid,date) OWNER TO budget_pots_worker;
REVOKE ALL ON FUNCTION budget_pots_private.history_facts(uuid,date) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION budget_pots_private.history_facts(uuid,date) TO budget_forecast_worker;

REVOKE CREATE ON SCHEMA budget_pots_private FROM budget_pots_worker;

CREATE OR REPLACE FUNCTION budget_forecast_private.annual_history(p_house uuid,p_today date) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH facts AS (
   SELECT (f->>'start')::date start,f FROM jsonb_array_elements(budget_pots_private.history_facts(p_house,p_today)) f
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

DROP FUNCTION budget_forecast_private.bound_history_facts(uuid,date);
COMMIT;
