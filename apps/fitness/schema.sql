-- Fitness's tables, in the schema FITNESS_DATABASE_SCHEMA names, or public.
-- Apply it with `bun run db:migrate`, which writes that schema in place of
-- {{schema}}. It is safe to run again.
CREATE TABLE IF NOT EXISTS {{schema}}.fitness_accounts (
  owner_id text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- The records contract (X-Fitness-Contract) Fitness stores records up to,
-- which is also the oldest contract it serves. It has one row. Each
-- deployment reads it in the same transaction as each load and save, and
-- refuses records while it is newer than the deployment understands. The
-- write guard below refuses writes from code that declares an older one.
-- Only scripts/contract-raise.ts changes it, and only upward; a trigger
-- below refuses any update that lowers it.
-- A new installation starts at contract 4. An existing table without its
-- row stops the migration: the records it describes may need a newer
-- contract, so restore the table together with them.
DO $contract$
DECLARE
  stored_floor integer;
BEGIN
  IF to_regclass('{{schema}}.fitness_records_contract') IS NULL THEN
    IF to_regclass('{{schema}}.fitness_records') IS NOT NULL
      OR to_regclass('{{schema}}.fitness_operations') IS NOT NULL
      OR to_regclass('{{schema}}.fitness_plan_proposals') IS NOT NULL
      OR to_regclass('{{schema}}.fitness_health_samples') IS NOT NULL THEN
      RAISE EXCEPTION 'fitness_records_contract is missing. Restore the table together with the records, then apply schema.sql again.';
    END IF;
    CREATE TABLE {{schema}}.fitness_records_contract (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      contract integer NOT NULL CHECK (contract > 0)
    );
    INSERT INTO {{schema}}.fitness_records_contract(singleton, contract) VALUES (true, 4);
  ELSIF NOT EXISTS (SELECT 1 FROM {{schema}}.fitness_records_contract WHERE singleton) THEN
    RAISE EXCEPTION 'fitness_records_contract has no row, so Fitness can''t tell which records contract its records use. Restore the table together with the records, then apply schema.sql again.';
  END IF;
  -- Keep the last raised minimum outside the contract table so a
  -- partial restore cannot make an older contract writable.
  IF to_regprocedure('{{schema}}.fitness_contract_floor()') IS NULL THEN
    SELECT CASE WHEN contract >= 5 THEN contract ELSE 1 END INTO stored_floor
    FROM {{schema}}.fitness_records_contract WHERE singleton;
    EXECUTE format(
      'CREATE FUNCTION {{schema}}.fitness_contract_floor() RETURNS integer LANGUAGE sql IMMUTABLE RETURN %s',
      stored_floor
    );
  END IF;
  IF EXISTS (
    SELECT 1 FROM {{schema}}.fitness_records_contract
    WHERE singleton AND contract < {{schema}}.fitness_contract_floor()
  ) THEN
    RAISE EXCEPTION 'The stored records contract is below the last raise. Restore it together with the records.';
  END IF;
END
$contract$;

-- A legacy migration seeds contract 4 with INSERT ON CONFLICT DO NOTHING.
-- Check actual inserts so a normal migration against an intact row still works.
CREATE OR REPLACE FUNCTION {{schema}}.fitness_check_contract_insert()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.contract < {{schema}}.fitness_contract_floor() THEN
    RAISE EXCEPTION 'The stored records contract is below the last raise. Restore it together with the records.'
      USING ERRCODE = 'FC002';
  END IF;
  RETURN NULL;
END;
$$;
CREATE OR REPLACE TRIGGER fitness_check_contract_insert
AFTER INSERT ON {{schema}}.fitness_records_contract
FOR EACH ROW EXECUTE FUNCTION {{schema}}.fitness_check_contract_insert();
-- The database's identity, generated once, so a contract raise can tell
-- whether production reads the database it raises. The trigger after
-- raise_nonce below refuses changing it.
ALTER TABLE {{schema}}.fitness_records_contract ADD COLUMN IF NOT EXISTS database_id uuid NOT NULL DEFAULT gen_random_uuid();
-- The TestFlight build a raise named, and when the contract last changed.
ALTER TABLE {{schema}}.fitness_records_contract ADD COLUMN IF NOT EXISTS testflight_build integer CHECK (testflight_build > 0);
ALTER TABLE {{schema}}.fitness_records_contract ADD COLUMN IF NOT EXISTS raised_at timestamptz NOT NULL DEFAULT now();
-- A random value each raise run stores first, which production's
-- /api/contract must then report, so the raise knows production reads
-- this very database rather than a copy of it. Only the raise writes it.
ALTER TABLE {{schema}}.fitness_records_contract ADD COLUMN IF NOT EXISTS raise_nonce uuid;
-- Refuses an update that lowers the stored contract or changes the
-- database's identity, whatever UPDATE privileges the role holds. Runtime
-- roles need only UPDATE on the singleton column, for FOR SHARE.
CREATE OR REPLACE FUNCTION {{schema}}.fitness_contract_forward()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.contract < OLD.contract THEN
    RAISE EXCEPTION 'Fitness stores records contract %, and it never lowers. Raise it with scripts/contract-raise.ts.', OLD.contract
      USING ERRCODE = 'FC003';
  END IF;
  IF NEW.database_id IS DISTINCT FROM OLD.database_id THEN
    RAISE EXCEPTION 'Fitness''s database identity never changes.'
      USING ERRCODE = 'FC003';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER fitness_contract_forward
BEFORE UPDATE ON {{schema}}.fitness_records_contract
FOR EACH ROW EXECUTE FUNCTION {{schema}}.fitness_contract_forward();
-- fitness_records holds each synced record. fitness_operations holds a
-- receipt for each save by its operation ID, so repeating a save never
-- applies it twice. A record save's receipt keeps its status and revision;
-- an assistant request's keeps its result for 30 days, then its ID and
-- fingerprint, with its connection's newest undo batch. A plan proposal
-- keeps its result. fitness_operations_records and
-- fitness_operations_results find the receipts that still hold a copy,
-- fitness_operations_undo_markers the compacted receipts that still hold an
-- undo batch, by connection, and fitness_operations_undo each connection's undo batches.
-- fitness_plan_proposals holds training plans assistants propose for the
-- owner to accept in the app. status is pending until the owner accepts or
-- dismisses it, or a newer proposal replaces it; an account has at most
-- one pending proposal. plan holds the proposal as storedPlanSchema in
-- @bent/fitness-contracts/proposal describes it.
CREATE TABLE IF NOT EXISTS {{schema}}.fitness_records (
  owner_id text NOT NULL REFERENCES {{schema}}.fitness_accounts(owner_id),
  id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  data jsonb,
  mcp_connection text,
  deleted boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id,id),
  CHECK ((deleted AND data IS NULL) OR (NOT deleted AND data IS NOT NULL))
);
ALTER TABLE {{schema}}.fitness_records ADD COLUMN IF NOT EXISTS mcp_connection text;
CREATE TABLE IF NOT EXISTS {{schema}}.fitness_operations (
  owner_id text NOT NULL REFERENCES {{schema}}.fitness_accounts(owner_id),
  id uuid NOT NULL,
  fingerprint text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id,id)
);
CREATE INDEX IF NOT EXISTS fitness_operations_records ON {{schema}}.fitness_operations(owner_id, created_at, id)
  WHERE jsonb_typeof(result->'record') = 'object';
