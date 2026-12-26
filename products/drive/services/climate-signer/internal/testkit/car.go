// Package testkit has a pretend car behind a pretend Fleet API, and a software passkey. Only tests
// use it.
package testkit

import (
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1" // The car protocol derives its session key with SHA-1.
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"encoding/pem"
	"hash"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/teslamotors/vehicle-command/pkg/protocol/protobuf/carserver"
	"github.com/teslamotors/vehicle-command/pkg/protocol/protobuf/signatures"
	universal "github.com/teslamotors/vehicle-command/pkg/protocol/protobuf/universalmessage"
	"google.golang.org/protobuf/proto"
)

// VIN is a made-up vehicle number.
const VIN = "TESTV1N0000000001"

// Car is a pretend car. Change its fields through Set.
type Car struct {
	URL string

	mutex      sync.Mutex
	settings   Settings
	key        *ecdh.PrivateKey
	epoch      []byte
	started    time.Time
	counter    uint32
	reads      int
	handshakes int
	commands   []*carserver.VehicleAction
	arrivals   int
}

// Settings controls how the car behaves.
type Settings struct {
	Mode        string
	ModeAge     time.Duration
	ReportedVIN string
	ReadStatus  int

	HandshakeStatus int
	KeyNotPaired    bool

	// CommandStatus is the HTTP status for a command. Drop closes the connection instead.
	CommandStatus int
	Drop          bool
	Redirect      string
	Fault         universal.MessageFault_E
	Refuse        bool
	EmptyReply    bool
	BareReply     bool

	// These run while the signer waits for the answer.
	OnRead      func(count int)
	OnHandshake func()
	OnCommand   func()
}

// NewCar starts a pretend car with climate keeping off.
func NewCar(t testing.TB) *Car {
	t.Helper()
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	car := &Car{
		key: key, epoch: make([]byte, 16), started: time.Now().Add(-time.Hour),
		settings: Settings{Mode: "off"},
	}
	if _, err := rand.Read(car.epoch); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(car.serve))
	t.Cleanup(server.Close)
	car.URL = server.URL
	return car
}

// Set changes how the car behaves.
func (c *Car) Set(change func(*Settings)) {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	change(&c.settings)
}

// Commands returns the commands the car accepted as correctly signed.
func (c *Car) Commands() []*carserver.VehicleAction {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	return append([]*carserver.VehicleAction(nil), c.commands...)
}

// Arrivals counts every signed command that reached the Fleet API, valid or not.
func (c *Car) Arrivals() int {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	return c.arrivals
}

// Handshakes counts session requests.
func (c *Car) Handshakes() int {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	return c.handshakes
}

// Reads counts climate mode reads.
func (c *Car) Reads() int {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	return c.reads
}

func (c *Car) serve(writer http.ResponseWriter, request *http.Request) {
	if request.Header.Get("Authorization") != "Bearer tesla-token" {
		writer.WriteHeader(http.StatusUnauthorized)
		return
	}
	switch request.Method + " " + strings.TrimPrefix(request.URL.Path, "/api/1/vehicles/"+VIN) {
	case "GET /vehicle_data":
		c.read(writer)
	case "POST /signed_command":
		c.receive(writer, request)
	default:
		writer.WriteHeader(http.StatusNotFound)
	}
}

func (c *Car) read(writer http.ResponseWriter) {
	c.mutex.Lock()
	c.reads++
	count, settings := c.reads, c.settings
	c.mutex.Unlock()
	if settings.OnRead != nil {
		settings.OnRead(count)
	}
	if settings.ReadStatus != 0 {
		writer.WriteHeader(settings.ReadStatus)
		return
	}
	vin := VIN
	if settings.ReportedVIN != "" {
		vin = settings.ReportedVIN
	}
	_ = json.NewEncoder(writer).Encode(map[string]any{"response": map[string]any{
		"vin": vin,
		"climate_state": map[string]any{
			"climate_keeper_mode": settings.Mode,
			"timestamp":           time.Now().Add(-settings.ModeAge).UnixMilli(),
		},
	}})
}

