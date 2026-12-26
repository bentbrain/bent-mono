package tesla

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"testing"
	"time"

	universal "github.com/teslamotors/vehicle-command/pkg/protocol/protobuf/universalmessage"
	"github.com/teslamotors/vehicle-command/pkg/vehicle"
	"google.golang.org/protobuf/proto"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/climate"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/testkit"
)

func warm() climate.Command {
	return climate.Command{Action: climate.SetCabinTemperature, TenthsC: 215}
}

func petMode() climate.Command { return climate.Command{Action: climate.TurnOnPetMode} }

func allow(context.Context) climate.Reason { return climate.NoReason }

func newClient(t *testing.T, car *testkit.Car) *Client {
	t.Helper()
	key, err := ParseKey(testkit.CommandKey(t))
	if err != nil {
		t.Fatal(err)
	}
	return NewClient(car.URL, key)
}

func TestSendReportsOnlyWhatIsCertain(t *testing.T) {
	t.Parallel()
	succeeded := Outcome{climate.Succeeded, climate.NoReason}
	fault := func(code universal.MessageFault_E) func(*testkit.Settings) {
		return func(s *testkit.Settings) { s.Fault = code }
	}
	status := func(code int) func(*testkit.Settings) {
		return func(s *testkit.Settings) { s.CommandStatus = code }
	}
	handshake := func(code int) func(*testkit.Settings) {
		return func(s *testkit.Settings) { s.HandshakeStatus = code }
	}
	cases := map[string]struct {
		change func(*testkit.Settings)
		want   Outcome
		sent   int
	}{
		"accepted":             {func(*testkit.Settings) {}, succeeded, 1},
		"refused by the car":   {func(s *testkit.Settings) { s.Refuse = true }, rejected(climate.RefusedByCar), 1},
		"no payload":           {func(s *testkit.Settings) { s.EmptyReply = true }, unknown(), 1},
		"no status":            {func(s *testkit.Settings) { s.BareReply = true }, unknown(), 1},
		"connection lost":      {func(s *testkit.Settings) { s.Drop = true }, unknown(), 1},
		"redirect":             {func(s *testkit.Settings) { s.Redirect = "/elsewhere" }, unknown(), 1},
		"status 401":           {status(401), rejected(climate.TeslaSignInNeeded), 1},
		"status 403":           {status(403), rejected(climate.TeslaSignInNeeded), 1},
		"status 408":           {status(408), unknown(), 1},
		"status 422":           {status(422), rejected(climate.RefusedByTesla), 1},
		"status 429":           {status(429), rejected(climate.TeslaBusy), 1},
		"status 500":           {status(500), unknown(), 1},
		"status 503":           {status(503), unknown(), 1},
		"busy":                 {fault(universal.MessageFault_E_MESSAGEFAULT_ERROR_BUSY), rejected(climate.RefusedByCar), 1},
		"car timeout":          {fault(universal.MessageFault_E_MESSAGEFAULT_ERROR_TIMEOUT), unknown(), 1},
		"internal error":       {fault(universal.MessageFault_E_MESSAGEFAULT_ERROR_INTERNAL), unknown(), 1},
		"long response":        {fault(universal.MessageFault_E_MESSAGEFAULT_ERROR_RESPONSE_MTU_EXCEEDED), unknown(), 1},
		"counter error":        {fault(universal.MessageFault_E_MESSAGEFAULT_ERROR_INVALID_TOKEN_OR_COUNTER), rejected(climate.RefusedByCar), 1},
		"new kind of error":    {fault(universal.MessageFault_E(999)), unknown(), 1},
		"key removed":          {fault(universal.MessageFault_E_MESSAGEFAULT_ERROR_UNKNOWN_KEY_ID), rejected(climate.KeyNotPaired), 1},
		"key not paired":       {func(s *testkit.Settings) { s.KeyNotPaired = true }, rejected(climate.KeyNotPaired), 0},
		"car offline":          {handshake(408), rejected(climate.CarUnavailable), 0},
		"sign-in ended":        {handshake(401), rejected(climate.TeslaSignInNeeded), 0},
		"Tesla is unavailable": {handshake(502), rejected(climate.TeslaUnavailable), 0},
	}
	for name, test := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			car := testkit.NewCar(t)
			car.Set(test.change)
			got := newClient(t, car).Send(t.Context(), testkit.VIN, NewToken("tesla-token"), warm(), allow)
			if got != test.want {
				t.Errorf("got %+v, want %+v", got, test.want)
			}
			if car.Arrivals() != test.sent {
				t.Errorf("%d commands were sent, want %d", car.Arrivals(), test.sent)
			}
		})
	}
}

func TestLastLookStopsTheCommand(t *testing.T) {
	t.Parallel()
	car := testkit.NewCar(t)
	got := newClient(t, car).Send(t.Context(), testkit.VIN, NewToken("tesla-token"), warm(),
		func(context.Context) climate.Reason {
			if car.Handshakes() != 1 {
				t.Error("the last look ran before the car session was open")
			}
			return climate.CommandsOff
		})
	if got != rejected(climate.CommandsOff) || car.Arrivals() != 0 {
		t.Fatalf("got %+v with %d sent", got, car.Arrivals())
	}
}

