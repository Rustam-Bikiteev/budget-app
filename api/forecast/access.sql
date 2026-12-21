-- Install after the isolated pots and forecast stores. No secrets or grants
-- are provisioned by this file. The app/browser roles cannot call these RPCs.
BEGIN;
CREATE TABLE budget_forecast_private.keys (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  household_id uuid NOT NULL,
  user_id uuid NOT NULL,
  can_draft boolean NOT NULL DEFAULT false,
  can_apply boolean NOT NULL DEFAULT false,
  can_fund boolean NOT NULL DEFAULT false,
  can_contribute boolean NOT NULL DEFAULT false,
  can_manage_pots boolean NOT NULL DEFAULT false,
  issued_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '15 minutes'),
  FOREIGN KEY(household_id,user_id) REFERENCES public.household_members(household_id,user_id) ON DELETE CASCADE
);
CREATE INDEX forecast_keys_member ON budget_forecast_private.keys(household_id,user_id);
ALTER TABLE budget_forecast_private.keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON budget_forecast_private.keys FROM PUBLIC, anon, authenticated;
GRANT SELECT ON budget_forecast_private.keys TO budget_forecast_worker;
CREATE POLICY forecast_worker_keys ON budget_forecast_private.keys FOR SELECT TO budget_forecast_worker USING (true);
GRANT SELECT(household_id,user_id) ON public.household_members TO budget_forecast_worker;
CREATE POLICY forecast_worker_member ON public.household_members FOR SELECT TO budget_forecast_worker USING (true);
GRANT SELECT(household_id,year,month,half,revision) ON public.months TO budget_forecast_worker;
CREATE POLICY forecast_worker_periods ON public.months FOR SELECT TO budget_forecast_worker USING (true);
GRANT USAGE ON SCHEMA public, budget_pots_private TO budget_forecast_worker;
GRANT EXECUTE ON FUNCTION budget_pots_private.goals_for(uuid) TO budget_forecast_worker;
GRANT USAGE ON SCHEMA budget_forecast_private TO service_role;
GRANT CREATE ON SCHEMA budget_forecast_private TO budget_forecast_worker;
GRANT budget_forecast_worker TO postgres;

CREATE FUNCTION budget_forecast_private.authorize(p_digest text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('householdId',k.household_id,'scopes',
    to_jsonb(ARRAY['read']::text[] ||
      CASE WHEN k.can_draft THEN ARRAY['forecast:draft'] ELSE ARRAY[]::text[] END ||
      CASE WHEN k.can_apply THEN ARRAY['forecast:apply'] ELSE ARRAY[]::text[] END ||
      CASE WHEN k.can_fund THEN ARRAY['pots:fund'] ELSE ARRAY[]::text[] END ||
      CASE WHEN k.can_contribute THEN ARRAY['pots:contribute'] ELSE ARRAY[]::text[] END ||
      CASE WHEN k.can_manage_pots THEN ARRAY['pots:manage'] ELSE ARRAY[]::text[] END))
  FROM budget_forecast_private.keys k
  JOIN public.household_members m ON m.household_id=k.household_id AND m.user_id=k.user_id
  WHERE k.digest=p_digest AND k.issued_at<=statement_timestamp() AND k.expires_at>statement_timestamp();
$$;

CREATE FUNCTION budget_forecast_private.inputs(p_house uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  today date := (statement_timestamp() AT TIME ZONE 'Europe/Kaliningrad')::date;
  month_anchor date := CASE WHEN extract(day FROM today)<10 THEN (today-interval '1 month')::date ELSE today END;
  y integer := extract(year FROM month_anchor);
  m integer := extract(month FROM month_anchor);
  h integer := CASE WHEN extract(day FROM today) BETWEEN 10 AND 24 THEN 1 ELSE 2 END;
  pots jsonb;
  revisions jsonb;
BEGIN
  pots := budget_pots_private.goals_for(p_house);
  IF jsonb_typeof(pots) IS DISTINCT FROM 'array' OR jsonb_array_length(pots)=0 THEN
    RETURN jsonb_build_object('error','pots_not_initialized');
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_array(p.year,p.month,p.half,p.revision)
    ORDER BY p.year,p.month,p.half),'[]'::jsonb) INTO revisions
  FROM public.months p
  WHERE p.household_id=p_house AND ((p.year-y)*24+(p.month-m)*2+(p.half - h)) BETWEEN 0 AND 6;
  RETURN jsonb_build_object('after',jsonb_build_object('year',y,'month',m,'half',h),
    'goals',pots,'baseline',encode(sha256(convert_to(jsonb_build_array(y,m,h,pots,revisions)::text,'UTF8')),'hex'));
