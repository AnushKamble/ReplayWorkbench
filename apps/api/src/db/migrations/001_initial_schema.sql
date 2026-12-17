CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  description text NULL CHECK (description IS NULL OR char_length(description) <= 500),
  upstream_base_url text NOT NULL CHECK (char_length(upstream_base_url) BETWEEN 1 AND 2048),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS environments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  base_url text NOT NULL CHECK (char_length(base_url) BETWEEN 1 AND 2048),
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_environments_one_default_per_project
  ON environments (project_id)
  WHERE is_default = true;

CREATE TABLE IF NOT EXISTS redaction_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('header', 'json_path')),
  selector text NOT NULL CHECK (char_length(selector) BETWEEN 1 AND 255),
  replacement text NOT NULL DEFAULT '[REDACTED]' CHECK (char_length(replacement) BETWEEN 1 AND 64),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, kind, selector)
);

CREATE TABLE IF NOT EXISTS captures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  method text NOT NULL CHECK (method IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS')),
  normalized_path_query text NOT NULL CHECK (char_length(normalized_path_query) BETWEEN 1 AND 2048),
  safe_request_headers jsonb NOT NULL DEFAULT '{}'::jsonb,
  request_body bytea NULL,
  request_body_sha256 text NULL,
  request_body_bytes integer NOT NULL DEFAULT 0 CHECK (request_body_bytes >= 0 AND request_body_bytes <= 1048576),
  request_body_state text NOT NULL CHECK (request_body_state IN ('empty', 'stored', 'truncated', 'unparseable_discarded', 'binary')),
  response_status integer NULL CHECK (response_status IS NULL OR (response_status BETWEEN 100 AND 599)),
  safe_response_headers jsonb NOT NULL DEFAULT '{}'::jsonb,
  response_body bytea NULL,
  response_body_sha256 text NULL,
  response_body_bytes integer NOT NULL DEFAULT 0 CHECK (response_body_bytes >= 0 AND response_body_bytes <= 1048576),
  response_body_state text NOT NULL CHECK (response_body_state IN ('empty', 'stored', 'truncated', 'unparseable_discarded', 'binary', 'unavailable')),
  duration_ms integer NULL CHECK (duration_ms IS NULL OR duration_ms >= 0),
  outcome text NOT NULL CHECK (outcome IN ('response', 'upstream_error', 'timeout')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_captures_project_created_id
  ON captures (project_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_captures_project_status_created_id
  ON captures (project_id, response_status, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS replay_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  capture_id uuid NOT NULL REFERENCES captures(id) ON DELETE CASCADE,
  environment_id uuid NULL REFERENCES environments(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 128),
  request_fingerprint text NOT NULL,
  state text NOT NULL CHECK (state IN ('queued', 'running', 'succeeded', 'failed', 'timed_out')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt BETWEEN 0 AND 1),
  lease_until timestamptz NULL,
  started_at timestamptz NULL,
  finished_at timestamptz NULL,
  error_code text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (capture_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_replay_jobs_state_created
  ON replay_jobs (state, created_at);

CREATE INDEX IF NOT EXISTS idx_replay_jobs_lease_until
  ON replay_jobs (lease_until);

CREATE TABLE IF NOT EXISTS replay_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  replay_job_id uuid NOT NULL UNIQUE REFERENCES replay_jobs(id) ON DELETE CASCADE,
  status integer NULL CHECK (status IS NULL OR (status BETWEEN 100 AND 599)),
  safe_headers jsonb NOT NULL DEFAULT '{}'::jsonb,
  body bytea NULL,
  body_sha256 text NULL,
  body_bytes integer NOT NULL DEFAULT 0 CHECK (body_bytes >= 0 AND body_bytes <= 1048576),
  body_state text NOT NULL CHECK (body_state IN ('empty', 'stored', 'truncated', 'unparseable_discarded', 'binary', 'unavailable')),
  duration_ms integer NULL CHECK (duration_ms IS NULL OR duration_ms >= 0),
  outcome text NOT NULL CHECK (outcome IN ('response', 'upstream_error', 'timeout', 'policy_rejected')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS assertions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  capture_id uuid NOT NULL REFERENCES captures(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('status_equals', 'json_path_equals')),
  selector text NULL,
  expected jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (kind = 'status_equals' AND selector IS NULL)
    OR (kind = 'json_path_equals' AND selector IS NOT NULL)
  )
);
