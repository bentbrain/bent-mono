// Package climate defines the two supported climate commands and the rules that decide when each
// one may be requested.
package climate

import (
	"strings"
	"time"
)

// Action names a supported command.
type Action string

const (
	SetCabinTemperature Action = "set_cabin_temperature"
	TurnOnPetMode       Action = "turn_on_pet_mode"
)

// Temperatures are whole tenths of a degree Celsius so every digit a person approves is exact.
const (
	MinTenthsC  = 150
	MaxTenthsC  = 280
	StepTenthsC = 5
)

// SendTime is the least time an approval must have left when its command leaves the signer.
const SendTime = 5 * time.Second

// Command is one action with its exact values. TenthsC is zero for Pet Mode.
type Command struct {
	Action  Action
	TenthsC int
}

// Valid reports whether the command is one of the supported actions with permitted values.
func (c Command) Valid() bool {
	switch c.Action {
	case SetCabinTemperature:
		return c.TenthsC >= MinTenthsC && c.TenthsC <= MaxTenthsC && c.TenthsC%StepTenthsC == 0
	case TurnOnPetMode:
		return c.TenthsC == 0
	default:
		return false
	}
}

// Celsius returns the temperature in degrees.
func (c Command) Celsius() float32 { return float32(c.TenthsC) / 10 }

// Mode is the car's climate-keeper mode.
type Mode string

const (
	ModeOff     Mode = "off"
	ModeKeep    Mode = "keep"
	ModePet     Mode = "pet"
	ModeCamp    Mode = "camp"
	ModeUnknown Mode = "unknown"
)

// ParseMode maps Tesla's value to a Mode. Any other value is ModeUnknown.
func ParseMode(value string) Mode {
	switch strings.ToLower(value) {
	case "off":
		return ModeOff
	case "on":
		return ModeKeep
	case "dog":
		return ModePet
	case "camp":
		return ModeCamp
	default:
		return ModeUnknown
	}
}

// Refusal returns the reason a command may not be used in the given mode, or NoReason.
func (c Command) Refusal(mode Mode) Reason {
	switch {
	case mode != ModeOff && mode != ModeKeep && mode != ModePet && mode != ModeCamp:
		return ModeNotKnown
	case c.Action == SetCabinTemperature && mode == ModePet:
		return PetModeActive
	case c.Action == SetCabinTemperature && mode == ModeCamp:
		return CampModeActive
	case c.Action == TurnOnPetMode && mode == ModePet:
		return PetModeAlreadyOn
	default:
		return NoReason
	}
}

// Replaces returns the active mode that the command would replace, or ModeOff.
func (c Command) Replaces(mode Mode) Mode {
	if c.Action == TurnOnPetMode && (mode == ModeKeep || mode == ModeCamp) {
		return mode
	}
	return ModeOff
}

// State is a step in the life of a command.
type State string

const (
	// Checking is the short period in which the signer reads the car's current mode, before anyone
	// can approve the command.
	Checking  State = "checking"
	Pending   State = "pending"
	Approved  State = "approved"
	Sending   State = "sending"
	Succeeded State = "succeeded"
	Rejected  State = "rejected"
	Unknown   State = "unknown"
	Expired   State = "expired"
	Denied    State = "denied"
)

// Reason explains a final state. Reasons are fixed codes and never contain text from Tesla.
type Reason string

const (
	NoReason          Reason = ""
	CommandsOff       Reason = "commands_off"
	Restarted         Reason = "restarted"
	TimeRanOut        Reason = "time_ran_out"
	ModeNotKnown      Reason = "mode_unknown"
	ModeChanged       Reason = "mode_changed"
	PetModeActive     Reason = "pet_mode_active"
	PetModeAlreadyOn  Reason = "pet_mode_already_on"
	CampModeActive    Reason = "camp_mode_active"
	CarUnavailable    Reason = "car_unavailable"
	TeslaSignInNeeded Reason = "tesla_sign_in_needed"
	TeslaBusy         Reason = "tesla_busy"
	TeslaUnavailable  Reason = "tesla_unavailable"
	KeyNotPaired      Reason = "key_not_paired"
	AccessEnded       Reason = "access_ended"
	AccessUnconfirmed Reason = "access_unconfirmed"
	PasskeyRemoved    Reason = "passkey_removed"
	CarNotPermitted   Reason = "car_not_permitted"
	RefusedByCar      Reason = "refused_by_car"
	RefusedByTesla    Reason = "refused_by_tesla"
	NoClearAnswer     Reason = "no_clear_answer"
	SignerFault       Reason = "signer_fault"
)
