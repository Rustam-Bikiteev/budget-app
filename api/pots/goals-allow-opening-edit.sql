-- Apply after goals.sql. Only enable metadata edits; keep pot 1 and all references.
BEGIN;
SET LOCAL lock_timeout='4s';
DO $patch$
DECLARE
  definition text:=pg_get_functiondef('budget_pots_private.goal_write(uuid,uuid,text,jsonb)'::regprocedure);
  guard constant text:='      IF v_id=1 THEN RETURN jsonb_build_object(''error'',''protected_goal''); END IF;';
BEGIN
  IF (length(definition)-length(replace(definition,guard,'')))<>length(guard) THEN
    RAISE EXCEPTION 'Unexpected budget_pots_private.goal_write predecessor';
  END IF;
  EXECUTE replace(definition,guard,'');
END
$patch$;
COMMIT;
