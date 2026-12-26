package signer

import (
	"context"
	"database/sql"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/teslamotors/vehicle-command/pkg/protocol/protobuf/carserver"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/climate"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/store"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/testkit"
)

func ready(t *testing.T) (*fixture, *testkit.Passkey) {
	t.Helper()
	f := newFixture(t)
	f.turnOn()
	return f, f.enrol(alex)
}

func TestApprovedTemperatureIsSentOnce(t *testing.T) {
	t.Parallel()
	f, passkey := ready(t)
	made := f.pending(nil)
	if made.ApprovalURL != origin+"/approve/"+made.Reference {
		t.Fatalf("approval link is %q", made.ApprovalURL)
	}
	f.requireSent(0)
	if recorder := f.approve(made.Reference, passkey); recorder.Code != http.StatusOK {
		t.Fatalf("approval: %d %s", recorder.Code, recorder.Body)
	}
	f.requireState(made.Reference, climate.Succeeded, climate.NoReason)
	f.requireSent(1)
	change := f.car.Commands()[0].GetHvacTemperatureAdjustmentAction()
	if change.GetDriverTempCelsius() != 21.5 || change.GetPassengerTempCelsius() != 21.5 {
		t.Fatalf("the car received %v", change)
	}
	if !strings.Contains(f.browser(http.MethodGet, "/approve/"+made.Reference, nil).Body.String(),
		"The car accepted the change") {
		t.Fatal("the page does not show the result")
	}
}

func TestApprovedPetModeIsSentOnce(t *testing.T) {
	t.Parallel()
	f, passkey := ready(t)
	made := f.pending(petMode)
	f.approve(made.Reference, passkey)
	f.requireState(made.Reference, climate.Succeeded, climate.NoReason)
	f.requireSent(1)
	change := f.car.Commands()[0].GetHvacClimateKeeperAction()
	if change.GetClimateKeeperAction() != carserver.HvacClimateKeeperAction_ClimateKeeperAction_Dog ||
		change.GetManualOverride() {
		t.Fatalf("the car received %v", change)
	}
}

func TestOnlyAValidPasskeyResponseApproves(t *testing.T) {
	t.Parallel()
	cases := map[string]func(f *fixture, passkey *testkit.Passkey, id string) any{
		"no response":   func(*fixture, *testkit.Passkey, string) any { return map[string]string{} },
		"not a passkey": func(*fixture, *testkit.Passkey, string) any { return []int{1, 2, 3} },
		"passkey that is not enrolled": func(f *fixture, _ *testkit.Passkey, id string) any {
			return testkit.NewPasskey(f.t, origin, host).Sign(f.t, f.challenge("/approve/"+id))
		},
		"another member's passkey": func(f *fixture, _ *testkit.Passkey, id string) any {
			return f.enrol(sam).Sign(f.t, f.challenge("/approve/"+id))
		},
		"another signature for the same passkey": func(f *fixture, passkey *testkit.Passkey, id string) any {
			other := testkit.NewPasskey(f.t, origin, host)
			other.ID = passkey.ID
			return other.Sign(f.t, f.challenge("/approve/"+id))
		},
		"no user verification": func(f *fixture, passkey *testkit.Passkey, id string) any {
			passkey.SkipVerification = true
			return passkey.Sign(f.t, f.challenge("/approve/"+id))
		},
		"another site": func(f *fixture, passkey *testkit.Passkey, id string) any {
			passkey.Origin = "https://drive.example"
			return passkey.Sign(f.t, f.challenge("/approve/"+id))
		},
		"another relying party": func(f *fixture, passkey *testkit.Passkey, id string) any {
			passkey.RPID = "example"
			return passkey.Sign(f.t, f.challenge("/approve/"+id))
		},
		"another challenge": func(f *fixture, passkey *testkit.Passkey, _ string) any {
			return passkey.Sign(f.t, encodeText(make([]byte, 32)))
		},
		"changed details": func(f *fixture, passkey *testkit.Passkey, id string) any {
			record := f.state(id).Record(testkit.VIN)
			record.Command.TenthsC = 280
			return passkey.Sign(f.t, encodeText(record.Challenge(climate.Approve)))
		},
		"confirmation for clearing": func(f *fixture, passkey *testkit.Passkey, id string) any {
			record := f.state(id).Record(testkit.VIN)
			return passkey.Sign(f.t, encodeText(record.Challenge(climate.Clear)))
		},
	}
	for name, respond := range cases {
		t.Run(name, func(t *testing.T) {
			f, passkey := ready(t)
			f.t = t
			made := f.pending(nil)
			recorder := f.browser(http.MethodPost, "/approve/"+made.Reference, respond(f, passkey, made.Reference))
			if recorder.Code != http.StatusForbidden {
				t.Fatalf("status %d: %s", recorder.Code, recorder.Body)
			}
			f.requireState(made.Reference, climate.Pending, climate.NoReason)
			f.requireSent(0)
			if f.car.Handshakes() != 0 {
				t.Fatal("the signer opened a car session")
			}
		})
	}
}

