// Package signer is the web service that people use to approve climate commands. It trusts its own
// configuration and database, and the passkeys enrolled in it.
package signer

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

var fleetOrigins = map[string]string{
	"na": "https://fleet-api.prd.na.vn.cloud.tesla.com",
	"eu": "https://fleet-api.prd.eu.vn.cloud.tesla.com",
	"cn": "https://fleet-api.prd.cn.vn.cloud.tesla.cn",
}

// Vehicle is a car the owner has listed, with the name shown on the approval page.
type Vehicle struct {
	VIN  string `json:"vin"`
	Name string `json:"name"`
}

// Owner is a Drive member who may use commands, with the cars they may use them on.
type Owner struct {
	UserID   string    `json:"userId"`
	Name     string    `json:"name"`
	Vehicles []Vehicle `json:"vehicles"`
}

// Config is the signer's own configuration.
type Config struct {
	PublicOrigin  string  `json:"publicOrigin"`
	WebPublicKey  string  `json:"webPublicKey"`
	GrantCheckURL string  `json:"grantCheckUrl"`
	TeslaRegion   string  `json:"teslaRegion"`
	Owners        []Owner `json:"owners"`

	host   string
	local  bool
	webKey ed25519.PublicKey
}

var (
	vinPattern    = regexp.MustCompile(`^[A-HJ-NPR-Z0-9]{17}$`)
	idPattern     = regexp.MustCompile(`^[A-Za-z0-9_:.-]{1,200}$`)
	oneTimeFormat = regexp.MustCompile(`^[A-Za-z0-9_-]{22,64}$`)
)

// ParseConfig reads and checks the configuration. Unknown settings are errors, so a misspelt one
// cannot be missed.
func ParseConfig(text []byte) (*Config, error) {
	var config Config
	if err := decodeStrict(bytes.NewReader(text), &config); err != nil {
		return nil, fmt.Errorf("signer configuration: %w", err)
	}
	origin, local, err := checkURL(config.PublicOrigin)
	if err != nil || config.PublicOrigin != origin.Scheme+"://"+origin.Host {
		return nil, errors.New("publicOrigin must be an https origin with no path")
	}
	if origin.Host != strings.ToLower(origin.Host) {
		return nil, errors.New("publicOrigin must be lower case")
	}
	config.host, config.local = origin.Host, local
	grantCheck, _, err := checkURL(config.GrantCheckURL)
	if err != nil || grantCheck.RawQuery != "" || grantCheck.Fragment != "" {
		return nil, errors.New("grantCheckUrl must be an https address")
	}
	key, err := base64.StdEncoding.DecodeString(config.WebPublicKey)
	if err != nil || len(key) != ed25519.PublicKeySize {
		return nil, errors.New("webPublicKey must be a base64 Ed25519 public key")
	}
	config.webKey = key
	if fleetOrigins[config.TeslaRegion] == "" {
		return nil, errors.New("teslaRegion must be na, eu or cn")
	}
	if len(config.Owners) == 0 {
		return nil, errors.New("list at least one owner")
	}
	seen := map[string]bool{}
	for _, owner := range config.Owners {
		if !idPattern.MatchString(owner.UserID) || seen[owner.UserID] {
			return nil, errors.New("each owner needs their own userId")
		}
		seen[owner.UserID] = true
		if owner.Name == "" || owner.Name != cleanText(owner.Name, 60) || len(owner.Vehicles) == 0 {
			return nil, errors.New("each owner needs a short name and at least one vehicle")
		}
		cars := map[string]bool{}
		for _, vehicle := range owner.Vehicles {
			if !vinPattern.MatchString(vehicle.VIN) || cars[vehicle.VIN] {
				return nil, errors.New("each vehicle needs its own 17-character VIN in capitals")
			}
			if vehicle.Name == "" || vehicle.Name != cleanText(vehicle.Name, 60) || cars[vehicle.Name] {
				return nil, errors.New("each vehicle needs its own short name")
			}
			cars[vehicle.VIN], cars[vehicle.Name] = true, true
		}
	}
	return &config, nil
}

// FleetOrigin is the Fleet API address for the configured region.
func (c *Config) FleetOrigin() string { return fleetOrigins[c.TeslaRegion] }

// Owner finds an owner by user ID.
func (c *Config) Owner(userID string) (Owner, bool) {
	for _, owner := range c.Owners {
		if owner.UserID == userID {
			return owner, true
		}
	}
	return Owner{}, false
}

func (o Owner) vehicle(vin string) (Vehicle, bool) {
	for _, vehicle := range o.Vehicles {
		if vehicle.VIN == vin {
			return vehicle, true
		}
	}
	return Vehicle{}, false
}

// checkURL accepts https addresses, and http only for localhost during development.
func checkURL(value string) (address *url.URL, local bool, err error) {
	address, err = url.Parse(value)
	if err != nil || address.Host == "" || address.User != nil {
		return nil, false, errors.New("not a web address")
	}
	local = address.Hostname() == "localhost" || address.Hostname() == "127.0.0.1"
	if address.Scheme != "https" && (address.Scheme != "http" || !local) {
		return nil, false, errors.New("not an https address")
	}
	return address, local, nil
}

func decodeStrict(source io.Reader, into any) error {
	decoder := json.NewDecoder(source)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(into); err != nil {
		return errors.New("the JSON does not have the expected fields")
	}
	if _, err := decoder.Token(); !errors.Is(err, io.EOF) {
		return errors.New("the JSON has extra content")
	}
	return nil
}

// cleanText keeps printable characters on one line and limits the length. It drops the invisible
// characters that can reorder or hide text.
func cleanText(value string, limit int) string {
	if !utf8.ValidString(value) {
		return ""
	}
	text := strings.Join(strings.Fields(strings.Map(func(r rune) rune {
		switch {
		case unicode.IsSpace(r):
			return ' '
		case !unicode.IsPrint(r):
			return -1
		default:
			return r
		}
	}, value)), " ")
	letters := []rune(text)
	if len(letters) > limit {
		letters = letters[:limit]
	}
	return strings.TrimSpace(string(letters))
}
