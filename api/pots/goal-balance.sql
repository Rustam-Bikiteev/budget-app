-- Install after goals-allow-opening-edit.sql. No historical changes or backfill.
BEGIN;
SET LOCAL lock_timeout='4s';
ALTER TABLE budget_pots_private.goals ADD COLUMN opening_balance numeric NOT NULL DEFAULT 0
  CHECK(opening_balance BETWEEN 0 AND 1000000000000 AND opening_balance=round(opening_balance,2));
GRANT UPDATE (opening_balance) ON budget_pots_private.goals TO budget_pots_worker;

-- Omit the zero field for pre-existing goals to preserve the forecast fingerprint
-- and old API consumers. A missing opening_balance is exactly zero.
CREATE OR REPLACE FUNCTION budget_pots_private.goals_for(p_house uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',g.id,'title',g.title,'balance',g.balance,
    'target',g.target,'due',coalesce(to_char(g.due,'YYYY-MM-DD'),''))
    || CASE WHEN g.opening_balance<>0 THEN jsonb_build_object('opening_balance',g.opening_balance) ELSE '{}'::jsonb END
    ORDER BY g.id),'[]'::jsonb)
  FROM budget_pots_private.goals g WHERE g.household_id=p_house
$$;
DO $patch$
DECLARE
  definition text:=pg_get_functiondef('budget_pots_private.goal_write(uuid,uuid,text,jsonb)'::regprocedure);
  action_list constant text:='p_action NOT IN (''create'',''edit'',''transfer'')';
  entrypoint constant text:='  IF p_action=''transfer'' THEN';
  create_keys constant text:='p_data-ARRAY[''title'',''target'',''due'']';
  create_start constant text:='    IF p_action=''create'' THEN';
  create_values constant text:='VALUES(p_house,v_id+1,v_title,0,coalesce(v_target,0),v_due)';
  create_columns constant text:='INSERT INTO budget_pots_private.goals(household_id,id,title,balance,target,due)';
  receipt constant text:='  INSERT INTO budget_pots_private.goal_requests VALUES(p_house,p_request,v_request,v_result);';