// Every field of the record changes the challenge.
func TestChallengeCoversEveryField(t *testing.T) {
	t.Parallel()
	now := time.Now()
	base := climate.Record{
		CommandID: "a", UserID: "b", ConnectionID: "c", VIN: testkit.VIN,
		Command: climate.Command{Action: climate.SetCabinTemperature, TenthsC: 200},
		Mode:    climate.ModeOff, IssuedAt: now, ExpiresAt: now.Add(time.Minute), Nonce: []byte("n"),
	}
	changes := map[string]func(*climate.Record){
		"command":     func(r *climate.Record) { r.CommandID = "x" },
		"user":        func(r *climate.Record) { r.UserID = "x" },
		"connection":  func(r *climate.Record) { r.ConnectionID = "x" },
		"car":         func(r *climate.Record) { r.VIN = secondVIN },
		"action":      func(r *climate.Record) { r.Command.Action = climate.TurnOnPetMode },
		"temperature": func(r *climate.Record) { r.Command.TenthsC = 205 },
		"mode":        func(r *climate.Record) { r.Mode = climate.ModeKeep },
		"issue time":  func(r *climate.Record) { r.IssuedAt = now.Add(time.Millisecond) },
		"expiry":      func(r *climate.Record) { r.ExpiresAt = now.Add(time.Hour) },
		"nonce":       func(r *climate.Record) { r.Nonce = []byte("m") },
		"shift":       func(r *climate.Record) { r.CommandID, r.UserID = "ab", "" },
	}
	seen := map[string]string{string(base.Challenge(climate.Approve)): "original"}
	seen[string(base.Challenge(climate.Clear))] = "purpose"
	for name, change := range changes {
		record := base
		change(&record)
		challenge := string(record.Challenge(climate.Approve))
		if other, found := seen[challenge]; found {
			t.Errorf("%s has the same challenge as %s", name, other)
		}
		seen[challenge] = name
	}
}

func TestOldResponsesCannotBeReplayed(t *testing.T) {
	t.Parallel()
	f, passkey := ready(t)
	first := f.pending(nil)
	response := passkey.Sign(t, f.challenge("/approve/"+first.Reference))
	for range 3 {
		f.browser(http.MethodPost, "/approve/"+first.Reference, response)
	}
	f.requireSent(1)
	second := f.pending(nil)
	if recorder := f.browser(http.MethodPost, "/approve/"+second.Reference, response); recorder.Code != http.StatusForbidden {
		t.Fatalf("status %d", recorder.Code)
	}
	f.requireSent(1)
}

