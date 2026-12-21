-- Requires the cutover and funding components; test on an isolated database first.
BEGIN;
SET LOCAL lock_timeout='4s';
CREATE TABLE budget_pots_private.contribution_totals (
  household_id uuid NOT NULL REFERENCES budget_pots_private.cutovers(household_id),
  month_id bigint NOT NULL,
  legacy_saved numeric NOT NULL CHECK (legacy_saved>=0 AND legacy_saved<=1000000000000 AND legacy_saved=round(legacy_saved,2)),
  actual numeric NOT NULL CHECK (actual>=0 AND legacy_saved+actual<=1000000000000 AND actual=round(actual,2)),
  PRIMARY KEY(household_id,month_id),
  FOREIGN KEY(household_id,month_id) REFERENCES public.months(household_id,id)
);
CREATE TABLE budget_pots_private.contributions (
  household_id uuid NOT NULL,
  id uuid NOT NULL,
  month_id bigint NOT NULL,
  pot_id integer NOT NULL,
  amount numeric NOT NULL CHECK (amount>0 AND amount<=1000000000000 AND amount=round(amount,2)),
  PRIMARY KEY(household_id,id),
  FOREIGN KEY(household_id,month_id) REFERENCES budget_pots_private.contribution_totals(household_id,month_id),
  FOREIGN KEY(household_id,pot_id) REFERENCES budget_pots_private.goals(household_id,id)
);
CREATE INDEX pot_contributions_month ON budget_pots_private.contributions(household_id,month_id);
CREATE INDEX pot_contributions_goal ON budget_pots_private.contributions(household_id,pot_id);
CREATE TABLE budget_pots_private.contribution_requests (
  household_id uuid NOT NULL REFERENCES budget_pots_private.cutovers(household_id),
  id uuid NOT NULL,request jsonb NOT NULL,result jsonb NOT NULL,
  PRIMARY KEY(household_id,id)
);
ALTER TABLE budget_pots_private.contribution_totals ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_pots_private.contributions ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_pots_private.contribution_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON budget_pots_private.contribution_totals,budget_pots_private.contributions,budget_pots_private.contribution_requests
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON budget_pots_private.contribution_totals TO budget_pots_worker;
GRANT SELECT, INSERT, DELETE ON budget_pots_private.contributions TO budget_pots_worker;
GRANT SELECT, INSERT ON budget_pots_private.contribution_requests TO budget_pots_worker;
GRANT UPDATE (saved) ON public.months TO budget_pots_worker;
CREATE POLICY worker_contribution_totals ON budget_pots_private.contribution_totals TO budget_pots_worker USING (true) WITH CHECK(true);
CREATE POLICY worker_contributions ON budget_pots_private.contributions TO budget_pots_worker USING (true) WITH CHECK(true);
CREATE POLICY worker_contribution_requests ON budget_pots_private.contribution_requests TO budget_pots_worker USING (true) WITH CHECK(true);
GRANT CREATE ON SCHEMA budget_pots_private TO budget_pots_worker;

