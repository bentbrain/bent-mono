package tesla

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"runtime/pprof"
	"strings"
	"sync/atomic"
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

func ready(context.Context) (time.Time, climate.Reason) {
	return time.Now().Add(time.Minute), climate.NoReason
}

var allowed = Checks{Ready: ready, LastLook: allow}

func newClient(t *testing.T, car *testkit.Car) *Client {
	t.Helper()
	key, err := ParseKey(testkit.CommandKey(t))
	if err != nil {
		t.Fatal(err)
	}
	return NewClient(car.URL, key, car.Roots)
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
	reply := func(change func(*universal.RoutableMessage)) func(*testkit.Settings) {
		return func(s *testkit.Settings) { s.OnReply = change }
	}
	busy := universal.MessageFault_E_MESSAGEFAULT_ERROR_BUSY
	notAllowed := universal.MessageFault_E_MESSAGEFAULT_ERROR_INSUFFICIENT_PRIVILEGES
	cases := map[string]struct {
		change func(*testkit.Settings)
		want   Outcome
		sent   int
	}{
		"accepted without encryption": {func(s *testkit.Settings) { s.Plain = true }, succeeded, 1},
		"refused without encryption": {func(s *testkit.Settings) {
			s.Plain, s.Fault = true, busy
		}, rejected(climate.RefusedByCar), 1},
		"not allowed": {fault(notAllowed), rejected(climate.RefusedByCar), 1},
		"fault for another message": {func(s *testkit.Settings) {
			s.Plain, s.Fault = true, notAllowed
			s.OnReply = func(m *universal.RoutableMessage) { m.RequestUuid = make([]byte, 16) }
		}, unknown(), 1},
		"fault for no message": {func(s *testkit.Settings) {
			s.Plain, s.Fault = true, notAllowed
			s.OnReply = func(m *universal.RoutableMessage) { m.RequestUuid = nil }
		}, unknown(), 1},
		"fault for another client": {func(s *testkit.Settings) {
			s.Plain, s.Fault = true, busy
			s.OnReply = func(m *universal.RoutableMessage) {
				m.ToDestination = &universal.Destination{SubDestination: &universal.Destination_RoutingAddress{
					RoutingAddress: make([]byte, 16),
				}}
			}
		}, unknown(), 1},
		"fault from another part of the car": {func(s *testkit.Settings) {
			s.Plain, s.Fault = true, notAllowed
			s.OnReply = func(m *universal.RoutableMessage) {
				m.FromDestination = &universal.Destination{SubDestination: &universal.Destination_Domain{
					Domain: universal.Domain_DOMAIN_VEHICLE_SECURITY,
				}}
			}
		}, unknown(), 1},
		"fault added to an encrypted answer": {reply(func(m *universal.RoutableMessage) {
			m.SignedMessageStatus = &universal.MessageStatus{SignedMessageFault: notAllowed}
		}), unknown(), 1},
		"changed encrypted answer": {reply(func(m *universal.RoutableMessage) {
			m.GetSignatureData().GetAES_GCM_ResponseData().Tag[0] ^= 1
		}), unknown(), 1},
		"encrypted answer with a short nonce": {reply(func(m *universal.RoutableMessage) {
			m.GetSignatureData().GetAES_GCM_ResponseData().Nonce = []byte{1}
		}), unknown(), 1},
		"answer says wait": {reply(func(m *universal.RoutableMessage) {
			m.SignedMessageStatus = &universal.MessageStatus{
				OperationStatus: universal.OperationStatus_E_OPERATIONSTATUS_WAIT,
			}
		}), unknown(), 1},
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
			// Answers that do not belong to the command are ignored until this ends.
			ctx, cancel := context.WithTimeout(t.Context(), climate.SendTime+2*time.Second)
			defer cancel()
			got := newClient(t, car).Send(ctx, testkit.VIN, NewToken("tesla-token"), warm(), allowed)
			if got != test.want {
				t.Errorf("got %+v, want %+v", got, test.want)
			}
			if car.Arrivals() != test.sent {
				t.Errorf("%d commands were sent, want %d", car.Arrivals(), test.sent)
			}
		})
	}
}

// The checks run in order, each as late as it can.
func TestChecksStopTheCommand(t *testing.T) {
	t.Parallel()
	for _, stopAt := range []string{"ready", "last look"} {
		var connects atomic.Int32
		car := testkit.NewCar(t)
		car.Set(func(s *testkit.Settings) { s.OnConnect = func(count int) { connects.Store(int32(count)) } })
		var ran []string
		check := func(name string) func(context.Context) climate.Reason {
			return func(context.Context) climate.Reason {
				ran = append(ran, name)
				if car.Handshakes() != 1 || connects.Load() != 2 {
					t.Errorf("%s ran before the connection for the command was open", name)
				}
				if name == stopAt {
					return climate.CommandsOff
				}
				return climate.NoReason
			}
		}
		got := newClient(t, car).Send(t.Context(), testkit.VIN, NewToken("tesla-token"), warm(),
			Checks{
				Ready: func(ctx context.Context) (time.Time, climate.Reason) {
					return time.Now().Add(time.Minute), check("ready")(ctx)
				},
				LastLook: check("last look"),
			})
		if got != rejected(climate.CommandsOff) || car.Arrivals() != 0 || ran[len(ran)-1] != stopAt {
			t.Errorf("%s: got %+v with %d sent after %v", stopAt, got, car.Arrivals(), ran)
		}
	}
}