END $$;
ALTER FUNCTION budget_forecast_private.authorize(text) OWNER TO budget_forecast_worker;
ALTER FUNCTION budget_forecast_private.inputs(uuid) OWNER TO budget_forecast_worker;
REVOKE CREATE ON SCHEMA budget_forecast_private FROM budget_forecast_worker;
REVOKE ALL ON FUNCTION budget_forecast_private.authorize(text),budget_forecast_private.inputs(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION budget_forecast_private.authorize(text),budget_forecast_private.inputs(uuid) TO service_role;
CREATE FUNCTION public.budget_forecast_authorize(p_digest text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT budget_forecast_private.authorize(p_digest);
$$;
CREATE FUNCTION public.budget_forecast_inputs(p_house uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT budget_forecast_private.inputs(p_house);
$$;
REVOKE ALL ON FUNCTION public.budget_forecast_authorize(text),public.budget_forecast_inputs(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.budget_forecast_authorize(text),public.budget_forecast_inputs(uuid) TO service_role;
-- Recheck the budget fingerprint inside the transaction that stores the plan.
-- Match budget_mutate's household row lock without permitting legacy updates.
GRANT SELECT(id), UPDATE(id) ON public.households TO budget_forecast_worker;
CREATE POLICY forecast_worker_household_read ON public.households FOR SELECT TO budget_forecast_worker USING (true);
CREATE POLICY forecast_worker_household_lock ON public.households FOR UPDATE TO budget_forecast_worker USING (true) WITH CHECK (false);

ALTER FUNCTION public.budget_forecast_store(uuid,text,uuid,jsonb,bigint,jsonb,date,text)
  SET SCHEMA budget_forecast_private;
REVOKE ALL ON FUNCTION budget_forecast_private.budget_forecast_store(uuid,text,uuid,jsonb,bigint,jsonb,date,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT CREATE ON SCHEMA budget_forecast_private TO budget_forecast_worker;

CREATE FUNCTION budget_forecast_private.store_guarded(
  p_house uuid, p_action text, p_key uuid, p_request jsonb, p_revision bigint,
  p_plan jsonb, p_horizon date, p_baseline text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE check_result jsonb; current_inputs jsonb;
BEGIN
  IF p_action IN ('draft','apply') THEN
    PERFORM h.id FROM public.households h WHERE h.id=p_house FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
    check_result:=budget_forecast_private.budget_forecast_store(p_house,'receipt',p_key,p_request);
    IF check_result?'error' THEN RETURN check_result; END IF;
    IF check_result?'record' THEN RETURN jsonb_build_object('replay',check_result->'record'); END IF;
    current_inputs:=budget_forecast_private.inputs(p_house);
    IF current_inputs?'error' OR current_inputs->>'baseline' IS DISTINCT FROM p_baseline THEN
      RETURN jsonb_build_object('error','horizon_changed');
    END IF;
  END IF;
  RETURN budget_forecast_private.budget_forecast_store(p_house,p_action,p_key,p_request,p_revision,p_plan,p_horizon,p_baseline);
END $$;
ALTER FUNCTION budget_forecast_private.store_guarded(uuid,text,uuid,jsonb,bigint,jsonb,date,text) OWNER TO budget_forecast_worker;
REVOKE CREATE ON SCHEMA budget_forecast_private FROM budget_forecast_worker;
REVOKE ALL ON FUNCTION budget_forecast_private.store_guarded(uuid,text,uuid,jsonb,bigint,jsonb,date,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION budget_forecast_private.store_guarded(uuid,text,uuid,jsonb,bigint,jsonb,date,text) TO service_role;
CREATE FUNCTION public.budget_forecast_store(
  p_house uuid, p_action text, p_key uuid DEFAULT NULL, p_request jsonb DEFAULT NULL,
  p_revision bigint DEFAULT NULL, p_plan jsonb DEFAULT NULL, p_horizon date DEFAULT NULL,
  p_baseline text DEFAULT NULL
) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT budget_forecast_private.store_guarded(p_house,p_action,p_key,p_request,p_revision,p_plan,p_horizon,p_baseline);
$$;
REVOKE ALL ON FUNCTION public.budget_forecast_store(uuid,text,uuid,jsonb,bigint,jsonb,date,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.budget_forecast_store(uuid,text,uuid,jsonb,bigint,jsonb,date,text) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
