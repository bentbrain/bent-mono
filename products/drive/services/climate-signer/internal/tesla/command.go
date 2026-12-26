package tesla

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/teslamotors/vehicle-command/pkg/connector"
	"github.com/teslamotors/vehicle-command/pkg/protocol"
	"github.com/teslamotors/vehicle-command/pkg/protocol/protobuf/carserver"
	universal "github.com/teslamotors/vehicle-command/pkg/protocol/protobuf/universalmessage"
	"github.com/teslamotors/vehicle-command/pkg/vehicle"
	"google.golang.org/protobuf/proto"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/climate"
)

const (
	sessionTime   = 12 * time.Second
	commandTime   = 12 * time.Second
	maxHandshakes = 2
)

// Outcome is how a send ended.
type Outcome struct {
	State  climate.State
	Reason climate.Reason
}

func rejected(reason climate.Reason) Outcome { return Outcome{climate.Rejected, reason} }

func unknown() Outcome { return Outcome{climate.Unknown, climate.NoClearAnswer} }

// LastLook runs immediately before a signed command leaves the signer. Any reason it returns stops
// the command.
type LastLook func(context.Context) climate.Reason

// Send opens a session with the car, signs one command and sends it at most once.
func (c *Client) Send(
	ctx context.Context, vin string, token Token, command climate.Command, lastLook LastLook,
) Outcome {
	payload, err := encodeAction(command)
	if err != nil {
		return rejected(climate.SignerFault)
	}
	link := &link{
		client: c, vin: vin, token: token, payload: payload, lastLook: lastLook,
		inbox: make(chan []byte, connector.BufferSize),
	}
	car, err := vehicle.NewVehicle(link, c.key.private, nil)
	if err != nil {
		return rejected(climate.SignerFault)
	}
	sessionContext, cancel := context.WithTimeout(ctx, sessionTime)
	defer cancel()
	if err := car.Connect(sessionContext); err != nil {
		return rejected(climate.SignerFault)
	}
	defer car.Disconnect()
	if err := car.StartSession(
		sessionContext, []universal.Domain{universal.Domain_DOMAIN_INFOTAINMENT},
	); err != nil {
		if reason := link.handshakeRefusal(); reason != climate.NoReason {
			return rejected(reason)
		}
		return rejected(climate.CarUnavailable)
	}

	// The car stops accepting the command when this context's deadline passes.
	commandContext, cancelCommand := context.WithTimeout(ctx, commandTime)
	defer cancelCommand()
	link.arm(cancelCommand)
	reply, err := car.Send(
		commandContext, universal.Domain_DOMAIN_INFOTAINMENT, payload, link.PreferredAuthMethod(),
	)
	if outcome, settled := link.outcome(); settled {
		return outcome
	}
	if err != nil {
		return unknown()
	}
	return readReply(reply)
}

// encodeAction builds the same messages as the library's ChangeClimateTemp and SetClimateKeeperMode,
// so that the connector can check the exact bytes and the reply can be read strictly.
func encodeAction(command climate.Command) ([]byte, error) {
	if !command.Valid() {
		return nil, errors.New("unsupported climate command")
	}
	action := &carserver.VehicleAction{}
	switch command.Action {
	case climate.SetCabinTemperature:
		action.VehicleActionMsg = &carserver.VehicleAction_HvacTemperatureAdjustmentAction{
			HvacTemperatureAdjustmentAction: &carserver.HvacTemperatureAdjustmentAction{
				DriverTempCelsius:    command.Celsius(),
				PassengerTempCelsius: command.Celsius(),
				Level: &carserver.HvacTemperatureAdjustmentAction_Temperature{
					Type: &carserver.HvacTemperatureAdjustmentAction_Temperature_TEMP_MAX{},
				},
			},
		}
	case climate.TurnOnPetMode:
		action.VehicleActionMsg = &carserver.VehicleAction_HvacClimateKeeperAction{
			HvacClimateKeeperAction: &carserver.HvacClimateKeeperAction{
				ClimateKeeperAction: vehicle.ClimateKeeperModeDog,
			},
		}
	}
	return proto.Marshal(&carserver.Action{
		ActionMsg: &carserver.Action_VehicleAction{VehicleAction: action},
	})
}