func TestUnapprovedRequestsAreNeverSent(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		act    func(f *fixture, id string)
		state  climate.State
		reason climate.Reason
	}{
		"opening the page": {func(f *fixture, id string) {
			for range 3 {
				f.browser(http.MethodGet, "/approve/"+id, nil)
			}
		}, climate.Pending, climate.NoReason},
		"expired": {func(f *fixture, _ string) { f.skip(store.ApprovalTime) }, climate.Expired, climate.NoReason},
		"denied": {func(f *fixture, id string) {
			if recorder := f.browser(http.MethodPost, "/approve/"+id+"/deny", nil); recorder.Code != http.StatusSeeOther {
				f.t.Fatalf("deny: %d", recorder.Code)
			}
		}, climate.Denied, climate.NoReason},
		"switched off": {func(f *fixture, _ string) { f.turnOff() }, climate.Rejected, climate.CommandsOff},
		"switched off and on": {func(f *fixture, _ string) {
			f.turnOff()
			f.turnOn()
		}, climate.Rejected, climate.CommandsOff},
		"signer restarted": {func(f *fixture, _ string) { f.start(f.dir) }, climate.Rejected, climate.Restarted},
	}
	for name, test := range cases {
		t.Run(name, func(t *testing.T) {
			f, passkey := ready(t)
			f.t = t
			made := f.pending(nil)
			response := passkey.Sign(t, f.challenge("/approve/"+made.Reference))
			test.act(f, made.Reference)
			f.requireState(made.Reference, test.state, test.reason)
			f.requireSent(0)
			if test.state == climate.Pending {
				return
			}
			if recorder := f.browser(http.MethodPost, "/approve/"+made.Reference, response); recorder.Code != http.StatusConflict {
				t.Fatalf("late approval: %d %s", recorder.Code, recorder.Body)
			}
			f.requireState(made.Reference, test.state, test.reason)
			f.requireSent(0)
		})
	}
}

func TestConcurrentApprovalsSendOnce(t *testing.T) {
	t.Parallel()
	f, passkey := ready(t)
	made := f.pending(nil)
	challenge := f.challenge("/approve/" + made.Reference)
	var group sync.WaitGroup
	for range 12 {
		response := passkey.Sign(t, challenge)
		group.Go(func() { f.browser(http.MethodPost, "/approve/"+made.Reference, response) })
	}
	group.Wait()
	f.requireState(made.Reference, climate.Succeeded, climate.NoReason)
	f.requireSent(1)
}

func copyDatabase(t *testing.T, from string) string {
	t.Helper()
	to := t.TempDir()
	entries, err := os.ReadDir(from)
	if err != nil {
		t.Error(err)
		return to
	}
	for _, entry := range entries {
		source, err := os.Open(filepath.Join(from, entry.Name()))
		if err != nil {
			t.Error(err)
			return to
		}
		target, err := os.Create(filepath.Join(to, entry.Name()))
		if err == nil {
			_, err = io.Copy(target, source)
			err = joinClose(err, target)
		}
		if err = joinClose(err, source); err != nil {
			t.Error(err)
		}
	}
	return to
}

func joinClose(err error, file io.Closer) error {
	if closeErr := file.Close(); err == nil {
		return closeErr
	}
	return err
}

