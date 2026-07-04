-- Wave 5.1.2: integrations table for Nango-managed OAuth connections.
-- Nango holds the actual OAuth tokens; this table tracks connection state visible to the UI.

-- Enum for the set of supported OAuth providers.
-- Extensible: add new values here as new integrations are onboarded.
CREATE TYPE integration_provider AS ENUM ('gmail', 'google_calendar', 'outlook');

CREATE TABLE IF NOT EXISTS integrations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider     integration_provider NOT NULL,
  -- Status reflects liveness: 'active' once connected; 'needs_reauth' when Nango reports the
  -- connection is broken and the user must reconnect.
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'needs_reauth')),
  scopes       text[] NOT NULL DEFAULT '{}',
  -- email stores the authorized account address (display only; no credential data stored here).
  email        text,
  -- connected_at records when the user completed the OAuth flow.
  connected_at timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, provider)
);

-- RLS: each user can only see and modify their own rows.
ALTER TABLE integrations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "integrations_select_own" ON integrations
  FOR SELECT USING (user_id = auth.uid());

CREATE POLICY "integrations_insert_own" ON integrations
  FOR INSERT WITH CHECK (user_id = auth.uid());

CREATE POLICY "integrations_update_own" ON integrations
  FOR UPDATE USING (user_id = auth.uid());

CREATE POLICY "integrations_delete_own" ON integrations
  FOR DELETE USING (user_id = auth.uid());

-- Keep updated_at current automatically.
CREATE OR REPLACE FUNCTION update_integrations_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER integrations_updated_at
  BEFORE UPDATE ON integrations
  FOR EACH ROW EXECUTE FUNCTION update_integrations_updated_at();
