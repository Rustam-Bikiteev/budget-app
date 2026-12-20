BEGIN;
SET LOCAL lock_timeout = '4s';
CREATE SCHEMA budget_dot_write;
REVOKE ALL ON SCHEMA budget_dot_write FROM PUBLIC, anon, authenticated;
CREATE ROLE budget_dot_writer_role NOLOGIN NOINHERIT NOBYPASSRLS;
GRANT budget_dot_writer_role TO postgres WITH SET TRUE;
GRANT USAGE, CREATE ON SCHEMA budget_dot_write TO budget_dot_writer_role;

CREATE TABLE budget_dot_write.binding (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE
);
CREATE TABLE budget_dot_write.keys (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  scope text NOT NULL CHECK (scope IN ('purchase','amounts')),
  issued_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '3 minutes')
);
CREATE TABLE budget_dot_write.receipts (
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  intent jsonb NOT NULL,
  receipt jsonb NOT NULL,
  PRIMARY KEY (household_id,request_id)
);
ALTER TABLE budget_dot_write.binding ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_dot_write.keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_dot_write.receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA budget_dot_write FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON budget_dot_write.binding, budget_dot_write.keys, budget_dot_write.receipts TO budget_dot_writer_role;
GRANT INSERT ON budget_dot_write.receipts TO budget_dot_writer_role;
CREATE POLICY dot_writer_binding ON budget_dot_write.binding FOR SELECT TO budget_dot_writer_role USING (true);
CREATE POLICY dot_writer_keys ON budget_dot_write.keys FOR SELECT TO budget_dot_writer_role USING (true);
CREATE POLICY dot_writer_receipts_read ON budget_dot_write.receipts FOR SELECT TO budget_dot_writer_role
  USING (household_id = (SELECT household_id FROM budget_dot_write.binding));
CREATE POLICY dot_writer_receipts_store ON budget_dot_write.receipts FOR INSERT TO budget_dot_writer_role
  WITH CHECK (household_id = (SELECT household_id FROM budget_dot_write.binding));

GRANT USAGE ON SCHEMA public TO budget_dot_writer_role;
GRANT SELECT (id,household_id,month_id,type,is_reserve,category,name,planned,actual,revision),
  UPDATE (planned,actual,revision) ON public.entries TO budget_dot_writer_role;
GRANT SELECT (id,household_id,year,month,half,revision), UPDATE (revision) ON public.months TO budget_dot_writer_role;
CREATE POLICY budget_dot_write_entries_read ON public.entries FOR SELECT TO budget_dot_writer_role
  USING (household_id = (SELECT household_id FROM budget_dot_write.binding) AND type='planned' AND NOT is_reserve);
CREATE POLICY budget_dot_write_entries_save ON public.entries FOR UPDATE TO budget_dot_writer_role
  USING (household_id = (SELECT household_id FROM budget_dot_write.binding) AND type='planned' AND NOT is_reserve)
  WITH CHECK (household_id = (SELECT household_id FROM budget_dot_write.binding) AND type='planned' AND NOT is_reserve);
CREATE POLICY budget_dot_write_months_read ON public.months FOR SELECT TO budget_dot_writer_role
  USING (household_id = (SELECT household_id FROM budget_dot_write.binding));
CREATE POLICY budget_dot_write_months_revision ON public.months FOR UPDATE TO budget_dot_writer_role
  USING (household_id = (SELECT household_id FROM budget_dot_write.binding))
  WITH CHECK (household_id = (SELECT household_id FROM budget_dot_write.binding));

