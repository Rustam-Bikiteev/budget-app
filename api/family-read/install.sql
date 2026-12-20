BEGIN;
SET LOCAL lock_timeout = '4s';
CREATE SCHEMA budget_dot_read;
REVOKE ALL ON SCHEMA budget_dot_read FROM PUBLIC, anon, authenticated;
CREATE TABLE budget_dot_read.binding (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE
);
CREATE TABLE budget_dot_read.keys (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '3 minutes')
);
ALTER TABLE budget_dot_read.binding ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget_dot_read.keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA budget_dot_read FROM PUBLIC, anon, authenticated, service_role;
-- Narrow non-login owner for the snapshot; service_role gets no new access
-- to the Budget tables. Policies are additive only for this new role.
CREATE ROLE budget_dot_snapshot_role NOLOGIN NOINHERIT NOBYPASSRLS;
GRANT budget_dot_snapshot_role TO postgres WITH SET TRUE;
GRANT USAGE, CREATE ON SCHEMA budget_dot_read TO budget_dot_snapshot_role;
GRANT SELECT ON ALL TABLES IN SCHEMA budget_dot_read TO budget_dot_snapshot_role;
CREATE POLICY reader_binding ON budget_dot_read.binding FOR SELECT TO budget_dot_snapshot_role USING (true);
CREATE POLICY reader_keys ON budget_dot_read.keys FOR SELECT TO budget_dot_snapshot_role USING (true);
GRANT USAGE ON SCHEMA public TO budget_dot_snapshot_role;
GRANT SELECT (id,settings) ON public.households TO budget_dot_snapshot_role;
GRANT SELECT (id,household_id,year,month,half,income,saved,transferred) ON public.months TO budget_dot_snapshot_role;
GRANT SELECT (id,household_id,month_id,type,category,name,planned,actual,is_reserve)
  ON public.entries TO budget_dot_snapshot_role;
CREATE POLICY budget_dot_read_households ON public.households FOR SELECT TO budget_dot_snapshot_role
  USING (id = (SELECT household_id FROM budget_dot_read.binding));
CREATE POLICY budget_dot_read_months ON public.months FOR SELECT TO budget_dot_snapshot_role
  USING (household_id = (SELECT household_id FROM budget_dot_read.binding));
CREATE POLICY budget_dot_read_entries ON public.entries FOR SELECT TO budget_dot_snapshot_role
  USING (household_id = (SELECT household_id FROM budget_dot_read.binding));

-- No family parameter, DML, or dynamic SQL. The definer is a read-only role
-- with its own RLS, not the table owner or a role that can bypass RLS.
CREATE FUNCTION budget_dot_read.snapshot(p_digest text, p_year integer, p_month integer, p_half integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT FROM budget_dot_read.keys k WHERE k.digest = p_digest AND k.issued_at <= statement_timestamp() AND k.expires_at > statement_timestamp()) THEN NULL
    ELSE (
      SELECT jsonb_build_object('period',
        CASE WHEN m.id IS NULL THEN NULL ELSE jsonb_build_object(
          'year', m.year, 'month', m.month, 'half', m.half, 'income', m.income,
          'saved', m.saved, 'transferred', m.transferred
        ) END,
        'categories', COALESCE(h.settings->'categories','[]'::jsonb),
        'entries', COALESCE((
          SELECT jsonb_agg(jsonb_build_object('id',e.id,'type',e.type,'category',e.category,
            'name',e.name,'planned',e.planned,'actual',e.actual,'is_reserve',e.is_reserve) ORDER BY e.id)
          FROM public.entries e WHERE e.household_id = b.household_id AND e.month_id = m.id
        ), '[]'::jsonb)
      )
      FROM budget_dot_read.binding b
      JOIN public.households h ON h.id=b.household_id
      LEFT JOIN public.months m ON m.household_id=b.household_id
        AND m.year=p_year AND m.month=p_month AND m.half=p_half
    )
  END;
$$;
ALTER FUNCTION budget_dot_read.snapshot(text,integer,integer,integer) OWNER TO budget_dot_snapshot_role;
REVOKE CREATE ON SCHEMA budget_dot_read FROM budget_dot_snapshot_role;
REVOKE ALL ON FUNCTION budget_dot_read.snapshot(text,integer,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA budget_dot_read TO service_role;
GRANT EXECUTE ON FUNCTION budget_dot_read.snapshot(text,integer,integer,integer) TO service_role;
CREATE FUNCTION public.budget_dot_snapshot(p_digest text, p_year integer, p_month integer, p_half integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$ SELECT budget_dot_read.snapshot(p_digest, p_year, p_month, p_half) $$;
REVOKE ALL ON FUNCTION public.budget_dot_snapshot(text,integer,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.budget_dot_snapshot(text,integer,integer,integer) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