CREATE INDEX IF NOT EXISTS fitness_operations_results ON {{schema}}.fitness_operations(owner_id, created_at, id)
  WHERE result ? 'full' AND NOT (result ? 'keep')
    AND NOT (result->'full' ? 'reviewUrl') AND NOT (result->'receipt' ? 'reviewUrl');
CREATE INDEX IF NOT EXISTS fitness_operations_undo ON {{schema}}.fitness_operations(owner_id, (result->'undo'->>'connectionId'), created_at, id)
  WHERE result ? 'undo';
CREATE INDEX IF NOT EXISTS fitness_operations_undo_markers ON {{schema}}.fitness_operations(owner_id, (result->'undo'->>'connectionId'), created_at, id)
  WHERE result ? 'undo' AND NOT (result ? 'full');
CREATE UNIQUE INDEX IF NOT EXISTS fitness_weight_date ON {{schema}}.fitness_records(owner_id, (data->>'date')) WHERE deleted=false AND data->>'kind'='weight';
CREATE UNIQUE INDEX IF NOT EXISTS fitness_active_workout ON {{schema}}.fitness_records(owner_id) WHERE deleted=false AND data->>'kind'='workout' AND data->>'finishedAt' IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS fitness_workout_correction ON {{schema}}.fitness_records(owner_id, (data->>'workoutId')) WHERE deleted=false AND data->>'kind'='workoutCorrection';
CREATE TABLE IF NOT EXISTS {{schema}}.fitness_plan_proposals (
  owner_id text NOT NULL REFERENCES {{schema}}.fitness_accounts(owner_id),
  id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','dismissed','replaced')),
  plan jsonb NOT NULL,
  plan_details jsonb,
  custom_exercise_movements jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  PRIMARY KEY (owner_id,id),
  CHECK ((status = 'pending') = (decided_at IS NULL))
);
ALTER TABLE {{schema}}.fitness_plan_proposals ADD COLUMN IF NOT EXISTS custom_exercise_movements jsonb NOT NULL DEFAULT '{}';
ALTER TABLE {{schema}}.fitness_plan_proposals ADD COLUMN IF NOT EXISTS plan_details jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS fitness_plan_proposal_pending ON {{schema}}.fitness_plan_proposals(owner_id) WHERE status = 'pending';
CREATE TABLE IF NOT EXISTS {{schema}}.fitness_photos (
  owner_id text NOT NULL REFERENCES {{schema}}.fitness_accounts(owner_id),
  id uuid NOT NULL,
  name text NOT NULL,
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp')),
  bytes bytea CHECK (octet_length(bytes) <= 5242880),
  object_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id,id),
  CONSTRAINT fitness_photos_one_source CHECK ((bytes IS NULL) <> (object_key IS NULL))
);
-- A photo's bytes live in the photo bucket under object_key, an opaque
-- digest. Photos saved before the bucket keep their bytes here until
-- scripts/photos-to-r2.ts moves them; each row holds exactly one of the two.
-- Rows written by earlier deployments carry bytes and no key, so they
-- satisfy the check and those deployments keep reading them.
ALTER TABLE {{schema}}.fitness_photos ADD COLUMN IF NOT EXISTS object_key text;
ALTER TABLE {{schema}}.fitness_photos ALTER COLUMN bytes DROP NOT NULL;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '{{schema}}.fitness_photos'::regclass AND conname = 'fitness_photos_one_source') THEN
    ALTER TABLE {{schema}}.fitness_photos ADD CONSTRAINT fitness_photos_one_source CHECK ((bytes IS NULL) <> (object_key IS NULL));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS fitness_photo_object_key ON {{schema}}.fitness_photos(object_key);
