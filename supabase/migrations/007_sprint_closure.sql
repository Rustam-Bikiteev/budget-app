BEGIN;
SET LOCAL lock_timeout='4s';
-- Internal movement is not salary and is never a second expense.
ALTER TABLE public.months
  ADD COLUMN carry_in numeric CHECK (carry_in BETWEEN 0 AND 1000000000000 AND carry_in=round(carry_in,2)),
  ADD COLUMN carry_out numeric CHECK (carry_out BETWEEN 0 AND 1000000000000 AND carry_out=round(carry_out,2)),
  ADD COLUMN closed_at timestamptz,
  ADD COLUMN closed_revision bigint CHECK(closed_revision>0);
GRANT SELECT(carry_in,carry_out,closed_at,closed_revision) ON public.months TO budget_dot_snapshot_role;

-- Preserve transferred cash even if somebody tries to delete a historical sprint.
CREATE FUNCTION budget_private.guard_closed_month() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF OLD.closed_at IS NOT NULL OR coalesce(OLD.carry_in,0)>0 OR coalesce(OLD.carry_out,0)>0 THEN
    RAISE EXCEPTION 'month_has_closure_history' USING ERRCODE='PT409';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER budget_guard_closed_month BEFORE DELETE ON public.months
  FOR EACH ROW EXECUTE FUNCTION budget_private.guard_closed_month();
REVOKE ALL ON FUNCTION budget_private.guard_closed_month() FROM PUBLIC,anon,authenticated,service_role;

-- Existing forecast target is the fallback until a member explicitly sets a sprint plan.
CREATE FUNCTION budget_private.close_targets(p_house uuid,p_month bigint,p_start date) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT coalesce(
    (SELECT targets FROM budget_pots_private.sprint_plans WHERE household_id=p_house AND month_id=p_month),
    (SELECT pot_targets FROM budget_forecast_private.sprints WHERE household_id=p_house AND period_start=p_start),
    '[]'::jsonb);
