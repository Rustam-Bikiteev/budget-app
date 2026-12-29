-- A goal's tracking mode is metadata, not a financial operation. Existing
-- goals retain balance semantics and existing forecast fingerprints.
BEGIN;
SET LOCAL lock_timeout='4s';
ALTER TABLE budget_pots_private.goals ADD COLUMN goal_mode text NOT NULL DEFAULT 'balance'
  CHECK (goal_mode IN ('balance','payments'));
GRANT UPDATE(goal_mode) ON budget_pots_private.goals TO budget_pots_worker;
CREATE OR REPLACE FUNCTION budget_pots_private.goals_for(p_house uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',g.id,'title',g.title,'balance',g.balance,
    'target',g.target,'due',coalesce(to_char(g.due,'YYYY-MM-DD'),''))
    || CASE WHEN g.opening_balance<>0 THEN jsonb_build_object('opening_balance',g.opening_balance) ELSE '{}'::jsonb END
    || CASE WHEN g.goal_mode='payments' THEN jsonb_build_object('goal_mode',g.goal_mode) ELSE '{}'::jsonb END
    ORDER BY g.id),'[]'::jsonb)
  FROM budget_pots_private.goals g WHERE g.household_id=p_house
$$;
DO $patch$
DECLARE
  definition text:=pg_get_functiondef('budget_pots_private.goal_write(uuid,uuid,text,jsonb)'::regprocedure);
  predecessor text[]:=ARRAY[
    'p_data-ARRAY[''title'',''target'',''due'',''opening_balance'']',
    'p_data-ARRAY[''id'',''title'',''target'',''due'']',
    '    IF p_data?''title'' THEN',
    'INSERT INTO budget_pots_private.goals(household_id,id,title,balance,target,due,opening_balance)',
    'VALUES(p_house,v_id+1,v_title,v_amount,coalesce(v_target,0),v_due,v_amount)',
    'due=CASE WHEN p_data?''due'' THEN v_due ELSE g.due END',
    '  INSERT INTO budget_pots_private.goal_requests VALUES(p_house,p_request,v_request,v_result);'
  ];
  replacement text[]:=ARRAY[
    'p_data-ARRAY[''title'',''target'',''due'',''opening_balance'',''goal_mode'']',
    'p_data-ARRAY[''id'',''title'',''target'',''due'',''goal_mode'']',
    $validate$    IF p_data?'goal_mode' AND (jsonb_typeof(p_data->'goal_mode') IS DISTINCT FROM 'string'
      OR p_data->>'goal_mode' NOT IN ('balance','payments')) THEN
      RETURN jsonb_build_object('error','invalid_payload');
    END IF;
    IF p_data?'title' THEN$validate$,
    'INSERT INTO budget_pots_private.goals(household_id,id,title,balance,target,due,opening_balance,goal_mode)',
    'VALUES(p_house,v_id+1,v_title,v_amount,coalesce(v_target,0),v_due,v_amount,coalesce(p_data->>''goal_mode'',''balance''))',
    $edit$due=CASE WHEN p_data?'due' THEN v_due ELSE g.due END,
        goal_mode=coalesce(p_data->>'goal_mode',g.goal_mode)$edit$,
    $result$  IF v_goal.goal_mode='payments' AND v_result?'goal' THEN
    v_result:=jsonb_set(v_result,'{goal,goal_mode}',to_jsonb(v_goal.goal_mode));
  END IF;
  INSERT INTO budget_pots_private.goal_requests VALUES(p_house,p_request,v_request,v_result);$result$
  ];
  expected integer;
BEGIN
  -- Metadata key list occurs twice: general edit and protected opening goal.
  FOR i IN 1..array_length(predecessor,1) LOOP
    expected:=CASE WHEN i=2 THEN 2 ELSE 1 END;
    IF (length(definition)-length(replace(definition,predecessor[i],'')))<>expected*length(predecessor[i]) THEN
      RAISE EXCEPTION 'Unexpected goal writer predecessor at patch %',i;
    END IF;
    definition:=replace(definition,predecessor[i],replacement[i]);
  END LOOP;
  EXECUTE definition;
END $patch$;
NOTIFY pgrst,'reload schema';
COMMIT;
