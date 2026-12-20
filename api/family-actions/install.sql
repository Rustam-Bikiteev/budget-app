BEGIN;
SET LOCAL lock_timeout='4s';
CREATE SCHEMA budget_dot_actions;
REVOKE ALL ON SCHEMA budget_dot_actions FROM PUBLIC, anon, authenticated;
CREATE ROLE budget_dot_actions_role NOLOGIN NOINHERIT NOBYPASSRLS;
GRANT budget_dot_actions_role TO postgres WITH SET TRUE;
GRANT USAGE, CREATE ON SCHEMA budget_dot_actions TO budget_dot_actions_role;
CREATE TABLE budget_dot_actions.binding (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE
);
CREATE TABLE budget_dot_actions.keys (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  scope text NOT NULL CHECK (scope IN ('undo','new_expense','payment','reallocate')),
  issued_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL CHECK (expires_at>issued_at AND expires_at<=issued_at+interval '3 minutes')
);
CREATE TABLE budget_dot_actions.receipts (
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  intent jsonb NOT NULL,
  receipt jsonb NOT NULL,
  undo_of uuid,
  PRIMARY KEY(household_id,request_id),
  UNIQUE(household_id,undo_of)
);
ALTER TABLE budget_dot_actions.binding ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_dot_actions.keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_dot_actions.receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA budget_dot_actions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON budget_dot_actions.binding,budget_dot_actions.keys,budget_dot_actions.receipts TO budget_dot_actions_role;
GRANT INSERT ON budget_dot_actions.receipts TO budget_dot_actions_role;
CREATE POLICY dot_actions_binding ON budget_dot_actions.binding FOR SELECT TO budget_dot_actions_role USING (true);
CREATE POLICY dot_actions_keys ON budget_dot_actions.keys FOR SELECT TO budget_dot_actions_role USING (true);
CREATE POLICY dot_actions_receipt_read ON budget_dot_actions.receipts FOR SELECT TO budget_dot_actions_role
  USING (household_id=(SELECT household_id FROM budget_dot_actions.binding));
CREATE POLICY dot_actions_receipt_insert ON budget_dot_actions.receipts FOR INSERT TO budget_dot_actions_role
  WITH CHECK (household_id=(SELECT household_id FROM budget_dot_actions.binding));

GRANT USAGE ON SCHEMA budget_dot_write,public TO budget_dot_actions_role;
GRANT EXECUTE ON FUNCTION budget_dot_write.lock_house(uuid) TO budget_dot_actions_role;
GRANT SELECT ON budget_dot_write.receipts TO budget_dot_actions_role;
CREATE POLICY dot_actions_purchase_read ON budget_dot_write.receipts FOR SELECT TO budget_dot_actions_role
  USING (household_id=(SELECT household_id FROM budget_dot_actions.binding) AND intent->>'scope'='purchase');

GRANT SELECT (id,settings) ON public.households TO budget_dot_actions_role;
GRANT SELECT (id,household_id,year,month,half,revision),UPDATE (revision) ON public.months TO budget_dot_actions_role;
GRANT SELECT (id,household_id,month_id,type,is_reserve,name,category,planned,actual,revision),
  UPDATE (planned,actual,revision),
  INSERT (household_id,month_id,type,name,category,planned,actual)
  ON public.entries TO budget_dot_actions_role;
CREATE POLICY dot_actions_house_read ON public.households FOR SELECT TO budget_dot_actions_role
  USING (id=(SELECT household_id FROM budget_dot_actions.binding));
CREATE POLICY dot_actions_month_read ON public.months FOR SELECT TO budget_dot_actions_role
  USING (household_id=(SELECT household_id FROM budget_dot_actions.binding));
CREATE POLICY dot_actions_month_revision ON public.months FOR UPDATE TO budget_dot_actions_role
  USING (household_id=(SELECT household_id FROM budget_dot_actions.binding))
  WITH CHECK (household_id=(SELECT household_id FROM budget_dot_actions.binding));
CREATE POLICY dot_actions_entry_read ON public.entries FOR SELECT TO budget_dot_actions_role
  USING (household_id=(SELECT household_id FROM budget_dot_actions.binding) AND NOT is_reserve);
CREATE POLICY dot_actions_entry_save ON public.entries FOR UPDATE TO budget_dot_actions_role
  USING (household_id=(SELECT household_id FROM budget_dot_actions.binding) AND NOT is_reserve)
  WITH CHECK (household_id=(SELECT household_id FROM budget_dot_actions.binding) AND NOT is_reserve);
