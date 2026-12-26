package signer

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/climate"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/store"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/testkit"
)

func TestApprovalPageShowsWhatIsApproved(t *testing.T) {
	t.Parallel()
	f, _ := ready(t)
	made := f.pending(func(body map[string]any) {
		body["clientName"] = "<b>Chat</b>\u202e\nGPT"
	})
	recorder := f.browser(http.MethodGet, "/approve/"+made.Reference, nil)
	body := recorder.Body.String()
	for _, want := range []string{
		"Family car", "Set the cabin temperature to 21.5 °C", "&lt;b&gt;Chat&lt;/b&gt; GPT",
		"Approve with passkey", "Deny", "Alex", `id="expires"`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("the page has no %q", want)
		}
	}
	if strings.Contains(body, testkit.VIN) {
		t.Error("the page shows the VIN")
	}
	policy := recorder.Header().Get("Content-Security-Policy")
	for _, want := range []string{"default-src 'none'", "script-src 'self'", "frame-ancestors 'none'", "form-action 'self'"} {
		if !strings.Contains(policy, want) {
			t.Errorf("the policy has no %s", want)
		}
	}
	for name, want := range map[string]string{
		"Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin",
	} {
		if got := recorder.Header().Get(name); got != want {
			t.Errorf("%s is %q", name, got)
		}
	}
}

func TestPetModePageExplainsHowToTurnItOff(t *testing.T) {
	t.Parallel()
	f, _ := ready(t)
	made := f.pending(petMode)
	body := f.browser(http.MethodGet, "/approve/"+made.Reference, nil).Body.String()
	for _, want := range []string{"Turn on Pet Mode", "use the Tesla app or the car&#39;s screen", "does not prove the cabin"} {
		if !strings.Contains(body, want) {
			t.Errorf("the page has no %q", want)
		}
	}
}

func TestPageWithoutAPasskeyCannotApprove(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	f.turnOn()
	made := f.pending(nil)
	body := f.browser(http.MethodGet, "/approve/"+made.Reference, nil).Body.String()
	if !strings.Contains(body, "No passkey is set up") || strings.Contains(body, "Approve with passkey") {
		t.Fatalf("page: %s", body)
	}
}

func TestOtherSitesCannotUseTheForms(t *testing.T) {
	t.Parallel()
	f, passkey := ready(t)
	made := f.pending(nil)
	id := made.Reference
	response := passkey.Sign(t, f.challenge("/approve/"+id))
	for _, path := range []string{"/approve/" + id, "/approve/" + id + "/deny", "/clear/" + id, "/enroll/options", "/enroll/finish"} {
		for _, from := range []string{"", "null", "https://drive.example", "https://signer.example.evil.example"} {
			request := httptest.NewRequest(http.MethodPost, path, strings.NewReader(string(jsonBody(t, response))))
			if from != "" {
				request.Header.Set("Origin", from)
			}
			if code := f.serve(request).Code; code != http.StatusForbidden {
				t.Errorf("%s from %q: %d", path, from, code)
			}
		}
	}
	f.requireState(id, climate.Pending, climate.NoReason)
	f.requireSent(0)
}

func TestHTTPSAndHostAreRequired(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	send := func(change func(*http.Request)) int {
		request := httptest.NewRequest(http.MethodGet, "/enroll", nil)
		request.Host = host
		request.Header.Set("X-Forwarded-Proto", "https")
		change(request)
		recorder := httptest.NewRecorder()
		f.server.ServeHTTP(recorder, request)
		return recorder.Code
	}
	for name, test := range map[string]struct {
		change func(*http.Request)
		code   int
	}{
		"valid":        {func(*http.Request) {}, http.StatusOK},
		"http":         {func(r *http.Request) { r.Header.Set("X-Forwarded-Proto", "http") }, http.StatusForbidden},
		"no proxy":     {func(r *http.Request) { r.Header.Del("X-Forwarded-Proto") }, http.StatusForbidden},
		"another host": {func(r *http.Request) { r.Host = "other.example" }, http.StatusMisdirectedRequest},
	} {
		if code := send(test.change); code != test.code {
			t.Errorf("%s: %d", name, code)
		}
	}
}

