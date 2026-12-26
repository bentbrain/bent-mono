package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"errors"
	"time"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/climate"
)

// Limits apply to each car and to each user.
const (
	ShortWindow  = 10 * time.Minute
	ShortLimit   = 3
	LongWindow   = 24 * time.Hour
	LongLimit    = 20
	ApprovalTime = 2 * time.Minute
	checkingTime = 30 * time.Second
	// SendTime is the least time an approval must have left when its command leaves the signer.
	SendTime = 5 * time.Second
)

var (
	// ErrChanged means the client reused a request ID with different details.
	ErrChanged = errors.New("request ID was used with different details")
	// ErrOpen means the car or user already has a command in progress.
	ErrOpen = errors.New("another command is in progress")
	// ErrLimit means the car or user reached a limit.
	ErrLimit = errors.New("limit reached")
	// ErrUnknownResult means an earlier command for the car has an unknown result.
	ErrUnknownResult = errors.New("an earlier result is unknown")
	// ErrLate means an approval ran out of time before its command was sent.
	ErrLate = errors.New("the approval ran out of time")
)

// Origin is who asked for a command. Drive chooses these values, so the database keeps only a keyed
// reference to each one, except for the member, who is in the owner list, and the app's name.
type Origin struct {
	UserID       string
	ConnectionID string
	ClientID     string
	ClientName   string
	GrantID      string
	RequestID    string
}

func (s *Store) referenced(origin Origin) Origin {
	origin.ConnectionID = s.reference("connection", origin.ConnectionID)
	origin.ClientID = s.reference("client", origin.ClientID)
	origin.GrantID = s.reference("grant", origin.GrantID)
	origin.RequestID = s.reference("request", origin.RequestID)
	return origin
}

// CameFrom reports whether the same member, app and grant asked for a command.
func (s *Store) CameFrom(item Command, origin Origin) bool {
	origin = s.referenced(origin)
	return item.UserID == origin.UserID && item.ConnectionID == origin.ConnectionID &&
		item.ClientID == origin.ClientID && item.GrantID == origin.GrantID
}

// Command is a stored command. The IDs in its Origin are references.
type Command struct {
	ID string
	Origin
	Vehicle    string
	Command    climate.Command
	Mode       climate.Mode
	CreatedAt  time.Time
	IssuedAt   time.Time
	ExpiresAt  time.Time
	Nonce      []byte
	Generation int64
	State      climate.State
	Reason     climate.Reason
	PasskeyID  string
	UpdatedAt  time.Time
	ClearedAt  time.Time
}

// NeedsClearing reports whether the command blocks its car until a person clears it.
func (c Command) NeedsClearing() bool {
	return c.State == climate.Unknown && c.ClearedAt.IsZero()
}

// Record returns the canonical record for the command. The caller supplies the VIN from its own
// configuration.
func (c Command) Record(vin string) climate.Record {
	return climate.Record{
		CommandID: c.ID, UserID: c.UserID, ConnectionID: c.ConnectionID, VIN: vin,
		Command: c.Command, Mode: c.Mode, IssuedAt: c.IssuedAt, ExpiresAt: c.ExpiresAt, Nonce: c.Nonce,
	}
}

const commandColumns = `id, user_id, connection_id, client_id, client_name, grant_id,
	client_request_id, vehicle, action, tenths_c, mode, created_at, issued_at, expires_at, nonce,
	generation, state, reason, passkey_id, updated_at, cleared_at`

type scanner interface{ Scan(...any) error }

func scanCommand(row scanner) (Command, error) {
	var (
		item                                    Command
		createdAt, issuedAt, expiresAt, updated int64
		passkeyID                               sql.NullString
		clearedAt                               sql.NullInt64
	)
	err := row.Scan(
		&item.ID, &item.UserID, &item.ConnectionID, &item.ClientID, &item.ClientName, &item.GrantID,
		&item.RequestID, &item.Vehicle, &item.Command.Action, &item.Command.TenthsC, &item.Mode,
		&createdAt, &issuedAt, &expiresAt, &item.Nonce, &item.Generation, &item.State, &item.Reason,
		&passkeyID, &updated, &clearedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return Command{}, ErrNotFound
	}
	if err != nil {
		return Command{}, err
	}
	item.CreatedAt = time.UnixMilli(createdAt)
	item.IssuedAt = time.UnixMilli(issuedAt)
	item.ExpiresAt = time.UnixMilli(expiresAt)
	item.UpdatedAt = time.UnixMilli(updated)
	item.PasskeyID = passkeyID.String
	if clearedAt.Valid {
		item.ClearedAt = time.UnixMilli(clearedAt.Int64)
	}
	return item, nil
}

