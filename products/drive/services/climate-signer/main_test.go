package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/climate"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/signer"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/store"
)

func command(t *testing.T, arguments ...string) (string, error) {
	t.Helper()
	var out bytes.Buffer
	err := run(t.Context(), arguments, &out)
	return out.String(), err
}

func TestOperatorCommands(t *testing.T) {
	directory := t.TempDir()
	t.Setenv("SIGNER_DATA_DIR", directory)
	t.Setenv("SIGNER_CONFIG", `{"publicOrigin":"https://signer.example",
		"webPublicKey":"`+base64.StdEncoding.EncodeToString(make([]byte, 32))+`",
		"grantCheckUrl":"https://drive.example/api/commands/grant","teslaRegion":"na",
		"owners":[{"userId":"user-1","name":"Alex","vehicles":[{"vin":"TESTV1N0000000001","name":"Family car"}]}]}`)

	if _, err := command(t, "commands", "status"); err == nil {
		t.Fatal("a missing database was accepted")
	}
	data, err := store.Open(t.Context(), directory, store.Options{Create: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := data.Close(); err != nil {
		t.Fatal(err)
	}
	for _, step := range []struct {
		arguments string
		pattern   string
	}{
		{"commands status", `^Commands are off\.`},
		{"commands on", `^Commands are on\. Waiting requests cancelled: 0\.`},
		{"commands status", `^Commands are on\.`},
		{"commands off", `^Commands are off\.`},
		{"passkeys list", `^No passkeys\.`},
		{"passkeys enroll --user user-1", `Alex[\s\S]*https://signer\.example/enroll[\s\S]*10 minutes: ([A-Z2-9]{4}-){3}[A-Z2-9]{4}\n$`},
		{"log show", `1 \S+ commands_on\n2 \S+ commands_off\n3 \S+ enrolment_code_made user="user-1"\nLog is complete\. Entries: 3\.`},
		{"log verify", `^Log is complete\. Entries: 3\. Last hash: [0-9a-f]{64}\n$`},
	} {
		out, err := command(t, strings.Fields(step.arguments)...)
		if err != nil {
			t.Fatalf("%s: %v", step.arguments, err)
		}
		if !regexp.MustCompile(step.pattern).MatchString(out) {
			t.Errorf("%s printed %q", step.arguments, out)
		}
	}
	if _, err := command(t, "passkeys", "enroll", "--user", "user-2"); err == nil {
		t.Error("an unlisted member got an enrolment code")
	}
	if _, err := command(t, "passkeys", "remove", "missing"); err == nil {
		t.Error("a missing passkey was removed")
	}
	for _, arguments := range []string{"", "help", "commands", "commands maybe", "commands on now", "passkeys enroll", "log", "serve now"} {
		if _, err := command(t, strings.Fields(arguments)...); !errors.Is(err, errUsage) {
			t.Errorf("%q: %v", arguments, err)
		}
	}
}

// A change that was claimed before the switch turned off can only leave while its access answer holds.
func TestSwitchingOffWaitsForAChangeThatIsLeaving(t *testing.T) {
	directory, ctx := t.TempDir(), t.Context()
	t.Setenv("SIGNER_DATA_DIR", directory)
	data, err := store.Open(ctx, directory, store.Options{Create: true})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = data.Close() }()
	if _, err := data.SetSwitch(ctx, true); err != nil {
		t.Fatal(err)
	}
	code, err := data.NewEnrolment(ctx, "user-1")
	if err != nil {
		t.Fatal(err)
	}
	passkey := store.Passkey{ID: "passkey", UserID: "user-1", Name: "Phone", Credential: []byte("{}")}
	if err := data.AddPasskey(ctx, code, passkey); err != nil {
		t.Fatal(err)
	}
	item, _, err := data.Begin(ctx, store.Origin{UserID: "user-1", RequestID: "1"}, "TESTV1N0000000001",
		climate.Command{Action: climate.TurnOnPetMode})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := data.Offer(ctx, item.ID, climate.ModeOff); err != nil {
		t.Fatal(err)
	}
	if _, err := data.Approve(ctx, item.ID, passkey); err != nil {
		t.Fatal(err)
	}
	if _, err := data.Claim(ctx, item.ID); err != nil {
		t.Fatal(err)
	}
	started := time.Now()
	out, err := command(t, "commands", "off")
	if err != nil {
		t.Fatal(err)
	}
	if time.Since(started) < signer.AccessHolds || !strings.HasSuffix(out, "Nothing else will be sent.\n") {
		t.Fatalf("returned after %s with %q", time.Since(started), out)
	}
}

func TestNewWebKeyPrintsAMatchingPair(t *testing.T) {
	out, err := command(t, "new-web-key")
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(out, "\n")
	encoded, err := base64.StdEncoding.DecodeString(lines[1])
	if err != nil {
		t.Fatal(err)
	}
	private, err := x509.ParsePKCS8PrivateKey(encoded)
	if err != nil {
		t.Fatal(err)
	}
	key, ok := private.(ed25519.PrivateKey)
	if !ok || base64.StdEncoding.EncodeToString(key.Public().(ed25519.PublicKey)) != lines[4] {
		t.Fatal("the keys do not match")
	}
}

func TestOneSignerPerDataDirectory(t *testing.T) {
	path := filepath.Join(t.TempDir(), "signer.lock")
	unlock, err := lock(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := lock(path); err == nil {
		t.Fatal("two signers shared a data directory")
	}
	unlock()
	again, err := lock(path)
	if err != nil {
		t.Fatal(err)
	}
	again()
}

func TestServeNeedsItsSettings(t *testing.T) {
	t.Setenv("SIGNER_DATA_DIR", t.TempDir())
	if _, err := command(t, "serve"); err == nil {
		t.Fatal("the signer started without settings")
	}
}
