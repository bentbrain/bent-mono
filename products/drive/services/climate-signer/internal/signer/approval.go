package signer

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/climate"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/store"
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
	secrets, found := s.held.take(item.ID)
	_, vehicle, err := s.vehicleFor(item)
	switch {
	case err != nil:
		return s.finish(ctx, item, climate.Rejected, climate.CarNotPermitted)
	case !found:
		return s.finish(ctx, item, climate.Rejected, climate.Restarted)
	}
	mode, reason := s.tesla.ReadMode(ctx, vehicle.VIN, secrets.tesla)
	if reason == climate.NoReason && mode != item.Mode {
		reason = climate.ModeChanged
	}
	if reason != climate.NoReason {
		return s.finish(ctx, item, climate.Rejected, reason)
	}

	claimed, err := s.store.Claim(ctx, item.ID)
	if errors.Is(err, store.ErrOff) {
		return s.finish(ctx, item, climate.Rejected, climate.CommandsOff)
	}
	if errors.Is(err, store.ErrConflict) {
		return s.store.Read(ctx, item.ID)
	}
	if err != nil {
		return store.Command{}, err
	}
	outcome := s.tesla.Send(ctx, vehicle.VIN, secrets.tesla, claimed.Command,
		func(ctx context.Context) climate.Reason {
			if reason := s.grants.check(ctx, secrets.grant); reason != climate.NoReason {
				return reason
			}
			reason, err := s.store.MayStillSend(ctx, claimed.ID)
			if err != nil {
				s.log.Info("stopped a command before sending", "reason", reason)
			}
			return reason
		})
	return s.finish(ctx, claimed, outcome.State, outcome.Reason)
}

// finish records an outcome. If the database is briefly busy it tries again, because losing the
// outcome would leave the car blocked.
func (s *Server) finish(
	ctx context.Context, item store.Command, state climate.State, reason climate.Reason,
) (store.Command, error) {
	for attempt := 1; ; attempt++ {
		finished, err := s.store.Finish(ctx, item.ID, state, reason)
		if err == nil {
			return finished, nil
		}
		if errors.Is(err, store.ErrConflict) {
			return s.store.Read(ctx, item.ID)
		}
		if attempt == 3 {
			return store.Command{}, err
		}
		time.Sleep(200 * time.Millisecond)
	}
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