func (tx *transaction) command(ctx context.Context, id string) (Command, error) {
	return scanCommand(tx.QueryRowContext(
		ctx, "SELECT "+commandColumns+" FROM commands WHERE id = ?", id,
	))
}

func (tx *transaction) logCommand(ctx context.Context, item Command, event string) error {
	return tx.log(ctx, entry{
		event: event, userID: item.UserID, clientID: item.ClientID, grantID: item.GrantID,
		commandID: item.ID, vehicle: item.Vehicle, passkeyID: item.PasskeyID,
		action: string(item.Command.Action), tenthsC: item.Command.TenthsC, mode: string(item.Mode),
		reason: string(item.Reason),
	})
}

// move changes a command's state if it is still in the expected one.
func (tx *transaction) move(
	ctx context.Context, item Command, to climate.State, reason climate.Reason,
) (Command, error) {
	result, err := tx.ExecContext(
		ctx, "UPDATE commands SET state = ?, reason = ?, passkey_id = ?, updated_at = ? WHERE id = ? AND state = ?",
		to, reason, sql.NullString{String: item.PasskeyID, Valid: item.PasskeyID != ""},
		tx.at.UnixMilli(), item.ID, item.State,
	)
	if err := requireOne(result, err); err != nil {
		return Command{}, err
	}
	item.State, item.Reason, item.UpdatedAt = to, reason, tx.at
	return item, tx.logCommand(ctx, item, string(to))
}

func (tx *transaction) moveAll(
	ctx context.Context, to climate.State, reason climate.Reason, where string, arguments ...any,
) (int, error) {
	rows, err := tx.QueryContext(
		ctx, "SELECT "+commandColumns+" FROM commands WHERE "+where, arguments...,
	)
	if err != nil {
		return 0, err
	}
	var items []Command
	for rows.Next() {
		item, err := scanCommand(rows)
		if err != nil {
			return 0, errors.Join(err, rows.Close())
		}
		items = append(items, item)
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return 0, err
	}
	for _, item := range items {
		if _, err := tx.move(ctx, item, to, reason); err != nil {
			return 0, err
		}
	}
	return len(items), nil
}

func (tx *transaction) expire(ctx context.Context) error {
	_, err := tx.moveAll(
		ctx, climate.Expired, climate.NoReason,
		"state IN ('checking', 'pending', 'approved') AND expires_at <= ?", tx.at.UnixMilli(),
	)
	return err
}

func (tx *transaction) endUnsent(ctx context.Context) (int, error) {
	return tx.moveAll(
		ctx, climate.Rejected, climate.CommandsOff, "state IN ('checking', 'pending', 'approved')",
	)
}

// Expire ends every unsent command that has run out of time.
func (s *Store) Expire(ctx context.Context) error {
	return s.transaction(ctx, func(tx *transaction) error { return tx.expire(ctx) })
}

// Recover settles commands left behind when the signer stopped. An unsent command is rejected. A
// command that may have been sent has an unknown result.
func (s *Store) Recover(ctx context.Context) error {
	return s.transaction(ctx, func(tx *transaction) error {
		if _, err := tx.moveAll(
			ctx, climate.Rejected, climate.Restarted, "state IN ('checking', 'pending', 'approved')",
		); err != nil {
			return err
		}
		_, err := tx.moveAll(ctx, climate.Unknown, climate.Restarted, "state = 'sending'")
		return err
	})
}

func randomID() (string, error) {
	id := make([]byte, 24)
	if _, err := rand.Read(id); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(id), nil
}