func (c *Car) receive(writer http.ResponseWriter, request *http.Request) {
	var envelope struct {
		Message []byte `json:"routable_message"`
	}
	var message universal.RoutableMessage
	if json.NewDecoder(request.Body).Decode(&envelope) != nil ||
		proto.Unmarshal(envelope.Message, &message) != nil {
		writer.WriteHeader(http.StatusBadRequest)
		return
	}
	reply := &universal.RoutableMessage{
		ToDestination:   message.GetFromDestination(),
		FromDestination: message.GetToDestination(),
		RequestUuid:     message.GetUuid(),
	}
	if session := message.GetSessionInfoRequest(); session != nil {
		c.handshake(writer, &message, session, reply)
		return
	}
	c.command(writer, &message, reply)
}

func (c *Car) handshake(
	writer http.ResponseWriter, message *universal.RoutableMessage,
	session *universal.SessionInfoRequest, reply *universal.RoutableMessage,
) {
	c.mutex.Lock()
	c.handshakes++
	settings, counter := c.settings, c.counter
	c.mutex.Unlock()
	if settings.OnHandshake != nil {
		settings.OnHandshake()
	}
	if settings.HandshakeStatus != 0 {
		writer.WriteHeader(settings.HandshakeStatus)
		return
	}
	info := &signatures.SessionInfo{
		Counter: counter, PublicKey: c.key.PublicKey().Bytes(), Epoch: c.epoch,
		ClockTime: uint32(time.Since(c.started) / time.Second),
	}
	if settings.KeyNotPaired {
		info.Status = signatures.Session_Info_Status_SESSION_INFO_STATUS_KEY_NOT_ON_WHITELIST
	}
	encoded, err := proto.Marshal(info)
	if err != nil {
		writer.WriteHeader(http.StatusInternalServerError)
		return
	}
	mac := newMetadata(c.sessionKey(session.GetPublicKey()), "session info")
	mac.add(signatures.Tag_TAG_SIGNATURE_TYPE, []byte{byte(signatures.SignatureType_SIGNATURE_TYPE_HMAC)})
	mac.add(signatures.Tag_TAG_PERSONALIZATION, []byte(VIN))
	mac.add(signatures.Tag_TAG_CHALLENGE, message.GetUuid())
	reply.Payload = &universal.RoutableMessage_SessionInfo{SessionInfo: encoded}
	reply.SubSigData = &universal.RoutableMessage_SignatureData{SignatureData: &signatures.SignatureData{
		SigType: &signatures.SignatureData_SessionInfoTag{
			SessionInfoTag: &signatures.HMAC_Signature_Data{Tag: mac.sum(encoded)},
		},
	}}
	answer(writer, reply)
}

func (c *Car) command(
	writer http.ResponseWriter, message, reply *universal.RoutableMessage,
) {
	c.mutex.Lock()
	c.arrivals++
	settings := c.settings
	c.mutex.Unlock()
	if settings.OnCommand != nil {
		settings.OnCommand()
	}
	switch {
	case settings.Redirect != "":
		writer.Header().Set("Location", settings.Redirect)
		writer.WriteHeader(http.StatusTemporaryRedirect)
		return
	case settings.CommandStatus != 0:
		writer.WriteHeader(settings.CommandStatus)
		return
	}
	if settings.Fault == universal.MessageFault_E_MESSAGEFAULT_ERROR_NONE {
		settings.Fault = c.execute(message)
	}
	if settings.Drop {
		panic(http.ErrAbortHandler)
	}
	if settings.Fault != universal.MessageFault_E_MESSAGEFAULT_ERROR_NONE {
		reply.SignedMessageStatus = &universal.MessageStatus{SignedMessageFault: settings.Fault}
		answer(writer, reply)
		return
	}
	response := &carserver.Response{ActionStatus: &carserver.ActionStatus{}}
	if settings.Refuse {
		response.ActionStatus.Result = carserver.OperationStatus_E_OPERATIONSTATUS_ERROR
	}
	if settings.BareReply {
		response.ActionStatus = nil
		response.ResponseMsg = &carserver.Response_Ping{Ping: &carserver.Ping{PingId: 1}}
	}
	payload, err := proto.Marshal(response)
	if err != nil {
		writer.WriteHeader(http.StatusInternalServerError)
		return
	}
	if settings.EmptyReply {
		payload = nil
	}
	reply.Payload = &universal.RoutableMessage_ProtobufMessageAsBytes{ProtobufMessageAsBytes: payload}
	answer(writer, reply)
}

