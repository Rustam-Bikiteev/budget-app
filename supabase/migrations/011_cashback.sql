BEGIN;
CREATE SCHEMA budget_cashback_private;
REVOKE ALL ON SCHEMA budget_cashback_private FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA budget_cashback_private TO authenticated;

CREATE TABLE budget_cashback_private.cards (
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  owner text NOT NULL CHECK (length(owner) BETWEEN 1 AND 100),
  owner_name text NOT NULL CHECK (length(btrim(owner_name)) BETWEEN 1 AND 100),
  bank text NOT NULL CHECK (length(btrim(bank)) BETWEEN 1 AND 80),
  label text NOT NULL CHECK (length(label)<=60),
  months jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(months)='object'),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision>0),
  PRIMARY KEY(household_id,id)
);
CREATE UNIQUE INDEX cashback_card_identity ON budget_cashback_private.cards(household_id,owner,lower(bank),lower(label));
ALTER TABLE budget_cashback_private.cards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON budget_cashback_private.cards FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION budget_cashback_private.periods() RETURNS text[]
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT ARRAY[to_char(statement_timestamp() AT TIME ZONE 'Europe/Kaliningrad','YYYY-MM'),
   to_char((statement_timestamp() AT TIME ZONE 'Europe/Kaliningrad')+interval '1 month','YYYY-MM')]
$$;

CREATE FUNCTION budget_cashback_private.list_cards(p_house uuid,p_month text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT public.budget_is_member(p_house) THEN RAISE EXCEPTION 'not_member' USING ERRCODE='42501'; END IF;
 IF p_month IS NULL OR NOT p_month=ANY(budget_cashback_private.periods()) THEN
   RAISE EXCEPTION 'invalid_cashback_month' USING ERRCODE='22023'; END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.id,'owner',c.owner,
   'owner_name',coalesce(k.cat->>'name',c.owner_name),'bank',c.bank,'label',c.label,
   'offers',coalesce(c.months->p_month,'[]'::jsonb),'revision',c.revision)
   ORDER BY c.bank,c.label,c.id),'[]'::jsonb)
   FROM budget_cashback_private.cards c JOIN public.households h ON h.id=c.household_id
   LEFT JOIN LATERAL (SELECT cat FROM jsonb_array_elements(h.settings->'categories') cat
     WHERE cat->>'id'=c.owner LIMIT 1) k ON true WHERE c.household_id=p_house);
END $$;