// Begin stores a new command in the checking state. If the same client request exists, Begin
// returns it with repeated set to true and creates nothing.
func (s *Store) Begin(
	ctx context.Context, origin Origin, vin string, command climate.Command,
) (item Command, repeated bool, err error) {
	id, err := randomID()
	if err != nil {
		return Command{}, false, err
	}
	nonce := make([]byte, 32)
	if _, err := rand.Read(nonce); err != nil {
		return Command{}, false, err
	}
	vehicle, origin := s.Vehicle(vin), s.referenced(origin)
	err = s.transaction(ctx, func(tx *transaction) error {
		if err := tx.expire(ctx); err != nil {
			return err
		}
		existing, err := scanCommand(tx.QueryRowContext(
			ctx, "SELECT "+commandColumns+` FROM commands
			WHERE user_id = ? AND client_id = ? AND connection_id = ? AND grant_id = ? AND client_request_id = ?`,
			origin.UserID, origin.ClientID, origin.ConnectionID, origin.GrantID, origin.RequestID,
		))
		if err == nil {
			if existing.Vehicle != vehicle || existing.Command != command {
				return ErrChanged
			}
			item, repeated = existing, true
			return nil
		}
		if !errors.Is(err, ErrNotFound) {
			return err
		}
		state, err := tx.readSwitch(ctx)
		if err != nil || !state.On {
			return errors.Join(ErrOff, err)
		}
		if err := tx.checkLimits(ctx, origin.UserID, vehicle); err != nil {
			return err
		}
		item = Command{
			ID: id, Origin: origin, Vehicle: vehicle, Command: command, Mode: climate.ModeUnknown,
			CreatedAt: tx.at, IssuedAt: tx.at, ExpiresAt: tx.at.Add(checkingTime), Nonce: nonce,
			Generation: state.Generation, State: climate.Checking, UpdatedAt: tx.at,
		}
		if _, err := tx.ExecContext(
			ctx, `INSERT INTO commands (`+commandColumns+`)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL)`,
			item.ID, item.UserID, item.ConnectionID, item.ClientID, item.ClientName, item.GrantID,
			item.RequestID, item.Vehicle, item.Command.Action, item.Command.TenthsC, item.Mode,
			item.CreatedAt.UnixMilli(), item.IssuedAt.UnixMilli(), item.ExpiresAt.UnixMilli(),
			item.Nonce, item.Generation, item.State, item.Reason, item.UpdatedAt.UnixMilli(),
		); err != nil {
			return err
		}
		return tx.logCommand(ctx, item, "requested")
	})
	if err != nil {
		return Command{}, false, err
	}
	return item, repeated, nil
}

func (tx *transaction) checkLimits(ctx context.Context, userID, vehicle string) error {
	var unresolved int
	if err := tx.QueryRowContext(
		ctx, "SELECT count(*) FROM commands WHERE vehicle = ? AND state = 'unknown' AND cleared_at IS NULL",
		vehicle,
	).Scan(&unresolved); err != nil {
		return err
	}
	if unresolved > 0 {
		return ErrUnknownResult
	}
	for _, scope := range []struct{ column, value string }{{"user_id", userID}, {"vehicle", vehicle}} {
		var open, short, long int
		if err := tx.QueryRowContext(
			ctx, `SELECT
				count(*) FILTER (WHERE state IN ('checking', 'pending', 'approved', 'sending')),
				count(*) FILTER (WHERE created_at > ?),
				count(*) FILTER (WHERE created_at > ?)
			FROM commands WHERE `+scope.column+` = ?`,
			tx.at.Add(-ShortWindow).UnixMilli(), tx.at.Add(-LongWindow).UnixMilli(), scope.value,
		).Scan(&open, &short, &long); err != nil {
			return err
		}
		if open > 0 {
			return ErrOpen
		}
		if short >= ShortLimit || long >= LongLimit {
			return ErrLimit
		}
	}
	return nil
}

// Offer makes a checked command available for approval and starts its two minutes.
func (s *Store) Offer(ctx context.Context, id string, mode climate.Mode) (item Command, err error) {
	err = s.transaction(ctx, func(tx *transaction) error {
		if err := tx.expire(ctx); err != nil {
			return err
		}
		item, err = tx.command(ctx, id)
		if err != nil {
			return err
		}
		if item.State != climate.Checking {
			return nil
		}
		item.Mode, item.IssuedAt, item.ExpiresAt = mode, tx.at, tx.at.Add(ApprovalTime)
		if _, err := tx.ExecContext(
			ctx, "UPDATE commands SET mode = ?, issued_at = ?, expires_at = ? WHERE id = ? AND state = 'checking'",
			item.Mode, item.IssuedAt.UnixMilli(), item.ExpiresAt.UnixMilli(), id,
		); err != nil {
			return err
		}
		item, err = tx.move(ctx, item, climate.Pending, climate.NoReason)
		return err
	})
	return item, err
}

// Read returns a command after ending any that ran out of time.
func (s *Store) Read(ctx context.Context, id string) (item Command, err error) {
	err = s.transaction(ctx, func(tx *transaction) error {
		if err := tx.expire(ctx); err != nil {
			return err
		}
		item, err = tx.command(ctx, id)
		return err
	})
	return item, err
}

