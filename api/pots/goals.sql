-- Install after pots/install.sql (compatible with funding/contribution modules).
-- Moves and goal settings never create a contribution, expense or month.
BEGIN;
SET LOCAL lock_timeout='4s';
CREATE TABLE budget_pots_private.goal_requests (
  household_id uuid NOT NULL REFERENCES budget_pots_private.cutovers(household_id) ON DELETE CASCADE,
  id uuid NOT NULL, request jsonb NOT NULL, result jsonb NOT NULL,
  PRIMARY KEY(household_id,id)
);
ALTER TABLE budget_pots_private.goal_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON budget_pots_private.goal_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON budget_pots_private.goal_requests TO budget_pots_worker;
CREATE POLICY worker_goal_requests ON budget_pots_private.goal_requests TO budget_pots_worker USING (true) WITH CHECK(true);
GRANT UPDATE (title,target,due,balance) ON budget_pots_private.goals TO budget_pots_worker;
CREATE POLICY worker_goal_settings ON budget_pots_private.goals FOR UPDATE TO budget_pots_worker USING (true) WITH CHECK(true);
GRANT EXECUTE ON FUNCTION public.budget_is_member(uuid) TO budget_pots_worker;
GRANT CREATE ON SCHEMA budget_pots_private TO budget_pots_worker;