$$;
REVOKE ALL ON FUNCTION budget_private.close_targets(uuid,bigint,date) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.budget_close_sprint(p_house uuid,p_request uuid,p_data jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  prev public.months%ROWTYPE; next_month public.months%ROWTYPE; item public.entries%ROWTYPE;
  old budget_private.requests%ROWTYPE; res jsonb; choice jsonb; line jsonb;
  today date:=(statement_timestamp() AT TIME ZONE 'Europe/Kaliningrad')::date;
  month_start date:=date_trunc('month',today)::date;
  current_start date:=CASE WHEN extract(day FROM today)<10 THEN (month_start-interval '1 month')::date+24
    WHEN extract(day FROM today)<25 THEN month_start+9 ELSE month_start+24 END;
  previous_start date:=CASE WHEN extract(day FROM current_start)=10 THEN (date_trunc('month',current_start)-interval '1 month')::date+24
    ELSE date_trunc('month',current_start)::date+9 END;
  prev_targets jsonb; next_targets jsonb; new_prev jsonb:='[]'; new_next jsonb;
  cutoff date; v_pot_id integer; target numeric; pot_actual numeric; delta numeric; next_actual numeric; next_target numeric;
  remaining numeric; book numeric; missing numeric; destination text;
  payments jsonb; pots jsonb; payment_count int:=0; pot_count int:=0; plan_changed boolean:=false;
BEGIN
  IF p_house IS NULL OR NOT public.budget_is_member(p_house) THEN RAISE EXCEPTION 'not_member' USING ERRCODE='42501'; END IF;
  PERFORM id FROM public.households WHERE id=p_house FOR UPDATE;
  IF NOT FOUND OR NOT public.budget_is_member(p_house) THEN RAISE EXCEPTION 'not_member' USING ERRCODE='42501'; END IF;
  IF p_request IS NULL OR jsonb_typeof(p_data) IS DISTINCT FROM 'object' OR pg_column_size(p_data)>64000
    OR p_data-ARRAY['previous_id','next_id','previous_revision','next_revision','remaining','category','destination','confirmed_transfer','payments','pots']<>'{}'::jsonb
    OR jsonb_typeof(p_data->'remaining') IS DISTINCT FROM 'number'
    OR jsonb_typeof(p_data->'payments') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_data->'pots') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'invalid_payload' USING ERRCODE='22023'; END IF;
  SELECT * INTO old FROM budget_private.requests WHERE household_id=p_house AND user_id=auth.uid() AND request_id=p_request;
  IF FOUND THEN
    IF old.operation IS DISTINCT FROM 'close_sprint' OR old.payload IS DISTINCT FROM p_data THEN RAISE EXCEPTION 'request_mismatch'; END IF;
    RETURN old.result;
  END IF;
  SELECT * INTO prev FROM public.months m WHERE m.household_id=p_house AND m.id=(p_data->>'previous_id')::bigint FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT * INTO next_month FROM public.months m WHERE m.household_id=p_house AND m.id=(p_data->>'next_id')::bigint FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF make_date(prev.year,prev.month,CASE prev.half WHEN 1 THEN 10 ELSE 25 END)<>previous_start
    OR make_date(next_month.year,next_month.month,CASE next_month.half WHEN 1 THEN 10 ELSE 25 END)<>current_start
    THEN RAISE EXCEPTION 'invalid_sprint_closure' USING ERRCODE='22023'; END IF;
  IF prev.revision IS DISTINCT FROM (p_data->>'previous_revision')::bigint
    OR next_month.revision IS DISTINCT FROM (p_data->>'next_revision')::bigint
    THEN RAISE EXCEPTION 'revision_conflict' USING ERRCODE='40001'; END IF;
  IF prev.closed_revision=prev.revision THEN RAISE EXCEPTION 'sprint_already_closed' USING ERRCODE='PT409'; END IF;
  remaining:=(p_data->>'remaining')::numeric; destination:=p_data->>'destination';
  IF remaining<0 OR remaining>1000000000000 OR remaining<>round(remaining,2)
    OR destination IS NULL OR (destination<>'next' AND destination !~ '^pot-[1-9][0-9]{0,9}$')
    OR (remaining>0 AND destination<>'next' AND p_data->'confirmed_transfer' IS DISTINCT FROM 'true'::jsonb)
    THEN RAISE EXCEPTION 'invalid_payload' USING ERRCODE='22023'; END IF;
  payments:=p_data->'payments'; pots:=p_data->'pots';

  -- Resolve only truly outstanding ordinary payments. Preserve paid fact; a
  -- deliberate cancellation or deferral releases the unspent part of the old plan.
  FOR item IN SELECT * FROM public.entries WHERE household_id=p_house AND month_id=prev.id
    AND type='mandatory' AND NOT is_reserve AND planned>actual ORDER BY id FOR UPDATE LOOP
    payment_count:=payment_count+1; delta:=item.planned-item.actual;
    choice:=payments->(item.id::text);
    IF jsonb_typeof(choice) IS DISTINCT FROM 'object' OR choice->'amount' IS DISTINCT FROM to_jsonb(delta)
      OR coalesce(choice->>'action','') NOT IN ('paid','move','covered','cancel') THEN
      RAISE EXCEPTION 'revision_conflict' USING ERRCODE='40001'; END IF;
    IF choice->>'action'='move' THEN
      INSERT INTO public.entries(household_id,month_id,type,category,name,planned)
        VALUES(p_house,next_month.id,'mandatory',item.category,left(CASE WHEN starts_with(item.name,'Перенос · ') THEN item.name ELSE 'Перенос · '||item.name END,500),delta);
    END IF;
    UPDATE public.entries SET planned=CASE WHEN choice->>'action'='paid' THEN planned ELSE actual END,
      actual=CASE WHEN choice->>'action'='paid' THEN planned ELSE actual END,revision=revision+1 WHERE id=item.id;
  END LOOP;
  IF payment_count<>(SELECT count(*) FROM jsonb_object_keys(payments)) THEN RAISE EXCEPTION 'revision_conflict' USING ERRCODE='40001'; END IF;

  SELECT c.cutoff INTO cutoff FROM budget_pots_private.cutovers c WHERE c.household_id=p_house;
  prev_targets:=CASE WHEN cutoff IS NOT NULL AND previous_start>=cutoff THEN budget_private.close_targets(p_house,prev.id,previous_start) ELSE '[]'::jsonb END;
  next_targets:=budget_private.close_targets(p_house,next_month.id,current_start);
  new_next:=next_targets;
  FOR line IN SELECT value FROM jsonb_array_elements(prev_targets) LOOP
    v_pot_id:=(line->>'id')::int; target:=(line->>'amount')::numeric;
    SELECT coalesce(sum(c.amount),0) INTO pot_actual FROM budget_pots_private.contributions c
      WHERE c.household_id=p_house AND c.month_id=prev.id AND c.pot_id=v_pot_id;
    delta:=greatest(target-pot_actual,0);
    IF delta>0 THEN
      pot_count:=pot_count+1; choice:=pots->(v_pot_id::text);
      IF jsonb_typeof(choice) IS DISTINCT FROM 'object' OR choice->'amount' IS DISTINCT FROM to_jsonb(delta)
        OR coalesce(choice->>'action','') NOT IN ('paid','move','covered','cancel') THEN
        RAISE EXCEPTION 'revision_conflict' USING ERRCODE='40001'; END IF;
      IF choice->>'action'='paid' THEN
        res:=public.budget_pots_contribution_write(p_house,prev.id,prev.revision,gen_random_uuid(),'record',v_pot_id,delta,NULL);
        IF res ? 'error' THEN RAISE EXCEPTION '%',res->>'error' USING ERRCODE='PT409'; END IF;
        SELECT * INTO prev FROM public.months WHERE id=prev.id;
        pot_actual:=target;
      ELSE
        plan_changed:=true;
        IF choice->>'action'='move' THEN
          IF NOT EXISTS(SELECT FROM budget_pots_private.goals g WHERE g.household_id=p_house AND g.id=v_pot_id) THEN RAISE EXCEPTION 'not_found'; END IF;
          SELECT coalesce(sum(c.amount),0) INTO next_actual FROM budget_pots_private.contributions c
            WHERE c.household_id=p_house AND c.month_id=next_month.id AND c.pot_id=v_pot_id;
          SELECT coalesce(max((v->>'amount')::numeric),0) INTO next_target FROM jsonb_array_elements(new_next) v WHERE (v->>'id')::int=v_pot_id;
          next_target:=greatest(next_actual,next_target)+delta;
          IF next_target>1000000000000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
          SELECT coalesce(jsonb_agg(v),'[]'::jsonb) INTO new_next FROM jsonb_array_elements(new_next) v WHERE (v->>'id')::int<>v_pot_id;
          new_next:=new_next||jsonb_build_array(jsonb_build_object('id',v_pot_id,'amount',next_target));
        END IF;
        target:=pot_actual;
      END IF;
    END IF;
    IF target>0 THEN new_prev:=new_prev||jsonb_build_array(jsonb_build_object('id',v_pot_id,'amount',target)); END IF;
  END LOOP;
  IF pot_count<>(SELECT count(*) FROM jsonb_object_keys(pots)) THEN RAISE EXCEPTION 'revision_conflict' USING ERRCODE='40001'; END IF;
  IF plan_changed THEN
    INSERT INTO budget_pots_private.sprint_plans(household_id,month_id,targets) VALUES(p_house,prev.id,new_prev)
       ON CONFLICT(household_id,month_id) DO UPDATE SET targets=excluded.targets;
  END IF;
  IF new_next IS DISTINCT FROM next_targets THEN
    INSERT INTO budget_pots_private.sprint_plans(household_id,month_id,targets) VALUES(p_house,next_month.id,new_next)
       ON CONFLICT(household_id,month_id) DO UPDATE SET targets=excluded.targets;
  END IF;

  -- Same cash formula as cloudSummary; income and pot-funded expense netting
  -- remain separate. The remaining amount excludes the new sprint's receipts.
  SELECT prev.income+coalesce(prev.carry_in,0)-coalesce(prev.carry_out,0)-prev.saved
    +coalesce((SELECT sum(f.amount) FROM budget_pots_private.fundings f WHERE f.household_id=p_house AND f.month_id=prev.id),0)
    -coalesce(sum(e.actual) FILTER(WHERE NOT e.is_reserve),0) INTO book
    FROM public.entries e WHERE e.household_id=p_house AND e.month_id=prev.id;
  missing:=book-remaining;
  IF missing<0 OR missing>1000000000000 THEN RAISE EXCEPTION 'invalid_cash_reconciliation' USING ERRCODE='PT409'; END IF;
  IF missing>0 THEN
    INSERT INTO public.entries(household_id,month_id,type,category,name,planned,actual)
      VALUES(p_house,prev.id,'planned',p_data->>'category','Невнесённые траты при закрытии',missing,missing);
  END IF;
  IF remaining>0 THEN
    IF destination='next' THEN
      UPDATE public.months SET carry_out=coalesce(carry_out,0)+remaining WHERE id=prev.id;
      UPDATE public.months SET carry_in=coalesce(carry_in,0)+remaining WHERE id=next_month.id;
    ELSE
      -- A real confirmed transfer is an ordinary contribution, never expense plus contribution.
      v_pot_id:=substring(destination from 5)::int;
      res:=public.budget_pots_contribution_write(p_house,prev.id,prev.revision,gen_random_uuid(),'record',v_pot_id,remaining,NULL);
      IF res ? 'error' THEN RAISE EXCEPTION '%',res->>'error' USING ERRCODE='PT409'; END IF;
    END IF;
  END IF;
  UPDATE public.months SET revision=revision+1,closed_at=statement_timestamp(),closed_revision=revision+1
    WHERE id=prev.id RETURNING * INTO prev;
  UPDATE public.months SET revision=revision+1 WHERE id=next_month.id RETURNING * INTO next_month;
  res:=jsonb_build_object('previous',to_jsonb(prev),'month',to_jsonb(next_month),'missing',missing,
    'carried',CASE WHEN destination='next' THEN remaining ELSE 0 END);
  INSERT INTO budget_private.requests(household_id,user_id,request_id,operation,payload,result)
    VALUES(p_house,auth.uid(),p_request,'close_sprint',p_data,res);
  RETURN res;