// readReply accepts only an explicit answer from the car.
func readReply(reply []byte) Outcome {
	var response carserver.Response
	if len(reply) == 0 || proto.Unmarshal(reply, &response) != nil || response.GetActionStatus() == nil {
		return unknown()
	}
	switch response.GetActionStatus().GetResult() {
	case carserver.OperationStatus_E_OPERATIONSTATUS_OK:
		return Outcome{climate.Succeeded, climate.NoReason}
	case carserver.OperationStatus_E_OPERATIONSTATUS_ERROR:
		return rejected(climate.RefusedByCar)
	default:
		return unknown()
	}
}

// link carries messages between Tesla's library and the Fleet API. It lets through a few session
// requests and then the one expected command, once.
type link struct {
	client   *Client
	vin      string
	token    Token
	payload  []byte
	lastLook LastLook
	inbox    chan []byte

	mutex      sync.Mutex
	handshakes int
	refusal    climate.Reason
	armed      bool
	used       bool
	stop       context.CancelFunc
	result     *Outcome
}

var errLink = errors.New("the signer did not pass on this message")

func (l *link) Receive() <-chan []byte                    { return l.inbox }
func (l *link) VIN() string                               { return l.vin }
func (l *link) Close()                                    {}
func (l *link) PreferredAuthMethod() connector.AuthMethod { return connector.AuthMethodHMAC }
func (l *link) RetryInterval() time.Duration              { return 5 * time.Second }
func (l *link) AllowedLatency() time.Duration             { return 10 * time.Second }

func (l *link) arm(stop context.CancelFunc) {
	l.mutex.Lock()
	defer l.mutex.Unlock()
	l.armed, l.stop = true, stop
}

func (l *link) handshakeRefusal() climate.Reason {
	l.mutex.Lock()
	defer l.mutex.Unlock()
	return l.refusal
}

func (l *link) outcome() (Outcome, bool) {
	l.mutex.Lock()
	defer l.mutex.Unlock()
	switch {
	case l.result != nil:
		return *l.result, true
	case !l.used:
		return rejected(climate.SignerFault), true
	default:
		return Outcome{}, false
	}
}

// settle fixes the outcome and stops the library, which would otherwise try some failures again.
func (l *link) settle(outcome Outcome) error {
	l.mutex.Lock()
	defer l.mutex.Unlock()
	if l.result == nil {
		l.result = &outcome
	}
	l.stop()
	return errLink
}

// Send implements connector.Connector.
func (l *link) Send(ctx context.Context, buffer []byte) error {
	var message universal.RoutableMessage
	if err := proto.Unmarshal(buffer, &message); err != nil {
		return errLink
	}
	if message.GetToDestination().GetDomain() != universal.Domain_DOMAIN_INFOTAINMENT {
		return errLink
	}
	if message.GetSessionInfoRequest() != nil {
		return l.handshake(ctx, buffer)
	}
	if message.GetSignatureData().GetHMAC_PersonalizedData() == nil ||
		string(message.GetProtobufMessageAsBytes()) != string(l.payload) {
		return errLink
	}
	return l.command(ctx, buffer)
}

func (l *link) handshake(ctx context.Context, buffer []byte) error {
	l.mutex.Lock()
	allowed := !l.armed && l.handshakes < maxHandshakes
	l.handshakes++
	l.mutex.Unlock()
	if !allowed {
		return errLink
	}
	status, answer, err := l.post(ctx, buffer)
	if status != http.StatusOK || err != nil {
		return l.refuse(refusalFor(status))
	}
	var reply universal.RoutableMessage
	if proto.Unmarshal(answer, &reply) != nil {
		return l.refuse(climate.CarUnavailable)
	}
	// The library may treat a session as ready even though the car reported a problem with it.
	switch err := protocol.GetError(&reply); {
	case errors.Is(err, protocol.ErrKeyNotPaired):
		return l.refuse(climate.KeyNotPaired)
	case err != nil:
		return l.refuse(climate.CarUnavailable)
	}
	return l.deliver(answer)
}

func (l *link) refuse(reason climate.Reason) error {
	l.mutex.Lock()
	defer l.mutex.Unlock()
	l.refusal = reason
	return errLink
}

