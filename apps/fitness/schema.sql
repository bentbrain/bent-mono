CREATE TABLE IF NOT EXISTS fitness_accounts (
  owner_id text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- The records contract (X-Fitness-Contract) Fitness stores records up to,
-- which is also the oldest contract it serves. It has one row. Each
-- deployment reads it in the same transaction as each load and save, and
-- refuses records while it is newer than the deployment understands. It
-- only goes up.
CREATE TABLE IF NOT EXISTS fitness_records_contract (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  contract integer NOT NULL CHECK (contract > 0)
);
INSERT INTO fitness_records_contract(singleton, contract) VALUES (true, 4) ON CONFLICT DO NOTHING;
-- The database's identity, generated once, which /api/contract reports so
-- a deployment's database can be told apart. Nothing changes it.
ALTER TABLE fitness_records_contract ADD COLUMN IF NOT EXISTS database_id uuid NOT NULL DEFAULT gen_random_uuid();
-- Records, the save receipts that hold copies of them, and plan proposals,
-- which name exercises, are named for the stored records contract: their
-- own names up to contract 4, then <name>_c<contract>, as
-- src/server/fence.ts describes. This block creates them under the names
-- for the stored contract.
--
-- fitness_records holds each synced record. fitness_operations holds each
-- save's result by its operation ID, so repeating a save returns it.
-- fitness_plan_proposals holds training plans assistants propose for the
-- owner to accept in the app. status is pending until the owner accepts or
-- dismisses it, or a newer proposal replaces it; an account has at most
-- one pending proposal. plan holds the proposal as storedPlanSchema in
-- @bent/fitness-contracts/proposal describes it.
DO $fenced$
DECLARE
  stored integer := (SELECT contract FROM fitness_records_contract WHERE singleton);
  suffix text := CASE WHEN stored >= 5 THEN '_c' || stored ELSE '' END;
  records text := 'fitness_records' || suffix;
  operations text := 'fitness_operations' || suffix;
  proposals text := 'fitness_plan_proposals' || suffix;
BEGIN
  EXECUTE format($sql$CREATE TABLE IF NOT EXISTS %I (
    owner_id text NOT NULL REFERENCES fitness_accounts(owner_id),
    id uuid NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    data jsonb,
    deleted boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id,id),
    CHECK ((deleted AND data IS NULL) OR (NOT deleted AND data IS NOT NULL))
  )$sql$, records);
  EXECUTE format($sql$CREATE TABLE IF NOT EXISTS %I (
    owner_id text NOT NULL REFERENCES fitness_accounts(owner_id),
    id uuid NOT NULL,
    fingerprint text NOT NULL,
    result jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id,id)
  )$sql$, operations);
  EXECUTE format($sql$CREATE UNIQUE INDEX IF NOT EXISTS fitness_weight_date ON %I(owner_id, (data->>'date')) WHERE deleted=false AND data->>'kind'='weight'$sql$, records);
  EXECUTE format($sql$CREATE UNIQUE INDEX IF NOT EXISTS fitness_active_workout ON %I(owner_id) WHERE deleted=false AND data->>'kind'='workout' AND data->>'finishedAt' IS NULL$sql$, records);
  EXECUTE format($sql$CREATE UNIQUE INDEX IF NOT EXISTS fitness_workout_correction ON %I(owner_id, (data->>'workoutId')) WHERE deleted=false AND data->>'kind'='workoutCorrection'$sql$, records);
  EXECUTE format($sql$CREATE TABLE IF NOT EXISTS %I (
    owner_id text NOT NULL REFERENCES fitness_accounts(owner_id),
    id uuid NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','dismissed','replaced')),
    plan jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    decided_at timestamptz,
    PRIMARY KEY (owner_id,id),
    CHECK ((status = 'pending') = (decided_at IS NULL))
  )$sql$, proposals);
  EXECUTE format($sql$CREATE UNIQUE INDEX IF NOT EXISTS fitness_plan_proposal_pending ON %I(owner_id) WHERE status = 'pending'$sql$, proposals);
