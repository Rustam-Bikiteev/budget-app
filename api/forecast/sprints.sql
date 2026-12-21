-- Install after forecast/access.sql on a verified environment.
-- Forecast plans and actual transactions have distinct storage.
BEGIN;
CREATE TABLE budget_forecast_private.sprints (
  household_id uuid NOT NULL REFERENCES budget_forecast_private.plans(household_id) ON DELETE CASCADE,
  period_start date NOT NULL,
  period_end date NOT NULL CHECK (period_end >= period_start),
  revision bigint NOT NULL CHECK (revision > 0),
  planned_income numeric(11,2) NOT NULL CHECK (planned_income BETWEEN 0 AND 200000000),
  mandatory_plan numeric(11,2) NOT NULL CHECK (mandatory_plan BETWEEN 0 AND 100000000),
  living_plan numeric(11,2) NOT NULL CHECK (living_plan BETWEEN 0 AND 100000000),
  pot_targets jsonb NOT NULL CHECK (jsonb_typeof(pot_targets)='array'),
  payment_forecast jsonb CHECK (payment_forecast IS NULL OR jsonb_typeof(payment_forecast)='object'),
  PRIMARY KEY(household_id,period_start)
);
ALTER TABLE budget_forecast_private.sprints ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON budget_forecast_private.sprints FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON budget_forecast_private.sprints TO budget_forecast_worker;
CREATE POLICY forecast_worker_sprints ON budget_forecast_private.sprints TO budget_forecast_worker
  USING (true) WITH CHECK (true);
GRANT EXECUTE ON FUNCTION public.budget_is_member(uuid) TO budget_forecast_worker;
GRANT CREATE ON SCHEMA public, budget_forecast_private TO budget_forecast_worker;

CREATE FUNCTION budget_forecast_private.planned_amount(p_line jsonb) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
DECLARE n numeric;
BEGIN
  IF jsonb_typeof(p_line->'amount') IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION 'invalid_forecast_amount' USING ERRCODE='22023';
  END IF;
  n:=(p_line->>'amount')::numeric;
  IF n<0 OR n>100000000 OR trunc(n,2)<>n THEN
    RAISE EXCEPTION 'invalid_forecast_amount' USING ERRCODE='22023';
  END IF;
  RETURN n;
END $$;

