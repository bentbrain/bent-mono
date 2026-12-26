package store

import (
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/climate"
)

const vin = "TESTV1N0000000001"

func open(t *testing.T, directory string) *Store {
	t.Helper()
	data, err := Open(t.Context(), directory, Options{Create: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = data.Close() })
	return data
}

// approved returns a command that is ready to be claimed.
func approved(t *testing.T, data *Store) Command {
	t.Helper()
	ctx := t.Context()
	if _, err := data.SetSwitch(ctx, true); err != nil {
		t.Fatal(err)
	}
	code, err := data.NewEnrolment(ctx, "user")
	if err != nil {
		t.Fatal(err)
	}
	passkey := Passkey{ID: "passkey", UserID: "user", Name: "Phone", Credential: []byte("{}")}
	if err := data.AddPasskey(ctx, code, passkey); err != nil {
		t.Fatal(err)
	}
	item, _, err := data.Begin(ctx, Origin{UserID: "user", RequestID: "1"}, vin,
		climate.Command{Action: climate.SetCabinTemperature, TenthsC: 200})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := data.Offer(ctx, item.ID, climate.ModeOff); err != nil {
		t.Fatal(err)
	}
	item, err = data.Approve(ctx, item.ID, passkey)
	if err != nil {
		t.Fatal(err)
	}
	return item
}

// Two open databases stand in for two processes.
func TestOnlyOneClaimSucceeds(t *testing.T) {
	t.Parallel()
	directory := t.TempDir()
	first, second := open(t, directory), open(t, directory)
	item := approved(t, first)
	var wins atomic.Int32
	var group sync.WaitGroup
	for range 4 {
		for _, data := range []*Store{first, second} {
			group.Go(func() {
				switch _, err := data.Claim(context.Background(), item.ID); {
				case err == nil:
					wins.Add(1)
				case !errors.Is(err, ErrConflict):
					t.Error(err)
				}
			})
		}
	}
	group.Wait()
	if wins.Load() != 1 {
		t.Fatalf("%d claims succeeded", wins.Load())
	}
}

