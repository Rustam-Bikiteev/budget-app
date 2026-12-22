-- Install after goal-balance.sql. Reset the metadata only; never change money.
BEGIN;
SET LOCAL lock_timeout='4s';
DO $patch$
DECLARE
  definition text:=pg_get_functiondef('budget_pots_private.goal_write(uuid,uuid,text,jsonb)'::regprocedure);
  action_list constant text:='p_action NOT IN (''create'',''edit'',''transfer'',''adjust_balance'',''set_opening'')';
  branch constant text:='  ELSIF p_action=''set_opening'' THEN';
  delta constant text:='    to_balance:=v_goal.balance+v_amount-v_goal.opening_balance;';
BEGIN
  IF (length(definition)-length(replace(definition,action_list,'')))<>length(action_list)
    OR (length(definition)-length(replace(definition,branch,'')))<>length(branch)
    OR (length(definition)-length(replace(definition,delta,'')))<>length(delta) THEN
    RAISE EXCEPTION 'Unexpected budget_pots_private.goal_write predecessor';
  END IF;
  definition:=replace(definition,action_list,'p_action NOT IN (''create'',''edit'',''transfer'',''adjust_balance'',''set_opening'',''reset_opening'')');
  definition:=replace(definition,branch,'  ELSIF p_action IN (''set_opening'',''reset_opening'') THEN');
  EXECUTE replace(definition,delta,$reset$
    IF p_action='reset_opening' AND v_amount<>0 THEN RETURN jsonb_build_object('error','invalid_payload'); END IF;
    to_balance:=CASE WHEN p_action='reset_opening' THEN v_goal.balance ELSE v_goal.balance+v_amount-v_goal.opening_balance END;$reset$);
END
$patch$;
COMMIT;