// Each case copies the database at one step, as a power cut would leave it, then starts a new signer
// on the copy and tries to approve again.
func TestCrashAtEachStepSendsAtMostOnce(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		crash  func(f *fixture, save func())
		state  climate.State
		inWire int
	}{
		"while opening a car session": {func(f *fixture, save func()) {
			f.car.Set(func(s *testkit.Settings) { s.OnHandshake = save })
		}, climate.Rejected, 0},
		"while reading the mode after approval": {func(f *fixture, save func()) {
			f.car.Set(func(s *testkit.Settings) {
				s.OnRead = func(count int) {
					if count == 2 {
						save()
					}
				}
			})
		}, climate.Rejected, 0},
		"while checking access": {func(f *fixture, save func()) {
			f.grant.onCheck = save
		}, climate.Rejected, 0},
		"while the car is answering": {func(f *fixture, save func()) {
			f.car.Set(func(s *testkit.Settings) { s.OnCommand = save })
		}, climate.Unknown, 1},
	}
	for name, test := range cases {
		t.Run(name, func(t *testing.T) {
			f, passkey := ready(t)
			f.t = t
			made := f.pending(nil)
			var copied string
			arrivals := -1
			test.crash(f, func() {
				copied = copyDatabase(t, f.dir)
				arrivals = f.car.Arrivals()
			})
			response := passkey.Sign(t, f.challenge("/approve/"+made.Reference))
			f.browser(http.MethodPost, "/approve/"+made.Reference, response)
			f.requireSent(1)
			if arrivals != test.inWire {
				t.Fatalf("%d commands had left at the crash, want %d", arrivals, test.inWire)
			}

			f.start(copied)
			f.requireState(made.Reference, test.state, climate.Restarted)
			if recorder := f.browser(http.MethodPost, "/approve/"+made.Reference, response); recorder.Code != http.StatusConflict {
				t.Fatalf("approval after restart: %d", recorder.Code)
			}
			f.requireSent(1)
		})
	}
}

// Each case takes permission away at a different moment after the passkey approval.
func TestPermissionCanBeWithdrawnUntilTheCommandLeaves(t *testing.T) {
	t.Parallel()
	removePasskeys := func(f *fixture) {
		passkeys, err := f.store.Passkeys(context.Background(), alex)
		if err != nil {
			f.t.Error(err)
		}
		for _, passkey := range passkeys {
			if err := f.store.RemovePasskey(context.Background(), passkey.ID); err != nil {
				f.t.Error(err)
			}
		}
	}
	cases := map[string]struct {
		prepare func(f *fixture)
		reason  climate.Reason
	}{
		"switch off while reading the mode": {func(f *fixture) {
			f.car.Set(func(s *testkit.Settings) {
				s.OnRead = func(count int) {
					if count == 2 {
						f.turnOff()
					}
				}
			})
		}, climate.CommandsOff},
		"switch off while opening a session": {func(f *fixture) {
			f.car.Set(func(s *testkit.Settings) { s.OnHandshake = f.turnOff })
		}, climate.CommandsOff},
		"switch off while connecting": {func(f *fixture) {
			f.whileConnecting(f.turnOff)
		}, climate.CommandsOff},
		"member removed while connecting": {func(f *fixture) {
			f.whileConnecting(func() { f.grant.set(200, `{"active":false}`) })
		}, climate.AccessEnded},
		"passkey removed while connecting": {func(f *fixture) {
			f.whileConnecting(func() { removePasskeys(f) })
		}, climate.PasskeyRemoved},
		"time runs out while connecting": {func(f *fixture) {
			f.whileConnecting(func() { f.skip(store.ApprovalTime - climate.SendTime) })
		}, climate.TimeRanOut},
		"climate mode changed while opening a session": {func(f *fixture) {
			f.car.Set(func(s *testkit.Settings) {
				s.OnHandshake = func() { f.car.Set(func(s *testkit.Settings) { s.Mode = "dog" }) }
			})
		}, climate.ModeChanged},
		"climate mode changed while connecting": {func(f *fixture) {
			f.whileConnecting(func() { f.car.Set(func(s *testkit.Settings) { s.Mode = "dog" }) })
		}, climate.ModeChanged},
		"switch off while checking access": {func(f *fixture) { f.grant.onCheck = f.turnOff }, climate.CommandsOff},
		"switch off and on while checking access": {func(f *fixture) {
			f.grant.onCheck = func() {
				f.turnOff()
				f.turnOn()
			}
		}, climate.CommandsOff},
		"member removed": {func(f *fixture) { f.grant.set(200, `{"active":false}`) }, climate.AccessEnded},
		"member removed while opening a session": {func(f *fixture) {
			f.car.Set(func(s *testkit.Settings) {
				s.OnHandshake = func() { f.grant.set(200, `{"active":false}`) }
			})
		}, climate.AccessEnded},
		"Drive is failing":    {func(f *fixture) { f.grant.set(500, `{"active":true}`) }, climate.AccessUnconfirmed},
		"Drive answers oddly": {func(f *fixture) { f.grant.set(200, `{}`) }, climate.AccessUnconfirmed},
		"Drive answers twice": {func(f *fixture) {
			f.grant.set(200, `{"active":true}{"active":false}`)
		}, climate.AccessUnconfirmed},
		"Drive answers again after a long gap": {func(f *fixture) {
			f.grant.set(200, `{"active":true}`+strings.Repeat(" ", 1024)+`{"active":false}`)
		}, climate.AccessUnconfirmed},
		"climate mode is out of date after checking access": {func(f *fixture) {
			f.server.modeHolds = 50 * time.Millisecond
			f.grant.onCheck = func() { time.Sleep(100 * time.Millisecond) }
		}, climate.TimeRanOut},
		"access was confirmed too long ago": {func(f *fixture) {
			f.server.accessHolds = 0
		}, climate.TimeRanOut},
		"Drive contradicts itself": {func(f *fixture) {
			f.grant.set(200, `{"active":false,"active":true}`)
		}, climate.AccessUnconfirmed},
		"passkey removed": {func(f *fixture) { f.grant.onCheck = func() { removePasskeys(f) } }, climate.PasskeyRemoved},
		"time runs out before it is sent": {func(f *fixture) {
			f.grant.onCheck = func() { f.skip(store.ApprovalTime) }
		}, climate.TimeRanOut},
		"climate mode changed": {func(f *fixture) {
			f.car.Set(func(s *testkit.Settings) { s.Mode = "on" })
		}, climate.ModeChanged},
	}
	for name, test := range cases {
		t.Run(name, func(t *testing.T) {
			f, passkey := ready(t)
			f.t = t
			made := f.pending(nil)
			test.prepare(f)
			if recorder := f.approve(made.Reference, passkey); recorder.Code != http.StatusOK {
				t.Fatalf("approval: %d %s", recorder.Code, recorder.Body)
			}
			f.requireState(made.Reference, climate.Rejected, test.reason)
			f.requireSent(0)
		})
	}
}

