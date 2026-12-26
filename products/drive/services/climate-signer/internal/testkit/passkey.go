package testkit

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"testing"

	"github.com/fxamacker/cbor/v2"
)

const (
	flagPresent  = 0x01
	flagVerified = 0x04
	flagAttested = 0x40
)

// Passkey is a software authenticator with one credential.
type Passkey struct {
	ID     []byte
	Origin string
	RPID   string
	// SkipVerification leaves out the user verification flag.
	SkipVerification bool
	Counter          uint32

	key *ecdsa.PrivateKey
}

// NewPasskey makes an authenticator for a site.
func NewPasskey(t testing.TB, origin, rpID string) *Passkey {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	id := make([]byte, 32)
	if _, err := rand.Read(id); err != nil {
		t.Fatal(err)
	}
	return &Passkey{ID: id, Origin: origin, RPID: rpID, key: key}
}

func encode(value []byte) string { return base64.RawURLEncoding.EncodeToString(value) }

func (p *Passkey) clientData(t testing.TB, kind, challenge string) []byte {
	t.Helper()
	data, err := json.Marshal(map[string]any{
		"type": kind, "challenge": challenge, "origin": p.Origin, "crossOrigin": false,
	})
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func (p *Passkey) authenticatorData(flags byte) []byte {
	if !p.SkipVerification {
		flags |= flagVerified
	}
	site := sha256.Sum256([]byte(p.RPID))
	data := append(site[:], flags|flagPresent)
	return binary.BigEndian.AppendUint32(data, p.Counter)
}

// Create answers a registration challenge.
func (p *Passkey) Create(t testing.TB, challenge string) map[string]any {
	t.Helper()
	point, err := p.key.PublicKey.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	public, err := cbor.Marshal(map[int]any{1: 2, 3: -7, -1: 1, -2: point[1:33], -3: point[33:]})
	if err != nil {
		t.Fatal(err)
	}
	data := append(p.authenticatorData(flagAttested), make([]byte, 16)...)
	data = binary.BigEndian.AppendUint16(data, uint16(len(p.ID)))
	data = append(append(data, p.ID...), public...)
	attestation, err := cbor.Marshal(map[string]any{
		"fmt": "none", "attStmt": map[string]any{}, "authData": data,
	})
	if err != nil {
		t.Fatal(err)
	}
	return map[string]any{
		"id": encode(p.ID), "rawId": encode(p.ID), "type": "public-key",
		"response": map[string]any{
			"attestationObject": encode(attestation),
			"clientDataJSON":    encode(p.clientData(t, "webauthn.create", challenge)),
		},
	}
}

// Sign answers a login challenge.
func (p *Passkey) Sign(t testing.TB, challenge string) map[string]any {
	t.Helper()
	client := p.clientData(t, "webauthn.get", challenge)
	clientHash := sha256.Sum256(client)
	data := p.authenticatorData(0)
	digest := sha256.Sum256(append(append([]byte(nil), data...), clientHash[:]...))
	signature, err := ecdsa.SignASN1(rand.Reader, p.key, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	return map[string]any{
		"id": encode(p.ID), "rawId": encode(p.ID), "type": "public-key",
		"response": map[string]any{
			"authenticatorData": encode(data), "clientDataJSON": encode(client),
			"signature": encode(signature),
		},
	}
}
