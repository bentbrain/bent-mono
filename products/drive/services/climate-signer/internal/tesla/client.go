// Package tesla reads a car's climate mode and sends one signed climate command through Tesla's
// Fleet API. It uses Tesla's vehicle-command library for the car session and signature, with its
// own connector so that a command can reach the network at most once.
package tesla

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"sync/atomic"
	"time"

	"github.com/teslamotors/vehicle-command/pkg/protocol"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/climate"
)

const (
	maxResponse  = 256 << 10
	maxModeAge   = 2 * time.Minute
	maxClockSkew = 30 * time.Second
	connectTime  = 8 * time.Second
)

// Token is a Tesla access token. It prints as a fixed placeholder.
type Token struct{ value string }

// NewToken wraps a Tesla access token.
func NewToken(value string) Token { return Token{value: value} }

const hidden = "[hidden]"

// Format implements fmt.Formatter.
func (Token) Format(state fmt.State, _ rune) { _, _ = io.WriteString(state, hidden) }

// MarshalText implements encoding.TextMarshaler.
func (Token) MarshalText() ([]byte, error) { return []byte(hidden), nil }

// LogValue implements slog.LogValuer.
func (Token) LogValue() slog.Value { return slog.StringValue(hidden) }

// Key is the private key that is paired with the car.
type Key struct {
	private     protocol.ECDHPrivateKey
	fingerprint string
}

// ParseKey reads a P-256 private key in PEM form.
func ParseKey(text []byte) (Key, error) {
	errKey := errors.New("the car command key must be a P-256 private key in PEM form")
	block, _ := pem.Decode(text)
	if block == nil {
		return Key{}, errKey
	}
	var private *ecdsa.PrivateKey
	if parsed, err := x509.ParseECPrivateKey(block.Bytes); err == nil {
		private = parsed
	} else if parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes); err == nil {
		private, _ = parsed.(*ecdsa.PrivateKey)
	}
	if private == nil || private.Curve != elliptic.P256() {
		return Key{}, errKey
	}
	scalar, err := private.Bytes()
	if err != nil {
		return Key{}, errKey
	}
	public, err := x509.MarshalPKIXPublicKey(&private.PublicKey)
	if err != nil {
		return Key{}, errKey
	}
	sum := sha256.Sum256(public)
	return Key{
		private:     protocol.UnmarshalECDHPrivateKey(scalar),
		fingerprint: hex.EncodeToString(sum[:]),
	}, nil
}

// Fingerprint is the SHA-256 of the public key in DER form.
func (k Key) Fingerprint() string { return k.fingerprint }

// Format implements fmt.Formatter.
func (Key) Format(state fmt.State, _ rune) { _, _ = io.WriteString(state, hidden) }

// Client talks to one Fleet API region.
type Client struct {
	origin string
	http   *http.Client
	tls    *tls.Config
	key    Key
	now    func() time.Time
}

// NewClient returns a client for a Fleet API origin. It trusts the system's certificate authorities
// unless roots is given.
func NewClient(origin string, key Key, roots *x509.CertPool) *Client {
	client := &Client{
		origin: origin, key: key, now: time.Now,
		tls: &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: roots},
	}
	client.http = httpClient(client.dial)
	return client
}

type dial func(ctx context.Context, network, address string) (net.Conn, error)

// httpClient makes a new connection for every request, which also keeps Go from resending one on a
// stale connection. It only speaks HTTPS.
func httpClient(connect dial) *http.Client {
	return &http.Client{
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{
			DisableKeepAlives: true,
			DialTLSContext:    connect,
			DialContext: func(context.Context, string, string) (net.Conn, error) {
				return nil, errors.New("the Fleet API needs https")
			},
		},
	}
}

func (c *Client) dial(ctx context.Context, network, address string) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(ctx, connectTime)
	defer cancel()
	return (&tls.Dialer{Config: c.tls}).DialContext(ctx, network, address)
}

// connection is open to the Fleet API and carries exactly one request.
type connection struct {
	net.Conn
	http *http.Client
}

func (c *connection) close() { _ = c.Close() }

func (c *Client) connect(ctx context.Context) (*connection, error) {
	origin, err := url.Parse(c.origin)
	if err != nil {
		return nil, err
	}
	port := origin.Port()
	if port == "" {
		port = "443"
	}
	opened, err := c.dial(ctx, "tcp", net.JoinHostPort(origin.Hostname(), port))
	if err != nil {
		return nil, err
	}
	var used atomic.Bool
	return &connection{Conn: opened, http: httpClient(func(context.Context, string, string) (net.Conn, error) {
		if used.Swap(true) {
			return nil, errors.New("the connection was already used")
		}
		return opened, nil
	})}, nil
}

// request makes one HTTP request. A status of zero means there was no HTTP answer.
func (c *Client) request(
	ctx context.Context, client *http.Client, method, path string, token Token, body []byte,
) (status int, answer []byte, err error) {
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	request, err := http.NewRequestWithContext(ctx, method, c.origin+path, reader)
	if err != nil {
		return 0, nil, errors.New("could not prepare the Tesla request")
	}
	request.GetBody = nil
	request.Header.Set("Authorization", "Bearer "+token.value)
	request.Header.Set("Accept", "application/json")
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := client.Do(request)
	if err != nil {
		return 0, nil, errors.New("the Tesla request failed")
	}
	defer func() { _ = response.Body.Close() }()
	answer, err = io.ReadAll(io.LimitReader(response.Body, maxResponse+1))
	if err != nil || len(answer) > maxResponse {
		return response.StatusCode, nil, errors.New("the Tesla response was incomplete")
	}
	return response.StatusCode, answer, nil
}

func vehiclePath(vin, resource string) string {
	return "/api/1/vehicles/" + url.PathEscape(vin) + "/" + resource
}

// refusalFor maps a status that Tesla returns before contacting the car.
func refusalFor(status int) climate.Reason {
	switch status {
	case http.StatusUnauthorized, http.StatusForbidden:
		return climate.TeslaSignInNeeded
	case http.StatusRequestTimeout:
		return climate.CarUnavailable
	case http.StatusTooManyRequests:
		return climate.TeslaBusy
	default:
		return climate.TeslaUnavailable
	}
}

// ReadMode reads the car's current climate mode without waking it. The returned reason explains why
// the mode could not be read.
func (c *Client) ReadMode(ctx context.Context, vin string, token Token) (climate.Mode, climate.Reason) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	status, answer, err := c.request(
		ctx, c.http, http.MethodGet, vehiclePath(vin, "vehicle_data")+"?endpoints=climate_state", token, nil,
	)
	if status != 0 && status != http.StatusOK {
		return climate.ModeUnknown, refusalFor(status)
	}
	if err != nil {
		return climate.ModeUnknown, climate.TeslaUnavailable
	}
	var data struct {
		Response struct {
			VIN          string `json:"vin"`
			ClimateState struct {
				Mode      string `json:"climate_keeper_mode"`
				Timestamp int64  `json:"timestamp"`
			} `json:"climate_state"`
		} `json:"response"`
	}
	if json.Unmarshal(answer, &data) != nil || data.Response.VIN != vin {
		return climate.ModeUnknown, climate.ModeNotKnown
	}
	age := c.now().Sub(time.UnixMilli(data.Response.ClimateState.Timestamp))
	mode := climate.ParseMode(data.Response.ClimateState.Mode)
	if mode == climate.ModeUnknown || age > maxModeAge || age < -maxClockSkew {
		return climate.ModeUnknown, climate.ModeNotKnown
	}
	return mode, climate.NoReason
}