-- Preserve the UI RPC's lock order. This helper locks the single bound house
-- and cannot update it. It is not exposed and the writer cannot change binding.
CREATE FUNCTION budget_dot_write.lock_house(p_house uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$
  SELECT true FROM public.households h JOIN budget_dot_write.binding b ON b.household_id=h.id
  WHERE h.id=p_house FOR UPDATE OF h FOR SHARE OF b;
$$;
REVOKE ALL ON FUNCTION budget_dot_write.lock_house(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION budget_dot_write.lock_house(uuid) TO budget_dot_writer_role;

-- The caller cannot supply a family, actor, arbitrary operation or extra fields.
-- Conflict is a returned result rather than a retryable database exception.
CREATE FUNCTION budget_dot_write.apply(p_digest text, p_scope text, p_entry bigint,
  p_revision bigint, p_request uuid, p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  house uuid; allowed_scope text; intent jsonb; previous budget_dot_write.receipts;
  e record; m record; item jsonb; result jsonb;
  next_plan numeric; next_actual numeric; k text; v numeric;
BEGIN
  SELECT scope INTO allowed_scope FROM budget_dot_write.keys
    WHERE digest=p_digest AND issued_at <= statement_timestamp() AND expires_at > statement_timestamp();
  SELECT household_id INTO house FROM budget_dot_write.binding;
  IF allowed_scope IS NULL OR house IS NULL THEN RETURN jsonb_build_object('error','unauthenticated'); END IF;
  IF allowed_scope IS DISTINCT FROM p_scope THEN RETURN jsonb_build_object('error','scope_denied'); END IF;

  -- Both request fields null means a read-only quote. Mixed modes fail closed.
  IF p_request IS NULL AND p_revision IS NULL AND p_payload IS NULL THEN
    SELECT e0.id,e0.month_id,e0.name,e0.category,e0.planned,e0.actual,e0.revision,
      m0.year,m0.month,m0.half INTO e
      FROM public.entries e0 JOIN public.months m0 ON m0.id=e0.month_id AND m0.household_id=e0.household_id
      WHERE e0.id=p_entry AND e0.household_id=house;
    IF NOT FOUND OR (p_scope='purchase' AND e.planned<=0) THEN RETURN jsonb_build_object('error','not_found'); END IF;
    RETURN jsonb_build_object('row',to_jsonb(e));
  END IF;
  IF p_request IS NULL OR p_revision IS NULL OR p_revision<1 OR p_payload IS NULL
      OR jsonb_typeof(p_payload)<>'object' OR p_payload='{}'::jsonb
      OR p_scope NOT IN ('amounts','purchase') THEN
    RETURN jsonb_build_object('error','invalid_payload');
  END IF;

  FOR k IN SELECT jsonb_object_keys(p_payload) LOOP
    IF (p_scope='amounts' AND k NOT IN ('planned','actual'))
       OR (p_scope='purchase' AND k NOT IN ('amount','actual_before'))
       OR jsonb_typeof(p_payload->k)<>'number' THEN
      RETURN jsonb_build_object('error','invalid_payload');
    END IF;
    v := (p_payload->>k)::numeric;
    IF v<0 OR v>1000000000000 OR v<>round(v,2) THEN RETURN jsonb_build_object('error','invalid_amount'); END IF;
  END LOOP;
  IF p_scope='purchase' AND (NOT (p_payload ?& ARRAY['amount','actual_before']) OR (p_payload->>'amount')::numeric<=0) THEN
    RETURN jsonb_build_object('error','invalid_amount');
  END IF;

  IF NOT coalesce(budget_dot_write.lock_house(house), false)
     OR NOT EXISTS (SELECT FROM budget_dot_write.keys WHERE digest=p_digest AND expires_at>clock_timestamp()) THEN
    RETURN jsonb_build_object('error','unauthenticated');
  END IF;
  intent := jsonb_build_object('scope',p_scope,'entry',p_entry,'revision',p_revision,'payload',p_payload);
  SELECT * INTO previous FROM budget_dot_write.receipts WHERE household_id=house AND request_id=p_request;
  IF FOUND THEN
    IF previous.intent<>intent THEN RETURN jsonb_build_object('error','request_mismatch'); END IF;
    RETURN previous.receipt;
  END IF;
  SELECT id,month_id,planned,actual,revision INTO e FROM public.entries
    WHERE id=p_entry AND household_id=house FOR UPDATE;
  IF NOT FOUND OR (p_scope='purchase' AND e.planned<=0) THEN RETURN jsonb_build_object('error','not_found'); END IF;
  IF e.revision IS DISTINCT FROM p_revision OR (p_scope='purchase' AND e.actual<>(p_payload->>'actual_before')::numeric) THEN
    RETURN jsonb_build_object('error','revision_conflict');
  END IF;
  PERFORM 1 FROM public.months WHERE id=e.month_id AND household_id=house FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
  next_plan := coalesce((p_payload->>'planned')::numeric,e.planned);
  next_actual := CASE WHEN p_scope='purchase' THEN e.actual+(p_payload->>'amount')::numeric
    ELSE coalesce((p_payload->>'actual')::numeric,e.actual) END;
  IF next_actual>1000000000000 THEN RETURN jsonb_build_object('error','invalid_amount'); END IF;
  UPDATE public.entries AS x SET planned=next_plan,actual=next_actual,revision=x.revision+1
    WHERE x.id=e.id AND x.household_id=house
    RETURNING jsonb_build_object('id',x.id,'category',x.category,'name',x.name,
      'planned',x.planned,'actual',x.actual,'revision',x.revision) INTO item;
  IF NOT FOUND THEN RAISE EXCEPTION 'write_scope_changed'; END IF;
  UPDATE public.months AS x SET revision=x.revision+1 WHERE x.id=e.month_id AND x.household_id=house
    RETURNING x.id,x.year,x.month,x.half,x.revision INTO m;
  IF NOT FOUND THEN RAISE EXCEPTION 'write_scope_changed'; END IF;
  result:=jsonb_build_object('row',item,'period',to_jsonb(m));
  INSERT INTO budget_dot_write.receipts VALUES(house,p_request,intent,result);
  RETURN result;
END $$;
ALTER FUNCTION budget_dot_write.apply(text,text,bigint,bigint,uuid,jsonb) OWNER TO budget_dot_writer_role;
REVOKE CREATE ON SCHEMA budget_dot_write FROM budget_dot_writer_role;
REVOKE ALL ON FUNCTION budget_dot_write.apply(text,text,bigint,bigint,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA budget_dot_write TO service_role;
GRANT EXECUTE ON FUNCTION budget_dot_write.apply(text,text,bigint,bigint,uuid,jsonb) TO service_role;

CREATE FUNCTION public.budget_dot_write_entry(p_digest text,p_scope text,p_entry bigint,
  p_revision bigint,p_request uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$ SELECT budget_dot_write.apply(p_digest,p_scope,p_entry,p_revision,p_request,p_payload) $$;
REVOKE ALL ON FUNCTION public.budget_dot_write_entry(text,text,bigint,bigint,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.budget_dot_write_entry(text,text,bigint,bigint,uuid,jsonb) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
