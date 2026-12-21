-- Install after contributions.sql. No data backfill.
BEGIN;
SET LOCAL lock_timeout='4s';
CREATE TABLE budget_pots_private.sprint_plans (
  household_id uuid NOT NULL,
  month_id bigint NOT NULL,
  targets jsonb NOT NULL CHECK (jsonb_typeof(targets)='array'),
  PRIMARY KEY(household_id,month_id),
  FOREIGN KEY(household_id,month_id) REFERENCES public.months(household_id,id) ON DELETE CASCADE
);
ALTER TABLE budget_pots_private.sprint_plans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON budget_pots_private.sprint_plans FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE(targets) ON budget_pots_private.sprint_plans TO budget_pots_worker;
CREATE POLICY worker_sprint_plans ON budget_pots_private.sprint_plans
  TO budget_pots_worker USING (true) WITH CHECK(true);
GRANT CREATE ON SCHEMA budget_pots_private TO budget_pots_worker;

CREATE OR REPLACE FUNCTION budget_pots_private.contribution_summary(p_house uuid,p_month bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT coalesce((
    SELECT jsonb_build_object('month_revision',m.revision,'plan',p.targets,
      'can_batch',make_date(m.year,m.month,CASE WHEN m.half=1 THEN 10 ELSE 25 END)
        BETWEEN co.cutoff AND (statement_timestamp() AT TIME ZONE 'Europe/Kaliningrad')::date,
      'actual',coalesce(a.actual,0),'contributions',coalesce(a.items,'[]'::jsonb))
    FROM public.months m
    LEFT JOIN budget_pots_private.cutovers co ON co.household_id=m.household_id
    LEFT JOIN budget_pots_private.sprint_plans p ON p.household_id=m.household_id AND p.month_id=m.id
    LEFT JOIN LATERAL (
      SELECT sum(c.amount) actual,
        jsonb_agg(jsonb_build_object('id',c.id,'pot_id',c.pot_id,'amount',c.amount) ORDER BY c.id) items
      FROM budget_pots_private.contributions c WHERE c.household_id=m.household_id AND c.month_id=m.id
    ) a ON true
    WHERE m.household_id=p_house AND m.id=p_month
  ),jsonb_build_object('error','not_found'))
$$;

CREATE FUNCTION budget_pots_private.member_contribution_batch(
  p_house uuid,p_month bigint,p_revision bigint,p_request uuid,p_rows jsonb,p_set_plan boolean
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  prior budget_pots_private.contribution_requests%ROWTYPE;
  book budget_pots_private.contribution_totals%ROWTYPE;
  item budget_pots_private.contributions%ROWTYPE;
  v_request jsonb; result jsonb; row_data jsonb; changes jsonb:='[]'; audit jsonb:='[]'; targets jsonb:='[]';
  cutoff date; period date; rev bigint; saved_amount numeric;
  old_actual numeric; new_actual numeric; total_plan numeric:=0;
  pot integer; ids integer[]:='{}'; wanted numeric; planned numeric; existing numeric; balance_now numeric;
  diff numeric; remaining numeric; inserted uuid;
BEGIN
  IF NOT public.budget_is_member(p_house) THEN RETURN jsonb_build_object('error','not_member'); END IF;
  IF p_month IS NULL OR p_revision IS NULL OR p_revision<1 OR p_request IS NULL OR p_set_plan IS NULL
      OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR pg_column_size(p_rows)>16000 THEN
    RETURN jsonb_build_object('error','invalid_payload');
  END IF;
  IF jsonb_array_length(p_rows) NOT BETWEEN 1 AND 100 THEN RETURN jsonb_build_object('error','invalid_payload'); END IF;
  PERFORM h.id FROM public.households h WHERE h.id=p_house FOR UPDATE;
  IF NOT FOUND OR NOT public.budget_is_member(p_house) THEN RETURN jsonb_build_object('error','not_member'); END IF;
  v_request:=jsonb_build_object('operation','batch','month',p_month,'revision',p_revision,'rows',p_rows,'set_plan',p_set_plan);
  SELECT * INTO prior FROM budget_pots_private.contribution_requests r WHERE r.household_id=p_house AND r.id=p_request;
  IF FOUND THEN
    IF (prior.request-'audit') IS DISTINCT FROM v_request THEN RETURN jsonb_build_object('error','request_mismatch'); END IF;
    RETURN prior.result;
  END IF;
  SELECT m.revision,m.saved,make_date(m.year,m.month,CASE WHEN m.half=1 THEN 10 ELSE 25 END)
    INTO rev,saved_amount,period
    FROM public.months m WHERE m.household_id=p_house AND m.id=p_month FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
  IF rev<>p_revision THEN RETURN jsonb_build_object('error','revision_conflict'); END IF;
  SELECT c.cutoff INTO cutoff FROM budget_pots_private.cutovers c WHERE c.household_id=p_house;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','pots_not_initialized'); END IF;
  IF period<cutoff THEN RETURN jsonb_build_object('error','before_pots_cutover'); END IF;
  IF period>(statement_timestamp() AT TIME ZONE 'Europe/Kaliningrad')::date THEN
    RETURN jsonb_build_object('error','future_sprint');
  END IF;
  SELECT * INTO book FROM budget_pots_private.contribution_totals b WHERE b.household_id=p_house AND b.month_id=p_month;
  old_actual:=coalesce(book.actual,0);
  IF book.actual IS NOT NULL AND saved_amount IS DISTINCT FROM book.legacy_saved+old_actual THEN
    RETURN jsonb_build_object('error','savings_out_of_sync');
  END IF;
  new_actual:=old_actual;

  -- Validate every row and net balance before changing any persistent state.
  FOR row_data IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    IF jsonb_typeof(row_data)<>'object' OR row_data-ARRAY['id','plan','actual']<>'{}'::jsonb
       OR jsonb_typeof(row_data->'id') IS DISTINCT FROM 'number' OR row_data->>'id' !~ '^[1-9][0-9]{0,9}$'
       OR jsonb_typeof(row_data->'plan') IS DISTINCT FROM 'number'
       OR jsonb_typeof(row_data->'actual') IS DISTINCT FROM 'number' THEN
      RETURN jsonb_build_object('error','invalid_payload');
    END IF;
    IF (row_data->>'id')::bigint>2147483647 THEN RETURN jsonb_build_object('error','invalid_payload'); END IF;
    pot:=(row_data->>'id')::int; planned:=(row_data->>'plan')::numeric; wanted:=(row_data->>'actual')::numeric;
    IF pot=ANY(ids) OR planned NOT BETWEEN 0 AND 1000000000000 OR wanted NOT BETWEEN 0 AND 1000000000000
      OR planned<>round(planned,2) OR wanted<>round(wanted,2) THEN RETURN jsonb_build_object('error','invalid_payload'); END IF;
    ids:=array_append(ids,pot);
    SELECT g.balance INTO balance_now FROM budget_pots_private.goals g WHERE g.household_id=p_house AND g.id=pot;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
    SELECT coalesce(sum(c.amount),0) INTO existing FROM budget_pots_private.contributions c
      WHERE c.household_id=p_house AND c.month_id=p_month AND c.pot_id=pot;
    diff:=wanted-existing;
    IF balance_now+diff<0 THEN RETURN jsonb_build_object('error','insufficient_pot_balance'); END IF;
    IF balance_now+diff>1000000000000 THEN RETURN jsonb_build_object('error','invalid_amount'); END IF;
    new_actual:=new_actual+diff; total_plan:=total_plan+planned;
    IF planned>0 THEN targets:=targets||jsonb_build_array(jsonb_build_object('id',pot,'amount',planned)); END IF;
    IF diff<>0 THEN changes:=changes||jsonb_build_array(jsonb_build_object('id',pot,'before',existing,'after',wanted,'delta',diff)); END IF;
  END LOOP;
  IF p_set_plan AND (cardinality(ids)<>(SELECT count(*) FROM budget_pots_private.goals g WHERE g.household_id=p_house)) THEN
     RETURN jsonb_build_object('error','revision_conflict'); END IF;
  IF total_plan>1000000000000 OR saved_amount+new_actual-old_actual>1000000000000 OR new_actual<0 THEN
    RETURN jsonb_build_object('error','invalid_amount'); END IF;

  IF changes<>'[]'::jsonb THEN
    INSERT INTO budget_pots_private.contribution_totals(household_id,month_id,legacy_saved,actual)
      VALUES(p_house,p_month,coalesce(book.legacy_saved,saved_amount),new_actual)
      ON CONFLICT(household_id,month_id) DO UPDATE SET actual=excluded.actual;
    FOR row_data IN SELECT value FROM jsonb_array_elements(changes) LOOP
      pot:=(row_data->>'id')::int; diff:=(row_data->>'delta')::numeric;
      UPDATE budget_pots_private.goals g SET balance=g.balance+diff WHERE g.household_id=p_house AND g.id=pot;
      remaining:=-diff;
      IF remaining>0 THEN
        FOR item IN SELECT c.* FROM budget_pots_private.contributions c
          WHERE c.household_id=p_house AND c.month_id=p_month AND c.pot_id=pot ORDER BY c.id
        LOOP
          EXIT WHEN remaining<=0;
          DELETE FROM budget_pots_private.contributions c WHERE c.household_id=p_house AND c.id=item.id;
          audit:=audit||jsonb_build_array(to_jsonb(item)-'household_id'-'month_id');
          remaining:=remaining-item.amount;
        END LOOP;
      END IF;
      -- A touched receipt cannot later undo an adjusted amount; any remainder gets its own ID.
      IF remaining<0 THEN
        inserted:=gen_random_uuid();
        INSERT INTO budget_pots_private.contributions(household_id,id,month_id,pot_id,amount)
          VALUES(p_house,inserted,p_month,pot,-remaining);
      END IF;
    END LOOP;
    UPDATE public.months SET saved=saved_amount+new_actual-old_actual,revision=revision+1
      WHERE household_id=p_house AND id=p_month RETURNING saved,revision INTO saved_amount,rev;
    IF new_actual=0 THEN
      DELETE FROM budget_pots_private.contribution_totals b WHERE b.household_id=p_house AND b.month_id=p_month;
    END IF;
  ELSIF p_set_plan THEN
    UPDATE public.months SET revision=revision+1
      WHERE household_id=p_house AND id=p_month RETURNING revision INTO rev;
  END IF;
  IF p_set_plan THEN
    INSERT INTO budget_pots_private.sprint_plans(household_id,month_id,targets)
      VALUES(p_house,p_month,targets) ON CONFLICT(household_id,month_id) DO UPDATE SET targets=excluded.targets;
  END IF;
  result:=jsonb_build_object('month_revision',rev,'saved',saved_amount,'changes',changes);
  INSERT INTO budget_pots_private.contribution_requests(household_id,id,request,result)
    VALUES(p_house,p_request,v_request||jsonb_build_object('audit',audit),result);
  RETURN result;
END $$;
ALTER FUNCTION budget_pots_private.member_contribution_batch(uuid,bigint,bigint,uuid,jsonb,boolean) OWNER TO budget_pots_worker;
REVOKE CREATE ON SCHEMA budget_pots_private FROM budget_pots_worker;
REVOKE ALL ON FUNCTION budget_pots_private.member_contribution_batch(uuid,bigint,bigint,uuid,jsonb,boolean)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION budget_pots_private.member_contribution_batch(uuid,bigint,bigint,uuid,jsonb,boolean) TO authenticated;
CREATE FUNCTION public.budget_pots_contribution_batch(
  p_house uuid,p_month bigint,p_revision bigint,p_request uuid,p_rows jsonb,p_set_plan boolean
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog
AS $$ SELECT budget_pots_private.member_contribution_batch(p_house,p_month,p_revision,p_request,p_rows,p_set_plan) $$;
REVOKE ALL ON FUNCTION public.budget_pots_contribution_batch(uuid,bigint,bigint,uuid,jsonb,boolean)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.budget_pots_contribution_batch(uuid,bigint,bigint,uuid,jsonb,boolean) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