// whileConnecting runs work during the TLS handshake of the connection that would carry the command.
// The connections before it read the mode for the request and open the car session.
func (f *fixture) whileConnecting(work func()) {
	f.car.Set(func(s *testkit.Settings) {
		s.OnConnect = func(count int) {
			if count == 3 {
				work()
			}
		}
	})
}

// database runs statements on the signer's database from outside.
func (f *fixture) database() func(statement string) {
	f.t.Helper()
	database, err := sql.Open("sqlite", store.Path(f.dir)+"?_pragma=busy_timeout(5000)")
	if err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(func() { _ = database.Close() })
	return func(statement string) {
		if _, err := database.Exec(statement); err != nil {
			f.t.Error(err)
		}
	}
}

// The outcome cannot be saved at first. The car must not stay blocked with no way to clear it.
func TestAnOutcomeIsSavedOnceTheDatabaseRecovers(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		forget bool
		state  climate.State
		reason climate.Reason
	}{
		"known outcome":    {false, climate.Succeeded, climate.NoReason},
		"nothing is known": {true, climate.Unknown, climate.SignerFault},
	} {
		f, passkey := ready(t)
		made := f.pending(nil)
		run := f.database()
		f.car.Set(func(s *testkit.Settings) {
			s.OnCommand = func() {
				f.server.Tidy(context.Background())
				run("CREATE TRIGGER broken BEFORE UPDATE ON commands BEGIN SELECT RAISE(ABORT, 'broken'); END")
			}
		})
		if recorder := f.approve(made.Reference, passkey); recorder.Code != http.StatusInternalServerError {
			t.Fatalf("%s: %d %s", name, recorder.Code, recorder.Body)
		}
		f.server.Tidy(context.Background())
		f.requireState(made.Reference, climate.Sending, climate.NoReason)
		if test.forget {
			f.server.sends = newSends()
		}
		run("DROP TRIGGER broken")
		f.server.Tidy(context.Background())
		f.requireState(made.Reference, test.state, test.reason)
		f.requireSent(1)
	}
}