CREATE FUNCTION budget_cashback_private.write_card(p_house uuid,p_month text,p_id uuid,p_expected bigint,p_action text,p_card jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE c budget_cashback_private.cards%ROWTYPE; allowed text[]; offers jsonb; item jsonb; category text;
 bank_name text; card_label text; owner_id text; owner_label text; rate numeric; keys text[]:='{}'; updated_months jsonb;
BEGIN
 IF NOT public.budget_is_member(p_house) THEN RAISE EXCEPTION 'not_member' USING ERRCODE='42501'; END IF;
 allowed:=budget_cashback_private.periods();
 IF p_month IS NULL OR NOT p_month=ANY(allowed) THEN RAISE EXCEPTION 'invalid_cashback_month' USING ERRCODE='22023'; END IF;
 IF p_id IS NULL OR p_expected IS NULL OR p_expected<0 OR p_action IS NULL OR p_action NOT IN ('save','remove') THEN
   RAISE EXCEPTION 'invalid_payload' USING ERRCODE='22023'; END IF;
 SELECT * INTO c FROM budget_cashback_private.cards WHERE household_id=p_house AND id=p_id FOR UPDATE;
 IF p_action='remove' THEN
   IF c.id IS NULL THEN RETURN jsonb_build_object('id',p_id); END IF;
   IF c.revision<>p_expected THEN RAISE EXCEPTION 'revision_conflict' USING ERRCODE='PT409'; END IF;
   DELETE FROM budget_cashback_private.cards WHERE household_id=p_house AND id=p_id;
   RETURN jsonb_build_object('id',p_id);
 END IF;
 IF jsonb_typeof(p_card) IS DISTINCT FROM 'object' OR jsonb_typeof(p_card->'bank') IS DISTINCT FROM 'string'
   OR jsonb_typeof(p_card->'owner') IS DISTINCT FROM 'string' OR jsonb_typeof(p_card->'label') IS DISTINCT FROM 'string'
   OR jsonb_typeof(p_card->'offers') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'invalid_payload' USING ERRCODE='22023'; END IF;
 bank_name:=btrim(p_card->>'bank'); card_label:=btrim(p_card->>'label'); owner_id:=p_card->>'owner';
 offers:=p_card->'offers';
 IF length(bank_name) NOT BETWEEN 1 AND 80 OR length(card_label)>60 OR jsonb_array_length(offers)>100 THEN
   RAISE EXCEPTION 'invalid_payload' USING ERRCODE='22023'; END IF;
 SELECT cat->>'name' INTO owner_label FROM public.households h
   CROSS JOIN LATERAL jsonb_array_elements(h.settings->'categories') cat
   WHERE h.id=p_house AND cat->>'id'=owner_id;
 IF owner_label IS NULL AND c.owner=owner_id THEN owner_label:=c.owner_name; END IF;
 IF owner_label IS NULL THEN RAISE EXCEPTION 'invalid_payload' USING ERRCODE='22023'; END IF;
 FOR item IN SELECT jsonb_array_elements(offers) LOOP
   IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR jsonb_typeof(item->'category') IS DISTINCT FROM 'string'
    OR jsonb_typeof(item->'rate') IS DISTINCT FROM 'number' OR jsonb_typeof(item->'note') IS DISTINCT FROM 'string'
    OR item - ARRAY['category','rate','note'] <> '{}'::jsonb THEN
     RAISE EXCEPTION 'invalid_payload' USING ERRCODE='22023'; END IF;
   category:=btrim(item->>'category'); rate:=(item->>'rate')::numeric;
   IF length(category) NOT BETWEEN 1 AND 80 OR length(item->>'note')>240
     OR rate<0.1 OR rate>100 OR trunc(rate,2)<>rate OR replace(lower(category),'ё','е')=ANY(keys) THEN
     RAISE EXCEPTION 'invalid_payload' USING ERRCODE='22023'; END IF;
   keys:=array_append(keys,replace(lower(category),'ё','е'));
 END LOOP;
 -- Only the selected period is replaced; expired rates are discarded on save.
 SELECT coalesce(jsonb_object_agg(k,v),'{}'::jsonb) INTO updated_months
   FROM jsonb_each(coalesce(c.months,'{}'::jsonb)) AS pairs(k,v) WHERE k=ANY(allowed);
 updated_months:=updated_months||jsonb_build_object(p_month,offers);
 IF c.id IS NULL THEN
   IF p_expected<>0 THEN RAISE EXCEPTION 'revision_conflict' USING ERRCODE='PT409'; END IF;
   INSERT INTO budget_cashback_private.cards(household_id,id,owner,owner_name,bank,label,months)
   VALUES(p_house,p_id,owner_id,owner_label,bank_name,card_label,updated_months)
   ON CONFLICT(household_id,id) DO NOTHING RETURNING * INTO c;
   IF NOT FOUND THEN RAISE EXCEPTION 'revision_conflict' USING ERRCODE='PT409'; END IF;
 ELSIF c.owner=owner_id AND c.bank=bank_name AND c.label=card_label AND c.months=updated_months THEN
   -- A replay of the exact committed value needs no second write.
   NULL;
 ELSE
   IF c.revision<>p_expected THEN RAISE EXCEPTION 'revision_conflict' USING ERRCODE='PT409'; END IF;
   UPDATE budget_cashback_private.cards SET owner=owner_id,owner_name=owner_label,bank=bank_name,
     label=card_label,months=updated_months,revision=c.revision+1
     WHERE household_id=p_house AND id=p_id RETURNING * INTO c;
 END IF;
 RETURN jsonb_build_object('id',c.id,'revision',c.revision);
END $$;
-- Privileged routines live only in the non-exposed schema; public wrappers
-- run as caller and the private routines explicitly enforce membership.
CREATE FUNCTION public.budget_cashback_list(p_house uuid,p_month text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog
AS $$ SELECT budget_cashback_private.list_cards(p_house,p_month) $$;
CREATE FUNCTION public.budget_cashback_write(p_house uuid,p_month text,p_id uuid,p_expected bigint,p_action text,p_card jsonb) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog
AS $$ SELECT budget_cashback_private.write_card(p_house,p_month,p_id,p_expected,p_action,p_card) $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA budget_cashback_private FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION budget_cashback_private.list_cards(uuid,text),budget_cashback_private.write_card(uuid,text,uuid,bigint,text,jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.budget_cashback_list(uuid,text),public.budget_cashback_write(uuid,text,uuid,bigint,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.budget_cashback_list(uuid,text),public.budget_cashback_write(uuid,text,uuid,bigint,text,jsonb) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
