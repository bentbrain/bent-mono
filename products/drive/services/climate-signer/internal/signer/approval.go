package signer

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/climate"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/store"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/tesla"
)

var errPasskey = errors.New("the passkey response was not accepted")

// person adapts an owner and their passkeys to the WebAuthn library.
type person struct {
	owner       Owner
	credentials []webauthn.Credential
}

func (p person) WebAuthnID() []byte {
	sum := sha256.Sum256([]byte("bent-drive-signer-user:" + p.owner.UserID))
	return sum[:]
}
func (p person) WebAuthnName() string                       { return p.owner.Name }
func (p person) WebAuthnDisplayName() string                { return p.owner.Name }
func (p person) WebAuthnCredentials() []webauthn.Credential { return p.credentials }

func (s *Server) person(ctx context.Context, owner Owner) (person, []store.Passkey, error) {
	passkeys, err := s.store.Passkeys(ctx, owner.UserID)
	if err != nil {
		return person{}, nil, err
	}
	someone := person{owner: owner}
	for _, passkey := range passkeys {
		var credential webauthn.Credential
		if err := json.Unmarshal(passkey.Credential, &credential); err != nil {
			return person{}, nil, err
		}
		someone.credentials = append(someone.credentials, credential)
	}
	return someone, passkeys, nil
}

func passkeyID(raw []byte) string { return base64.RawURLEncoding.EncodeToString(raw) }

// ceremony returns the browser options for confirming one record. The challenge is the record's
// digest, so a response is worth nothing for any other command or value.
func (s *Server) ceremony(
	someone person, record climate.Record, purpose climate.Purpose,
) (*protocol.CredentialAssertion, *webauthn.SessionData, error) {
	return s.webauthn.BeginLogin(
		someone,
		webauthn.WithChallenge(record.Challenge(purpose)),
		webauthn.WithUserVerification(protocol.VerificationRequired),
	)
}

// confirm checks a passkey response against the record that the signer rebuilds from its own data.
func (s *Server) confirm(
	request *http.Request, item store.Command, purpose climate.Purpose,
) (store.Passkey, error) {
	owner, vehicle, err := s.vehicleFor(item)
	if err != nil {
		return store.Passkey{}, err
	}
	someone, passkeys, err := s.person(request.Context(), owner)
	if err != nil {
		return store.Passkey{}, err
	}
	if len(passkeys) == 0 {
		return store.Passkey{}, store.ErrPasskey
	}
	_, session, err := s.ceremony(someone, item.Record(vehicle.VIN), purpose)
	if err != nil {
		return store.Passkey{}, err
	}
	response, err := protocol.ParseCredentialRequestResponseBody(request.Body)
	if err != nil {
		return store.Passkey{}, errPasskey
	}
	credential, err := s.webauthn.ValidateLogin(someone, *session, response)
	if err != nil || credential.Authenticator.CloneWarning || !response.Response.AuthenticatorData.Flags.HasUserVerified() {
		return store.Passkey{}, errPasskey
	}
	updated, err := json.Marshal(credential)
	if err != nil {
		return store.Passkey{}, err
	}
	return store.Passkey{
		ID: passkeyID(credential.ID), UserID: owner.UserID, Credential: updated,
	}, nil
}

func (s *Server) approve(writer http.ResponseWriter, request *http.Request) {
	ctx := request.Context()
	item, err := s.store.Read(ctx, request.PathValue("id"))
	if err != nil {
		s.fail(writer, err)
		return
	}
	if item.State != climate.Pending {
		s.fail(writer, store.ErrConflict)
		return
	}
	passkey, err := s.confirm(request, item, climate.Approve)
	if err != nil {
		s.fail(writer, err)
		return
	}
	item, err = s.store.Approve(ctx, item.ID, passkey)
	if err != nil {
		s.fail(writer, err)
		return
	}
	// The approval stands even if the browser closes, so the send does not depend on it.
	item, err = s.dispatch(context.WithoutCancel(ctx), item)
	if err != nil {
		s.fail(writer, err)
		return
	}
	writeJSON(writer, http.StatusOK, map[string]climate.State{"state": item.State})
}

// dispatch sends an approved command at most once and records how it ended.
func (s *Server) dispatch(ctx context.Context, item store.Command) (store.Command, error) {
	s.sends.begin(item.ID)
	defer s.sends.end(item.ID)
	secrets, found := s.held.take(item.ID)
	_, vehicle, err := s.vehicleFor(item)
	switch {
	case err != nil:
		return s.finish(ctx, item.ID, tesla.Outcome{State: climate.Rejected, Reason: climate.CarNotPermitted})
	case !found:
		return s.finish(ctx, item.ID, tesla.Outcome{State: climate.Rejected, Reason: climate.Restarted})
	}
	approved, cancel := context.WithTimeout(ctx, item.ExpiresAt.Sub(s.now()))
	defer cancel()
	outcome := s.tesla.Send(approved, vehicle.VIN, secrets.tesla, item.Command, tesla.Checks{
		Ready: func(ctx context.Context) (time.Time, climate.Reason) {
			mode, reason := s.tesla.ReadMode(ctx, vehicle.VIN, secrets.tesla)
			modeUntil := time.Now().Add(s.modeHolds)
			if reason != climate.NoReason {
				return time.Time{}, reason
			}
			if mode != item.Mode {
				return time.Time{}, climate.ModeChanged
			}
			reason = s.grants.check(ctx, secrets.grant)
			accessUntil := time.Now().Add(s.accessHolds)
			if modeUntil.Before(accessUntil) {
				return modeUntil, reason
			}
			return accessUntil, reason
		},
		LastLook: func(ctx context.Context) climate.Reason { return s.claim(ctx, item.ID) },
	})
	return s.finish(ctx, item.ID, outcome)
}