// History returns a user's newest commands.
func (s *Store) History(ctx context.Context, userID string, limit int) (items []Command, err error) {
	err = s.transaction(ctx, func(tx *transaction) error {
		if err := tx.expire(ctx); err != nil {
			return err
		}
		rows, err := tx.QueryContext(
			ctx, "SELECT "+commandColumns+" FROM commands WHERE user_id = ? ORDER BY created_at DESC, id LIMIT ?",
			userID, limit,
		)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			item, err := scanCommand(rows)
			if err != nil {
				return err
			}
			items = append(items, item)
		}
		return rows.Err()
	})
	return items, err
}

func (tx *transaction) requireOn(ctx context.Context, item Command) error {
	state, err := tx.readSwitch(ctx)
	if err != nil || !state.On || state.Generation != item.Generation {
		return errors.Join(ErrOff, err)
	}
	return nil
}

// Approve records an approval that the caller has already verified. The passkey must still belong to
// the command's user.
func (s *Store) Approve(ctx context.Context, id string, passkey Passkey) (item Command, err error) {
	err = s.transaction(ctx, func(tx *transaction) error {
		if err := tx.expire(ctx); err != nil {
			return err
		}
		item, err = tx.command(ctx, id)
		if err != nil {
			return err
		}
		if item.State != climate.Pending {
			return ErrConflict
		}
		if err := tx.requireOn(ctx, item); err != nil {
			return err
		}
		if err := tx.usePasskey(ctx, item.UserID, passkey); err != nil {
			return err
		}
		item.PasskeyID = passkey.ID
		item, err = tx.move(ctx, item, climate.Approved, climate.NoReason)
		return err
	})
	return item, err
}

// Claim marks an approved command as being sent. It is the last step before the command leaves the
// signer, and only one caller can succeed, once. The switch must still be on, the passkey must still
// be enrolled and the approval must have time left.
func (s *Store) Claim(ctx context.Context, id string) (item Command, err error) {
	err = s.transaction(ctx, func(tx *transaction) error {
		item, err = tx.command(ctx, id)
		if err != nil {
			return err
		}
		if item.State != climate.Approved {
			return ErrConflict
		}
		if !tx.at.Add(SendTime).Before(item.ExpiresAt) {
			return ErrLate
		}
		if err := tx.requireOn(ctx, item); err != nil {
			return err
		}
		if _, err := tx.passkey(ctx, item.UserID, item.PasskeyID); err != nil {
			return err
		}
		item, err = tx.move(ctx, item, climate.Sending, climate.NoReason)
		return err
	})
	return item, err
}

// Sending lists the commands that are marked as being sent.
func (s *Store) Sending(ctx context.Context) (ids []string, err error) {
	rows, err := s.db.QueryContext(ctx, "SELECT id FROM commands WHERE state = 'sending'")
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// Finish records how an open command ended. It returns ErrConflict if the command has already ended.
func (s *Store) Finish(
	ctx context.Context, id string, to climate.State, reason climate.Reason,
) (item Command, err error) {
	err = s.transaction(ctx, func(tx *transaction) error {
		item, err = tx.command(ctx, id)
		if err != nil {
			return err
		}
		switch item.State {
		case climate.Checking, climate.Pending, climate.Approved, climate.Sending:
		default:
			return ErrConflict
		}
		item, err = tx.move(ctx, item, to, reason)
		return err
	})
	return item, err
}

// Deny ends a command that is waiting for approval.
func (s *Store) Deny(ctx context.Context, id string) (item Command, err error) {
	err = s.transaction(ctx, func(tx *transaction) error {
		if err := tx.expire(ctx); err != nil {
			return err
		}
		item, err = tx.command(ctx, id)
		if err != nil {
			return err
		}
		if item.State != climate.Pending {
			return ErrConflict
		}
		item, err = tx.move(ctx, item, climate.Denied, climate.NoReason)
		return err
	})
	return item, err
}

// Clear records that a person checked the car after an unknown result.
func (s *Store) Clear(ctx context.Context, id string, passkey Passkey) error {
	return s.transaction(ctx, func(tx *transaction) error {
		item, err := tx.command(ctx, id)
		if err != nil {
			return err
		}
		if !item.NeedsClearing() {
			return ErrConflict
		}
		if err := tx.usePasskey(ctx, item.UserID, passkey); err != nil {
			return err
		}
		result, err := tx.ExecContext(
			ctx, "UPDATE commands SET cleared_at = ? WHERE id = ? AND state = 'unknown' AND cleared_at IS NULL",
			tx.at.UnixMilli(), id,
		)
		if err := requireOne(result, err); err != nil {
			return err
		}
		item.PasskeyID = passkey.ID
		return tx.logCommand(ctx, item, "cleared")
	})
}
