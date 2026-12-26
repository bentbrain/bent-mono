package signer

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/climate"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/store"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/tesla"
)

const maxBody = 32 << 10

// Server handles requests from Drive and from the people who approve commands.
type Server struct {
	config   *Config
	store    *store.Store
	tesla    *tesla.Client
	webauthn *webauthn.WebAuthn
	held     *heldTokens
	grants   *grantChecker
	sends    *sends
	enrol    *limiter
	now      func() time.Time
	// How long the last answers about the car and the app's access hold.
	modeHolds, accessHolds time.Duration
	log                    *slog.Logger
	handler                http.Handler
}

// AccessHolds is how long Drive's answer about an app's access holds. A command that is marked as being
// sent has to leave within this time.
const AccessHolds = 2 * time.Second

// New returns a server. It settles any command left behind by an earlier run.
func New(
	ctx context.Context, config *Config, data *store.Store, client *tesla.Client, log *slog.Logger,
) (*Server, error) {
	passkeys, err := webauthn.New(&webauthn.Config{
		RPID:                  strings.Split(config.host, ":")[0],
		RPDisplayName:         "Drive approvals",
		RPOrigins:             []string{config.PublicOrigin},
		AttestationPreference: protocol.PreferNoAttestation,
		AuthenticatorSelection: protocol.AuthenticatorSelection{
			ResidentKey:      protocol.ResidentKeyRequirementPreferred,
			UserVerification: protocol.VerificationRequired,
		},
	})
	if err != nil {
		return nil, err
	}
	if err := data.Recover(ctx); err != nil {
		return nil, err
	}
	server := &Server{
		config: config, store: data, tesla: client, webauthn: passkeys, held: newHeldTokens(),
		grants: newGrantChecker(config.GrantCheckURL), sends: newSends(), enrol: newLimiter(20, time.Minute),
		modeHolds: 5 * time.Second, accessHolds: AccessHolds, now: time.Now, log: log,
	}
	server.handler = server.routes()
	return server, nil
}

func (s *Server) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/requests", s.signed(s.createRequest))
	mux.HandleFunc("POST /v1/requests/status", s.signed(s.requestStatus))
	mux.HandleFunc("POST /v1/history", s.signed(s.history))
	mux.HandleFunc("POST /v1/eligibility", s.signed(s.eligibility))

	mux.HandleFunc("GET /approve/{id}", s.approvalPage)
	mux.HandleFunc("POST /approve/{id}", s.sameOrigin(s.approve))
	mux.HandleFunc("POST /approve/{id}/deny", s.sameOrigin(s.deny))
	mux.HandleFunc("GET /clear/{id}", s.clearPage)
	mux.HandleFunc("POST /clear/{id}", s.sameOrigin(s.clear))
	mux.HandleFunc("GET /enroll", s.enrolPage)
	mux.HandleFunc("POST /enroll/options", s.sameOrigin(s.enrolOptions))
	mux.HandleFunc("POST /enroll/finish", s.sameOrigin(s.enrolFinish))
	mux.HandleFunc("GET /assets/{name}", s.asset)
	mux.HandleFunc("/", func(writer http.ResponseWriter, _ *http.Request) {
		s.messagePage(writer, http.StatusNotFound, "Page not found", "Open the link from your app again.")
	})
	return mux
}

// ServeHTTP implements http.Handler.
func (s *Server) ServeHTTP(writer http.ResponseWriter, request *http.Request) {
	if request.URL.Path == "/health" {
		writeJSON(writer, http.StatusOK, map[string]string{"status": "ok"})
		return
	}
	header := writer.Header()
	header.Set("Content-Security-Policy", strings.Join([]string{
		"default-src 'none'", "script-src 'self'", "style-src 'self'", "connect-src 'self'",
		"form-action 'self'", "frame-ancestors 'none'", "base-uri 'none'",
		"require-trusted-types-for 'script'", "trusted-types 'none'",
	}, "; "))
	header.Set("X-Frame-Options", "DENY")
	header.Set("X-Content-Type-Options", "nosniff")
	// Browsers send "Origin: null" from forms when no referrer is allowed at all.
	header.Set("Referrer-Policy", "same-origin")
	header.Set("Cross-Origin-Opener-Policy", "same-origin")
	header.Set("Cross-Origin-Resource-Policy", "same-origin")
	header.Set("X-Robots-Tag", "noindex")
	header.Set("Cache-Control", "no-store")
	header.Set("Permissions-Policy",
		"publickey-credentials-get=(self), publickey-credentials-create=(self), camera=(), geolocation=(), microphone=()")
	if !s.config.local {
		header.Set("Strict-Transport-Security", "max-age=63072000")
		if request.Header.Get("X-Forwarded-Proto") != "https" {
			http.Error(writer, "Use https.", http.StatusForbidden)
			return
		}
	}
	if request.Host != s.config.host {
		http.Error(writer, "Unknown host.", http.StatusMisdirectedRequest)
		return
	}
	s.handler.ServeHTTP(writer, request)
}

