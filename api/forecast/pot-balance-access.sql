-- Existing keys cannot adjust balances. Explicit opt-in for each short-lived key.
BEGIN;
SET LOCAL lock_timeout='4s';
ALTER TABLE budget_forecast_private.keys ADD COLUMN can_adjust_balance boolean NOT NULL DEFAULT false;
DO $patch$
DECLARE
  definition text:=pg_get_functiondef('budget_forecast_private.authorize(text)'::regprocedure);
  old_scope constant text:='CASE WHEN k.can_manage_pots THEN ARRAY[''pots:manage''] ELSE ARRAY[]::text[] END';
BEGIN
  IF (length(definition)-length(replace(definition,old_scope,'')))<>length(old_scope) THEN
    RAISE EXCEPTION 'Unexpected budget_forecast_private.authorize predecessor';
  END IF;
  EXECUTE replace(definition,old_scope,old_scope||
      ' || CASE WHEN k.can_adjust_balance THEN ARRAY[''pots:balance''] ELSE ARRAY[]::text[] END');
END
$patch$;
COMMIT;
