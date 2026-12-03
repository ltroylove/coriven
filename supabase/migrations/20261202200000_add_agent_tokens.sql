-- S-3 (issue #35): personal access tokens for the agent routes (ADR-016).
--
-- A token is `cvn_` plus 32 random bytes, base64url. Only its SHA-256 (hex) is stored, in
-- token_hash; the plaintext is shown to its owner once, at creation. `prefix` is the token's
-- first 8 characters, kept for display.
--
-- Signed-in users may read their own rows, but never token_hash. All writes go through server
-- code with the service-role client, so there is no INSERT, UPDATE or DELETE policy.
--
-- Grants: this departs from the project's usual `GRANT ALL ... TO anon, authenticated,
-- service_role`. A column grant restricts nothing while a table grant exists, so the table
-- privileges are revoked from anon and authenticated, and authenticated gets SELECT on the safe
-- columns only.

CREATE TABLE public.agent_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  prefix text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

CREATE INDEX agent_tokens_user_id_idx ON public.agent_tokens (user_id);

ALTER TABLE public.agent_tokens ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can read their own agent tokens"
  ON public.agent_tokens FOR SELECT
  USING (auth.uid() = user_id);

REVOKE ALL ON public.agent_tokens FROM anon, authenticated;

GRANT SELECT (id, user_id, name, prefix, created_at, last_used_at, revoked_at)
  ON public.agent_tokens TO authenticated;

GRANT ALL ON public.agent_tokens TO service_role;

COMMENT ON TABLE public.agent_tokens IS
  'Personal access tokens for the agent routes (ADR-016). Only the SHA-256 of each token is stored.';
COMMENT ON COLUMN public.agent_tokens.token_hash IS
  'SHA-256 of the token, lowercase hex. Never readable by authenticated.';
