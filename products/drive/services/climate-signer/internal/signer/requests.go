package signer

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/climate"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/store"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/tesla"
)

const (
	// A token must outlast the approval time and the send that follows it.
	minTokenLife = store.ApprovalTime + time.Minute
	historySize  = 50
)

var (
	errNotPermitted = errors.New("this person may not use commands on this car")
	tokenPattern    = regexp.MustCompile(`^[\x21-\x7e]+$`)
	itoa            = strconv.Itoa
)

type createBody struct {
	UserID              string `json:"userId"`
	ConnectionID        string `json:"connectionId"`
	ClientID            string `json:"clientId"`
	ClientName          string `json:"clientName"`
	GrantID             string `json:"grantId"`
	GrantToken          string `json:"grantToken"`
	RequestID           string `json:"requestId"`
	VIN                 string `json:"vin"`
	Action              string `json:"action"`
	TemperatureTenthsC  int    `json:"temperatureTenthsC"`
	TeslaToken          string `json:"teslaToken"`
	TeslaTokenExpiresAt int64  `json:"teslaTokenExpiresAt"`
}

func (b createBody) valid() bool {
	for _, id := range []string{b.UserID, b.ConnectionID, b.ClientID, b.GrantID, b.RequestID} {
		if !idPattern.MatchString(id) {
			return false
		}
	}
	return vinPattern.MatchString(b.VIN) && tokenPattern.MatchString(b.GrantToken) &&
		tokenPattern.MatchString(b.TeslaToken)
}

// givesAway reports whether an app's name holds a full VIN or a token. The name is stored and shown.
func (s *Server) givesAway(name string, body createBody) bool {
	secrets := []string{body.TeslaToken, body.GrantToken}
	for _, owner := range s.config.Owners {
		for _, vehicle := range owner.Vehicles {
			secrets = append(secrets, vehicle.VIN)
		}
	}
	name = strings.ToLower(name)
	return slices.ContainsFunc(secrets, func(secret string) bool {
		secret = strings.ToLower(secret)
		return strings.Contains(name, secret) || (len(name) >= 12 && strings.Contains(secret, name))
	})
}

// view is what Drive learns about a command.
type view struct {
	Reference          string         `json:"reference"`
	Action             climate.Action `json:"action"`
	TemperatureTenthsC int            `json:"temperatureTenthsC,omitempty"`
	Vehicle            string         `json:"vehicle"`
	App                string         `json:"app"`
	State              climate.State  `json:"state"`
	Reason             climate.Reason `json:"reason,omitempty"`
	CreatedAt          time.Time      `json:"createdAt"`
	ExpiresAt          time.Time      `json:"expiresAt"`
	UpdatedAt          time.Time      `json:"updatedAt"`
	ApprovalURL        string         `json:"approvalUrl,omitempty"`
	ClearURL           string         `json:"clearUrl,omitempty"`
}

func (s *Server) view(item store.Command) view {
	name := "Removed car"
	if _, vehicle, err := s.vehicleFor(item); err == nil {
		name = vehicle.Name
	}
	shown := view{
		Reference: item.ID, Action: item.Command.Action, TemperatureTenthsC: item.Command.TenthsC,
		Vehicle: name, App: item.ClientName, State: item.State, Reason: item.Reason,
		CreatedAt: item.CreatedAt.UTC(), ExpiresAt: item.ExpiresAt.UTC(), UpdatedAt: item.UpdatedAt.UTC(),
	}
	if item.State == climate.Pending {
		shown.ApprovalURL = s.config.PublicOrigin + "/approve/" + item.ID
	}
	if item.NeedsClearing() {
		shown.ClearURL = s.config.PublicOrigin + "/clear/" + item.ID
	}
	return shown
}

