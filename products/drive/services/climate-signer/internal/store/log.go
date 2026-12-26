package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/climate"
)

const logDomain = "bent-drive-signer-log-v1"

var firstHash = strings.Repeat("0", sha256.Size*2)

// entry is one line of the log. It never holds tokens, keys or a full VIN.
type entry struct {
	number       int64
	at           int64
	event        string
	userID       string
	clientID     string
	grantID      string
	commandID    string
	vehicle      string
	passkeyID    string
	action       string
	tenthsC      int
	mode         string
	reason       string
	previousHash string
	hash         string
}

func (e entry) digest() string {
	sum := sha256.Sum256(climate.Encode(
		[]byte(logDomain),
		[]byte(e.previousHash),
		[]byte(strconv.FormatInt(e.number, 10)),
		[]byte(strconv.FormatInt(e.at, 10)),
		[]byte(e.event),
		[]byte(e.userID),
		[]byte(e.clientID),
		[]byte(e.grantID),
		[]byte(e.commandID),
		[]byte(e.vehicle),
		[]byte(e.passkeyID),
		[]byte(e.action),
		[]byte(strconv.Itoa(e.tenthsC)),
		[]byte(e.mode),
		[]byte(e.reason),
	))
	return hex.EncodeToString(sum[:])
}

func (tx *transaction) log(ctx context.Context, item entry) error {
	item.previousHash = firstHash
	err := tx.QueryRowContext(
		ctx, "SELECT number, hash FROM log ORDER BY number DESC LIMIT 1",
	).Scan(&item.number, &item.previousHash)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	item.number++
	item.at = tx.at.UnixMilli()
	item.hash = item.digest()
	if _, err := tx.ExecContext(
		ctx,
		`INSERT INTO log (number, at, event, user_id, client_id, grant_id, command_id, vehicle,
			passkey_id, action, tenths_c, mode, reason, previous_hash, hash)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		item.number, item.at, item.event, item.userID, item.clientID, item.grantID, item.commandID,
		item.vehicle, item.passkeyID, item.action, item.tenthsC, item.mode, item.reason,
		item.previousHash, item.hash,
	); err != nil {
		return err
	}
	tx.entries = append(tx.entries, item)
	return nil
}

// Head identifies the newest log entry.
type Head struct {
	Number int64
	Hash   string
}

// ReadLog calls visit with each entry as text, oldest first, and verifies the chain as it goes. It
// returns the newest entry's position and hash.
func (s *Store) ReadLog(ctx context.Context, visit func(line string)) (Head, error) {
	head := Head{Hash: firstHash}
	rows, err := s.db.QueryContext(ctx, `SELECT number, at, event, user_id, client_id, grant_id,
		command_id, vehicle, passkey_id, action, tenths_c, mode, reason, previous_hash, hash
		FROM log ORDER BY number`)
	if err != nil {
		return head, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var item entry
		if err := rows.Scan(
			&item.number, &item.at, &item.event, &item.userID, &item.clientID, &item.grantID,
			&item.commandID, &item.vehicle, &item.passkeyID, &item.action, &item.tenthsC, &item.mode,
			&item.reason, &item.previousHash, &item.hash,
		); err != nil {
			return head, err
		}
		if item.number != head.Number+1 || item.previousHash != head.Hash || item.hash != item.digest() {
			return head, fmt.Errorf("log entry %d does not follow entry %d", item.number, head.Number)
		}
		head = Head{Number: item.number, Hash: item.hash}
		if visit != nil {
			visit(item.text())
		}
	}
	return head, rows.Err()
}

func (e entry) text() string {
	parts := []string{
		strconv.FormatInt(e.number, 10),
		time.UnixMilli(e.at).UTC().Format(time.RFC3339),
		e.event,
	}
	for _, field := range []struct{ name, value string }{
		{"command", e.commandID}, {"user", e.userID}, {"client", e.clientID}, {"grant", e.grantID},
		{"vehicle", e.vehicle}, {"passkey", e.passkeyID}, {"action", e.action}, {"mode", e.mode},
		{"reason", e.reason},
	} {
		if field.value != "" {
			parts = append(parts, field.name+"="+strconv.Quote(field.value))
		}
	}
	if e.tenthsC != 0 {
		parts = append(parts, fmt.Sprintf("celsius=%d.%d", e.tenthsC/10, e.tenthsC%10))
	}
	return strings.Join(parts, " ")
}
