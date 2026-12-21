-- Optional, empty-on-install baseline storage. Not a live cutover or writers.
BEGIN;
SET LOCAL lock_timeout = '4s';
CREATE SCHEMA budget_pots_private;
REVOKE ALL ON SCHEMA budget_pots_private FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE budget_pots_private.cutovers (
  household_id uuid PRIMARY KEY REFERENCES public.households(id) ON DELETE CASCADE,
  cutoff date NOT NULL CHECK (extract(day FROM cutoff) IN (10,25))
);
CREATE TABLE budget_pots_private.goals (
  household_id uuid NOT NULL REFERENCES budget_pots_private.cutovers(household_id) ON DELETE CASCADE,
  id integer NOT NULL CHECK (id>0),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 60),
  balance numeric NOT NULL CHECK (balance>=0 AND balance<'Infinity'::numeric AND balance=round(balance,2)),
  target numeric NOT NULL DEFAULT 0 CHECK (target>=0 AND target<'Infinity'::numeric AND target=round(target,2)),
  due date,
  PRIMARY KEY (household_id,id)
);
ALTER TABLE budget_pots_private.cutovers ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_pots_private.goals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA budget_pots_private FROM PUBLIC, anon, authenticated, service_role;

CREATE ROLE budget_pots_worker NOLOGIN NOINHERIT NOBYPASSRLS;
GRANT budget_pots_worker TO postgres;
GRANT USAGE, CREATE ON SCHEMA budget_pots_private TO budget_pots_worker;
GRANT USAGE ON SCHEMA public TO budget_pots_worker;
GRANT SELECT, INSERT ON budget_pots_private.cutovers, budget_pots_private.goals TO budget_pots_worker;
CREATE POLICY worker_cutovers_read ON budget_pots_private.cutovers FOR SELECT TO budget_pots_worker USING (true);
CREATE POLICY worker_cutovers_write ON budget_pots_private.cutovers FOR INSERT TO budget_pots_worker WITH CHECK (true);
CREATE POLICY worker_goals_read ON budget_pots_private.goals FOR SELECT TO budget_pots_worker USING (true);
CREATE POLICY worker_goals_write ON budget_pots_private.goals FOR INSERT TO budget_pots_worker WITH CHECK (true);
GRANT SELECT (id), UPDATE (id) ON public.households TO budget_pots_worker;
GRANT SELECT (household_id,year,month,half,saved,savings_opening_balance) ON public.months TO budget_pots_worker;
CREATE POLICY budget_pots_read_households ON public.households FOR SELECT TO budget_pots_worker USING (true);
-- A row lock needs UPDATE privilege; the RLS WITH CHECK prevents legacy DML.
CREATE POLICY budget_pots_lock_households ON public.households FOR UPDATE TO budget_pots_worker USING (true) WITH CHECK (false);
CREATE POLICY budget_pots_read_months ON public.months FOR SELECT TO budget_pots_worker USING (true);

CREATE FUNCTION budget_pots_private.goals_for(p_house uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',g.id,'title',g.title,'balance',g.balance,
    'target',g.target,'due',coalesce(to_char(g.due,'YYYY-MM-DD'),'')) ORDER BY g.id),'[]'::jsonb)
  FROM budget_pots_private.goals g WHERE g.household_id=p_house
$$;
CREATE FUNCTION budget_pots_private.init(p_house uuid, p_cutover date) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  prior date; opening numeric;
  r record;
  cutoff_year integer; cutoff_month integer; cutoff_half integer;
BEGIN
  IF p_house IS NULL OR p_cutover IS NULL OR NOT isfinite(p_cutover)
    OR extract(year FROM p_cutover) NOT BETWEEN 1900 AND 9999
    OR extract(day FROM p_cutover) NOT IN (10,25)
    OR p_cutover>(statement_timestamp() AT TIME ZONE 'Europe/Kaliningrad')::date THEN
    RETURN jsonb_build_object('error','invalid_cutover');
  END IF;
  -- Same household row/serialization boundary as legacy budget_mutate.
  PERFORM h.id FROM public.households h WHERE h.id=p_house FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
  SELECT c.cutoff INTO prior FROM budget_pots_private.cutovers c WHERE c.household_id=p_house;
  IF FOUND THEN
    IF prior<>p_cutover THEN RETURN jsonb_build_object('error','cutover_already_initialized'); END IF;
    RETURN jsonb_build_object('cutover',prior,'goals',budget_pots_private.goals_for(p_house));
  END IF;
  cutoff_year:=extract(year FROM p_cutover);
  cutoff_month:=extract(month FROM p_cutover);
  cutoff_half:=CASE WHEN extract(day FROM p_cutover)=10 THEN 1 ELSE 2 END;
  -- Preserve the latest signed correction even when zero, then include facts
  -- from that same period, not from before it or after the cutoff.
  opening:=0;
  FOR r IN
    SELECT m.saved,m.savings_opening_balance FROM public.months m
      WHERE m.household_id=p_house AND (m.year,m.month,m.half)<=(cutoff_year,cutoff_month,cutoff_half)
      ORDER BY m.year,m.month,m.half
  LOOP
    opening:=coalesce(r.savings_opening_balance,opening)+r.saved;
  END LOOP;
  IF opening<0 THEN RETURN jsonb_build_object('error','negative_legacy_balance'); END IF;
  INSERT INTO budget_pots_private.cutovers(household_id,cutoff) VALUES(p_house,p_cutover);
  INSERT INTO budget_pots_private.goals(household_id,id,title,balance) VALUES(p_house,1,'Без цели',opening);
  RETURN jsonb_build_object('cutover',p_cutover,'goals',budget_pots_private.goals_for(p_house));
END $$;

ALTER FUNCTION budget_pots_private.goals_for(uuid) OWNER TO budget_pots_worker;
ALTER FUNCTION budget_pots_private.init(uuid,date) OWNER TO budget_pots_worker;
REVOKE CREATE ON SCHEMA budget_pots_private FROM budget_pots_worker;
REVOKE ALL ON FUNCTION budget_pots_private.goals_for(uuid),budget_pots_private.init(uuid,date) FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA budget_pots_private TO service_role;
GRANT EXECUTE ON FUNCTION budget_pots_private.goals_for(uuid),budget_pots_private.init(uuid,date) TO service_role;

CREATE FUNCTION public.budget_pots_list(p_house uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog
AS $$ SELECT budget_pots_private.goals_for(p_house) $$;
CREATE FUNCTION public.budget_pots_init(p_house uuid,p_cutover date) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = pg_catalog
AS $$ SELECT budget_pots_private.init(p_house,p_cutover) $$;
REVOKE ALL ON FUNCTION public.budget_pots_list(uuid),public.budget_pots_init(uuid,date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.budget_pots_list(uuid),public.budget_pots_init(uuid,date) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
