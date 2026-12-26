// Package store keeps commands, passkeys, the on/off switch and the log in the signer's own SQLite
// database. Every state change is one conditional update in one transaction with its log entry.
package store

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	_ "embed"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"time"

	_ "modernc.org/sqlite" // Registers the SQLite driver.
)

//go:embed schema.sql
var schema string

const (
	fileName      = "signer.sqlite3"
	schemaVersion = 1
)

var (
	ErrNotFound = errors.New("not found")
	// ErrConflict means the record was no longer in the state the change needs.
	ErrConflict = errors.New("state has changed")
	// ErrOff means commands are switched off, or were switched off after the request was made.
	ErrOff = errors.New("commands are off")
)

// Store is safe for concurrent use.
type Store struct {
	db           *sql.DB
	referenceKey []byte
	now          func() time.Time
	onLog        func(number int64, hash string)

	announcing sync.Mutex
	announced  int64
}

// Options holds optional settings for Open.
type Options struct {
	// Create allows a new database to be made. Without it, Open needs an existing one.
	Create bool
	Now    func() time.Time
	// OnLog receives the position and hash of the newest log entry when the database opens and of
	// each one added later, so a copy can be kept outside the database. Only Announce calls it.
	OnLog func(number int64, hash string)
}

// Path returns the database file inside a data directory.
func Path(directory string) string { return filepath.Join(directory, fileName) }

// Open opens the database in directory.
func Open(ctx context.Context, directory string, options Options) (*Store, error) {
	path := Path(directory)
	if !options.Create {
		if _, err := os.Stat(path); err != nil {
			return nil, fmt.Errorf("no signer database in %s: %w", directory, err)
		}
	}
	query := url.Values{}
	query.Set("_txlock", "immediate")
	for _, pragma := range []string{
		"busy_timeout(5000)", "journal_mode(DELETE)", "synchronous(FULL)", "trusted_schema(0)",
	} {
		query.Add("_pragma", pragma)
	}
	location := url.URL{Scheme: "file", Path: path, RawQuery: query.Encode()}
	db, err := sql.Open("sqlite", location.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	store := &Store{db: db, now: options.Now, onLog: options.OnLog}
	if store.now == nil {
		store.now = time.Now
	}
	if err := store.prepare(ctx); err != nil {
		_ = db.Close()
		return nil, err
	}
	if err := os.Chmod(path, 0o600); err != nil {
		_ = db.Close()
		return nil, err
	}
	return store, nil
}

// Close closes the database.
func (s *Store) Close() error { return s.db.Close() }

func (s *Store) prepare(ctx context.Context) error {
	return s.transaction(ctx, func(tx *transaction) error {
		var version int
		if err := tx.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
			return err
		}
		switch version {
		case schemaVersion:
		case 0:
			if _, err := tx.ExecContext(ctx, schema); err != nil {
				return err
			}
			key := make([]byte, 32)
			if _, err := rand.Read(key); err != nil {
				return err
			}
			if _, err := tx.ExecContext(
				ctx, "INSERT INTO settings (name, value) VALUES ('reference_key', ?)", key,
			); err != nil {
				return err
			}
			if _, err := tx.ExecContext(
				ctx, fmt.Sprintf("PRAGMA user_version = %d", schemaVersion),
			); err != nil {
				return err
			}
		default:
			return fmt.Errorf("the database has version %d, which this signer cannot use", version)
		}
		if err := tx.QueryRowContext(
			ctx, "SELECT coalesce(max(number) - 1, 0) FROM log",
		).Scan(&s.announced); err != nil {
			return err
		}
		return tx.QueryRowContext(
			ctx, "SELECT value FROM settings WHERE name = 'reference_key'",
		).Scan(&s.referenceKey)
	})
}

// Vehicle returns the keyed reference that stands in for a VIN in the database and log.
func (s *Store) Vehicle(vin string) string { return s.reference("vehicle", vin) }

func (s *Store) reference(kind, value string) string {
	mac := hmac.New(sha256.New, s.referenceKey)
	mac.Write([]byte(kind + ":" + value))
	return hex.EncodeToString(mac.Sum(nil)[:16])
}

type transaction struct {
	*sql.Tx
	at time.Time
}

func (s *Store) transaction(ctx context.Context, work func(*transaction) error) error {
	inner, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	tx := &transaction{Tx: inner, at: s.now()}
	if err := work(tx); err != nil {
		return errors.Join(err, ignoreDone(inner.Rollback()))
	}
	if err := inner.Commit(); err != nil {
		return errors.Join(err, ignoreDone(inner.Rollback()))
	}
	return nil
}

