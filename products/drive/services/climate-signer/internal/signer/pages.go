package signer

import (
	"bytes"
	"embed"
	"encoding/json"
	"errors"
	"html/template"
	"net/http"
	"path"
	"time"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/climate"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/store"
)

//go:embed assets
var assets embed.FS

var pages = template.Must(template.ParseFS(assets, "assets/page.tmpl"))

type fact struct{ Label, Value, Note string }

// page is the content of every signer page.
type page struct {
	Title   string
	Lead    string
	Facts   []fact
	Expires string
	// SecondsLeft is rounded up, so the page never reloads before the request expires.
	SecondsLeft int
	Warnings    []string
	Notes       []string
	// Refresh reloads the page while the car is being contacted.
	Refresh bool

	// Confirm shows a passkey button. Its address receives the passkey response.
	Confirm        string
	ConfirmText    string
	ConfirmOptions string
	Busy           string
	Deny           string
	LinkText       string
	Link           string
	Enrol          bool
}

func (s *Server) render(writer http.ResponseWriter, status int, content page) {
	var body bytes.Buffer
	if err := pages.ExecuteTemplate(&body, "page.tmpl", content); err != nil {
		s.log.Error("could not render a page", "error", err)
		http.Error(writer, "This page is unavailable.", http.StatusInternalServerError)
		return
	}
	writer.Header().Set("Content-Type", "text/html; charset=utf-8")
	writer.WriteHeader(status)
	_, _ = body.WriteTo(writer)
}

func (s *Server) messagePage(writer http.ResponseWriter, status int, title, lead string) {
	s.render(writer, status, page{Title: title, Lead: lead})
}

func (s *Server) asset(writer http.ResponseWriter, request *http.Request) {
	types := map[string]string{
		"signer.css": "text/css; charset=utf-8",
		"signer.js":  "text/javascript; charset=utf-8",
	}
	name := request.PathValue("name")
	if types[name] == "" {
		http.NotFound(writer, request)
		return
	}
	content, err := assets.ReadFile(path.Join("assets", name))
	if err != nil {
		http.NotFound(writer, request)
		return
	}
	writer.Header().Set("Content-Type", types[name])
	_, _ = writer.Write(content)
}

func changeText(command climate.Command) string {
	if command.Action == climate.SetCabinTemperature {
		return "Set the cabin temperature to " + celsiusText(command)
	}
	return "Turn on Pet Mode"
}

const (
	petModeNote = "To turn Pet Mode off, use the Tesla app or the car's screen. Drive cannot turn it off."
	checkNote   = "Check the Tesla app before you leave a pet in the car. An accepted command does not prove the cabin is at a safe temperature."
)

func modeName(mode climate.Mode) string {
	if mode == climate.ModeCamp {
		return "Camp Mode"
	}
	return "Keep Climate On"
}

// load finds a command and its car for a page, or renders why it cannot.
func (s *Server) load(
	writer http.ResponseWriter, request *http.Request,
) (item store.Command, owner Owner, vehicle Vehicle, ok bool) {
	item, err := s.store.Read(request.Context(), request.PathValue("id"))
	if err == nil {
		owner, vehicle, err = s.vehicleFor(item)
	}
	switch {
	case err == nil:
		return item, owner, vehicle, true
	case errors.Is(err, store.ErrNotFound):
		s.messagePage(writer, http.StatusNotFound, "Request not found", "Ask your app for a new link.")
	case errors.Is(err, errNotPermitted):
		s.messagePage(writer, http.StatusForbidden, "This car is no longer set up",
			"The signer's owner list no longer includes this person and car.")
	default:
		s.log.Error("could not load a command", "error", err)
		s.messagePage(writer, http.StatusInternalServerError, "This page is unavailable", "Try again in a moment.")
	}
	return store.Command{}, Owner{}, Vehicle{}, false
}

func commandFacts(item store.Command, owner Owner, vehicle Vehicle) []fact {
	return []fact{
		{Label: "Car", Value: vehicle.Name},
		{Label: "Change", Value: changeText(item.Command)},
		{Label: "Requested by", Value: item.ClientName, Note: "The app chose this name."},
		{Label: "Drive member", Value: owner.Name},
	}
}

func (s *Server) approvalPage(writer http.ResponseWriter, request *http.Request) {
	item, owner, vehicle, ok := s.load(writer, request)
	if !ok {
		return
	}
	content := page{Facts: commandFacts(item, owner, vehicle)}
	if item.State != climate.Pending {
		content.describeResult(item)
		s.render(writer, http.StatusOK, content)
		return
	}
	content.Title = "Approve this change?"
	content.Lead = "Approve it only if you asked for it. The signer sends it to the car once."
	content.Expires = item.ExpiresAt.UTC().Format(time.RFC3339)
	content.SecondsLeft = int(item.ExpiresAt.Sub(s.now())/time.Second) + 1
	content.Deny = "/approve/" + item.ID + "/deny"
	if replaced := item.Command.Replaces(item.Mode); replaced != climate.ModeOff {
		content.Warnings = append(content.Warnings, modeName(replaced)+" is on now. Pet Mode will replace it.")
	}
	if item.Command.Action == climate.TurnOnPetMode {
		content.Notes = []string{petModeNote, checkNote}
	} else {
		content.Notes = []string{
			"This changes the temperature setting for the driver and passenger. It does not turn the climate system on.",
		}
	}
	if err := s.offerPasskey(request, &content, item, owner, vehicle, climate.Approve); err != nil {
		s.fail(writer, err)
		return
	}
	content.Confirm, content.ConfirmText = "/approve/"+item.ID, "Approve with passkey"
	content.Busy = "Approved. Contacting the car. This can take up to a minute."
	s.render(writer, http.StatusOK, content)
}

