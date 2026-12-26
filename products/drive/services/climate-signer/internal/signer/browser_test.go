package signer

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/store"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/testkit"
)

// TestInBrowser runs browser/approval.mjs against a real signer. Set SIGNER_BROWSER=1 to run it.
func TestInBrowser(t *testing.T) {
	if os.Getenv("SIGNER_BROWSER") == "" {
		t.Skip("set SIGNER_BROWSER=1 to run the browser checks")
	}
	f := newFixture(t)
	f.turnOn()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	_, port, err := net.SplitHostPort(listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	f.config.PublicOrigin = "http://localhost:" + port
	f.config.host, f.config.local = "localhost:"+port, true
	f.start(f.dir)
	site := &httptest.Server{Listener: listener, Config: &http.Server{Handler: f.server}}
	site.Start()
	defer site.Close()

	control := httptest.NewServer(f.control())
	defer control.Close()
	script := exec.CommandContext(t.Context(), "node", "../../browser/approval.mjs")
	script.Env = append(os.Environ(), "SIGNER_URL="+f.config.PublicOrigin, "CONTROL_URL="+control.URL)
	output, err := script.CombinedOutput()
	t.Log(string(output))
	if err != nil {
		t.Fatal(err)
	}
}

// control lets the browser script set up each scene.
func (f *fixture) control() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /code", func(writer http.ResponseWriter, _ *http.Request) {
		code, err := f.store.NewEnrolment(context.Background(), alex)
		if err != nil {
			http.Error(writer, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(writer, http.StatusOK, map[string]string{"code": code})
	})
	mux.HandleFunc("POST /request", func(writer http.ResponseWriter, request *http.Request) {
		var scene struct{ Action, Mode string }
		if err := json.NewDecoder(request.Body).Decode(&scene); err != nil {
			http.Error(writer, err.Error(), http.StatusBadRequest)
			return
		}
		f.car.Set(func(s *testkit.Settings) { s.Mode, s.Drop = scene.Mode, false })
		// Each scene starts after the previous scene's limits have passed.
		f.skip(store.LongWindow)
		body := f.ask(nil)
		if scene.Action == "turn_on_pet_mode" {
			petMode(body)
		}
		text := jsonBody(f.t, body)
		signed := httptest.NewRequest(http.MethodPost, "/v1/requests", strings.NewReader(string(text)))
		f.signFor(signed, text, f.messageID(), f.config.PublicOrigin)
		signed.Host = f.config.host
		recorder := httptest.NewRecorder()
		f.server.ServeHTTP(recorder, signed)
		writer.WriteHeader(recorder.Code)
		_, _ = recorder.Body.WriteTo(writer)
	})
	mux.HandleFunc("POST /lose-answers", func(writer http.ResponseWriter, _ *http.Request) {
		f.car.Set(func(s *testkit.Settings) { s.Drop = true })
		writeJSON(writer, http.StatusOK, struct{}{})
	})
	mux.HandleFunc("GET /sent", func(writer http.ResponseWriter, _ *http.Request) {
		writeJSON(writer, http.StatusOK, map[string]int{"sent": f.car.Arrivals()})
	})
	return mux
}
