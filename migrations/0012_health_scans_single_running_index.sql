BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS health_scans_single_running_idx
  ON aby.health_scans(owner_id) WHERE state = 'running';

COMMIT;