-- Photo objects to remove from the bucket: those of removed photos and
-- erased accounts, and those an upload or move writes before its row
-- commits. upload_id is the lease of the upload still writing the object,
-- and retry_at the end of its window; only that upload can name the object
-- in a row, and only while it holds the lease. Revoking the lease keeps the
-- window, so an object still being written is removed once the window
-- ends. The daily account deletion job removes the objects whose retry_at
-- has passed. location names the bucket that holds the object, and the
-- object is removed only there, by Fitness configured with that bucket.
-- Cleanup never removes an entry without one; set its location to the
-- bucket that holds the object.
CREATE TABLE IF NOT EXISTS {{schema}}.fitness_pending_photo_deletions (
  object_key text PRIMARY KEY,
  owner_id text NOT NULL,
  upload_id uuid,
  retry_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE {{schema}}.fitness_pending_photo_deletions ADD COLUMN IF NOT EXISTS location text;
CREATE INDEX IF NOT EXISTS fitness_pending_photo_deletion_owner ON {{schema}}.fitness_pending_photo_deletions(owner_id);
CREATE INDEX IF NOT EXISTS fitness_pending_photo_deletion_retry ON {{schema}}.fitness_pending_photo_deletions(retry_at);
-- Every row that stops naming an object, whichever statement removes or
-- changes it, queues that object in the same transaction, in the bucket
-- the database records: a row names an object only once the bucket that
-- holds it is recorded. Rows that hold
-- their bytes queue nothing. It runs as the table owner, so a role without
-- grants on the queue, such as one releases before the photo bucket use,
-- can still remove photos.
CREATE OR REPLACE FUNCTION {{schema}}.fitness_queue_photo_object()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO {{schema}}.fitness_pending_photo_deletions AS pending (object_key, owner_id, location)
    VALUES (
      OLD.object_key,
      OLD.owner_id,
      (SELECT location FROM {{schema}}.fitness_photo_bucket)
    )
    ON CONFLICT (object_key) DO UPDATE
      SET upload_id = NULL,
        location = coalesce(pending.location, EXCLUDED.location);
  RETURN NULL;
END;
$$;
CREATE OR REPLACE TRIGGER fitness_queue_photo_object_delete
  AFTER DELETE ON {{schema}}.fitness_photos
  FOR EACH ROW WHEN (OLD.object_key IS NOT NULL)
  EXECUTE FUNCTION {{schema}}.fitness_queue_photo_object();
CREATE OR REPLACE TRIGGER fitness_queue_photo_object_update
  AFTER UPDATE OF object_key ON {{schema}}.fitness_photos
  FOR EACH ROW WHEN (OLD.object_key IS NOT NULL AND OLD.object_key IS DISTINCT FROM NEW.object_key)
  EXECUTE FUNCTION {{schema}}.fitness_queue_photo_object();
-- The bucket that holds Fitness's photo objects, recorded with the first
-- photo an upload or move stores there. Fitness refuses uploads, moves,
-- cleanup and reads with any other bucket, so a copy can't land where
-- cleanup never looks.
CREATE TABLE IF NOT EXISTS {{schema}}.fitness_photo_bucket (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  location text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Erasure that doesn't remove photo objects, as in releases before the
-- photo bucket, can't finish while the account has objects queued: it
-- would report the account deleted with its photos still stored. It
-- removes the account row and always queues the Clerk deletion, even when
-- a newer release already removed the row, so both are refused. Fitness
-- declares fitness.photo_objects = 'removed' in erasure that removes them.
-- It runs as the table owner, so roles without grants on the queue, as in
-- those releases, meet this refusal rather than a permission error.
CREATE OR REPLACE FUNCTION {{schema}}.fitness_require_photo_cleanup()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  owner text := CASE WHEN TG_OP = 'DELETE' THEN OLD.owner_id ELSE NEW.owner_id END;
BEGIN
  IF coalesce(current_setting('fitness.photo_objects', true), '') <> 'removed'
    AND EXISTS (
      SELECT 1 FROM {{schema}}.fitness_pending_photo_deletions
      WHERE owner_id = owner
    ) THEN
    RAISE EXCEPTION 'Fitness has been updated. Reload this page, then delete your account again.' USING ERRCODE = '55000';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
CREATE OR REPLACE TRIGGER fitness_require_photo_cleanup
  BEFORE DELETE ON {{schema}}.fitness_accounts
  FOR EACH ROW EXECUTE FUNCTION {{schema}}.fitness_require_photo_cleanup();
-- Each Apple Health sample Fitness has synced, the record it became or matched,
-- that record's date and revision, and a run sample's measurements and plan tag.
CREATE TABLE IF NOT EXISTS {{schema}}.fitness_health_samples (
  owner_id text NOT NULL REFERENCES {{schema}}.fitness_accounts(owner_id),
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
ALTER TABLE {{schema}}.fitness_health_samples ADD COLUMN IF NOT EXISTS plan_session_id uuid;
CREATE INDEX IF NOT EXISTS fitness_health_sample_record ON {{schema}}.fitness_health_samples(owner_id, record_id);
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
CREATE TABLE IF NOT EXISTS {{schema}}.fitness_device_enrollments (
  owner_id text NOT NULL REFERENCES {{schema}}.fitness_accounts(owner_id),
  token_digest text PRIMARY KEY CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  installation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- The ID Clerk verified for the token, which identifies it however it is
-- encoded. Rows recorded before it existed keep only the digest.
ALTER TABLE {{schema}}.fitness_device_enrollments ADD COLUMN IF NOT EXISTS token_id text;
ALTER TABLE {{schema}}.fitness_device_enrollments ADD COLUMN IF NOT EXISTS attempt_id uuid;
UPDATE {{schema}}.fitness_device_enrollments SET attempt_id = gen_random_uuid() WHERE attempt_id IS NULL;
ALTER TABLE {{schema}}.fitness_device_enrollments ALTER COLUMN attempt_id SET NOT NULL;
ALTER TABLE {{schema}}.fitness_device_enrollments ADD COLUMN IF NOT EXISTS key_state text NOT NULL DEFAULT 'pending';
ALTER TABLE {{schema}}.fitness_device_enrollments ADD COLUMN IF NOT EXISTS key_id text;
ALTER TABLE {{schema}}.fitness_device_enrollments ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT false;
ALTER TABLE {{schema}}.fitness_device_enrollments ADD COLUMN IF NOT EXISTS charged_at timestamptz;
-- The keys an attempt's swap replaced, so a read after a lost commit reply
-- knows which to revoke.
ALTER TABLE {{schema}}.fitness_device_enrollments ADD COLUMN IF NOT EXISTS replaced_key_ids text[];
-- The app's own count of enrollment attempts for the installation, so an
-- earlier attempt never replaces a later one's key. Rows recorded before
-- it existed have none and count lowest.
ALTER TABLE {{schema}}.fitness_device_enrollments ADD COLUMN IF NOT EXISTS enrollment_sequence bigint;
-- Keys issued before charged_at existed count from when they were recorded.
UPDATE {{schema}}.fitness_device_enrollments SET charged_at = created_at WHERE key_state = 'issued' AND charged_at IS NULL;
-- Earlier versions checked key_state without ambiguous, and the active key
-- under a generated name.
ALTER TABLE {{schema}}.fitness_device_enrollments DROP CONSTRAINT IF EXISTS fitness_device_enrollments_key_state_check;
ALTER TABLE {{schema}}.fitness_device_enrollments DROP CONSTRAINT IF EXISTS fitness_device_enrollments_check;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '{{schema}}.fitness_device_enrollments'::regclass AND conname = 'fitness_device_enrollments_token_id_key') THEN
    ALTER TABLE {{schema}}.fitness_device_enrollments ADD CONSTRAINT fitness_device_enrollments_token_id_key UNIQUE (token_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '{{schema}}.fitness_device_enrollments'::regclass AND conname = 'fitness_device_enrollments_attempt_id_key') THEN
    ALTER TABLE {{schema}}.fitness_device_enrollments ADD CONSTRAINT fitness_device_enrollments_attempt_id_key UNIQUE (attempt_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '{{schema}}.fitness_device_enrollments'::regclass AND conname = 'fitness_device_enrollment_key_state') THEN
    ALTER TABLE {{schema}}.fitness_device_enrollments ADD CONSTRAINT fitness_device_enrollment_key_state CHECK (key_state IN ('pending','issued','ambiguous','failed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '{{schema}}.fitness_device_enrollments'::regclass AND conname = 'fitness_device_enrollment_active_key') THEN
    ALTER TABLE {{schema}}.fitness_device_enrollments ADD CONSTRAINT fitness_device_enrollment_active_key CHECK (NOT active OR (key_state = 'issued' AND key_id IS NOT NULL));
  END IF;
END $$;
DROP INDEX IF EXISTS {{schema}}.fitness_device_enrollment_pending;
CREATE INDEX IF NOT EXISTS fitness_device_enrollment_created ON {{schema}}.fitness_device_enrollments(created_at);
CREATE INDEX IF NOT EXISTS fitness_device_enrollment_owner ON {{schema}}.fitness_device_enrollments(owner_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS fitness_device_enrollment_active ON {{schema}}.fitness_device_enrollments(owner_id, installation_id) WHERE active;
-- Unused. Earlier versions issued device keys one at a time per owner under
-- a lease row here. Enrollment now serializes on the account row, and the
-- table is kept so existing databases need no destructive change.
CREATE TABLE IF NOT EXISTS {{schema}}.fitness_device_issuance_leases (
  owner_id text PRIMARY KEY,
  holder uuid NOT NULL,
  expires_at timestamptz NOT NULL
);
-- Enrollment attempts across all servers, per one-minute window, counted
-- before any Clerk call. Enrollment removes windows older than an hour.
CREATE TABLE IF NOT EXISTS {{schema}}.fitness_device_attempt_windows (
  window_start timestamptz PRIMARY KEY,
  attempts integer NOT NULL
);
-- The highest enrollment sequence each installation's app has sent, kept
-- whatever became of that attempt, so an earlier attempt never takes over
-- from a later one, even a later one that failed.
CREATE TABLE IF NOT EXISTS {{schema}}.fitness_device_sequences (
  owner_id text NOT NULL REFERENCES {{schema}}.fitness_accounts(owner_id),
  installation_id uuid NOT NULL,
  max_seen bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, installation_id)
);
-- How often accepted plans add each kind of custom exercise, so the catalogue
-- can grow toward what people train. The name column holds a published movement
-- code. Its column name lets earlier deployments still write pattern counts.
CREATE TABLE IF NOT EXISTS {{schema}}.fitness_custom_exercise_demand (
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160),
  equipment text NOT NULL,
  load text NOT NULL,
  pattern text NOT NULL,
  requests integer NOT NULL DEFAULT 1 CHECK (requests > 0),
  first_requested date NOT NULL DEFAULT current_date,
  last_requested date NOT NULL DEFAULT current_date,
  PRIMARY KEY (name, equipment, load, pattern)
);
CREATE OR REPLACE FUNCTION {{schema}}.fitness_scrub_exercise_demand()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- Earlier writers sort by name before this trigger groups by pattern.
  -- Serialize their inserts so those different orders cannot deadlock.
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME, 171141943));
  END IF;
  IF NOT coalesce(NEW.name = ANY(TG_ARGV[0]::text[]), false) THEN
    NEW.name := 'other';
    NEW.equipment := '';
    NEW.load := '';
  END IF;
  RETURN NEW;
END;
$$;
DO $movement_demand$
DECLARE
  -- Keep these codes in sync with customMovements in @bent/fitness-contracts.
  codes constant text[] := ARRAY[
    'band-pull-apart', 'box-jump', 'cable-crunch', 'cable-pull-through',
    'cable-woodchop', 'copenhagen-plank', 'dead-hang', 'face-pull',
    'glute-ham-raise', 'hanging-knee-raise', 'hip-abduction', 'hip-adduction',
    'landmine-press', 'landmine-row', 'nordic-curl', 'pallof-press', 'pec-deck',
    'pistol-squat', 'sled-push', 'straight-arm-pulldown', 'wrist-curl'
  ];
BEGIN
  -- Pass the codes directly so writers need only the table privileges.
  EXECUTE format(
    'CREATE OR REPLACE TRIGGER fitness_custom_exercise_demand_movement
     BEFORE INSERT OR UPDATE OF name, equipment, load ON {{schema}}.fitness_custom_exercise_demand
     FOR EACH ROW EXECUTE FUNCTION {{schema}}.fitness_scrub_exercise_demand(%L)',
    codes::text
  );
  -- Merge earlier requests by pattern and keep the first and latest dates.
  WITH legacy AS (
    DELETE FROM {{schema}}.fitness_custom_exercise_demand
    WHERE NOT (name = ANY(codes))
      AND (name <> 'other' OR equipment <> '' OR load <> '')
    RETURNING pattern, requests, first_requested, last_requested
  )
  INSERT INTO {{schema}}.fitness_custom_exercise_demand AS demand
    (name, equipment, load, pattern, requests, first_requested, last_requested)
  SELECT 'other', '', '', pattern, sum(requests), min(first_requested), max(last_requested)
  FROM legacy GROUP BY pattern
  ON CONFLICT (name, equipment, load, pattern) DO UPDATE SET
    requests = demand.requests + EXCLUDED.requests,
    first_requested = least(demand.first_requested, EXCLUDED.first_requested),
    last_requested = greatest(demand.last_requested, EXCLUDED.last_requested);
END;
$movement_demand$;
ALTER TABLE {{schema}}.fitness_custom_exercise_demand ENABLE ALWAYS TRIGGER fitness_custom_exercise_demand_movement;
-- Reports that an exercise illustration looks wrong. A row holds the
-- exercise, the revision of the sheet the person was viewing, one of the
-- report reasons in @bent/fitness-contracts/reports and an optional note.
-- status is open until the app owner resolves it with
-- scripts/illustration-reports.ts. Each account has at most one open report
-- per sheet revision; reporting that sheet again replaces its reason and
-- note.
CREATE TABLE IF NOT EXISTS {{schema}}.fitness_illustration_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL REFERENCES {{schema}}.fitness_accounts(owner_id),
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
CREATE UNIQUE INDEX IF NOT EXISTS fitness_illustration_report_open ON {{schema}}.fitness_illustration_reports(owner_id, exercise, revision) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS fitness_illustration_report_status ON {{schema}}.fitness_illustration_reports(status, exercise, revision);

-- Keep a digest after erasure so a save authorised before deletion cannot
-- recreate the account. New sign-ups get a different Clerk user ID.
CREATE TABLE IF NOT EXISTS {{schema}}.fitness_account_deletions (
  owner_digest bytea PRIMARY KEY CHECK (octet_length(owner_digest) = 32)
);

CREATE OR REPLACE FUNCTION {{schema}}.fitness_prevent_deleted_account_insert()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.owner_id, 171141942));
  IF EXISTS (
    SELECT 1 FROM {{schema}}.fitness_account_deletions
    WHERE owner_digest = sha256(convert_to(NEW.owner_id, 'UTF8'))
  ) THEN
    RAISE EXCEPTION 'This Fitness account has been deleted.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER fitness_prevent_deleted_account_insert
  BEFORE INSERT ON {{schema}}.fitness_accounts
  FOR EACH ROW EXECUTE FUNCTION {{schema}}.fitness_prevent_deleted_account_insert();

