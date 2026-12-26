package signer

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/climate"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/store"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/testkit"
)

func encodeText(value []byte) string { return base64.RawURLEncoding.EncodeToString(value) }

func TestOnlyFreshSignedMessagesAreAccepted(t *testing.T) {
	t.Parallel()
	f, _ := ready(t)
	body := jsonBody(t, map[string]string{"userId": alex})
	send := func(change func(*http.Request), sent []byte, id string) int {
		request := httptest.NewRequest(http.MethodPost, "/v1/history", bytes.NewReader(sent))
		f.sign(request, body, id)
		if change != nil {
			change(request)
		}
		return f.serve(request).Code
	}
	id := f.messageID()
	if code := send(nil, body, id); code != http.StatusOK {
		t.Fatalf("valid message: %d", code)
	}
	if code := send(nil, body, id); code != http.StatusUnauthorized {
		t.Errorf("repeated message: %d", code)
	}
	f.start(f.dir)
	if code := send(nil, body, id); code != http.StatusUnauthorized {
		t.Errorf("message repeated after a restart: %d", code)
	}
	if code := send(nil, jsonBody(t, map[string]string{"userId": sam}), f.messageID()); code != http.StatusUnauthorized {
		t.Errorf("changed body: %d", code)
	}
	for name, change := range map[string]func(*http.Request){
		"changed path":  func(r *http.Request) { r.URL.Path = "/v1/eligibility" },
		"added query":   func(r *http.Request) { r.URL.RawQuery = "a=b" },
		"changed ID":    func(r *http.Request) { r.Header.Set(idHeader, f.messageID()) },
		"short ID":      func(r *http.Request) { r.Header.Set(idHeader, "short") },
		"changed time":  func(r *http.Request) { r.Header.Set(timeHeader, "1") },
		"no signature":  func(r *http.Request) { r.Header.Del(signatureHeader) },
		"old":           func(*http.Request) { f.skip(2 * time.Minute) },
		"from tomorrow": func(*http.Request) { f.skip(-24 * time.Hour) },
	} {
		if code := send(change, body, f.messageID()); code != http.StatusUnauthorized {
			t.Errorf("%s: %d", name, code)
		}
	}
	_, other, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	f.webKey = other
	if code := send(nil, body, f.messageID()); code != http.StatusUnauthorized {
		t.Errorf("another key: %d", code)
	}
}

// The same file is read by Drive's tests, so both sides agree on what is signed.
func TestMessageVector(t *testing.T) {
	t.Parallel()
	text, err := os.ReadFile("../../testdata/message-vector.json")
	if err != nil {
		t.Fatal(err)
	}
	var vector struct {
		Seed, Method, Path, Body, Time, ID, Origin, Signature string
	}
	if err := json.Unmarshal(text, &vector); err != nil {
		t.Fatal(err)
	}
	seed, err := base64.StdEncoding.DecodeString(vector.Seed)
	if err != nil {
		t.Fatal(err)
	}
	signature := ed25519.Sign(ed25519.NewKeyFromSeed(seed), messageText(
		vector.Method, vector.Path, []byte(vector.Body), vector.Time, vector.ID, vector.Origin,
	))
	if encoded := encodeText(signature); encoded != vector.Signature {
		t.Fatalf("signature is %s", encoded)
	}
}

// A compromised Drive holds the signing key and can choose every field it sends.
func TestDriveCannotApproveEnrolOrChangeLimits(t *testing.T) {
	t.Parallel()
	f, passkey := ready(t)
	made := f.pending(nil)
	id := made.Reference
	response := passkey.Sign(t, encodeText(make([]byte, 32)))
	for _, path := range []string{
		"/approve/" + id, "/approve/" + id + "/deny", "/clear/" + id,
		"/enroll/options", "/enroll/finish", "/v1/approve", "/v1/commands/on", "/v1/requests/approve",
	} {
		if recorder := f.drive(path, response); recorder.Code == http.StatusOK || recorder.Code == http.StatusSeeOther {
			t.Errorf("%s answered %d", path, recorder.Code)
		}
	}
	f.requireState(id, climate.Pending, climate.NoReason)
	f.requireSent(0)
}