// execute checks the signature, counter and expiry the way a car does.
func (c *Car) execute(message *universal.RoutableMessage) universal.MessageFault_E {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	signed := message.GetSignatureData().GetHMAC_PersonalizedData()
	mac := newMetadata(
		c.sessionKey(message.GetSignatureData().GetSignerIdentity().GetPublicKey()), "authenticated command",
	)
	mac.add(signatures.Tag_TAG_SIGNATURE_TYPE,
		[]byte{byte(signatures.SignatureType_SIGNATURE_TYPE_HMAC_PERSONALIZED)})
	mac.add(signatures.Tag_TAG_DOMAIN, []byte{byte(message.GetToDestination().GetDomain())})
	mac.add(signatures.Tag_TAG_PERSONALIZATION, []byte(VIN))
	mac.add(signatures.Tag_TAG_EPOCH, signed.GetEpoch())
	mac.addNumber(signatures.Tag_TAG_EXPIRES_AT, signed.GetExpiresAt())
	mac.addNumber(signatures.Tag_TAG_COUNTER, signed.GetCounter())
	if message.GetFlags() > 0 {
		mac.addNumber(signatures.Tag_TAG_FLAGS, message.GetFlags())
	}
	if !hmac.Equal(mac.sum(message.GetProtobufMessageAsBytes()), signed.GetTag()) {
		return universal.MessageFault_E_MESSAGEFAULT_ERROR_INVALID_SIGNATURE
	}
	if signed.GetCounter() <= c.counter {
		return universal.MessageFault_E_MESSAGEFAULT_ERROR_INVALID_TOKEN_OR_COUNTER
	}
	if signed.GetExpiresAt() < uint32(time.Since(c.started)/time.Second) {
		return universal.MessageFault_E_MESSAGEFAULT_ERROR_TIME_EXPIRED
	}
	var action carserver.Action
	if proto.Unmarshal(message.GetProtobufMessageAsBytes(), &action) != nil {
		return universal.MessageFault_E_MESSAGEFAULT_ERROR_DECODING
	}
	c.counter = signed.GetCounter()
	c.commands = append(c.commands, action.GetVehicleAction())
	return universal.MessageFault_E_MESSAGEFAULT_ERROR_NONE
}

func (c *Car) sessionKey(public []byte) []byte {
	other, err := ecdh.P256().NewPublicKey(public)
	if err != nil {
		return make([]byte, 16)
	}
	secret, err := c.key.ECDH(other)
	if err != nil {
		return make([]byte, 16)
	}
	digest := sha1.Sum(secret)
	return digest[:16]
}

func answer(writer http.ResponseWriter, reply *universal.RoutableMessage) {
	encoded, err := proto.Marshal(reply)
	if err != nil {
		writer.WriteHeader(http.StatusInternalServerError)
		return
	}
	_ = json.NewEncoder(writer).Encode(map[string]string{
		"response": base64.StdEncoding.EncodeToString(encoded),
	})
}

type metadata struct{ hash.Hash }

func newMetadata(key []byte, label string) metadata {
	derive := hmac.New(sha256.New, key)
	derive.Write([]byte(label))
	return metadata{hmac.New(sha256.New, derive.Sum(nil))}
}

func (m metadata) add(tag signatures.Tag, value []byte) {
	m.Write([]byte{byte(tag), byte(len(value))})
	m.Write(value)
}

func (m metadata) addNumber(tag signatures.Tag, value uint32) {
	m.add(tag, binary.BigEndian.AppendUint32(nil, value))
}

func (m metadata) sum(message []byte) []byte {
	m.Write([]byte{byte(signatures.Tag_TAG_END)})
	m.Write(message)
	return m.Sum(nil)
}

// CommandKey makes a throwaway command key in PEM form.
func CommandKey(t testing.TB) []byte {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: encoded})
}