-- Clerk requests can fail after Fitness data is erased. Retain the ID only
-- until Clerk confirms deletion so a scheduled retry can finish the request.
CREATE TABLE IF NOT EXISTS {{schema}}.fitness_pending_clerk_deletions (
  owner_id text PRIMARY KEY,
  retry_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fitness_pending_clerk_deletions_retry
  ON {{schema}}.fitness_pending_clerk_deletions (retry_at, owner_id);
CREATE OR REPLACE TRIGGER fitness_require_photo_cleanup
  BEFORE INSERT ON {{schema}}.fitness_pending_clerk_deletions
  FOR EACH ROW EXECUTE FUNCTION {{schema}}.fitness_require_photo_cleanup();
-- A pending deletion stays until the account's photo objects are gone,
-- whichever release's job finishes the Clerk request, so the deletion
-- receipt reports it pending until then. It runs as the table owner, so
-- roles without grants on the queue meet this refusal rather than a
-- permission error.
CREATE OR REPLACE FUNCTION {{schema}}.fitness_keep_clerk_deletion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM {{schema}}.fitness_pending_photo_deletions
    WHERE owner_id = OLD.owner_id
  ) THEN
    RAISE EXCEPTION 'Fitness is still removing this account''s photos.' USING ERRCODE = '55000';
  END IF;
  RETURN OLD;
