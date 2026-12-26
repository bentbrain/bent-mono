package signer

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"html"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/climate"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/store"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/tesla"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/testkit"
)

const (
	origin    = "https://signer.example"
	host      = "signer.example"
	alex      = "user-alex"
	sam       = "user-sam"
	secondVIN = "TESTV1N0000000002"
)

// fixture is a signer with a pretend car, a pretend Drive and an adjustable clock.
type fixture struct {
	onLog   func(number int64, hash string)
	t       *testing.T
	car     *testkit.Car
	grant   *grantServer
	webKey  ed25519.PrivateKey
	config  *Config
	keyText []byte
	dir     string
	store   *store.Store
	server  *Server
	logs    *lockedBuffer
	skipped atomic.Int64
	count   atomic.Int64
}

type lockedBuffer struct {
	mutex sync.Mutex
	bytes.Buffer
}

func (b *lockedBuffer) Write(text []byte) (int, error) {
	b.mutex.Lock()
	defer b.mutex.Unlock()
	return b.Buffer.Write(text)
}

func (b *lockedBuffer) String() string {
	b.mutex.Lock()
	defer b.mutex.Unlock()
	return b.Buffer.String()
}

// grantServer is Drive's answer to "is this access still active?".
type grantServer struct {
	URL     string
	mutex   sync.Mutex
	answer  string
	status  int
	onCheck func()
	tokens  []string
}

func newGrantServer(t *testing.T) *grantServer {
	grant := &grantServer{answer: `{"active":true}`, status: http.StatusOK}
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		text, _ := io.ReadAll(request.Body)
		grant.mutex.Lock()
		grant.tokens = append(grant.tokens, string(text))
		answer, status, onCheck := grant.answer, grant.status, grant.onCheck
		grant.mutex.Unlock()
		if onCheck != nil {
			onCheck()
		}
		writer.WriteHeader(status)
		_, _ = io.WriteString(writer, answer)
	}))
	t.Cleanup(server.Close)
	grant.URL = server.URL + "/api/commands/grant"
	return grant
}