func TestUnsupportedCommandsAreNotSent(t *testing.T) {
	t.Parallel()
	car := testkit.NewCar(t)
	client := newClient(t, car)
	for _, command := range []climate.Command{
		{}, {Action: "unlock"}, {Action: climate.SetCabinTemperature, TenthsC: 285},
		{Action: climate.TurnOnPetMode, TenthsC: 200},
	} {
		if got := client.Send(t.Context(), testkit.VIN, NewToken("tesla-token"), command, allow); got.State != climate.Rejected {
			t.Errorf("%+v: %+v", command, got)
		}
	}
	if car.Handshakes()+car.Arrivals() != 0 {
		t.Error("the signer contacted the car")
	}
}

// The payload matches what Tesla's own helpers send.
func TestActionsMatchTheLibrary(t *testing.T) {
	t.Parallel()
	for _, test := range []struct {
		command climate.Command
		library func(context.Context, *vehicle.Vehicle) error
	}{
		{warm(), func(ctx context.Context, car *vehicle.Vehicle) error { return car.ChangeClimateTemp(ctx, 21.5, 21.5) }},
		{petMode(), func(ctx context.Context, car *vehicle.Vehicle) error {
			return car.SetClimateKeeperMode(ctx, vehicle.ClimateKeeperModeDog, false)
		}},
	} {
		car := testkit.NewCar(t)
		client := newClient(t, car)
		payload, err := encodeAction(test.command)
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
		defer cancel()
		link := &link{
			client: client, vin: testkit.VIN, token: NewToken("tesla-token"), payload: payload,
			lastLook: allow, inbox: make(chan []byte, 5),
		}
		connected, err := vehicle.NewVehicle(link, client.key.private, nil)
		if err != nil {
			t.Fatal(err)
		}
		if err := connected.Connect(ctx); err != nil {
			t.Fatal(err)
		}
		defer connected.Disconnect()
		if err := connected.StartSession(ctx, []universal.Domain{universal.Domain_DOMAIN_INFOTAINMENT}); err != nil {
			t.Fatal(err)
		}
		link.arm(cancel)
		if err := test.library(ctx, connected); err != nil {
			t.Fatalf("%s: the library's command was not passed on: %v", test.command.Action, err)
		}
		// The library can no longer send anything else through the same link.
		if err := connected.Ping(ctx); err == nil {
			t.Error("a second command was passed on")
		}
		if car.Arrivals() != 1 {
			t.Errorf("%d commands were sent", car.Arrivals())
		}
	}
}

func TestLinkRefusesOtherMessages(t *testing.T) {
	t.Parallel()
	car := testkit.NewCar(t)
	payload, err := encodeAction(warm())
	if err != nil {
		t.Fatal(err)
	}
	link := &link{
		client: newClient(t, car), vin: testkit.VIN, token: NewToken("tesla-token"), payload: payload,
		lastLook: allow, inbox: make(chan []byte, 5),
	}
	link.arm(func() {})
	unsigned, err := proto.Marshal(&universal.RoutableMessage{
		ToDestination: &universal.Destination{SubDestination: &universal.Destination_Domain{
			Domain: universal.Domain_DOMAIN_INFOTAINMENT,
		}},
		Payload: &universal.RoutableMessage_ProtobufMessageAsBytes{ProtobufMessageAsBytes: payload},
	})
	if err != nil {
		t.Fatal(err)
	}
	for name, message := range map[string][]byte{"unsigned": unsigned, "garbage": []byte("garbage"), "empty": nil} {
		if link.Send(t.Context(), message) == nil {
			t.Errorf("%s was passed on", name)
		}
	}
	if car.Arrivals()+car.Handshakes() != 0 {
		t.Error("something was sent")
	}
}

func TestRequestsStayOnTheConfiguredHost(t *testing.T) {
	t.Parallel()
	elsewhere := testkit.NewCar(t)
	car := testkit.NewCar(t)
	car.Set(func(s *testkit.Settings) {
		s.Redirect = elsewhere.URL + "/api/1/vehicles/" + testkit.VIN + "/signed_command"
	})
	got := newClient(t, car).Send(t.Context(), testkit.VIN, NewToken("tesla-token"), warm(), allow)
	if got != unknown() || elsewhere.Arrivals() != 0 {
		t.Fatalf("got %+v, %d reached the other host", got, elsewhere.Arrivals())
	}
}

func TestSecretsAreHiddenWhenPrinted(t *testing.T) {
	t.Parallel()
	token := NewToken("tesla-token")
	key, err := ParseKey(testkit.CommandKey(t))
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	log := slog.New(slog.NewTextHandler(&out, nil))
	log.Info("test", "token", token, "key", key)
	encoded, err := json.Marshal(map[string]any{"token": token})
	if err != nil {
		t.Fatal(err)
	}
	fmt.Fprintf(&out, "%v %+v %#v %s %q %x %s %#v", token, token, token, token, token, token, encoded, key)
	if strings.Contains(out.String(), "tesla-token") || strings.Contains(out.String(), "746573") ||
		strings.Contains(out.String(), "PRIVATE") || !strings.Contains(out.String(), hidden) {
		t.Fatal(out.String())
	}
}

func TestParseKeyNeedsP256(t *testing.T) {
	t.Parallel()
	for _, text := range []string{"", "not a key", http.MethodGet} {
		if _, err := ParseKey([]byte(text)); err == nil {
			t.Errorf("%q was accepted", text)
		}
	}
}