END;
$$;
CREATE OR REPLACE TRIGGER fitness_keep_clerk_deletion
  BEFORE DELETE ON {{schema}}.fitness_pending_clerk_deletions
  FOR EACH ROW EXECUTE FUNCTION {{schema}}.fitness_keep_clerk_deletion();
-- The photo trigger functions run as the table owner, so only the owner
-- may call them or attach them to a table. Their triggers fire for every
-- role.
REVOKE ALL ON FUNCTION {{schema}}.fitness_queue_photo_object() FROM PUBLIC;
REVOKE ALL ON FUNCTION {{schema}}.fitness_require_photo_cleanup() FROM PUBLIC;
REVOKE ALL ON FUNCTION {{schema}}.fitness_keep_clerk_deletion() FROM PUBLIC;

-- A short-lived bearer receipt lets the browser recover a lost delete response
-- after Clerk has removed the session. Keep only digests.
CREATE TABLE IF NOT EXISTS {{schema}}.fitness_account_deletion_receipts (
  state_digest bytea NOT NULL CHECK (octet_length(state_digest) = 32),
  owner_digest bytea NOT NULL CHECK (octet_length(owner_digest) = 32),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  PRIMARY KEY (state_digest, owner_digest)
);

-- The write guard. Each Fitness transaction declares the records contract
-- its code understands in fitness.contract, for that transaction only.
-- Code that declares none counts as contract 4. Every insert, update,
-- delete or truncate on the tables a records contract shapes, listed in
-- src/server/tables.ts, fails with SQLSTATE FC001 while the declared
-- contract is older than the stored one, even when it changes no rows,
-- and with FC002 while the stored contract's row is missing. At stored
-- contract 4 it refuses nothing.
CREATE OR REPLACE FUNCTION {{schema}}.fitness_require_contract()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  declared integer := coalesce(nullif(current_setting('fitness.contract', true), '')::integer, 4);
  stored integer;