// Announce passes new log entries to OnLog, including those added by operator commands. Run it apart
// from other work: OnLog may be slow, and nothing else waits for it.
func (s *Store) Announce(ctx context.Context) error {
	if s.onLog == nil {
		return nil
	}
	s.announcing.Lock()
	defer s.announcing.Unlock()
	added, err := s.addedSince(ctx, s.announced)
	if err != nil {
		return err
	}
	for _, link := range added {
		s.onLog(link.number, link.hash)
		s.announced = link.number
	}
	return nil
}

type logLink struct {
	number int64
	hash   string
}

func (s *Store) addedSince(ctx context.Context, number int64) (added []logLink, err error) {
	rows, err := s.db.QueryContext(
		ctx, "SELECT number, hash FROM log WHERE number > ? ORDER BY number LIMIT 1000", number,
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var link logLink
		if err := rows.Scan(&link.number, &link.hash); err != nil {
			return nil, err
		}
		added = append(added, link)
	}
	return added, rows.Err()
}

func ignoreDone(err error) error {
	if errors.Is(err, sql.ErrTxDone) {
		return nil
	}
	return err
}

// UseMessage records a one-time message ID. It returns ErrConflict if the ID was used before.
func (s *Store) UseMessage(ctx context.Context, id string, forgetAt time.Time) error {
	return s.transaction(ctx, func(tx *transaction) error {
		if _, err := tx.ExecContext(
			ctx, "DELETE FROM used_messages WHERE forget_at < ?", tx.at.UnixMilli(),
		); err != nil {
			return err
		}
		result, err := tx.ExecContext(
			ctx, "INSERT INTO used_messages (id, forget_at) VALUES (?, ?) ON CONFLICT DO NOTHING",
			s.reference("message", id), forgetAt.UnixMilli(),
		)
		return requireOne(result, err)
	})
}

func requireOne(result sql.Result, err error) error {
	if err != nil {
		return err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if changed != 1 {
		return ErrConflict
	}
	return nil
}

// Switch is the state of the on/off switch. Its zero value is off.
type Switch struct {
	On         bool
	Generation int64
	ChangedAt  time.Time
}

// ReadSwitch returns the switch. Any failure to read it returns an off switch with the error.
func (s *Store) ReadSwitch(ctx context.Context) (Switch, error) {
	var state Switch
	err := s.transaction(ctx, func(tx *transaction) error {
		var err error
		state, err = tx.readSwitch(ctx)
		return err
	})
	if err != nil {
		return Switch{}, err
	}
	return state, nil
}

func (tx *transaction) readSwitch(ctx context.Context) (Switch, error) {
	var enabled, generation, changedAt int64
	if err := tx.QueryRowContext(
		ctx, "SELECT enabled, generation, changed_at FROM command_switch WHERE id = 1",
	).Scan(&enabled, &generation, &changedAt); err != nil {
		return Switch{}, err
	}
	return Switch{
		On: enabled == 1, Generation: generation, ChangedAt: time.UnixMilli(changedAt),
	}, nil
}

// SwitchChange tells what a change of the switch met.
type SwitchChange struct {
	// Cancelled counts the commands that were ended before they were sent.
	Cancelled int
	// Leaving counts the commands that were already marked as being sent.
	Leaving int
}

// SetSwitch turns commands on or off. Turning them off ends every command that has not been sent,
// and either change starts a new generation, so an earlier approval can never be used again.
func (s *Store) SetSwitch(ctx context.Context, on bool) (change SwitchChange, err error) {
	err = s.transaction(ctx, func(tx *transaction) error {
		if _, err := tx.ExecContext(
			ctx, "UPDATE command_switch SET enabled = ?, generation = generation + 1, changed_at = ? WHERE id = 1",
			on, tx.at.UnixMilli(),
		); err != nil {
			return err
		}
		event := "commands_on"
		if !on {
			event = "commands_off"
		}
		if err := tx.log(ctx, entry{event: event}); err != nil {
			return err
		}
		change.Cancelled, err = tx.endUnsent(ctx)
		if err != nil {
			return err
		}
		return tx.QueryRowContext(
			ctx, "SELECT count(*) FROM commands WHERE state = 'sending'",
		).Scan(&change.Leaving)
	})
	return change, err
}
