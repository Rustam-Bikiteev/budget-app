BEGIN;

ALTER TABLE public.months ADD COLUMN savings_opening_balance numeric
  CHECK (savings_opening_balance = round(savings_opening_balance, 2)
    AND savings_opening_balance BETWEEN -1000000000000000 AND 1000000000000000);

-- Extend the existing revision-checked, idempotent update_month write.
DO $$
DECLARE
  definition text := pg_get_functiondef('public.budget_mutate(uuid,uuid,text,jsonb)'::regprocedure);
  original text := 'transferred=CASE WHEN p ? ''transferred'' THEN (p->>''transferred'')::numeric ELSE x.transferred END WHERE x.id=m.id;';
  replacement text := 'transferred=CASE WHEN p ? ''transferred'' THEN (p->>''transferred'')::numeric ELSE x.transferred END,
        savings_opening_balance=coalesce((p->>''savings_opening_balance'')::numeric,x.savings_opening_balance) WHERE x.id=m.id;';
BEGIN
  IF strpos(definition, original) = 0 THEN
    RAISE EXCEPTION 'budget_mutate update_month clause has changed';
  END IF;
  EXECUTE replace(definition, original, replacement);
END $$;

COMMIT;