BEGIN
  -- Lock the version row so an older repeatable-read snapshot fails
  -- with a serialization error after a concurrent raise.
  SELECT contract INTO stored FROM {{schema}}.fitness_records_contract WHERE singleton FOR SHARE;
  IF stored IS NULL THEN
    RAISE EXCEPTION 'fitness_records_contract has no row, so Fitness can''t change its records. Restore the table together with the records.'
      USING ERRCODE = 'FC002';
  END IF;
  IF stored < {{schema}}.fitness_contract_floor() THEN
    RAISE EXCEPTION 'The stored records contract is below the last raise. Restore it together with the records.'
      USING ERRCODE = 'FC002';
  END IF;
  IF declared < stored THEN
    RAISE EXCEPTION 'Fitness stores records contract %, and this code declares %, so it can''t change Fitness''s records. Release the current version of Fitness.', stored, declared
      USING ERRCODE = 'FC001';
  END IF;
  RETURN NULL;
END;
$$;
-- It runs as the table owner, so only the owner may call it or attach it
-- to a table. Its triggers fire for every role.
REVOKE ALL ON FUNCTION {{schema}}.fitness_require_contract() FROM PUBLIC;
DO $guard$
DECLARE
  guarded text;
BEGIN
  FOREACH guarded IN ARRAY ARRAY['fitness_records', 'fitness_operations', 'fitness_plan_proposals', 'fitness_health_samples'] LOOP
    EXECUTE format(
      'CREATE OR REPLACE TRIGGER fitness_require_contract BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON {{schema}}.%I FOR EACH STATEMENT EXECUTE FUNCTION {{schema}}.fitness_require_contract()',
      guarded
    );
  END LOOP;