func (g *grantServer) set(status int, answer string) {
	g.mutex.Lock()
	defer g.mutex.Unlock()
	g.status, g.answer = status, answer
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{
		t: t, car: testkit.NewCar(t), grant: newGrantServer(t), webKey: private,
		keyText: testkit.CommandKey(t), dir: t.TempDir(), logs: &lockedBuffer{},
	}
	text, err := json.Marshal(map[string]any{
		"publicOrigin": origin, "webPublicKey": base64.StdEncoding.EncodeToString(public),
		"grantCheckUrl": f.grant.URL, "teslaRegion": "na",
		"owners": []any{
			map[string]any{"userId": alex, "name": "Alex", "vehicles": []any{
				map[string]string{"vin": testkit.VIN, "name": "Family car"},
				map[string]string{"vin": secondVIN, "name": "Second car"},
			}},
			map[string]any{"userId": sam, "name": "Sam", "vehicles": []any{
				map[string]string{"vin": testkit.VIN, "name": "Family car"},
			}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if f.config, err = ParseConfig(text); err != nil {
		t.Fatal(err)
	}
	f.start(f.dir)
	return f
}

func (f *fixture) now() time.Time { return time.Now().Add(time.Duration(f.skipped.Load())) }

func (f *fixture) skip(duration time.Duration) { f.skipped.Add(int64(duration)) }

// start runs a signer on a data directory, as a fresh process would.
func (f *fixture) start(directory string) {
	f.t.Helper()
	ctx := context.Background()
	data, err := store.Open(ctx, directory, store.Options{Create: true, Now: f.now, OnLog: f.onLog})
	if err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(func() { _ = data.Close() })
	key, err := tesla.ParseKey(f.keyText)
	if err != nil {
		f.t.Fatal(err)
	}
	server, err := New(
		ctx, f.config, data, tesla.NewClient(f.car.URL, key, f.car.Roots), slog.New(slog.NewTextHandler(f.logs, nil)),
	)
	if err != nil {
		f.t.Fatal(err)
	}
	server.now = f.now
	f.store, f.server = data, server
}

func (f *fixture) turnOn() {
	f.t.Helper()
	if _, err := f.store.SetSwitch(context.Background(), true); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fixture) turnOff() {
	if _, err := f.store.SetSwitch(context.Background(), false); err != nil {
		f.t.Error(err)
	}
}

func (f *fixture) serve(request *http.Request) *httptest.ResponseRecorder {
	request.Host = host
	request.Header.Set("X-Forwarded-Proto", "https")
	recorder := httptest.NewRecorder()
	f.server.ServeHTTP(recorder, request)
	return recorder
}

func jsonBody(t testing.TB, value any) []byte {
	t.Helper()
	text, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return text
}

// sign adds Drive's signature to a request.
func (f *fixture) sign(request *http.Request, body []byte, id string) {
	f.signFor(request, body, id, origin)
}

func (f *fixture) signFor(request *http.Request, body []byte, id, origin string) {
	at := strconv.FormatInt(f.now().Unix(), 10)
	signature := ed25519.Sign(f.webKey, messageText(request.Method, request.URL.Path, body, at, id, origin))
	request.Header.Set(timeHeader, at)
	request.Header.Set(idHeader, id)
	request.Header.Set(signatureHeader, base64.RawURLEncoding.EncodeToString(signature))
}

func (f *fixture) messageID() string {
	return "message-" + strings.Repeat("0", 16) + strconv.FormatInt(f.count.Add(1), 10)
}

func (f *fixture) drive(path string, body any) *httptest.ResponseRecorder {
	f.t.Helper()
	text := jsonBody(f.t, body)
	request := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(text))
	f.sign(request, text, f.messageID())
	return f.serve(request)
}

func (f *fixture) browser(method, path string, body any) *httptest.ResponseRecorder {
	f.t.Helper()
	var source io.Reader
	if body != nil {
		source = bytes.NewReader(jsonBody(f.t, body))
	}
	request := httptest.NewRequest(method, path, source)
	if method != http.MethodGet {
		request.Header.Set("Origin", origin)
	}
	return f.serve(request)
}

// ask is a valid request body from Drive. change may alter it.
func (f *fixture) ask(change func(map[string]any)) map[string]any {
	body := map[string]any{
		"userId": alex, "connectionId": "connection-1", "clientId": "client-1",
		"clientName": "ChatGPT", "grantId": "grant-1", "grantToken": "grant-token",
		"requestId": "request-" + strconv.FormatInt(f.count.Add(1), 10), "vin": testkit.VIN,
		"action": "set_cabin_temperature", "temperatureTenthsC": 215,
		"teslaToken": "tesla-token", "teslaTokenExpiresAt": f.now().Add(time.Hour).Unix(),
	}
	if change != nil {
		change(body)
	}
	return body
}

func petMode(body map[string]any) {
	body["action"] = "turn_on_pet_mode"
	delete(body, "temperatureTenthsC")
}

func readView(t testing.TB, recorder *httptest.ResponseRecorder) view {
	t.Helper()
	if recorder.Code != http.StatusOK {
		t.Fatalf("status %d: %s", recorder.Code, recorder.Body)
	}
	var answer struct{ Request view }
	if err := json.Unmarshal(recorder.Body.Bytes(), &answer); err != nil {
		t.Fatal(err)
	}
	return answer.Request
}

func errorCode(t testing.TB, recorder *httptest.ResponseRecorder) string {
	t.Helper()
	var answer struct{ Error string }
	if err := json.Unmarshal(recorder.Body.Bytes(), &answer); err != nil {
		t.Fatalf("status %d: %s", recorder.Code, recorder.Body)
	}
	return answer.Error
}

// pending makes a request that is waiting for approval.
func (f *fixture) pending(change func(map[string]any)) view {
	f.t.Helper()
	made := readView(f.t, f.drive("/v1/requests", f.ask(change)))
	if made.State != climate.Pending {
		f.t.Fatalf("request is %s (%s)", made.State, made.Reason)
	}
	return made
}

// enrol adds a passkey through the enrolment page.
func (f *fixture) enrol(userID string) *testkit.Passkey {
	f.t.Helper()
	code, err := f.store.NewEnrolment(context.Background(), userID)
	if err != nil {
		f.t.Fatal(err)
	}
	passkey := testkit.NewPasskey(f.t, origin, host)
	if recorder := f.enrolWith(code, passkey); recorder.Code != http.StatusOK {
		f.t.Fatalf("enrolment: %d %s", recorder.Code, recorder.Body)
	}
	return passkey
}

func (f *fixture) enrolWith(code string, passkey *testkit.Passkey) *httptest.ResponseRecorder {
	f.t.Helper()
	recorder := f.browser(http.MethodPost, "/enroll/options", map[string]string{"code": code})
	if recorder.Code != http.StatusOK {
		return recorder
	}
	var options struct {
		PublicKey struct{ Challenge string }
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &options); err != nil {
		f.t.Fatal(err)
	}
	return f.browser(http.MethodPost, "/enroll/finish", map[string]any{
		"code": code, "name": "Test phone",
		"credential": passkey.Create(f.t, options.PublicKey.Challenge),
	})
}

var optionsPattern = regexp.MustCompile(`data-options="([^"]*)"`)

// challenge reads the passkey challenge from an approval or clear page.
func (f *fixture) challenge(path string) string {
	f.t.Helper()
	recorder := f.browser(http.MethodGet, path, nil)
	match := optionsPattern.FindStringSubmatch(recorder.Body.String())
	if match == nil {
		f.t.Fatalf("no passkey options on %s: %s", path, recorder.Body)
	}
	var options struct{ Challenge string }
	if err := json.Unmarshal([]byte(html.UnescapeString(match[1])), &options); err != nil {
		f.t.Fatal(err)
	}
	return options.Challenge
}

func (f *fixture) approve(id string, passkey *testkit.Passkey) *httptest.ResponseRecorder {
	f.t.Helper()
	return f.browser(http.MethodPost, "/approve/"+id, passkey.Sign(f.t, f.challenge("/approve/"+id)))
}

func (f *fixture) state(id string) store.Command {
	f.t.Helper()
	item, err := f.store.Read(context.Background(), id)
	if err != nil {
		f.t.Fatal(err)
	}
	return item
}

func (f *fixture) requireSent(count int) {
	f.t.Helper()
	if sent := f.car.Arrivals(); sent != count {
		f.t.Fatalf("%d commands reached Tesla, want %d", sent, count)
	}
}

func (f *fixture) requireState(id string, state climate.State, reason climate.Reason) {
	f.t.Helper()
	if item := f.state(id); item.State != state || item.Reason != reason {
		f.t.Fatalf("command is %s (%s), want %s (%s)", item.State, item.Reason, state, reason)
	}
}
