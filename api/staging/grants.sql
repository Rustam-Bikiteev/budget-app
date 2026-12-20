-- Apply only to the separate staging project. Never store real user sessions here.
BEGIN;
CREATE TABLE public.budget_api_stage_grants (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
  can_purchase boolean NOT NULL,
  can_edit_amounts boolean NOT NULL DEFAULT false,
  user_session text NOT NULL,
  expires_at timestamptz NOT NULL
);
ALTER TABLE public.budget_api_stage_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.budget_api_stage_grants FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.budget_api_stage_grants TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