END
$guard$;

-- Code from main between contract 4 and this release named the records,
-- receipts and plan proposals <name>_c<contract> once the stored contract
-- reached 5, and its schema.sql created tables under those names. Each of
-- those names, for every contract from 5 to the stored one, holds a view
-- here whose reads and writes fail with SQLSTATE FC001, so that code and
-- its schema.sql can neither read nor save records. A raise reserves the
-- names for its target the same way. Each view has the columns those
-- tables had, declared here rather than taken from the current tables, so
-- later migrations can drop, rename or retype the current tables' columns.
CREATE OR REPLACE FUNCTION {{schema}}.fitness_refuse_renamed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'Fitness no longer uses this table. Release the current version of Fitness.'
    USING ERRCODE = 'FC001';
END;
$$;
CREATE OR REPLACE FUNCTION {{schema}}.fitness_reserve_renamed(upto integer)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  base text;
  version integer;
  name text;
  columns text;
  earlier_columns text;
  declared_columns text;
  options text;
BEGIN
  FOR version IN 5..greatest(upto, 5) LOOP
    FOREACH base IN ARRAY ARRAY['fitness_records', 'fitness_operations', 'fitness_plan_proposals'] LOOP
      name := base || '_c' || version;
      columns := CASE base
        WHEN 'fitness_records' THEN
          'owner_id text, id uuid, revision integer, data jsonb, mcp_connection text, deleted boolean, updated_at timestamptz'
        WHEN 'fitness_operations' THEN
          'owner_id text, id uuid, fingerprint text, result jsonb, created_at timestamptz'
        ELSE
          'owner_id text, id uuid, status text, plan jsonb, plan_details jsonb, custom_exercise_movements jsonb, created_at timestamptz, decided_at timestamptz'
      END;
      -- Earlier placeholders read every column of a refuser returning the
      -- current table's row type, which pinned those columns. Those views
      -- and refusers stay, with their owners, privileges, options and
      -- triggers. Each view now scans its refuser beside an empty record
      -- that declares the view's columns, and reads only those. Reading it
      -- needs the same privileges, plans the refuser's scan the same way and
      -- fails the same way, and the table's columns are free.
      PERFORM 1
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_type t ON t.oid = p.prorettype
      WHERE p.oid = pg_catalog.to_regprocedure('{{schema}}.' || pg_catalog.quote_ident(name || '_refuse') || '()')
        AND t.typrelid <> 0;
      IF FOUND THEN
        EXECUTE format('ALTER FUNCTION {{schema}}.%I() SET search_path = pg_catalog, pg_temp', name || '_refuse');
        options := NULL;
        SELECT pg_catalog.string_agg(format('refused.%I AS %I', 'fitness_column_' || kept.place, kept.column_name), ', ' ORDER BY kept.place),
          pg_catalog.string_agg(format('%I %s', 'fitness_column_' || kept.place, kept.column_type), ', ' ORDER BY kept.place)
        INTO earlier_columns, declared_columns
        FROM (
          SELECT a.attnum AS place, a.attname::text AS column_name,
            pg_catalog.format_type(a.atttypid, a.atttypmod)
              || CASE WHEN a.attcollation <> ty.typcollation THEN ' COLLATE ' || a.attcollation::pg_catalog.regcollation::text ELSE '' END
              AS column_type
          FROM pg_catalog.pg_attribute a
          JOIN pg_catalog.pg_type ty ON ty.oid = a.atttypid
          WHERE a.attrelid = pg_catalog.to_regclass('{{schema}}.' || pg_catalog.quote_ident(name))
            AND a.attnum > 0 AND NOT a.attisdropped
        ) kept;
        IF earlier_columns IS NULL THEN
          SELECT pg_catalog.string_agg(format('refused.%I AS %I', 'fitness_column_' || declared.place, pg_catalog.split_part(declared.item, ' ', 1)), ', ' ORDER BY declared.place),
            pg_catalog.string_agg(format('%I %s', 'fitness_column_' || declared.place, pg_catalog.split_part(declared.item, ' ', 2)), ', ' ORDER BY declared.place)
          INTO earlier_columns, declared_columns
          FROM pg_catalog.unnest(pg_catalog.string_to_array(columns, ', ')) WITH ORDINALITY AS declared(item, place);
        ELSE
          SELECT ' WITH (' || pg_catalog.array_to_string(c.reloptions, ', ') || ')' INTO options
          FROM pg_catalog.pg_class c
          WHERE c.oid = pg_catalog.to_regclass('{{schema}}.' || pg_catalog.quote_ident(name));
        END IF;
        EXECUTE format(
          'CREATE OR REPLACE VIEW {{schema}}.%I%s AS SELECT %s FROM ROWS FROM (pg_catalog.jsonb_to_record(''{}''::jsonb) AS (%s), {{schema}}.%I()) AS refused',
          name, coalesce(options, ''), earlier_columns, declared_columns, name || '_refuse'
        );
      ELSE
        EXECUTE format(
          'CREATE OR REPLACE FUNCTION {{schema}}.%I() RETURNS TABLE (%s) LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $read$ BEGIN RAISE EXCEPTION %L USING ERRCODE = %L; END $read$',
          name || '_refuse', columns,
          'Fitness no longer uses this table. Release the current version of Fitness.', 'FC001'
        );
        EXECUTE format('CREATE OR REPLACE VIEW {{schema}}.%I AS SELECT * FROM {{schema}}.%I()', name, name || '_refuse');
      END IF;
      EXECUTE format(
        'CREATE OR REPLACE TRIGGER fitness_refuse_renamed INSTEAD OF INSERT OR UPDATE OR DELETE ON {{schema}}.%I FOR EACH ROW EXECUTE FUNCTION {{schema}}.fitness_refuse_renamed()',
        name
      );
    END LOOP;
  END LOOP;
END;
$$;
SELECT {{schema}}.fitness_reserve_renamed(contract) FROM {{schema}}.fitness_records_contract WHERE singleton;
