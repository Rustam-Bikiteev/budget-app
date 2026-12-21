-- Optional operator cutover for a single explicitly confirmed future plan
-- saved as legacy fact. Requires install.sql, funding.sql and contributions.sql.
BEGIN;
SET LOCAL lock_timeout='4s';
CREATE TABLE budget_pots_private.legacy_reserves (
  household_id uuid PRIMARY KEY,
  month_id bigint NOT NULL,
  cutoff date NOT NULL,
  expected_opening numeric NOT NULL,
  amount numeric NOT NULL CHECK (amount>0 AND amount<=1000000000000 AND amount=round(amount,2)),
  expected_revision bigint NOT NULL CHECK (expected_revision>0),
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  FOREIGN KEY(household_id) REFERENCES budget_pots_private.cutovers(household_id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY(household_id,month_id) REFERENCES public.months(household_id,id)
);
ALTER TABLE budget_pots_private.legacy_reserves ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON budget_pots_private.legacy_reserves FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE(result) ON budget_pots_private.legacy_reserves TO budget_pots_worker;
CREATE POLICY worker_legacy_reserve ON budget_pots_private.legacy_reserves TO budget_pots_worker USING (true) WITH CHECK(true);
GRANT CREATE ON SCHEMA budget_pots_private TO budget_pots_worker;

CREATE FUNCTION budget_pots_private.legacy_reserve(p_house uuid,p_month bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT CASE WHEN NOT EXISTS (SELECT FROM public.months m WHERE m.household_id=p_house AND m.id=p_month)
    THEN jsonb_build_object('error','not_found')
    ELSE jsonb_build_object('amount',coalesce((
      SELECT r.amount FROM budget_pots_private.legacy_reserves r WHERE r.household_id=p_house AND r.month_id=p_month
    ),0)) END
$$;

CREATE FUNCTION budget_pots_private.member_legacy_reserve(p_house uuid,p_month bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT public.budget_is_member(p_house) THEN RETURN jsonb_build_object('error','not_member'); END IF;
  RETURN budget_pots_private.legacy_reserve(p_house,p_month);
END $$;

CREATE FUNCTION budget_pots_private.init_with_legacy_plan(
  p_house uuid,p_cutover date,p_expected_opening numeric,p_month bigint,p_amount numeric,p_expected_revision bigint
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  v_old budget_pots_private.legacy_reserves%ROWTYPE;
  v_today date := (statement_timestamp() AT TIME ZONE 'Europe/Kaliningrad')::date;
  v_month date; v_saved numeric; v_correction numeric; v_revision bigint; v_init jsonb; v_result jsonb;
BEGIN
  IF p_house IS NULL OR p_cutover IS NULL OR NOT isfinite(p_cutover)
    OR extract(year FROM p_cutover) NOT BETWEEN 1900 AND 9999
    OR extract(day FROM p_cutover) NOT IN (10,25) OR p_cutover>v_today
    OR p_expected_opening IS NULL
    OR NOT (p_expected_opening>=0 AND p_expected_opening<'Infinity'::numeric AND p_expected_opening=round(p_expected_opening,2))
    OR p_month IS NULL OR p_amount IS NULL
    OR NOT (p_amount>0 AND p_amount<=1000000000000 AND p_amount=round(p_amount,2))
    OR p_expected_revision IS NULL OR p_expected_revision<=0 THEN
    RETURN jsonb_build_object('error','invalid_payload');
  END IF;
  -- Same serialization boundary as legacy budget_mutate, cutover and pot movements.
  PERFORM h.id FROM public.households h WHERE h.id=p_house FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
  SELECT * INTO v_old FROM budget_pots_private.legacy_reserves r WHERE r.household_id=p_house;
  IF FOUND THEN
    IF (v_old.month_id,v_old.cutoff,v_old.expected_opening,v_old.amount,v_old.expected_revision)
      IS DISTINCT FROM (p_month,p_cutover,p_expected_opening,p_amount,p_expected_revision) THEN
      RETURN jsonb_build_object('error','cutover_request_mismatch');
    END IF;
    RETURN v_old.result;
  END IF;
  IF EXISTS (SELECT FROM budget_pots_private.cutovers c WHERE c.household_id=p_house) THEN
    RETURN jsonb_build_object('error','cutover_already_initialized');
  END IF;

  SELECT make_date(m.year,m.month,CASE WHEN m.half=1 THEN 10 ELSE 25 END),m.saved,m.savings_opening_balance,m.revision
    INTO v_month,v_saved,v_correction,v_revision
    FROM public.months m WHERE m.household_id=p_house AND m.id=p_month FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
  IF v_month<=v_today THEN RETURN jsonb_build_object('error','not_future_sprint'); END IF;
  IF v_revision<>p_expected_revision THEN RETURN jsonb_build_object('error','revision_conflict'); END IF;
  IF v_saved<>p_amount OR v_correction IS NOT NULL THEN RETURN jsonb_build_object('error','legacy_plan_mismatch'); END IF;
  IF EXISTS (SELECT FROM public.months m WHERE m.household_id=p_house AND m.id<>p_month
    AND (m.saved<>0 OR m.savings_opening_balance IS NOT NULL)
    AND (m.year,m.month,m.half)>(
      extract(year FROM p_cutover)::integer,extract(month FROM p_cutover)::integer,
      CASE WHEN extract(day FROM p_cutover)=10 THEN 1 ELSE 2 END
    )) THEN RETURN jsonb_build_object('error','other_legacy_savings_after_cutover'); END IF;

  BEGIN
    INSERT INTO budget_pots_private.legacy_reserves(household_id,month_id,cutoff,expected_opening,amount,expected_revision)
      VALUES(p_house,p_month,p_cutover,p_expected_opening,p_amount,p_expected_revision);
    UPDATE public.months SET saved=0,revision=revision+1
      WHERE household_id=p_house AND id=p_month RETURNING revision INTO v_revision;
    v_init:=budget_pots_private.init(p_house,p_cutover);
    IF v_init?'error' THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE=v_init->>'error'; END IF;
    IF (v_init->'goals'->0->>'balance')::numeric IS DISTINCT FROM p_expected_opening THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='legacy_opening_mismatch';
    END IF;
    v_result:=v_init||jsonb_build_object('legacy_plan',jsonb_build_object(
      'month_id',p_month,'amount',p_amount,'month_revision',v_revision));
    UPDATE budget_pots_private.legacy_reserves SET result=v_result WHERE household_id=p_house;
  EXCEPTION WHEN SQLSTATE 'PT409' THEN
    -- Roll back plan, amount, revision, cutover and goal before exposing an error.
    RETURN jsonb_build_object('error',SQLERRM);
  END;
  RETURN v_result;
END $$;

ALTER FUNCTION budget_pots_private.legacy_reserve(uuid,bigint) OWNER TO budget_pots_worker;
ALTER FUNCTION budget_pots_private.member_legacy_reserve(uuid,bigint) OWNER TO budget_pots_worker;
ALTER FUNCTION budget_pots_private.init_with_legacy_plan(uuid,date,numeric,bigint,numeric,bigint) OWNER TO budget_pots_worker;
REVOKE CREATE ON SCHEMA budget_pots_private FROM budget_pots_worker;
REVOKE ALL ON FUNCTION budget_pots_private.legacy_reserve(uuid,bigint),budget_pots_private.member_legacy_reserve(uuid,bigint),
  budget_pots_private.init_with_legacy_plan(uuid,date,numeric,bigint,numeric,bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION budget_pots_private.legacy_reserve(uuid,bigint) TO service_role;
GRANT EXECUTE ON FUNCTION budget_pots_private.member_legacy_reserve(uuid,bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION budget_pots_private.init_with_legacy_plan(uuid,date,numeric,bigint,numeric,bigint) TO postgres;

CREATE FUNCTION public.budget_pots_legacy_reserve(p_house uuid,p_month bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog
AS $$ SELECT budget_pots_private.member_legacy_reserve(p_house,p_month) $$;
CREATE FUNCTION public.budget_pots_legacy_reserve_server(p_house uuid,p_month bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog
AS $$ SELECT budget_pots_private.legacy_reserve(p_house,p_month) $$;
CREATE FUNCTION public.budget_pots_init_with_legacy_plan(
  p_house uuid,p_cutover date,p_expected_opening numeric,p_month bigint,p_amount numeric,p_expected_revision bigint
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog
AS $$ SELECT budget_pots_private.init_with_legacy_plan(p_house,p_cutover,p_expected_opening,p_month,p_amount,p_expected_revision) $$;
REVOKE ALL ON FUNCTION public.budget_pots_legacy_reserve(uuid,bigint),public.budget_pots_legacy_reserve_server(uuid,bigint),
  public.budget_pots_init_with_legacy_plan(uuid,date,numeric,bigint,numeric,bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.budget_pots_legacy_reserve(uuid,bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.budget_pots_legacy_reserve_server(uuid,bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.budget_pots_init_with_legacy_plan(uuid,date,numeric,bigint,numeric,bigint) TO postgres;
NOTIFY pgrst,'reload schema';
COMMIT;