// Each case is the only request its signer has seen, so nothing else can be the reason it is refused.
func TestDriveCannotAskForAnythingElse(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		code   string
		change func(map[string]any)
	}{
		"approved field":    {"invalid_request", func(b map[string]any) { b["approved"] = true }},
		"state field":       {"invalid_request", func(b map[string]any) { b["state"] = "approved" }},
		"limit field":       {"invalid_request", func(b map[string]any) { b["limit"] = 100 }},
		"expiry field":      {"invalid_request", func(b map[string]any) { b["expiresAt"] = "2099-01-01T00:00:00Z" }},
		"car name field":    {"invalid_request", func(b map[string]any) { b["vehicleName"] = "Another car" }},
		"mode field":        {"invalid_request", func(b map[string]any) { b["mode"] = "off" }},
		"too cold":          {"invalid_command", func(b map[string]any) { b["temperatureTenthsC"] = 145 }},
		"too hot":           {"invalid_command", func(b map[string]any) { b["temperatureTenthsC"] = 285 }},
		"odd step":          {"invalid_command", func(b map[string]any) { b["temperatureTenthsC"] = 201 }},
		"fraction":          {"invalid_request", func(b map[string]any) { b["temperatureTenthsC"] = 200.5 }},
		"no temperature":    {"invalid_command", func(b map[string]any) { delete(b, "temperatureTenthsC") }},
		"pet mode off":      {"invalid_command", func(b map[string]any) { b["action"] = "turn_off_pet_mode" }},
		"camp mode":         {"invalid_command", func(b map[string]any) { b["action"] = "turn_on_camp_mode" }},
		"unlock":            {"invalid_command", func(b map[string]any) { b["action"] = "unlock" }},
		"pet mode at 21.5":  {"invalid_command", func(b map[string]any) { b["action"] = "turn_on_pet_mode" }},
		"VIN with a path":   {"invalid_request", func(b map[string]any) { b["vin"] = "../../../wake_up#" }},
		"car not listed":    {"not_permitted", func(b map[string]any) { b["vin"] = "TESTV1N0000000009" }},
		"member not listed": {"not_permitted", func(b map[string]any) { b["userId"] = "user-eve" }},
		"another member's car": {"not_permitted", func(b map[string]any) {
			b["userId"], b["vin"] = sam, secondVIN
		}},
		"token about to expire": {"tesla_token_too_old", func(b map[string]any) {
			b["teslaTokenExpiresAt"] = time.Now().Add(time.Minute).Unix()
		}},
		"VIN in the app name":   {"invalid_request", func(b map[string]any) { b["clientName"] = "App " + testkit.VIN }},
		"other VIN in the name": {"invalid_request", func(b map[string]any) { b["clientName"] = strings.ToLower(secondVIN) }},
		"token in the app name": {"invalid_request", func(b map[string]any) { b["clientName"] = "tesla-token" }},
		"part of a token in the app name": {"invalid_request", func(b map[string]any) {
			b["grantToken"] = strings.Repeat("grant-token.", 10)
			b["clientName"] = b["grantToken"]
		}},
	} {
		f := newFixture(t)
		f.turnOn()
		if code := errorCode(t, f.drive("/v1/requests", f.ask(test.change))); code != test.code {
			t.Errorf("%s: %q, want %q", name, code, test.code)
		}
		if f.car.Reads() != 0 {
			t.Errorf("%s: the signer contacted Tesla", name)
		}
	}
}

func TestOffByDefault(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	if code := errorCode(t, f.drive("/v1/requests", f.ask(nil))); code != "commands_off" {
		t.Fatalf("got %q", code)
	}
	if f.car.Reads() != 0 {
		t.Fatal("the signer contacted Tesla")
	}
}

