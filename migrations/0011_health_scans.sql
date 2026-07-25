BEGIN;

CREATE TABLE IF NOT EXISTS aby.health_scans (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  state text NOT NULL DEFAULT 'running' CHECK (state IN ('running','completed','failed')),
  total integer NOT NULL DEFAULT 0 CHECK (total >= 0),
  checked integer NOT NULL DEFAULT 0 CHECK (checked >= 0),
  results jsonb NOT NULL DEFAULT '[]'::jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE INDEX IF NOT EXISTS health_scans_owner_state_idx
  ON aby.health_scans(owner_id, state, created_at DESC);

COMMIT;