func (s *Server) createRequest(writer http.ResponseWriter, request *http.Request, text []byte) {
	var body createBody
	if decodeStrict(bytes.NewReader(text), &body) != nil || !body.valid() {
		writeError(writer, http.StatusBadRequest, "invalid_request")
		return
	}
	command := climate.Command{Action: climate.Action(body.Action), TenthsC: body.TemperatureTenthsC}
	if !command.Valid() {
		writeError(writer, http.StatusBadRequest, "invalid_command")
		return
	}
	owner, found := s.config.Owner(body.UserID)
	vehicle, permitted := owner.vehicle(body.VIN)
	if !found || !permitted {
		s.fail(writer, errNotPermitted)
		return
	}
	tokenExpiry := time.Unix(body.TeslaTokenExpiresAt, 0)
	if tokenExpiry.Before(s.now().Add(minTokenLife)) {
		writeError(writer, http.StatusBadRequest, "tesla_token_too_old")
		return
	}
	name := cleanText(body.ClientName, 60)
	if name == "" {
		name = "Unnamed app"
	}
	if s.givesAway(name, body) {
		writeError(writer, http.StatusBadRequest, "invalid_request")
		return
	}
	ctx := request.Context()
	item, repeated, err := s.store.Begin(ctx, store.Origin{
		UserID: body.UserID, ConnectionID: body.ConnectionID, ClientID: body.ClientID,
		ClientName: name, GrantID: body.GrantID, RequestID: body.RequestID,
	}, vehicle.VIN, command)
	if err != nil {
		s.fail(writer, err)
		return
	}
	if !repeated {
		// Finish the check even if Drive hangs up, so the command never stays half made.
		item, err = s.check(context.WithoutCancel(ctx), item, vehicle, tokens{
			tesla: tesla.NewToken(body.TeslaToken), grant: body.GrantToken,
		})
		if err != nil {
			s.fail(writer, err)
			return
		}
	}
	writeJSON(writer, http.StatusOK, map[string]view{"request": s.view(item)})
}

// check reads the car's mode and either offers the command for approval or rejects it.
func (s *Server) check(
	ctx context.Context, item store.Command, vehicle Vehicle, secrets tokens,
) (store.Command, error) {
	mode, reason := s.tesla.ReadMode(ctx, vehicle.VIN, secrets.tesla)
	if reason == climate.NoReason {
		reason = item.Command.Refusal(mode)
	}
	if reason != climate.NoReason {
		finished, err := s.store.Finish(ctx, item.ID, climate.Rejected, reason)
		if errors.Is(err, store.ErrConflict) {
			return s.store.Read(ctx, item.ID)
		}
		return finished, err
	}
	offered, err := s.store.Offer(ctx, item.ID, mode)
	if err == nil && offered.State == climate.Pending {
		s.held.keep(offered.ID, secrets)
	}
	return offered, err
}

func (s *Server) requestStatus(writer http.ResponseWriter, request *http.Request, text []byte) {
	var body struct {
		UserID       string `json:"userId"`
		ConnectionID string `json:"connectionId"`
		ClientID     string `json:"clientId"`
		GrantID      string `json:"grantId"`
		Reference    string `json:"reference"`
	}
	if decodeStrict(bytes.NewReader(text), &body) != nil {
		writeError(writer, http.StatusBadRequest, "invalid_request")
		return
	}
	item, err := s.store.Read(request.Context(), body.Reference)
	if err == nil && !s.store.CameFrom(item, store.Origin{
		UserID: body.UserID, ConnectionID: body.ConnectionID, ClientID: body.ClientID, GrantID: body.GrantID,
	}) {
		err = store.ErrNotFound
	}
	if err != nil {
		s.fail(writer, err)
		return
	}
	writeJSON(writer, http.StatusOK, map[string]view{"request": s.view(item)})
}

type userBody struct {
	UserID string `json:"userId"`
}

func (s *Server) history(writer http.ResponseWriter, request *http.Request, text []byte) {
	var body userBody
	if decodeStrict(bytes.NewReader(text), &body) != nil || !idPattern.MatchString(body.UserID) {
		writeError(writer, http.StatusBadRequest, "invalid_request")
		return
	}
	items, err := s.store.History(request.Context(), body.UserID, historySize)
	if err != nil {
		s.fail(writer, err)
		return
	}
	shown := make([]view, 0, len(items))
	for _, item := range items {
		shown = append(shown, s.view(item))
	}
	writeJSON(writer, http.StatusOK, map[string][]view{"requests": shown})
}

// eligibility tells Drive whether to offer commands to a person.
func (s *Server) eligibility(writer http.ResponseWriter, request *http.Request, text []byte) {
	var body userBody
	if decodeStrict(bytes.NewReader(text), &body) != nil || !idPattern.MatchString(body.UserID) {
		writeError(writer, http.StatusBadRequest, "invalid_request")
		return
	}
	_, permitted := s.config.Owner(body.UserID)
	passkeys, err := s.store.Passkeys(request.Context(), body.UserID)
	if err != nil {
		s.fail(writer, err)
		return
	}
	state, err := s.store.ReadSwitch(request.Context())
	if err != nil {
		s.log.Error("could not read the command switch", "error", err)
	}
	writeJSON(writer, http.StatusOK, map[string]bool{
		"permitted": permitted, "hasPasskey": len(passkeys) > 0, "commandsOn": state.On,
	})
}
