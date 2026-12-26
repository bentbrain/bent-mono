package store

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base32"
	"encoding/hex"
	"errors"
	"strings"
	"time"
)

// EnrolmentTime is how long a one-time enrolment code works.
const EnrolmentTime = 10 * time.Minute

// ErrPasskey means the passkey is missing, removed or belongs to someone else.
var ErrPasskey = errors.New("passkey is not enrolled")

// Passkey is an enrolled passkey. Credential is the WebAuthn library's own record.
type Passkey struct {
	ID         string
	UserID     string
	Name       string
	Credential []byte
	AddedAt    time.Time
}

const passkeyColumns = "id, user_id, name, credential, added_at"

func scanPasskey(row scanner) (Passkey, error) {
	var item Passkey
	var addedAt int64
	err := row.Scan(&item.ID, &item.UserID, &item.Name, &item.Credential, &addedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return Passkey{}, ErrPasskey
	}
	item.AddedAt = time.UnixMilli(addedAt)
	return item, err
}

func (tx *transaction) passkey(ctx context.Context, userID, id string) (Passkey, error) {
	return scanPasskey(tx.QueryRowContext(
		ctx, "SELECT "+passkeyColumns+" FROM passkeys WHERE id = ? AND user_id = ? AND removed_at IS NULL",
		id, userID,
	))
}

// usePasskey checks that a passkey is still enrolled and saves its updated counter.
func (tx *transaction) usePasskey(ctx context.Context, userID string, passkey Passkey) error {
	if _, err := tx.passkey(ctx, userID, passkey.ID); err != nil {
		return err
	}
	_, err := tx.ExecContext(
		ctx, "UPDATE passkeys SET credential = ? WHERE id = ?", passkey.Credential, passkey.ID,
	)
	return err
}

// Passkeys lists enrolled passkeys. An empty userID lists everyone's.
func (s *Store) Passkeys(ctx context.Context, userID string) ([]Passkey, error) {
	rows, err := s.db.QueryContext(
		ctx, "SELECT "+passkeyColumns+` FROM passkeys
		WHERE removed_at IS NULL AND (? = '' OR user_id = ?) ORDER BY added_at, id`,
		userID, userID,
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var items []Passkey
	for rows.Next() {
		item, err := scanPasskey(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// RemovePasskey stops a passkey from approving anything.
func (s *Store) RemovePasskey(ctx context.Context, id string) error {
	return s.transaction(ctx, func(tx *transaction) error {
		var userID string
		err := tx.QueryRowContext(
			ctx, "UPDATE passkeys SET removed_at = ? WHERE id = ? AND removed_at IS NULL RETURNING user_id",
			tx.at.UnixMilli(), id,
		).Scan(&userID)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrPasskey
		}
		if err != nil {
			return err
		}
		return tx.log(ctx, entry{event: "passkey_removed", userID: userID, passkeyID: id})
	})
}

var codeEncoding = base32.NewEncoding("ABCDEFGHJKLMNPQRSTUVWXYZ23456789").WithPadding(base32.NoPadding)

func hashCode(code string) string {
	normal := strings.Map(func(r rune) rune {
		if r == '-' || r == ' ' {
			return -1
		}
		return r
	}, strings.ToUpper(code))
	sum := sha256.Sum256([]byte("bent-drive-enrolment:" + normal))
	return hex.EncodeToString(sum[:])
}

// NewEnrolment creates a one-time code that lets one passkey be added for a user. It replaces any
// unused code the user already has. Only the code's hash is stored.
func (s *Store) NewEnrolment(ctx context.Context, userID string) (code string, err error) {
	secret := make([]byte, 10)
	if _, err := rand.Read(secret); err != nil {
		return "", err
	}
	text := codeEncoding.EncodeToString(secret)
	code = strings.Join([]string{text[:4], text[4:8], text[8:12], text[12:]}, "-")
	err = s.transaction(ctx, func(tx *transaction) error {
		if _, err := tx.ExecContext(
			ctx, "DELETE FROM enrolments WHERE user_id = ? OR expires_at < ?", userID, tx.at.UnixMilli(),
		); err != nil {
			return err
		}
		if _, err := tx.ExecContext(
			ctx, "INSERT INTO enrolments (code_hash, user_id, expires_at) VALUES (?, ?, ?)",
			hashCode(code), userID, tx.at.Add(EnrolmentTime).UnixMilli(),
		); err != nil {
			return err
		}
		return tx.log(ctx, entry{event: "enrolment_code_made", userID: userID})
	})
	return code, err
}

// Enrolment returns the user and saved ceremony for a code that still works.
func (s *Store) Enrolment(ctx context.Context, code string) (userID string, session []byte, err error) {
	err = s.db.QueryRowContext(
		ctx, "SELECT user_id, session FROM enrolments WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?",
		hashCode(code), s.now().UnixMilli(),
	).Scan(&userID, &session)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil, ErrNotFound
	}
	return userID, session, err
}

// SaveEnrolment stores the WebAuthn ceremony started with a code.
func (s *Store) SaveEnrolment(ctx context.Context, code string, session []byte) error {
	result, err := s.db.ExecContext(
		ctx, "UPDATE enrolments SET session = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?",
		session, hashCode(code), s.now().UnixMilli(),
	)
	return requireOne(result, err)
}

// AddPasskey uses up the code and adds the passkey in one step.
func (s *Store) AddPasskey(ctx context.Context, code string, passkey Passkey) error {
	return s.transaction(ctx, func(tx *transaction) error {
		result, err := tx.ExecContext(
			ctx, `UPDATE enrolments SET used_at = ?, session = NULL
			WHERE code_hash = ? AND user_id = ? AND used_at IS NULL AND expires_at > ?`,
			tx.at.UnixMilli(), hashCode(code), passkey.UserID, tx.at.UnixMilli(),
		)
		if err := requireOne(result, err); err != nil {
			return err
		}
		result, err = tx.ExecContext(
			ctx, `INSERT INTO passkeys (id, user_id, name, credential, added_at) VALUES (?, ?, ?, ?, ?)
			ON CONFLICT DO NOTHING`,
			passkey.ID, passkey.UserID, passkey.Name, passkey.Credential, tx.at.UnixMilli(),
		)
		if err := requireOne(result, err); err != nil {
			return err
		}
		return tx.log(ctx, entry{event: "passkey_added", userID: passkey.UserID, passkeyID: passkey.ID})
	})
}