BEGIN
  IF (length(definition)-length(replace(definition,action_list,'')))<>length(action_list)
    OR (length(definition)-length(replace(definition,entrypoint,'')))<>length(entrypoint) THEN
    RAISE EXCEPTION 'Unexpected budget_pots_private.goal_write predecessor';
  END IF;
  IF (length(definition)-length(replace(definition,create_keys,'')))<>length(create_keys)
    OR (length(definition)-length(replace(definition,create_start,'')))<>length(create_start)
    OR (length(definition)-length(replace(definition,create_values,'')))<>length(create_values)
    OR (length(definition)-length(replace(definition,create_columns,'')))<>length(create_columns)
    OR (length(definition)-length(replace(definition,receipt,'')))<>length(receipt) THEN
    RAISE EXCEPTION 'Unexpected goal creation predecessor';
  END IF;
  definition:=replace(definition,create_keys,'p_data-ARRAY[''title'',''target'',''due'',''opening_balance'']');
  definition:=replace(definition,create_start,$opening$
    IF p_action='create' THEN
      IF p_data?'opening_balance' AND jsonb_typeof(p_data->'opening_balance') IS DISTINCT FROM 'number' THEN
        RETURN jsonb_build_object('error','invalid_payload');
      END IF;
      v_amount:=coalesce((p_data->>'opening_balance')::numeric,0);
      IF v_amount NOT BETWEEN 0 AND 1000000000000 OR v_amount<>round(v_amount,2) THEN
        RETURN jsonb_build_object('error','invalid_amount');
      END IF;$opening$);
  definition:=replace(definition,create_columns,'INSERT INTO budget_pots_private.goals(household_id,id,title,balance,target,due,opening_balance)');
  definition:=replace(definition,create_values,'VALUES(p_house,v_id+1,v_title,v_amount,coalesce(v_target,0),v_due,v_amount)');
  definition:=replace(definition,receipt,$result$
  IF v_goal.opening_balance>0 THEN
    v_result:=jsonb_set(v_result,'{goal,opening_balance}',to_jsonb(v_goal.opening_balance));
  END IF;
$result$||receipt);
  definition:=replace(definition,action_list,'p_action NOT IN (''create'',''edit'',''transfer'',''adjust_balance'',''set_opening'')');
  EXECUTE replace(definition,entrypoint,$balance$
  IF p_action='adjust_balance' THEN
    IF p_data-ARRAY['id','expected_balance','balance']<>'{}'::jsonb
      OR jsonb_typeof(p_data->'id') IS DISTINCT FROM 'number' OR p_data->>'id' !~ '^[1-9][0-9]{0,9}$'
      OR jsonb_typeof(p_data->'expected_balance') IS DISTINCT FROM 'number'
      OR jsonb_typeof(p_data->'balance') IS DISTINCT FROM 'number' THEN
      RETURN jsonb_build_object('error','invalid_payload');
    END IF;
    IF (p_data->>'id')::bigint>2147483647 THEN RETURN jsonb_build_object('error','invalid_payload'); END IF;
    v_id:=(p_data->>'id')::integer;
    v_amount:=(p_data->>'balance')::numeric;
    from_balance:=(p_data->>'expected_balance')::numeric;
    IF v_amount NOT BETWEEN 0 AND 1000000000000 OR v_amount<>round(v_amount,2)
      OR from_balance NOT BETWEEN 0 AND 1000000000000 OR from_balance<>round(from_balance,2) THEN
      RETURN jsonb_build_object('error','invalid_amount');
    END IF;
    SELECT g.* INTO v_goal FROM budget_pots_private.goals g
      WHERE g.household_id=p_house AND g.id=v_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
    IF v_goal.balance IS DISTINCT FROM from_balance THEN RETURN jsonb_build_object('error','revision_conflict'); END IF;
    UPDATE budget_pots_private.goals g SET balance=v_amount
      WHERE g.household_id=p_house AND g.id=v_id RETURNING * INTO v_goal;
    v_result:=jsonb_build_object('goal',jsonb_build_object('id',v_goal.id,'title',v_goal.title,'balance',v_goal.balance,
      'target',v_goal.target,'due',coalesce(to_char(v_goal.due,'YYYY-MM-DD'),'')),
      'previous_balance',from_balance);
  ELSIF p_action='set_opening' THEN
    IF p_data-ARRAY['id','expected_opening_balance','opening_balance']<>'{}'::jsonb
      OR jsonb_typeof(p_data->'id') IS DISTINCT FROM 'number' OR p_data->>'id' !~ '^[1-9][0-9]{0,9}$'
      OR jsonb_typeof(p_data->'expected_opening_balance') IS DISTINCT FROM 'number'
      OR jsonb_typeof(p_data->'opening_balance') IS DISTINCT FROM 'number' THEN
      RETURN jsonb_build_object('error','invalid_payload');
    END IF;
    IF (p_data->>'id')::bigint>2147483647 THEN RETURN jsonb_build_object('error','invalid_payload'); END IF;
    v_id:=(p_data->>'id')::integer;
    v_amount:=(p_data->>'opening_balance')::numeric;
    from_balance:=(p_data->>'expected_opening_balance')::numeric;
    IF v_amount NOT BETWEEN 0 AND 1000000000000 OR v_amount<>round(v_amount,2)
      OR from_balance NOT BETWEEN 0 AND 1000000000000 OR from_balance<>round(from_balance,2) THEN
      RETURN jsonb_build_object('error','invalid_amount');
    END IF;
    SELECT g.* INTO v_goal FROM budget_pots_private.goals g
      WHERE g.household_id=p_house AND g.id=v_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
    IF v_goal.opening_balance IS DISTINCT FROM from_balance THEN RETURN jsonb_build_object('error','revision_conflict'); END IF;
    to_balance:=v_goal.balance+v_amount-v_goal.opening_balance;
    IF to_balance<0 THEN RETURN jsonb_build_object('error','insufficient_pot_balance'); END IF;
    IF to_balance>1000000000000 THEN RETURN jsonb_build_object('error','invalid_amount'); END IF;
    v_result:=jsonb_build_object('previous_opening_balance',from_balance,'previous_balance',v_goal.balance);
    UPDATE budget_pots_private.goals g SET opening_balance=v_amount,balance=to_balance
      WHERE g.household_id=p_house AND g.id=v_id RETURNING * INTO v_goal;
    v_result:=v_result||jsonb_build_object('goal',jsonb_build_object('id',v_goal.id,'title',v_goal.title,'balance',v_goal.balance,
      'target',v_goal.target,'due',coalesce(to_char(v_goal.due,'YYYY-MM-DD'),''),'opening_balance',v_goal.opening_balance));
  ELSIF p_action='transfer' THEN$balance$);
END
$patch$;
COMMIT;