// A refusal before the command left cannot be saved at first.
func TestARefusalIsSavedOnceTheDatabaseRecovers(t *testing.T) {
	t.Parallel()
	f, passkey := ready(t)
	made := f.pending(nil)
	run := f.database()
	f.grant.set(200, `{"active":false}`)
	f.grant.onCheck = func() {
		run("CREATE TRIGGER broken BEFORE UPDATE ON commands BEGIN SELECT RAISE(ABORT, 'broken'); END")
	}
	if recorder := f.approve(made.Reference, passkey); recorder.Code != http.StatusInternalServerError {
		t.Fatalf("approval: %d %s", recorder.Code, recorder.Body)
	}
	run("DROP TRIGGER broken")
	f.server.Tidy(context.Background())
	f.requireState(made.Reference, climate.Rejected, climate.AccessEnded)
	if waiting := f.server.sends.waiting(); len(waiting) != 0 {
		t.Fatalf("still waiting to save %v", waiting)
	}
	f.requireSent(0)
	f.grant.onCheck = nil
	f.pending(nil)
}

// The copy of the log hashes goes to an output that may stop reading.
func TestABlockedLogOutputDoesNotDelayASend(t *testing.T) {
	t.Parallel()
	f, passkey := ready(t)
	blocked, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	f.onLog = func(int64, string) {
		once.Do(func() { close(blocked) })
		<-release
	}
	f.start(f.dir)
	announced := make(chan error, 1)
	go func() { announced <- f.store.Announce(context.Background()) }()
	<-blocked
	made := f.pending(nil)
	if recorder := f.approve(made.Reference, passkey); recorder.Code != http.StatusOK {
		t.Fatalf("approval: %d %s", recorder.Code, recorder.Body)
	}
	f.requireState(made.Reference, climate.Succeeded, climate.NoReason)
	f.requireSent(1)
	close(release)
	if err := <-announced; err != nil {
		t.Fatal(err)
	}
}

func TestPagesKeepEveryWarning(t *testing.T) {
	t.Parallel()
	f, _ := ready(t)
	f.car.Set(func(s *testkit.Settings) { s.Mode = "camp" })
	made := readView(t, f.drive("/v1/requests", f.ask(func(body map[string]any) {
		petMode(body)
		body["userId"] = sam
	})))
	page := f.browser(http.MethodGet, "/approve/"+made.Reference, nil).Body.String()
	for _, warning := range []string{"Camp Mode is on now. Pet Mode will replace it.", "No passkey is set up for Sam."} {
		if !strings.Contains(page, warning) {
			t.Errorf("the page does not say %q", warning)
		}
	}
}

