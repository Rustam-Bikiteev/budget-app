-- Apply after api/pots/install.sql, initially only in an isolated database.
BEGIN;
SET LOCAL lock_timeout='4s';
CREATE TABLE budget_pots_private.fundings (
  household_id uuid NOT NULL,
  id uuid NOT NULL,
  month_id bigint NOT NULL,
  entry_id bigint NOT NULL REFERENCES public.entries(id),
  pot_id integer NOT NULL,
  amount numeric NOT NULL CHECK (amount>0 AND amount<=1000000000000 AND amount=round(amount,2)),
  PRIMARY KEY(household_id,id),
  FOREIGN KEY(household_id,pot_id) REFERENCES budget_pots_private.goals(household_id,id),
  FOREIGN KEY(household_id,month_id) REFERENCES public.months(household_id,id)
);
CREATE INDEX pot_fundings_entry ON budget_pots_private.fundings(entry_id);
CREATE INDEX pot_fundings_month ON budget_pots_private.fundings(household_id,month_id);
CREATE INDEX pot_fundings_goal ON budget_pots_private.fundings(household_id,pot_id);
CREATE TABLE budget_pots_private.funding_requests (
  household_id uuid NOT NULL REFERENCES budget_pots_private.cutovers(household_id),
  id uuid NOT NULL,
  request jsonb NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (household_id,id)
);
ALTER TABLE budget_pots_private.fundings ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_pots_private.funding_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON budget_pots_private.fundings,budget_pots_private.funding_requests
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, DELETE ON budget_pots_private.fundings TO budget_pots_worker;
GRANT SELECT, INSERT ON budget_pots_private.funding_requests TO budget_pots_worker;
GRANT UPDATE (balance) ON budget_pots_private.goals TO budget_pots_worker;
CREATE POLICY worker_funding ON budget_pots_private.fundings TO budget_pots_worker USING (true) WITH CHECK(true);
CREATE POLICY worker_funding_requests ON budget_pots_private.funding_requests TO budget_pots_worker USING (true) WITH CHECK(true);
CREATE POLICY worker_goals_update ON budget_pots_private.goals FOR UPDATE TO budget_pots_worker USING (true) WITH CHECK(true);
GRANT SELECT (id,revision), UPDATE (revision) ON public.months TO budget_pots_worker;
GRANT SELECT (id,household_id,month_id,actual,type,revision), UPDATE (revision) ON public.entries TO budget_pots_worker;
CREATE POLICY budget_pots_update_month_revision ON public.months FOR UPDATE TO budget_pots_worker USING (true) WITH CHECK (true);
CREATE POLICY budget_pots_read_entry ON public.entries FOR SELECT TO budget_pots_worker USING (true);
CREATE POLICY budget_pots_update_entry_revision ON public.entries FOR UPDATE TO budget_pots_worker USING (true) WITH CHECK (true);
GRANT EXECUTE ON FUNCTION public.budget_is_member(uuid) TO budget_pots_worker;
GRANT CREATE ON SCHEMA budget_pots_private TO budget_pots_worker;

-- Run inside old and new writers' transactions, regardless of API/UI source.
-- Normal edits with no linked funding use one index lookup and return.
CREATE FUNCTION budget_pots_private.protect_funded_entry() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE funded numeric;
BEGIN
  SELECT sum(f.amount) INTO funded FROM budget_pots_private.fundings f WHERE f.entry_id=OLD.id;
  IF funded IS NOT NULL AND (
    TG_OP='DELETE' OR NEW.actual<funded OR NEW.type IS DISTINCT FROM OLD.type
    OR NEW.month_id IS DISTINCT FROM OLD.month_id OR NEW.household_id IS DISTINCT FROM OLD.household_id
    OR NEW.id IS DISTINCT FROM OLD.id
  ) THEN
    RAISE EXCEPTION 'entry_has_pot_funding' USING ERRCODE='PT409';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER budget_protect_funded_entry
BEFORE DELETE OR UPDATE OF actual,type,month_id,household_id,id ON public.entries
FOR EACH ROW EXECUTE FUNCTION budget_pots_private.protect_funded_entry();