END
$fenced$;
CREATE TABLE IF NOT EXISTS fitness_photos (
  owner_id text NOT NULL REFERENCES fitness_accounts(owner_id),
  id uuid NOT NULL,
  name text NOT NULL,
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp')),
  bytes bytea NOT NULL CHECK (octet_length(bytes) <= 5242880),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id,id)
);
-- Each Apple Health sample Fitness has synced, the record it became or matched,
-- that record's date and revision, and a run sample's distance and duration.
CREATE TABLE IF NOT EXISTS fitness_health_samples (
  owner_id text NOT NULL REFERENCES fitness_accounts(owner_id),
  sample text NOT NULL,
  record_id uuid NOT NULL,
  record_date date NOT NULL,
  matched boolean NOT NULL,
  record_revision integer,
  distance_km double precision,
  minutes double precision,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id,sample)
);
CREATE INDEX IF NOT EXISTS fitness_health_sample_record ON fitness_health_samples(owner_id, record_id);
-- Each enrollment attempt for an iPhone sync device, keyed by the ID Clerk
-- verified for its one-time OAuth token and by the SHA-256 digest of the
-- token, so a token issues at most one device key. The attempt ID is also a claim on the key it creates. key_state is
-- pending while its request runs, then issued (Clerk returned the key,
-- recorded in key_id), ambiguous (the creation had no confirmed result) or
-- failed (no creation was attempted). charged_at is when the key Clerk
-- created for the attempt counts toward the hourly limit from. A device key
-- can import only while
-- its attempt is issued and active with the same key_id; each installation
-- has at most one active attempt. Enrollment removes inactive rows older
-- than two days.
--
-- The table started with fewer columns. The statements below add the later
-- ones and their constraints in place, keeping the token digests already
-- recorded, so applying this file again is safe.
CREATE TABLE IF NOT EXISTS fitness_device_enrollments (
  owner_id text NOT NULL REFERENCES fitness_accounts(owner_id),
  token_digest text PRIMARY KEY CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  installation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- The ID Clerk verified for the token, which identifies it however it is
-- encoded. Rows recorded before it existed keep only the digest.
ALTER TABLE fitness_device_enrollments ADD COLUMN IF NOT EXISTS token_id text;
ALTER TABLE fitness_device_enrollments ADD COLUMN IF NOT EXISTS attempt_id uuid;
UPDATE fitness_device_enrollments SET attempt_id = gen_random_uuid() WHERE attempt_id IS NULL;
ALTER TABLE fitness_device_enrollments ALTER COLUMN attempt_id SET NOT NULL;
ALTER TABLE fitness_device_enrollments ADD COLUMN IF NOT EXISTS key_state text NOT NULL DEFAULT 'pending';
ALTER TABLE fitness_device_enrollments ADD COLUMN IF NOT EXISTS key_id text;
ALTER TABLE fitness_device_enrollments ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT false;
ALTER TABLE fitness_device_enrollments ADD COLUMN IF NOT EXISTS charged_at timestamptz;
-- The keys an attempt's swap replaced, so a read after a lost commit reply
-- knows which to revoke.
ALTER TABLE fitness_device_enrollments ADD COLUMN IF NOT EXISTS replaced_key_ids text[];
-- The app's own count of enrollment attempts for the installation, so an
-- earlier attempt never replaces a later one's key. Rows recorded before
-- it existed have none and count lowest.
ALTER TABLE fitness_device_enrollments ADD COLUMN IF NOT EXISTS enrollment_sequence bigint;
-- Keys issued before charged_at existed count from when they were recorded.
UPDATE fitness_device_enrollments SET charged_at = created_at WHERE key_state = 'issued' AND charged_at IS NULL;
-- Earlier versions checked key_state without ambiguous, and the active key
-- under a generated name.
ALTER TABLE fitness_device_enrollments DROP CONSTRAINT IF EXISTS fitness_device_enrollments_key_state_check;
ALTER TABLE fitness_device_enrollments DROP CONSTRAINT IF EXISTS fitness_device_enrollments_check;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'fitness_device_enrollments'::regclass AND conname = 'fitness_device_enrollments_token_id_key') THEN
    ALTER TABLE fitness_device_enrollments ADD CONSTRAINT fitness_device_enrollments_token_id_key UNIQUE (token_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'fitness_device_enrollments'::regclass AND conname = 'fitness_device_enrollments_attempt_id_key') THEN
    ALTER TABLE fitness_device_enrollments ADD CONSTRAINT fitness_device_enrollments_attempt_id_key UNIQUE (attempt_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'fitness_device_enrollments'::regclass AND conname = 'fitness_device_enrollment_key_state') THEN
    ALTER TABLE fitness_device_enrollments ADD CONSTRAINT fitness_device_enrollment_key_state CHECK (key_state IN ('pending','issued','ambiguous','failed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'fitness_device_enrollments'::regclass AND conname = 'fitness_device_enrollment_active_key') THEN
    ALTER TABLE fitness_device_enrollments ADD CONSTRAINT fitness_device_enrollment_active_key CHECK (NOT active OR (key_state = 'issued' AND key_id IS NOT NULL));
  END IF;
END $$;
DROP INDEX IF EXISTS fitness_device_enrollment_pending;
CREATE INDEX IF NOT EXISTS fitness_device_enrollment_created ON fitness_device_enrollments(created_at);
CREATE INDEX IF NOT EXISTS fitness_device_enrollment_owner ON fitness_device_enrollments(owner_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS fitness_device_enrollment_active ON fitness_device_enrollments(owner_id, installation_id) WHERE active;
-- Unused. Earlier versions issued device keys one at a time per owner under
-- a lease row here. Enrollment now serializes on the account row, and the
-- table is kept so existing databases need no destructive change.
CREATE TABLE IF NOT EXISTS fitness_device_issuance_leases (
  owner_id text PRIMARY KEY,
  holder uuid NOT NULL,
  expires_at timestamptz NOT NULL
);
-- Enrollment attempts across all servers, per one-minute window, counted
-- before any Clerk call. Enrollment removes windows older than an hour.
CREATE TABLE IF NOT EXISTS fitness_device_attempt_windows (
  window_start timestamptz PRIMARY KEY,
  attempts integer NOT NULL
);
-- The highest enrollment sequence each installation's app has sent, kept
-- whatever became of that attempt, so an earlier attempt never takes over
-- from a later one, even a later one that failed.
CREATE TABLE IF NOT EXISTS fitness_device_sequences (
  owner_id text NOT NULL REFERENCES fitness_accounts(owner_id),
  installation_id uuid NOT NULL,
  max_seen bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, installation_id)
);
-- How often accepted plans add each kind of custom exercise, so the exercise
-- catalogue can grow toward what people train. A row holds the exercise's
-- normalised name, its equipment as sorted comma-separated types, its load
-- type and movement pattern, how many accepted plans added it and the UTC
-- dates of the first and latest. Rows hold no account. A name made of
-- anything but common exercise words is stored as 'other'.
CREATE TABLE IF NOT EXISTS fitness_custom_exercise_demand (
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160),
  equipment text NOT NULL,
  load text NOT NULL,
  pattern text NOT NULL,
  requests integer NOT NULL DEFAULT 1 CHECK (requests > 0),
  first_requested date NOT NULL DEFAULT current_date,
  last_requested date NOT NULL DEFAULT current_date,
  PRIMARY KEY (name, equipment, load, pattern)
);
-- Reports that an exercise illustration looks wrong. A row holds the
-- exercise, the revision of the sheet the person was viewing, one of the
-- report reasons in @bent/fitness-contracts/reports and an optional note.
-- status is open until the app owner resolves it with
-- scripts/illustration-reports.ts. Each account has at most one open report
-- per sheet revision; reporting that sheet again replaces its reason and
-- note.
CREATE TABLE IF NOT EXISTS fitness_illustration_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES fitness_accounts(owner_id),
  exercise text NOT NULL CHECK (exercise ~ '^[a-z0-9-]{1,80}$'),
  revision text NOT NULL CHECK (revision ~ '^[0-9a-f]{10}$'),
  reason text NOT NULL CHECK (reason IN ('video','body','equipment','labels','other')),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 280),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  CHECK ((status = 'open') = (resolved_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS fitness_illustration_report_open ON fitness_illustration_reports(owner_id, exercise, revision) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS fitness_illustration_report_status ON fitness_illustration_reports(status, exercise, revision);

-- Keep a digest after erasure so a save authorised before deletion cannot
-- recreate the account. New sign-ups get a different Clerk user ID.
CREATE TABLE IF NOT EXISTS fitness_account_deletions (
  owner_digest bytea PRIMARY KEY CHECK (octet_length(owner_digest) = 32)
);

CREATE OR REPLACE FUNCTION fitness_prevent_deleted_account_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path FROM CURRENT
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.owner_id, 171141942));
  IF EXISTS (
    SELECT 1 FROM fitness_account_deletions
    WHERE owner_digest = sha256(convert_to(NEW.owner_id, 'UTF8'))
  ) THEN
    RAISE EXCEPTION 'This Fitness account has been deleted.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER fitness_prevent_deleted_account_insert
  BEFORE INSERT ON fitness_accounts
  FOR EACH ROW EXECUTE FUNCTION fitness_prevent_deleted_account_insert();

-- Clerk requests can fail after Fitness data is erased. Retain the ID only
-- until Clerk confirms deletion so a scheduled retry can finish the request.
CREATE TABLE IF NOT EXISTS fitness_pending_clerk_deletions (
  owner_id text PRIMARY KEY,
  retry_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fitness_pending_clerk_deletions_retry
  ON fitness_pending_clerk_deletions (retry_at, owner_id);

-- A short-lived bearer receipt lets the browser recover a lost delete response
-- after Clerk has removed the session. Keep only digests.
CREATE TABLE IF NOT EXISTS fitness_account_deletion_receipts (
  state_digest bytea NOT NULL CHECK (octet_length(state_digest) = 32),
  owner_digest bytea NOT NULL CHECK (octet_length(owner_digest) = 32),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  PRIMARY KEY (state_digest, owner_digest)
);
