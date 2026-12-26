package climate

import (
	"bytes"
	"crypto/sha256"
	"strconv"
	"time"
)

// Purpose separates the two things a passkey can confirm, so a signature for one cannot be used for
// the other.
type Purpose string

const (
	Approve Purpose = "bent-drive-climate-approve"
	Clear   Purpose = "bent-drive-climate-clear"
)

const recordVersion = "1"

// Record is everything a person approves.
type Record struct {
	CommandID    string
	UserID       string
	ConnectionID string
	VIN          string
	Command      Command
	Mode         Mode
	IssuedAt     time.Time
	ExpiresAt    time.Time
	Nonce        []byte
}

// Challenge returns the WebAuthn challenge that binds a passkey response to this exact record.
func (r Record) Challenge(purpose Purpose) []byte {
	digest := sha256.Sum256(Encode(
		[]byte(purpose),
		[]byte(recordVersion),
		[]byte(r.CommandID),
		[]byte(r.UserID),
		[]byte(r.ConnectionID),
		[]byte(r.VIN),
		[]byte(r.Command.Action),
		[]byte(strconv.Itoa(r.Command.TenthsC)),
		[]byte(r.Mode),
		[]byte(strconv.FormatInt(r.IssuedAt.UnixMilli(), 10)),
		[]byte(strconv.FormatInt(r.ExpiresAt.UnixMilli(), 10)),
		r.Nonce,
	))
	return digest[:]
}

// Encode joins fields with their lengths, so two different lists never share an encoding.
func Encode(fields ...[]byte) []byte {
	var out bytes.Buffer
	for _, field := range fields {
		out.WriteString(strconv.Itoa(len(field)))
		out.WriteByte(':')
		out.Write(field)
		out.WriteByte('\n')
	}
	return out.Bytes()
}