CREATE FUNCTION budget_pots_private.funding_summary(p_house uuid,p_month bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN NOT EXISTS (SELECT FROM public.months m WHERE m.household_id=p_house AND m.id=p_month)
    THEN jsonb_build_object('error','not_found')
    ELSE (SELECT jsonb_build_object(
      'funding',coalesce(sum(f.amount),0),
      'pots',budget_pots_private.goals_for(p_house),
      'fundings',coalesce(jsonb_agg(jsonb_build_object('id',f.id,'entry_id',f.entry_id,
        'pot_id',f.pot_id,'amount',f.amount) ORDER BY f.entry_id,f.id),'[]'::jsonb)
    ) FROM budget_pots_private.fundings f WHERE f.household_id=p_house AND f.month_id=p_month) END
$$;

CREATE FUNCTION budget_pots_private.funding_write(
  p_house uuid,p_month bigint,p_entry bigint,p_entry_revision bigint,p_request uuid,p_action text,
  p_pot integer,p_amount numeric,p_funding uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  prior budget_pots_private.funding_requests%ROWTYPE;
  v_funding budget_pots_private.fundings%ROWTYPE;
  v_request jsonb; v_result jsonb;
  v_period date; v_cutoff date; v_type text; v_actual numeric;
  v_er bigint; v_mr bigint; v_balance numeric; v_funded numeric;
BEGIN
  IF p_house IS NULL OR p_month IS NULL OR p_entry IS NULL OR p_request IS NULL
    OR p_entry_revision IS NULL OR p_entry_revision<=0 OR p_action IS NULL OR p_action NOT IN ('fund','reverse')
    OR (p_action='fund' AND (p_funding IS NOT NULL OR p_pot IS NULL OR p_pot<=0
      OR p_amount IS NULL OR NOT (p_amount>0 AND p_amount<=1000000000000 AND p_amount=round(p_amount,2))))
    OR (p_action='reverse' AND (p_pot IS NOT NULL OR p_amount IS NOT NULL OR p_funding IS NULL)) THEN
    RETURN jsonb_build_object('error','invalid_payload');
  END IF;
  v_request:=jsonb_build_object('month',p_month,'entry',p_entry,'revision',p_entry_revision,'action',p_action,
    'pot',p_pot,'amount',p_amount,'funding',p_funding);
  -- Match the household lock used by legacy RPCs and the cutover initializer.
  PERFORM h.id FROM public.households h WHERE h.id=p_house FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
  SELECT * INTO prior FROM budget_pots_private.funding_requests r WHERE r.household_id=p_house AND r.id=p_request;
  IF FOUND THEN
    IF prior.request IS DISTINCT FROM v_request THEN RETURN jsonb_build_object('error','request_mismatch'); END IF;
    RETURN prior.result;
  END IF;
  SELECT make_date(m.year,m.month,CASE WHEN m.half=1 THEN 10 ELSE 25 END)
    INTO v_period FROM public.months m WHERE m.household_id=p_house AND m.id=p_month FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
  SELECT c.cutoff INTO v_cutoff FROM budget_pots_private.cutovers c WHERE c.household_id=p_house;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','pots_not_initialized'); END IF;
  IF v_period<v_cutoff THEN RETURN jsonb_build_object('error','before_pots_cutover'); END IF;
  SELECT e.type,e.actual,e.revision INTO v_type,v_actual,v_er FROM public.entries e
    WHERE e.household_id=p_house AND e.month_id=p_month AND e.id=p_entry FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
  IF v_er<>p_entry_revision THEN RETURN jsonb_build_object('error','revision_conflict'); END IF;
  IF v_type<>'planned' THEN RETURN jsonb_build_object('error','not_expense'); END IF;
  IF p_action='fund' THEN
    SELECT g.balance INTO v_balance FROM budget_pots_private.goals g
      WHERE g.household_id=p_house AND g.id=p_pot FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
    SELECT coalesce(sum(f.amount),0) INTO v_funded FROM budget_pots_private.fundings f WHERE f.entry_id=p_entry;
    IF p_amount>v_actual-v_funded THEN RETURN jsonb_build_object('error','exceeds_unfunded_actual'); END IF;
    IF p_amount>v_balance THEN RETURN jsonb_build_object('error','insufficient_pot_balance'); END IF;
    UPDATE budget_pots_private.goals SET balance=balance-p_amount WHERE household_id=p_house AND id=p_pot;
    INSERT INTO budget_pots_private.fundings(household_id,id,month_id,entry_id,pot_id,amount)
      VALUES(p_house,p_request,p_month,p_entry,p_pot,p_amount) RETURNING * INTO v_funding;
  ELSE
    DELETE FROM budget_pots_private.fundings WHERE household_id=p_house AND month_id=p_month AND entry_id=p_entry
      AND id=p_funding RETURNING * INTO v_funding;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
    UPDATE budget_pots_private.goals SET balance=balance+v_funding.amount
      WHERE household_id=p_house AND id=v_funding.pot_id;
  END IF;
  -- Invalidate old edits and the forecast baseline; keep actuals/income untouched.
  UPDATE public.entries SET revision=revision+1 WHERE id=p_entry AND household_id=p_house RETURNING revision INTO v_er;
  UPDATE public.months SET revision=revision+1 WHERE id=p_month AND household_id=p_house RETURNING revision INTO v_mr;
  v_result:=jsonb_build_object('funding_id',v_funding.id,'entry_id',p_entry,'pot_id',v_funding.pot_id,
    'amount',v_funding.amount,'reversed',p_action='reverse','entry_revision',v_er,'month_revision',v_mr);
  INSERT INTO budget_pots_private.funding_requests VALUES(p_house,p_request,v_request,v_result);
  RETURN v_result;
END $$;

CREATE FUNCTION budget_pots_private.member_funding_summary(p_house uuid,p_month bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NOT public.budget_is_member(p_house) THEN RETURN jsonb_build_object('error','not_member'); END IF;
  RETURN budget_pots_private.funding_summary(p_house,p_month);
END $$;
CREATE FUNCTION budget_pots_private.member_funding_write(
  p_house uuid,p_month bigint,p_entry bigint,p_entry_revision bigint,p_request uuid,p_action text,
  p_pot integer,p_amount numeric,p_funding uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  -- Refuse unknown families before locking, then verify permission again
  -- under the household lock even on an idempotent repeat.
  IF NOT public.budget_is_member(p_house) THEN RETURN jsonb_build_object('error','not_member'); END IF;
  PERFORM h.id FROM public.households h WHERE h.id=p_house FOR UPDATE;
  IF NOT FOUND OR NOT public.budget_is_member(p_house) THEN RETURN jsonb_build_object('error','not_member'); END IF;
  RETURN budget_pots_private.funding_write(p_house,p_month,p_entry,p_entry_revision,p_request,p_action,p_pot,p_amount,p_funding);
END $$;
ALTER FUNCTION budget_pots_private.protect_funded_entry() OWNER TO budget_pots_worker;
ALTER FUNCTION budget_pots_private.funding_summary(uuid,bigint) OWNER TO budget_pots_worker;
ALTER FUNCTION budget_pots_private.funding_write(uuid,bigint,bigint,bigint,uuid,text,integer,numeric,uuid) OWNER TO budget_pots_worker;
ALTER FUNCTION budget_pots_private.member_funding_summary(uuid,bigint) OWNER TO budget_pots_worker;
ALTER FUNCTION budget_pots_private.member_funding_write(uuid,bigint,bigint,bigint,uuid,text,integer,numeric,uuid) OWNER TO budget_pots_worker;
REVOKE CREATE ON SCHEMA budget_pots_private FROM budget_pots_worker;
REVOKE ALL ON FUNCTION budget_pots_private.protect_funded_entry(),budget_pots_private.funding_summary(uuid,bigint),
  budget_pots_private.funding_write(uuid,bigint,bigint,bigint,uuid,text,integer,numeric,uuid),
  budget_pots_private.member_funding_summary(uuid,bigint),
  budget_pots_private.member_funding_write(uuid,bigint,bigint,bigint,uuid,text,integer,numeric,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA budget_pots_private TO authenticated;
GRANT EXECUTE ON FUNCTION budget_pots_private.member_funding_summary(uuid,bigint),
  budget_pots_private.member_funding_write(uuid,bigint,bigint,bigint,uuid,text,integer,numeric,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION budget_pots_private.funding_summary(uuid,bigint),
  budget_pots_private.funding_write(uuid,bigint,bigint,bigint,uuid,text,integer,numeric,uuid) TO service_role;

CREATE FUNCTION public.budget_pots_funding_summary(p_house uuid,p_month bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog
AS $$ SELECT budget_pots_private.member_funding_summary(p_house,p_month) $$;
CREATE FUNCTION public.budget_pots_funding_summary_server(p_house uuid,p_month bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog
AS $$ SELECT budget_pots_private.funding_summary(p_house,p_month) $$;
CREATE FUNCTION public.budget_pots_funding_write(
  p_house uuid,p_month bigint,p_entry bigint,p_entry_revision bigint,p_request uuid,p_action text,
  p_pot integer DEFAULT NULL,p_amount numeric DEFAULT NULL,p_funding uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = pg_catalog
AS $$ SELECT budget_pots_private.member_funding_write(p_house,p_month,p_entry,p_entry_revision,p_request,p_action,p_pot,p_amount,p_funding) $$;
CREATE FUNCTION public.budget_pots_funding_write_server(
  p_house uuid,p_month bigint,p_entry bigint,p_entry_revision bigint,p_request uuid,p_action text,
  p_pot integer DEFAULT NULL,p_amount numeric DEFAULT NULL,p_funding uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = pg_catalog
AS $$ SELECT budget_pots_private.funding_write(p_house,p_month,p_entry,p_entry_revision,p_request,p_action,p_pot,p_amount,p_funding) $$;
REVOKE ALL ON FUNCTION public.budget_pots_funding_summary(uuid,bigint),
  public.budget_pots_funding_write(uuid,bigint,bigint,bigint,uuid,text,integer,numeric,uuid),
  public.budget_pots_funding_summary_server(uuid,bigint),
  public.budget_pots_funding_write_server(uuid,bigint,bigint,bigint,uuid,text,integer,numeric,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.budget_pots_funding_summary(uuid,bigint),
  public.budget_pots_funding_write(uuid,bigint,bigint,bigint,uuid,text,integer,numeric,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.budget_pots_funding_summary_server(uuid,bigint),
  public.budget_pots_funding_write_server(uuid,bigint,bigint,bigint,uuid,text,integer,numeric,uuid) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