END $$;
REVOKE ALL ON FUNCTION public.budget_close_sprint(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.budget_close_sprint(uuid,uuid,jsonb) TO authenticated;
CREATE OR REPLACE FUNCTION budget_dot_read.snapshot(p_digest text, p_year integer, p_month integer, p_half integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT FROM budget_dot_read.keys k WHERE k.digest = p_digest AND k.issued_at <= statement_timestamp() AND k.expires_at > statement_timestamp()) THEN NULL
    ELSE (
      SELECT jsonb_build_object('period',
        CASE WHEN m.id IS NULL THEN NULL ELSE jsonb_build_object(
          'year', m.year, 'month', m.month, 'half', m.half, 'income', m.income,
          'saved', m.saved, 'transferred', m.transferred, 'carry_in', m.carry_in, 'carry_out', m.carry_out, 'closed_at', m.closed_at, 'closed_revision', m.closed_revision
        ) END,
        'categories', COALESCE(h.settings->'categories','[]'::jsonb),
        'entries', COALESCE((
          SELECT jsonb_agg(jsonb_build_object('id',e.id,'type',e.type,'category',e.category,
            'name',e.name,'planned',e.planned,'actual',e.actual,'is_reserve',e.is_reserve) ORDER BY e.id)
          FROM public.entries e WHERE e.household_id = b.household_id AND e.month_id = m.id
        ), '[]'::jsonb)
      )
      FROM budget_dot_read.binding b
      JOIN public.households h ON h.id=b.household_id
      LEFT JOIN public.months m ON m.household_id=b.household_id
        AND m.year=p_year AND m.month=p_month AND m.half=p_half
    )
  END;
$$;
NOTIFY pgrst,'reload schema';
COMMIT;