func TestLimits(t *testing.T) {
	t.Parallel()
	deny := func(f *fixture, id string) {
		f.browser(http.MethodPost, "/approve/"+id+"/deny", nil)
	}
	bySam := func(body map[string]any) { body["userId"] = sam }
	onSecondCar := func(body map[string]any) { body["vin"] = secondVIN }

	t.Run("one open request", func(t *testing.T) {
		f, _ := ready(t)
		f.t = t
		f.pending(nil)
		for name, change := range map[string]func(map[string]any){
			"same car": nil, "same car, other member": bySam, "same member, other car": onSecondCar,
		} {
			if code := errorCode(t, f.drive("/v1/requests", f.ask(change))); code != "request_open" {
				t.Errorf("%s: %q", name, code)
			}
		}
	})
	t.Run("three in ten minutes", func(t *testing.T) {
		f, _ := ready(t)
		f.t = t
		for range store.ShortLimit {
			deny(f, f.pending(nil).Reference)
		}
		for name, change := range map[string]func(map[string]any){
			"same car": nil, "same car, other member": bySam, "same member, other car": onSecondCar,
		} {
			if code := errorCode(t, f.drive("/v1/requests", f.ask(change))); code != "limit_reached" {
				t.Errorf("%s: %q", name, code)
			}
		}
		f.turnOff()
		f.turnOn()
		if code := errorCode(t, f.drive("/v1/requests", f.ask(nil))); code != "limit_reached" {
			t.Errorf("after switching off and on: %q", code)
		}
		f.skip(store.ShortWindow + time.Second)
		f.pending(nil)
	})
	t.Run("twenty in a day", func(t *testing.T) {
		f, _ := ready(t)
		f.t = t
		for range store.LongLimit {
			deny(f, f.pending(nil).Reference)
			f.skip(store.ShortWindow / 2)
		}
		if code := errorCode(t, f.drive("/v1/requests", f.ask(nil))); code != "limit_reached" {
			t.Errorf("got %q", code)
		}
		f.skip(store.LongWindow)
		f.pending(nil)
	})
}

func TestRepeatedRequestReturnsTheStoredResult(t *testing.T) {
	t.Parallel()
	f, passkey := ready(t)
	body := f.ask(nil)
	first := readView(t, f.drive("/v1/requests", body))
	again := readView(t, f.drive("/v1/requests", body))
	if again.Reference != first.Reference || again.State != climate.Pending {
		t.Fatalf("repeat made %+v", again)
	}
	f.approve(first.Reference, passkey)
	done := readView(t, f.drive("/v1/requests", body))
	if done.Reference != first.Reference || done.State != climate.Succeeded || done.ApprovalURL != "" {
		t.Fatalf("repeat after success: %+v", done)
	}
	body["temperatureTenthsC"] = 230
	if code := errorCode(t, f.drive("/v1/requests", body)); code != "request_changed" {
		t.Fatalf("changed repeat: %q", code)
	}
	f.requireSent(1)
}

func TestStatusIsLimitedToTheSameGrant(t *testing.T) {
	t.Parallel()
	f, _ := ready(t)
	made := f.pending(nil)
	status := func(change func(map[string]string)) *httptest.ResponseRecorder {
		body := map[string]string{
			"userId": alex, "connectionId": "connection-1", "clientId": "client-1",
			"grantId": "grant-1", "reference": made.Reference,
		}
		if change != nil {
			change(body)
		}
		return f.drive("/v1/requests/status", body)
	}
	if shown := readView(t, status(nil)); shown.State != climate.Pending || shown.Vehicle != "Family car" {
		t.Fatalf("status: %+v", shown)
	}
	for _, field := range []string{"userId", "connectionId", "clientId", "grantId", "reference"} {
		recorder := status(func(body map[string]string) { body[field] = "other" })
		if recorder.Code != http.StatusNotFound || errorCode(t, recorder) != "not_found" {
			t.Errorf("another %s: %d", field, recorder.Code)
		}
	}
}

