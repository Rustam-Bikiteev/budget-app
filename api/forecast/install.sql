-- Isolated forecast persistence. Apply to a fixture database only until the
-- live goals adapter and release gates are complete. No legacy DML or hooks.
BEGIN;
CREATE SCHEMA budget_forecast_private;
REVOKE ALL ON SCHEMA budget_forecast_private FROM PUBLIC, anon, authenticated;
CREATE TABLE budget_forecast_private.plans (
  household_id uuid PRIMARY KEY REFERENCES public.households(id) ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  draft jsonb, active jsonb, baseline text, horizon date,
  CHECK (draft IS NULL OR (jsonb_typeof(draft)='array' AND jsonb_array_length(draft)=6)),
  CHECK (active IS NULL OR (jsonb_typeof(active)='array' AND jsonb_array_length(active)=6))
);
CREATE TABLE budget_forecast_private.receipts (
  household_id uuid REFERENCES budget_forecast_private.plans(household_id) ON DELETE CASCADE,
  key uuid NOT NULL, request jsonb NOT NULL, result jsonb NOT NULL,
  PRIMARY KEY (household_id,key)
);
ALTER TABLE budget_forecast_private.plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_forecast_private.receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA budget_forecast_private FROM PUBLIC, anon, authenticated;
CREATE ROLE budget_forecast_worker NOLOGIN NOINHERIT NOBYPASSRLS;
-- Managed Supabase's postgres can administer roles but is not a superuser.
-- It needs SET membership for ALTER OWNER; the worker gets CREATE only
-- long enough to own the function in this transaction.
GRANT budget_forecast_worker TO postgres WITH SET TRUE;
GRANT CREATE ON SCHEMA public TO budget_forecast_worker;
GRANT USAGE ON SCHEMA budget_forecast_private TO budget_forecast_worker;
GRANT SELECT, INSERT, UPDATE ON budget_forecast_private.plans TO budget_forecast_worker;
GRANT SELECT, INSERT ON budget_forecast_private.receipts TO budget_forecast_worker;
CREATE POLICY worker_plans ON budget_forecast_private.plans TO budget_forecast_worker USING (true) WITH CHECK (true);
CREATE POLICY worker_receipts ON budget_forecast_private.receipts TO budget_forecast_worker USING (true) WITH CHECK (true);

CREATE FUNCTION public.budget_forecast_store(
  p_house uuid, p_action text, p_key uuid DEFAULT NULL, p_request jsonb DEFAULT NULL,
  p_revision bigint DEFAULT NULL, p_plan jsonb DEFAULT NULL,
  p_horizon date DEFAULT NULL, p_baseline text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  v budget_forecast_private.plans%ROWTYPE;
  r budget_forecast_private.receipts%ROWTYPE;
  output jsonb;
BEGIN
  IF p_house IS NULL OR p_action IS NULL OR p_action NOT IN ('read','receipt','draft','apply') THEN
    RETURN jsonb_build_object('error','invalid_payload');
  END IF;
  IF p_action='read' THEN
    SELECT * INTO v FROM budget_forecast_private.plans WHERE household_id=p_house;
    RETURN jsonb_build_object('revision',coalesce(v.revision,0),'active',v.active,'draft',v.draft);
  END IF;
  IF p_key IS NULL OR jsonb_typeof(p_request) IS DISTINCT FROM 'object' OR pg_column_size(p_request)>65536 THEN
    RETURN jsonb_build_object('error','invalid_payload');
  END IF;
  IF p_action='receipt' THEN
    SELECT * INTO r FROM budget_forecast_private.receipts WHERE household_id=p_house AND key=p_key;
    IF NOT FOUND THEN RETURN '{}'::jsonb; END IF;
    IF r.request IS DISTINCT FROM p_request THEN RETURN jsonb_build_object('error','request_mismatch'); END IF;
    RETURN jsonb_build_object('record',r.result);
  END IF;
  IF p_revision IS NULL OR p_revision<0 OR p_horizon IS NULL OR p_baseline IS NULL OR length(p_baseline)>4096
    OR (p_plan IS NOT NULL AND (p_action<>'draft' OR jsonb_typeof(p_plan)<>'array')) THEN
    RETURN jsonb_build_object('error','invalid_payload');
  END IF;
  IF p_plan IS NOT NULL AND (jsonb_array_length(p_plan)<>6 OR p_plan->0->>'start' IS DISTINCT FROM p_horizon::text) THEN
    RETURN jsonb_build_object('error','invalid_payload');
  END IF;
  -- Serialize only mutations in one family. READ and unrelated families do not
  -- take this row lock. Revision conflicts are JSON, not retrying SQLSTATE 40001.
  INSERT INTO budget_forecast_private.plans(household_id) VALUES(p_house) ON CONFLICT DO NOTHING;
  SELECT * INTO v FROM budget_forecast_private.plans WHERE household_id=p_house FOR UPDATE;
  SELECT * INTO r FROM budget_forecast_private.receipts WHERE household_id=p_house AND key=p_key;
  IF FOUND THEN
    IF r.request IS DISTINCT FROM p_request THEN RETURN jsonb_build_object('error','request_mismatch'); END IF;
    RETURN jsonb_build_object('replay',r.result);
  END IF;
  IF v.revision<>p_revision THEN RETURN jsonb_build_object('error','revision_conflict'); END IF;
  IF p_action='apply' THEN
    IF v.draft IS NULL THEN RETURN jsonb_build_object('error','draft_missing'); END IF;
    IF v.horizon IS DISTINCT FROM p_horizon OR v.baseline IS DISTINCT FROM p_baseline THEN
      RETURN jsonb_build_object('error','horizon_changed');
    END IF;
    v.active:=v.draft; v.draft:=NULL;
  ELSE
    v.draft:=p_plan;
  END IF;
  UPDATE budget_forecast_private.plans SET revision=v.revision+1, active=v.active, draft=v.draft,
    baseline=CASE WHEN v.draft IS NULL THEN NULL ELSE p_baseline END,
    horizon=CASE WHEN v.draft IS NULL THEN NULL ELSE p_horizon END WHERE household_id=p_house;
  output:=jsonb_build_object('revision',v.revision+1,'active',v.active,'draft',v.draft);
  INSERT INTO budget_forecast_private.receipts VALUES(p_house,p_key,p_request,output);
  RETURN output;
END $$;
ALTER FUNCTION public.budget_forecast_store(uuid,text,uuid,jsonb,bigint,jsonb,date,text) OWNER TO budget_forecast_worker;
REVOKE CREATE ON SCHEMA public FROM budget_forecast_worker;
REVOKE ALL ON FUNCTION public.budget_forecast_store(uuid,text,uuid,jsonb,bigint,jsonb,date,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.budget_forecast_store(uuid,text,uuid,jsonb,bigint,jsonb,date,text) TO service_role;
COMMIT;