func (l *link) command(ctx context.Context, buffer []byte) error {
	l.mutex.Lock()
	allowed := l.armed && !l.used
	l.used = true
	l.mutex.Unlock()
	if !allowed {
		return errLink
	}
	if reason := l.lastLook(ctx); reason != climate.NoReason {
		return l.settle(rejected(reason))
	}
	if ctx.Err() != nil {
		return l.settle(rejected(climate.TimeRanOut))
	}
	status, answer, err := l.post(ctx, buffer)
	switch status {
	case http.StatusOK:
	case http.StatusUnauthorized, http.StatusForbidden:
		return l.settle(rejected(climate.TeslaSignInNeeded))
	case http.StatusTooManyRequests:
		return l.settle(rejected(climate.TeslaBusy))
	case http.StatusUnprocessableEntity:
		return l.settle(rejected(climate.RefusedByTesla))
	default:
		return l.settle(unknown())
	}
	if err != nil {
		return l.settle(unknown())
	}
	var reply universal.RoutableMessage
	if proto.Unmarshal(answer, &reply) != nil {
		return l.settle(unknown())
	}
	carStatus := reply.GetSignedMessageStatus()
	switch carStatus.GetSignedMessageFault() {
	case universal.MessageFault_E_MESSAGEFAULT_ERROR_NONE:
	case universal.MessageFault_E_MESSAGEFAULT_ERROR_UNKNOWN_KEY_ID,
		universal.MessageFault_E_MESSAGEFAULT_ERROR_INACTIVE_KEY:
		return l.settle(rejected(climate.KeyNotPaired))
	case universal.MessageFault_E_MESSAGEFAULT_ERROR_BUSY,
		universal.MessageFault_E_MESSAGEFAULT_ERROR_INVALID_SIGNATURE,
		universal.MessageFault_E_MESSAGEFAULT_ERROR_INVALID_TOKEN_OR_COUNTER,
		universal.MessageFault_E_MESSAGEFAULT_ERROR_INSUFFICIENT_PRIVILEGES,
		universal.MessageFault_E_MESSAGEFAULT_ERROR_INVALID_DOMAINS,
		universal.MessageFault_E_MESSAGEFAULT_ERROR_INVALID_COMMAND,
		universal.MessageFault_E_MESSAGEFAULT_ERROR_DECODING,
		universal.MessageFault_E_MESSAGEFAULT_ERROR_WRONG_PERSONALIZATION,
		universal.MessageFault_E_MESSAGEFAULT_ERROR_BAD_PARAMETER,
		universal.MessageFault_E_MESSAGEFAULT_ERROR_INCORRECT_EPOCH,
		universal.MessageFault_E_MESSAGEFAULT_ERROR_TIME_EXPIRED,
		universal.MessageFault_E_MESSAGEFAULT_ERROR_TIME_TO_LIVE_TOO_LONG,
		universal.MessageFault_E_MESSAGEFAULT_ERROR_REMOTE_ACCESS_DISABLED,
		universal.MessageFault_E_MESSAGEFAULT_ERROR_COMMAND_REQUIRES_ACCOUNT_CREDENTIALS,
		universal.MessageFault_E_MESSAGEFAULT_ERROR_REQUIRES_RESPONSE_ENCRYPTION:
		return l.settle(rejected(climate.RefusedByCar))
	default:
		return l.settle(unknown())
	}
	if carStatus.GetOperationStatus() != universal.OperationStatus_E_OPERATIONSTATUS_OK {
		return l.settle(unknown())
	}
	return l.deliver(answer)
}

func (l *link) deliver(answer []byte) error {
	select {
	case l.inbox <- answer:
		return nil
	default:
		return errLink
	}
}

// post sends one message to the only path the signer uses for commands.
func (l *link) post(ctx context.Context, buffer []byte) (int, []byte, error) {
	body, err := json.Marshal(map[string]string{
		"routable_message": base64.StdEncoding.EncodeToString(buffer),
	})
	if err != nil {
		return 0, nil, err
	}
	status, answer, err := l.client.request(
		ctx, http.MethodPost, vehiclePath(l.vin, "signed_command"), l.token, body,
	)
	if err != nil || status != http.StatusOK {
		return status, nil, err
	}
	var envelope struct {
		Response string `json:"response"`
	}
	if err := json.Unmarshal(answer, &envelope); err != nil {
		return status, nil, err
	}
	message, err := base64.StdEncoding.DecodeString(envelope.Response)
	if err != nil {
		return status, nil, err
	}
	if len(message) == 0 || len(message) > connector.MaxResponseLength {
		return status, nil, errors.New("the car's answer had an unexpected length")
	}
	return status, message, nil
}