func TestNothingIsSentAfterTheDeadline(t *testing.T) {
	t.Parallel()
	for name, slow := range map[string]func(*testkit.Settings, func()){
		"connecting":        func(s *testkit.Settings, wait func()) { s.OnConnect = func(int) { wait() } },
		"opening a session": func(s *testkit.Settings, wait func()) { s.OnHandshake = wait },
	} {
		car := testkit.NewCar(t)
		ctx, cancel := context.WithTimeout(t.Context(), 300*time.Millisecond)
		defer cancel()
		car.Set(func(s *testkit.Settings) { slow(s, func() { <-ctx.Done() }) })
		got := newClient(t, car).Send(ctx, testkit.VIN, NewToken("tesla-token"), warm(), allowed)
		if got != rejected(climate.TimeRanOut) || car.Arrivals() != 0 {
			t.Errorf("%s: got %+v with %d sent", name, got, car.Arrivals())
		}
	}
}

// The last look and the time that is left bound how old a permission can be when the command leaves.
func TestALateCommandDoesNotLeave(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		left time.Duration
		look time.Duration
	}{
		"slow last look":          {time.Minute, 200 * time.Millisecond},
		"approval is running out": {climate.SendTime + 500*time.Millisecond, 600 * time.Millisecond},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			car := testkit.NewCar(t)
			ctx, cancel := context.WithTimeout(t.Context(), test.left)
			defer cancel()
			looked := false
			got := newClient(t, car).Send(ctx, testkit.VIN, NewToken("tesla-token"), warm(), Checks{
				Ready: func(context.Context) (time.Time, climate.Reason) {
					if name == "slow last look" {
						return time.Now().Add(100 * time.Millisecond), climate.NoReason
					}
					return ready(ctx)
				},
				LastLook: func(context.Context) climate.Reason {
					looked = true
					time.Sleep(test.look)
					return climate.NoReason
				},
			})
			if got != rejected(climate.TimeRanOut) || !looked || car.Arrivals() != 0 {
				t.Fatalf("got %+v, looked %t, %d sent", got, looked, car.Arrivals())
			}
		})
	}
}

// The connection refuses the command by itself once its time has passed.
func TestTheConnectionClosesForWritingInTime(t *testing.T) {
	t.Parallel()
	car := testkit.NewCar(t)
	client := newClient(t, car)
	for _, test := range []struct {
		latest time.Duration
		status int
	}{{time.Minute, http.StatusOK}, {-time.Millisecond, 0}} {
		opened, err := client.connect(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if err := new(link).arm(opened, time.Now().Add(test.latest), func() {}); err != nil {
			t.Fatal(err)
		}
		status, _, _ := client.request(
			t.Context(), opened.http, http.MethodGet, vehiclePath(testkit.VIN, "vehicle_data"), NewToken("tesla-token"), nil,
		)
		opened.close()
		if status != test.status || car.Reads() != 1 {
			t.Errorf("with %s left: status %d after %d reads", test.latest, status, car.Reads())
		}
	}
}

// The library's listener holds the car's connection and token. This test does not run in parallel,
// so that it sees only its own listeners.
func TestAnEndedSendLeavesNothingBehind(t *testing.T) {
	car := testkit.NewCar(t)
	client := newClient(t, car)
	for attempt := range 200 {
		ctx, cancel := context.WithTimeout(t.Context(), time.Duration(attempt)*time.Microsecond)
		client.Send(ctx, testkit.VIN, NewToken("tesla-token"), warm(), allowed)
		cancel()
	}
	var stacks bytes.Buffer
	if err := pprof.Lookup("goroutine").WriteTo(&stacks, 2); err != nil {
		t.Fatal(err)
	}
	if count := strings.Count(stacks.String(), "dispatcher.(*Dispatcher).listen("); count != 0 {
		t.Fatalf("%d listeners are still running", count)
	}
	if car.Arrivals() != 0 {
		t.Fatalf("%d commands were sent", car.Arrivals())
	}
}

func TestOnlyHTTPSToATrustedServer(t *testing.T) {
	t.Parallel()
	car := testkit.NewCar(t)
	key, err := ParseKey(testkit.CommandKey(t))
	if err != nil {
		t.Fatal(err)
	}
	for name, client := range map[string]*Client{
		"unknown certificate": NewClient(car.URL, key, nil),
		"plain http":          NewClient(strings.Replace(car.URL, "https", "http", 1), key, car.Roots),
	} {
		if _, reason := client.ReadMode(t.Context(), testkit.VIN, NewToken("tesla-token")); reason != climate.TeslaUnavailable {
			t.Errorf("%s: %q", name, reason)
		}
	}
	if car.Reads() != 0 {
		t.Error("a request was sent")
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
		if got := client.Send(t.Context(), testkit.VIN, NewToken("tesla-token"), command, allowed); got.State != climate.Rejected {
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
		connection, err := client.connect(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer connection.close()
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
		if err := link.arm(connection, time.Now().Add(time.Minute), cancel); err != nil {
			t.Fatal(err)
		}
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
	connection, err := link.client.connect(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer connection.close()
	if err := link.arm(connection, time.Now().Add(time.Minute), func() {}); err != nil {
		t.Fatal(err)
	}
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
	got := newClient(t, car).Send(t.Context(), testkit.VIN, NewToken("tesla-token"), warm(), allowed)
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