func TestAnotherProcessCanStopTheCommand(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		act  func(console *Store) error
		want error
	}{
		"switch off": {func(console *Store) error {
			_, err := console.SetSwitch(t.Context(), false)
			return err
		}, ErrConflict},
		"passkey removed": {func(console *Store) error {
			return console.RemovePasskey(t.Context(), "passkey")
		}, ErrPasskey},
	} {
		directory := t.TempDir()
		serving, console := open(t, directory), open(t, directory)
		item := approved(t, serving)
		if err := test.act(console); err != nil {
			t.Fatal(err)
		}
		if _, err := serving.Claim(t.Context(), item.ID); !errors.Is(err, test.want) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestAnApprovalNeedsTimeLeft(t *testing.T) {
	t.Parallel()
	var skipped atomic.Int64
	data, err := Open(t.Context(), t.TempDir(), Options{Create: true, Now: func() time.Time {
		return time.Now().Add(time.Duration(skipped.Load()))
	}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = data.Close() })
	item := approved(t, data)
	skipped.Store(int64(ApprovalTime - climate.SendTime))
	if _, err := data.Claim(t.Context(), item.ID); !errors.Is(err, ErrLate) {
		t.Fatal(err)
	}
}

// The service passes on the hash of every entry, including those from operator commands.
func TestLogHashesAreAnnouncedInOrder(t *testing.T) {
	t.Parallel()
	directory := t.TempDir()
	console := open(t, directory)
	for range 2 { // While the service is not running.
		if _, err := console.SetSwitch(t.Context(), true); err != nil {
			t.Fatal(err)
		}
	}
	seen := map[int64]string{}
	var order []int64
	serving, err := Open(t.Context(), directory, Options{OnLog: func(number int64, hash string) {
		seen[number] = hash
		order = append(order, number)
	}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = serving.Close() })
	for _, data := range []*Store{console, serving, console} {
		if _, err := data.SetSwitch(t.Context(), false); err != nil {
			t.Fatal(err)
		}
	}
	for range 2 {
		if err := serving.Announce(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	head, err := serving.ReadLog(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(order, []int64{2, 3, 4, 5}) || seen[head.Number] != head.Hash {
		t.Fatalf("announced %v, newest entry is %+v", seen, head)
	}
}

func TestAnEndedCommandStaysEnded(t *testing.T) {
	t.Parallel()
	data := open(t, t.TempDir())
	item := approved(t, data)
	if _, err := data.Finish(t.Context(), item.ID, climate.Rejected, climate.CommandsOff); err != nil {
		t.Fatal(err)
	}
	if _, err := data.Finish(t.Context(), item.ID, climate.Unknown, climate.SignerFault); !errors.Is(err, ErrConflict) {
		t.Fatal(err)
	}
}

func TestSwitchIsOffWhenItCannotBeRead(t *testing.T) {
	t.Parallel()
	for name, damage := range map[string]string{
		"row removed":   "DELETE FROM command_switch",
		"table removed": "DROP TABLE command_switch",
	} {
		data := open(t, t.TempDir())
		item := approved(t, data)
		if _, err := data.db.Exec(damage); err != nil {
			t.Fatal(err)
		}
		if state, err := data.ReadSwitch(t.Context()); err == nil || state.On {
			t.Errorf("%s: %+v %v", name, state, err)
		}
		if _, err := data.Claim(t.Context(), item.ID); !errors.Is(err, ErrOff) {
			t.Errorf("%s: claim gave %v", name, err)
		}
	}
	data := open(t, t.TempDir())
	if err := data.Close(); err != nil {
		t.Fatal(err)
	}
	if state, err := data.ReadSwitch(t.Context()); err == nil || state.On {
		t.Errorf("closed database: %+v %v", state, err)
	}
}

func TestCommandsCannotBeRewritten(t *testing.T) {
	t.Parallel()
	data := open(t, t.TempDir())
	item := approved(t, data)
	if _, err := data.Finish(t.Context(), item.ID, climate.Rejected, climate.CommandsOff); err != nil {
		t.Fatal(err)
	}
	for _, statement := range []string{
		"UPDATE commands SET state = 'approved'",
		"UPDATE commands SET state = 'pending'",
		"UPDATE commands SET tenths_c = 280",
		"UPDATE commands SET action = 'turn_on_pet_mode'",
		"UPDATE commands SET vehicle = 'other'",
		"UPDATE commands SET expires_at = expires_at + 1000000",
		"UPDATE commands SET generation = generation + 1",
		"DELETE FROM commands",
		"UPDATE log SET event = 'other'",
		"DELETE FROM log",
	} {
		if _, err := data.db.Exec(statement); err == nil {
			t.Errorf("%s was allowed", statement)
		}
	}
}

func TestLogShowsTampering(t *testing.T) {
	t.Parallel()
	for name, tamper := range map[string]string{
		"changed entry": "UPDATE log SET tenths_c = 280 WHERE event = 'approved'",
		"removed entry": "DELETE FROM log WHERE number = 3",
		"moved entry":   "UPDATE log SET number = 100 WHERE number = 1",
		"added entry": `INSERT INTO log SELECT number + 1, at, event, user_id, client_id, grant_id, command_id,
			vehicle, passkey_id, action, tenths_c, mode, reason, hash, hash FROM log ORDER BY number DESC LIMIT 1`,
	} {
		data := open(t, t.TempDir())
		approved(t, data)
		if _, err := data.ReadLog(t.Context(), nil); err != nil {
			t.Fatal(err)
		}
		for _, statement := range []string{"DROP TRIGGER log_is_fixed", "DROP TRIGGER log_is_kept", tamper} {
			if _, err := data.db.Exec(statement); err != nil {
				t.Fatalf("%s: %v", name, err)
			}
		}
		if _, err := data.ReadLog(t.Context(), nil); err == nil || !strings.Contains(err.Error(), "does not follow") {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestDatabaseIsPrivateAndNotMadeByAccident(t *testing.T) {
	t.Parallel()
	directory := t.TempDir()
	if _, err := Open(t.Context(), directory, Options{}); err == nil {
		t.Fatal("a missing database was opened")
	}
	open(t, directory)
	info, err := os.Stat(Path(directory))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("mode is %v", info.Mode())
	}
}

func TestSwitchingOffTellsWhatItMet(t *testing.T) {
	t.Parallel()
	for name, want := range map[string]SwitchChange{
		"waiting": {Cancelled: 1}, "leaving": {Leaving: 1}, "ended": {},
	} {
		data := open(t, t.TempDir())
		item := approved(t, data)
		if name != "waiting" {
			if _, err := data.Claim(t.Context(), item.ID); err != nil {
				t.Fatal(err)
			}
		}
		if name == "ended" {
			if _, err := data.Finish(t.Context(), item.ID, climate.Unknown, climate.NoClearAnswer); err != nil {
				t.Fatal(err)
			}
		}
		if got, err := data.SetSwitch(t.Context(), false); err != nil || got != want {
			t.Errorf("%s: got %+v, %v", name, got, err)
		}
	}
}