CREATE FUNCTION budget_pots_private.guard_legacy_month_savings() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE v_house uuid; v_certified numeric; v_cutoff date;
BEGIN
  IF TG_OP='UPDATE' AND NEW.saved IS NOT DISTINCT FROM OLD.saved
    AND NEW.savings_opening_balance IS NOT DISTINCT FROM OLD.savings_opening_balance
    AND (NEW.household_id,NEW.id,NEW.year,NEW.month,NEW.half) IS NOT DISTINCT FROM
        (OLD.household_id,OLD.id,OLD.year,OLD.month,OLD.half) THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' THEN v_house:=NEW.household_id; ELSE v_house:=OLD.household_id; END IF;
  SELECT c.cutoff INTO v_cutoff FROM budget_pots_private.cutovers c WHERE c.household_id=v_house;
  IF TG_OP='UPDATE' AND v_cutoff IS NULL AND NEW.household_id IS DISTINCT FROM OLD.household_id THEN
    SELECT c.cutoff INTO v_cutoff FROM budget_pots_private.cutovers c WHERE c.household_id=NEW.household_id;
  END IF;
  IF v_cutoff IS NULL THEN
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.saved<>0 OR NEW.savings_opening_balance IS NOT NULL THEN
      RAISE EXCEPTION 'pots_legacy_savings_locked' USING ERRCODE='PT409';
    END IF;
    RETURN NEW;
  END IF;
  SELECT x.legacy_saved+x.actual INTO v_certified FROM budget_pots_private.contribution_totals x
    WHERE x.household_id=v_house AND x.month_id=OLD.id;
  IF TG_OP='DELETE' THEN
    IF v_certified IS NOT NULL OR OLD.saved<>0 OR OLD.savings_opening_balance IS NOT NULL THEN
      RAISE EXCEPTION 'month_has_savings_history' USING ERRCODE='PT409';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.savings_opening_balance IS DISTINCT FROM OLD.savings_opening_balance
    OR (NEW.household_id,NEW.id,NEW.year,NEW.month,NEW.half) IS DISTINCT FROM
       (OLD.household_id,OLD.id,OLD.year,OLD.month,OLD.half)
    OR v_certified IS NULL OR NEW.saved IS DISTINCT FROM v_certified THEN
    RAISE EXCEPTION 'pots_legacy_savings_locked' USING ERRCODE='PT409';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER budget_guard_month_savings
BEFORE INSERT OR DELETE OR UPDATE OF saved,savings_opening_balance,household_id,id,year,month,half ON public.months
FOR EACH ROW EXECUTE FUNCTION budget_pots_private.guard_legacy_month_savings();