CREATE POLICY dot_actions_entry_insert ON public.entries FOR INSERT TO budget_dot_actions_role
  WITH CHECK (household_id=(SELECT household_id FROM budget_dot_actions.binding) AND type='planned' AND NOT is_reserve);

CREATE FUNCTION budget_dot_actions.amount(value jsonb) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path=''
AS $$ SELECT CASE WHEN jsonb_typeof(value)='number' THEN
  CASE WHEN value::numeric BETWEEN 0 AND 1000000000000 AND value::numeric=round(value::numeric,2)
  THEN value::numeric END END $$;
CREATE FUNCTION budget_dot_actions.id(value jsonb) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=''
AS $$ SELECT CASE WHEN jsonb_typeof(value)='number' AND value::text ~ '^[1-9][0-9]{0,15}$'
  THEN CASE WHEN value::numeric<=9007199254740991 THEN value::bigint END END $$;

CREATE FUNCTION budget_dot_actions.apply(p_digest text,p_scope text,p_request uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  house uuid; allowed_scope text; request jsonb; saved budget_dot_actions.receipts;
  previous budget_dot_write.receipts; undone uuid;
  a record; b record; period jsonb; result jsonb; item jsonb; peer jsonb;
  m_id bigint; entry_id bigint; expected bigint; amount numeric; new_value numeric;
  p_year integer; p_month integer; p_half integer; cat text; label text; mode text;
BEGIN
  SELECT household_id INTO house FROM budget_dot_actions.binding;
  SELECT scope INTO allowed_scope FROM budget_dot_actions.keys
    WHERE digest=p_digest AND issued_at<=statement_timestamp() AND expires_at>statement_timestamp();
  IF house IS NULL OR allowed_scope IS NULL THEN RETURN jsonb_build_object('error','unauthenticated'); END IF;
  IF allowed_scope IS DISTINCT FROM p_scope THEN RETURN jsonb_build_object('error','scope_denied'); END IF;
  IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN RETURN jsonb_build_object('error','invalid_payload'); END IF;

  IF p_request IS NULL THEN
    entry_id:=budget_dot_actions.id(p_payload->'id');
    IF entry_id IS NULL OR p_payload-ARRAY['id']<>'{}'::jsonb OR p_scope NOT IN ('payment','reallocate') THEN
      RETURN jsonb_build_object('error','invalid_payload');
    END IF;
    SELECT e.id,e.name,e.category,e.type,e.planned,e.actual,e.revision,e.month_id,m.year,m.month,m.half INTO a
    FROM public.entries e JOIN public.months m ON m.id=e.month_id AND m.household_id=e.household_id
    WHERE e.id=entry_id AND e.household_id=house AND NOT e.is_reserve
      AND e.type=CASE WHEN p_scope='payment' THEN 'mandatory' ELSE 'planned' END;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
    RETURN jsonb_build_object('row',to_jsonb(a));
  END IF;

  -- Same ordering as the live Budget: lock the family before finance rows.
  IF NOT coalesce(budget_dot_write.lock_house(house),false) OR
     NOT EXISTS (SELECT FROM budget_dot_actions.keys WHERE digest=p_digest AND expires_at>clock_timestamp()) THEN
    RETURN jsonb_build_object('error','unauthenticated');
  END IF;
  request:=jsonb_build_object('scope',p_scope,'payload',p_payload);
  SELECT * INTO saved FROM budget_dot_actions.receipts WHERE household_id=house AND request_id=p_request;
  IF FOUND THEN
    IF saved.intent<>request THEN RETURN jsonb_build_object('error','request_mismatch'); END IF;
    RETURN saved.receipt;
  END IF;

  IF p_scope='undo' THEN
    IF p_payload-ARRAY['of']<>'{}'::jsonb OR coalesce(p_payload->>'of','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
      RETURN jsonb_build_object('error','invalid_payload');
    END IF;
    undone:=(p_payload->>'of')::uuid;
    SELECT * INTO previous FROM budget_dot_write.receipts
      WHERE household_id=house AND request_id=undone AND intent->>'scope'='purchase';
    IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
    IF EXISTS (SELECT FROM budget_dot_actions.receipts WHERE household_id=house AND undo_of=undone) THEN
      RETURN jsonb_build_object('error','already_undone');
    END IF;
    entry_id:=(previous.receipt#>>'{row,id}')::bigint;
    SELECT id,month_id,revision,actual INTO a FROM public.entries
      WHERE id=entry_id AND household_id=house AND type='planned' AND NOT is_reserve FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
    IF a.revision IS DISTINCT FROM (previous.receipt#>>'{row,revision}')::bigint OR
       a.actual IS DISTINCT FROM (previous.receipt#>>'{row,actual}')::numeric THEN
      RETURN jsonb_build_object('error','revision_conflict');
    END IF;
    new_value:=(previous.intent#>>'{payload,actual_before}')::numeric;
    m_id:=a.month_id;
    UPDATE public.entries e SET actual=new_value,revision=e.revision+1
      WHERE id=entry_id AND household_id=house
      RETURNING jsonb_build_object('id',id,'name',name,'planned',planned,'actual',actual,'revision',revision) INTO item;

  ELSIF p_scope='new_expense' THEN
    amount:=budget_dot_actions.amount(p_payload->'amount');
    mode:=p_payload->>'mode'; cat:=p_payload->>'category'; label:=btrim(p_payload->>'name');
    IF p_payload-ARRAY['year','month','half','category','name','mode','amount']<>'{}'::jsonb OR
       NOT (p_payload ?& ARRAY['year','month','half','category','name','mode','amount']) OR
       amount IS NULL OR amount<=0 OR coalesce(mode,'') NOT IN ('planned','unplanned') OR
       jsonb_typeof(p_payload->'name') IS DISTINCT FROM 'string' OR jsonb_typeof(p_payload->'category') IS DISTINCT FROM 'string' OR
       coalesce(length(label),0) NOT BETWEEN 1 AND 500 OR coalesce(length(cat),0) NOT BETWEEN 1 AND 100 OR
       coalesce(p_payload->>'year','') !~ '^[2-9][0-9]{3}$' OR coalesce(p_payload->>'month','') !~ '^([1-9]|1[0-2])$'
       OR coalesce(p_payload->>'half','') !~ '^[12]$' THEN RETURN jsonb_build_object('error','invalid_payload'); END IF;
    p_year:=(p_payload->>'year')::int; p_month:=(p_payload->>'month')::int; p_half:=(p_payload->>'half')::int;
    SELECT id INTO m_id FROM public.months
      WHERE household_id=house AND year=p_year AND month=p_month AND half=p_half FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
    IF NOT EXISTS (SELECT FROM public.households h,jsonb_array_elements(h.settings->'categories') c
      WHERE h.id=house AND c->>'id'=cat) THEN RETURN jsonb_build_object('error','category_not_found'); END IF;
    IF EXISTS (SELECT FROM public.entries e WHERE e.household_id=house AND e.month_id=m_id
      AND e.type='planned' AND e.category=cat AND lower(btrim(e.name))=lower(label)) THEN
      RETURN jsonb_build_object('error','entry_exists');
    END IF;
    INSERT INTO public.entries(household_id,month_id,type,name,category,planned,actual)
      VALUES(house,m_id,'planned',label,cat,amount,CASE WHEN mode='planned' THEN 0 ELSE amount END)
      RETURNING jsonb_build_object('id',id,'name',name,'planned',planned,'actual',actual,'revision',revision) INTO item;

  ELSIF p_scope='payment' THEN
    entry_id:=budget_dot_actions.id(p_payload->'id'); expected:=budget_dot_actions.id(p_payload->'revision');
    IF entry_id IS NULL OR expected IS NULL OR p_payload-ARRAY['id','revision','paid','actual']<>'{}'::jsonb OR
       (p_payload?'paid')=(p_payload?'actual') OR
       (p_payload?'paid' AND jsonb_typeof(p_payload->'paid') IS DISTINCT FROM 'boolean') OR
       (p_payload?'actual' AND budget_dot_actions.amount(p_payload->'actual') IS NULL) THEN
      RETURN jsonb_build_object('error','invalid_payload');
    END IF;
    SELECT id,month_id,revision,planned,actual INTO a FROM public.entries
      WHERE id=entry_id AND household_id=house AND type='mandatory' AND NOT is_reserve FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
    IF a.revision<>expected THEN RETURN jsonb_build_object('error','revision_conflict'); END IF;
    IF p_payload?'paid' AND (p_payload->>'paid')::boolean AND a.planned<=0 THEN
      RETURN jsonb_build_object('error','payment_needs_amount');
    END IF;
    IF p_payload?'paid' THEN
      new_value:=CASE WHEN (p_payload->>'paid')::boolean THEN greatest(a.planned,a.actual) ELSE 0 END;
    ELSE new_value:=budget_dot_actions.amount(p_payload->'actual'); END IF;
    m_id:=a.month_id;
    UPDATE public.entries e SET actual=new_value,revision=e.revision+1
      WHERE id=entry_id AND household_id=house
      RETURNING jsonb_build_object('id',id,'name',name,'planned',planned,'actual',actual,'revision',revision,
        'paid',planned>0 AND actual>=planned,'remaining',greatest(planned-actual,0)) INTO item;

  ELSIF p_scope='reallocate' THEN
    amount:=budget_dot_actions.amount(p_payload->'amount');
    IF amount IS NULL OR amount<=0 OR p_payload-ARRAY['from_id','to_id','from_revision','to_revision','amount']<>'{}'::jsonb OR
       budget_dot_actions.id(p_payload->'from_id') IS NULL OR budget_dot_actions.id(p_payload->'to_id') IS NULL OR
       budget_dot_actions.id(p_payload->'from_id')=budget_dot_actions.id(p_payload->'to_id') OR
       budget_dot_actions.id(p_payload->'from_revision') IS NULL OR budget_dot_actions.id(p_payload->'to_revision') IS NULL THEN
      RETURN jsonb_build_object('error','invalid_payload');
    END IF;
    SELECT id,month_id,planned,actual,revision INTO a FROM public.entries
      WHERE id=budget_dot_actions.id(p_payload->'from_id') AND household_id=house AND type='planned' AND NOT is_reserve FOR UPDATE;
    SELECT id,month_id,planned,actual,revision INTO b FROM public.entries
      WHERE id=budget_dot_actions.id(p_payload->'to_id') AND household_id=house AND type='planned' AND NOT is_reserve FOR UPDATE;
    IF a.id IS NULL OR b.id IS NULL THEN RETURN jsonb_build_object('error','not_found'); END IF;
    IF a.month_id<>b.month_id THEN RETURN jsonb_build_object('error','different_periods'); END IF;
    IF a.revision<>budget_dot_actions.id(p_payload->'from_revision') OR b.revision<>budget_dot_actions.id(p_payload->'to_revision') THEN
      RETURN jsonb_build_object('error','revision_conflict');
    END IF;
    IF greatest(a.planned-a.actual,0)<amount OR b.planned+amount>1000000000000 THEN
      RETURN jsonb_build_object('error','amount_unavailable');
    END IF;
    m_id:=a.month_id;
    UPDATE public.entries e SET planned=e.planned-amount,revision=e.revision+1 WHERE id=a.id AND household_id=house
      RETURNING jsonb_build_object('id',id,'name',name,'planned',planned,'actual',actual,'revision',revision) INTO item;
    UPDATE public.entries e SET planned=e.planned+amount,revision=e.revision+1 WHERE id=b.id AND household_id=house
      RETURNING jsonb_build_object('id',id,'name',name,'planned',planned,'actual',actual,'revision',revision) INTO peer;
    IF peer IS NULL THEN RAISE EXCEPTION 'write_scope_changed'; END IF;
  ELSE RETURN jsonb_build_object('error','invalid_payload');
  END IF;
  IF item IS NULL THEN RAISE EXCEPTION 'write_scope_changed'; END IF;
  UPDATE public.months m SET revision=m.revision+1 WHERE id=m_id AND household_id=house
    RETURNING jsonb_build_object('id',id,'year',year,'month',month,'half',half,'revision',revision) INTO period;
  IF period IS NULL THEN RAISE EXCEPTION 'write_scope_changed'; END IF;
  result:=jsonb_build_object('row',item,'period',period);
  IF peer IS NOT NULL THEN result:=result||jsonb_build_object('destination',peer); END IF;
  INSERT INTO budget_dot_actions.receipts VALUES(house,p_request,request,result,undone);
  RETURN result;
END $$;
ALTER FUNCTION budget_dot_actions.apply(text,text,uuid,jsonb) OWNER TO budget_dot_actions_role;
REVOKE CREATE ON SCHEMA budget_dot_actions FROM budget_dot_actions_role;
REVOKE ALL ON FUNCTION budget_dot_actions.apply(text,text,uuid,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION budget_dot_actions.amount(jsonb),budget_dot_actions.id(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION budget_dot_actions.amount(jsonb),budget_dot_actions.id(jsonb) TO budget_dot_actions_role;
GRANT USAGE ON SCHEMA budget_dot_actions TO service_role;
GRANT EXECUTE ON FUNCTION budget_dot_actions.apply(text,text,uuid,jsonb) TO service_role;
CREATE FUNCTION public.budget_dot_daily_action(p_digest text,p_scope text,p_request uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=''
AS $$ SELECT budget_dot_actions.apply(p_digest,p_scope,p_request,p_payload) $$;
REVOKE ALL ON FUNCTION public.budget_dot_daily_action(text,text,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.budget_dot_daily_action(text,text,uuid,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