func TestUnknownResultBlocksTheCarUntilCleared(t *testing.T) {
	t.Parallel()
	f, passkey := ready(t)
	f.car.Set(func(s *testkit.Settings) { s.Drop = true })
	made := f.pending(nil)
	approval := passkey.Sign(t, f.challenge("/approve/"+made.Reference))
	f.browser(http.MethodPost, "/approve/"+made.Reference, approval)
	f.requireState(made.Reference, climate.Unknown, climate.NoClearAnswer)
	f.requireSent(1)

	for _, userID := range []string{alex, sam} {
		recorder := f.drive("/v1/requests", f.ask(func(body map[string]any) { body["userId"] = userID }))
		if code := errorCode(t, recorder); code != "result_unknown" {
			t.Fatalf("%s got %q", userID, code)
		}
	}
	clearPath := "/clear/" + made.Reference
	for name, response := range map[string]any{
		"the approval":    approval,
		"another passkey": testkit.NewPasskey(t, origin, host).Sign(t, f.challenge(clearPath)),
	} {
		if recorder := f.browser(http.MethodPost, clearPath, response); recorder.Code != http.StatusForbidden {
			t.Fatalf("%s cleared the car: %d", name, recorder.Code)
		}
	}
	if recorder := f.browser(http.MethodPost, clearPath, passkey.Sign(t, f.challenge(clearPath))); recorder.Code != http.StatusOK {
		t.Fatalf("clear: %d %s", recorder.Code, recorder.Body)
	}
	f.requireState(made.Reference, climate.Unknown, climate.NoClearAnswer)
	f.car.Set(func(s *testkit.Settings) { s.Drop = false })
	f.pending(nil)
	f.requireSent(1)
}

func TestModeRules(t *testing.T) {
	t.Parallel()
	cases := []struct {
		mode    string
		change  func(map[string]any)
		reason  climate.Reason
		warning string
	}{
		{"off", nil, climate.NoReason, ""},
		{"on", nil, climate.NoReason, ""},
		{"dog", nil, climate.PetModeActive, ""},
		{"camp", nil, climate.CampModeActive, ""},
		{"", nil, climate.ModeNotKnown, ""},
		{"party", nil, climate.ModeNotKnown, ""},
		{"off", petMode, climate.NoReason, ""},
		{"on", petMode, climate.NoReason, "Keep Climate On is on now. Pet Mode will replace it."},
		{"camp", petMode, climate.NoReason, "Camp Mode is on now. Pet Mode will replace it."},
		{"dog", petMode, climate.PetModeAlreadyOn, ""},
		{"party", petMode, climate.ModeNotKnown, ""},
	}
	for _, test := range cases {
		f, _ := ready(t)
		f.car.Set(func(s *testkit.Settings) { s.Mode = test.mode })
		made := readView(t, f.drive("/v1/requests", f.ask(test.change)))
		if test.reason != climate.NoReason {
			if made.State != climate.Rejected || made.Reason != test.reason || made.ApprovalURL != "" {
				t.Errorf("%s in mode %q: %s (%s)", made.Action, test.mode, made.State, made.Reason)
			}
			continue
		}
		page := f.browser(http.MethodGet, "/approve/"+made.Reference, nil).Body.String()
		if made.State != climate.Pending || strings.Contains(page, "will replace it") != (test.warning != "") ||
			!strings.Contains(page, test.warning) {
			t.Errorf("%s in mode %q: %s, page %s", made.Action, test.mode, made.State, page)
		}
	}
}

func TestStaleOrMismatchedCarDataIsRefused(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		change func(*testkit.Settings)
		reason climate.Reason
	}{
		"old reading": {func(s *testkit.Settings) { s.ModeAge = 5 * time.Minute }, climate.ModeNotKnown},
		"another car": {func(s *testkit.Settings) { s.ReportedVIN = secondVIN }, climate.ModeNotKnown},
		"asleep":      {func(s *testkit.Settings) { s.ReadStatus = 408 }, climate.CarUnavailable},
		"sign-in":     {func(s *testkit.Settings) { s.ReadStatus = 401 }, climate.TeslaSignInNeeded},
		"rate limit":  {func(s *testkit.Settings) { s.ReadStatus = 429 }, climate.TeslaBusy},
		"outage":      {func(s *testkit.Settings) { s.ReadStatus = 503 }, climate.TeslaUnavailable},
	}
	for name, test := range cases {
		f, _ := ready(t)
		f.car.Set(test.change)
		made := readView(t, f.drive("/v1/requests", f.ask(nil)))
		if made.State != climate.Rejected || made.Reason != test.reason {
			t.Errorf("%s: %s (%s)", name, made.State, made.Reason)
		}
		f.requireSent(0)
	}
}
