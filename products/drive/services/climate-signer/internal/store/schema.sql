CREATE TABLE settings (
  name TEXT PRIMARY KEY,
  value BLOB NOT NULL
) STRICT;

CREATE TABLE command_switch (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  generation INTEGER NOT NULL,
  changed_at INTEGER NOT NULL
) STRICT;

INSERT INTO command_switch (id, enabled, generation, changed_at) VALUES (1, 0, 1, 0);

CREATE TABLE used_messages (
  id TEXT PRIMARY KEY,
  forget_at INTEGER NOT NULL
) STRICT;

CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  credential BLOB NOT NULL,
  added_at INTEGER NOT NULL,
  removed_at INTEGER
) STRICT;

CREATE TABLE enrolments (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  session BLOB,
  used_at INTEGER
) STRICT;

CREATE TABLE commands (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  client_request_id TEXT NOT NULL,
  vehicle TEXT NOT NULL,
  action TEXT NOT NULL,
  tenths_c INTEGER NOT NULL,
  mode TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  nonce BLOB NOT NULL,
  generation INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN (
    'checking', 'pending', 'approved', 'sending',
    'succeeded', 'rejected', 'unknown', 'expired', 'denied'
  )),
  reason TEXT NOT NULL,
  passkey_id TEXT,
  updated_at INTEGER NOT NULL,
  cleared_at INTEGER,
  UNIQUE (user_id, client_id, connection_id, grant_id, client_request_id)
) STRICT;

CREATE INDEX commands_by_user ON commands (user_id, created_at);
CREATE INDEX commands_by_vehicle ON commands (vehicle, created_at);

CREATE TRIGGER commands_keep_details BEFORE UPDATE ON commands
WHEN OLD.user_id IS NOT NEW.user_id
  OR OLD.id IS NOT NEW.id
  OR OLD.connection_id IS NOT NEW.connection_id
  OR OLD.client_id IS NOT NEW.client_id
  OR OLD.client_name IS NOT NEW.client_name
  OR OLD.grant_id IS NOT NEW.grant_id
  OR OLD.client_request_id IS NOT NEW.client_request_id
  OR OLD.vehicle IS NOT NEW.vehicle
  OR OLD.action IS NOT NEW.action
  OR OLD.tenths_c IS NOT NEW.tenths_c
  OR OLD.created_at IS NOT NEW.created_at
  OR OLD.nonce IS NOT NEW.nonce
  OR OLD.generation IS NOT NEW.generation
  OR (OLD.state != 'checking' AND (
    OLD.mode IS NOT NEW.mode
    OR OLD.issued_at IS NOT NEW.issued_at
    OR OLD.expires_at IS NOT NEW.expires_at
  ))
BEGIN
  SELECT RAISE(ABORT, 'command details are fixed');
END;

CREATE TRIGGER commands_move_forward BEFORE UPDATE OF state ON commands
WHEN NEW.state IS NOT OLD.state AND NOT (
  (OLD.state = 'checking' AND NEW.state IN ('pending', 'rejected', 'expired'))
  OR (OLD.state = 'pending' AND NEW.state IN ('approved', 'rejected', 'expired', 'denied'))
  OR (OLD.state = 'approved' AND NEW.state IN ('sending', 'rejected', 'expired'))
  OR (OLD.state = 'sending' AND NEW.state IN ('succeeded', 'rejected', 'unknown'))
)
BEGIN
  SELECT RAISE(ABORT, 'command state cannot move that way');
END;

CREATE TRIGGER commands_are_kept BEFORE DELETE ON commands
BEGIN
  SELECT RAISE(ABORT, 'commands are kept');
END;

CREATE TABLE log (
  number INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  event TEXT NOT NULL,
  user_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  vehicle TEXT NOT NULL,
  passkey_id TEXT NOT NULL,
  action TEXT NOT NULL,
  tenths_c INTEGER NOT NULL,
  mode TEXT NOT NULL,
  reason TEXT NOT NULL,
  previous_hash TEXT NOT NULL,
  hash TEXT NOT NULL
) STRICT;

CREATE TRIGGER log_is_fixed BEFORE UPDATE ON log
BEGIN
  SELECT RAISE(ABORT, 'the log is append-only');
END;

CREATE TRIGGER log_is_kept BEFORE DELETE ON log
BEGIN
  SELECT RAISE(ABORT, 'the log is append-only');
END;