CREATE FUNCTION budget_forecast_private.planned_date(p_line jsonb,p_start date,p_end date) RETURNS date
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE d date;
BEGIN
  IF coalesce(p_line->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    RAISE EXCEPTION 'invalid_forecast_date' USING ERRCODE='22023';
  END IF;
  d:=(p_line->>'date')::date;
  IF d NOT BETWEEN p_start AND p_end THEN
    RAISE EXCEPTION 'invalid_forecast_date' USING ERRCODE='22023';
  END IF;
  RETURN d;
END $$;

CREATE FUNCTION budget_forecast_private.publish_sprints() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  today date := (statement_timestamp() AT TIME ZONE 'Europe/Kaliningrad')::date;
  month_start date := date_trunc('month',today)::date;
  next_start date := CASE WHEN extract(day FROM today)<10 THEN month_start+9
                         WHEN extract(day FROM today)<25 THEN month_start+24
                         ELSE (month_start+interval '1 month')::date+9 END;
  range_start date := next_start;
  range_end date;
  s jsonb;
  row_item jsonb;
  contribution jsonb;
  payment jsonb;
  target_rows jsonb;
  goal_ids jsonb;
  pot_id jsonb;
  seen_ids jsonb;
  expected_half int;
  planned_sum numeric;
  amount numeric;
  payment_date date;
BEGIN
  IF NEW.household_id IS DISTINCT FROM OLD.household_id OR NEW.active IS DISTINCT FROM OLD.draft
      OR NEW.active IS NULL OR NEW.draft IS NOT NULL OR NEW.revision<>OLD.revision+1 THEN
    RAISE EXCEPTION 'invalid_forecast_publication' USING ERRCODE='22023';
  END IF;
  IF jsonb_typeof(NEW.active) IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.active)<>6 THEN
    RAISE EXCEPTION 'invalid_forecast_horizon' USING ERRCODE='22023';
  END IF;
  SELECT coalesce(jsonb_agg(g->'id'),'[]'::jsonb) INTO goal_ids
  FROM jsonb_array_elements(budget_pots_private.goals_for(NEW.household_id)) AS goals(g);
  FOR s IN SELECT value FROM jsonb_array_elements(NEW.active) LOOP
    expected_half:=CASE WHEN extract(day FROM range_start)=10 THEN 1 ELSE 2 END;
    range_end:=CASE WHEN expected_half=1 THEN range_start+14
                   ELSE (date_trunc('month',range_start)+interval '1 month')::date+8 END;
    IF s->>'start' IS DISTINCT FROM to_char(range_start,'YYYY-MM-DD') OR
        s->>'end' IS DISTINCT FROM to_char(range_end,'YYYY-MM-DD') OR
        s->'year' IS DISTINCT FROM to_jsonb(extract(year FROM range_start)::int) OR
        s->'month' IS DISTINCT FROM to_jsonb(extract(month FROM range_start)::int) OR
        s->'half' IS DISTINCT FROM to_jsonb(expected_half) THEN
      RAISE EXCEPTION 'invalid_forecast_horizon' USING ERRCODE='22023';
    END IF;
    IF jsonb_typeof(s->'income') IS DISTINCT FROM 'array' OR jsonb_array_length(s->'income')<>2 OR
        jsonb_typeof(s->'contributions') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'invalid_forecast_lines' USING ERRCODE='22023';
    END IF;
    planned_sum:=0;
    FOR row_item IN SELECT value FROM jsonb_array_elements(s->'income') LOOP
      PERFORM budget_forecast_private.planned_date(row_item,range_start,range_end);
      planned_sum:=planned_sum+budget_forecast_private.planned_amount(row_item);
    END LOOP;
    PERFORM budget_forecast_private.planned_date(s->'mandatory',range_start,range_end);
    PERFORM budget_forecast_private.planned_date(s->'living',range_start,range_end);
    PERFORM budget_forecast_private.planned_date(jsonb_build_object('date',s->'transferDate'),range_start,range_end);

    target_rows:='[]'::jsonb;
    seen_ids:='[]'::jsonb;
    FOR contribution IN SELECT value FROM jsonb_array_elements(s->'contributions') LOOP
      pot_id:=jsonb_build_array(contribution->'id');
      IF NOT goal_ids @> pot_id OR seen_ids @> pot_id THEN
        RAISE EXCEPTION 'invalid_forecast_goal' USING ERRCODE='22023';
      END IF;
      seen_ids:=seen_ids||pot_id;
      amount:=budget_forecast_private.planned_amount(contribution);
      target_rows:=target_rows||jsonb_build_array(jsonb_build_object('id',contribution->'id','amount',amount));
    END LOOP;

    payment:=NULL;
    IF s->'payment' IS NOT NULL AND s->'payment'<>'null'::jsonb THEN
      IF NOT goal_ids @> jsonb_build_array(s->'payment'->'id') THEN
        RAISE EXCEPTION 'invalid_forecast_goal' USING ERRCODE='22023';
      END IF;
      payment_date:=budget_forecast_private.planned_date(s->'payment',range_start,range_end);
      amount:=budget_forecast_private.planned_amount(s->'payment');
      IF amount=0 THEN RAISE EXCEPTION 'invalid_forecast_amount' USING ERRCODE='22023'; END IF;
      payment:=jsonb_build_object('id',s->'payment'->'id','amount',amount,'date',payment_date);
    END IF;

    INSERT INTO budget_forecast_private.sprints AS target
      (household_id,period_start,period_end,revision,planned_income,mandatory_plan,living_plan,pot_targets,payment_forecast)
      VALUES(NEW.household_id,range_start,range_end,NEW.revision,planned_sum,
        budget_forecast_private.planned_amount(s->'mandatory'),budget_forecast_private.planned_amount(s->'living'),
        target_rows,payment)
      ON CONFLICT(household_id,period_start) DO UPDATE SET
        period_end=excluded.period_end, revision=excluded.revision, planned_income=excluded.planned_income,
        mandatory_plan=excluded.mandatory_plan, living_plan=excluded.living_plan, pot_targets=excluded.pot_targets,
        payment_forecast=excluded.payment_forecast;
    range_start:=range_end+1;
  END LOOP;
  -- Replace future publications outside the new horizon; history and current stay put.
  DELETE FROM budget_forecast_private.sprints
    WHERE household_id=NEW.household_id AND period_start>today AND
      (period_start<next_start OR period_start>=range_start);
  RETURN NEW;
END $$;

ALTER FUNCTION budget_forecast_private.planned_amount(jsonb) OWNER TO budget_forecast_worker;
ALTER FUNCTION budget_forecast_private.planned_date(jsonb,date,date) OWNER TO budget_forecast_worker;
ALTER FUNCTION budget_forecast_private.publish_sprints() OWNER TO budget_forecast_worker;
REVOKE ALL ON FUNCTION budget_forecast_private.planned_amount(jsonb),
  budget_forecast_private.planned_date(jsonb,date,date), budget_forecast_private.publish_sprints()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER forecast_publish_active AFTER UPDATE OF active ON budget_forecast_private.plans
  FOR EACH ROW WHEN (OLD.active IS DISTINCT FROM NEW.active)
  EXECUTE FUNCTION budget_forecast_private.publish_sprints();

CREATE FUNCTION public.budget_forecast_sprint(p_house uuid,p_start date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
  IF p_house IS NULL OR NOT public.budget_is_member(p_house) THEN
    RAISE EXCEPTION 'not_member' USING ERRCODE='42501';
  END IF;
  SELECT jsonb_build_object('revision',s.revision,'periodStart',s.period_start,'periodEnd',s.period_end,
    'plannedIncome',s.planned_income,'mandatoryPlan',s.mandatory_plan,'livingPlan',s.living_plan,
    'potTargets',s.pot_targets,'paymentForecast',s.payment_forecast)
    INTO result FROM budget_forecast_private.sprints s
    WHERE s.household_id=p_house AND s.period_start=p_start;
  RETURN result;
END $$;
ALTER FUNCTION public.budget_forecast_sprint(uuid,date) OWNER TO budget_forecast_worker;
REVOKE CREATE ON SCHEMA public, budget_forecast_private FROM budget_forecast_worker;
REVOKE ALL ON FUNCTION public.budget_forecast_sprint(uuid,date) FROM PUBLIC, anon, authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.budget_forecast_sprint(uuid,date) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
