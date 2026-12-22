-- Existing plans and projection rows retain their original legacy payment objects.
BEGIN;
SET LOCAL lock_timeout='4s';
ALTER TABLE budget_forecast_private.sprints
  ADD CONSTRAINT sprints_payment_forecast_shape CHECK(payment_forecast IS NULL OR jsonb_typeof(payment_forecast) IN('object','array'));
ALTER TABLE budget_forecast_private.sprints DROP CONSTRAINT sprints_payment_forecast_check;
DO $patch$
DECLARE
  definition text:=pg_get_functiondef('budget_forecast_private.publish_sprints()'::regprocedure);
  entrypoint constant text:='    IF s->''payment'' IS NOT NULL AND s->''payment''<>''null''::jsonb THEN';
BEGIN
  IF (length(definition)-length(replace(definition,entrypoint,'')))<>length(entrypoint) THEN
    RAISE EXCEPTION 'Unexpected forecast publication predecessor';
  END IF;
  EXECUTE replace(definition,entrypoint,$many$
    IF s?'payments' THEN
      IF jsonb_typeof(s->'payments') IS DISTINCT FROM 'array'
        OR (s->'payment' IS NOT NULL AND s->'payment'<>'null'::jsonb) THEN
        RAISE EXCEPTION 'invalid_forecast_payments' USING ERRCODE='22023';
      END IF;
      IF jsonb_array_length(s->'payments')>50 THEN
        RAISE EXCEPTION 'invalid_forecast_payments' USING ERRCODE='22023';
      END IF;
      payment:='[]'::jsonb;
      FOR row_item IN SELECT value FROM jsonb_array_elements(s->'payments') LOOP
        IF jsonb_typeof(row_item) IS DISTINCT FROM 'object' OR NOT goal_ids @> jsonb_build_array(row_item->'id') THEN
          RAISE EXCEPTION 'invalid_forecast_goal' USING ERRCODE='22023';
        END IF;
        payment_date:=budget_forecast_private.planned_date(row_item,range_start,range_end);
        amount:=budget_forecast_private.planned_amount(row_item);
        IF amount IS NULL OR amount=0 THEN RAISE EXCEPTION 'invalid_forecast_amount' USING ERRCODE='22023'; END IF;
        payment:=payment||jsonb_build_array(jsonb_build_object('id',row_item->'id','amount',amount,'date',payment_date));
      END LOOP;
      IF payment='[]'::jsonb THEN payment:=NULL; END IF;
    ELSIF s->'payment' IS NOT NULL AND s->'payment'<>'null'::jsonb THEN$many$);
END
$patch$;
COMMIT;