CREATE FUNCTION budget_pots_private.goal_write(
  p_house uuid,p_request uuid,p_action text,p_data jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  prior budget_pots_private.goal_requests%ROWTYPE;
  v_goal budget_pots_private.goals%ROWTYPE;
  v_request jsonb; v_result jsonb;
  v_id integer; v_title text; v_target numeric; v_due date;
  v_from integer; v_to integer; v_amount numeric; from_balance numeric; to_balance numeric;
BEGIN
  IF p_house IS NULL OR p_request IS NULL OR p_action IS NULL OR p_action NOT IN ('create','edit','transfer')
     OR jsonb_typeof(p_data) IS DISTINCT FROM 'object' OR pg_column_size(p_data)>2048 THEN
    RETURN jsonb_build_object('error','invalid_payload');
  END IF;
  PERFORM h.id FROM public.households h WHERE h.id=p_house FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
  v_request:=jsonb_build_object('action',p_action,'data',p_data);
  SELECT * INTO prior FROM budget_pots_private.goal_requests r WHERE r.household_id=p_house AND r.id=p_request;
  IF FOUND THEN
    IF prior.request IS DISTINCT FROM v_request THEN RETURN jsonb_build_object('error','request_mismatch'); END IF;
    RETURN prior.result;
  END IF;
  IF NOT EXISTS (SELECT FROM budget_pots_private.cutovers c WHERE c.household_id=p_house) THEN
    RETURN jsonb_build_object('error','pots_not_initialized');
  END IF;

  IF p_action='transfer' THEN
    IF NOT (p_data?'from' AND p_data?'to' AND p_data?'amount') OR p_data-ARRAY['from','to','amount']<>'{}'::jsonb
       OR jsonb_typeof(p_data->'from') IS DISTINCT FROM 'number' OR p_data->>'from' !~ '^[1-9][0-9]{0,9}$'
       OR jsonb_typeof(p_data->'to') IS DISTINCT FROM 'number' OR p_data->>'to' !~ '^[1-9][0-9]{0,9}$'
       OR jsonb_typeof(p_data->'amount') IS DISTINCT FROM 'number' THEN
      RETURN jsonb_build_object('error','invalid_payload');
    END IF;
    IF (p_data->>'from')::bigint>2147483647 OR (p_data->>'to')::bigint>2147483647 THEN
      RETURN jsonb_build_object('error','invalid_payload');
    END IF;
    v_from:=(p_data->>'from')::integer; v_to:=(p_data->>'to')::integer; v_amount:=(p_data->>'amount')::numeric;
    IF v_from=v_to OR v_amount<=0 OR v_amount>1000000000000 OR v_amount<>round(v_amount,2) THEN
      RETURN jsonb_build_object('error','invalid_payload');
    END IF;
    -- All pots writers acquire the household lock before touching goal balances.
    SELECT g.balance INTO from_balance FROM budget_pots_private.goals g
      WHERE g.household_id=p_house AND g.id=v_from;
    SELECT g.balance INTO to_balance FROM budget_pots_private.goals g
      WHERE g.household_id=p_house AND g.id=v_to;
    IF from_balance IS NULL OR to_balance IS NULL THEN RETURN jsonb_build_object('error','not_found'); END IF;
    IF from_balance<v_amount THEN RETURN jsonb_build_object('error','insufficient_pot_balance'); END IF;
    UPDATE budget_pots_private.goals g
      SET balance=CASE g.id WHEN v_from THEN g.balance-v_amount ELSE g.balance+v_amount END
      WHERE g.household_id=p_house AND g.id IN (v_from,v_to);
    v_result:=jsonb_build_object('transfer_id',p_request,'from',v_from,'to',v_to,'amount',v_amount,
      'from_balance',from_balance-v_amount,'to_balance',to_balance+v_amount);
  ELSE
    IF (p_action='create' AND (NOT p_data?'title' OR p_data-ARRAY['title','target','due']<>'{}'::jsonb))
      OR (p_action='edit' AND (NOT p_data?'id' OR p_data-'id'='{}'::jsonb
        OR p_data-ARRAY['id','title','target','due']<>'{}'::jsonb)) THEN
      RETURN jsonb_build_object('error','invalid_payload');
    END IF;
    IF p_data?'title' THEN
      IF jsonb_typeof(p_data->'title') IS DISTINCT FROM 'string' THEN
        RETURN jsonb_build_object('error','invalid_payload');
      END IF;
      v_title:=btrim(p_data->>'title', E' \t\r\n');
      IF length(v_title) NOT BETWEEN 1 AND 60 OR v_title ~ '[[:cntrl:]]' THEN
        RETURN jsonb_build_object('error','invalid_payload');
      END IF;
    END IF;
    IF p_data?'target' THEN
      IF jsonb_typeof(p_data->'target') NOT IN ('number','null') THEN
        RETURN jsonb_build_object('error','invalid_payload');
      END IF;
      v_target:=coalesce((p_data->>'target')::numeric,0);
      IF v_target<0 OR v_target>1000000000000 OR v_target<>round(v_target,2) THEN
        RETURN jsonb_build_object('error','invalid_payload');
      END IF;
    END IF;
    IF p_data?'due' AND p_data->'due'<>'null'::jsonb THEN
      IF jsonb_typeof(p_data->'due') IS DISTINCT FROM 'string' OR
          p_data->>'due' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
        RETURN jsonb_build_object('error','invalid_payload');
      END IF;
      BEGIN
        v_due:=(p_data->>'due')::date;
      EXCEPTION WHEN data_exception THEN
        RETURN jsonb_build_object('error','invalid_payload');
      END;
      IF extract(year FROM v_due) NOT BETWEEN 1900 AND 9999 THEN
        RETURN jsonb_build_object('error','invalid_payload');
      END IF;
    END IF;
    IF p_action='create' THEN
      SELECT coalesce(max(g.id),1) AS id INTO v_id FROM budget_pots_private.goals g WHERE g.household_id=p_house;
      IF v_id=2147483647 THEN RETURN jsonb_build_object('error','invalid_payload'); END IF;
      INSERT INTO budget_pots_private.goals(household_id,id,title,balance,target,due)
        VALUES(p_house,v_id+1,v_title,0,coalesce(v_target,0),v_due) RETURNING * INTO v_goal;
    ELSE
      IF jsonb_typeof(p_data->'id') IS DISTINCT FROM 'number' OR p_data->>'id' !~ '^[1-9][0-9]{0,9}$' THEN
        RETURN jsonb_build_object('error','invalid_payload');
      END IF;
      IF (p_data->>'id')::bigint>2147483647 THEN RETURN jsonb_build_object('error','invalid_payload'); END IF;
      v_id:=(p_data->>'id')::integer;
      IF v_id=1 THEN RETURN jsonb_build_object('error','protected_goal'); END IF;
      UPDATE budget_pots_private.goals g SET title=coalesce(v_title,g.title),
        target=CASE WHEN p_data?'target' THEN v_target ELSE g.target END,
        due=CASE WHEN p_data?'due' THEN v_due ELSE g.due END
      WHERE g.household_id=p_house AND g.id=v_id RETURNING * INTO v_goal;
      IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
    END IF;
    v_result:=jsonb_build_object('goal',jsonb_build_object('id',v_goal.id,'title',v_goal.title,'balance',v_goal.balance,
      'target',v_goal.target,'due',coalesce(to_char(v_goal.due,'YYYY-MM-DD'),'')));
  END IF;
  INSERT INTO budget_pots_private.goal_requests VALUES(p_house,p_request,v_request,v_result);
  RETURN v_result;
END $$;
CREATE FUNCTION budget_pots_private.member_goals(p_house uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT public.budget_is_member(p_house) THEN RETURN jsonb_build_object('error','not_member'); END IF;
  RETURN budget_pots_private.goals_for(p_house);
END $$;
CREATE FUNCTION budget_pots_private.member_goal_write(p_house uuid,p_request uuid,p_action text,p_data jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT public.budget_is_member(p_house) THEN RETURN jsonb_build_object('error','not_member'); END IF;
  PERFORM h.id FROM public.households h WHERE h.id=p_house FOR UPDATE;
  IF NOT FOUND OR NOT public.budget_is_member(p_house) THEN RETURN jsonb_build_object('error','not_member'); END IF;
  RETURN budget_pots_private.goal_write(p_house,p_request,p_action,p_data);
END $$;

ALTER FUNCTION budget_pots_private.goal_write(uuid,uuid,text,jsonb) OWNER TO budget_pots_worker;
ALTER FUNCTION budget_pots_private.member_goals(uuid) OWNER TO budget_pots_worker;
ALTER FUNCTION budget_pots_private.member_goal_write(uuid,uuid,text,jsonb) OWNER TO budget_pots_worker;
REVOKE CREATE ON SCHEMA budget_pots_private FROM budget_pots_worker;
REVOKE ALL ON FUNCTION budget_pots_private.goal_write(uuid,uuid,text,jsonb),
  budget_pots_private.member_goals(uuid),budget_pots_private.member_goal_write(uuid,uuid,text,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION budget_pots_private.member_goals(uuid),
  budget_pots_private.member_goal_write(uuid,uuid,text,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION budget_pots_private.goal_write(uuid,uuid,text,jsonb) TO service_role;
GRANT USAGE ON SCHEMA budget_pots_private TO authenticated;

CREATE FUNCTION public.budget_pots_goals(p_house uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$ SELECT budget_pots_private.member_goals(p_house) $$;
CREATE FUNCTION public.budget_pots_goal_write(p_house uuid,p_request uuid,p_action text,p_data jsonb) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT budget_pots_private.member_goal_write(p_house,p_request,p_action,p_data)
$$;
CREATE FUNCTION public.budget_pots_goal_write_server(p_house uuid,p_request uuid,p_action text,p_data jsonb) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT budget_pots_private.goal_write(p_house,p_request,p_action,p_data)
$$;
REVOKE ALL ON FUNCTION public.budget_pots_goals(uuid),public.budget_pots_goal_write(uuid,uuid,text,jsonb),
  public.budget_pots_goal_write_server(uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.budget_pots_goals(uuid),public.budget_pots_goal_write(uuid,uuid,text,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.budget_pots_goal_write_server(uuid,uuid,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