CREATE FUNCTION budget_pots_private.contribution_summary(p_house uuid,p_month bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN NOT EXISTS (SELECT FROM public.months m WHERE m.household_id=p_house AND m.id=p_month)
    THEN jsonb_build_object('error','not_found')
    ELSE (SELECT jsonb_build_object('actual',coalesce(sum(c.amount),0),
      'contributions',coalesce(jsonb_agg(jsonb_build_object('id',c.id,'pot_id',c.pot_id,'amount',c.amount) ORDER BY c.id),'[]'::jsonb))
      FROM budget_pots_private.contributions c WHERE c.household_id=p_house AND c.month_id=p_month) END
$$;

CREATE FUNCTION budget_pots_private.contribution_write(
  p_house uuid,p_month bigint,p_month_revision bigint,p_request uuid,p_action text,
  p_pot integer,p_amount numeric,p_contribution uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  prior budget_pots_private.contribution_requests%ROWTYPE;
  v_row budget_pots_private.contributions%ROWTYPE;
  v_book budget_pots_private.contribution_totals%ROWTYPE;
  v_request jsonb; v_result jsonb;
  v_cutoff date; v_period date; v_saved numeric; v_revision bigint; v_balance numeric;
BEGIN
  IF p_house IS NULL OR p_month IS NULL OR p_request IS NULL
    OR p_month_revision IS NULL OR p_month_revision<=0 OR p_action IS NULL OR p_action NOT IN ('record','reverse')
    OR (p_action='record' AND (p_contribution IS NOT NULL OR p_pot IS NULL OR p_pot<=0
      OR p_amount IS NULL OR NOT (p_amount>0 AND p_amount<=1000000000000 AND p_amount=round(p_amount,2))))
    OR (p_action='reverse' AND (p_pot IS NOT NULL OR p_amount IS NOT NULL OR p_contribution IS NULL)) THEN
    RETURN jsonb_build_object('error','invalid_payload');
  END IF;
  v_request:=jsonb_build_object('month',p_month,'revision',p_month_revision,'action',p_action,
    'pot',p_pot,'amount',p_amount,'contribution',p_contribution);
  PERFORM h.id FROM public.households h WHERE h.id=p_house FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
  SELECT * INTO prior FROM budget_pots_private.contribution_requests r WHERE r.household_id=p_house AND r.id=p_request;
  IF FOUND THEN
    IF prior.request IS DISTINCT FROM v_request THEN RETURN jsonb_build_object('error','request_mismatch'); END IF;
    RETURN prior.result;
  END IF;
  SELECT make_date(m.year,m.month,CASE WHEN m.half=1 THEN 10 ELSE 25 END),m.saved,m.revision
    INTO v_period,v_saved,v_revision FROM public.months m
    WHERE m.household_id=p_house AND m.id=p_month FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
  IF v_revision<>p_month_revision THEN RETURN jsonb_build_object('error','revision_conflict'); END IF;
  SELECT c.cutoff INTO v_cutoff FROM budget_pots_private.cutovers c WHERE c.household_id=p_house;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','pots_not_initialized'); END IF;
  IF v_period<v_cutoff THEN RETURN jsonb_build_object('error','before_pots_cutover'); END IF;
  IF v_period>(statement_timestamp() AT TIME ZONE 'Europe/Kaliningrad')::date THEN
    RETURN jsonb_build_object('error','future_sprint');
  END IF;
  SELECT * INTO v_book FROM budget_pots_private.contribution_totals x
    WHERE x.household_id=p_house AND x.month_id=p_month;
  IF FOUND AND v_saved IS DISTINCT FROM v_book.legacy_saved+v_book.actual THEN
    RETURN jsonb_build_object('error','savings_out_of_sync');
  END IF;
  IF p_action='record' THEN
    IF v_saved+p_amount>1000000000000 THEN RETURN jsonb_build_object('error','invalid_amount'); END IF;
    UPDATE budget_pots_private.goals SET balance=balance+p_amount
      WHERE household_id=p_house AND id=p_pot RETURNING balance INTO v_balance;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
    INSERT INTO budget_pots_private.contribution_totals AS totals(household_id,month_id,legacy_saved,actual)
      VALUES(p_house,p_month,v_saved,p_amount)
      ON CONFLICT(household_id,month_id) DO UPDATE SET actual=totals.actual+excluded.actual RETURNING * INTO v_book;
    INSERT INTO budget_pots_private.contributions(household_id,id,month_id,pot_id,amount)
      VALUES(p_house,p_request,p_month,p_pot,p_amount) RETURNING * INTO v_row;
  ELSE
    SELECT * INTO v_row FROM budget_pots_private.contributions c WHERE c.household_id=p_house
      AND c.month_id=p_month AND c.id=p_contribution;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
    UPDATE budget_pots_private.goals SET balance=balance-v_row.amount
      WHERE household_id=p_house AND id=v_row.pot_id AND balance>=v_row.amount RETURNING balance INTO v_balance;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','insufficient_pot_balance'); END IF;
    DELETE FROM budget_pots_private.contributions c WHERE c.household_id=p_house AND c.id=p_contribution;
    UPDATE budget_pots_private.contribution_totals x SET actual=x.actual-v_row.amount
      WHERE x.household_id=p_house AND x.month_id=p_month RETURNING * INTO v_book;
  END IF;
  UPDATE public.months SET saved=v_book.legacy_saved+v_book.actual,revision=revision+1
    WHERE id=p_month AND household_id=p_house RETURNING saved,revision INTO v_saved,v_revision;
  IF v_book.actual=0 THEN
    DELETE FROM budget_pots_private.contribution_totals x WHERE x.household_id=p_house AND x.month_id=p_month;
  END IF;
  v_result:=jsonb_build_object('contribution_id',v_row.id,'pot_id',v_row.pot_id,'amount',v_row.amount,
    'reversed',p_action='reverse','month_revision',v_revision,'saved',v_saved,'pot_balance',v_balance);
  INSERT INTO budget_pots_private.contribution_requests VALUES(p_house,p_request,v_request,v_result);
  RETURN v_result;
END $$;

CREATE FUNCTION budget_pots_private.member_contribution_summary(p_house uuid,p_month bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NOT public.budget_is_member(p_house) THEN RETURN jsonb_build_object('error','not_member'); END IF;
  RETURN budget_pots_private.contribution_summary(p_house,p_month);
END $$;
CREATE FUNCTION budget_pots_private.member_contribution_write(
  p_house uuid,p_month bigint,p_month_revision bigint,p_request uuid,p_action text,
  p_pot integer,p_amount numeric,p_contribution uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NOT public.budget_is_member(p_house) THEN RETURN jsonb_build_object('error','not_member'); END IF;
  PERFORM h.id FROM public.households h WHERE h.id=p_house FOR UPDATE;
  IF NOT FOUND OR NOT public.budget_is_member(p_house) THEN RETURN jsonb_build_object('error','not_member'); END IF;
  RETURN budget_pots_private.contribution_write(p_house,p_month,p_month_revision,p_request,p_action,p_pot,p_amount,p_contribution);
END $$;
ALTER FUNCTION budget_pots_private.guard_legacy_month_savings() OWNER TO budget_pots_worker;
ALTER FUNCTION budget_pots_private.contribution_summary(uuid,bigint) OWNER TO budget_pots_worker;
ALTER FUNCTION budget_pots_private.contribution_write(uuid,bigint,bigint,uuid,text,integer,numeric,uuid) OWNER TO budget_pots_worker;
ALTER FUNCTION budget_pots_private.member_contribution_summary(uuid,bigint) OWNER TO budget_pots_worker;
ALTER FUNCTION budget_pots_private.member_contribution_write(uuid,bigint,bigint,uuid,text,integer,numeric,uuid) OWNER TO budget_pots_worker;
REVOKE CREATE ON SCHEMA budget_pots_private FROM budget_pots_worker;
REVOKE ALL ON FUNCTION budget_pots_private.guard_legacy_month_savings(),budget_pots_private.contribution_summary(uuid,bigint),
  budget_pots_private.contribution_write(uuid,bigint,bigint,uuid,text,integer,numeric,uuid),
  budget_pots_private.member_contribution_summary(uuid,bigint),
  budget_pots_private.member_contribution_write(uuid,bigint,bigint,uuid,text,integer,numeric,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION budget_pots_private.member_contribution_summary(uuid,bigint),
  budget_pots_private.member_contribution_write(uuid,bigint,bigint,uuid,text,integer,numeric,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION budget_pots_private.contribution_summary(uuid,bigint),
  budget_pots_private.contribution_write(uuid,bigint,bigint,uuid,text,integer,numeric,uuid) TO service_role;

CREATE FUNCTION public.budget_pots_contribution_summary(p_house uuid,p_month bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog
AS $$ SELECT budget_pots_private.member_contribution_summary(p_house,p_month) $$;
CREATE FUNCTION public.budget_pots_contribution_summary_server(p_house uuid,p_month bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog
AS $$ SELECT budget_pots_private.contribution_summary(p_house,p_month) $$;
CREATE FUNCTION public.budget_pots_contribution_write(
  p_house uuid,p_month bigint,p_month_revision bigint,p_request uuid,p_action text,
  p_pot integer DEFAULT NULL,p_amount numeric DEFAULT NULL,p_contribution uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = pg_catalog
AS $$ SELECT budget_pots_private.member_contribution_write(p_house,p_month,p_month_revision,p_request,p_action,p_pot,p_amount,p_contribution) $$;
CREATE FUNCTION public.budget_pots_contribution_write_server(
  p_house uuid,p_month bigint,p_month_revision bigint,p_request uuid,p_action text,
  p_pot integer DEFAULT NULL,p_amount numeric DEFAULT NULL,p_contribution uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = pg_catalog
AS $$ SELECT budget_pots_private.contribution_write(p_house,p_month,p_month_revision,p_request,p_action,p_pot,p_amount,p_contribution) $$;
REVOKE ALL ON FUNCTION public.budget_pots_contribution_summary(uuid,bigint),
  public.budget_pots_contribution_write(uuid,bigint,bigint,uuid,text,integer,numeric,uuid),
  public.budget_pots_contribution_summary_server(uuid,bigint),
  public.budget_pots_contribution_write_server(uuid,bigint,bigint,uuid,text,integer,numeric,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.budget_pots_contribution_summary(uuid,bigint),
  public.budget_pots_contribution_write(uuid,bigint,bigint,uuid,text,integer,numeric,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.budget_pots_contribution_summary_server(uuid,bigint),
  public.budget_pots_contribution_write_server(uuid,bigint,bigint,uuid,text,integer,numeric,uuid) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