// signed runs a handler only for requests Drive signed.
func (s *Server) signed(next func(http.ResponseWriter, *http.Request, []byte)) http.HandlerFunc {
	return func(writer http.ResponseWriter, request *http.Request) {
		body, err := io.ReadAll(http.MaxBytesReader(writer, request.Body, maxBody))
		if err != nil {
			writeError(writer, http.StatusRequestEntityTooLarge, "invalid_request")
			return
		}
		if err := s.checkMessage(request.Context(), request, body); err != nil {
			writeError(writer, http.StatusUnauthorized, "invalid_signature")
			return
		}
		next(writer, request, body)
	}
}

// sameOrigin runs a handler only for requests made by the signer's own pages.
func (s *Server) sameOrigin(next http.HandlerFunc) http.HandlerFunc {
	return func(writer http.ResponseWriter, request *http.Request) {
		site := request.Header.Get("Sec-Fetch-Site")
		if request.Header.Get("Origin") != s.config.PublicOrigin || (site != "" && site != "same-origin") {
			writeError(writer, http.StatusForbidden, "wrong_origin")
			return
		}
		request.Body = http.MaxBytesReader(writer, request.Body, maxBody)
		next(writer, request)
	}
}

// Tidy ends commands that ran out of time, saves outcomes that could not be saved before, and forgets
// the tokens of any command that can no longer be sent. Run it every few seconds.
func (s *Server) Tidy(ctx context.Context) {
	if err := s.settleSends(ctx); err != nil {
		s.log.Error("could not save how a command ended", "error", err)
	}
	if err := s.store.Expire(ctx); err != nil {
		s.log.Error("could not end old commands", "error", err)
	}
	for _, id := range s.held.ids() {
		item, err := s.store.Read(ctx, id)
		if err != nil || (item.State != climate.Pending && item.State != climate.Approved) {
			s.held.take(id)
		}
	}
}

func writeJSON(writer http.ResponseWriter, status int, value any) {
	var body bytes.Buffer
	if err := json.NewEncoder(&body).Encode(value); err != nil {
		status = http.StatusInternalServerError
		body.Reset()
		body.WriteString(`{"error":"unavailable"}`)
	}
	writer.Header().Set("Content-Type", "application/json")
	writer.Header().Set("Cache-Control", "no-store")
	writer.WriteHeader(status)
	_, _ = body.WriteTo(writer)
}

func writeError(writer http.ResponseWriter, status int, code string) {
	writeJSON(writer, status, map[string]string{"error": code})
}

// fail answers a request that could not be completed, with a fixed code.
func (s *Server) fail(writer http.ResponseWriter, err error) {
	for _, known := range []struct {
		err    error
		status int
		code   string
	}{
		{store.ErrOff, http.StatusConflict, "commands_off"},
		{store.ErrChanged, http.StatusConflict, "request_changed"},
		{store.ErrOpen, http.StatusConflict, "request_open"},
		{store.ErrUnknownResult, http.StatusConflict, "result_unknown"},
		{store.ErrLimit, http.StatusTooManyRequests, "limit_reached"},
		{store.ErrConflict, http.StatusConflict, "already_settled"},
		{store.ErrPasskey, http.StatusForbidden, "passkey_not_enrolled"},
		{store.ErrNotFound, http.StatusNotFound, "not_found"},
		{errPasskey, http.StatusForbidden, "passkey_refused"},
		{errNotPermitted, http.StatusForbidden, "not_permitted"},
	} {
		if errors.Is(err, known.err) {
			writeError(writer, known.status, known.code)
			return
		}
	}
	s.log.Error("request failed", "error", err)
	writeError(writer, http.StatusInternalServerError, "unavailable")
}

// vehicleFor finds the configured car behind a stored command. It fails if the owner has removed
// the car or the person since the command was made.
func (s *Server) vehicleFor(item store.Command) (Owner, Vehicle, error) {
	owner, found := s.config.Owner(item.UserID)
	if !found {
		return Owner{}, Vehicle{}, errNotPermitted
	}
	for _, vehicle := range owner.Vehicles {
		if s.store.Vehicle(vehicle.VIN) == item.Vehicle {
			return owner, vehicle, nil
		}
	}
	return Owner{}, Vehicle{}, errNotPermitted
}

func celsiusText(command climate.Command) string {
	whole, tenth := command.TenthsC/10, command.TenthsC%10
	if tenth == 0 {
		return itoa(whole) + " °C"
	}
	return itoa(whole) + "." + itoa(tenth) + " °C"
}