func TestHistoryAndEligibilityAreForOneMember(t *testing.T) {
	t.Parallel()
	f, _ := ready(t)
	f.pending(nil)
	for userID, want := range map[string]int{alex: 1, sam: 0, "user-eve": 0} {
		var answer struct{ Requests []view }
		recorder := f.drive("/v1/history", map[string]string{"userId": userID})
		if err := json.Unmarshal(recorder.Body.Bytes(), &answer); err != nil {
			t.Fatal(err)
		}
		if len(answer.Requests) != want {
			t.Errorf("%s sees %d requests", userID, len(answer.Requests))
		}
	}
	for userID, want := range map[string]string{
		alex:       `{"commandsOn":true,"hasPasskey":true,"permitted":true}`,
		sam:        `{"commandsOn":true,"hasPasskey":false,"permitted":true}`,
		"user-eve": `{"commandsOn":true,"hasPasskey":false,"permitted":false}`,
	} {
		recorder := f.drive("/v1/eligibility", map[string]string{"userId": userID})
		if got := strings.TrimSpace(recorder.Body.String()); got != want {
			t.Errorf("%s: %s", userID, got)
		}
	}
}

func TestSecretsAndVINsStayOutOfFilesAndLogs(t *testing.T) {
	t.Parallel()
	f, passkey := ready(t)
	// A compromised Drive can repeat the VIN and tokens in every field it chooses.
	made := f.pending(func(body map[string]any) {
		body["connectionId"], body["requestId"] = testkit.VIN, testkit.VIN
		body["clientId"], body["grantId"] = "tesla-token", "grant-token"
	})
	f.approve(made.Reference, passkey)
	var lines strings.Builder
	head, err := f.store.ReadLog(context.Background(), func(line string) { lines.WriteString(line + "\n") })
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"commands_on", "passkey_added", "requested", "pending", "approved", "sending", "succeeded",
		`user="user-alex"`, `client="`, `grant="`, "celsius=21.5",
		`passkey="` + encodeText(passkey.ID) + `"`,
	} {
		if !strings.Contains(lines.String(), want) {
			t.Errorf("the log has no %s:\n%s", want, lines.String())
		}
	}
	if head.Number != 8 {
		t.Errorf("the log has %d entries", head.Number)
	}
	database, err := os.ReadFile(store.Path(f.dir))
	if err != nil {
		t.Fatal(err)
	}
	everything := string(database) + lines.String() + f.logs.String()
	for _, secret := range []string{"tesla-token", "grant-token", testkit.VIN} {
		if strings.Contains(everything, secret) {
			t.Errorf("%s was written down", secret)
		}
	}
	if len(f.server.held.items) != 0 {
		t.Error("tokens were kept after the command finished")
	}
}

func TestTokensAreForgottenWhenARequestEnds(t *testing.T) {
	t.Parallel()
	for name, end := range map[string]func(f *fixture, id string){
		"denied":       func(f *fixture, id string) { f.browser(http.MethodPost, "/approve/"+id+"/deny", nil) },
		"expired":      func(f *fixture, _ string) { f.skip(store.ApprovalTime) },
		"switched off": func(f *fixture, _ string) { f.turnOff() },
	} {
		f, _ := ready(t)
		made := f.pending(nil)
		end(f, made.Reference)
		f.server.Tidy(context.Background())
		if len(f.server.held.items) != 0 {
			t.Errorf("%s: tokens were kept", name)
		}
	}
}

// The web app's tests use the same messages.
func TestMessagesMatchDrive(t *testing.T) {
	t.Parallel()
	text, err := os.ReadFile("../../testdata/drive-messages.json")
	if err != nil {
		t.Fatal(err)
	}
	var messages struct{ Request, View json.RawMessage }
	if err := json.Unmarshal(text, &messages); err != nil {
		t.Fatal(err)
	}
	var body createBody
	if err := decodeStrict(bytes.NewReader(messages.Request), &body); err != nil || !body.valid() {
		t.Fatalf("request: %v, %+v", err, body)
	}
	var shown view
	if err := decodeStrict(bytes.NewReader(messages.View), &shown); err != nil {
		t.Fatal(err)
	}
	for name, message := range map[string]struct {
		want json.RawMessage
		got  any
	}{"request": {messages.Request, body}, "view": {messages.View, shown}} {
		var want bytes.Buffer
		if err := json.Compact(&want, message.want); err != nil {
			t.Fatal(err)
		}
		if got := jsonBody(t, message.got); !bytes.Equal(got, want.Bytes()) {
			t.Errorf("%s: got %s, want %s", name, got, want.Bytes())
		}
	}
}