// claim marks a command as being sent, or returns the reason it may not be.
func (s *Server) claim(ctx context.Context, id string) climate.Reason {
	_, err := s.store.Claim(ctx, id)
	switch {
	case err == nil:
		return climate.NoReason
	case errors.Is(err, store.ErrOff):
		return climate.CommandsOff
	case errors.Is(err, store.ErrLate):
		return climate.TimeRanOut
	case errors.Is(err, store.ErrPasskey):
		return climate.PasskeyRemoved
	case !errors.Is(err, store.ErrConflict):
		s.log.Error("could not mark a command as being sent", "error", err)
	}
	return climate.SignerFault
}

// finish records an outcome. If the database is briefly busy it tries again, and Tidy keeps trying
// after that.
func (s *Server) finish(ctx context.Context, id string, outcome tesla.Outcome) (store.Command, error) {
	for attempt := 1; ; attempt++ {
		finished, err := s.store.Finish(ctx, id, outcome.State, outcome.Reason)
		if err == nil {
			return finished, nil
		}
		if errors.Is(err, store.ErrConflict) {
			return s.store.Read(ctx, id)
		}
		if attempt == 3 {
			s.sends.remember(id, outcome)
			return store.Command{}, err
		}
		time.Sleep(200 * time.Millisecond)
	}
}

// sends tracks the commands this process is sending, and outcomes it could not save yet.
type sends struct {
	mutex   sync.Mutex
	active  map[string]bool
	unsaved map[string]tesla.Outcome
}

func newSends() *sends {
	return &sends{active: map[string]bool{}, unsaved: map[string]tesla.Outcome{}}
}

func (s *sends) begin(id string) {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	s.active[id] = true
}

func (s *sends) end(id string) {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	delete(s.active, id)
}

func (s *sends) remember(id string, outcome tesla.Outcome) {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	s.unsaved[id] = outcome
}

func (s *sends) forget(id string) {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	delete(s.unsaved, id)
}

// waiting lists the commands whose outcome is not saved yet.
func (s *sends) waiting() []string {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	return slices.Collect(maps.Keys(s.unsaved))
}

// ended returns the outcome of a send that is over. If nothing is known about it, the car may have
// received the command.
func (s *sends) ended(id string) (outcome tesla.Outcome, over bool) {
	s.mutex.Lock()
	defer s.mutex.Unlock()
	if s.active[id] {
		return tesla.Outcome{}, false
	}
	if outcome, found := s.unsaved[id]; found {
		return outcome, true
	}
	return tesla.Outcome{State: climate.Unknown, Reason: climate.SignerFault}, true
}

// settleSends saves every outcome that could not be saved before, and settles any send that is over
// but still marked as being sent, so that a person can always clear the car. It never sends anything.
func (s *Server) settleSends(ctx context.Context) error {
	ids, err := s.store.Sending(ctx)
	if err != nil {
		return err
	}
	ids = append(ids, s.sends.waiting()...)
	slices.Sort(ids)
	for _, id := range slices.Compact(ids) {
		outcome, over := s.sends.ended(id)
		if !over {
			continue
		}
		if _, err := s.store.Finish(ctx, id, outcome.State, outcome.Reason); err != nil &&
			!errors.Is(err, store.ErrConflict) {
			return err
		}
		s.sends.forget(id)
	}
	return nil
}

func (s *Server) deny(writer http.ResponseWriter, request *http.Request) {
	id := request.PathValue("id")
	_, err := s.store.Deny(request.Context(), id)
	if err != nil && !errors.Is(err, store.ErrConflict) {
		s.fail(writer, err)
		return
	}
	if err == nil {
		s.held.take(id)
	}
	http.Redirect(writer, request, "/approve/"+id, http.StatusSeeOther)
}

func (s *Server) clear(writer http.ResponseWriter, request *http.Request) {
	item, err := s.store.Read(request.Context(), request.PathValue("id"))
	if err != nil {
		s.fail(writer, err)
		return
	}
	if !item.NeedsClearing() {
		s.fail(writer, store.ErrConflict)
		return
	}
	passkey, err := s.confirm(request, item, climate.Clear)
	if err == nil {
		err = s.store.Clear(request.Context(), item.ID, passkey)
	}
	if err != nil {
		s.fail(writer, err)
		return
	}
	writeJSON(writer, http.StatusOK, map[string]string{"state": "cleared"})
}
