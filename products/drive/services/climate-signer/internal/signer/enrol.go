package signer

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/store"
)

func (s *Server) enrolOptions(writer http.ResponseWriter, request *http.Request) {
	if !s.enrol.allow(s.now()) {
		writeError(writer, http.StatusTooManyRequests, "limit_reached")
		return
	}
	var body struct {
		Code string `json:"code"`
	}
	if decodeStrict(request.Body, &body) != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request")
		return
	}
	ctx := request.Context()
	userID, _, err := s.store.Enrolment(ctx, body.Code)
	if err != nil {
		s.fail(writer, err)
		return
	}
	owner, found := s.config.Owner(userID)
	if !found {
		s.fail(writer, errNotPermitted)
		return
	}
	someone, _, err := s.person(ctx, owner)
	if err != nil {
		s.fail(writer, err)
		return
	}
	options, session, err := s.webauthn.BeginRegistration(
		someone,
		webauthn.WithExclusions(webauthn.Credentials(someone.credentials).CredentialDescriptors()),
	)
	if err != nil {
		s.fail(writer, err)
		return
	}
	saved, err := json.Marshal(session)
	if err == nil {
		err = s.store.SaveEnrolment(ctx, body.Code, saved)
	}
	if err != nil {
		s.fail(writer, err)
		return
	}
	writeJSON(writer, http.StatusOK, options)
}

func (s *Server) enrolFinish(writer http.ResponseWriter, request *http.Request) {
	if !s.enrol.allow(s.now()) {
		writeError(writer, http.StatusTooManyRequests, "limit_reached")
		return
	}
	var body struct {
		Code       string          `json:"code"`
		Name       string          `json:"name"`
		Credential json.RawMessage `json:"credential"`
	}
	if decodeStrict(request.Body, &body) != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request")
		return
	}
	ctx := request.Context()
	userID, saved, err := s.store.Enrolment(ctx, body.Code)
	if err == nil && len(saved) == 0 {
		err = store.ErrNotFound
	}
	if err != nil {
		s.fail(writer, err)
		return
	}
	owner, found := s.config.Owner(userID)
	if !found {
		s.fail(writer, errNotPermitted)
		return
	}
	var session webauthn.SessionData
	if err := json.Unmarshal(saved, &session); err != nil {
		s.fail(writer, err)
		return
	}
	response, err := protocol.ParseCredentialCreationResponseBytes(body.Credential)
	if err != nil {
		s.fail(writer, errPasskey)
		return
	}
	credential, err := s.webauthn.CreateCredential(person{owner: owner}, session, response)
	if err != nil || !credential.Flags.UserVerified {
		s.fail(writer, errPasskey)
		return
	}
	record, err := json.Marshal(credential)
	if err != nil {
		s.fail(writer, err)
		return
	}
	name := cleanText(body.Name, 40)
	if name == "" {
		name = "Passkey"
	}
	err = s.store.AddPasskey(ctx, body.Code, store.Passkey{
		ID: passkeyID(credential.ID), UserID: userID, Name: name, Credential: record,
	})
	if errors.Is(err, store.ErrConflict) {
		err = store.ErrNotFound
	}
	if err != nil {
		s.fail(writer, err)
		return
	}
	writeJSON(writer, http.StatusOK, map[string]string{"state": "added"})
}
