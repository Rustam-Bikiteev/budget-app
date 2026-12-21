-- Install after forecast/access.sql. Adds defaults; does not write plans or facts.
BEGIN;
SET LOCAL lock_timeout='4s';
ALTER TABLE budget_forecast_private.plans
  ADD COLUMN template_revision bigint NOT NULL DEFAULT 0 CHECK (template_revision>=0),
  ADD COLUMN templates jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(templates)='object');
GRANT CREATE ON SCHEMA budget_forecast_private TO budget_forecast_worker;

CREATE FUNCTION budget_forecast_private.store_with_templates(
  p_house uuid,p_action text,p_key uuid,p_request jsonb,p_revision bigint,p_plan jsonb,p_horizon date,p_baseline text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  row_data budget_forecast_private.plans%ROWTYPE;
  previous budget_forecast_private.receipts%ROWTYPE;
  mode text;
  output jsonb;
BEGIN
  IF p_action='read' THEN
    output:=budget_forecast_private.store_guarded(p_house,p_action,p_key,p_request,p_revision,p_plan,p_horizon,p_baseline);
    IF output?'error' THEN RETURN output; END IF;
    SELECT * INTO row_data FROM budget_forecast_private.plans WHERE household_id=p_house;
    RETURN output||jsonb_build_object('rolling',jsonb_build_object('revision',coalesce(row_data.template_revision,0),
      'halves',coalesce(row_data.templates,'{}'::jsonb)));
  END IF;
  IF p_action IS DISTINCT FROM 'template' THEN
    RETURN budget_forecast_private.store_guarded(p_house,p_action,p_key,p_request,p_revision,p_plan,p_horizon,p_baseline);
  END IF;
  IF p_house IS NULL OR p_key IS NULL OR p_revision IS NULL OR p_revision<0
    OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR pg_column_size(p_request)>65536
    OR jsonb_typeof(p_plan) IS DISTINCT FROM 'object' OR pg_column_size(p_plan)>16384 THEN
    RETURN jsonb_build_object('error','invalid_payload');
  END IF;
  mode:=p_plan->>'half';
  IF mode IS NULL OR mode NOT IN ('1','2') OR jsonb_typeof(p_plan->'half') IS DISTINCT FROM 'number'
    OR NOT(p_plan?'template') OR jsonb_typeof(p_plan->'template') NOT IN ('object','null')
    OR p_plan-ARRAY['half','template']<>'{}'::jsonb THEN
    RETURN jsonb_build_object('error','invalid_payload');
  END IF;
  PERFORM h.id FROM public.households h WHERE h.id=p_house FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
  SELECT * INTO previous FROM budget_forecast_private.receipts WHERE household_id=p_house AND key=p_key;
  IF FOUND THEN
    IF previous.request IS DISTINCT FROM p_request THEN RETURN jsonb_build_object('error','request_mismatch'); END IF;
    RETURN jsonb_build_object('replay',previous.result);
  END IF;
  INSERT INTO budget_forecast_private.plans(household_id) VALUES(p_house) ON CONFLICT DO NOTHING;
  SELECT * INTO row_data FROM budget_forecast_private.plans WHERE household_id=p_house FOR UPDATE;
  IF row_data.template_revision<>p_revision THEN RETURN jsonb_build_object('error','revision_conflict'); END IF;
  UPDATE budget_forecast_private.plans
  SET template_revision=template_revision+1,templates=CASE WHEN p_plan->'template'='null'::jsonb THEN templates-mode
    ELSE templates||jsonb_build_object(mode,p_plan->'template') END
  WHERE household_id=p_house RETURNING * INTO row_data;
  output:=jsonb_build_object('revision',row_data.revision,'active',row_data.active,'draft',row_data.draft,
    'rolling',jsonb_build_object('revision',row_data.template_revision,'halves',row_data.templates));
  INSERT INTO budget_forecast_private.receipts VALUES(p_house,p_key,p_request,output);
  RETURN output;
END $$;
ALTER FUNCTION budget_forecast_private.store_with_templates(uuid,text,uuid,jsonb,bigint,jsonb,date,text) OWNER TO budget_forecast_worker;
REVOKE CREATE ON SCHEMA budget_forecast_private FROM budget_forecast_worker;
REVOKE ALL ON FUNCTION budget_forecast_private.store_with_templates(uuid,text,uuid,jsonb,bigint,jsonb,date,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION budget_forecast_private.store_with_templates(uuid,text,uuid,jsonb,bigint,jsonb,date,text) TO service_role;
CREATE OR REPLACE FUNCTION public.budget_forecast_store(
  p_house uuid,p_action text,p_key uuid DEFAULT NULL,p_request jsonb DEFAULT NULL,p_revision bigint DEFAULT NULL,
  p_plan jsonb DEFAULT NULL,p_horizon date DEFAULT NULL,p_baseline text DEFAULT NULL
) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT budget_forecast_private.store_with_templates(p_house,p_action,p_key,p_request,p_revision,p_plan,p_horizon,p_baseline)
$$;
COMMIT;