func (s *Server) offerPasskey(
	request *http.Request, content *page, item store.Command, owner Owner, vehicle Vehicle,
	purpose climate.Purpose,
) error {
	someone, passkeys, err := s.person(request.Context(), owner)
	if err != nil {
		return err
	}
	if len(passkeys) == 0 {
		content.Warnings = append(content.Warnings,
			"No passkey is set up for "+owner.Name+". Ask the person who runs this signer for an enrolment code.")
		return nil
	}
	options, _, err := s.ceremony(someone, item.Record(vehicle.VIN), purpose)
	if err != nil {
		return err
	}
	text, err := json.Marshal(options.Response)
	content.ConfirmOptions = string(text)
	return err
}

func (s *Server) clearPage(writer http.ResponseWriter, request *http.Request) {
	item, owner, vehicle, ok := s.load(writer, request)
	if !ok {
		return
	}
	content := page{Facts: commandFacts(item, owner, vehicle)}
	if !item.NeedsClearing() {
		content.Title = "Nothing to clear"
		content.Lead = "This request is not blocking the car."
		s.render(writer, http.StatusOK, content)
		return
	}
	content.Title = "Have you checked the car?"
	content.Lead = "The car may have received this change. Look at the climate settings in the Tesla app, then confirm here. New requests for this car stay blocked until you do."
	if err := s.offerPasskey(request, &content, item, owner, vehicle, climate.Clear); err != nil {
		s.fail(writer, err)
		return
	}
	content.Confirm, content.ConfirmText = "/clear/"+item.ID, "I checked the car"
	content.Busy = "Saving."
	s.render(writer, http.StatusOK, content)
}

func (s *Server) enrolPage(writer http.ResponseWriter, _ *http.Request) {
	s.render(writer, http.StatusOK, page{
		Title: "Add a passkey", Enrol: true,
		Lead: "Enter the one-time code from the signer. This passkey will be able to approve climate changes for your car.",
	})
}

// describeResult explains a request that is not waiting for approval.
func (p *page) describeResult(item store.Command) {
	switch item.State {
	case climate.Checking, climate.Approved, climate.Sending:
		p.Title, p.Lead, p.Refresh = "Contacting the car", "This page updates by itself.", true
	case climate.Succeeded:
		p.Title = "The car accepted the change"
		if item.Command.Action == climate.TurnOnPetMode {
			p.Lead = "Open the Tesla app now and check that Pet Mode is on."
			p.Notes = []string{checkNote, petModeNote}
		} else {
			p.Lead = "The new temperature setting is saved. The cabin may take time to reach it, and only does so while the climate system is on."
		}
	case climate.Denied:
		p.Title, p.Lead = "Denied", "Nothing was sent to the car."
	case climate.Expired:
		p.Title = "This request expired"
		p.Lead = "Nothing was sent to the car. Ask your app to make a new request."
	case climate.Unknown:
		p.Title = "The result is unknown"
		p.Lead = "The signer may have sent the change and has no clear answer. The car may have changed. Check it in the Tesla app."
		if item.NeedsClearing() {
			p.Notes = []string{"New requests for this car are blocked until you confirm that you checked it."}
			p.Link, p.LinkText = "/clear/"+item.ID, "I have checked the car"
		}
	default:
		p.Title = "The change was not made"
		p.Lead = reasonText(item.Reason)
	}
}

func reasonText(reason climate.Reason) string {
	texts := map[climate.Reason]string{
		climate.CommandsOff:       "Commands were switched off. Nothing was sent to the car.",
		climate.Restarted:         "The signer restarted before this was sent. Ask your app to make a new request.",
		climate.TimeRanOut:        "The request ran out of time before it was sent. Ask your app to make a new one.",
		climate.ModeNotKnown:      "The car did not report its current climate mode, so nothing was sent.",
		climate.ModeChanged:       "The car's climate mode changed after this request was made. Nothing was sent. Ask your app to make a new request.",
		climate.PetModeActive:     "Pet Mode is on. Turn it off in the Tesla app before changing the temperature.",
		climate.PetModeAlreadyOn:  "Pet Mode is already on.",
		climate.CampModeActive:    "Camp Mode is on. Turn it off in the Tesla app before changing the temperature.",
		climate.CarUnavailable:    "The car is asleep or offline. Open the Tesla app to wake it, then ask your app again.",
		climate.TeslaSignInNeeded: "Tesla did not accept the sign-in. Reconnect Drive in your app.",
		climate.TeslaBusy:         "Tesla is limiting requests. Try again later.",
		climate.TeslaUnavailable:  "Tesla did not answer. Nothing was sent to the car.",
		climate.KeyNotPaired:      "This signer's key is not paired with the car.",
		climate.AccessEnded:       "The app's access to Drive has ended. Nothing was sent to the car.",
		climate.AccessUnconfirmed: "Drive could not confirm that the app still has access. Nothing was sent to the car.",
		climate.PasskeyRemoved:    "The passkey was removed. Nothing was sent to the car.",
		climate.CarNotPermitted:   "This car is no longer set up in the signer. Nothing was sent to it.",
		climate.RefusedByCar:      "The car refused the change. Open the Tesla app to see its state.",
		climate.RefusedByTesla:    "Tesla refused the change before it reached the car.",
	}
	if text, found := texts[reason]; found {
		return text
	}
	return "The signer had a problem and sent nothing to the car."
}