func TestEnrolmentNeedsAFreshCode(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	ctx := context.Background()
	newCode := func() string {
		code, err := f.store.NewEnrolment(ctx, alex)
		if err != nil {
			t.Fatal(err)
		}
		return code
	}
	try := func(code string) int { return f.enrolWith(code, testkit.NewPasskey(t, origin, host)).Code }

	if code := try("AAAA-AAAA-AAAA-AAAA"); code != http.StatusNotFound {
		t.Errorf("made-up code: %d", code)
	}
	replaced, code := newCode(), newCode()
	if status := try(replaced); status != http.StatusNotFound {
		t.Errorf("replaced code: %d", status)
	}
	if status := try(strings.ToLower(strings.ReplaceAll(code, "-", " "))); status != http.StatusOK {
		t.Errorf("valid code: %d", status)
	}
	if status := try(code); status != http.StatusNotFound {
		t.Errorf("used code: %d", status)
	}
	late := newCode()
	f.skip(store.EnrolmentTime)
	if status := try(late); status != http.StatusNotFound {
		t.Errorf("late code: %d", status)
	}
	unverified := testkit.NewPasskey(t, origin, host)
	unverified.SkipVerification = true
	if status := f.enrolWith(newCode(), unverified).Code; status != http.StatusForbidden {
		t.Errorf("no user verification: %d", status)
	}
	elsewhere := testkit.NewPasskey(t, "https://drive.example", host)
	if status := f.enrolWith(newCode(), elsewhere).Code; status != http.StatusForbidden {
		t.Errorf("another site: %d", status)
	}
	passkeys, err := f.store.Passkeys(ctx, "")
	if err != nil || len(passkeys) != 1 || passkeys[0].UserID != alex || passkeys[0].Name != "Test phone" {
		t.Errorf("passkeys: %+v %v", passkeys, err)
	}
}

func TestEnrolmentAttemptsAreLimited(t *testing.T) {
	t.Parallel()
	f := newFixture(t)
	var last int
	for range 21 {
		last = f.browser(http.MethodPost, "/enroll/options", map[string]string{"code": "AAAA"}).Code
	}
	if last != http.StatusTooManyRequests {
		t.Fatalf("status %d", last)
	}
}

func TestRemovedCarCannotBeApproved(t *testing.T) {
	t.Parallel()
	f, passkey := ready(t)
	made := f.pending(nil)
	response := passkey.Sign(t, f.challenge("/approve/"+made.Reference))
	f.config.Owners[0].Vehicles = f.config.Owners[0].Vehicles[1:]
	if recorder := f.browser(http.MethodPost, "/approve/"+made.Reference, response); recorder.Code != http.StatusForbidden {
		t.Fatalf("status %d", recorder.Code)
	}
	f.requireSent(0)
}

func TestConfigRejectsUnsafeValues(t *testing.T) {
	t.Parallel()
	valid := `{"publicOrigin":"https://signer.example","webPublicKey":"` + strings.Repeat("A", 43) + `=",
		"grantCheckUrl":"https://drive.example/api/commands/grant","teslaRegion":"na",
		"owners":[{"userId":"user-1","name":"Alex","vehicles":[{"vin":"TESTV1N0000000001","name":"Family car"}]}]}`
	if _, err := ParseConfig([]byte(valid)); err != nil {
		t.Fatal(err)
	}
	for name, change := range map[string][2]string{
		"http":           {"https://signer.example", "http://signer.example"},
		"path":           {"https://signer.example", "https://signer.example/a"},
		"grant check":    {"https://drive.example", "http://drive.example"},
		"region":         {`"na"`, `"https://other.example"`},
		"key":            {strings.Repeat("A", 43) + "=", "AAAA"},
		"short VIN":      {"TESTV1N0000000001", "TEST"},
		"unknown field":  {`"teslaRegion"`, `"limits":{},"teslaRegion"`},
		"nameless car":   {"Family car", ""},
		"nameless owner": {"Alex", ""},
		"trailing text":  {"}]}]}", "}]}]} {}"},
	} {
		if _, err := ParseConfig([]byte(strings.Replace(valid, change[0], change[1], 1))); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}
